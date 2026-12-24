"""Fingerprints: the archive API over the real LoadCoach archive, and the React page over it."""

import json
from datetime import datetime
from pathlib import Path

import pytest

from fingerprint_samples import samples
from loadcoach.models import Models
from test_weightroom import desk, sign_in  # noqa: F401
from weightroom import web_console
from weightroom.display import moment

built = pytest.mark.skipif(not (web_console.WEB_DIR / "index.html").exists(), reason="the React console is not built (make web)")


@pytest.fixture
def archive(desk, tmp_path):
    server, switch, _ = desk
    records = samples()
    records[0]["files"]["model"]["says"].update(chat_template=False, embedding_length=0)
    records[1]["model"] = "<img src=x onerror=alert(1)>"
    records[-1]["files"]["model"]["says"] = None
    library = Models(str(tmp_path / "loadcoach.db"))
    with library.db:
        for record in records:
            record["first"] = datetime.fromisoformat(record["first"]).timestamp()
            details = {key: value for key, value in record.items() if key not in ("fingerprint", "first")}
            library.db.execute(
                "INSERT INTO fingerprints (fingerprint, first, details) VALUES (?, ?, ?)",
                (record["fingerprint"], record["first"], json.dumps(details)),
            )
    sign_in(server, "jordan")
    return server, switch, records


def test_the_archive_api_lists_every_record_with_its_node_and_refuses_who_may_not_see_it(archive):
    server, _, records = archive
    answer = server.get("/api/v1/fingerprints")
    assert answer.status_code == 200 and answer.headers["cache-control"] == "no-store"
    body = answer.json()
    assert body["may_see_log"] is True
    listed = {one["fingerprint"]: one for one in body["fingerprints"]}
    assert len(listed) == len(records)
    for record in records:
        one = listed[record["fingerprint"]]
        assert one["node"] == "compute"  # the node that recorded it, as the combined archive lists it
        assert one["files"] == record["files"] and one["settings"] == record["settings"]
        assert moment(one["first"]).timestamp() == record["first"] and one["first"].endswith("+00:00")
    assert server.get("/fingerprints").status_code in (200, 503)  # the React page (503 without a build)
    sign_in(server, "pat")
    assert server.get("/api/v1/fingerprints").status_code == 403


def test_signed_out_callers_get_no_archive(desk):
    server, _, _ = desk
    assert server.get("/api/v1/fingerprints").status_code == 401


@built
@pytest.mark.parametrize("width", [1440, 390])
def test_the_explorer_filters_previews_opens_a_record_and_returns(archive, width, tmp_path):
    from test_console_browser import browser_context, playwright

    expect = playwright.expect
    server, _, records = archive
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({"width": width, "height": 1000})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto("http://console.test/fingerprints")
        expect(page.locator("#fingerprint-rows [data-record]")).to_have_count(12)
        page.locator('[data-fingerprint-page-step="1"]').click()
        expect(page.locator("#page-summary")).to_have_text("Showing 13–24 of 24")
        page.locator("#page-size").select_option("all")
        expect(page.locator("#fingerprint-rows [data-record]")).to_have_count(24)
        page.locator("#start").fill("qwen3-32b")
        expect(page.locator("#match-count")).to_have_text("3 of 24 records")
        page.locator("#context-filter").select_option("16384")
        expect(page.locator("#match-count")).to_have_text("1 of 24 records")
        with page.expect_download() as saved:
            page.locator("#export-directory").click()
        exported = json.loads(Path(saved.value.path()).read_text())
        assert len(exported) == 1 and exported[0]["settings"]["flags"]["ctx-size"] == 16384
        page.locator("#start").fill("not-present")
        expect(page.get_by_text("No matching fingerprints", exact=True)).to_be_visible()
        expect(page.locator("#export-directory")).to_be_disabled()
        page.locator("#start").fill(records[2]["fingerprint"][:16])
        page.locator("#context-filter").select_option("")
        expect(page.locator("#match-count")).to_have_text("1 of 24 records")
        page.locator("#fingerprint-rows [data-field=model]").click()
        if width > 900:
            peek = page.locator("#record-peek")
            expect(peek).to_have_attribute("data-selected-fingerprint", records[2]["fingerprint"])
            expect(peek).to_contain_text(records[2]["files"]["model"]["sha256"])
            peek.get_by_role("link", name="Open complete record").click()
        expect(page.locator("#record-hash")).to_have_text(records[2]["fingerprint"])
        expect(page.locator("#file-records [data-file-hash]")).to_have_count(2)
        assert not page.evaluate("document.documentElement.scrollWidth > innerWidth")
        page.screenshot(path=str(tmp_path / f"fingerprint-record-{width}.png"), full_page=True)
        page.locator("#setting-search").fill("seed")
        expect(page.locator("#setting-rows tr")).to_have_count(1)
        with page.expect_download() as saved:
            page.get_by_role("button", name="Download JSON").click()
        exported = json.loads(Path(saved.value.path()).read_text())
        assert exported["fingerprint"] == records[2]["fingerprint"] and exported["files"] == records[2]["files"]
        assert moment(exported["first"]).timestamp() == records[2]["first"]
        page.get_by_role("link", name="All fingerprints").click()
        expect(page.locator("#start")).to_have_value(records[2]["fingerprint"][:16])
        # A bookmark of a sorted, paged archive opens the same view.
        page.goto("http://console.test/fingerprints?sort=-5&page=2")
        expect(page.locator("#page-summary")).to_contain_text("Showing 13–")
        expect(page.locator("#fingerprints-table th").nth(4)).to_have_attribute("data-mark", "▼")
        assert page.locator("main h1:visible").count() == 1
        assert not errors
        browser.close()
