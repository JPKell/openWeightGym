"""Real periodic table updates preserve selected text and resume after it clears."""
import pytest

from loadcoach.log import Log
from test_console_browser import browser_context
from loadcoach.models import Models
from test_weightroom import desk, desk_with_machine, gguf, sign_in
from weightroom import web_console

playwright = pytest.importorskip('playwright.sync_api')


def select_text(page, selector):
    return page.evaluate('''selector => {
        const target=document.querySelector(selector), walker=document.createTreeWalker(target,NodeFilter.SHOW_TEXT);
        let node; while ((node=walker.nextNode()) && !node.textContent.trim()) {}
        const range=document.createRange(); range.selectNodeContents(node);
        const selection=getSelection(); selection.removeAllRanges(); selection.addRange(range);
        return selection.toString();
    }''', selector)


@pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')
def test_status_refreshes_its_data_without_replacing_selected_text(desk_with_machine, tmp_path):
    """Status is a React page: a refresh changes values in place, so a selection survives it and nothing is held."""
    server, _, _, _, _ = desk_with_machine
    log = Log(str(tmp_path/'loadcoach.db'))
    number = log.add('request','asked','jordan',model='example')
    log.add('request','done','jordan',model='example',of=number,seconds=.1)
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/status')
        playwright.expect(page.locator('#status-capacity-heading h2')).to_be_visible()
        text = select_text(page, '#status-capacity-heading h2')
        page.evaluate("window.heading = document.querySelector('#status-capacity-heading h2')")
        for _ in range(2):
            with page.expect_response(lambda answer: '/api/v1/status' in answer.url):
                pass
        assert page.evaluate('getSelection().toString()') == text
        assert page.evaluate("document.querySelector('#status-capacity-heading h2') === window.heading")
        assert not errors
        browser.close()


@pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')
@pytest.mark.parametrize('selected', ['#benchmark-active a', '#benchmark-history td'])
def test_runs_refreshes_its_tables_without_replacing_selected_text(desk_with_machine, tmp_path, selected):
    """Runs is a React page (phase 11): its two-second refresh changes values in place, so a selection survives it."""
    server, _, _, _, _ = desk_with_machine
    folder = tmp_path / 'models'; folder.mkdir()
    model = gguf(folder / 'fixture.gguf', general__name='Selection fixture')
    Models(str(tmp_path/'loadcoach.db')).put('fixture', {'gpus': 0, 'flags': {'model': model, 'ctx-size': 2048}})
    # Seed a running and a finished record without submitting work or invoking an inference engine.
    store = server.app.state.benchmarks.state.store
    for state in ('completed', 'running'):
        number = store.create('jordan', 'fixture', 'load')
        store.activate(number, {'fingerprint': 'fp', 'subject': {'settings': {}}, 'environment': {}})
        store.state(number, state)
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/benchmarks/runs')
        playwright.expect(page.locator(selected).first).to_be_visible()
        text = select_text(page, selected)
        assert text
        page.evaluate('selector => { window.selectedCell = document.querySelector(selector); }', selected)
        for _ in range(2):
            with page.expect_response(lambda answer: '/api/v1/benchmarks/runs' in answer.url):
                pass
        assert page.evaluate('getSelection().toString()') == text
        assert page.evaluate('selector => document.querySelector(selector) === window.selectedCell', selected)
        assert not errors
        browser.close()
