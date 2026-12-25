"""Request diagnostics remain useful offline and within existing visibility rules."""

import json

from loadcoach.log import Log
from test_weightroom import desk, desk_with_machine, sign_in  # noqa: F401


def recorded(tmp_path, owner='pat'):
    log = Log(str(tmp_path / 'data/accounts.db'), keep_text=5)
    entry = log.add('request', 'asked', owner, model='vision', trace='image-check', path='chat/completions', machine='compute',
                    role='chat:fast', picked='vision', because='Loaded model preference')
    tool = log.add('tool', 'called', owner, trace='image-check', tool='files_read', text={'arguments': 'PRIVATE_TOOL_ARGUMENT'})
    log.add('tool', 'returned', owner, trace='image-check', tool='files_read', of=tool, took=.2)
    log.add('request', 'done', owner, model='vision', trace='image-check', of=entry, status=500,
            why='image input is not supported <script>throw Error("unsafe")</script>', fingerprint='fp-vision',
            diagnostics={'version': 1, 'total_seconds': 2.5, 'first_byte_seconds': .8, 'first_output_seconds': None,
                         'context': {'source': 'local', 'images': True, 'vision_configured': False, 'projector': None,
                                     'context_tokens': 8192, 'cards': ['GPU0'], 'tools_offered': 1},
                         'native': {}, 'role': 'chat:fast',
                         'phases': [{'stage': 'queue', 'offset': 0, 'seconds': .5},
                                    {'stage': 'loading', 'offset': .5, 'seconds': 1},
                                    {'stage': 'upstream', 'offset': 1.5, 'seconds': .5},
                                    {'stage': 'response', 'offset': 2, 'seconds': .5}]})
    log.keep_asked(entry, json.dumps({'messages': [{'role': 'user', 'content': 'PRIVATE_PROMPT'}]}))
    log.keep_said(entry, {'content': 'PRIVATE_ANSWER'})
    log.db.close()
    return entry


def test_request_page_explains_image_failure_and_preserves_metadata_offline(desk_with_machine, tmp_path):
    server, compute, _, _, _ = desk_with_machine
    entry = recorded(tmp_path)
    sign_in(server, 'jordan')
    assert server.get(f'/requests/{entry}').status_code == 200  # the React console's page
    response = server.get(f'/api/v1/requests/{entry}?summary=1')
    assert response.status_code == 200
    html, found = response.text, response.json()
    assert 'Waiting for model readiness' in html
    assert found['diagnostics']['context']['images'] and not found['diagnostics']['context']['vision_configured']
    assert 'Loaded model preference' in html and 'chat:fast' in html
    assert 'Prompt processing' in html and 'PRIVATE_TOOL_ARGUMENT' not in html
    assert found['ended']['why'].startswith('image input is not supported <script>')  # text, which the page escapes
    assert found['links']['output'] and found['asked']['machine'] == 'compute'  # the request's own node (QA-058)
    assert found['asked']['trace'] == 'image-check'
    assert found['distribution']['scope'] == 'All authorized users'
    compute.off = True
    offline = server.get(f'/api/v1/requests/{entry}?summary=1')
    assert offline.status_code == 200 and 'Waiting for model readiness' in offline.text  # the record outlives compute
    sign_in(server, 'pat')
    own = server.get(f'/api/v1/requests/{entry}?summary=1')
    assert own.status_code == 200 and own.json()['distribution']['scope'] == 'Your requests only'
    assert not own.json()['links']['output']
    assert 'PRIVATE_PROMPT' in own.text and 'PRIVATE_ANSWER' in own.text


def test_unfinished_and_legacy_requests_render_without_compute(desk, tmp_path):
    server, compute, _ = desk
    sign_in(server, 'pat')
    log = Log(str(tmp_path / 'data/accounts.db'))
    pending = log.add('request', 'asked', 'pat', model='old-model')
    old = log.add('request', 'asked', 'pat', model='old-model')
    log.add('request', 'done', 'pat', model='old-model', of=old, status=200, waited=1, ran=2)
    log.db.close()
    compute.off = True
    live = server.get(f'/api/v1/requests/{pending}')
    assert live.status_code == 200 and 'live progress is unknown' in live.text
    assert not live.json()['diagnostics'].get('available')
    legacy = server.get(f'/api/v1/requests/{old}')
    assert legacy.status_code == 200 and 'Legacy measurement' in legacy.text and 'Inferred from event timestamps' in legacy.text


def test_request_diagnostics_desktop_mobile_links_and_refresh_selection(desk_with_machine, tmp_path):
    from test_console_browser import browser_context, playwright

    server, _, _, _, _ = desk_with_machine
    entry = recorded(tmp_path)
    sign_in(server, 'pat')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(f'http://console.test/requests/{entry}')
        playwright.expect(page.locator('#request-diagnostics')).to_be_visible()
        playwright.expect(page.locator('#request-measurements')).to_contain_text('Unavailable')
        page.get_by_role('button', name='Request & response', exact=True).click()
        playwright.expect(page.locator('#request-content-panel h3')).to_have_text(['Request', 'Response'])
        page.get_by_role('button', name='Related activity', exact=True).click()
        playwright.expect(page.locator('#request-activity')).to_contain_text('files_read')
        page.get_by_role('button', name='Diagnostics', exact=True).click()
        page.get_by_role('link', name='Trace image-check', exact=True).click()
        page.wait_for_url('**/log?trace=image-check')
        page.goto(f'http://console.test/requests/{entry}')
        playwright.expect(page.locator('#request-timeline')).to_be_visible()
        for width in (1440, 390, 320):
            page.set_viewport_size({'width': width, 'height': 1000})
            page.wait_for_function('document.documentElement.scrollWidth <= innerWidth')
            page.screenshot(path=str(tmp_path / f'request-diagnostics-{width}.png'), full_page=True)
        assert not errors
        browser.close()
