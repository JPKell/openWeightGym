"""Browser checks for account-scoped themes, using isolated ASGI apps and no real GPUs."""

import math
import re
from pathlib import Path

import pytest

from test_weightroom import desk, sign_in  # noqa: F401

playwright = pytest.importorskip("playwright.sync_api")

# The suite's 16 themes, in the picker's order (`themes` in @jpkell/ui).
PALETTES = ["hearth", "ember", "sandstone", "moss", "sage", "tide", "harbour", "dusk",
            "heather", "rosewood", "galaxy", "paper", "graphite", "slate", "ash", "steel"]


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
        palettes = PALETTES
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


COLORS = """() => {
    // The suite's tokens as the browser draws them, and the shell's navigation link on what lies under it.
    const drawn = (name, property) => {
        const sample = document.createElement('span');
        sample.style[property] = `var(--${name})`;
        document.body.append(sample);
        const value = getComputedStyle(sample)[property];
        sample.remove();
        return value;
    };
    const under = node => {
        let background;
        do { background = getComputedStyle(node).backgroundColor; node = node.parentElement; }
        while (background === 'rgba(0, 0, 0, 0)' && node);
        return background;
    };
    const link = [...document.querySelectorAll('header a, nav a')].find(node => node.offsetParent);
    return {bg: drawn('bg', 'backgroundColor'), surface: drawn('surface', 'backgroundColor'),
        text: drawn('text', 'color'), muted: drawn('text-muted', 'color'),
        bodyText: getComputedStyle(document.body).color, bodyBg: under(document.body),
        linkText: getComputedStyle(link).color, linkBg: under(link)};
}"""


def test_theme_picker_contrast_persistence_account_isolation_and_mobile(desk, tmp_path):
    """Every suite theme reads in both modes in the React frame; a choice saved in My account → Appearance stays
    with the account in this browser, follows the device in Match my device, and old saved choices move once."""
    server, _, users = desk
    sign_in(server, "jordan")
    with playwright.sync_playwright() as engine:
        browser = engine.chromium.launch(headless=True, args=["--disable-gpu"])
        context = browser.new_context(viewport={"width": 1440, "height": 1100}, color_scheme="light")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))

        def serve(route):  # the strip's endless stream answers with one frame (front_helpers)
            from front_helpers import serve_browser_request
            return serve_browser_request(server, 'http://themes.test', route)

        context.route("http://themes.test/**", serve)
        page.goto("http://themes.test/usage")
        page.add_style_tag(content="*, *::before, *::after { transition: none !important; animation: none !important; }")
        playwright.expect(page.locator("html")).to_have_attribute("data-theme-user", users.identity("jordan"))
        for mode in ("light", "dark"):
            for palette in PALETTES:
                change_theme(page, palette, mode)
                playwright.expect(page.locator("html")).to_have_attribute("data-theme", palette)
                playwright.expect(page.locator("html")).to_have_attribute("data-mode", mode)
                colors = page.evaluate(COLORS)
                for foreground, background in (("text", "bg"), ("text", "surface"), ("muted", "surface"),
                                               ("bodyText", "bodyBg"), ("linkText", "linkBg")):
                    assert contrast(colors[foreground], colors[background]) >= 4.5, (palette, mode, foreground, colors)

        # My account → Appearance saves the choice for the account in this browser; every page follows it.
        page.goto("http://themes.test/account/appearance")
        page.get_by_role("combobox", name="Theme", exact=True).click()
        options = page.get_by_role("option").all_text_contents()
        assert len(options) == 16, options
        page.get_by_role("option", name="Galaxy", exact=True).click()
        page.get_by_role("combobox", name="Light or dark", exact=True).click()
        page.get_by_role("option", name="Light", exact=True).click()
        playwright.expect(page.locator("html")).to_have_attribute("data-theme", "galaxy")
        page.reload()
        playwright.expect(page.locator("html")).to_have_attribute("data-theme", "galaxy")
        playwright.expect(page.locator("html")).to_have_attribute("data-mode", "light")
        images = Path("data/theme-previews")
        images.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(images / "appearance.png"))
        page.set_viewport_size({"width": 390, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=str(images / "mobile.png"))
        page.set_viewport_size({"width": 1440, "height": 1100})
        page.goto("http://themes.test/usage")
        playwright.expect(page.locator("html")).to_have_attribute("data-theme", "galaxy")
        playwright.expect(page.locator("html")).to_have_attribute("data-mode", "light")

        sign_in(server, "pat")  # another account in the same browser keeps its own choice (the site default)
        page.reload()
        playwright.expect(page.locator("html")).to_have_attribute("data-theme-user", users.identity("pat"))
        playwright.expect(page.locator("html")).to_have_attribute("data-theme", "harbour")
        sign_in(server, "jordan")
        page.reload()
        playwright.expect(page.locator("html")).to_have_attribute("data-theme", "galaxy")

        for palette in ("ash", "hearth", "sandstone", "slate", "steel"):
            change_theme(page, palette, "system")  # follow the device
            page.reload()
            playwright.expect(page.locator("html")).to_have_attribute("data-theme", palette)
            assert page.locator("html").get_attribute("data-mode") is None
            backgrounds = []
            for scheme in ("dark", "light"):
                page.emulate_media(color_scheme=scheme)
                backgrounds.append(page.evaluate(COLORS)["bg"])
            assert backgrounds[0] != backgrounds[1], (palette, backgrounds)
        # A choice saved before the suite themes moves once to the theme it became, by the approved table
        # (LEGACY in web/src/shell/theme.ts); an old id that is also a suite id (slate) still means the old palette,
        # and one with no suite theme (linen) keeps its mode on the site's default.
        moved = {"sunflower": "hearth", "forest": "sage", "slate": "harbour", "carbon-cyan": "slate", "linen": "harbour"}
        for old, new in moved.items():
            page.evaluate("""([identity, palette]) => {
                const name = encodeURIComponent(identity);
                localStorage.removeItem('weightroom-theme-v2:' + name);
                localStorage.setItem('weightroom-theme-v1:' + name, JSON.stringify({palette, mode: 'dark'}));
            }""", [users.identity("jordan"), old])
            page.reload()
            playwright.expect(page.locator("html")).to_have_attribute("data-theme", new)
            playwright.expect(page.locator("html")).to_have_attribute("data-mode", "dark")
            assert page.evaluate("""identity => [localStorage.getItem('weightroom-theme-v1:' + encodeURIComponent(identity)),
                JSON.parse(localStorage.getItem('weightroom-theme-v2:' + encodeURIComponent(identity))).palette]""",
                users.identity("jordan")) == [None, new]
        assert errors == []
        browser.close()


