"""Browser checks for account-scoped themes, using isolated ASGI apps and no real GPUs."""

import math
import re
from pathlib import Path

import pytest

from test_weightroom import desk, sign_in  # noqa: F401

playwright = pytest.importorskip("playwright.sync_api")


def change_theme(page, palette, mode):
    """Exercise the same live update used when another tab saves an appearance choice."""
    page.evaluate('''([palette, mode]) => {
        const key = 'weightroom-theme-v2:' + encodeURIComponent(document.documentElement.dataset.themeUser);
        const value = JSON.stringify({palette, mode});
        localStorage.setItem(key, value);
        window.dispatchEvent(new StorageEvent('storage', {key, newValue: value}));
    }''', [palette, mode])


def contrast(first, second):
    def luminance(color):
        if color.startswith('oklch('):  # the React console's suite tokens: OKLCH to linear sRGB
            lightness, chroma, hue = (float(value) for value in re.findall(r'[\d.]+', color)[:3])
            a, b = chroma * math.cos(math.radians(hue)), chroma * math.sin(math.radians(hue))
            l, m, s = ((lightness + x * a + y * b) ** 3 for x, y in ((.3963377774, .2158037573), (-.1055613458, -.0638541728), (-.0894841775, -1.2914855480)))
            channels = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
                        -.0041960863 * l - .7034186147 * m + 1.7076147010 * s]
            channels = [min(max(value, 0), 1) for value in channels]
            return sum(value * factor for value, factor in zip(channels, (.2126, .7152, .0722)))
        values = [int(color[index:index + 2], 16) for index in (1, 3, 5)] if color.startswith("#") else [int(value) for value in re.findall(r"\d+", color)[:3]]
        channels = [value / 255 for value in values]
        channels = [value / 12.92 if value <= .04045 else ((value + .055) / 1.055) ** 2.4 for value in channels]
        return sum(value * factor for value, factor in zip(channels, (.2126, .7152, .0722)))
    bright, dim = sorted((luminance(first), luminance(second)), reverse=True)
    return (bright + .05) / (dim + .05)


@pytest.mark.parametrize('width', [1440, 390])
def test_chat_code_and_thinking_retheme_with_readable_text_in_every_palette(desk, width):
    from test_console_browser import browser_context

    server, _, users = desk
    sign_in(server, 'jordan')
    chats = server.app.state.conversations.state.chats
    ref = chats.start(users.identity('jordan'), 'Theme review')
    chats.say(ref, 'user', 'Review this example.')
    chats.say(ref, 'assistant', 'Use `--temperature`:\n\n```python\nprint("Hello")\n```',
              model='sample', reasoning='Thinking through the example.',
              plugin_events=[{'type': 'tool_result', 'name': 'example', 'output': 'A tool result.'}])
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/account/appearance')
        palettes = page.locator('[name=palette]').evaluate_all('fields => fields.map(field => field.value)')
        page.goto(f'http://console.test/chat/{ref}')  # Text chat is React; its thinking sits on the suite's sunken surface
        page.locator('[data-thinking]').first.wait_for()
        page.locator('[data-thinking]').evaluate_all('nodes => nodes.forEach(node => node.open = true)')
        for mode in ('light', 'dark'):
            for palette in palettes:
                change_theme(page, palette, mode)
                samples = page.locator('#chat-main pre, #chat-main code').evaluate_all('''nodes => nodes.map(node => {
                    const style = getComputedStyle(node);
                    let parent = node, background;
                    do { background = getComputedStyle(parent).backgroundColor; parent = parent.parentElement; }
                    while (background === 'rgba(0, 0, 0, 0)' && parent);
                    return {tag: node.tagName, text: node.textContent, color: style.color, background};
                })''')
                assert len(samples) >= 4, samples
                for sample in samples:
                    assert contrast(sample['color'], sample['background']) >= 4.5, (palette, mode, sample)
        # Streamed answers and fragment replacements inherit the current theme immediately.
        page.locator('[data-thinking]').first.evaluate('node => node.replaceWith(node.cloneNode(true))')
        before = page.locator('[data-thinking] pre').first.evaluate('node => getComputedStyle(node).color')
        change_theme(page, 'sage', 'light')
        page.wait_for_function("document.documentElement.dataset.theme === 'sage'")
        after = page.locator('[data-thinking] pre').first.evaluate('node => getComputedStyle(node).color')
        assert after != before and contrast(after, '#ffffff') >= 4.5, (before, after)  # the suite Sage theme's light muted text
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        browser.close()


@pytest.mark.parametrize('width', [1440, 390])
def test_table_headers_and_field_groups_follow_the_saved_theme(desk, width):
    from test_console_browser import browser_context
    server, _, users = desk
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({'width': width, 'height': 1000})
        for mode in ('light', 'dark'):
            previous = None
            for palette in ('harbour', 'hearth', 'slate'):
                page.goto('http://console.test/account/appearance')
                page.locator(f'[name=palette][value="{palette}"]').check()
                page.select_option('#theme-mode', mode)
                page.get_by_role('button', name='Save theme', exact=True).click()
                # Usage and Model requests moved to the React console; My account's logs keep a Jinja table and the Limits settings a field group.
                read = '''selector => {
                    const style = getComputedStyle(document.querySelector(selector));
                    const root = getComputedStyle(document.documentElement);
                    const sample = document.createElement('span');
                    sample.style.background = root.getPropertyValue('--theme-subtle');
                    document.body.append(sample);
                    const subtle = getComputedStyle(sample).backgroundColor;
                    sample.remove();
                    return [[style.color, style.backgroundColor], [getComputedStyle(document.querySelector('.suite-top')).color,
                            getComputedStyle(document.querySelector('.suite-top')).backgroundColor], subtle];
                }'''
                page.goto('http://console.test/account/logs')
                page.locator('main .table thead th').first.wait_for()  # the list arrives after the page
                header, nav, subtle = page.evaluate(read, 'main .table thead th')
                page.goto('http://console.test/models/images')  # a Jinja page with unit fields (model_form.html in the setup dialog; move again when Images moves)
                page.locator('.input-group-text').first.wait_for(state='attached')
                field, _, _ = page.evaluate(read, '.input-group-text')
                colors = {'nav': nav, 'header': header, 'field': field, 'subtle': subtle}
                for component in ('nav', 'header', 'field'):
                    assert colors[component][1] == colors['subtle'], (mode, palette, component, colors)
                for component in ('header', 'field'):
                    assert contrast(*colors[component]) >= 4.5, (mode, palette, component, colors)
                if previous:
                    assert colors['nav'][1] != previous['nav'][1]
                    assert colors['header'] != previous['header'] and colors['field'] != previous['field']
                previous = colors
                if width == 390:
                    page.get_by_role('button', name='Menu', exact=True).click()
                    dialog = page.get_by_role('dialog', name='Navigation', exact=True)
                    assert dialog.evaluate('(e) => getComputedStyle(e).backgroundColor === getComputedStyle(document.documentElement).backgroundColor')
                    page.keyboard.press('Escape')
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        browser.close()


def test_theme_picker_contrast_persistence_account_isolation_and_mobile(desk, tmp_path):
    server, _, users = desk
    sign_in(server, "jordan")
    with playwright.sync_playwright() as engine:
        browser = engine.chromium.launch(headless=True, args=["--disable-gpu"])
        context = browser.new_context(viewport={"width": 1440, "height": 1100}, color_scheme="light")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))

        def serve(route):
            if route.request.url.split('?', 1)[0] in ('http://themes.test/strip/stream', 'http://themes.test/api/v1/strip/stream'):  # the React pages' strip
                from front_helpers import serve_browser_request
                return serve_browser_request(server, 'http://themes.test', route)
            response = server.get(route.request.url.replace("http://themes.test", ""))
            route.fulfill(status=response.status_code, content_type=response.headers.get("content-type", "text/html"), body=response.content)

        context.route("http://themes.test/**", serve)
        page.goto("http://themes.test/account/appearance")
        page.add_style_tag(content="*, *::before, *::after { transition: none !important; animation: none !important; }")
        assert page.locator("[name=palette]").count() == 16
        assert page.locator("[data-theme-options] > .theme-option").count() == 16
        assert page.locator("html").get_attribute("data-theme-user") == users.identity("jordan")
        palettes = page.locator("[name=palette]").evaluate_all("inputs => inputs.map(input => input.value)")
        added = {"hearth", "sandstone", "ash", "steel", "slate"}  # a sample, saved and reloaded below
        assert added <= set(palettes)
        assert page.locator(".theme-group-heading").count() == 0
        removed = {"linen", "amber", "mint", "lavender", "sunflower", "forest", "carbon-cyan", "ocean"}
        assert not removed & set(palettes)
        assert palettes == ["hearth", "ember", "sandstone", "moss", "sage", "tide", "harbour", "dusk",
                            "heather", "rosewood", "galaxy", "paper", "graphite", "slate", "ash", "steel"]  # the suite's 16
        for mode in ("light", "dark"):
            for palette in palettes:
                page.locator(f'[name=palette][value="{palette}"]').check()
                page.select_option("#theme-mode", mode)
                assert page.locator("html").get_attribute("data-site-theme") == palette
                assert page.locator("html").get_attribute("data-bs-theme") == mode
                assert not page.locator("#theme-mode").is_disabled()
                colors = page.evaluate("""() => {
                    const root = getComputedStyle(document.documentElement);
                    const token = name => root.getPropertyValue('--theme-' + name).trim();
                    const body = getComputedStyle(document.body);
                    const button = getComputedStyle(document.querySelector('[data-theme-form] .btn-primary'));
                    const navbar = getComputedStyle(document.querySelector('.suite-top'));
                    const navLink = getComputedStyle(document.querySelector('.category-links .nav-link'));
                    const rail = getComputedStyle(document.querySelector('.site-sidebar'));
                    const logout = getComputedStyle(document.querySelector('.site-sidebar button'));
                    return {bg: token('bg'), surface: token('surface'), text: token('text'),
                        muted: token('muted'), accent: token('accent'), button: token('button'),
                        bodyText: body.color, bodyBg: body.backgroundColor,
                        navText: navLink.color, navBg: navbar.backgroundColor,
                        logoutText: logout.color, logoutBg: logout.backgroundColor, railBg: rail.backgroundColor,
                        buttonText: button.color, buttonBg: button.backgroundColor};
                }""")
                for foreground, background in (("text", "bg"), ("text", "surface"), ("muted", "surface"), ("accent", "surface")):
                    assert contrast(colors[foreground], colors[background]) >= 4.5, (palette, mode, foreground)
                assert contrast("#ffffff", colors["button"]) >= 4.5, (palette, mode, "button")
                assert contrast(colors["bodyText"], colors["bodyBg"]) >= 4.5, (palette, mode, "body CSS")
                assert contrast(colors["buttonText"], colors["buttonBg"]) >= 4.5, (palette, mode, "button CSS")
                assert contrast(colors['navText'], colors['navBg']) >= 4.5, (palette, mode, 'navigation CSS')
                assert contrast(colors['logoutText'], colors['railBg']) >= 4.5, (palette, mode, 'logout CSS')
                assert colors['logoutBg'] == 'rgba(0, 0, 0, 0)', (palette, mode, 'logout background')

        page.locator('[name=palette][value="galaxy"]').check()
        page.select_option("#theme-mode", "light")
        page.get_by_role("button", name="Save theme", exact=True).click()
        assert "Theme saved" in page.locator("#theme-status").inner_text()
        page.reload()
        assert page.locator("html").get_attribute("data-site-theme") == "galaxy"
        assert page.locator("html").get_attribute("data-bs-theme") == "light"
        page.goto("http://themes.test/models")  # a React console page: the suite's attributes carry the same choice
        playwright.expect(page.locator("html")).to_have_attribute("data-theme", "galaxy")
        playwright.expect(page.locator("html")).to_have_attribute("data-mode", "light")

        sign_in(server, "pat")
        page.goto("http://themes.test/account/appearance")
        assert page.locator("html").get_attribute("data-site-theme") == "harbour"
        sign_in(server, "jordan")
        page.reload()
        assert page.locator("html").get_attribute("data-site-theme") == "galaxy"
        page.locator('[name=palette][value="rosewood"]').check()
        page.get_by_role("button", name="Reset preview", exact=True).click()
        assert page.locator("html").get_attribute("data-site-theme") == "galaxy"

        images = Path("data/theme-previews")
        images.mkdir(parents=True, exist_ok=True)
        page.locator('[data-theme-form]').screenshot(path=str(images / "light-palettes.png"), animations="disabled", style="header.sticky-top { visibility: hidden !important; }")
        page.select_option("#theme-mode", "dark")
        page.locator('[name=palette][value="dusk"]').check()
        page.locator('[data-theme-form]').screenshot(path=str(images / "dark-palettes.png"), animations="disabled", style="header.sticky-top { visibility: hidden !important; }")
        page.set_viewport_size({"width": 390, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=str(images / "mobile.png"))

        page.get_by_role("button", name="Use default", exact=True).click()
        page.emulate_media(color_scheme="dark")
        playwright.expect(page.locator("html")).to_have_attribute("data-bs-theme", "dark")
        page.emulate_media(color_scheme="light")
        playwright.expect(page.locator("html")).to_have_attribute("data-bs-theme", "light")
        page.emulate_media(color_scheme="dark")
        for palette in sorted(added):
            page.locator(f'[name=palette][value="{palette}"]').check()
            page.select_option("#theme-mode", "system")
            page.get_by_role("button", name="Save theme", exact=True).click()
            page.reload()
            assert page.locator("html").get_attribute("data-site-theme") == palette
            assert page.locator("html").get_attribute("data-bs-theme") == "dark"
            assert not page.locator("#theme-mode").is_disabled()
            page.emulate_media(color_scheme="light")
            playwright.expect(page.locator("html")).to_have_attribute("data-bs-theme", "light")
            page.emulate_media(color_scheme="dark")
            playwright.expect(page.locator("html")).to_have_attribute("data-bs-theme", "dark")
        # A choice saved before the suite themes moves once to the theme it became, by the approved table;
        # an old id that is also a suite id (slate) still means the old palette.
        moved = {"sunflower": "hearth", "forest": "sage", "slate": "harbour", "carbon-cyan": "slate", "linen": "harbour"}
        for old, new in moved.items():
            page.evaluate("""([identity, palette]) => {
                const name = encodeURIComponent(identity);
                localStorage.removeItem('weightroom-theme-v2:' + name);
                localStorage.setItem('weightroom-theme-v1:' + name, JSON.stringify({palette, mode: 'dark'}));
            }""", [users.identity("jordan"), old])
            page.reload()
            assert page.locator("html").get_attribute("data-site-theme") == new, old
            assert page.locator("html").get_attribute("data-bs-theme") == "dark"
            assert page.evaluate("""identity => [localStorage.getItem('weightroom-theme-v1:' + encodeURIComponent(identity)),
                JSON.parse(localStorage.getItem('weightroom-theme-v2:' + encodeURIComponent(identity))).palette]""",
                users.identity("jordan")) == [None, new]
        page.evaluate("() => { Storage.prototype.setItem = () => { throw new Error('disabled'); }; }")
        page.get_by_role("button", name="Save theme", exact=True).click()
        assert "could not save" in page.locator("#theme-status").inner_text()
        assert errors == []
        browser.close()


def test_shared_link_and_danger_buttons_have_readable_text(desk):
    from test_console_browser import browser_context
    server, _, _ = desk
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/account/appearance')
        palettes = page.locator('[name=palette]').evaluate_all('fields => fields.map(field => field.value)')
        page.evaluate('''() => {
            const card = document.createElement('div'); card.className = 'card'; card.id = 'contrast-samples';
            for (const kind of ['link', 'outline-danger']) {
                const button = document.createElement('button'); button.className = 'btn btn-' + kind;
                button.textContent = kind; card.append(button);
            }
            document.querySelector('main').append(card);
        }''')
        for mode in ('light', 'dark'):
            for palette in palettes:
                change_theme(page, palette, mode)
                page.wait_for_timeout(220)  # Allow the shared button color transition to settle.
                samples = page.locator('#contrast-samples button').evaluate_all('''nodes => nodes.map(node => ({
                    color: getComputedStyle(node).color, background: getComputedStyle(node.parentElement).backgroundColor
                }))''')
                for sample in samples:
                    assert contrast(sample['color'], sample['background']) >= 4.5, (palette, mode, sample)
        browser.close()
