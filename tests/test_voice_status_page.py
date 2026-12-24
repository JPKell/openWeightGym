"""Status verdicts, target comparisons, polling, selection and operator call controls."""
from copy import deepcopy
import pytest
from starlette.testclient import TestClient
from test_voice_admin import voice_panel
from test_weightroom import sign_in
from voice.latency import Recent
from weightroom import web_console


def payload():
    timings = Recent()
    timings.update('safe-session', 1, 'desktop', 'direct', {'end_to_audio_seconds': 3.2,
        'basis': 'input_end_received', 'profile': 'default', 'model': '<script>private()</script>', 'revision': 'r1'})
    return {'version': {'commit': 'f' * 40, 'uptime_seconds': 10}, 'entries': {
        'browser': {'configured': True, 'listening': True, 'can_start': True, 'reason': 'Ready'},
        'desktop': {'configured': True, 'listening': True, 'can_start': True, 'reason': 'Ready'},
        'telephone': {'configured': False, 'listening': True, 'can_start': False, 'reason': 'Telephone is off.'},
        'hermes': {'configured': False, 'listening': False, 'can_start': False, 'reason': 'Not configured.'}},
        'calls': [], 'readiness': {'profiles': {'default': {'recognition': True, 'synthesis': True, 'model': True, 'can_start': True, 'reason': None}}},
        'telephone': {'numbers': []}, 'latency': timings.snapshot(), 'recordings': {'source': 'Cached', 'revision': 'r1'}}


@pytest.mark.parametrize('state', ['gateway_down', 'compute_asleep', 'phone_off', 'phone_ready', 'active', 'no_timings'])
def test_status_feature_states_without_false_ready_or_private_text(tmp_path, state):
    status = payload()
    if state == 'gateway_down':
        status = 503
    elif state == 'compute_asleep':
        status['entries']['browser'].update(can_start=False, reason='Compute is asleep.')
        status['readiness']['profiles']['default'].update(can_start=False, reason='Compute is asleep.')
    elif state == 'phone_ready':
        status['entries']['telephone'].update(configured=True, can_start=True, reason='Ready')
    elif state == 'active':
        status['calls'] = [{'id': 'call123', 'source': 'desktop', 'number': None, 'account': 'pat', 'mode': 'direct',
            'profile': 'default', 'model': 'small', 'duration_seconds': 20, 'turns': 3, 'state': 'speaking'}]
    elif state == 'no_timings':
        status['latency'] = {}
    app, _, _, calls, users, switch = voice_panel(tmp_path, voice_status_data=status)
    with TestClient(app) as client:
        sign_in(client, 'jordan')
        assert client.get('/system/voice/status').status_code in (200, 503)  # the React console (503 until it is built)
        assert client.get('/system/voice/status?part=content').status_code in (200, 503)
        answer = client.get('/api/v1/voice/status')
        assert answer.status_code == 200 and answer.headers['cache-control'] == 'no-store'
        body = answer.json()
        ways = {entry['key']: entry for entry in body['entries']}
        assert list(ways) == ['browser', 'desktop', 'telephone', 'hermes']
        if state == 'gateway_down':
            assert body['problem'].startswith('Voice gateway administration is unavailable') and not any(way['can_start'] for way in ways.values())
            assert all(way['reason'] == 'Gateway is not answering.' for way in ways.values())
        elif state == 'compute_asleep':
            assert ways['browser']['reason'] == 'Compute is asleep.' and ways['browser']['fix'] == '/system/components'
            assert body['profiles']['default']['can_start'] is False
        elif state == 'phone_ready':
            assert ways['telephone']['can_start'] is True
        elif state == 'active':
            assert body['calls'][0]['id'] == 'call123'
        elif state == 'no_timings':
            assert body['timings'] == [] and body['latency'] == {'count': 0, 'recent': []}
        else:
            timing = body['timings'][0]
            assert timing['cells'][0] == {'value': 3200.0, 'target': 2500, 'within': False}
            assert body['latency']['recent'][0]['at'].endswith('Z')
        assert not any('/settings' in call.url.path for call in calls)


def test_status_api_ends_a_call_and_refuses_people_who_may_not_manage_voice(tmp_path):
    status = payload()
    app, _, _, calls, _, _ = voice_panel(tmp_path, voice_status_data=status)
    with TestClient(app) as client:
        sign_in(client, 'jordan')
        ended = client.post('/api/v1/voice/calls/call123/end')
        assert ended.status_code == 200 and ended.json()['message'] in ('Call ended.', 'Call is ending.', 'That call has already ended.')
        assert any(call.url.path == '/admin/calls/call123/end' for call in calls)
        assert client.post('/system/voice/calls/call123/end').status_code in (404, 405)  # the form route went with the Jinja page
        sign_in(client, 'pat')
        for refused in (client.get('/api/v1/voice/status'), client.post('/api/v1/voice/calls/call123/end')):
            assert refused.status_code == 403 and refused.json()['error']['code'] == 'forbidden'
        assert client.get('/system/voice/status').status_code == 403


@pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')
def test_status_browser_polling_retains_selection_disclosures_scroll_and_ends_call(tmp_path):
    from test_console_browser import browser_context, playwright
    status = payload()
    status['calls'] = [{'id': 'call123', 'source': 'desktop', 'number': None, 'account': 'pat', 'mode': 'direct',
        'profile': 'default', 'model': 'small', 'duration_seconds': 20, 'turns': 3, 'state': 'speaking'}]
    app, _, _, calls, _, _ = voice_panel(tmp_path, voice_status_data=status)
    with TestClient(app) as server, playwright.sync_playwright() as engine:
        sign_in(server, 'jordan')
        browser, page = browser_context(engine, server)
        errors = []; page.on('pageerror', lambda error: errors.append(str(error)))
        page.clock.install()
        page.goto('http://console.test/system/voice/status')
        playwright.expect(page.locator('#voice-latency')).to_contain_text('Over target ≤2500')
        assert page.locator('#voice-latency script').count() == 0
        page.locator('#voice-latency-limits > summary').click()
        page.get_by_role('link', name='Phone', exact=True).click()
        playwright.expect(page.locator('[data-voice-panel="telephone"]')).to_be_visible()
        assert 'way=telephone' in page.url
        page.evaluate('window.scrollTo(0, 600)')
        before = page.evaluate('scrollY')
        count = len([call for call in calls if call.url.path == '/admin/status'])
        page.evaluate("""() => { const el=document.querySelector('[data-voice-panel] h2, [data-voice-panel] h3') || document.querySelector('#voice-latency p');
            const range=document.createRange(); range.selectNodeContents(el); getSelection().removeAllRanges(); getSelection().addRange(range); }""")
        page.clock.run_for(5500)
        assert len([call for call in calls if call.url.path == '/admin/status']) == count  # a selection holds the refresh
        page.evaluate('getSelection().removeAllRanges()')
        status['version']['uptime_seconds'] = 15
        page.clock.run_for(5500)
        playwright.expect(page.locator('#voice-status-content')).to_contain_text('15 s')
        assert page.locator('#voice-latency-limits').get_attribute('open') is not None
        playwright.expect(page.locator('[data-voice-panel="telephone"]')).to_be_visible()
        assert abs(page.evaluate('scrollY') - before) < 5
        page.get_by_role('button', name='End the desktop call').click()
        assert not any(call.url.path.endswith('/call123/end') for call in calls)
        page.get_by_role('button', name='End this voice call and release its compute session? End the desktop call').click()
        playwright.expect(page.locator('.said')).to_contain_text('Call ended.')
        assert any(call.url.path.endswith('/call123/end') for call in calls)
        for theme in ('light', 'dark'):
            page.emulate_media(color_scheme=theme)
            for width in (1440, 390, 320):
                page.set_viewport_size({'width': width, 'height': 1000})
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (theme, width)
        assert not errors
        browser.close()
