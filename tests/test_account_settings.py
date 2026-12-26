"""Persisted personal settings, scoped sign-ins and real account desk behavior."""

import asyncio
import json
import re
import time

import httpx
import pytest

from loadcoach.preferences import DEFAULTS
from loadcoach.users import hash_key, key_identity
from test_weightroom import desk, sign_in  # noqa: F401


def api(server, switch, key, method, path, **kwargs):
    async def send():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=switch.front), base_url='http://front:8442') as client:
            return await client.request(method, path, headers={'authorization': 'Bearer ' + key}, **kwargs)
    return server.portal.call(send)


def test_a_new_key_is_answered_once_and_never_listed(desk):
    server, _, users = desk
    sign_in(server, 'pat')
    created = server.post('/api/v1/account', json={'do': 'key-add', 'label': 'Private disclosure', 'days': 0})
    assert created.status_code == 200 and 'no-store' in created.headers['cache-control']
    secret = created.json()['key']
    assert secret and created.json()['said'] == 'Copy this key now. It is not shown again.'
    listed = server.get('/api/v1/account')
    assert secret not in listed.text and hash_key(secret) not in listed.text
    keys = listed.json()['me']['keys']
    assert [key['label'] for key in keys] == ['Private disclosure'] and keys[0]['expires'] is None
    assert len(users.listing('pat')[0]['keys']) == 1
    assert server.post('/api/v1/account', json={'do': 'key-add', 'label': 'x', 'days': 'soon'}).status_code == 422
    removed = server.post('/api/v1/account', json={'do': 'key-remove', 'id': keys[0]['id']})
    assert removed.json()['said'] == 'Key removed.' and users.listing('pat')[0]['keys'] == []
    assert server.post('/api/v1/account', json={'do': 'nothing'}).status_code == 400


def test_preferences_are_validated_atomic_and_account_scoped(desk):
    server, switch, users = desk
    sign_in(server, 'pat')
    key = server.cookies['weightroom']
    for chosen in ({'timezone':'not/a/zone'}, {'motion':'anything'}, {'text_size':True}, {'clock':24},
                   {'start_page':'https://example.com'}, {'can':['superuser']}, {'notices_read_at':float('inf')}):
        if chosen.get('notices_read_at'):
            with pytest.raises(ValueError):
                users.choose('pat', chosen)
            continue
        answer = api(server, switch, key, 'POST', '/loadcoach/me', json={'show_telemetry':False, **chosen})
        assert answer.status_code == 400
        assert users.choices('pat')['show_telemetry'] is True
    saved = server.post('/api/v1/account/preferences/workspace', json={'values': {
        'timezone':'Asia/Tokyo', 'clock':'12', 'date_format':'iso', 'start_page':'/chat', 'chat_model':''}})
    assert saved.status_code == 200 and saved.json()['said'] == 'Preferences saved.'
    assert users.choices('pat')['timezone'] == 'Asia/Tokyo'
    assert users.choices('jordan') == DEFAULTS
    assert server.get('/api/v1/account/workspace').json()['choices']['timezone'] == 'Asia/Tokyo'
    assert server.post('/api/v1/account/preferences/appearance', json={'values': {'text_size':'large','motion':'reduce'}}).status_code == 200
    # Every console page follows them: the shell carries them (the React frame sets data-text-size and data-motion).
    shown = server.get('/api/v1/shell?path=/account').json()['preferences']
    assert shown['text_size'] == 'large' and shown['motion'] == 'reduce'
    assert users.choices('pat')['show_telemetry'] is False  # left out of the section's values, so back to its default
    before = users.choices('pat')
    assert server.post('/api/v1/account/preferences/workspace', json={'values': 'UTC'}).status_code == 400
    assert server.post('/api/v1/account/preferences/nothing', json={'values': {}}).status_code == 404
    assert server.post('/api/v1/account/preferences/workspace', headers={'origin':'https://other.test'}, json={'values': {'timezone':'UTC'}}).status_code == 403
    assert users.choices('pat') == before


def test_session_details_are_private_revocation_is_exact_and_keys_survive(desk):
    server, switch, users = desk
    first = users.new_key('pat', hours=2)
    foreign = users.new_key('jordan', hours=2)
    permanent = users.new_key('pat', 'CLI')
    expired = users.new_key('pat', hours=-1)
    sign_in(server, 'pat', user_agent='unused')
    current = server.cookies['weightroom']
    response = api(server, switch, current, 'GET', '/loadcoach/sessions')
    sessions = response.json()['sessions']
    assert len(sessions) == 2 and sum(row['current'] for row in sessions) == 1
    assert all(raw not in response.text for raw in (first, foreign, permanent, expired, hash_key(first), hash_key(current)))
    assert api(server, switch, current, 'DELETE', '/loadcoach/sessions/' + key_identity(hash_key(foreign))).status_code == 404
    assert api(server, switch, current, 'DELETE', '/loadcoach/sessions/' + key_identity(hash_key(permanent))).status_code == 404
    assert api(server, switch, current, 'DELETE', '/loadcoach/sessions/' + key_identity(hash_key(current))).status_code == 404
    shown = server.get('/api/v1/account')
    assert all(raw not in shown.text for raw in (first, foreign, permanent, current, hash_key(current)))
    assert [row['device'] for row in shown.json()['sessions'] if row.get('current')] and not shown.json()['sessions_error']
    other = next(row for row in sessions if not row['current'])
    assert server.post('/api/v1/account', json={'do': 'session-end', 'id': other['id']}).json()['said'] == 'Sign-in ended.'
    assert users.by_key(first) is None and users.by_key(current) and users.by_key(permanent)
    newer = users.new_key('pat', hours=2)
    assert server.post('/api/v1/account', json={'do': 'sessions-end-others'}).json()['said'] == 'Other sign-ins ended.'
    assert users.by_key(newer) is None and users.by_key(permanent) and users.by_key(current)
    assert users.by_key(foreign)


def test_saved_start_page_respects_explicit_deep_links_and_default_chat(desk):
    server, switch, users = desk
    users.choose('pat', {'start_page':'/chat'})
    assert sign_in(server, 'pat').url.path == '/chat'
    assert sign_in(server, 'pat', next='/account/appearance').url.path == '/account/appearance'
    assert sign_in(server, 'pat', next='/status').url.path == '/status'
    refused = server.post('/api/v1/account/preferences/workspace', json={'values': {'chat_model':'not-allowed'}})
    assert refused.status_code == 422 and refused.json()['error']['code'] == 'validation_failed'
    users.choose('pat', {'chat_model':'missing-saved-model'})
    workspace = server.get('/api/v1/account/workspace').json()
    # The page marks a saved model it no longer offers "currently unavailable" (web/src/pages/account.test.tsx).
    assert workspace['choices']['chat_model'] == 'missing-saved-model' and 'missing-saved-model' not in workspace['models']
    assert server.get('/api/v1/chat').json()['preferred_model'] == ''


def test_notices_respect_owner_preferences_read_state_and_sensitivity(desk):
    server, switch, users = desk
    sign_in(server, 'pat')
    log = switch.front.state.log
    log.add('user', 'key-added', 'jordan', name='jordan', label='FOREIGN-SECRET-LABEL')
    log.add('user', 'key-added', 'jordan', name='pat', label='PRIVATE-KEY-LABEL')
    log.add('batch', 'completed', 'pat', batch='own-batch')
    log.add('batch', 'completed', 'jordan', batch='foreign-batch')
    users.choose('pat', {'alert_jobs':True})
    feed = server.get('/account/notices')
    assert feed.status_code == 200 and feed.json()['unread'] >= 2
    assert 'API key created' in feed.text and 'Batch completed' in feed.text
    assert all(value not in feed.text for value in ('FOREIGN-SECRET-LABEL','PRIVATE-KEY-LABEL','foreign-batch'))
    assert 'no-store' in feed.headers['cache-control']
    assert server.post('/api/v1/account/notices/read').json()['said'] == 'Notices marked as read.'
    assert server.get('/account/notices').json()['unread'] == 0
    assert [item['title'] for item in server.get('/api/v1/account/privacy').json()['notices']] == [item['title'] for item in server.get('/account/notices').json()['items']]
    users.choose('pat', {'alert_security':False,'alert_jobs':False,'alert_spending':False})
    assert server.get('/account/notices').json()['items'] == []


def test_a_manual_backup_gives_one_notice_even_when_a_node_records_its_own_failure(desk):
    server, switch, users = desk
    sign_in(server, 'pat')
    log = switch.front.state.log
    # In production every node writes to the shared events table, so the compute node's own record lands here too.
    log.add('backup', 'failed', 'pat', backup='set-1', machine='compute', why='Backup failed; inspect the owning node.')
    log.add('backup', 'failed', 'pat', backup='set-1', nodes=['front', 'compute'], failed=['compute'])
    log.add('backup', 'completed', 'jordan', backup='set-2', nodes=['front'], failed=[])
    users.choose('pat', {'alert_security':False, 'alert_jobs':False, 'alert_spending':False})
    items = server.get('/account/notices').json()['items']
    assert [item['title'] for item in items] == ['Backup failed'], items


def test_preference_export_and_audio_partial_updates_exclude_credentials(desk):
    server, _, users = desk
    sign_in(server, 'pat')
    key = server.cookies['weightroom']
    assert server.post('/soundroom-api/preferences', json={'format':'flac','autoplay':True}).status_code == 200
    assert server.post('/soundroom-api/preferences', json={'voice':'saved-voice'}).status_code == 200
    prefs = server.get('/soundroom-api/preferences').json()
    assert prefs['format'] == 'flac' and prefs['autoplay'] is True
    assert server.post('/soundroom-api/preferences', json={'autoplay':'yes'}).status_code == 400
    exported = server.get('/account/preferences.json')
    assert exported.status_code == 200 and exported.json()['audio']['format'] == 'flac'
    assert key not in exported.text and hash_key(key) not in exported.text
    assert 'password' not in exported.text and 'notices_read_at' not in exported.text
    assert 'attachment' in exported.headers['content-disposition']


def test_settings_remain_available_offline_and_unavailable_defaults_can_be_retained(desk):
    server, switch, users = desk
    sign_in(server, 'pat')
    users.choose('pat', {'chat_model':'temporarily-offline'})
    switch.off = True
    for path in ('/account','/account/keys','/account/appearance','/account/workspace','/account/privacy','/account/logs','/account/audio',
                 '/account/notices','/api/v1/account','/api/v1/account/appearance','/api/v1/account/workspace','/api/v1/account/privacy'):
        assert server.get(path).status_code == 200, path
    result = server.post('/api/v1/account/preferences/workspace', json={'values': {
        'start_page':'/status','chat_model':'temporarily-offline','timezone':'UTC','clock':'24','date_format':'iso'}})
    assert result.status_code == 200 and users.choices('pat')['chat_model'] == 'temporarily-offline'


def test_browser_layout_controls_time_and_saved_accessibility(desk, tmp_path):
    from test_console_browser import browser_context, playwright
    server, switch, users = desk
    sign_in(server, 'pat')
    switch.front.state.log.add('request', 'done', 'pat', model='own-model', status=200)
    errors = []
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.on('pageerror', lambda error: errors.append(str(error)))
        for width in (1440, 390):
            page.set_viewport_size({'width':width,'height':1000})
            for path in ('/account','/account/keys','/account/appearance','/account/audio','/account/workspace','/account/privacy','/account/logs'):
                page.goto('http://console.test' + path)
                page.locator('#account-glance').get_by_text('pat').wait_for()
                page.locator('main form').first.wait_for()
                assert page.locator('main h1').count() == 1
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width,path)
                assert page.evaluate('''() => [...document.querySelectorAll('main input, main select')]
                    .filter(el => el.getBoundingClientRect().width && el.type !== 'hidden' && !el.closest('[aria-hidden="true"]'))
                    .every(el => el.labels?.length || el.getAttribute('aria-label'))'''), (width, path)  # aria-hidden: a ui Select's form copy
        page.goto('http://console.test/account/workspace')
        page.locator('#timezone').select_option('Asia/Tokyo')
        page.locator('#date_format').select_option('iso')
        page.locator('#clock').select_option('12')
        playwright.expect(page.locator('#account-time-preview')).to_contain_text('Asia/Tokyo')  # ISO style names the zone
        page.get_by_role('button', name='Save workspace defaults').click()
        page.get_by_text('Preferences saved.').wait_for()
        assert users.choices('pat')['timezone'] == 'Asia/Tokyo'
        # The account's zone, date format and clock reach the rows of every page (QA-055).
        page.goto('http://console.test/account/logs')
        first = page.locator('#latest tbody tr td').first
        playwright.expect(first).to_contain_text('Asia/Tokyo')
        assert re.search(r'\d{4}-\d{2}-\d{2}', first.inner_text()) and re.search(r'[AP]M', first.inner_text())
        page.locator('#account-log-limit').select_option(index=1)
        page.wait_for_url(re.compile(r'limit='))
        playwright.expect(page.locator('#latest tbody tr td').first).to_contain_text('Asia/Tokyo')
        page.goto('http://console.test/account/appearance')
        page.locator('#text_size').select_option('large')
        page.locator('#motion').select_option('reduce')
        page.get_by_role('button', name='Save display preferences').click()
        page.get_by_text('Preferences saved.').wait_for()
        page.goto('http://console.test/account/keys')
        playwright.expect(page.locator('html')).to_have_attribute('data-text-size', 'large')
        playwright.expect(page.locator('html')).to_have_attribute('data-motion', 'reduce')
        assert page.evaluate('getComputedStyle(document.documentElement).fontSize') == '18px'
        assert not errors
        browser.close()


def test_default_model_is_selected_only_for_new_chat_and_allowed_models(desk, tmp_path):
    from loadcoach.models import Models
    server, switch, users = desk
    models = Models(str(tmp_path / 'loadcoach.db'))
    for name in ('first-model', 'preferred-model', 'private-model'):
        models.put(name, {'gpus':0, 'flags':{'model':name + '.gguf'}})
    users.change('pat', own={'models':['first-model', 'preferred-model']})
    sign_in(server, 'pat')
    key = server.cookies['weightroom']
    assert api(server, switch, key, 'POST', '/loadcoach/me', json={'chat_model':'private-model'}).status_code == 200
    offered = server.get('/api/v1/chat').json()
    assert offered['preferred_model'] == '' and 'private-model' not in [model['id'] for model in offered['models']]
    assert api(server, switch, key, 'POST', '/loadcoach/me', json={'chat_model':'preferred-model'}).status_code == 200
    assert server.get('/api/v1/chat').json()['preferred_model'] == 'preferred-model'
    # A model named in the address (/chat?model=…) is chosen by the page itself: web/src/pages/chat/chat.test.tsx.


def test_spending_notice_uses_only_owned_advisory_policies(desk):
    from test_allowances import ending
    from turnstile.allowances import Allowances
    server, switch, users = desk
    sign_in(server, 'pat')
    principal = users.by_key(server.cookies['weightroom'])
    log = switch.front.state.log
    policy = Allowances(users, log)
    policy.save(users.by_name('jordan'), 'user', principal.identity, 10)
    policy.save(users.by_name('jordan'), 'user', users.identity('jordan'), 1)
    ending(log, principal, 8.5)
    ending(log, users.by_name('jordan'), 100)
    feed = server.get('/account/notices').json()
    warnings = [row for row in feed['items'] if row['category'] == 'Spending']
    assert len(warnings) == 1 and '85%' in warnings[0]['title']
    assert warnings[0]['unread'] is True and 'jordan' not in warnings[0]['title']
    server.post('/api/v1/account/notices/read')
    assert not any(item['unread'] for item in server.get('/account/notices').json()['items'])


def test_menu_navigation_preserves_nonsensitive_drafts_and_audio_saves(desk):
    from test_console_browser import browser_context, playwright
    server, _, users = desk
    sign_in(server, 'pat')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/account/workspace')
        page.locator('#timezone').select_option('Asia/Tokyo')
        page.goto('http://console.test/account/appearance')
        page.locator('#text_size').wait_for()
        page.goto('http://console.test/account/workspace')
        playwright.expect(page.locator('#timezone')).to_have_value('Asia/Tokyo')
        assert page.get_by_text('Unsaved changes').is_visible()
        assert users.choices('pat')['timezone'] == 'device'
        page.get_by_role('button', name='Discard changes').click()
        playwright.expect(page.locator('#timezone')).to_have_value('device')
        page.goto('http://console.test/account/audio')
        page.locator('#ap-format').select_option('flac')
        page.locator('#ap-autoplay').click()
        page.goto('http://console.test/account/workspace')
        page.locator('#timezone').wait_for()
        page.goto('http://console.test/account/audio')
        playwright.expect(page.locator('#ap-format')).to_have_value('flac')
        assert page.locator('#ap-autoplay').is_checked()
        page.get_by_role('button', name='Save audio preferences').click()
        page.get_by_text('Saved.', exact=True).wait_for()
        assert server.get('/soundroom-api/preferences').json()['autoplay'] is True
        assert page.evaluate('Object.keys(sessionStorage).filter(key => key.startsWith("owg.account.draft.")).length') == 0
        browser.close()


def test_autoplay_only_plays_new_owned_audio_when_enabled(desk):
    from test_console_browser import browser_context, playwright
    from test_soundroom_browser import state, asset, capture_audio
    server, _, _ = desk
    sign_in(server, 'pat')
    payload = state(assets=[asset()], preferences={'autoplay':True})
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server, capture=capture_audio(payload, []))
        page.add_init_script('window.played=[]; HTMLMediaElement.prototype.play=function(){played.push(this.src);return Promise.resolve();}')
        page.goto('http://console.test/chat/music')
        page.locator('#sr-model option').first.wait_for(state='attached')
        assert page.evaluate('played.length') == 0
        fresh = asset(2); fresh['created'] = time.time() + 1
        payload['assets'].insert(0, fresh)
        page.evaluate('soundroomRefresh()')
        assert page.evaluate('played.length') == 1
        page.evaluate('soundroomRefresh()')
        assert page.evaluate('played.length') == 1
        payload['preferences']['autoplay'] = False
        newer = asset(3); newer['created'] = time.time() + 1
        payload['assets'].insert(0, newer)
        page.evaluate('soundroomRefresh()')
        assert page.evaluate('played.length') == 1
        browser.close()


def test_workflow_notices_use_stable_ownership_and_real_review_states(desk):
    from test_workflow_pages import seed
    server, _, users = desk
    number = seed(server, users)
    users.choose('jordan', {'alert_jobs':True})
    sign_in(server, 'jordan')
    feed = server.get('/account/notices').json()
    row = next(item for item in feed['items'] if item['id'] == 'workflow-' + number)
    assert row['title'] == 'Cedar draft · Draft failed'
    assert row['href'] == '/workflows/' + number
    users.choose('pat', {'alert_jobs':True})
    sign_in(server, 'pat')
    assert all(item['id'] != 'workflow-' + number for item in server.get('/account/notices').json()['items'])


def test_activity_filters_are_owner_scoped_and_ignore_captured_text(desk):
    server, switch, users = desk
    sign_in(server, 'pat')
    key = server.cookies['weightroom']
    log = switch.front.state.log
    log.add('request', 'done', 'pat', model='own-model', status=201, text={'prompt':'private-needle'})
    log.add('request', 'done', 'jordan', model='foreign-model', status=503)
    found = api(server, switch, key, 'GET', '/loadcoach/account-events?q=own-model&kind=request').json()
    assert found['total'] == 1 and found['events'][0]['model'] == 'own-model'
    assert api(server, switch, key, 'GET', '/loadcoach/account-events?q=foreign-model').json()['total'] == 0
    assert api(server, switch, key, 'GET', '/loadcoach/account-events?q=private-needle').json()['total'] == 0
    assert api(server, switch, key, 'GET', '/loadcoach/account-events?q=%25').json()['total'] == 0
    assert api(server, switch, key, 'GET', '/loadcoach/account-events?kind=other').status_code == 400
    page = server.get('/api/v1/account/logs?q=own-model&kind=request')
    assert page.json()['total'] == 1 and 'foreign-model' not in page.text and 'private-needle' not in page.text
    assert page.json()['events'][0]['at'].endswith('+00:00') and [row['days'] for row in page.json()['usage']][-1] == 28
    assert server.get('/api/v1/account/logs?kind=other').status_code == 400


def test_preferred_time_zone_keeps_existing_filter_wire_values():
    from pathlib import Path
    from test_console_browser import playwright
    script = (Path(__file__).resolve().parents[1] / 'weightroom/static/console.js').read_text()
    markup = '''<html data-personal-preferences='{"timezone":"Asia/Tokyo"}'><body>
      <form id="filter"><label for="at">Around</label><input id="at" name="at" type="datetime-local"
      data-input-zone="UTC" data-instant="2026-10-30T12:00:00Z"><button>Show</button></form>'''
    with playwright.sync_playwright() as engine:
        browser = engine.chromium.launch(headless=True)
        context = browser.new_context(timezone_id='America/Vancouver')
        page = context.new_page()
        page.set_content(markup + '<script>' + script + '</script></body></html>')
        playwright.expect(page.locator('#at')).to_have_value('2026-10-30T21:00')
        page.evaluate('document.getElementById("filter").addEventListener("submit",event=>{event.preventDefault();window.sent=new FormData(event.target).get("at");})')
        page.get_by_role('button', name='Show').click()
        assert page.evaluate('window.sent') == '2026-10-30T12:00'
        playwright.expect(page.locator('#at')).to_have_value('2026-10-30T21:00')
        browser.close()
