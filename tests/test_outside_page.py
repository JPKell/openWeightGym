"""Checks of Cloud APIs: an outside service registered, its models chosen and priced, through the page's API."""

import pytest

from loadcoach.outside import Services
from test_weightroom import desk, sign_in  # noqa: F401  (the first sets a check up)
from test_outside import service  # noqa: F401


def cloud(browser, **body):
    """One Cloud APIs change through the page's API."""
    return browser.post("/api/v1/cloud-apis", json=body)


def accounts(browser):
    """The accounts as the page shows them, by name."""
    return {one["name"]: one for one in browser.get("/api/v1/cloud-apis").json()["accounts"]}


def test_the_cloud_apis_page_registers_a_service_and_its_models_are_ticked_from_its_own_list(desk, service, tmp_path, monkeypatch):
    browser, _, _ = desk
    kept = Services(str(tmp_path / "data" / "accounts.db"), str(tmp_path))  # the services and their keys are the control node's, beside the machine key
    sign_in(browser, "pat")
    assert browser.get("/cloud-apis").status_code == 403
    assert browser.get("/api/v1/cloud-apis").status_code == 403
    browser.post("/sign-out")
    sign_in(browser, "sam")  # someone who can do everything: adding a service says where requests may leave to
    assert browser.get("/cloud-apis").status_code == 200
    assert 'href="/cloud-apis"' in browser.get("/models").text
    assert browser.get("/api/v1/cloud-apis").json() == {"accounts": [], "endpoints": 0, "models": 0, "spent": 0}
    moved = browser.get("/outside", follow_redirects=False)
    assert moved.status_code == 303 and moved.headers["location"] == "/cloud-apis"

    wrong = cloud(browser, do="add", name="Rented One", url=service)
    assert wrong.status_code == 422 and "lowercase letters, digits and dashes" in wrong.json()["error"]["message"]
    added = cloud(browser, do="add", name="rented", url=service, ceiling="1.5")
    assert added.json()["said"].startswith("Added rented.")
    shown = accounts(browser)["rented"]
    assert not shown["key"] and shown["status"] == "Needs API key" and "key_file" not in shown and "key_env" not in shown
    assert "did not give a list of its models" in browser.get("/api/v1/cloud-apis/rented/models").json()["why"]
    installed = cloud(browser, do="key", name="rented", api_key="good-key")
    assert installed.json()["said"] == "API key saved for rented." and "good-key" not in browser.get("/api/v1/cloud-apis").text
    assert accounts(browser)["rented"]["key"]
    assert browser.get("/api/v1/cloud-apis/rented/models").json() == {"models": ["vendor/big", "vendor/small"], "why": ""}

    # Ticked in the service's own list, a model is offered under the service's name for it. Then it is given a name of ours and a price.
    cloud(browser, do="offer", name="rented", offer=["vendor/big"])
    assert kept.get("rented") == {"url": service, "models": {"vendor/big": {"theirs": "vendor/big"}}, "ceiling": 1.5}
    cloud(browser, do="models", name="rented", models=[{"ours": "big-out", "theirs": "vendor/big", "in": "2", "out": "6.5", "capability": "text"},
                                                        {"ours": "", "theirs": "", "in": "", "out": ""}])
    assert kept.get("rented")["models"] == {"big-out": {"theirs": "vendor/big", "in": 2, "out": 6.5}}
    shown = accounts(browser)["rented"]
    assert shown["models"] == {"big-out": {"theirs": "vendor/big", "in": 2, "out": 6.5}} and shown["ceiling"] == 1.5 and shown["spent"] == 0

    cloud(browser, do="save", name="rented", url=service, ceiling="")  # the ceiling emptied: none. Its models are as they were
    assert "ceiling" not in kept.get("rented") and list(kept.get("rented")["models"]) == ["big-out"]
    removed = cloud(browser, do="remove", name="rented")
    assert removed.json()["said"].startswith("Removed rented.") and kept.get("rented") is None
    assert cloud(browser, do="elsewhere", name="rented").status_code == 400


def test_account_desk_section_saves_preserve_other_settings_and_same_endpoint_accounts(desk, tmp_path):
    browser, _, _ = desk
    sign_in(browser, 'sam')
    kept = Services(str(tmp_path / 'data/accounts.db'), str(tmp_path))
    for name in ('work', 'personal'):
        cloud(browser, do='add', name=name, url='https://example.invalid/v1', ceiling='25')
    assert accounts(browser)['work']['endpoint_context'] == 'Also used by personal. Changes here apply only to work.'
    changed = cloud(browser, do='save', name='work', url='https://example.invalid/new/v1')
    assert changed.status_code == 200 and kept.get('work')['ceiling'] == 25
    cloud(browser, do='save', name='work', ceiling='42')
    assert kept.get('work') == {'url':'https://example.invalid/new/v1', 'models':{}, 'ceiling':42}
    assert kept.get('personal')['ceiling'] == 25 and kept.get('personal')['url'] == 'https://example.invalid/v1'
    cloud(browser, do='save', name='work', ceiling='')
    assert 'ceiling' not in kept.get('work')


def test_an_overflowing_price_is_refused_beside_the_draft_not_a_server_error(desk, service, tmp_path):
    """QA-038: 1e309 reads as infinity, which no request can carry; it is refused like any other bad price."""
    browser, switch, _ = desk
    kept = Services(str(tmp_path / "data" / "accounts.db"), str(tmp_path))
    sign_in(browser, "sam")
    cloud(browser, do="add", name="rented", url=service)
    for way in ("in", "out"):
        prices = {"in": "2", "out": "6.5"} | {way: "1e309"}
        refused = cloud(browser, do="models", name="rented", models=[{"ours": "big-out", "theirs": "vendor/big", **prices}])
        field = "Price in" if way == "in" else "Price out"
        assert refused.status_code == 422 and f"big-out: {field} must be a number of dollars per million tokens" in refused.json()["error"]["message"]
        assert kept.get("rented")["models"] == {}
    ceiling = cloud(browser, do="save", name="rented", url=service, ceiling="1e309")
    assert ceiling.status_code == 422 and "ceiling" not in kept.get("rented")


@pytest.mark.parametrize('way,typed', [('in', '-1'), ('out', 'abc'), ('in', 'true'), ('out', 'NaN')])
def test_an_invalid_price_names_its_model_and_field_and_keeps_the_draft(desk, service, tmp_path, way, typed):
    """Improvement: a refused price says which model row and which price box to correct, not the internal schema."""
    browser, _, _ = desk
    kept = Services(str(tmp_path / "data" / "accounts.db"), str(tmp_path))
    sign_in(browser, "sam")
    cloud(browser, do="add", name="rented", url=service)
    prices = {"in": "2", "out": "6.5"} | {way: typed}
    refused = cloud(browser, do="models", name="rented", models=[{"ours": "big-out", "theirs": "vendor/big", **prices}])
    field = "Price in" if way == "in" else "Price out"
    message = refused.json()["error"]["message"]
    assert refused.status_code == 422 and message == f"big-out: {field} must be a number of dollars per million tokens, 0 or more, or left empty. You entered {typed}."
    assert kept.get("rented")["models"] == {}


def test_loadcoach_names_the_model_and_price_it_refuses():
    from loadcoach.outside import check_service
    with pytest.raises(ValueError, match=r"model 'big': Price out \(out\) must be a number of dollars per million tokens"):
        check_service("rented", {"url": "https://example.invalid/v1", "models": {"big": {"theirs": "vendor/big", "out": -1}}}, set())


def test_loadcoach_refuses_an_infinite_price_sent_to_it_directly():
    import math
    import pytest
    from loadcoach.outside import check_service
    for models, ceiling in (({"m": {"theirs": "t", "in": math.inf}}, None), ({"m": {"theirs": "t", "out": math.nan}}, None), ({}, math.inf)):
        with pytest.raises(ValueError):
            check_service("rented", {"url": "http://x/v1", "models": models} | ({"ceiling": ceiling} if ceiling is not None else {}), set())
