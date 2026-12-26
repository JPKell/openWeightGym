"""weightroom's checks. A real LoadCoach app stands behind it, reached without a network, and a
switch between the two plays compute being off.
"""

import json
import os
import re
import sqlite3
import shutil
import struct
import sys
import threading
import time
from html import unescape
from pathlib import Path
from urllib.parse import parse_qs, parse_qsl, urlencode, urlsplit

import httpx
import pytest
import uvicorn
from starlette.responses import JSONResponse
from starlette.testclient import TestClient

import spotter.app as spotter
from fake_hub import FakeHub
from model_form import Form
from weightroom.app import Settings, build_app, load_settings, of_its_own, tail
from loadcoach.app import build_app as build_loadcoach
from loadcoach.config import Config
from loadcoach.log import Log
from loadcoach.models import Models
from loadcoach.runner import free_port
from loadcoach.groups import ABILITIES, OWN_KEY, Group, read_group
from loadcoach.users import Users, code_at
from front_helpers import Later, account, change_account, change_group, door, group_view, compute_node, ticks, general_settings, machine_key, node_rows, own_copy, said, setting_rows, turnstile_to
from turnstile.app import Settings as TurnstileSettings, build_app as build_turnstile

GROUPS = {
    # Each ability by name, as a file would list them, and the most sensitive work: nobody hands out what they may not do themselves.
    "admin": Group(can=frozenset(ABILITIES) - OWN_KEY - {"superuser"}, max_sensitivity="restricted"),
    "plain": Group(can=frozenset({"load"})),
    "tools": Group(can=frozenset({"load", "use-tools"})),  # a request that offers the model tools needs use-tools
    "careful": Group(can=frozenset({"load"}), second_step=True),
    "waker": Group(can=frozenset({"load", "front-wake"})),
    "superuser": read_group("superuser", {"can": ["superuser"]}),
    "front": Group(can=frozenset({"sign-in", "mirror-users", "follow-settings"})),
}


def versioned_script(template: str, name: str) -> str:
    """Match the asset reference shipped by its page, without pinning a cache revision."""
    source = (Path(__file__).parents[1] / "weightroom" / "pages" / template).read_text()
    match = re.search(rf'<script src="/static/{re.escape(name)}\.js\?v=\d+" defer>', source)
    assert match, (template, name)
    return match.group()


class Switch(httpx.AsyncBaseTransport):
    """The wire between turnstile and a program on compute. With `off` set, nothing answers, as when compute is down."""

    def __init__(self, loadcoach) -> None:
        # The program sees these calls as coming from another machine, as turnstile's really do.
        self.wire, self.off = httpx.ASGITransport(app=loadcoach, client=("10.0.0.9", 1)), False

    async def handle_async_request(self, request):
        if self.off:
            raise httpx.ConnectError("compute is off")
        assert not request.url.path.startswith('/benchmarks'), 'Benchmark handlers must stay inside WeightRoom'
        return await self.wire.handle_async_request(request)


@pytest.fixture
def desk(tmp_path, monkeypatch, request):
    """weightroom and turnstile in front of a LoadCoach, with a few users. Yields the browser, the switch to compute, and the users.

    `@pytest.mark.loadcoach_config(**settings)` sets more of that LoadCoach's settings.
    """
    extra = (marker.kwargs if (marker := request.node.get_closest_marker("loadcoach_config")) else {})
    monkeypatch.setattr("weightroom.app.LOOK_EVERY", 0.05)  # it looks at compute often, so a test need not wait long
    database = str(tmp_path / "loadcoach.db")
    (tmp_path / "data").mkdir()
    users = Users(str(tmp_path / "data" / "accounts.db"), GROUPS)  # the accounts are the control node's, beside weightroom's data
    for name, group in (("jordan", "admin"), ("pat", "plain"), ("cleo", "careful"), ("wanda", "waker"), ("sam", "superuser"), ("panel", "front")):
        users.add(name, group)
        if name != "panel":
            users.change(name, password="correct horse")
    hub = FakeHub({"tiny-q4.gguf": os.urandom(1000), "big-00001-of-00002.gguf": b"one", "big-00002-of-00002.gguf": b"two"})  # what this LoadCoach takes for Hugging Face
    turnstile = Later()  # compute asks turnstile for the accounts, for its reports and for work done later in someone's name
    switch = Switch(build_loadcoach(Config(database=database, gpus=("A", "B"), model_defaults={"flash-attn": "on"}, nvidia_smi="no-such-program",
                                           machine_key_file=machine_key(tmp_path), front="http://front:8442", **extra), hub.client(), door(turnstile, 8442)))
    switch.hub = hub
    front = switch.front = turnstile.app = turnstile_to(
        tmp_path, users, {8442: switch}, keep_console_settings_on_front=True, toollocker_url="http://front-tools:9443")
    settings = Settings(compute="http://compute", key=users.new_key("panel"), data=str(tmp_path / "data"), wake_mac="bc:fc:e7:3d:90:6c", wake_address="10.0.0.255")
    with TestClient(build_app(settings, door(front, 8442))) as browser:
        yield browser, switch, users


def sign_in(browser, name, password="correct horse", **more):
    return browser.post("/sign-in", data={"name": name, "password": password, **more})


def landed(answer) -> bool:
    """A sign-in, or a visit to /, came to Status: the React console's page (503 when it is not built)."""
    return answer.url.path == "/status" and answer.status_code in (200, 503)


def add_model(browser, node: str = "", **fields):
    """Add a model as the Models page's API does (`POST /api/v1/models`) from a file path, without preparing files: on `node`, or the first."""
    return browser.post("/api/v1/models", json={"fields": fields}, params={"node": node} if node else None)


def change_model(browser, path: str, data: dict | None = None, **more):
    """Change a model as its Configuration page does: `POST /api/v1/models/NAME?node=` with `do` and the form's fields by
    name (each a list, as the form sends them). `path` is the page's own address, `/models/NAME?node=`."""
    fields = {**(data or {}), **more}
    action = fields.pop("do", "")
    form = {key: value if isinstance(value, list) else [value] for key, value in fields.items()}
    return browser.post("/api/v1" + path, json={"do": action[-1] if isinstance(action, list) else action, "form": form})


def model_view(browser, path: str) -> dict:
    """What a model's Configuration page shows (`GET /api/v1/models/NAME?node=`); `path` is the page's own address."""
    return browser.get("/api/v1" + path).json()


def catalogue(browser, **asked) -> dict:
    """What the Models page shows (`GET /api/v1/models`), by model name: each row with its copies."""
    return {row["name"]: row for row in browser.get("/api/v1/models", params=asked).json()["catalogue"]["rows"]}


def measured(browser) -> dict[str, list[int]]:
    """Each model's memory as the Models page shows it at its largest context: its first copy's measure there, in MiB."""
    found = {}
    for name, row in catalogue(browser).items():
        copy = row["placements"][0]["copy"]
        point = next((one for one in copy.get("measurements") or [] if one["context"] == copy["flags"]["ctx-size"]), None)
        if point and point.get("mib"):
            found[name] = point["mib"]
    return found


def unmeasured(browser) -> int:
    """How many "Not measured" the Models page shows: each copy's minimum and maximum context with no measure."""
    count = 0
    for row in catalogue(browser).values():
        for place in row["placements"]:
            copy = place["copy"]
            maximum = copy["flags"].get("ctx-size")
            for context in (copy.get("min_context") or maximum, maximum):
                count += not any(one["context"] == context and one.get("mib") for one in copy.get("measurements") or [])
    return count


def menu(browser, path: str = "/status") -> set[str]:
    """Every address the console's menu offers the signed-in account (`GET /api/v1/shell`)."""
    shell = browser.get("/api/v1/shell", params={"path": path}).json()
    return {category["href"] for category in shell["categories"]} | {
        link["href"] for category in shell["categories"] for link in category.get("links", [])} | {link["href"] for link in shell["links"]}


def status_of(browser) -> dict:
    """What Status shows the signed-in account (`GET /api/v1/status`)."""
    return browser.get("/api/v1/status").json()


def said_by(answer) -> str:
    """What a control said: the message its redirect back to Status carries, which the page shows."""
    return parse_qs(urlsplit(str(answer.url)).query).get("said", [""])[0]


def test_background_refreshes_never_wake_compute_when_it_sleeps_between_reads(tmp_path, monkeypatch):
    from starlette.applications import Starlette
    from starlette.routing import Route
    from loadcoach import statement
    monkeypatch.setattr('weightroom.app.LOOK_EVERY', .01)
    monkeypatch.setattr('turnstile.app.TRY_EVERY', .001)
    data = tmp_path / 'data'; data.mkdir()
    users = Users(str(data / 'accounts.db'), GROUPS); users.add('panel', 'front')
    key_file = machine_key(tmp_path)
    async def status(request):
        return JSONResponse({'busy': 0, 'running': [], 'waiting': [], 'holds': [], 'loaded': [],
                             'cards': [], 'memory': {}})
    wire = httpx.ASGITransport(app=statement.Statements(Starlette(routes=[Route('/loadcoach/status', status)]), key_file))
    async def intermittent(request):
        # Status just answered, but the next background read meets a sleeping worker.
        if request.url.path == '/loadcoach/status':
            return await wire.handle_async_request(request)
        raise httpx.ConnectError('Compute went to sleep between reads.')
    wakes, requests = [], []
    front = build_turnstile(TurnstileSettings(compute='compute', data=str(data), machine_key_file=key_file,
        ports=(8442, 8444), wake_mac='bc:fc:e7:3d:90:6c', wait=.02),
        client=httpx.AsyncClient(transport=httpx.MockTransport(intermittent)),
        waker=lambda *args: wakes.append(args), users=users)
    async def observe(request):
        requests.append((request.url.path, request.headers.get('x-turnstile-no-wake')))
    coach, machine = door(front, 8442), door(front, 8444)
    for client in (coach, machine):
        client.event_hooks['request'].append(observe)
    settings = Settings(compute='http://compute', spotter='http://spotter', key=users.new_key('panel'), data=str(data))
    with TestClient(build_app(settings, coach, machine)):
        for _ in range(200):
            if sum(path == '/loadcoach/plugins/mirror' for path, _ in requests) >= 2:
                break
            time.sleep(.01)
        assert sum(path == '/loadcoach/plugins/mirror' for path, _ in requests) >= 2
        assert {'/loadcoach/status', '/loadcoach/plugins/mirror', '/loadcoach/alert-evidence', '/spotter/alert-evidence'} <= {path for path, _ in requests}
        assert all(header == '1' for _, header in requests), requests
        assert not wakes


def test_rename_from_users_page_and_case_insensitive_login(desk):
    browser, switch, users = desk
    assert landed(sign_in(browser, "PaT"))
    pat_key = browser.cookies["weightroom"]
    sign_in(browser, "jordan")
    assert account(browser, "pat")["user"]["why_not"] is None  # so its page offers Rename
    for name in ("sam", "Has Space"):
        refused = change_account(browser, "pat", do="rename", name=name)
        assert refused.status_code == 422 and users.exists("pat")
    renamed = change_account(browser, "pat", do="rename", name="alex")
    assert renamed.status_code == 200 and renamed.json() == {"said": "Renamed pat.", "name": "alex", "once": []}
    assert users.by_key(pat_key).name == "alex" and browser.get("/users/alex").status_code == 200
    assert "Wrong name or password" in sign_in(browser, "PAT").text
    assert landed(sign_in(browser, "AlEx"))
    assert change_account(browser, "alex", do="rename", name="other").status_code == 403
    sign_in(browser, "jordan")
    assert change_account(browser, "sam", do="rename", name="other").status_code == 403
    renamed = change_account(browser, "jordan", do="rename", name="admin2")
    assert renamed.status_code == 200 and landed(browser.get("/"))

    # With compute off the accounts are still here, with the same spelling and the same count of wrong tries.
    switch.off = True
    assert landed(sign_in(browser, "WaNdA")) and "compute is not answering" in browser.get("/account").text and browser.cookies["weightroom"].startswith("lc_")
    for name in ("WANDA", "wanda", "Wanda", "wAnda"):
        assert "Wrong name or password" in sign_in(browser, name, "wrong").text
    locked = sign_in(browser, "waNda", "wrong")  # the fifth wrong try locks the name, whatever its spelling
    assert locked.status_code == 429 and "Too many sign-in failures" in locked.text
    assert "Too many sign-in failures" in sign_in(browser, "WANda").text


def test_signing_in_is_checked_by_loadcoach_and_the_browser_gets_a_session(desk, tmp_path):
    browser, _, users = desk
    assert "Sign in" in browser.get("/").text  # nobody yet, so every page leads here
    background = browser.get('/strip', headers={'HX-Request': 'true'}, follow_redirects=False)
    assert background.status_code == 204 and background.headers['HX-Redirect'] == '/sign-in'
    assert background.headers['cache-control'] == 'no-store'
    assert not background.content  # no autofocus login form inside the telemetry fragment
    regular = browser.get('/strip', follow_redirects=False)
    assert regular.status_code == 303 and regular.headers['location'] == '/sign-in'

    wrong = sign_in(browser, "pat", "wrong horse")
    assert wrong.status_code == 401 and "Wrong name or password." in wrong.text
    home = sign_in(browser, "pat")
    assert landed(home)
    home = browser.get("/account")  # the Jinja frame, which pages not yet in the React console keep
    assert home.status_code == 200 and '>System</a>' in home.text
    # The categories stay in view. Section pages have a collapsible rail; the name opens the account menu.
    assert '<header class="sticky-top bg-body">' in home.text and 'pat</summary>' in home.text
    assert '<a class="dropdown-item" href="/account">My account</a>' in home.text and '<button class="dropdown-item">Sign out</button>' in home.text
    assert 'aria-controls="site-sidebar"' in home.text and home.text.count('<a class="dropdown-item" href="/account">') == 1  # the account is reached from the name, and from nowhere else
    key = browser.cookies["weightroom"]
    assert users.by_key(key).name == "pat" and users.by_key(key).until  # the cookie is pat's own session key, and it ends

    log = Log(str(tmp_path / "data" / "accounts.db")).read(user="pat")  # on record at the control node
    assert [event["what"] for event in log] == ["sign-in", "signed-in"] and log[-1]["at_front_from"] == "testclient"

    assert "Sign in" in browser.post("/sign-out").text
    assert users.by_key(key) is None and "weightroom" not in browser.cookies  # the key itself stopped working, not only the cookie


def test_a_first_sign_in_chooses_a_password_and_sets_up_a_code_on_the_same_page(desk):
    browser, _, users = desk
    temporary = users.temporary_password("pat")
    asked = sign_in(browser, "pat", temporary)
    assert "A password of your own" in asked.text and f'name="password" value="{temporary}"' in asked.text
    unequal = sign_in(browser, "pat", temporary, new_password="battery staple", new_again="battery stable")
    assert "not the same" in unequal.text
    assert landed(sign_in(browser, "pat", temporary, new_password="battery staple", new_again="battery staple"))
    browser.post("/sign-out")

    setup = sign_in(browser, "cleo")
    secret = re.search(r'<pre class="secret"[^>]*>(\w+)</pre>', setup.text).group(1)
    assert "authenticator app" in setup.text
    assert landed(sign_in(browser, "cleo", code=code_at(secret, int(time.time() // 30))))
    browser.post("/sign-out")
    assert "Code from your authenticator app" in sign_in(browser, "cleo").text and "secret" not in sign_in(browser, "cleo").text


def test_my_account_shows_and_changes_what_is_ones_own(desk):
    browser, _, users = desk
    sign_in(browser, "pat")
    account = browser.get("/account").text
    assert "plain" in account and "1 place" in account
    assert "No keys." in browser.get("/account/keys").text

    made = browser.post("/account/keys", data={"label": "<b>laptop</b>"})
    key = re.search(r'<pre class="secret"[^>]*>(lc_[\w-]+)</pre>', made.text).group(1)
    assert users.by_key(key).name == "pat"
    assert "&lt;b&gt;laptop&lt;/b&gt;" in made.text and "<b>laptop</b>" not in made.text  # what a person typed is never run as HTML
    assert made.history[0].status_code == 303
    refreshed = browser.get(str(made.url))
    assert key not in refreshed.text and len(users.listing('pat')[0]['keys']) == 1
    key_id = users.listing("pat")[0]["keys"][0]["id"]
    assert key not in browser.get("/account").text  # shown once
    assert "Key removed." in browser.post(f"/account/keys/{key_id}/remove").text and users.by_key(key) is None

    refused = browser.post("/account/password", data={"current_password": "wrong", "new_password": "another one", "new_again": "another one"})
    assert refused.status_code == 400 and "current password" in refused.text
    changed = browser.post("/account/password", data={"current_password": "correct horse", "new_password": "another one", "new_again": "another one"})
    assert "Password changed." in changed.text and landed(browser.get("/"))  # still signed in here
    browser.post("/sign-out")
    assert "Wrong name" in sign_in(browser, "pat").text and landed(sign_in(browser, "pat", "another one"))


def test_every_way_to_compute_goes_through_turnstile_on_this_machine(tmp_path):
    """Compute believes only what turnstile signs, so nothing on the page side may ask compute straight, benchmarks included."""
    (tmp_path / "weightroom.key").write_text("k")
    (tmp_path / "weightroom.toml").write_text('compute = "http://10.0.0.4:8442"\nkey_file = "weightroom.key"\nspotter = "http://10.0.0.4:8444"\n[turnstile]\nhost = "0.0.0.0"\n')
    app = build_app(load_settings(tmp_path / "weightroom.toml"))
    worker = app.state.benchmarks.state.worker.client
    assert str(worker.base_url).startswith("http://127.0.0.1:8442") and worker.headers["x-turnstile-no-wake"] == "1"


def test_with_compute_off_it_says_so_and_anyone_may_sign_in_since_the_accounts_are_here(desk, monkeypatch):
    browser, switch, _ = desk
    woken = []
    monkeypatch.setattr("weightroom.app.wake", lambda *sent: woken.append(sent))  # no packet leaves this machine
    sign_in(browser, "pat")
    session = browser.cookies["weightroom"]

    switch.off = True
    assert landed(browser.get("/"))
    off = browser.get("/account")
    assert off.status_code == 200 and "compute is not answering" in off.text  # every page says so
    assert "<b>Control node</b>" in browser.get("/pulse").text  # the pulse is the control node's; compute's notice is above
    assert browser.get("/api/v1/models").status_code == 403  # permissions are checked before the compute lookup
    assert browser.cookies["weightroom"] == session  # the sign-in is kept for when compute is back
    switch.off = False
    assert landed(browser.get("/")) and "compute is not answering" not in browser.get("/account").text
    assert said_by(browser.post("/wake")) == "Your group may not wake compute." and woken == []

    # Off again. Turnstile checks a password on this machine, so anyone may sign in, and see what compute last did.
    switch.off = True
    assert "Wrong name or password" in sign_in(browser, "wanda", "wrong horse").text
    assert landed(sign_in(browser, "pat")) and '<form method="post" action="/wake"' not in browser.get("/account").text
    assert landed(sign_in(browser, "wanda")) and "compute is not answering" in browser.get("/account").text
    # Waking compute is the one thing to do while it is off, for those whose group may.
    # The notice offers a node's own Wake button only for nodes with wake settings; the page's /wake still sends weightroom's packet.
    assert woken == []
    assert said_by(browser.post("/wake")).startswith("Asked compute to wake.") and woken == [("bc:fc:e7:3d:90:6c", "10.0.0.255")]

    # A superuser may do everything, which includes what the control node itself lets people do.
    assert said_by(sign_in(browser, "sam") and browser.post("/wake")).startswith("Asked compute to wake.") and len(woken) == 2

    # A cookie that is no session key is nobody.
    browser.cookies.clear()
    assert "Sign in" in browser.get("/", headers={"cookie": "weightroom=lc_made-up"}).text
    assert "Sign in" in browser.post("/wake", headers={"cookie": "weightroom=lc_made-up"}).text and len(woken) == 2  # and nobody wakes nothing


def test_front_owned_pages_remain_available_when_every_loadcoach_is_down(desk):
    browser, switch, _ = desk
    sign_in(browser, "jordan")
    switch.front.state.routing.reliability.record(
        999, "jordan", "saved-model", ("saved-id", "saved-fingerprint", ""), 0, "success")
    store = browser.app.state.benchmarks.state.store
    number = store.create("jordan", "saved-model", "load")
    store.activate(number, {"fingerprint": "saved-fingerprint", "subject": {"values": {}},
                            "environment": {"engine": "saved", "engine_hash": "saved", "machine": {}}})
    store.keep(number, "load-1", {"context_tokens": 2048, "success": True, "load_seconds": 2.0}, "", "")
    store.finish(number, "completed")
    store.synced(number)
    switch.off = True
    paths = (
        "/", "/account", "/account/appearance", "/account/logs", "/chat", "/collections", "/api/v1/collections", "/workflows", "/api/v1/workflows",
        "/benchmarks", "/benchmarks/runs", "/api/v1/benchmarks/runs", "/benchmarks/node-measurements?kind=embedding", "/api/v1/benchmarks/node-measurements?kind=embedding", "/benchmarks/results",
        "/benchmarks/compare", "/api/v1/benchmarks/compare", "/benchmarks/manage", "/api/v1/benchmarks/manage", f"/benchmarks/run/{number}", f"/api/v1/benchmarks/run/{number}", "/usage", "/requests?completed=1", "/batches", "/log", "/reliability",
        "/status", "/telemetry", "/models", "/compute-nodes", "/chat/images", "/chat/music", "/chat/sounds", "/chat/speech", "/alerts", "/schedules", "/api/v1/schedules", "/users", "/groups", "/tools",
        "/plugins", "/plugins/activity", "/backups", "/api/v1/backups", "/databases", "/settings", "/docs",
    )
    unavailable = [(path, response.status_code) for path in paths if (response := browser.get(path)).status_code != 200]
    assert not unavailable, unavailable
    assert "Saved benchmark results remain available" in browser.get("/api/v1/benchmarks/runs").json()["catalogue_warning"]
    assert browser.get(f"/api/v1/benchmarks/run/{number}").json()["detail"]["model"] == "saved-model"
    # The control node keeps its last fleet inventory, so saved evidence for a model it no longer lists is historical.
    reliability = browser.get("/api/v1/reliability?fingerprints=all").json()
    assert [(row["model"], row["current"]) for row in reliability["rows"]] == [("saved-model", False)]


def test_a_form_sent_from_another_site_is_refused(desk):
    browser, _, _ = desk
    elsewhere = {"origin": "http://evil.example"}
    assert browser.post("/sign-in", data={"name": "pat", "password": "correct horse"}, headers=elsewhere).status_code == 403
    sign_in(browser, "pat")
    assert browser.post("/account/keys", data={"label": "x"}, headers=elsewhere).status_code == 403
    assert browser.post("/account/keys", data={"label": "x"}, headers={"origin": "http://testserver"}).status_code == 200


def test_the_settings_file_names_where_the_key_is(tmp_path):
    (tmp_path / "weightroom.key").write_text("lc_the_key\n")
    file = tmp_path / "weightroom.toml"
    file.write_text('compute = "http://192.168.1.20:8442"\nkey_file = "weightroom.key"\nhost = "0.0.0.0"\ndata = "kept"\n')
    settings = load_settings(file)
    assert (settings.compute, settings.key, settings.host, settings.port) == ("http://192.168.1.20:8442", "lc_the_key", "0.0.0.0", 8440)
    assert (settings.mock_input_rate, settings.mock_output_rate) == (2.0, 10.0)
    assert settings.third_party_services == ("ollama", "docker")
    assert settings.data == str(tmp_path / "kept") and not settings.secure
    # turnstile reads the same file. Its own part is not weightroom's, and what wakes compute is shared.
    file.write_text('compute = "http://c:1"\nkey_file = "weightroom.key"\nwake_mac = "bc:fc:e7:3d:90:6c"\n[turnstile]\nports = [8442]\n')
    assert (load_settings(file).wake_mac, load_settings(file).wake_address) == ("bc:fc:e7:3d:90:6c", "255.255.255.255")
    # So is turnstile's inventory of further compute machines: a control node that lists them must still start.
    file.write_text('compute = "http://c:1"\nkey_file = "weightroom.key"\nmachines_poll_seconds = 5\n[machines.cpu]\ncompute = "http://127.0.0.1:9442"\nmachine_key_file = "cpu.key"\n')
    assert load_settings(file).compute == "http://c:1"
    # Removed deployment-page settings must not prevent an existing installation from starting.
    with file.open('a') as legacy:
        legacy.write('\n[deploy.nodes.old]\nssh = "obsolete host"\n')
    assert 'deploy' not in load_settings(file).file

    # `compute` is retired (the nodes are turnstile's [machines.NAME]), so a file without it still starts.
    file.write_text('key_file = "weightroom.key"\n')
    assert load_settings(file).compute == ""
    for wrong in ('compute = "http://x"\n', 'compute = "http://x"\nkey_file = "nowhere"\n', 'compute = "x"\nkey_file = "weightroom.key"\ncolour = 1\n', 'compute = "http://x"\nkey_file = "weightroom.key"\nmock_input_rate = -1\n', 'compute = "http://x"\nkey_file = "weightroom.key"\nthird_party_services = ["docker", "other"]\n'):
        file.write_text(wrong)
        with pytest.raises(SystemExit):
            load_settings(file)
    static = Path(__file__).parent.parent / "weightroom/static"  # the two files that are not ours, exactly as fetched
    assert (static / "htmx.min.js").stat().st_size == 50917 and "Tabler v1.4.0" in (static / "tabler.min.css").read_text()


DISABLED = "<fieldset disabled>"  # what a page wraps its forms in when LoadCoach would refuse them all


def test_ticks_become_what_an_account_is_given_and_what_is_taken_from_it():
    known = {"abilities": ABILITIES, "own_key": sorted(OWN_KEY)}
    others = sorted(set(ABILITIES) - OWN_KEY - {"superuser"})
    assert of_its_own(["load", "lock"], ["load", "hosted"], known) == {"add": ["lock"], "remove": ["hosted"]}
    assert of_its_own(["load"], ["load"], known) == {"add": [], "remove": []}
    # The one word is given, not everything it stands for. Ticked on an account whose group has it, nothing differs.
    assert of_its_own(["superuser", *others, "front-wake", "sign-in"], ["load"], known) == {"add": ["sign-in", "superuser"], "remove": []}
    assert of_its_own(["superuser", *others, "front-wake"], ["superuser"], known) == {"add": [], "remove": []}
    # Unticked on such an account, the word is taken away, and what the control node read into it is given by name.
    assert of_its_own([*others, "front-wake"], ["superuser"], known) == {"add": ["front-wake"], "remove": ["superuser"]}
    assert of_its_own([one for one in others if one != "power"], ["superuser"], known) == {"add": [], "remove": ["power", "superuser"]}


def test_the_users_page_adds_an_account_and_its_own_page_changes_it(desk):
    browser, _, users = desk
    sign_in(browser, "pat")
    assert "/users" not in menu(browser) and browser.get("/users").status_code == 403 and browser.get("/api/v1/users").status_code == 403
    browser.post("/sign-out")
    sign_in(browser, 'jordan')
    assert "/users" in menu(browser) and browser.get("/users").status_code == 200 and browser.get("/users/pat").status_code == 200
    # Every account in the directory; /users chooses the first.
    listed = account(browser)
    assert [one["name"] for one in listed["accounts"]] == sorted(users.listing()[i]["name"] for i in range(len(users.listing())))
    assert listed["user"]["name"] == listed["accounts"][0]["name"] and account(browser, "pat")["user"]["name"] == "pat"
    cleo = next(one for one in listed["accounts"] if one["name"] == "cleo")
    assert (cleo["group"], cleo["kind"], cleo["state"]) == ("careful", "person", "active")

    # Added for a person: a temporary password and no key, shown this once.
    wrong = browser.post("/api/v1/users", json={"name": "Ada L", "group": "plain", "password": True})
    assert wrong.status_code == 422 and "a user name is lowercase letters" in wrong.json()["error"]["message"]
    added = browser.post("/api/v1/users", json={"name": "ada", "group": "plain", "password": True})
    assert added.status_code == 201 and added.json()["said"] == "Added ada." and [one["what"] for one in added.json()["once"]] == ["Temporary password"]
    secret = added.json()["once"][0]["secret"]
    assert (users.listing("ada")[0]["password"], users.listing("ada")[0]["keys"]) == ("temporary", []) and secret not in browser.get("/api/v1/users?name=ada").text

    # Its page: what it asked for over three spans, the last of which can be chosen.
    page = account(browser, "ada")
    assert [row["days"] for row in page["user"]["usage"]] == [1, 7, 28] and account(browser, "ada", days=3)["user"]["usage"][-1]["days"] == 3
    assert page["user"]["state"] == "invited" and "It has not signed in yet to choose its own password." in page["user"]["attention"]
    # Someone who may read the log is shown its last 30 days.
    assert len(page["activity"]["days"]) >= 30
    # A tick for every ability: its group's are ticked and marked, and one the person looking may not do is greyed.
    box = ticks(page)
    assert box["load"]["ticked"] and box["load"]["group"] and not box["lock"]["ticked"] and box["superuser"]["greyed"] and not box["lock"]["greyed"]
    assert page["user"]["why_not"] is None

    # Ticks are turned into what it is given and what is taken away. Ticked as its group is, it has nothing of its own again.
    saved = change_account(browser, "ada", do="save", can=["lock", "see-log"])
    assert saved.json()["said"] == "Saved." and users.own("ada") == {"add": ["lock", "see-log"], "remove": ["load"]}
    row = next(one for one in account(browser)["accounts"] if one["name"] == "ada")
    assert (row["kind"], row["state"], bool(row["attention"]), row["custom"]) == ("person", "invited", True, True)
    change_account(browser, "ada", do="save", can=["load"])
    assert users.own("ada") == {} and not next(one for one in account(browser)["accounts"] if one["name"] == "ada")["custom"]

    # The page's one form saves its abilities, limits and tools together.
    together = change_account(browser, "ada", do="save", can=["load", "lock"], fewer=True, model=["small"], max_requests="2", add_tools="code__diff")
    assert together.status_code == 200 and users.own("ada") == {"add": ["lock"], "models": ["small"], "max_requests": 2, "add_tools": ["code__diff"]}
    change_account(browser, "ada", do="save", can=["load"])
    assert users.own("ada") == {}

    # Tighter than its group, and what LoadCoach refuses is said in its words.
    change_account(browser, "ada", do="save", can=["load"], fewer=True, model=["small"], max_requests="2", max_sensitivity="normal", priority="high")
    assert users.own("ada") == {"models": ["small"], "max_requests": 2, "max_sensitivity": "normal", "priority": "high"}
    assert users.by_name("ada").group.priority == "high" and account(browser, "ada")["user"]["own"]["models"] == ["small"] and "small" in account(browser, "ada")["models"]
    refused = change_account(browser, "ada", do="save", can=["load"], max_requests="0")
    assert refused.status_code == 422 and refused.json()["error"]["message"] == "max_requests must be a whole number, 1 or more."
    change_account(browser, "ada", do="save", can=["load"])
    assert users.own("ada") == {}

    # Its group, its password, its keys, and whether it is enabled.
    change_account(browser, "ada", do="group", group="careful")
    assert users.listing("ada")[0]["group"] == "careful" and "No group named" in change_account(browser, "ada", do="group", group="nobody").json()["error"]["message"]
    again = change_account(browser, "ada", do="password-new").json()
    assert again["said"] == "Done." and again["once"][0]["what"] == "Temporary password" and again["once"][0]["secret"] != secret
    made = change_account(browser, "ada", do="keys-add", label="laptop").json()
    key = made["once"][0]["secret"]
    assert made["once"][0]["what"] == "API key" and key.startswith("lc_") and users.by_key(key).name == "ada"
    assert [one["label"] for one in account(browser, "ada")["user"]["keys"]] == ["laptop"]
    change_account(browser, "ada", do="enabled-no")
    assert users.by_key(key) is None and account(browser, "ada")["user"]["state"] == "disabled"
    change_account(browser, "ada", do="enabled-yes")
    change_account(browser, "ada", do="keys-remove", key=users.listing("ada")[0]["keys"][0]["id"])
    assert users.listing("ada")[0]["enabled"] and users.by_key(key) is None and account(browser, "ada")["user"]["keys"] == []

    # One's own account, and one that may do more, are shown and cannot be changed. Sent anyway, LoadCoach refuses.
    mine, above = account(browser, "jordan")["user"]["why_not"], account(browser, "sam")["user"]["why_not"]
    assert "with the weightroom command" in mine and "sam may do more than you" in above
    forced = change_account(browser, "sam", do="password-new")
    assert forced.status_code == 403 and "sam may do more than you" in forced.json()["error"]["message"] and users.listing("sam")[0]["password"] is True
    assert change_account(browser, "sam", do="nothing").status_code == 400

    removed = change_account(browser, "ada", do="remove")
    assert removed.json() == {"said": "Removed ada.", "name": None, "once": []} and not users.exists("ada")
    assert browser.get("/users/ada").status_code == 404 and browser.get("/api/v1/users?name=ada").status_code == 404

    # Someone who can do everything hands out anything, and the one word for it is what is kept.
    browser.post("/sign-out")
    sign_in(browser, "sam")
    assert not ticks(account(browser, "pat"))["superuser"]["greyed"]
    # Their own account is theirs to change too, all but disabling and removing it.
    mine = account(browser, "sam")
    assert mine["user"]["why_not"] is None and mine["me"] == "sam"
    change_account(browser, "sam", do="save", can=[name for name, row in ticks(mine).items() if row["ticked"]], priority="high")
    assert users.own("sam") == {"priority": "high"}
    assert change_account(browser, "sam", do="enabled-no").status_code == 403 and users.listing("sam")[0]["enabled"]
    change_account(browser, "pat", do="save", can=["superuser", "load", "power"])
    assert users.own("pat") == {"add": ["superuser"]} and "power" in users.listing("pat")[0]["can"]
    assert ticks(account(browser, "pat"))["front-wake"]["ticked"]  # the control node's own abilities come with the word


def test_the_groups_page_adds_a_group_and_its_own_page_changes_it(desk):
    browser, _, users = desk
    sign_in(browser, "pat")
    assert "/groups" not in menu(browser) and browser.get("/groups").status_code == 403 and browser.get("/api/v1/groups").status_code == 403
    browser.post("/sign-out")
    sign_in(browser, 'jordan')
    assert "/groups" in menu(browser) and browser.get("/groups").status_code == 200 and browser.get("/groups/plain").status_code == 200
    assert browser.get("/groups/nobody").status_code == 404
    # A directory of every group beside the first one's page.
    listed = group_view(browser)
    assert len(listed["groups"]) == len(GROUPS) and "plain" in [one["name"] for one in listed["groups"]] and listed["group"]["name"] == listed["groups"][0]["name"]
    plain = next(one for one in listed["groups"] if one["name"] == "plain")
    assert plain["filters"][:2] == ["editable", "members"] and any(one["superuser"] for one in listed["groups"]) and listed["may"] == {"users": True, "add": True, "log": True}

    wrong = browser.post("/api/v1/groups", json={"name": "Read ers"})
    assert wrong.status_code == 422 and "A group name is lowercase letters" in wrong.json()["error"]["message"]
    added = browser.post("/api/v1/groups", json={"name": "readers"})
    assert added.status_code == 201 and "It allows nothing yet" in added.json()["said"] and users.groups.stored("readers") == {}
    assert "already a group named" in browser.post("/api/v1/groups", json={"name": "readers"}).json()["error"]["message"]

    # Every setting is saved as one thing.
    form = {"do": "save", "can": ["load", "lock"], "model": ["small", "big"], "priority": "low", "max_sensitivity": "sensitive", "max_requests": "2", "max_lock": "60",
            "max_hosted_spend": "1.5", "session_hours": "8", "offline_days": "0", "second_step": True}  # fmt: skip
    saved = change_group(browser, "readers", **form)
    assert saved.json() == {"said": "Saved.", "name": "readers"} and users.groups.stored("readers") == {
        "can": ["load", "lock"], "models": ["small", "big"], "priority": "low", "max_sensitivity": "sensitive", "max_requests": 2, "max_lock": 60,
        "max_hosted_spend": 1.5, "session_hours": 8, "offline_days": 0, "second_step": True}  # fmt: skip
    page = group_view(browser, "readers")["group"]
    assert page["max_hosted_spend"] == 1.5 and "big" in page["models_offered"] and page["members"] == [] and page["why_not"] is None
    assert {row["name"] for row in page["limits_rows"]} and all(row["value"] == "" and row["placeholder"].startswith("Inherit: ") for row in page["limits_rows"])
    # A save from a page opened before another change is refused, keeping what was kept (QA-045).
    opened = page["revision"]
    assert group_view(browser, "readers")["group"]["revision"] == opened  # stable while nothing changes
    assert change_group(browser, "readers", **{**form, "priority": "high", "revision": opened}).status_code == 200
    stale = change_group(browser, "readers", **{**form, "session_hours": "2", "revision": opened})
    assert stale.status_code == 409 and "changed elsewhere after this page opened, so nothing was saved" in stale.json()["error"]["message"]
    assert users.groups.stored("readers")["priority"] == "high" and users.groups.stored("readers")["session_hours"] == 8
    fresh = group_view(browser, "readers")["group"]["revision"]
    assert fresh != opened and change_group(browser, "readers", **{**form, "session_hours": "2", "revision": fresh}).status_code == 200
    change_group(browser, "readers", **form)
    # The whole page is saved together, its tools with it.
    tooled = change_group(browser, "readers", **{**form, "tools": "nas__*"})
    assert tooled.status_code == 200 and users.groups.stored("readers")["tools"] == ["nas__*"]
    change_group(browser, "readers", **{**form, "every_tool": True, "tools": ""})
    assert users.groups.stored("readers")["tools"] == "*"
    # Content limits: a whole number overrides the global one; blank inherits it.
    limit = page["limits_rows"][0]["name"]
    change_group(browser, "readers", **form, limits={limit: "3"})
    assert users.groups.stored("readers")["limits"] == {limit: 3} and group_view(browser, "readers")["group"]["limits_rows"][0]["value"] == "3"
    assert change_group(browser, "readers", **form, limits={limit: "x"}).status_code == 422
    change_group(browser, "readers", **form, limits={limit: ""})
    assert not users.groups.stored("readers").get("limits")
    every = change_group(browser, "readers", **{**form, "can": ["load"], "every": True})
    assert every.status_code == 200 and users.groups.stored("readers")["models"] == "*"
    # What LoadCoach refuses is said in its words.
    refused = change_group(browser, "readers", **{**form, "max_requests": "-1", "every": True})
    assert refused.status_code == 422 and "must be 0 or more" in refused.json()["error"]["message"] and users.groups.stored("readers")["max_requests"] == 2
    too_much = change_group(browser, "readers", **{**form, "can": ["load", "superuser"]})
    assert too_much.status_code in (403, 422) and "which you may not do yourself" in too_much.json()["error"]["message"]

    # One's own group, and one that allows more, are shown and cannot be changed.
    mine, above = group_view(browser, "admin")["group"], group_view(browser, "superuser")["group"]
    assert "Nobody changes the group they are in" in mine["why_not"] and mine["state"] == "read-only" and {"name": "jordan", "kind": "person"}.items() <= mine["members"][0].items()
    assert "allows more than you may" in above["why_not"]

    # Every member can be moved together, after which the empty group can be removed.
    users.add("ada", "readers")
    assert [one["name"] for one in group_view(browser, "readers")["group"]["members"]] == ["ada"]
    in_use = change_group(browser, "readers", do="remove")
    assert in_use.status_code == 409 and "Move them to another group first" in in_use.json()["error"]["message"]
    users.add("bob", "readers")
    moved = change_group(browser, "readers", do="move-members", group="plain")
    assert moved.json()["said"] == "Moved 2 members to plain." and users.listing("ada")[0]["group"] == users.listing("bob")[0]["group"] == "plain"
    removed = change_group(browser, "readers", do="remove")
    assert removed.json() == {"said": "Removed readers.", "name": None} and "readers" not in users.groups and browser.get("/groups/readers").status_code == 404

    # "superuser" ticked is kept as the one word, whatever else is ticked beside it.
    browser.post("/sign-out")
    sign_in(browser, "sam")
    browser.post("/api/v1/groups", json={"name": "owners"})
    change_group(browser, "owners", do="save", can=["superuser", "load", "power", "front-wake", "sign-in"], every=True, priority="normal", max_sensitivity="restricted")
    assert users.groups.stored("owners")["can"] == ["sign-in", "superuser"] and users.groups.stored("owners")["models"] == "*"


def test_the_models_page_is_for_those_who_may_manage_models(desk):
    browser, _, _ = desk
    assert "/models" not in menu(sign_in(browser, "pat") and browser)  # no link to a page that would refuse
    refused = browser.get("/api/v1/models")
    assert refused.status_code == 403 and refused.json()["error"]["message"] == "Your account may not add, change and remove models."
    browser.post("/sign-out")
    assert "/models" in menu(sign_in(browser, "jordan") and browser) and catalogue(browser) == {}


@pytest.mark.parametrize("cards, expected", [(None, "any"), ("", "any"), ("   ", "any"), ("any", "any"), ("0", "any"), ("1", "any"), ("all", "any")])
def test_new_model_defaults_to_any_card(desk, tmp_path, cards, expected):
    browser, _, _ = desk
    sign_in(browser, "jordan")
    file = tmp_path / "default.gguf"
    file.touch()
    form = {"name": "default", "file": str(file), "ctx": "2048"}
    if cards is not None:
        form["cards"] = cards
    added = add_model(browser, **form)
    assert added.status_code == 201 and added.json()["said"] == "Added default. It can be asked for from now on."
    assert Models(str(tmp_path / "loadcoach.db")).stored("default").get("gpus") == expected
    assert Models(str(tmp_path / "loadcoach.db")).stored("default")["allow_split"] is True


def test_a_model_is_added_edited_and_removed_from_its_one_page(desk, tmp_path):
    browser, _, _ = desk
    kept = Models(str(tmp_path / "loadcoach.db"))
    file = tmp_path / "small.gguf"
    file.write_bytes(b"x" * 3 * 2**20)
    sign_in(browser, "jordan")

    # Added from the list page. A name may hold a slash and a colon.
    half = add_model(browser, name="half", file=str(file), ctx="")
    assert half.status_code == 422 and "needs both" in half.json()["error"]["message"]
    added = add_model(browser, name="org/small:v1", file=str(file), ctx="4096", cards="1")
    assert added.status_code == 201 and added.json() == {"said": "Added org/small:v1. It can be asked for from now on.", "href": "/models/org/small:v1"}
    shown = model_view(browser, "/models/org/small:v1")
    assert shown["model"]["last_used"] is None and shown["model"]["size"] == 3 * 2**20
    assert shown["told"] is None and "could not be read as a model file" in shown["unread"]  # three megabytes of x is no model, and the page says so
    assert kept.stored("org/small:v1") == {"gpus": "any", "allow_split":True, "flags": {"model": str(file), "ctx-size": 4096}}
    again = add_model(browser, name="org/small:v1", file=str(file), ctx="1", cards="")
    assert again.status_code == 422 and "already a model named org/small:v1" in again.json()["error"]["message"]
    assert kept.stored("org/small:v1")["flags"]["ctx-size"] == 4096  # and the one that was there is untouched

    # Seed a legacy placement for the remaining editor coverage; creation uses automatic placement.
    kept.put("org/small:v1", {"gpus":1,"flags":{"model":str(file),"ctx-size":4096}})
    # Its page shows what is kept, and the defaults every model gets.
    its = model_view(browser, "/models/org/small:v1")
    column = its["columns"][0]
    assert column["showing"]["flags"]["ctx-size"] == 4096 and column["showing"]["gpus"] == 1 and column["defaults"]["flash-attn"] == "on"
    assert column["cards"] == ["A", "B"]
    fields = Form(its).fields
    assert ["placement_controls", "yes"] in fields and ["gpu", "yes"] in fields and ["keep_gpu_count", "1"] in fields and not any(name == "cards" for name, _ in fields)

    # A model on a card is offered the flag that puts all of it there. Ticked and saved, it is set, and offered no more.
    assert [one["flag"] for one in column["suggestions"]] == ["gpu-layers"]  # one card: nothing to divide
    ticked = change_model(browser, "/models/org/small:v1", {"file": str(file), "ctx": "4096", "cards": "", "suggested": ["gpu-layers=all", "tensor-split=[1, 1]"], "do": "save"})
    assert ticked.json() == {"said": "Saved."}
    assert kept.stored("org/small:v1")["flags"] == {"model": str(file), "ctx-size": 4096, "gpu-layers": "all", "tensor-split": [1, 1]}
    assert model_view(browser, "/models/org/small:v1")["columns"][0]["suggestions"] == []
    # On both cards, and without them: the division over the cards is offered too. On the processor alone, nothing is.
    change_model(browser, "/models/org/small:v1", {"file": str(file), "ctx": "4096", "cards": "", "do": "save"})
    both = model_view(browser, "/models/org/small:v1")["columns"][0]["suggestions"]
    assert [(one["flag"], one["value"]) for one in both] == [("gpu-layers", "all"), ("tensor-split", [1, 1])] and "evenly over its 2 cards" in both[1]["why"]
    change_model(browser, "/models/org/small:v1", {"file": str(file), "ctx": "4096", "cards": "0", "do": "save"})
    assert model_view(browser, "/models/org/small:v1")["columns"][0]["suggestions"] == []
    change_model(browser, "/models/org/small:v1", {"file": str(file), "ctx": "4096", "cards": "1", "do": "save"})

    # Edited: rows of flag and value. A leading dash is dropped, a row with no value takes the flag away.
    form = {"file": str(file), "ctx": "8192", "placement_controls": "yes", "gpu": "yes", "gpu_card": ["A", "B"], "allow_split": "yes",
            "flag": ["parallel", "temp", "--top-k", "tensor-split", "embedding", "gone", ""],
            "value": ["2", "0.7", "20", "[1, 1]", "true", "", ""], "do": "save"}  # fmt: skip
    saved = change_model(browser, "/models/org/small:v1", form)
    assert saved.json() == {"said": "Saved."}
    assert kept.stored("org/small:v1") == {"gpus": ["A", "B"], "allow_split": True, "flags": {
        "model": str(file), "ctx-size": 8192, "parallel": 2, "temp": 0.7, "top-k": 20, "tensor-split": [1, 1], "embedding": True}}  # fmt: skip
    fields = Form(model_view(browser, "/models/org/small:v1")).fields
    assert ["gpu_card", "A"] in fields and ["gpu_card", "B"] in fields
    assert ["value", "[1, 1]"] in fields and ["embedding", "yes"] in fields  # --embedding has its own control rather than a flag row
    assert ["flag", "tensor-split"] in fields

    # What LoadCoach refuses is said in its words; what was typed stays in the page's draft.
    refused = change_model(browser, "/models/org/small:v1", {**form, "gpu_card": "C", "ctx": "16384"})
    assert refused.status_code == 422 and "gpus must be" in refused.json()["error"]["message"]
    assert kept.stored("org/small:v1")["flags"]["ctx-size"] == 8192

    # The list, and the model's state, which the page asks for again by itself.
    kept.put("lost", {"gpus": 0, "flags": {"model": "/no/such/file.gguf", "ctx-size": 1}})
    listed = catalogue(browser)
    assert listed["org/small:v1"]["href"] == "/models/org/small:v1" and listed["org/small:v1"]["contexts"] == [8192]
    assert listed["lost"]["placements"][0]["state"] == "missing" and listed["lost"]["placements"][0]["copy"]["size"] is None
    state = browser.get("/api/v1/models/org/small:v1?part=state").json()
    assert set(state) == {"model", "build", "file_href"} and state["model"]["flags"]["model"] == str(file)

    assert browser.get("/models/nobody").status_code == 404 and browser.get("/api/v1/models/nobody").status_code == 404
    # Renamed from among its settings. A name that is taken is refused, with the reason.
    taken = change_model(browser, "/models/org/small:v1", {"do": "rename", "to": "lost"})
    assert taken.status_code == 422 and "There is already a model named" in taken.json()["error"]["message"]
    renamed = change_model(browser, "/models/org/small:v1", {"do": "rename", "to": "small-v1"}).json()
    assert renamed["href"] == "/models/small-v1" and renamed["said"].startswith("Renamed org/small:v1 to small-v1.")
    assert kept.names() == ["lost", "small-v1"] and browser.get("/models/org/small:v1").status_code == 404

    removed = change_model(browser, "/models/small-v1", {"do": "remove"}).json()
    assert removed["said"] == "Removed small-v1. Its file is left where it is."
    assert removed["href"] == "/models?" + urlencode({"said": "Removed small-v1. Its file is left where it is."})
    assert kept.stored("org/small:v1") is None and file.exists()


def gguf(path, **told):
    """Write a small file laid out as a .gguf begins: its facts, and no weights."""
    text = lambda value: struct.pack("<Q", len(value.encode())) + value.encode()  # noqa: E731
    fact = lambda key, value: text(key) + (struct.pack("<I", 8) + text(value) if isinstance(value, str) else struct.pack("<IQ", 10, value))  # noqa: E731
    Path(path).write_bytes(b"GGUF" + struct.pack("<IQQ", 3, 0, len(told)) + b"".join(fact(key.replace("__", "."), value) for key, value in told.items()))
    return str(path)


def test_a_model_page_lists_every_flag_llama_server_knows(live_desk):
    browser, _, _ = live_desk
    sign_in(browser, "jordan")
    view = model_view(browser, "/models/small")
    # The settings matrix: one column per node holding a copy.
    assert view["kind"] == "llm" and [column["machine"] for column in view["columns"]] == ["compute"]
    listed = {flag["name"]: flag for flag in view["every"]["flags"]}
    assert listed["flash-attn"]["takes"] == "[on|off|auto]" and "help" not in listed  # a flag that cannot be saved is not offered
    switches = [flag for flag in listed.values() if not flag.get("takes")]
    assert any("--no-kv-offload" in flag.get("also", []) for flag in switches) and view["every"]["ours"]  # a switch, and flags that are not the model's to set
    fields = Form(view).fields
    assert ["flag", "temp"] in fields and fields[fields.index(["flag", "reasoning"]) + 1] == ["value", ""]  # Runtime default
    # Dedicated and owned flags are not offered as generic flags: web/src/pages/model-configuration.test.tsx.


def test_the_files_page_lists_every_file_and_a_model_page_shows_what_its_file_says(desk, tmp_path):
    browser, _, _ = desk
    folder = tmp_path / "models"
    folder.mkdir()
    used = gguf(folder / "In-Use.Q4.gguf", general__name="In Use", general__architecture="tiny", tiny__context_length=4096, tiny__block_count=12,
                tokenizer__chat_template="{% if tools %}{% endif %}")  # fmt: skip
    fresh = gguf(folder / "Fresh-Download.Q8.gguf", general__name="Fresh <b>Download</b>", general__architecture="tiny", general__size_label="7B", tiny__context_length=32768)
    Models(str(tmp_path / "loadcoach.db")).put("mine", {"gpus": 1, "flags": {"model": used, "ctx-size": 2048}})

    assert 'href="/files"' not in sign_in(browser, "pat").text and browser.get("/files").status_code == 403
    browser.post("/sign-out")
    sign_in(browser, "jordan")
    assert "/files" in menu(browser, "/models")  # Files belongs to the Models category's rail.

    found = browser.get("/api/v1/files").json()["found"]
    # One kind of model storage: no cache to clear or consolidate, and no tier to choose.
    for retired in ("clear-cache", "consolidate-cache", "cleanup-nodes"):
        assert browser.post("/api/v1/files", json={"do": retired}).status_code == 400
    groups = [group for node in found["nodes"] for group in node["place_groups"]]
    assert any(str(folder) in group["root"] or any(place["folder"] == str(folder) for place in group["places"]) for group in groups)
    assert all(place["total"] >= place["free"] for group in groups for place in group["places"])  # the room on each drive
    rows = {row["name"]: row for row in found["library"]}
    assert {"Fresh-Download.Q8.gguf", "In-Use.Q4.gguf"} <= set(rows)
    assert any(box.get("used") for box in rows["In-Use.Q4.gguf"]["cells"].values())  # "in use" by its box
    assert rows["Fresh-Download.Q8.gguf"]["facts"]["name"] == "Fresh <b>Download</b>"  # text like any other; React writes it as text
    assert {column["name"] for column in found["library_columns"]}  # the Storage view's places

    # "Add model" beside a file no model uses opens the Add form with the file in it (web/src/pages/Files.tsx draws the link).
    assert browser.get("/models?" + urlencode({"file": fresh, "trained": 32768})).status_code == 200  # the React page picks the file once Add model lists it (web/src/pages/models.test.tsx)
    offered = browser.get("/api/v1/models/editor").json()["files"]
    assert any(file["path"] == fresh and file["machine"] == "compute" and file["facts"].get("trained_context", file["facts"].get("context")) == 32768 for file in offered)

    # A model's page shows what its file says, and leads to the file's own page, which shows the same.
    its = model_view(browser, "/models/mine")
    facts = its["told"]["facts"]
    assert facts["name"] == "In Use" and facts["trained_context"] == 4096 and facts["takes_tools"] and not facts["thinking_switch"]
    assert "tiny.block_count" in its["told"]["metadata"] and len(its["told"]["metadata"]) == 5
    assert its["file_href"] == "/file?path=" + used
    assert browser.get(its["file_href"]).status_code == 200  # the React file page
    one = browser.get("/api/v1/file", params={"path": used}).json()
    assert "tiny.block_count" in dict(one["told"]["metadata"]) and one["file"]["used_by"] == ["mine"]  # in use: the page offers no way to delete it
    assert browser.get("/api/v1/file", params={"path": "/etc/passwd"}).status_code == 404


def test_a_file_is_moved_and_deleted_from_its_own_page(desk, tmp_path):
    browser, _, _ = desk
    fast, slow = tmp_path / "fast", tmp_path / "slow"
    fast.mkdir(), slow.mkdir()
    used = gguf(fast / "used.gguf", general__name="Used", general__architecture="tiny", tiny__context_length=4096)
    spare = gguf(fast / "spare.gguf", general__name="Spare")
    kept = Models(str(tmp_path / "loadcoach.db"))
    kept.put("mine", {"gpus": 1, "flags": {"model": used, "ctx-size": 2048}})
    # No places are named in this LoadCoach, so the places are the folders its models are in. One model in each keeps both.
    for folder in (fast, slow):
        kept.put(f"stays-{folder.name}", {"gpus": 1, "flags": {"model": gguf(folder / "stays.gguf", general__name="Stays"), "ctx-size": 2048}})
    sign_in(browser, "jordan")

    page = browser.get("/api/v1/file", params={"path": used}).json()
    assert str(slow) in [place["name"] for place in page["places"]]  # the other place to copy or move to
    moved = browser.post("/api/v1/file", json={"path": used, "to": str(slow), "do": "move"})
    assert moved.status_code == 200 and f"Moving used.gguf to {slow}." in moved.json()["said"], moved.text
    deadline = time.monotonic() + 5
    while (fast / "used.gguf").exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert (slow / "used.gguf").exists() and kept.stored("mine")["flags"]["model"] == str(slow / "used.gguf")  # its model followed it
    again = browser.post("/api/v1/file", json={"path": str(slow / "used.gguf"), "to": str(slow), "do": "move"})
    assert again.status_code == 422 and "already has a file named used.gguf" in again.json()["error"]["message"]  # LoadCoach's own words

    # Deleting needs the file's name typed, and LoadCoach is the one that checks it.
    assert not browser.get("/api/v1/file", params={"path": spare}).json()["file"].get("used_by")
    wrong = browser.post("/api/v1/file", json={"path": spare, "name": "spare", "do": "delete"})
    assert wrong.status_code == 422 and "give its file name exactly: spare.gguf" in wrong.json()["error"]["message"] and Path(spare).exists()
    gone = browser.post("/api/v1/file", json={"path": spare, "name": "spare.gguf", "do": "delete"})
    assert "Deleted spare.gguf." in gone.json()["said"] and gone.json()["href"] == "/files" and not Path(spare).exists()
    assert "spare.gguf" not in {row["name"] for row in browser.get("/api/v1/files").json()["found"]["library"]}


@pytest.fixture
def live_desk(tmp_path, monkeypatch):
    """weightroom in front of a LoadCoach that really runs, on a port of its own, with a stand-in for llama-server.

    The other fixture reaches LoadCoach without a network, which is quicker but leaves its line
    standing still. Here requests are really answered, so there is something to watch and to stop.
    """
    monkeypatch.setattr("weightroom.app.LOOK_EVERY", 0.05)
    monkeypatch.chdir(tmp_path)
    fake = tmp_path / "llama-server"
    fake.write_text(f"#!/bin/sh\nexec {sys.executable} {Path(__file__).with_name('fake_llama_server.py')} \"$@\"\n")
    fake.chmod(0o755)
    # Two made-up cards of 16000 MiB, and a stand-in for nvidia-smi that answers for them. See fake_nvidia_smi.py.
    cards, smi = tmp_path / "cards", tmp_path / "nvidia-smi"
    cards.mkdir()
    monkeypatch.setenv("FAKE_CARDS", str(cards))
    smi.write_text(f"#!/bin/sh\nexec {sys.executable} {Path(__file__).with_name('fake_nvidia_smi.py')} \"$@\"\n")
    smi.chmod(0o755)
    (tmp_path / "small.gguf").touch(), (tmp_path / "tiny.gguf").touch()
    database, port = str(tmp_path / "loadcoach.db"), free_port()
    (tmp_path / "data").mkdir()
    users = Users(str(tmp_path / "data" / "accounts.db"), GROUPS)  # the accounts are the control node's, beside weightroom's data
    for name, group in (("jordan", "admin"), ("pat", "plain"), ("cam", "plain"), ("panel", "front")):
        users.add(name, group)
        if name != "panel":
            users.change(name, password="correct horse")
    # `mib` is what the stand-in for llama-server then uses of its card.
    models = {name: {"gpus": 1, "flags": {"model": f"{name}.gguf", "ctx-size": 2048, "mib": mib}} for name, mib in (("small", 3000), ("tiny", 1000))}
    # Compute at 127.0.0.2 and turnstile at 127.0.0.1, on the same port, as on two machines.
    key = machine_key(tmp_path)
    loadcoach = build_loadcoach(Config(models=models, gpus=("GPU0", "GPU1"), database=database, llama_server=str(fake), port=port, nvidia_smi=str(smi),
                                       host="127.0.0.2", machine_key_file=key, front=f"http://127.0.0.1:{port}"))
    front = build_turnstile(TurnstileSettings(compute="127.0.0.2", data=str(tmp_path / "data"), machine_key_file=key, ports=(port,)), users=own_copy(users))
    servers = [uvicorn.Server(uvicorn.Config(app, host=host, port=port, log_level="warning")) for app, host in ((loadcoach, "127.0.0.2"), (front, "127.0.0.1"))]
    running = [threading.Thread(target=server.run) for server in servers]
    for thread in running:
        thread.start()
    while not all(server.started for server in servers):
        time.sleep(0.02)
    settings = Settings(compute="http://127.0.0.2", key=users.new_key("panel"), data=str(tmp_path / "data"), chat_model_url=f"http://127.0.0.1:{port}")
    with TestClient(build_app(settings, httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=httpx.Timeout(10, connect=2)))) as browser:
        yield browser, f"http://127.0.0.1:{port}", users
    for server in servers:
        server.should_exit = True
    for thread in running:
        thread.join()


def test_the_first_page_shows_what_compute_is_doing_and_one_request_has_one_page(live_desk):
    browser, compute, users = live_desk
    pat, cam = (httpx.Client(base_url=compute, headers={"authorization": "Bearer " + users.new_key(name)}, timeout=30) for name in ("pat", "cam"))
    sign_in(browser, "jordan")
    quiet = status_of(browser)
    assert quiet["live"] and not quiet["processing"] and not quiet["queued"]
    assert "GPU0" in [card["card"] for card in quiet["nodes"][0]["cards"]] and not quiet["nodes"][0]["loaded"] and not quiet["nodes"][0]["lock"]

    # Pat's request thinks for a long time. Cam's waits behind it.
    answers = []
    looping = threading.Thread(target=lambda: answers.append(pat.post("/v1/chat/completions", json={"model": "small", "drip": 20})))
    looping.start()
    deadline = time.monotonic() + 5
    while not status_of(browser)["processing"] and time.monotonic() < deadline:
        time.sleep(0.05)
    waiting = threading.Thread(target=lambda: answers.append(cam.post("/v1/chat/completions", json={"model": "small"})))
    waiting.start()
    while not status_of(browser)["queued"] and time.monotonic() < deadline:
        time.sleep(0.05)

    status = status_of(browser)
    assert [model["href"] for model in status["nodes"][0]["loaded"]] == ["/models/small"]
    assert [(row["user"], row["description"]) for row in status["processing"]] == [("pat", "being answered")]
    assert [(row["user"], row["description"]) for row in status["queued"]] == [("cam", "waiting")]
    number = str(status["processing"][0]["id"])

    assert browser.get(f"/requests/{number}").status_code == 200  # the React console's page
    its = browser.get(f"/api/v1/requests/{number}").json()
    while "round 3." not in its["so_far"]["reasoning"]["tail"] and time.monotonic() < deadline:
        time.sleep(0.05)
        its = browser.get(f"/api/v1/requests/{number}").json()
    assert its["id"] == int(number) and its["state"] == "being answered" and its["may_stop"] and its["view"]["active"]
    assert "round 1. round 2. round 3." in its["so_far"]["reasoning"]["tail"]  # what it has been answered so far, read as it passes

    # Someone who is not pat and has no say sees neither the request nor a way to stop it.
    sign_in(browser, "cam")
    assert browser.get(f"/requests/{number}").status_code == 403 and status_of(browser)["others"] == 1  # pat's
    assert browser.get(f"/api/v1/requests/{number}").status_code == 403
    assert "Stopped" not in said_by(browser.post(f"/requests/{number}/stop"))
    sign_in(browser, "jordan")

    stopped = browser.post(f"/requests/{number}/stop", data={"back": "home"})
    assert said_by(stopped) == f"Stopped request {number}. The others carry on." and stopped.url.path == "/status"
    looping.join(), waiting.join()
    assert [answer.status_code for answer in answers] == [200, 200]  # pat's was cut short, cam's went ahead and was answered
    over = browser.get(f"/api/v1/requests/{number}").json()
    assert over["view"]["title"] == "The request ended: stopped." and over["ended"]["by"] == "jordan" and over["looked_at"]
    assert over["state"] is None and not over["may_stop"]  # over: no way to stop it, and the page stops following it
    sign_in(browser, "pat")
    assert f'<a href="/requests/{number}">request {number}</a>' in browser.get("/account/logs").text  # pat's own latest entries lead to the same page


def test_the_log_page_shows_what_is_on_record_and_a_request_page_what_was_said(live_desk):
    browser, compute, users = live_desk
    users.change("pat", group="tools")  # the request offers the model a tool
    pat = httpx.Client(base_url=compute, headers={"authorization": "Bearer " + users.new_key("pat")}, timeout=30)
    sent = {
        "model": "small", "temperature": 0.2, "tools": [{"type": "function", "function": {"name": "add"}}],
        "messages": [{"role": "system", "content": "Be brief."}, {"role": "user", "content": [{"type": "text", "text": "What is 2+2? <b>"}, {"type": "image_url", "image_url": {}}]}],
        "reply": {"choices": [{"message": {"content": "Four.", "reasoning_content": "Two and two.", "tool_calls": [{"id": "c1", "function": {"name": "add", "arguments": '{"a": 2}'}}]}, "finish_reason": "stop"}]},
    }  # fmt: skip
    number = pat.post("/v1/chat/completions", json=sent).headers["x-loadcoach-request-id"]

    # Its page, once it is over: what it was answered stays, and what was sent can be read.
    sign_in(browser, "pat")
    its = browser.get(f"/api/v1/requests/{number}").json()
    assert its["said"]["reasoning"] == "Two and two." and its["said"]["content"] == "Four."
    assert its["said"]["calls"][0]["tool"] == "add" and '"a": 2' in its["said"]["calls"][0]["arguments"]
    assert [message["content"] for message in its["sent"]["messages"]] == ["Be brief.", "What is 2+2? <b>\n[image_url, not shown]"]  # text, which the page escapes
    assert ["temperature", "0.2"] in its["sent"]["settings"] and its["sent"]["tools"] == ["add"] and its["looked_at"] == []

    # The log: one's own entries, each request leading to its one page.
    mine = browser.get("/api/v1/log?kind=request").json()["events"]
    assert f"/requests/{number}" in {event["record_url"] for event in mine} and {event["user"] for event in mine} == {"pat"}
    assert any(event["details"].get("status") == "200" for event in mine)
    assert browser.get("/api/v1/log/choices").json()["may_choose_user"] is False

    # Someone who may read everyone's: narrowed by what is asked for, which the page keeps in its address.
    sign_in(browser, "jordan")
    assert browser.get("/api/v1/log/choices").json()["may_choose_user"] is True
    assert "pat" in {event["user"] for event in browser.get("/api/v1/log").json()["events"]}  # jordan only signed in, and sign-ins are on record at the control node
    loaded = {event["title"] for event in browser.get("/api/v1/log?kind=model").json()["events"]}
    assert "model / loaded" in loaded and not any(title.startswith("request /") for title in loaded)
    assert {event["user"] for event in browser.get("/api/v1/log?kind=request&user=pat").json()["events"]} == {"pat"}
    back = browser.get("/api/v1/log?before=1&kind=request").json()
    assert back["events"] == [] and back["going_back"] is True  # gone back, the page stops refreshing

    # Reading what someone else's request said is on record, and shown on its page.
    theirs = browser.get(f"/api/v1/requests/{number}").json()
    assert theirs["said"]["content"] == "Four." and browser.get(f"/api/v1/requests/{number}").json()["looked_at"][0]["user"] == "jordan"


def test_the_end_of_a_log_is_cut_where_a_line_begins():
    log = "first line\nsecond line\nthird"
    assert tail(log, 100) == log and tail(log, 17) == "second line\nthird" and tail(log, 16) == "third" and tail(log, 5) == "third"
    assert tail(log, 3) == "ird"  # the last line alone is longer: the end of it


def test_a_failure_has_a_page_with_what_was_printed_and_a_model_can_be_asked_about_it(live_desk, tmp_path):
    browser, compute, users = live_desk
    Models(str(tmp_path / "loadcoach.db")).put("broken", {"gpus": 1, "flags": {"model": "small.gguf", "ctx-size": 1, "fail": True}})
    pat = httpx.Client(base_url=compute, headers={"authorization": "Bearer " + users.new_key("pat")}, timeout=30)
    refused = pat.post("/v1/chat/completions", json={"model": "broken", "messages": []})
    assert refused.status_code == 502

    # The request's own page says why it was turned away.
    sign_in(browser, "jordan")
    listed = browser.get("/api/v1/log?kind=request&what=refused").json()["events"]
    its = browser.get("/api/v1" + listed[0]["record_url"]).json()
    assert its["view"]["title"] == "The request ended with an error." and "cudaMalloc failed: out of memory" in its["view"]["note"]

    # The model's failure has a page: everything llama-server printed before it gave up, and where to look next.
    number = browser.get("/api/v1/log?kind=model&what=failed").json()["events"][0]["id"]
    assert browser.get(f"/log/{number}").status_code == 200  # the React console's page
    entry = browser.get(f"/api/v1/log/{number}").json()
    assert (entry["entry"]["kind"], entry["entry"]["what"]) == ("model", "failed")
    printed = "\n".join(entry["output"])
    assert "exiting due to model loading error" in printed and "fake: starting with" in printed
    assert {"small", "broken"} <= set(entry["models"])  # the local chat models that may be asked about it
    assert entry["links"]["output"]  # spotter is always reached through turnstile's machine port, so the way to the lines is offered
    # An entry about a request leads to the request's one page. The entry has the control node's number; the request is known by compute's.
    asked = browser.get("/api/v1/log?kind=request&what=asked").json()["events"][0]
    assert str(browser.get(f"/log/{asked['id']}").url).endswith(asked["record_url"])
    assert browser.get("/log/99999").status_code == 404 and browser.get("/api/v1/log/99999").status_code == 404

    # Asked about it. The stand-in for a model gives no chat answer, so what is checked is what it was sent, and under whose name.
    answer = browser.post("/api/v1/ask", json={"log": "0.00.002 E cudaMalloc failed: out of memory", "words": "Why did it not load?", "model": "small"})
    assert answer.status_code == 200 and answer.json()["model"] == "small" and answer.json()["content"] == ""
    request_number = answer.json()["number"]
    sent = httpx.get(f"{compute}/loadcoach/requests/{request_number}", headers={"authorization": "Bearer " + users.new_key("jordan")}).json()
    said = sent["text"]["asked"]["messages"]
    assert sent["asked"]["user"] == "jordan" and said[0]["role"] == "system" and "read a log" in said[0]["content"]
    assert said[1]["content"] == "Why did it not load?\n\nThe log:\n0.00.002 E cudaMalloc failed: out of memory"
    # How much of the log is sent can be said: its end, in whole lines.
    short = browser.post("/api/v1/ask", json={"log": "first line\nsecond line\nthird", "most": 14, "model": "small"})
    kept = httpx.get(f"{compute}/loadcoach/requests/" + short.json()["number"], headers={"authorization": "Bearer " + users.new_key("jordan")}).json()
    assert kept["text"]["asked"]["messages"][1]["content"].endswith("The log:\nthird")  # fourteen characters reach into "second line", which is left out
    selected = browser.post('/api/v1/ask', json={'log': 'whole log with unrelated lines', 'selection': 'selected lines only', 'model': 'small'})
    kept = httpx.get(f"{compute}/loadcoach/requests/" + selected.json()["number"], headers={"authorization": "Bearer " + users.new_key("jordan")}).json()
    assert kept['text']['asked']['messages'][1]['content'].endswith('The log:\nselected lines only')
    nobody = browser.post("/api/v1/ask", json={"log": "x", "words": "", "model": "no-such-model"})
    assert nobody.status_code >= 400 and "does not exist" in nobody.json()["error"]["message"]  # refused in LoadCoach's words
    assert browser.post("/ask", data={"log": "x", "model": "small"}).status_code in (404, 405)  # System logs asks through /api/v1/ask now


def test_text_chat_holds_a_conversation_and_follows_an_answer_while_it_is_written(live_desk):
    browser, compute, users = live_desk

    def once_answered(ref):
        """The conversation, asked for until no answer is on its way."""
        until = time.monotonic() + 10
        while (talk := browser.get(f"/api/v1/chat/{ref}?peek=1").json())["pending"] and time.monotonic() < until:
            time.sleep(0.05)
        return talk

    def answers(talk):
        return [message for message in talk["messages"] if message["role"] == "assistant"]

    sign_in(browser, "pat")
    page = browser.get("/chat")
    assert page.status_code == 200 and '<div id="root"' in page.text and "content-security-policy" in page.headers  # the console's Text chat
    empty = browser.get("/api/v1/chat").json()
    assert empty["conversations"] == [] and {"id": "small", "plugin": False} in empty["models"] and empty["limits"]["chat_max_files"] > 0
    assert empty["temporary"] is False  # pat may not send unlogged, so is not offered it

    refused = browser.post("/api/v1/chat", json={"content": "hello", "model": "no-such-model"})
    assert refused.status_code == 404 and "does not exist" in refused.json()["error"]["message"]  # LoadCoach's words, in the suite's shape
    started = browser.post("/api/v1/chat", json={"content": "Make **tea** <b>now</b> and think", "model": "small", "thinking": True, "system": "Be brief."})
    assert started.status_code == 201
    ref = started.json()["id"]
    talk = once_answered(ref)
    # The person's words as they typed them, and the model's answer as it wrote it: the page makes the Markdown, and never runs HTML in it.
    assert talk["messages"][0]["content"] == "Make **tea** <b>now</b> and think" and talk["system"] == "Be brief."
    kept = answers(talk)[-1]
    assert kept["content"].strip() == "You said: Make **tea** <b>now</b> and think" and kept["reasoning"] == "Let me think. Done thinking."
    assert kept["prompt_tokens"] and kept["request"] and kept["model"] == "small"
    listed = browser.get("/api/v1/chat").json()["conversations"]
    assert [row["id"] for row in listed] == [ref] and listed[0]["updated"].endswith("+00:00")  # in UTC, with its offset

    # While an answer is written its stream gives all of it so far at each step, then says it is done.
    browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "say", "content": "answer slowly one *two* three", "model": "small"})
    assert browser.get(f"/api/v1/chat/{ref}?peek=1").json()["pending"]
    busy = browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "say", "content": "and more", "model": "small"})
    assert busy.status_code == 409 and busy.json()["error"]["code"] == "conflict"
    steps = browser.get(f"/api/v1/chat/{ref}/stream").text
    contents = [json.loads(line[5:])["content"] for line in steps.splitlines() if line.startswith("data: {") and '"content"' in line]
    assert len(contents) > 2 and contents[-1].rstrip().endswith("one *two* three") and steps.rstrip().endswith("event: done\ndata: {}")
    assert answers(once_answered(ref))[-1]["content"].rstrip().endswith("one *two* three")

    # Thinking is in the steps while it is written.
    browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "say", "content": "think slowly about it", "model": "small"})
    thinking = browser.get(f"/api/v1/chat/{ref}/stream").text
    assert '"reasoning": "Let me think. Done thinking."' in thinking
    once_answered(ref)

    # Stopped part-way: what came is kept, and more of it can be asked for.
    browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "say", "content": "count slowly one two three four five six seven eight nine ten", "model": "small"})
    time.sleep(0.7)
    assert browser.post(f"/api/v1/chat/{ref}/stop", json={}).status_code == 200
    cut = answers(once_answered(ref))[-1]
    assert cut["content"] and cut.get("finish") != "stop"  # the page says it ended before it was finished, and offers Continue
    assert browser.post(f"/api/v1/chat/{ref}/stop", json={}).status_code == 409  # nothing on its way: the page takes this as no failure
    browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "continue", "model": "small"})
    assert answers(once_answered(ref))[-1]["content"].rstrip().endswith("and so on.")
    browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "edit", "content": "something else", "model": "small"})
    edited = once_answered(ref)
    assert answers(edited)[-1]["content"].strip() == "You said: something else" and "count slowly" not in json.dumps(edited)

    # How it is to be answered: the instructions and four numbers, checked before they are kept.
    wrong = browser.post(f"/api/v1/chat/{ref}", json={"system": "Be kind.", "sampling": {"temperature": 7}})
    assert wrong.status_code == 422 and "temperature is a number from 0 to 2." in wrong.json()["error"]["message"]
    tuned = browser.post(f"/api/v1/chat/{ref}", json={"system": "Be kind.", "thinking": True, "sampling": {"temperature": 0.2, "top_k": 20}})
    assert tuned.status_code == 200 and tuned.json()["sampling"] == {"temperature": 0.2, "top_k": 20} and tuned.json()["system"] == "Be kind."
    browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "say", "content": "hello again", "model": "small"})
    number = answers(once_answered(ref))[-1]["request"]
    # It was sent with that very message: the model was told so, and given the numbers.
    sent = httpx.get(f"{compute}/loadcoach/requests/{number}", headers={"authorization": "Bearer " + users.new_key("pat")}).json()["text"]["asked"]
    assert sent["messages"][0] == {"role": "system", "content": "Be kind."} and (sent["temperature"], sent["top_k"]) == (0.2, 20) and "top_p" not in sent

    # Its name is changed, which leaves the rest as it is. Nobody else can open it. Deleted, it is gone.
    renamed = browser.post(f"/api/v1/chat/{ref}", json={"title": "Tea & cake"}).json()
    assert renamed["title"] == "Tea & cake" and renamed["system"] == "Be kind."
    sign_in(browser, "cam")
    assert browser.get(f"/api/v1/chat/{ref}").status_code == 404 and "Tea" not in browser.get("/api/v1/chat").text
    assert browser.get(f"/api/v1/chat/{ref}/stream").status_code == 404
    sign_in(browser, "pat")
    assert browser.delete(f"/api/v1/chat/{ref}").json() == {"removed": ref}
    assert browser.get(f"/api/v1/chat/{ref}").status_code == 404 and browser.get("/api/v1/chat").json()["conversations"] == []
    # A word after /chat/ that is no conversation is no page; the studios keep their own addresses.
    assert browser.get("/chat/nothing").status_code == 404 and browser.get("/api/v1/chat/nothing").status_code == 404


def test_model_file_locations_are_selected_and_saved_per_machine(live_desk, tmp_path):
    browser, _, _ = live_desk
    sign_in(browser, "jordan")
    files = general_settings(browser)["model_files"]
    assert [node["name"] for node in files["nodes"]] == ["front", "compute"] and files["node"] == "front"
    # One model storage folder; the retired second folder is offered only where one is still set.
    assert files["locations"]["models_storage_folder"] == ""
    locations = browser.post("/settings/model-files", data={"file_machine": "compute", "models_folder": str(tmp_path / "storage")})
    assert said(locations).startswith("Saved. Restart LoadCoach on that machine")
    assert general_settings(browser, "compute")["model_files"]["locations"]["models_folder"] == str(tmp_path / "storage")
    storage = str(tmp_path / "storage")
    assert node_rows(compute_node(browser))['models_folder']['value'] == storage
    unchanged = browser.post('/api/v1/settings/loadcoach', json={'node': 'compute', 'values': {'models_folder': storage}})
    assert unchanged.json()['said'] == "Nothing was changed."
    storage = str(tmp_path / 'model & "quoted" storage')
    saved = browser.post('/api/v1/settings/loadcoach', json={'node': 'compute', 'values': {'models_folder': storage}})
    assert saved.status_code == 200 and saved.json()['said'].startswith('Saved')
    assert node_rows(compute_node(browser))['models_folder']['value'] == storage
    from loadcoach.settings import Changes
    assert Changes(str(tmp_path / 'loadcoach.db')).of('loadcoach') == {'models_folder': storage}


def test_the_settings_page_shows_every_program_and_changes_what_may_be_changed(live_desk, tmp_path):
    browser, _, _ = live_desk
    assert 'href="/settings"' not in sign_in(browser, "pat").text and browser.get("/api/v1/settings").status_code == 403
    sign_in(browser, 'jordan')
    assert browser.get('/api/v1/settings').status_code == 200
    until = time.monotonic() + 5
    shown = lambda found: {program["program"] for section in found["sections"] for program in section["programs"]}  # noqa: E731
    while 'weightroom' not in (programs := shown(found := general_settings(browser))) and time.monotonic() < until:  # weightroom says what it runs with at its next look at compute
        time.sleep(0.05)
    assert programs == {"weightroom"} and "Display and costs" in [section["title"] for section in found["sections"]]
    # Node-owned programs and hardware policy are grouped by purpose in the navigator.
    node = compute_node(browser)
    assert node['nodes'][0]['name'] == 'compute' and node['node']['editable']
    assert 'Logs and retention' in [section['title'] for section in node['node']['sections']]
    rows = node_rows(node)
    assert rows['keep_text']['value'] == '50'
    assert 'disabled_gpus' not in rows and 'gpus' not in rows and 'llama_server' not in rows
    assert {'disable_ram_offload', 'host_ram_headroom_mib', 'host_ram_limit_mib'} <= {row['name'] for row in node['node']['resources']}
    inspected = browser.get('/api/v1/settings/machine?machine=compute').json()['programs']
    assert any(program['program'] == 'loadcoach' and any(row['name'] == 'port' for row in program['settings']) for program in inspected)
    rows = setting_rows(found)
    assert (rows["mock_input_rate"]["value"], rows["mock_output_rate"]["value"], rows["mock_input_rate"]["control"]) == ("2.0", "10.0", "number")
    tracked = setting_rows(browser.get('/api/v1/settings', params={'page': 'alerts'}).json())['third_party_services']
    assert tracked['label'] == "Third-party services to track"
    assert {service['name']: service['checked'] for service in tracked['services']} == {'ollama': True, 'docker': True, 'apache': False, 'nginx': False}

    saved = browser.post("/api/v1/settings/loadcoach", json={"node": "compute", "values": {"keep_text": "7", "unlogged": True, "gpus": '["A"]', "max_wait": "600"}})
    assert saved.json()["said"] == "Saved." and "gpus" not in saved.json()["changed"] and "max_wait" not in saved.json()["changed"]  # what did not differ was not sent, nor the cards, which are the machine's
    rows = node_rows(compute_node(browser))
    assert rows["keep_text"]["value"] == "7" and rows["keep_text"]["changed"]["by"] == "jordan"
    wrong = browser.post("/api/v1/settings/loadcoach", json={"node": "compute", "values": {"keep_text": '"many"'}})
    assert wrong.status_code == 422 and "keep_text must be a whole number." in wrong.json()["error"]["message"]  # refused in LoadCoach's words
    assert "not written as a settings file would hold it" in browser.post("/api/v1/settings/loadcoach", json={"node": "compute", "values": {"keep_text": "many"}}).json()["error"]["message"]
    back = browser.post("/api/v1/settings/loadcoach", json={"node": "compute", "reset": "keep_text"})
    assert back.status_code == 200
    rows = node_rows(compute_node(browser))
    assert rows["keep_text"]["value"] == "50" and not rows["keep_text"]["changed"]

    # The control node applies display time zones immediately.
    front = browser.post("/api/v1/settings/weightroom", json={"values": {"timezone": '"Europe/Paris"'}})
    assert front.json() == {"said": "Saved.", "changed": ["timezone"]}
    assert setting_rows(general_settings(browser))["timezone"]["when"] == "now"
    copy = tmp_path / "data" / "settings.json"
    while (not copy.exists() or "Paris" not in copy.read_text()) and time.monotonic() < until + 5:
        time.sleep(0.05)
    assert json.loads(copy.read_text())["weightroom"] == {"timezone": "Europe/Paris"}
    assert browser.post("/api/v1/settings/weightroom", json={"values": {"timezone": '"Europe/Paris"'}}).json()["said"] == "Nothing was changed."
    services = browser.post("/api/v1/settings/weightroom", json={"values": {}, "services": ["apache"]})
    assert services.json() == {"said": "Saved.", "changed": ["third_party_services"]}
    while (not copy.exists() or json.loads(copy.read_text()).get("weightroom", {}).get("third_party_services") != ["apache"]) and time.monotonic() < until + 5:
        time.sleep(0.05)
    assert json.loads(copy.read_text())["weightroom"]["third_party_services"] == ["apache"]


def test_the_controls_do_what_they_say_and_only_for_those_who_may(live_desk):
    browser, compute, users = live_desk
    pat = httpx.Client(base_url=compute, headers={"authorization": "Bearer " + users.new_key("pat")}, timeout=30)
    sign_in(browser, "pat")
    assert not any(status_of(browser)["may"].values())  # nothing pat may press, so nothing is offered
    assert "may not" in said_by(browser.post("/control", data={"do": "clear"}))  # and LoadCoach refuses if pat tries anyway
    sign_in(browser, 'jordan')
    assert all(status_of(browser)["may"].values())

    def loaded():
        return {model["model"]: model for node in status_of(browser)["nodes"] for model in node["loaded"]}

    assert pat.post("/v1/chat/completions", json={"model": "small"}).status_code == 200
    assert loaded()["small"]["href"] == "/models/small"
    # The Lock table: the open lock locks the model in place, and Unload all then says why it will not.
    assert not loaded()["small"]["locked"]
    assert said_by(browser.post("/control", data={"do": "lock-model", "model": "small"})).startswith("Locked small in place.")
    assert loaded()["small"]["locked"]
    refused = browser.post("/control", data={"do": "unload"})
    assert said_by(refused).startswith("Locked in place: small.") and "failed=1" in str(refused.url)
    assert said_by(browser.post("/control", data={"do": "unlock-model", "model": "small"})).startswith("Unlocked small.")
    asked = browser.post("/control", data={"do": "unload"})
    assert said_by(asked).startswith("Asked for every model to be unloaded.")
    deadline = time.monotonic() + 5
    while (status_of(browser)["processing"] or loaded()) and time.monotonic() < deadline:  # the unloading is itself in line until it is done
        time.sleep(0.05)
    assert not loaded()

    assert said_by(browser.post("/control", data={"do": "clear"})).startswith("Turned away 0 waiting requests.")
    assert pat.post("/loadcoach/lock?node=compute", json={"seconds": 60}).status_code == 403  # pat may not lock; jordan's key can
    jordan = httpx.Client(base_url=compute, headers={"authorization": "Bearer " + users.new_key("jordan")}, timeout=30)
    assert jordan.post("/loadcoach/lock?node=compute", json={"seconds": 60}).status_code == 200
    assert status_of(browser)["nodes"][0]["lock"]["user"] == "jordan"
    assert said_by(browser.post("/control", data={"do": "unlock"})) == "The lock is broken." and not status_of(browser)["nodes"][0]["lock"]

    # Taking no new requests: said on the first page to everyone, ended there by those who may.
    assert said_by(browser.post("/control", data={"do": "drain", "why": "new drives."})).startswith("No new requests are taken. Nothing was under way.")
    status = status_of(browser)
    assert status["nodes"][0]["draining"] and status["may"]["drain"]
    assert {key: status["draining"][key] for key in ("by", "why", "busy")} == {"by": "jordan", "why": "new drives.", "busy": 0}
    turned_away = pat.post("/v1/chat/completions", json={"model": "small"})
    assert turned_away.status_code == 503 and "new drives." in turned_away.json()["error"]["message"]
    sign_in(browser, "pat")
    status = status_of(browser)
    assert status["draining"]["why"] == "new drives." and not status["may"]["drain"]
    assert "may not" in said_by(browser.post("/control", data={"do": "open"}))
    sign_in(browser, "jordan")
    assert said_by(browser.post("/control", data={"do": "open"})).startswith("Requests are taken again.") and not status_of(browser)["draining"]
    assert pat.post("/v1/chat/completions", json={"model": "small"}).status_code == 200


@pytest.fixture
def desk_with_machine(tmp_path, monkeypatch):
    """weightroom in front of both LoadCoach and spotter, each behind a switch of its own.

    The programs spotter runs are stood in for by small scripts, as in spotter's own checks.
    """
    monkeypatch.setattr("weightroom.app.LOOK_EVERY", 0.05)
    stand_ins, asked = tmp_path / "bin", tmp_path / "asked.txt"
    stand_ins.mkdir()
    for program in ('age', 'age-keygen'):
        if executable := shutil.which(program):
            (stand_ins / program).symlink_to(executable)
    for name, script in (
        ("nvidia-smi", 'echo "0, RTX Made Up, 51, 36, 77.31, 45, 15756, 16311, 180.00"\necho "1, RTX Made Up, 88, [N/A], 86.14, [N/A], 1024, 16311, [N/A]"\n'),
        ("systemctl", f'echo "$@" >> {asked}\ncase "$2" in show) printf "ActiveState=active\\nSubState=running\\nNRestarts=2\\nMemoryCurrent=1048576\\n";; esac\n'),
        ("journalctl", 'echo "2026-10-08T10:00:00 loadcoach <b>started</b>"\n'),
        ("gdbus", 'echo "(uint64 120000,)"\n'),  # someone is signed in at the machine's own screen, and last touched it two minutes ago
        ("loginctl", 'printf "1000 jordan\n1001 pat\n1000 jordan\n"\n'),
    ):
        (stand_ins / name).write_text("#!/bin/sh\n" + script)
        (stand_ins / name).chmod(0o755)
    monkeypatch.setenv("PATH", f"{stand_ins}:/usr/bin:/bin")

    database = str(tmp_path / "loadcoach.db")
    (tmp_path / "data").mkdir()
    users = Users(str(tmp_path / "data" / "accounts.db"), GROUPS)  # the accounts are the control node's, beside weightroom's data
    for name, group in (("jordan", "admin"), ("pat", "plain"), ("panel", "front")):
        users.add(name, group)
        if name != "panel":
            users.change(name, password="correct horse")
    key = machine_key(tmp_path)
    compute = Switch(build_loadcoach(Config(database=database, gpus=("A", "B"), nvidia_smi="no-such-program", machine_key_file=key)))
    watcher_settings = spotter.Settings(services={"loadcoach": "loadcoach.service"},
        system_services={"ollama": "ollama.service", "docker": "docker.service", "apache": "apache2.service", "nginx": "nginx.service"},
        machine_key_file=key, database=database, history=str(tmp_path / "spotter.db"), disks=(str(tmp_path),))
    machine = Switch(spotter.build_app(watcher_settings))
    front = turnstile_to(tmp_path, users, {8442: compute, 8444: machine})
    settings = Settings(compute="http://compute", key=users.new_key("panel"), data=str(tmp_path / "data"), spotter="http://spotter")
    # Match the authenticated internal image/audio loopback initialized by the real
    # Turnstile lifespan, without starting its compute polling or background jobs.
    from loadcoach import observability as observation
    internal = door(observation.internal(front), 8442)
    front.state.mirrorwall.batches.door = internal
    with TestClient(build_app(settings, door(front, 8442), door(front, 8444))) as browser:
        try:
            yield browser, compute, machine, users, asked
        finally:
            browser.portal.call(internal.aclose)


def test_the_strip_of_meters_is_on_every_page_until_someone_chooses_not_to_see_it(desk_with_machine):
    browser, _, machine, users, _ = desk_with_machine
    sign_in(browser, "pat")
    home = browser.get("/account").text  # a page in the Jinja frame; the React console draws its own strip
    assert 'id="strip"' in home and 'data-telemetry-stream="/strip/stream"' in home and 'href="/status"' in home
    assert 'hx-get="/strip"' not in home and versioned_script("frame.html", "pieces") in home
    assert home.index('</nav>') < home.index('id="strip"') < home.index('</header>')
    assert 'href="/telemetry"' in home

    strip = browser.get("/strip").text
    assert "<html" not in strip and "RAM" in strip and "CPU" in strip
    assert "temperature" not in strip
    overview = browser.get("/api/v1/telemetry").json()
    assert not any(host["has_inventory"] for host in overview["hosts"])  # this fixture does not start turnstile's background poll

    # Whether to see it is each person's own choice, kept with them on compute.
    account = browser.get("/account/appearance").text
    assert 'id="strip"' in account
    assert 'name="show_telemetry" type="checkbox" class="form-check-input" checked' in account
    kept = browser.post("/account/display", data={})  # the box unticked
    assert "Kept." in kept.text and 'id="strip"' not in kept.text
    assert users.choices("pat")["show_telemetry"] is False
    home = browser.get("/account").text
    assert 'id="strip"' not in home
    appearance = browser.get("/account/appearance").text
    assert "checked" not in appearance.split('name="show_telemetry"')[1].split(">")[0]
    restored = browser.post("/account/display", data={"show_telemetry": "on"}).text
    assert 'id="strip"' in restored

    machine.off = True
    assert "RAM" in browser.get("/strip").text


def test_a_form_that_changes_a_piece_of_its_page_names_a_piece_that_is_there(desk_with_machine):
    browser, _, _, users, _ = desk_with_machine
    sign_in(browser, "jordan")
    # htmx takes the piece a form names out of the page that comes back. A name that is on no page would leave nothing in its place.
    pieces = {"/account/logs": "usage"}  # fmt: skip
    for address, piece in pieces.items():
        page = browser.get(address)
        named = set(re.findall(r'hx-select="#([^"]+)"', page.text))
        assert page.status_code == 200 and piece in named and all(f'id="{name}"' in page.text for name in named), address
    # A form that changes something leaves the address bar alone. One that shows something puts what was asked for in it.
    swaps = (Path(__file__).parents[1] / "weightroom" / "pages" / "parts.html").read_text()
    assert '{% if not push %} hx-push-url="false"{% endif %}' in swaps and 'hx-push-url="false"' not in browser.get("/account/logs").text
    assert browser.get("/static/pieces.js").status_code == 200 and versioned_script("frame.html", "pieces") in browser.get("/account/logs").text


def test_every_button_result_uses_the_shared_temporary_notice():
    pages = Path(__file__).parents[1] / "weightroom" / "pages"
    for template in pages.glob("*.html"):
        if template.name == "parts.html":
            continue
        text = template.read_text()
        assert "{% if said %}" not in text, template.name
    script = (Path(__file__).parents[1] / "weightroom" / "static" / "pieces.js").read_text()
    style = (Path(__file__).parents[1] / "weightroom" / "static" / "style.css").read_text()
    assert 'setTimeout(() => notice.remove(), 250)' in script and '}, 7000);' in script
    assert '.said-box { position: fixed; top: calc(var(--top, 6rem) + .75rem)' in style


def test_benchmark_runs_offers_one_model_outstanding_queue(desk):
    browser, _, _ = desk
    sign_in(browser, "jordan")
    assert browser.get("/benchmarks/runs").status_code == 200
    page = browser.get("/api/v1/benchmarks/runs").json()
    assert isinstance(page["outstanding"], list) and page["workspace"]["may_run"]


def test_outstanding_partial_result_shows_queued_and_each_unavailable_plan(desk):
    browser, _, _ = desk
    sign_in(browser, 'jordan')
    route = next(one for one in browser.app.state.benchmarks.routes if one.path == '/benchmarks/outstanding')

    async def partial_result(scope, receive, send):
        response = JSONResponse({'queued': 1, 'runs': ['batch_queued'], 'fresh': ['speed at compute'],
            'active': ['load at compute'], 'unavailable': ['context at rig'],
            'errors': [{'benchmark': 'tool_use at compute', 'status': 400,
                        'message': 'This location does not support tool calls.'}]}, status_code=207)
        await response(scope, receive, send)

    route.app = partial_result
    page = browser.post('/benchmarks/runs', data={'action': 'outstanding', 'model': 'small'}, follow_redirects=True)
    said = page.url.params['said']
    assert page.status_code == 200 and page.url.path == '/benchmarks/runs' and page.url.params['partial'] == '1'
    assert 'Queued 1 outstanding benchmark.' in said
    assert '1 already current.' in said and '1 already queued or running.' in said
    assert 'Environment unavailable: context at rig.' in said
    assert 'Could not queue: tool_use at compute (This location does not support tool calls.).' in said


def test_compute_service_actions_and_system_logs(desk_with_machine):
    browser, _, _, _, asked = desk_with_machine
    sign_in(browser, "pat")
    denied = browser.post("/machine/services/loadcoach/restart", data={"node": "compute"})
    assert denied.status_code == 403 and "Service actions require restart-services." in denied.text
    sign_in(browser, "jordan")
    done = browser.post("/machine/services/loadcoach/restart", data={"node": "compute"})
    assert done.url.path == "/telemetry" and said_by(done) == "Asked loadcoach to restart. It is now active."
    assert "--user restart loadcoach.service" in asked.read_text().splitlines()
    # What a service printed has a page of its own, reached from here: the latest lines, or those around a moment.
    assert browser.get("/output?source=loadcoach").status_code == 200  # the React page; its lines come from the API
    printed = browser.get("/api/v1/output?source=loadcoach").json()
    assert "loadcoach <b>started</b>" in printed["log"] and printed["source"] == "loadcoach"  # text, which the page never reads as HTML
    assert {"loadcoach", "kernel", "ollama", "docker"} <= set(printed["sources"]) and not {"apache", "nginx"} & set(printed["sources"])
    hidden = browser.get("/api/v1/output?source=apache").json()
    assert hidden["problem"] == "apache is not selected under WeightRoom settings." and not hidden["journal"]["entries"]
    deadline = time.monotonic() + 5
    while 'apache' not in str(browser.get("/api/v1/settings", params={"page": "alerts"}).json()) and time.monotonic() < deadline:
        time.sleep(0.05)
    changed = browser.post("/settings/weightroom", data={"third-party-services-present": "1", "third-party-apache": "on"})
    assert said(changed) == "Saved."
    deadline = time.monotonic() + 5
    while "apache" not in (changed_logs := browser.get("/api/v1/output").json()["sources"]) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert "apache" in changed_logs and not {"ollama", "docker", "nginx"} & set(changed_logs)
    blocked = browser.post("/machine/services/docker/restart", data={"node": "compute"})
    assert blocked.url.path == "/telemetry" and said_by(blocked) == "docker is not selected under WeightRoom settings."
    around = browser.get("/api/v1/output?source=kernel&at=2026-10-08T12:00:00Z&before=300&after=60").json()
    assert around["source"] == "kernel" and around["at"] == "2026-10-08T12:00:00+00:00" and around["before"] == 300 and around["after"] == 60
    assert browser.get("/api/v1/output?at=noon").json()["problem"].startswith("The moment is a date and a time")
    assert "spotter knows the services" in browser.get("/api/v1/output?source=nothing").json()["problem"]
    assert browser.get("/api/v1/output?node=elsewhere").status_code == 404
    sign_in(browser, "pat")
    assert browser.get("/api/v1/output").status_code == 403  # reading what was printed needs the same ability as acting
    assert "restart-services ability" in browser.get("/output").text and browser.get("/output").status_code == 403


def test_with_loadcoach_down_and_the_machine_up_someone_can_still_sign_in_and_start_it_again(desk_with_machine):
    browser, compute, machine, users, asked = desk_with_machine
    sign_in(browser, "jordan")
    compute.off = True

    # A sign-in from before still counts: the accounts are on this machine, and turnstile says whose key it is.
    assert landed(browser.get("/"))
    off = browser.get("/account")  # a Jinja page, with the frame's notice
    assert off.status_code == 200 and "compute is not answering" in off.text

    # A fresh sign-in is checked by turnstile, here, whatever compute is doing.
    browser.post("/sign-out")
    assert "Wrong name or password." in sign_in(browser, "jordan", "wrong horse").text
    sign_in(browser, "jordan")
    assert browser.get("/api/v1/telemetry").status_code == 200
    assert users.by_key(browser.cookies["weightroom"]).name == "jordan"  # a real session key, good at LoadCoach too once it is back
    started = browser.post("/machine/services/loadcoach/start", data={"node": "compute"})
    assert started.url.path == "/telemetry" and said_by(started).startswith("Asked loadcoach to start.")
    assert "--user start loadcoach.service" in asked.read_text()

    compute.off = False
    assert landed(browser.get("/"))  # LoadCoach is back, and the same sign-in carries on

    # With both down, anyone still signs in, and sees what compute last did.
    compute.off = machine.off = True
    browser.post("/sign-out")
    assert landed(sign_in(browser, "pat")) and "compute is not answering" in browser.get("/account").text


def voice_rows(browser, query=""):
    """Voice settings' rows by name, as the React page reads them from `GET /api/v1/system/voice`."""
    found = browser.get("/api/v1/system/voice" + query).json()
    sections = [section for profile in found["profiles"] for section in profile["sections"]] + found["gateway"]
    return {row["name"]: row for section in sections for program in section["programs"] for row in program["settings"]}


def choices(row):
    """A select row's (value, label) pairs."""
    return [(choice["value"], choice["label"]) for choice in row["choices"]]


def test_voice_settings_edit_single_profile_fields_and_named_speaker(desk, tmp_path):
    from copy import deepcopy
    from loadcoach.settings import Changes, said

    browser, _, users = desk
    models = Models(str(tmp_path / "loadcoach.db"))
    for name in ("small", "alternate", "not-allowed"):
        models.put(name, {"gpus": 0, "flags": {"model": name + ".gguf"}})
    users.change("jordan", own={"models": ["small", "alternate"]})
    store = Changes(str(tmp_path / "loadcoach.db"))
    profile = dict(model="small", modes=["direct", "hermes"], system_prompt="Speak briefly.",
                   max_output_tokens=128, max_context_tokens=8192, speaker=3)
    original = dict(profiles={"default": profile, "spare": {"model": "keep-me"}}, idle_seconds=120,
                    synthesis=dict(model="/models/kokoro-multi-lang-v1_0/model.onnx",
                                   voices="/models/kokoro-multi-lang-v1_0/voices.bin"))
    store.seen("voice", said(original, original, {}))
    sign_in(browser, "jordan")
    assert browser.get("/system/voice").status_code == 200  # the React page
    rows = voice_rows(browser)
    assert "profiles" not in rows
    model = rows["profiles.default.model"]
    assert model["control"] == "select" and model["value"] == "small"
    assert set(choices(model)) == {("small", "small"), ("alternate", "alternate")}  # not-allowed is not offered
    assert rows["profiles.default.system_prompt"]["control"] == "multiline"
    speaker = rows["profiles.default.speaker"]
    assert speaker["control"] == "select" and speaker["value"] == "3"
    assert ("3", "3 — af_heart") in choices(speaker) and ("53", "53 — em_santa") in choices(speaker)
    assert rows["profiles.default.modes"]["control"] == "select"

    saved = browser.post("/settings/voice", data={"value-profiles.default.speaker": "20",
        "value-profiles.default.model": "alternate",
        "value-profiles.default.system_prompt": 'Say "hello".\nKeep it short.',
        "value-profiles.default.max_output_tokens": "64", "value-idle_seconds": "60"})
    assert saved.status_code == 200 and "said=Saved." in str(saved.url)
    changed = store.of("voice")
    assert changed["idle_seconds"] == 60
    assert changed["profiles"]["default"] == {**profile, "speaker": 20, "model": "alternate",
        "system_prompt": 'Say "hello".\nKeep it short.', "max_output_tokens": 64}
    assert changed["profiles"]["spare"] == original["profiles"]["spare"]
    rows = voice_rows(browser)
    assert rows["profiles.default.speaker"]["value"] == "20" and ("20", "20 — bf_alice") in choices(rows["profiles.default.speaker"])
    assert rows["profiles.default.speaker"]["changed"]  # individual reset
    assert not rows["profiles.default.modes"]["changed"]  # unchanged field has no reset
    assert rows["profiles.default.speaker"]["pending_since"] is None

    # Refused input leaves every change intact, including another valid field in this form.
    for field, value in (("speaker", "999"), ("speaker", "true"), ("max_output_tokens", "0"),
                         ("modes", '["unknown"]'), ("model", ""), ("model", "not-allowed"), ("model", "missing")):
        refused = browser.post("/settings/voice", data={"value-profiles.default." + field: value,
                                                       "value-idle_seconds": "10"})
        assert "failed=1" in str(refused.url)
        assert store.of("voice") == changed

    # Reset one field after it took effect, before the service reports the reset.
    running = deepcopy(original)
    running.update(changed)
    store.seen("voice", said(running, original, {}))
    reset = browser.post("/settings/voice", data={"reset": "profiles.default.speaker"})
    assert reset.status_code == 200
    assert voice_rows(browser)["profiles.default.speaker"]["value"] == "3"
    assert store.of("voice")["profiles"]["default"]["speaker"] == 3
    assert store.of("voice")["profiles"]["default"]["max_output_tokens"] == 64
    running = deepcopy(original)
    running.update(store.of("voice"))
    store.seen("voice", said(running, original, {}))
    assert all(row["pending_since"] is None for row in voice_rows(browser).values())
    for name in ("system_prompt", "max_output_tokens", "model"):
        assert browser.post("/settings/voice", data={"reset": "profiles.default." + name}).status_code == 200
    assert store.of("voice") == {"idle_seconds": 60}
    sign_in(browser, "pat")
    assert browser.post("/settings/voice", data={"value-profiles.default.speaker": "2"}).status_code == 403
    assert store.of("voice") == {"idle_seconds": 60}


def test_voice_speaker_names_are_not_reused_for_a_different_bundle():
    from weightroom.voice_settings import speaker_choices
    settings = [dict(name="synthesis", value=dict(model="/models/kokoro-int8-multi-lang-v1_1/model.int8.onnx",
                                                 voices="/models/kokoro-int8-multi-lang-v1_1/voices.bin"))]
    assert speaker_choices(settings) == []


def test_hermes_settings_are_separate_editable_and_keep_machine_credentials_read_only(desk, tmp_path):
    import tomllib
    from pathlib import Path
    from loadcoach.settings import Changes, said

    browser, switch, users = desk
    models = Models(str(tmp_path / "loadcoach.db"))
    for name in ("small", "alternate", "not-allowed"):
        models.put(name, {"gpus": 0, "flags": {"model": name + ".gguf"}})
    users.change("jordan", own={"models": ["small", "alternate"]})
    store = switch.front.state.console_settings.changes
    compute_store = Changes(str(tmp_path / "loadcoach.db"))
    original = tomllib.loads(Path("settings/defaults/voice-gateway.toml").read_text())
    original["hermes"] = dict(model="small", provider_key_file="/keys/hermes.key", python="/venv/python")
    store.seen("voice-gateway", said(original, original, {}))
    compute_store.seen("voice", said({"profiles": {"default": {"model": "small"}}}, {}, {}))
    sign_in(browser, "jordan")
    rows = voice_rows(browser)
    assert rows["hermes_model"]["control"] == "select"
    assert choices(rows["hermes_model"])[0] == ("", "Gateway default — small")
    assert set(choices(rows["hermes_model"])[1:]) == {("small", "small"), ("alternate", "alternate")}
    assert rows["hermes_system_prompt"]["control"] == "multiline"
    assert "hermes" not in rows
    found = browser.get("/api/v1/system/voice").json()
    assert [section["title"] for section in found["gateway"]][:1] == ["Hermes"]  # task cards, not catalogue sections
    saved = browser.post("/settings/voice-gateway", data={"value-hermes_model": "alternate",
        "value-hermes_system_prompt": 'You are Jeeves.\nSay "sir".', "value-hermes_context_tokens": "4096",
        "value-hermes_max_turns": "4", "value-hermes_max_output_tokens": "256", "value-hermes_reasoning_effort": "low",
        "value-hermes": 'python = "/evil/python"'})
    assert saved.status_code == 200 and "said=Saved." in str(saved.url)
    changed = store.of("voice-gateway")
    assert changed == dict(hermes_model="alternate", hermes_system_prompt='You are Jeeves.\nSay "sir".',
                          hermes_context_tokens=4096, hermes_max_turns=4, hermes_max_output_tokens=256,
                          hermes_reasoning_effort="low")
    assert compute_store.of("voice") == {}
    for field, value in (("model", "not-allowed"), ("max_turns", "0"), ("context_tokens", "false"),
                         ("max_output_tokens", "-1"), ("reasoning_effort", "unknown")):
        assert "failed=1" in str(browser.post("/settings/voice-gateway", data={"value-hermes_" + field: value}).url)
        assert store.of("voice-gateway") == changed
        refused = browser.post("/api/v1/settings/voice-gateway", json={"values": {"hermes_" + field: value}})
        assert refused.status_code == 422 and refused.json()["error"]["code"] == "validation_failed"
        assert store.of("voice-gateway") == changed
    assert browser.post("/api/v1/settings/voice-gateway", json={"reset": "hermes_model"}).status_code == 200
    assert "hermes_model" not in store.of("voice-gateway")
    assert store.of("voice-gateway")["hermes_max_turns"] == 4


def test_a_model_file_is_found_at_hugging_face_and_brought_down_from_the_site(desk, tmp_path, monkeypatch):
    monkeypatch.setattr("loadcoach.hub.PIECE", 64)  # small pieces, so that a small file comes in several
    browser, switch, _ = desk
    there, fast, storage = switch.hub, tmp_path / "fast", tmp_path / "storage"
    fast.mkdir()
    # No places are named in this LoadCoach, so its models' own folder is listed, but it is not model storage and takes no downloads.
    Models(str(tmp_path / "loadcoach.db")).put("stays", {"gpus": 1, "flags": {"model": gguf(fast / "stays.gguf", general__name="Stays"), "ctx-size": 2048}})
    target = storage / "llm" / "acme--tiny-GGUF" / "tiny-q4.gguf"

    def until(wanted):
        deadline = time.monotonic() + 5
        while not wanted() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert wanted()

    sign_in(browser, "pat")
    assert browser.get("/api/v1/hub?q=tiny").status_code == 403 and "acme" not in browser.get("/api/v1/hub?q=tiny").text
    browser.post("/sign-out")
    sign_in(browser, "jordan")
    assert browser.get("/api/v1/files").json()["downloads"]  # the Files page lists the downloads (web/src/components/Downloads.tsx)
    assert '"/hub"' in browser.get("/api/v1/shell?path=/files").text  # and Hugging Face is in its menu

    found = browser.get("/api/v1/hub?q=tiny").json()
    assert [one["repository"] for one in found["found"]] == ["acme/tiny-GGUF"] and found["files"] is None
    assert found["sources"] == {"hub": True, "civitai": True} and found["sort"]["description"] == "Most downloaded first"
    assert browser.get("/api/v1/hub?q=llama").json()["found"] == []
    typed = browser.get("/api/v1/hub?q=acme/tiny-GGUF").json()  # a repository typed out goes straight to its files
    assert typed["found"] is None and typed["repository"] == "acme/tiny-GGUF"
    tiny = next(one for one in typed["files"]["files"] if one["file"] == "tiny-q4.gguf")
    assert any(one.get("parts") == 2 for one in typed["files"]["files"]) and not tiny.get("here")  # split weights come as one
    both = browser.get("/api/v1/hub?q=tiny&repository=acme/tiny-GGUF").json()  # opened from the results, which stay
    assert both["found"] and both["files"]["repository"] == "acme/tiny-GGUF"
    # With no model storage there is nowhere to choose, and a model's own folder is refused when asked for anyway.
    assert typed["files"]["places"] == []
    refused = browser.post("/api/v1/hub", json={"repository": there.repository, "files": ["tiny-q4.gguf"], "place": str(fast)})
    assert refused.status_code == 409 and "Set a model storage folder" in refused.json()["error"]["message"] and not (fast / "acme--tiny-GGUF").exists()
    none = browser.get("/api/v1/hub?repository=acme/none")
    assert none.status_code == 403 and "no such repository" in none.json()["error"]["message"]
    unticked = browser.post("/api/v1/hub", json={"repository": there.repository, "files": [], "place": "llm"})
    assert unticked.status_code == 422 and unticked.json()["error"]["message"] == "Tick the files you want."

    # With model storage on the control node, its places are offered.
    browser.post("/settings/model-files", data={"file_machine": "front", "models_folder": str(storage)})
    store = switch.front.state.front_files
    browser.portal.call(store.web.aclose)
    store.web = there.client()
    places = [one["name"] for one in browser.get("/api/v1/hub?repository=acme/tiny-GGUF").json()["files"]["places"]]
    assert "llm" in places and "storage_llm" not in places

    # It comes down, is stopped, and is gone on with. The list of downloads shows each step.
    def coming():
        return browser.get("/api/v1/downloads").json()["downloads"]
    there.slow = 0.02
    started = browser.post("/api/v1/hub", json={"repository": there.repository, "files": ["tiny-q4.gguf"], "place": "llm"})
    assert started.json()["said"].startswith("1 file, ") and "coming down to llm." in started.json()["said"]
    until(lambda: any(one["state"] == "coming" for one in coming()))
    assert coming()[0]["repository"] == "acme/tiny-GGUF"
    browser.post("/api/v1/downloads", json={"do": "stop", "path": str(target)})
    until(lambda: any(one["state"] == "stopped" for one in coming()))
    assert not target.exists()
    there.slow = 0
    browser.post("/api/v1/downloads", json={"do": "continue", "repository": there.repository, "file": "tiny-q4.gguf", "place": "llm"})
    until(target.exists)
    until(lambda: not coming())
    assert target.read_bytes() == there.files["tiny-q4.gguf"]

    # What is here already is marked and cannot be ticked. It is on Files, to be added as a model.
    again = browser.get("/api/v1/hub?repository=acme/tiny-GGUF").json()["files"]["files"]
    assert next(one for one in again if one["file"] == "tiny-q4.gguf")["here"] == "llm"  # the page marks it and disables its box
    assert "tiny-q4.gguf" in {row["name"] for row in browser.get("/api/v1/files").json()["found"]["library"]}
    assert not any(path.name.startswith("tiny-q4") for path in fast.rglob("*"))  # nothing of it went into the models' own folder


def test_the_cards_show_their_room_and_a_model_page_what_the_model_measured(live_desk, tmp_path):
    browser, compute, users = live_desk
    jordan = httpx.Client(base_url=compute, headers={"authorization": "Bearer " + users.new_key("jordan")}, timeout=30)
    kept = Models(str(tmp_path / "loadcoach.db"))
    sign_in(browser, "jordan")
    def card():
        node = status_of(browser)["nodes"][0]
        return {card["card"]: card for card in node["cards"]}, {model["model"]: model for model in node["loaded"]}

    assert card()[0]["GPU0"]["free"] == 16000 - 1024 and card()[0]["GPU0"]["total"] == 16000  # an empty card of 16000 MiB: all of it but the margin of 1024
    assert unmeasured(browser) == 4 and not model_view(browser, "/models/small")["model"].get("measurements")

    # A model that has loaded was measured. Status shows it on its card with that figure, and the room that is left.
    assert jordan.post("/v1/chat/completions", json={"model": "small"}).status_code == 200
    room, loaded = card()
    assert room[loaded["small"]["cards"][0]]["free"] == 16000 - 1024 - 3000 and loaded["small"]["href"] == "/models/small" and loaded["small"]["mib"] == [3000]
    assert measured(browser)["small"] == [3000] and unmeasured(browser) == 2
    small = model_view(browser, "/models/small")["model"]
    # Its page says it among what is known of the model: at its minimum and its maximum context, which are one here.
    assert [(one["context"], one["mib"]) for one in small["measurements"]] == [(2048, [3000])] and small["flags"]["ctx-size"] == 2048

    forgotten = change_model(browser, "/models/small", {"do": "forget-measure"})
    assert forgotten.json()["said"].startswith("Forgot what small measured.") and kept.measure("small") is None
    assert not model_view(browser, "/models/small")["model"].get("measurements")

    # The box that keeps a model's cards to itself is one of its settings.
    change_model(browser, "/models/tiny", {"file": "tiny.gguf", "ctx": "2048", "cards": "1", "alone": "yes", "flag": ["mib"], "value": ["1000"]})
    assert kept.stored("tiny") == {"flags": {"model": "tiny.gguf", "ctx-size": 2048, "mib": 1000}, "gpus": 1, "alone": True}
    assert ["alone", "yes"] in Form(model_view(browser, "/models/tiny")).fields
    assert jordan.post("/v1/chat/completions", json={"model": "tiny"}).status_code == 200
    room, loaded = card()
    assert not loaded["tiny"]["mib"] and room[loaded["tiny"]["cards"][0]]["free"] == 0 and catalogue(browser)["tiny"]["alone"]  # the whole card


def test_the_models_pages_show_a_fingerprint_and_every_one_ever_seen_can_be_read_back(live_desk, tmp_path):
    browser, compute, users = live_desk
    jordan = httpx.Client(base_url=compute, headers={"authorization": "Bearer " + users.new_key("jordan")}, timeout=30)
    sign_in(browser, "jordan")
    deadline = time.monotonic() + 5
    while not catalogue(browser)["small"]["fingerprint"] and time.monotonic() < deadline:  # the files are read through apart from any request
        time.sleep(0.05)
    kept = Models(str(tmp_path / "loadcoach.db"))
    mark, nothing = kept.fingerprint(kept.get("small")), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"  # the SHA-256 of an empty file, which small.gguf is

    listed = browser.get("/api/v1/models").json()
    assert catalogue(browser)["small"]["fingerprint"] == mark and listed["build"] == "1 (fake)"
    view = model_view(browser, "/models/small")
    assert view["model"]["fingerprint"] == mark and view["model"]["sha256"] == nothing and view["build"] == "1 (fake)"

    # An answer says which model gave it, and so does the page of the request.
    answer = jordan.post("/v1/chat/completions", json={"model": "small"})
    assert answer.headers["x-loadcoach-fingerprint"] == mark
    asked = browser.get(f"/api/v1/requests/{answer.headers['x-loadcoach-request-id']}").json()
    assert asked["ended"]["fingerprint"] == mark and asked["ended"]["build"] == "1 (fake)"

    def archived(start=""):
        return [one for one in browser.get("/api/v1/fingerprints").json()["fingerprints"] if one["fingerprint"].startswith(start)]

    everything = archived()
    paths = {file["path"].rsplit("/", 1)[-1] for one in everything for file in one["files"].values()}
    assert mark in {one["fingerprint"] for one in everything} and {"small.gguf", "tiny.gguf"} <= paths
    (one,) = archived(mark[:12])
    assert one["files"]["model"]["sha256"] == nothing and "ctx-size" in one["settings"]["flags"]
    assert not archived("zzzz")

    # The model is removed and its file deleted. What the fingerprint stood for can still be read.
    change_model(browser, "/models/small", {"do": "remove"})
    (tmp_path / "small.gguf").unlink()
    (after,) = archived(mark)
    assert after["files"]["model"]["path"].endswith("small.gguf") and "small" not in catalogue(browser)
    browser.post("/sign-out")
    sign_in(browser, "pat")
    assert browser.get("/api/v1/fingerprints").status_code == 403


def test_a_button_measures_every_model_that_has_no_measure(live_desk):
    browser, _, _ = live_desk
    sign_in(browser, "jordan")
    measuring = browser.get("/api/v1/models").json()["measuring"]
    assert sorted(measuring["models"]) == ["small", "tiny"] and not measuring["running"]  # Measure memory · 2
    assert model_view(browser, "/models/small")["measure"] == {"nodes": ["compute"], "busy": False}  # File facts has its own button, for the one model
    pressed = browser.post("/api/v1/models/measure", json={"do": "start"})
    assert pressed.json()["said"].startswith("Measuring the models that have no measure.")
    deadline = time.monotonic() + 8
    while not any(run.get("ended") for run in browser.get("/api/v1/models").json()["measuring"]["runs"]) and time.monotonic() < deadline:
        time.sleep(0.05)
    measuring = browser.get("/api/v1/models").json()["measuring"]
    (run,) = measuring["runs"]
    assert len(run["done"]) == 2 and not run["left"] and run["ended"] == "Every model was tried."
    assert measuring["models"] == [] and not measuring["running"]  # nothing left to measure: greyed out
    assert model_view(browser, "/models/small")["measure"]["nodes"] == []  # its button is greyed out
    assert "already has its memory measured" in change_model(browser, "/models/small", {"do": "measure"}).json()["error"]["message"]
    assert measured(browser) == {"small": [3000], "tiny": [1000]}  # what small and tiny use, as the stand-in for nvidia-smi says
    assert browser.post("/api/v1/models/measure", json={"do": "stop"}).json()["said"] == "Asked for the measuring to stop."  # nothing is under way, and saying so does no harm
    browser.post("/sign-out")
    sign_in(browser, "pat")
    assert browser.post("/api/v1/models/measure", json={"do": "start"}).status_code == 403


def test_chat_attachments_are_kept_as_sent_and_a_refusal_keeps_nothing(live_desk):
    import base64
    browser, compute, users = live_desk
    sign_in(browser, "pat")

    def once_answered(ref):
        until = time.monotonic() + 10
        while (talk := browser.get(f"/api/v1/chat/{ref}?peek=1").json())["pending"] and time.monotonic() < until:
            time.sleep(.05)
        return talk

    files = [{"name": "<notes>.txt", "data": base64.b64encode(b"<script>alert(1)</script> cedar").decode()}]
    sent = browser.post("/api/v1/chat", json={"content": "Read this", "model": "small", "attachments": files})
    kept = once_answered(sent.json()["id"])["messages"][0]["attachments"][0]
    # Kept as text, as it came: the page shows it as text (web/src/pages/chat/chat.test.tsx), so it is never run.
    assert kept["name"] == "<notes>.txt" and kept["mime"] == "text/plain" and kept["text"] == "<script>alert(1)</script> cedar"
    failed = browser.post("/api/v1/chat", json={"content": "Read this", "model": "missing", "attachments": files})
    assert failed.status_code == 404 and len(browser.get("/api/v1/chat").json()["conversations"]) == 1
    too_many = browser.post("/api/v1/chat", json={"content": "Read this", "model": "small", "attachments": files * 40})
    assert too_many.status_code == 422 and too_many.json()["error"]["code"] == "validation_failed"


def test_chat_comparison_has_two_columns_and_shared_followups(live_desk):
    browser, compute, users = live_desk
    sign_in(browser, "pat")
    token = {"authorization": "Bearer " + users.new_key("jordan")}
    original = httpx.get(compute + "/loadcoach/models?node=compute", headers=token).json()["models"]
    # The live fixture supplies one model; register a second using that fixture's file.
    settings = next(m for m in original if m["name"] == "small")
    body = {k: settings[k] for k in ["flags", "gpus"] if k in settings}
    made = httpx.post(compute + "/loadcoach/models/second?node=compute", headers=token, json=body)
    assert made.status_code == 201, made.text
    ref = browser.post("/api/v1/chat", json={"content": "hello", "model": "small", "compare_model": "second"}).json()["id"]
    steps = browser.get(f"/api/v1/chat/{ref}/stream").text
    assert '"answers": [' in steps and '"model": "second"' in steps  # one answer per model while they are written
    until = time.monotonic() + 10
    while (talk := browser.get(f"/api/v1/chat/{ref}?peek=1").json())["pending"] and time.monotonic() < until:
        time.sleep(.05)
    assert talk["compare"] == ["small", "second"] and all(answer and answer["content"] for answer in talk["exchanges"][0]["answers"])
    assert browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "say", "content": "next"}).status_code == 202
    assert browser.post(f"/api/v1/chat/{ref}/messages", json={"do": "continue"}).status_code in (409, 422)


def test_adapters_and_projectors_are_listed_with_the_model_each_is_for_and_put_onto_one_from_lists(desk, tmp_path):
    browser, _, _ = desk
    folder = tmp_path / "models"
    folder.mkdir()
    base = gguf(folder / "base.gguf", general__name="Base", general__architecture="tiny", tiny__context_length=4096)
    # A file says itself what it is, and which model it was made for: an adapter by the name of the model it was trained on, a projector by carrying its model's name.
    terse = gguf(folder / "terse.gguf", general__name="Terse", general__type="adapter", general__architecture="tiny", general__base_model__0__name="some/folder/Base")
    stray = gguf(folder / "stray.gguf", general__name="Stray", general__type="adapter", general__architecture="tiny", general__base_model__0__name="Another Model")
    eyes = gguf(folder / "eyes.gguf", general__name="Base", general__type="mmproj", general__architecture="clip")
    kept = Models(str(tmp_path / "loadcoach.db"))
    kept.put("base", {"gpus": 1, "flags": {"model": base, "ctx-size": 2048}})
    sign_in(browser, "jordan")

    # The library matrix filters by file kind; compatibility is inspected on the file page.
    listed = lambda kind: {row["name"] for row in browser.get("/api/v1/files", params={"type": kind}).json()["found"]["library"]}  # noqa: E731
    adapters, projectors = listed("adapter"), listed("projector")
    assert {"terse.gguf", "stray.gguf"} <= adapters and "eyes.gguf" not in adapters
    assert "eyes.gguf" in projectors and "terse.gguf" not in projectors

    # A model is made with an adapter from the adapter's own page. The model its file names comes first in the list, and a file that names none here is marked.
    page = browser.get("/api/v1/file", params={"path": terse}).json()
    other = browser.get("/api/v1/file", params={"path": stray}).json()
    assert page["file"]["facts"]["what"] == "adapter" and page["models"] == ["base"] and page["fits"] == ["base"]  # the page offers "terse" as its word, from the file's name
    assert other["models"] == ["base"] and not other["fits"] and other["file"]["facts"]["made_for"] == "Another Model"  # marked "not what this file says it is for"
    unnamed = browser.post("/api/v1/file", json={"path": terse, "do": "adapt", "model": "base", "short": "terse", "name": ""})
    assert unnamed.status_code == 422 and "Give the new model a name." in unnamed.json()["error"]["message"]
    made = browser.post("/api/v1/file", json={"path": terse, "do": "adapt", "model": "base", "short": "terse", "name": "base-terse"}).json()
    assert made["href"] == "/models/base-terse" and made["said"].startswith("Made base-terse: base with the adapter terse.")
    # A copy of the model with the adapter attached. The model it was made from is as it was.
    assert kept.stored("base-terse") == {"flags": {"model": base, "ctx-size": 2048}, "gpus": 1, "adapters": {"terse": {"file": terse}}}
    assert kept.stored("base") == {"gpus": 1, "flags": {"model": base, "ctx-size": 2048}}
    assert catalogue(browser)["base-terse"]["adapters"] == ["terse"]
    assert "base-terse" in browser.get("/api/v1/file", params={"path": terse}).json()["file"]["used_by"]

    # On a model's page an adapter is chosen from the adapters there are, not typed. A row with its word emptied is an adapter taken away.
    parts = {part["path"]: part for part in model_view(browser, "/models/base-terse")["parts"]}
    assert parts[terse]["fits"] and not parts[stray]["fits"] and parts[stray]["made_for"] == "Another Model"
    form = {"file": base, "ctx": "2048", "cards": "1"}
    change_model(browser, "/models/base-terse", {**form, "adapter": ["terse", "half", ""], "adapter_file": [terse, stray, ""], "adapter_scale": ["", "0.5", ""]})
    assert kept.stored("base-terse")["adapters"] == {"terse": {"file": terse}, "half": {"file": stray, "scale": 0.5}}
    wrong = change_model(browser, "/models/base-terse", {**form, "adapter": ["a name"], "adapter_file": [terse], "adapter_scale": [""]})
    assert wrong.status_code == 422 and "A name is letters, digits, dots and dashes." in wrong.json()["error"]["message"]  # the page's draft keeps what was typed
    change_model(browser, "/models/base-terse", {**form, "adapter": ["", ""], "adapter_file": [terse, stray], "adapter_scale": ["", ""]})
    assert "adapters" not in kept.stored("base-terse")

    # A model that sees is made from the projector's page: a copy with the projector, under a name of its own. The model it was made from stays blind.
    unnamed = browser.post("/api/v1/file", json={"path": eyes, "do": "project", "model": "base", "name": ""})
    assert unnamed.status_code == 422 and "Give the new model a name." in unnamed.json()["error"]["message"]
    seeing = browser.post("/api/v1/file", json={"path": eyes, "do": "project", "model": "base", "name": "base-vision"}).json()
    assert seeing["href"] == "/models/base-vision" and seeing["said"].startswith("Made base-vision: base with the projector eyes.gguf")
    assert kept.stored("base-vision") == {"flags": {"model": base, "ctx-size": 2048, "mmproj": eyes}, "gpus": 1} and "mmproj" not in kept.stored("base")["flags"]
    assert catalogue(browser)["base-vision"]["vision"]
    # On a model's page the projector is chosen from the projectors there are, or taken away. It is not a flag to type.
    fields = Form(model_view(browser, "/models/base-vision")).fields
    assert ["projector", eyes] in fields and ["flag", "mmproj"] not in fields
    assert next(part for part in model_view(browser, "/models/base-vision")["parts"] if part["path"] == eyes)["fits"]
    change_model(browser, "/models/base-vision", {**form, "projector": ""})
    assert "mmproj" not in kept.stored("base-vision")["flags"]


def test_the_batches_page_shows_how_far_each_has_got_and_gives_its_answers(live_desk):
    browser, compute, users = live_desk
    pat = httpx.Client(base_url=compute, headers={"authorization": "Bearer " + users.new_key("pat")}, timeout=30)
    line = lambda number, body: json.dumps({"custom_id": f"q{number}", "method": "POST", "url": "/v1/chat/completions", "body": body})  # noqa: E731
    slow = {"model": "small", "sleep": 1.5, "messages": [{"role": "user", "content": "hello"}]}
    file = pat.post("/v1/files", data={"purpose": "batch"}, files={"file": ("in.jsonl", "\n".join([line(0, {**slow, "sleep": 0}), line(1, slow), line(2, slow)]))}).json()
    batch = pat.post("/v1/batches", json={"input_file_id": file["id"], "endpoint": "/v1/chat/completions", "completion_window": "24h"}).json()

    sign_in(browser, "pat")
    assert browser.get("/batches").status_code == 200
    listed = lambda: {row["id"]: row for row in browser.get("/api/v1/batches").json()["batches"]}  # noqa: E731
    deadline = time.monotonic() + 5
    while listed()[batch["id"]]["request_counts"]["completed"] < 1 and time.monotonic() < deadline:
        time.sleep(0.05)
    row = listed()[batch["id"]]
    assert row["status"] == "in_progress" and row["request_counts"]["completed"] == 1 and row["user"] == "pat" and row["may_cancel"]
    assert row["created_at"].endswith("+00:00")

    cancelled = browser.post("/batches", data={"batch": batch["id"], "do": "cancel"})
    assert cancelled.url.path == "/batches" and cancelled.url.params["said"].startswith("Cancelled. The answers there were are kept")
    while listed()[batch["id"]]["status"] != "cancelled" and time.monotonic() < deadline + 5:
        time.sleep(0.05)
    after = listed()[batch["id"]]
    output = pat.get(f"/v1/batches/{batch['id']}").json()["output_file_id"]
    assert after["output_file_id"] == output and after["may_download"] and not after["may_cancel"]
    answers = browser.get(f"/batches/{output}")
    assert answers.headers["content-disposition"] == f'attachment; filename="{output}.jsonl"' and json.loads(answers.text)["custom_id"] == "q0"

    # Someone who may see everyone's requests sees the batch, and how far it got. Its answers are pat's.
    browser.post("/sign-out")
    sign_in(browser, "jordan")
    others = listed()
    assert batch["id"] in others and not others[batch["id"]]["may_download"] and browser.get(f"/batches/{output}").status_code == 404
    browser.post("/sign-out")
    sign_in(browser, "cam")
    assert browser.get("/api/v1/batches").json()["batches"] == []


def finished_backup(browser, nodes):
    """Start a manual backup of these nodes through the API and follow its job until it finishes; returns the job."""
    import time
    started = browser.post("/api/v1/backups", json={"nodes": nodes})
    assert started.status_code == 200 and "Backup started." in started.json()["said"], started.text
    identifier = started.json()["id"]
    for _ in range(600):
        job = next(one for one in browser.get("/api/v1/backups").json()["jobs"] if one["id"] == identifier)
        if job["finished"] is not None:
            return job
        time.sleep(0.05)
    raise AssertionError("the backup never finished")


def test_backup_page_creates_a_verified_backup_on_each_selected_node(desk, tmp_path, backup_keys):
    backup_keys.configure(tmp_path / 'backups')
    backup_keys.configure(tmp_path / 'data/backups')
    browser, _, _ = desk
    sign_in(browser, "jordan")
    assert browser.get("/backups").status_code == 200
    listed = browser.get("/api/v1/backups").json()
    assert listed["backups"] == [] and all(node["last_verified"] is None for node in listed["nodes"])
    assert [node["name"] for node in listed["nodes"]] == ["front", "compute"] and listed["nodes"][0]["inventory"]

    # Each node backs up its own data; the control node and compute each get a verified archive with the same identifier.
    job = finished_backup(browser, ["front", "compute"])
    assert not job["failed"] and job["message"] == "Verified backups: front, compute. "
    # Whoever started it gets a Work notice, whatever their long-running-work preference says.
    notices = browser.get("/account/notices").json()["items"]
    assert any(item["title"] == "Backup completed" and item["href"] == "/backups" for item in notices), notices
    listed = browser.get("/api/v1/backups").json()
    assert sorted(row["node"] for row in listed["backups"]) == ["compute", "front"]
    assert {row["id"] for row in listed["backups"]} == {job["id"]} and all(row["verification"]["state"] == "verified" for row in listed["backups"])
    assert all(node["last_verified"]["id"] == job["id"] for node in listed["nodes"])
    assert browser.get(f"/backups/{job['id']}?node=compute").status_code == 200
    front, compute = (browser.get(f"/api/v1/backups/{job['id']}?node={name}").json() for name in ("front", "compute"))
    assert "weightroom.service" in front["services_to_stop"] and any("accounts.db" in file["source"] for file in front["files"])
    assert "loadcoach.service" in compute["services_to_stop"] and any("loadcoach.db" in file["source"] for file in compute["files"])
    assert compute["verification"]["counts"]
    assert browser.get(f"/api/v1/backups/{job['id']}?node=elsewhere").status_code == 404


def test_backup_post_cannot_bypass_permissions_or_encryption_setup(desk, tmp_path, backup_keys):
    browser, _, _ = desk
    sign_in(browser, 'pat')
    assert browser.post('/api/v1/backups', json={'nodes': ['front']}).status_code == 403
    assert browser.get('/api/v1/backups').status_code == 403
    sign_in(browser, 'jordan')
    assert 'Choose at least one node' in browser.post('/api/v1/backups', json={'nodes': []}).json()['error']['message']
    assert browser.post('/api/v1/backups', json={'nodes': ['elsewhere']}).status_code == 400
    assert browser.post('/api/v1/backups', json={'nodes': 'front'}).status_code == 400
    refused = finished_backup(browser, ['front', 'compute'])
    assert refused['failed'] and 'front: Backup encryption is not configured' in refused['message']
    assert 'compute: Compute backup failed: Backup encryption is not configured' in refused['message']
    assert not list((tmp_path / 'backups').glob('*/archive*')) and not list((tmp_path / 'data/backups').glob('*/archive*'))
    # Nodes are independent: the control node's key lets its backup succeed while compute's is still refused.
    backup_keys.configure(tmp_path / 'data/backups')
    partial = finished_backup(browser, ['front', 'compute'])
    assert partial['failed'] and 'Verified backups: front.' in partial['message'] and 'compute: Compute backup failed' in partial['message']
    # One notice per job: a node's own backup failure event does not add another.
    failed = [item for item in browser.get("/account/notices").json()["items"] if item["title"] == "Backup failed"]
    assert len(failed) == 2, failed
    assert list((tmp_path / 'data/backups').glob('*/archive*')) and not list((tmp_path / 'backups').glob('*/archive*'))
    # Retention is a whole number from 0 through 100.
    assert browser.post('/api/v1/backups/retention', json={'retention': '101'}).status_code == 422
    saved = browser.post('/api/v1/backups/retention', json={'retention': '4'})
    assert saved.status_code == 200 and browser.get('/api/v1/backups').json()['retention'] == 4

def test_database_page_lists_front_tables_and_exports_restorable_sql(desk, tmp_path):
    browser, _, _ = desk
    sign_in(browser, "jordan")
    assert browser.get("/databases").status_code == 200
    assert browser.get('/api/v1/databases/migrations').json() == {'profiles': [], 'reports': []}
    snapshot = browser.get('/api/v1/databases/snapshot').json()
    chat = next(row for row in snapshot['databases'] if row['id'] == 'chat.db')
    assert chat['tables'] == [] and chat['records'] is None
    details = browser.get(chat['detail_url']).json()
    assert any(table['name'] == 'conversations' and table['records'] == 0 for table in details['tables'])

    dumped = browser.get("/databases/front/chat.db/dump?table=conversations")
    assert dumped.status_code == 200 and "CREATE TABLE conversations" in dumped.text
    restored = sqlite3.connect(tmp_path / "chat-table.db")
    restored.executescript(dumped.text)
    assert restored.execute("SELECT COUNT(*) FROM conversations").fetchone()[0] == 0
    restored.close()


def test_store_health_permissions_backup_age_and_compute_outage(desk, tmp_path, backup_keys):
    backup_keys.configure(tmp_path / 'backups')
    backup_keys.configure(tmp_path / 'data/backups')
    browser, compute, _ = desk
    sign_in(browser, "pat")
    assert browser.get("/databases").status_code == 403
    assert browser.get("/api/v1/databases/snapshot").status_code == 403
    sign_in(browser, "jordan")
    health = lambda: browser.get("/api/v1/databases/snapshot").json()  # noqa: E731
    stores = health()["store_health"]
    chat = next(store for store in stores if "default_weightroom_chat" in json.dumps(store))
    assert "weightroom.chat" in chat["bindings"] and chat["backup"]["state"] != "fresh" and chat["backup"]["age_seconds"] is None
    finished_backup(browser, ["front", "compute"])
    chat = next(store for store in health()["store_health"] if "default_weightroom_chat" in json.dumps(store))
    assert chat["backup"]["state"] == "fresh" and chat["backup"]["age_seconds"] is not None
    compute.off = True
    snapshot = health()
    assert "default_weightroom_chat" in json.dumps(snapshot["store_health"])
    assert "compute is not answering" in snapshot["inventory_error"] + " ".join(node.get("error", "") for node in snapshot["nodes"])


def test_database_page_remains_available_when_spotter_is_unavailable(desk_with_machine):
    browser, _, machine, _, _ = desk_with_machine
    sign_in(browser, "jordan")
    for unavailable in (False, True):
        machine.off = unavailable
        snapshot = browser.get("/api/v1/databases/snapshot")
        assert snapshot.status_code == 200
        assert "default_weightroom_chat" in json.dumps(snapshot.json()["store_health"])


def test_multimedia_gpu_names_are_escaped_in_attribute(desk, tmp_path):
    browser, _, _ = desk
    file = gguf(tmp_path / 'image.gguf')
    Models(str(tmp_path / 'loadcoach.db')).put('escaped-image', {
        'engine': 'sdcpp', 'gpus': ['CUDA0'], 'flags': {'model': file, 'ctx-size': 0},
        'sdcpp': {'family': 'sdxl', 'components': {}, 'defaults': {}, 'limits': {}, 'host_ram_mib': 8192}})
    sign_in(browser, 'jordan')
    view = model_view(browser, '/models/escaped-image')
    assert view['kind'] == 'multimedia' and view['model']['gpus'] == ['CUDA0']  # React writes it as text, never markup


def test_initial_parallel_context_is_capped_to_total():
    from engines.llama_cpp.form import parallel_fields
    assert parallel_fields({'ctx-size': 262114}, 262144)['context'] == 262114
    saved = parallel_fields({'ctx-size': 100, 'kv-unified-per-slot': 200})
    assert saved['exceeds_total'] and saved['context'] == 200


def test_measure_memory_counts_copies_on_every_node_not_only_compute():
    from weightroom.app import measure_button, measure_plan, model_copies, node_measuring
    smol = {"name": "smol", "locations": [{"machine": "compute", "name": "smol"}, {"machine": "gpu-b", "name": "smol"},
                                          {"machine": "gpu-c", "name": "smol-135m"}, {"machine": "gpu-d", "name": "smol"}]}
    qwen = {"name": "qwen", "locations": [{"machine": "compute", "name": "qwen"}]}
    known = {"to_measure": [], "measuring": None, "models": [smol, qwen], "nodes": {
        "compute": {"to_measure": [], "measuring": None}, "gpu-b": {"to_measure": [], "measuring": None},
        "gpu-c": {"to_measure": ["smol-135m"], "measuring": None},
        "gpu-d": {"to_measure": ["smol"], "measuring": {"by": "jordan", "ended": "Every model was tried.", "done": [], "left": [], "failed": {}}}}}
    nodes = node_measuring(known)
    button = measure_button(known["models"], nodes)
    assert button["models"] == ["smol"] and button["running"] == [] and [run["node"] for run in button["runs"]] == ["gpu-d"]
    assert measure_plan(nodes, model_copies(smol)) == {"gpu-c": ["smol-135m"], "gpu-d": ["smol"]}
    assert measure_plan(nodes, model_copies(qwen)) == {}
    # One node's own catalogue, as on /models?node=gpu-c, has no locations and no nodes.
    one = {"to_measure": ["smol-135m"], "measuring": None, "models": [{"name": "smol-135m"}]}
    assert measure_button(one["models"], node_measuring(one, "gpu-c"), "gpu-c")["models"] == ["smol-135m"]
    # Every copy measured: nothing to press.
    for node in known["nodes"].values():
        node["to_measure"] = []
    assert measure_button(known["models"], node_measuring(known))["models"] == []
