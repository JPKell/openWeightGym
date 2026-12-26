"""The live Transcript studio (React console) with deterministic audio, peer and socket stand-ins."""
import json

import pytest

from test_console_browser import browser_context, playwright
from test_weightroom import desk, sign_in  # noqa: F401

CONFIG = {'modes': ['direct', 'hermes'], 'default_profile': 'default', 'cloned_profile': 'audio',
    'models': ['small', 'large'], 'voices': [{'id': 'voice_one', 'name': 'Narrator'}],
    'languages': [{'id': 'en', 'name': 'English'}, {'id': 'es', 'name': 'Spanish'}, {'id': 'ja', 'name': 'Japanese'}],
    'speakers': [{'id': 3, 'name': 'Heart'}],
    'profiles': [{'id': 'default', 'model': 'small', 'speaker': 3, 'modes': ['direct', 'hermes']},
                 {'id': 'audio', 'speech': 'audiocpp', 'model': 'small', 'recognition_model': 'asr', 'synthesis_model': 'tts', 'modes': ['direct']}],
    'audio_models': [{'id': 'asr', 'name': 'Recognition', 'kind': 'transcription', 'languages': ['en', 'es', 'ja']},
                     {'id': 'tts', 'name': 'Speech', 'kind': 'speech', 'languages': ['en', 'es'], 'voices': [{'id': 'Ryan', 'name': 'Ryan'}, {'id': 'Vivian', 'name': 'Vivian'}]},
                     {'id': 'clone', 'name': 'Saved-voice model', 'kind': 'clone', 'voices': [], 'languages': []}]}

# Synthetic microphone, audio graph, local WebRTC loop and gateway socket: the page's own call code runs against them.
DEVICES = """
Object.defineProperty(window, 'isSecureContext', {value: true});
Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: {
    getSupportedConstraints: () => ({echoCancellation: true}),
    enumerateDevices: async () => [{kind: 'audioinput', deviceId: 'usb', label: 'USB microphone'}],
    getUserMedia: async constraints => {window.testConstraints = constraints; return {
        getTracks: () => [], getAudioTracks: () => [{getSettings: () => ({echoCancellation: true})}]};},
    addEventListener() {}, removeEventListener() {},
}});
window.AudioContext = class {
    audioWorklet = {addModule: async () => {}};
    resume = async () => {}; close = async () => {};
    createMediaStreamSource = () => ({connect() {}, disconnect() {}});
    createMediaStreamDestination = () => ({stream: {getTracks: () => []}});
};
window.AudioWorkletNode = class {
    constructor() {this.port = {postMessage: value => {window.testGain = value;}}; window.testNode = this;}
    connect() {} disconnect() {}
};
window.RTCPeerConnection = class {
    iceGatheringState = 'complete'; localDescription = {type: 'offer', sdp: ''};
    async createOffer() {return {type: 'offer', sdp: ''};} async createAnswer() {return {type: 'answer', sdp: ''};}
    async setLocalDescription() {} async setRemoteDescription() {}
    addTrack() {} addEventListener() {} removeEventListener() {} close() {}
};
HTMLMediaElement.prototype.play = async function () {};
window.WebSocket = class {
    constructor() {this.readyState = 1; this.bufferedAmount = 0; window.testSocket = this;}
    send() {} close() {this.readyState = 3;}
};
"""


@pytest.fixture
def studio(desk):
    server, _, users = desk
    users.change('jordan', own={'add': ['front-voice']})
    sign_in(server, 'jordan')
    configuration, requests = json.loads(json.dumps(CONFIG)), []

    def capture(route, path):
        if path.startswith('/voice/browser/config'):
            route.fulfill(content_type='application/json', body=json.dumps(configuration))
            return True
        if path == '/voice/browser/sessions':
            requests.append(json.loads(route.request.post_data))
            route.fulfill(content_type='application/json', body='{"session_id": "fixture"}')
            return True
        return False
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.add_init_script(DEVICES)
        page.goto('http://console.test/voice')
        playwright.expect(page.locator('#status')).to_have_text('Ready')
        page.configuration, page.requests = configuration, requests
        yield page
        assert not errors
        browser.close()


def event(page, type_, **values):
    page.evaluate('(m) => testSocket.onmessage({data:JSON.stringify(m)})', {'type': type_, **values})


def start(page):
    page.locator('#connect').click()
    page.wait_for_function('window.testSocket')
    event(page, 'session.ready')


def test_live_model_voice_and_language_options_reach_session(studio):
    page = studio
    assert page.locator('#voice-workspace').get_attribute('data-layout') == 'transcript'
    assert not page.get_by_text('LISTEN / THINK / SPEAK', exact=True).count()
    page.locator('#call-profile').select_option('audio')
    page.locator('#call-speaker').select_option('Vivian')
    page.locator('#listen-language').select_option('es')
    page.locator('#translate').check()
    page.locator('#response-language').select_option('en')
    start(page)
    request = page.requests[-1]
    assert request['profile'] == 'audio' and 'voice' not in request
    assert request['options'] == {'speed': 1, 'model': 'small', 'max_output_tokens': 128,
        'synthesis_model': 'tts', 'recognition_model': 'asr', 'trailing_silence_ms': 700,
        'speech_voice': 'Vivian', 'language': 'es', 'response_language': 'en'}
    playwright.expect(page.locator('#call-speaker')).to_be_disabled()
    playwright.expect(page.locator('#response-language')).to_be_disabled()
    page.locator('#hangup').click()
    playwright.expect(page.locator('#call-speaker')).to_have_value('Vivian')
    playwright.expect(page.locator('#listen-language')).to_have_value('es')
    page.locator('#call-synthesis').select_option('clone')
    playwright.expect(page.locator('#voice-choice')).to_be_visible()
    page.locator('#call-synthesis').select_option('tts')
    playwright.expect(page.locator('#call-speaker')).to_have_value('Vivian')


def test_live_transcript_updates_safely_groups_segments_and_exports(studio, tmp_path):
    page = studio
    start(page)
    event(page, 'transcript.partial', turn=1, text='Hello <img src=x onerror=alert(1)>')
    assert page.locator('#transcript img').count() == 0
    event(page, 'transcript.partial', turn=1, text='Hello there')
    event(page, 'turn.started', turn=1)
    event(page, 'transcript.final', turn=1, text='Hello there.')
    event(page, 'playback.segment', turn=1, segment=1, samples=100, text='Good morning.')
    event(page, 'playback.segment', turn=1, segment=1, samples=100, text='Good morning.')
    event(page, 'playback.segment', turn=1, segment=2, samples=100, text='How can I help?')
    playwright.expect(page.locator('.vc-message')).to_have_count(2)
    playwright.expect(page.locator('.vc-message').last.locator('[data-text]')).to_have_text('Good morning. How can I help?')
    event(page, 'turn.completed', turn=1)
    playwright.expect(page.locator('#status')).to_have_text('Speaking')
    page.evaluate('''() => {testNode.port.onmessage({data:{type:'playback.progress',turn:1,segment:1,samples:100}});testNode.port.onmessage({data:{type:'playback.progress',turn:1,segment:2,samples:100}});}''')
    playwright.expect(page.locator('#status')).to_have_text('Listening')
    page.locator('#export-format').select_option('json')
    with page.expect_download() as download:
        page.locator('#export-transcript').click()
    target = tmp_path / 'transcript.json'
    download.value.save_as(target)
    messages = json.loads(target.read_text())['messages']
    assert [m['text'] for m in messages] == ['Hello there.', 'Good morning. How can I help?']
    assert all(m['language'] == 'en' for m in messages)
    page.locator('#hangup').click()
    page.locator('#new-conversation').click()
    playwright.expect(page.locator('#transcript-empty')).to_be_visible()


def test_live_interrupt_ignores_late_segments_and_mute_retains_playback(studio):
    page = studio
    start(page)
    event(page, 'turn.started', turn=1)
    event(page, 'transcript.final', turn=1, text='Tell me a story.')
    event(page, 'playback.segment', turn=1, segment=1, samples=100, text='Once upon a time.')
    page.locator('#mute').click()
    playwright.expect(page.locator('#mute')).to_have_attribute('aria-pressed', 'true')
    playwright.expect(page.locator('#status')).to_have_text('Speaking')
    page.locator('#interrupt').click()
    event(page, 'playback.segment', turn=1, segment=2, samples=100, text='This must not appear.')
    assert 'This must not appear' not in page.locator('#transcript').inner_text()
    playwright.expect(page.locator('.vc-message').last.locator('[data-message-state]')).to_contain_text('Interrupted')


def test_language_compatibility_hermes_and_live_mobile_layout(studio):
    page = studio
    page.locator('#listen-language').select_option('es')
    playwright.expect(page.locator('#connect')).to_be_disabled()
    playwright.expect(page.locator('#language-help')).to_contain_text('does not support')
    page.locator('#call-profile').select_option('audio')
    playwright.expect(page.locator('#connect')).to_be_enabled()
    page.locator('#translate').check()
    page.locator('#response-language').select_option('ja')
    playwright.expect(page.locator('#connect')).to_be_disabled()
    page.locator('#mode').select_option('hermes')
    playwright.expect(page.locator('#response-language')).to_be_disabled()
    page.locator('#mode').select_option('direct')
    page.locator('#listen-language').select_option('en')
    page.locator('#response-language').select_option('en')
    page.set_viewport_size({'width': 390, 'height': 844})
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')


def test_configuration_failure_retry_does_not_duplicate_controls(studio):
    page = studio
    page.configuration['configuration_error'] = 'Service unavailable'
    page.locator('#retry-configuration').dispatch_event('click')  # hidden while the settings load
    playwright.expect(page.locator('#configuration-notice')).to_be_visible()
    playwright.expect(page.locator('#connect')).to_be_disabled()
    page.configuration['configuration_error'] = None
    page.locator('#retry-configuration').click()
    playwright.expect(page.locator('#configuration-notice')).to_be_hidden()
    playwright.expect(page.locator('#connect')).to_be_enabled()
    playwright.expect(page.locator('#call-profile')).to_have_count(1)
    page.configuration['models'] = []
    page.locator('#retry-configuration').dispatch_event('click')
    playwright.expect(page.locator('#connect')).to_be_disabled()
    playwright.expect(page.locator('#language-help')).to_contain_text('No permitted conversation model')


def test_canceled_microphone_permission_does_not_revive_call(studio):
    page = studio
    page.evaluate('''() => {
        navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {window.resolveCapture=resolve;});
    }''')
    page.locator('#connect').click()
    page.wait_for_function('typeof window.resolveCapture === "function"')
    page.locator('#hangup').click()
    page.evaluate('''() => resolveCapture({getTracks:()=>[{stop(){window.captureStopped=true;}}]})''')
    page.wait_for_function('window.captureStopped')
    assert page.evaluate('!window.testSocket') and not page.requests
    playwright.expect(page.locator('#status')).to_have_text('Disconnected')
    playwright.expect(page.locator('#connect')).to_be_enabled()
