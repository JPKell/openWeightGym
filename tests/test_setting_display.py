"""Display, pricing and audio defaults change within the same running app."""
import html
import json
import re

from test_weightroom import desk, sign_in


def audio_defaults(text):
    return json.loads(html.unescape(re.search(r'data-defaults="([^"]*)"', text)[1]))


def rate(browser, name):
    """The mock rate the Usage report prices with when the page asks for none."""
    return browser.get('/api/v1/usage').json()['mock_pricing'][name]


def test_time_zone_updates_templates_and_resets_without_restart(desk):
    browser, _, _ = desk
    sign_in(browser, 'jordan')
    for zone in ('America/Toronto', 'America/Vancouver'):
        response = browser.post('/api/v1/settings/weightroom', json={'values': {'timezone': json.dumps(zone)}})
        assert response.status_code == 200 and response.json()['said'] == 'Saved.'
        assert browser.get('/api/v1/requests').json()['timezone'] == zone  # a date filter without a zone is read in it
    invalid = browser.post('/api/v1/settings/weightroom', json={'values': {'timezone': '"Unknown/Invalid"'}})
    assert invalid.status_code == 422 and invalid.json()['error']['code'] == 'validation_failed'
    assert browser.get('/api/v1/requests').json()['timezone'] == 'America/Vancouver'
    assert browser.post('/api/v1/settings/weightroom', json={'reset': 'timezone'}).status_code == 200
    from weightroom.display import server_zone
    assert browser.get('/api/v1/requests').json()['timezone'] == server_zone()  # back to the default: the host's zone


def test_mock_rates_apply_to_usage_defaults_and_reject_out_of_range_values(desk):
    browser, _, _ = desk
    sign_in(browser, 'jordan')
    response = browser.post('/settings/weightroom', data={
        'value-mock_input_rate': '3.25', 'value-mock_output_rate': '12.5',
    })
    assert response.status_code == 200
    assert rate(browser, 'input_rate') == 3.25 and rate(browser, 'output_rate') == 12.5
    for name, value in [('mock_input_rate', '-1'), ('mock_output_rate', '1000001')]:
        refused = browser.post('/api/v1/settings/weightroom', json={'values': {name: value}})
        assert refused.status_code == 422
        form = browser.post('/settings/weightroom', data={'value-' + name: value})  # the form handler, for scripts
        assert 'failed=1' in str(form.url)
    for name in ('mock_input_rate', 'mock_output_rate'):
        assert browser.post('/settings/weightroom', data={'reset': name}).status_code == 200
    assert rate(browser, 'input_rate') == 2 and rate(browser, 'output_rate') == 10


def test_all_audio_defaults_reach_new_page_requests_without_restart(desk):
    browser, _, _ = desk
    sign_in(browser, 'jordan')
    chosen = {kind: 'catalogue-' + kind for kind in ('lyrics', 'music', 'sound', 'speech', 'transcription')}
    response = browser.post('/api/v1/settings/weightroom', json={'values': {'audio_' + kind + '_model': '"' + value + '"' for kind, value in chosen.items()}})
    assert response.status_code == 200, response.text
    for path in ('/chat/music', '/chat/sounds', '/chat/speech'):
        assert audio_defaults(browser.get(path).text) == chosen
    assert browser.get('/soundroom-api/state?kinds=recording').json()['defaults'] == chosen  # the React audio pages read them here
    for kind in chosen:
        assert browser.post('/settings/weightroom', data={'reset': 'audio_' + kind + '_model'}).status_code == 200
    assert audio_defaults(browser.get('/chat/music').text) == {
        'lyrics': 'chat', 'music': '', 'sound': '', 'speech': '', 'transcription': '',
    }
