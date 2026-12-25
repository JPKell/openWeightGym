"""Offline node controls stay visible and disabled without blocking personal settings."""

import pytest
from playwright.sync_api import sync_playwright, expect

from front_helpers import serve_browser_request
from test_weightroom import desk, sign_in  # noqa: F401


@pytest.mark.parametrize("width", [1440, 390])
def test_offline_node_controls_in_browser(desk, width):
    server, switch, users = desk
    users.change("jordan", own={"add": ["front-wake"]})
    sign_in(server, "jordan")
    # Wake settings belong to the control node; the offline notice offers Wake only once they exist.
    assert (
        server.post("/api/v1/settings/machines", json={"node": "compute", "values": {"wake_mac": "00:11:22:33:44:55"}}).status_code == 200
    )
    assert server.get("/api/v1/compute-nodes").status_code == 200  # the node answers once, as a running one has
    switch.off = True
    with sync_playwright() as engine:
        browser = engine.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": width, "height": 1000})
        context.add_init_script("window.EventSource = class { close() {} };")
        context.route("http://offline.test/**", lambda route: serve_browser_request(server, "http://offline.test", route))
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto("http://offline.test/compute-nodes")
        expect(page.get_by_text("compute is not answering", exact=False).first).to_be_visible()
        buttons = page.locator("#inference-engines form button:not([role=switch])")
        expect(buttons.first).to_be_visible()
        for button in buttons.all():
            expect(button).to_be_disabled()
            expect(button).to_have_attribute("title", "compute is unavailable")
        expect(page.get_by_role("button", name="Wake compute", exact=False).first).to_be_enabled()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.goto("http://offline.test/account/appearance")
        for button in page.locator('form[method="post"] button.btn-primary').all():
            expect(button).to_be_enabled()
        assert not errors
        browser.close()
