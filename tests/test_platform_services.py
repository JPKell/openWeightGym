"""Initial service choices and live control node policy across pages, fragments and APIs."""

import itertools
import json
import shutil
import sys
import time
import tomllib

import pytest
from starlette.testclient import TestClient

from loadcoach.platform_services import PlatformServices, SERVICE_SETTINGS
from weightroom.navigation import navigation
from front_helpers import general_settings, said, setting_rows
from weightroom.app import load_settings
from test_weightroom import desk, sign_in
from test_setup_recovery import ROOT, one_function, script_functions, shell
from test_audio_models_browser import studio
from test_console_browser import playwright
from settings_files import write_settings
from loadcoach.suite_settings import read_file


@pytest.mark.parametrize('images,speech,audio,downloads', list(itertools.product((False, True), repeat=4)))
def test_every_service_combination_keeps_navigation_consistent(images, speech, audio, downloads):
    services = PlatformServices(images, speech, audio, downloads)
    can = ['manage-models', 'manage-settings', 'front-voice']
    nav = navigation('/models', can, True, services)
    links = {url for group in nav['groups'] for _, url in group['links']}
    for url, enabled in {'/chat/images': images, '/models/images': images, '/settings/image': images,
                         '/chat/music': audio, '/chat/sounds': audio, '/chat/speech': speech, '/chat/transcribe': speech,
                         '/voice': speech, '/system/voice': speech,
                         '/models/audio': speech or audio, '/system/audio': speech or audio,
                         '/hub': downloads, '/civitai': images and downloads}.items():
        assert (url in links) == enabled, url
    assert {'/chat', '/models', '/files', '/settings'} <= links
    for group in nav['groups']:
        assert set(group['headings']) <= {url for _, url in group['links']}
        if not downloads:
            assert 'Downloads' not in group['headings'].values()
        if group['name'] == 'Interact':
            if not images:
                assert group['headings'].get('/chat/extraction') == 'Images'
            if audio and not speech:
                assert group['headings'].get('/chat/music') == 'Audio'
    account = navigation('/account', can, True, services)
    assert ('/account/audio' in dict(account['links']).values()) == (speech or audio)


def navigation_of(server):
    """The console's navigation as its shell reads it, as text to look for links in."""
    shell = server.get('/api/v1/shell?path=/settings').json()
    shell.pop('migrated', None)  # the pages the React console answers, not links
    return json.dumps(shell, separators=(',', ':'))


def save_services(server, **choices):
    deadline = time.monotonic() + 5
    while 'allow_image_generation' not in setting_rows(general_settings(server)):
        assert time.monotonic() < deadline, 'WeightRoom did not report its settings'
        time.sleep(.02)
    return server.post('/settings/weightroom', data={'value-' + name: str(value).lower() for name, value in choices.items()})


def test_general_switches_apply_immediately_to_links_fragments_and_api_requests(desk):
    server, wire, _ = desk
    sign_in(server, 'jordan')
    saved = save_services(server, **dict.fromkeys(SERVICE_SETTINGS, False))
    assert saved.status_code == 200 and said(saved) == 'Saved.'
    for url in ('/chat/images', '/chat/music', '/chat/sounds', '/chat/speech', '/chat/transcribe', '/models/images',
                '/models/audio', '/hub', '/civitai', '/voice', '/system/voice', '/account/audio'):
        assert f'"{url}"' not in navigation_of(server), url
        assert server.get(url).status_code == 403, url
    kinds = [one['value'] for one in server.get('/api/v1/models', params={'kind': 'all'}).json()['kinds']]
    assert 'image' not in kinds and 'audio' not in kinds
    assert server.get('/api/v1/models', params={'kind': 'image'}).status_code == 403
    assert server.get('/benchmarks/node-measurements?kind=audio').status_code == 403
    assert server.get('/api/v1/benchmarks/node-measurements?kind=audio').status_code == 403
    assert server.get('/api/v1/benchmarks/results?kind=classifier').status_code == 403
    assert server.get('/api/v1/media-models?kind=image').status_code == 403
    assert server.get('/api/v1/media-models?kind=video').status_code == 403
    assert server.get('/api/v1/files?type=image').status_code == 403
    file_types = [one['value'] for one in server.get('/api/v1/files').json()['file_types']]
    assert 'image' not in file_types and 'audio' not in file_types
    assert server.get('/api/v1/downloads').status_code == 403
    api = TestClient(wire.front, base_url='http://front:8442')
    headers = {'authorization': 'Bearer ' + server.cookies['weightroom']}
    for path in ('/v1/images/generations', '/v1/audio/speech', '/v1/audio/transcriptions',
                 '/v1/audio/generations', '/turnstile/artifacts/downloads', '/soundroom/jobs'):
        assert api.post(path, json={}, headers=headers).status_code == 403, path
    assert api.get('/turnstile/artifacts/hub', headers=headers).status_code == 403
    # Re-enabling downloads keeps Hugging Face available and Civitai hidden while Images is off.
    restored = save_services(server, allow_model_downloads=True)
    assert restored.status_code == 200 and '"/hub"' in navigation_of(server) and '"/civitai"' not in navigation_of(server)
    hub = server.get('/api/v1/hub')
    assert hub.status_code == 200 and hub.json()['sources'] == {'hub': True, 'civitai': False}
    assert server.get('/api/v1/civitai').status_code == 403  # the Civitai page's choices are Images work
    assert api.post('/turnstile/artifacts/downloads', json={'repository': 'civitai/123/456'}, headers=headers).status_code == 403
    assert api.post('/turnstile/models/install', json={'name': 'disabled-image', 'machines': ['compute'],
        'settings': {'engine': 'sdcpp'}}, headers=headers).status_code == 403
    invalid = api.post('/loadcoach/settings/weightroom', json={'allow_speech': 1}, headers=headers)
    assert invalid.status_code == 400, (invalid.json(), bool(wire.front.state.users.by_key(server.cookies['weightroom'])))
    # Reset uses the initial file/default value immediately, rather than retaining the previous false.
    reset = server.post('/api/v1/settings/weightroom', json={'reset': 'allow_image_generation'})
    assert reset.status_code == 200 and '"/civitai"' in server.get('/api/v1/shell?path=/settings').text


def test_file_defaults_and_saved_service_overrides_survive_restart(tmp_path):
    (tmp_path / 'front.key').write_text('fixture-service-key')
    write_settings(tmp_path / 'front.toml', 'compute = "http://compute:8442"\nkey_file = "front.key"\ndata = "data"\n'
                                       'allow_image_generation = false\nallow_speech = false\n')
    data = tmp_path / 'data'
    data.mkdir()
    (data / 'settings.json').write_text(json.dumps({'weightroom': {'allow_speech': True, 'allow_audio_generation': False}}))
    initial = load_settings(tmp_path / 'front.toml')
    assert PlatformServices.from_settings(initial) == PlatformServices(images=False, speech=True, audio=False, downloads=True)
    assert initial.file['allow_speech'] is False
    (data / 'settings.json').write_text('{}')
    reset = load_settings(tmp_path / 'front.toml')
    assert PlatformServices.from_settings(reset) == PlatformServices(images=False, speech=False, audio=True, downloads=True)


def test_platform_services_remain_editable_with_compute_offline(desk):
    server, wire, _ = desk
    wire.off = True
    sign_in(server, 'jordan')
    saved = save_services(server, allow_image_generation=False)
    assert saved.status_code == 200 and '"/chat/images"' not in navigation_of(server)
    restored = save_services(server, allow_image_generation=True)
    assert restored.status_code == 200 and '"/chat/images"' in navigation_of(server)


@pytest.mark.parametrize('speech,audio', [(False, True), (True, False)])
def test_audio_task_filters_follow_independent_speech_and_generation_choices(desk, speech, audio):
    server, _, _ = desk
    sign_in(server, 'jordan')
    assert save_services(server, allow_speech=speech, allow_audio_generation=audio).status_code == 200
    assert server.get('/models/audio').status_code == 200
    # The React page offers music and sound tasks for `audio` and voice and understanding for `speech`.
    studio = server.get('/api/v1/audio-models')
    assert studio.status_code == 200
    assert (studio.json()['audio'], studio.json()['speech']) == (audio, speech)
    # My account → Audio offers the speech, transcription and voice choices only where speech is (`speech` in the state).
    assert server.get('/account/audio').status_code == 200
    preferences = server.get('/soundroom-api/state?kinds=speech')
    assert preferences.status_code == 200 and preferences.json()['speech'] is speech


def test_initial_front_install_asks_four_questions_and_records_choices(tmp_path):
    answer = shell(tmp_path, script_functions('install.sh') + '''
parse_arguments --dir "$INSTALL" --topology front
ui_section() { :; }
ui_confirm() {
  printf '%s\\n' "$1" >> "$QUESTIONS"
  [[ $1 == 'Allow image generation?' || $1 == 'Allow model downloads?' ]]
}
choose_platform_services
printf '%s\\n' "$PLATFORM_SERVICES"
''', env={'INSTALL': str(tmp_path / 'install'), 'QUESTIONS': str(tmp_path / 'questions')})
    assert answer.returncode == 0, answer.stderr
    assert answer.stdout.strip() == 'images,downloads'
    questions = (tmp_path / 'questions').read_text().splitlines()
    assert len(questions) == 5 and any('TTS, STT' in question for question in questions)


@pytest.mark.parametrize('selected', ['none,images', 'images,,speech', 'images speech', 'unknown'])
def test_invalid_service_options_are_rejected_before_setup(tmp_path, selected):
    answer = shell(tmp_path, script_functions('install.sh') + '''
parse_arguments --platform-services "$SELECTED"
printf '%s\\n' "$ARGUMENT_ERROR"
''', env={'SELECTED': selected})
    assert answer.returncode == 0 and 'Platform services must be' in answer.stdout


@pytest.mark.parametrize('reason', ['compute', 'unattended', 'explicit', 'existing'])
def test_service_prompt_preserves_existing_unattended_and_explicit_choices(tmp_path, reason):
    install = tmp_path / 'install'
    if reason == 'existing':
        (install / 'settings').mkdir(parents=True)
        write_settings(install / 'settings/weightroom.toml', 'allow_image_generation = false\n')
    arguments = '--topology compute' if reason == 'compute' else '--topology front'
    arguments += ' --yes' if reason == 'unattended' else ' --platform-services none' if reason == 'explicit' else ''
    answer = shell(tmp_path, script_functions('install.sh') + '''
parse_arguments --dir "$INSTALL" ''' + arguments + '''
ui_confirm() { printf 'UNEXPECTED PROMPT'; exit 99; }
choose_platform_services
printf '%s\\n' "$PLATFORM_SERVICES"
''', env={'INSTALL': str(install)})
    assert answer.returncode == 0, answer.stderr
    assert answer.stdout.strip() == ('none' if reason == 'explicit' else 'images,speech,audio,downloads,classifiers')


@pytest.mark.parametrize('selected', ['none', 'images,downloads', 'speech', 'images,speech,audio,downloads'])
def test_new_config_gets_choices_and_repair_keeps_existing_file(tmp_path, selected):
    root = tmp_path / 'installed control node'
    (root / 'settings/examples').mkdir(parents=True)
    shutil.copyfile(ROOT / 'settings/examples/weightroom.toml', root / 'settings/examples/weightroom.toml')
    (root / 'scripts').mkdir()
    (root / 'scripts/install-suite-support.py').symlink_to(ROOT / 'scripts/install-suite-support.py')
    source = '''set -euo pipefail
source "$TEST_REPO/scripts/lib/ui.sh"
ui_init
ROOT=$INSTALL PY=$TEST_PYTHON TOPOLOGY=front DRY_RUN=0
FRONT_URL='' COMPUTE_URL='' LLAMA_SERVER='' MACHINE_NAME='' WAKE_MAC='' WAKE_ADDRESS=255.255.255.255
declare -A WAS_CONFIGURED=()
has_service() { return 1; }
die() { ui_die "$@"; }
''' + one_function('scripts/install-suite.sh', 'install_example_config') + '''
install_example_config weightroom
PLATFORM_SERVICES=images,speech,audio,downloads
install_example_config weightroom
'''
    answer = shell(tmp_path, source, env={'INSTALL': str(root), 'TEST_PYTHON': sys.executable, 'PLATFORM_SERVICES': selected})
    assert answer.returncode == 0, answer.stdout + answer.stderr
    settings = read_file(root / 'settings/weightroom.toml')
    assert {key: settings[key] for key in SERVICE_SETTINGS} == {key: value in selected.split(',') for key, value in SERVICE_SETTINGS.items()}


@pytest.mark.parametrize('width', [1440, 390])
def test_browser_save_refreshes_navigation_and_dynamic_audio_options(studio, width):
    page, _ = studio
    page.set_viewport_size({'width': width, 'height': 1000})
    page.goto('http://console.test/settings')
    section = page.locator('#settings-section-platform-services')
    section.locator('#setting-weightroom-allow_image_generation').uncheck()
    section.locator('#setting-weightroom-allow_speech').uncheck()
    section.get_by_role('button', name='Save platform services', exact=True).click()
    playwright.expect(section.get_by_role('status')).to_have_text('Saved.')
    playwright.expect(page.locator('a[href="/chat/images"]')).to_have_count(0)
    playwright.expect(page.locator('a[href="/chat/speech"]')).to_have_count(0)
    playwright.expect(page.locator('a[href="/civitai"]')).to_have_count(0)
    page.goto('http://console.test/models/audio?model=song')
    playwright.expect(page.locator('#am-total-models')).to_have_text('1')
    playwright.expect(page.locator('[data-audio-task="voice"]')).to_have_count(0)
    page.get_by_role('button', name='Add audio model', exact=True).click()
    playwright.expect(page.locator('#am-kind option[value="speech"]')).to_have_count(0)
    playwright.expect(page.locator('#am-kind option[value="music"]')).to_have_count(1)
    assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
