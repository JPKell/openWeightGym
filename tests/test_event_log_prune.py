"""Pruning the event log on request: the library call, the Turnstile route and the Retention page."""

import time

from loadcoach.log import Log
from test_weightroom import desk, sign_in  # noqa: F401

DAY = 86400


def test_log_prune_takes_an_explicit_number_of_days(tmp_path):
    log = Log(tmp_path / "log.db", keep_days=365)
    log.add("group", "old", "jordan", "127.0.0.1")
    log.add("group", "new", "jordan", "127.0.0.1")
    old = time.time() - 40 * DAY
    log.db.execute("UPDATE events SET at=? WHERE id=(SELECT MIN(id) FROM events)", (old,))
    assert log.prune() == 0  # the standing policy (a year) keeps both
    assert log.prune(30) == 1
    assert log.prune(30) == 0
    assert log.keep_days == 365  # the setting is untouched


def test_default_event_retention_is_a_year():
    from turnstile.app import Settings

    assert Settings().keep_days == 365


def test_retention_page_prunes_once_and_asks_for_manage_settings(desk):
    browser, _, _ = desk
    sign_in(browser, "pat")
    assert browser.post("/settings/retention/prune-log", data={"days": "30"}).status_code == 403
    sign_in(browser, "jordan")
    assert browser.get("/api/v1/settings", params={"page": "retention"}).json()["prune_days"] == 365  # the React page's Prune the event log
    refused = browser.post("/settings/retention/prune-log", data={"days": "0"}, follow_redirects=False)
    assert "whole+number" in refused.headers["location"] or "whole%20number" in refused.headers["location"]
    assert "failed=1" in refused.headers["location"]
    done = browser.post("/settings/retention/prune-log", data={"days": "30"}, follow_redirects=False)
    assert done.status_code in (302, 303) and "Pruned" in done.headers["location"].replace("+", " ").replace("%20", " ")
