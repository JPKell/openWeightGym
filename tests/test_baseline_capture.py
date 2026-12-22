"""Baseline screenshots of every console page (migration phase 0), written only when asked.

    OWG_CAPTURE_BASELINE=1 .venv/bin/pytest -n 8 tests/test_baseline_capture.py

writes tests/baseline/pages/PAGE--THEME-WIDTH.webp for every page the all-page checks open
(tests/test_ui_consistency.py: sample data, no real data), light and dark, at 1440 and 390 px: the whole
page, cut at 4000 px, as WebP to keep the repository small. Docs articles are left out: their text comes
from docs/guide and is compared as text; the Docs library and its section pages are kept. Later phases
compare a rebuilt page with these by eye or with a visual diff; they are a record, not an assertion.
Without OWG_CAPTURE_BASELINE the test is skipped.
"""

import io
import os
import re
from pathlib import Path

import pytest
from PIL import Image

from test_ui_consistency import SHARDS, shard_of, ui_console, ui_host  # noqa: F401
from test_weightroom import desk_with_machine, sign_in  # noqa: F401

OUTPUT = Path(__file__).resolve().parent / "baseline" / "pages"
TALLEST = 4000
pytestmark = pytest.mark.skipif(not os.environ.get("OWG_CAPTURE_BASELINE"), reason="set OWG_CAPTURE_BASELINE=1 to write baselines")


def file_name(path, theme, width):
    """A stable name: random ids in the address become `id`."""
    slug = re.sub(r"[0-9a-f]{12,}|(?<=/)\d+(?=/|$)|[A-Za-z0-9_-]{20,}", "id", path.split("?")[0])
    slug = re.sub(r"[^A-Za-z0-9]+", "-", slug).strip("-") or "home"
    query = path.split("?", 1)[1] if "?" in path else ""
    if query and not query.startswith("path="):
        slug += "--" + re.sub(r"[^A-Za-z0-9]+", "-", query).strip("-")[:40]
    return f"{slug}--{theme}-{width}.webp"


def is_article(path):
    """A Docs article (/docs/SECTION/TOPIC), as opposed to the library and its section pages."""
    parts = path.split("?")[0].strip("/").split("/")
    return parts[0] == "docs" and len(parts) > 2


@pytest.mark.parametrize("shard", range(SHARDS))
@pytest.mark.parametrize("width", [1440, 390])
@pytest.mark.parametrize("theme", ["light", "dark"])
def test_capture_every_page(ui_console, width, theme, shard):  # noqa: F811
    from test_console_browser import browser_context, playwright

    server, paths = ui_console
    OUTPUT.mkdir(parents=True, exist_ok=True)
    failed = []
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({"width": width, "height": 1000})
        page.emulate_media(color_scheme=theme, reduced_motion="reduce")
        for path in shard_of(paths, shard):
            if is_article(path):
                continue
            sign_in(server, "jordan")
            answer = page.goto("http://console.test" + path)
            if answer.status != 200:
                failed.append((path, answer.status))
                continue
            page.wait_for_function(
                """!document.querySelector('[data-deferred-loader][hx-trigger="load"][aria-busy="true"], .htmx-settling')"""
            )
            shot = Image.open(io.BytesIO(page.screenshot(full_page=True, animations="disabled", caret="hide")))
            shot.crop((0, 0, shot.width, min(shot.height, TALLEST))).convert("RGB").save(
                OUTPUT / file_name(path, theme, width), "WEBP", quality=45, method=4
            )
        browser.close()
    assert failed == []
