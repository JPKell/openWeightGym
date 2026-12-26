"""Stored Responses lifecycle, ownership, clearance, chaining and console contracts."""

from contextlib import asynccontextmanager
import json
import time
from types import SimpleNamespace

import httpx
import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from db import Database, migrate
from db.schemas import RESPONSES
from loadcoach.groups import Group
from loadcoach.users import Users
from turnstile.responses import routes
from weightroom.response_store import Responses
from test_responses import Source, events, frame
from db.migrations import apply_frozen


@pytest.fixture
def stored(tmp_path):
    source = str(tmp_path/'accounts.db')
    users = Users(source, {'owners': Group(max_sensitivity='restricted'), 'members': Group(),
        'readers': Group(can=frozenset({'see-log'}), max_sensitivity='sensitive'),
        'managers': Group(can=frozenset({'manage-users'}), max_sensitivity='sensitive')})
    for name, group in [('alice', 'owners'), ('bob', 'members'), ('reader', 'readers'), ('manager', 'managers')]:
        users.add(name, group)
    keys = {name: users.new_key(name) for name in ('alice', 'bob', 'reader', 'manager')}
    calls = []

    async def model(request):
        if request.method == 'GET' and request.url.path.startswith('/v1/models/'):
            return httpx.Response(200, json={'id': request.url.path.rsplit('/', 1)[-1], 'object': 'model'})
        if request.headers.get('x-loadcoach-log') == 'off':
            assert 'x-loadcoach-sensitivity' not in request.headers
        body = json.loads(request.content)
        calls.append((body, dict(request.headers)))
        if body['model'] == 'functions':
            if body['messages'][-1]['role'] == 'tool':
                message, reason = {'content': 'Weather: sunny'}, 'stop'
            else:
                message, reason = {'content': None, 'tool_calls': [{'id': 'call_lookup', 'type': 'function',
                    'function': {'name': 'lookup', 'arguments': '{"city":"Victoria"}'}}]}, 'tool_calls'
            if body['stream']:
                return httpx.Response(200, stream=Source([
                    frame({'tool_calls': [{'index': 0, 'id': 'call_lookup', 'type': 'function', 'function': {'name': 'lookup', 'arguments': '{"city":'}}]}),
                    frame({'tool_calls': [{'index': 0, 'function': {'arguments': '"Victoria"}'}}]}),
                    frame(finish='tool_calls', usage={'prompt_tokens': 4, 'completion_tokens': 2, 'total_tokens': 6})]),
                    headers={'x-loadcoach-request-id': '123'})
            return httpx.Response(200, json={'choices': [{'message': message, 'finish_reason': reason}]}, headers={'x-loadcoach-request-id': '123'})
        if body['model'] == 'bad':
            return httpx.Response(500, json={'error': {'message': 'bad', 'code': 'model_failed'}})
        if body['stream']:
            parts = [frame({'content': 'Answer'}), frame(finish='length' if body['model'] == 'length' else 'stop',
                usage={'prompt_tokens': 4, 'completion_tokens': 2, 'total_tokens': 6})]
            return httpx.Response(200, stream=Source(parts, fail=body['model'] == 'disconnect'), headers={'x-loadcoach-request-id': '123'})
        return httpx.Response(200, json={'choices': [{'message': {'content': 'Answer'},
            'finish_reason': 'length' if body['model'] == 'length' else 'stop'}],
            'usage': {'prompt_tokens': 4, 'completion_tokens': 2, 'total_tokens': 6}}, headers={'x-loadcoach-request-id': '123'})

    store = Responses(source)
    @asynccontextmanager
    async def lifespan(app):
        async with httpx.AsyncClient(transport=httpx.MockTransport(model), base_url='http://gateway') as door:
            service.door = door
            yield
        store.db.close()
        users.db.close()

    service = SimpleNamespace(responses=store)
    app = Starlette(routes=routes(users.by_key, service), lifespan=lifespan)
    with TestClient(app, headers={'authorization': 'Bearer '+keys['alice']}) as client:
        yield client, store, users, keys, calls


def create(client, **body):
    answer = client.post('/v1/responses', json={'model': 'test', 'input': 'Hello', **body})
    assert answer.status_code == 200, answer.text
    return answer.json()


def as_user(keys, name):
    return {'authorization': 'Bearer '+keys[name]}


def test_create_default_get_input_paging_delete(stored):
    client, store, users, _, _ = stored
    response = create(client, input=[{'role': 'user', 'content': 'one'}, {'role': 'user', 'content': 'two'}])
    assert response['store'] is True
    path = '/v1/responses/'+response['id']
    read = client.get(path).json()
    assert read.pop('owg')['request_id'] == '123'
    assert read == response
    page = client.get(path+'/input_items?limit=1').json()
    assert page['data'][0]['content'] == 'two' and page['has_more']
    assert page['first_id'] == page['last_id'] == page['data'][0]['id']
    next_ = client.get(path+'/input_items', params={'limit': 1, 'after': page['last_id']}).json()
    assert next_['data'][0]['content'] == 'one' and not next_['has_more']
    assert client.get(path+'/input_items?order=asc').json()['data'][0]['id'] == next_['first_id']
    assert client.get(path+'/input_items?limit=0').status_code == 400
    assert client.get(path+'/input_items?order=bad').status_code == 400
    assert client.get(path+'/input_items?after=foreign').status_code == 400
    assert store.one(users.by_name('alice'), response['id'])['request_id'] == '123'
    assert client.delete(path).json() == {'id': response['id'], 'object': 'response.deleted', 'deleted': True}
    assert client.get(path).status_code == client.delete(path).status_code == 404


@pytest.mark.parametrize('stream', [False, True])
def test_application_attribution_prefers_the_key_over_a_declared_label(stored, stream):
    client, store, users, _, _ = stored
    app_key = users.new_key('alice', via='bob', hours=1)
    for key, label, expected in (
        (app_key, 'pretend-app', ('bob', 0)),
        (None, 'app.v2:test_one', ('app.v2:test_one', 1)),
        (None, 'invalid label', (None, 0)),
        (None, 'a' * 129, (None, 0)),
        (None, '', (None, 0)),
    ):
        headers = {'X-Suite-Application': label}
        if key:
            headers['Authorization'] = 'Bearer ' + key
        sent = client.post('/v1/responses', headers=headers, json={'model': 'test', 'input': 'Hi', 'stream': stream})
        assert sent.status_code == 200, sent.text
        result = events(sent.text)[-1]['response'] if stream else sent.json()
        record = store.one(users.by_name('alice'), result['id'])
        assert (record['application'], record['application_declared']) == expected


def test_response_migrations_preserve_existing_records_and_clear_default_expiry(tmp_path):
    source = Database.sqlite(tmp_path/'accounts.db')
    now = time.time()
    with source.connection() as connection:
        apply_frozen(source, connection, 'turnstile.responses', RESPONSES[:1])
        with connection:
            connection.execute('INSERT INTO responses VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                ('resp_old', 'owner', 'alice', 'normal', now, now+3600, 'completed', 'test', None, None,
                 '{"input":[]}', '{"id":"resp_old"}', 'Hello', 30))
    store = Responses(source, keep_days=lambda: 30)
    owner = SimpleNamespace(name='alice', identity='owner', group=Group())
    record = store.one(owner, 'resp_old')
    assert record['response'] == {'id': 'resp_old'} and record['preview'] == 'Hello'
    store.prune()
    assert store.one(owner, 'resp_old')['expires'] == now+3600
    assert (record['application'], record['application_declared']) == (None, 0)
    assert store.db.execute('SELECT project,conversation,operation FROM responses').fetchone() == (None, None, None)
    store.db.close()
    store = Responses(source)
    with store.db:
        store.db.execute('UPDATE responses SET expires=1')
    assert store.one(owner, 'resp_old')['response'] == record['response']
    store.prune()
    assert store.one(owner, 'resp_old')['expires'] is None
    store.db.close()


def test_restart_preserves_interrupted_background_record(stored):
    _, store, users, _, _ = stored
    from turnstile.responses import final_body

    owner = users.by_name('alice')
    request = {'model': 'test', 'input': [{'role': 'user', 'type': 'message', 'content': 'Hi', 'id': 'msg_one'}],
               'background': True}
    queued = final_body(request, [], status='queued')
    store.save(owner, request, queued, 'normal')
    store.interrupt_background()
    record = store.one(owner, queued['id'])
    assert record['response']['status'] == 'failed'
    assert record['response']['error']['code'] == 'interrupted'


def test_visibility_and_delete_use_independent_abilities_and_clearance(stored):
    client, _, users, keys, _ = stored
    ordinary = create(client)
    sensitive = create(client, input='secret')
    secret = client.post('/v1/responses', json={'model': 'test', 'input': 'secret'}, headers={'x-loadcoach-sensitivity': 'restricted'}).json()
    path = '/v1/responses/'+ordinary['id']
    assert client.get(path, headers=as_user(keys, 'bob')).status_code == 404
    assert client.get(path, headers=as_user(keys, 'reader')).status_code == 200
    assert client.delete(path, headers=as_user(keys, 'reader')).status_code == 404
    assert client.get('/v1/responses/'+secret['id'], headers=as_user(keys, 'reader')).status_code == 404
    assert client.delete('/v1/responses/'+secret['id'], headers=as_user(keys, 'manager')).status_code == 404
    assert client.delete(path, headers=as_user(keys, 'manager')).status_code == 200
    users.change('alice', own={'max_sensitivity': 'normal'})
    assert client.get('/v1/responses/'+secret['id']).status_code == 404
    assert client.get('/v1/responses/'+sensitive['id']).status_code == 200


def test_chain_rebuilds_messages_drops_old_instructions_and_preserves_level(stored):
    client, _, _, keys, calls = stored
    first = client.post('/v1/responses', json={'model': 'test', 'input': 'first', 'instructions': 'old'},
                        headers={'x-loadcoach-sensitivity': 'sensitive'}).json()
    second = create(client, input='second', instructions='new', previous_response_id=first['id'])
    assert calls[-1][0]['messages'] == [{'role': 'system', 'content': 'new'}, {'role': 'user', 'content': 'first'},
                                      {'role': 'assistant', 'content': 'Answer'}, {'role': 'user', 'content': 'second'}]
    assert calls[-1][1]['x-loadcoach-sensitivity'] == 'sensitive'
    create(client, input='third', previous_response_id=second['id'], store=False)
    assert calls[-1][0]['messages'][0] == {'role': 'user', 'content': 'first'}
    assert calls[-1][0]['messages'][-1] == {'role': 'user', 'content': 'third'}
    other = client.post('/v1/responses', json={'model': 'test', 'input': 'continue', 'previous_response_id': first['id']},
                        headers=as_user(keys, 'reader'))
    assert other.status_code == 404


@pytest.mark.parametrize('extra', [{}, {'store': True}])
def test_log_off_requires_explicit_store_false(stored, extra):
    client, store, _, _, calls = stored
    assert client.post('/v1/responses', json={'model': 'test', 'input': 'private', **extra},
                       headers={'x-loadcoach-log': 'off'}).status_code == 400
    assert not calls
    assert client.post('/v1/responses', json={'model': 'test', 'input': 'private', 'store': False},
                       headers={'x-loadcoach-log': 'off'}).status_code == 200
    assert store.db.execute('SELECT COUNT(*) FROM responses').fetchone()[0] == 0


@pytest.mark.parametrize('model,status', [('test', 'completed'), ('length', 'incomplete'), ('disconnect', 'failed')])
def test_stream_persists_final_object_before_terminal_event(stored, model, status):
    client, _, _, _, _ = stored
    response = client.post('/v1/responses', json={'model': model, 'input': 'Hello', 'stream': True})
    result = events(response.text)[-1]['response']
    assert result['status'] == status
    read = client.get('/v1/responses/'+result['id']).json()
    assert read.pop('owg')['completed'] >= read['created_at']
    assert read == result


def test_context_trace_and_same_owner_listing_across_apps(stored):
    client, store, users, keys, calls = stored
    first = create(client, project='my.deck', conversation='thread:1', operation='draft-1')
    assert calls[-1][1]['x-loadcoach-trace'] == 'draft-1'
    assert 'project' not in calls[-1][0]
    app_key = users.new_key('alice', via='bob', hours=1)
    second = client.post('/v1/responses', headers={'Authorization': 'Bearer '+app_key},
                         json={'model': 'test', 'input': 'Continue', 'previous_response_id': first['id']}).json()
    context = client.get('/v1/responses/'+second['id']).json()['owg']
    assert (context['application'], context['project'], context['conversation'], context['operation']) == (
        'bob', 'my.deck', 'thread:1', None)
    with store.db:
        store.db.execute('UPDATE responses SET created=1 WHERE id=?', (first['id'],))
    page = client.get('/v1/responses', params={'project': 'my.deck', 'limit': 1}).json()
    assert page['has_more'] and page['last_id'] == second['id']
    next_page = client.get('/v1/responses', params={'project': 'my.deck', 'limit': 1, 'after': page['last_id']}).json()
    assert not next_page['has_more'] and next_page['first_id'] == first['id']
    assert client.get('/v1/responses?project=my.deck&order=asc&limit=1').json()['first_id'] == first['id']
    assert client.get('/v1/responses?since=1970-01-02T00:00:00Z').json()['first_id'] == second['id']
    assert client.get('/v1/responses', headers=as_user(keys, 'reader')).json()['data'] == []
    assert client.get('/v1/responses', params={'after': first['id']}, headers=as_user(keys, 'bob')).status_code == 404
    for body in ({'operation': 'another'}, {'project': None}):
        refused = client.post('/v1/responses', headers={'X-LoadCoach-Trace': 'draft-1'},
                              json={'model': 'test', 'input': 'Hi', **body})
        assert refused.status_code == 400


def test_failed_nonstreaming_requests_are_retained(stored):
    client, store, users, _, _ = stored
    assert client.post('/v1/responses', json={'model': 'bad', 'input': 'Hi'}).status_code == 500
    records, total = store.listing(users.by_name('alice'), {})
    assert total == 1 and records[0]['status'] == 'failed'


def test_expiry_account_cleanup_and_quotas(stored, monkeypatch):
    client, store, users, _, calls = stored
    store.keep_days = lambda: 30
    result = create(client)
    with store.db:
        store.db.execute('UPDATE responses SET expires=1')
    assert client.get('/v1/responses/'+result['id']).status_code == 404
    store.prune()
    assert store.db.execute('SELECT COUNT(*) FROM responses').fetchone()[0] == 0
    from loadcoach.content_limits import ContentLimits
    from loadcoach.setting_catalog import default_for
    store.limits = ContentLimits(lambda name: 1 if name == 'responses_max_records' else default_for('weightroom', name))
    create(client)
    count = len(calls)
    answer = client.post('/v1/responses', json={'model': 'test', 'input': 'Hello'})
    assert answer.status_code == 409 and len(calls) == count
    store.forget(users.identity('alice'))
    assert store.db.execute('SELECT COUNT(*) FROM responses').fetchone()[0] == 0


def test_account_rename_keeps_access_but_recreated_name_does_not(stored):
    client, _, users, _, _ = stored
    response = create(client)
    users.rename('alice', 'renamed')
    path = '/v1/responses/'+response['id']
    assert client.get(path).status_code == 200
    users.remove('renamed'); users.add('alice', 'owners')
    assert client.get(path, headers={'authorization': 'Bearer '+users.new_key('alice')}).status_code == 404


def test_chain_depth_is_bounded(stored):
    client, store, _, _, _ = stored
    response = create(client)
    with store.db:
        store.db.execute('UPDATE responses SET previous=id')
    assert client.post('/v1/responses', json={'model': 'test', 'input': 'again', 'previous_response_id': response['id']}).json()['error']['code'] == 'chain_limit'


def test_retention_setting_prunes_old_created_records(stored):
    client, store, _, _, _ = stored
    create(client)
    with store.db:
        store.db.execute('UPDATE responses SET created=?', (time.time()-86400*2,))
    store.keep_days = lambda: 1
    store.prune()
    assert store.db.execute('SELECT COUNT(*) FROM responses').fetchone()[0] == 0


from test_weightroom import desk, sign_in  # noqa: E402, F401
from turnstile.responses import response_body  # noqa: E402


def seed_response(browser, users, owner='pat', text='<script>private & escaped</script>', *, application_label='', **settings):
    request = {'model': 'sample', 'input': [{'id': 'msg_test', 'type': 'message', 'role': 'user', 'content': text}], **settings}
    response = response_body({'choices': [{'message': {'content': 'Answer', 'reasoning_content': 'Reasoning'}, 'finish_reason': 'stop'}],
        'usage': {'prompt_tokens': 3, 'completion_tokens': 4, 'total_tokens': 7}}, request)
    browser.app.state.responses.save(users.by_name(owner), request, response, 'normal', 42, application_label=application_label)
    return response


def test_console_scoping_filters_export_escape_and_confirmation(desk):
    browser, _, users = desk
    first = seed_response(browser, users, application_label='sample-app')
    seed_response(browser, users, 'jordan', text='other input')
    sign_in(browser, 'pat')
    ids = lambda path: [row['id'] for row in browser.get(path).json()['rows']]  # noqa: E731
    assert browser.get('/responses').status_code == 200
    listing = browser.get('/api/v1/responses').json()
    assert [row['id'] for row in listing['rows']] == [first['id']] and not listing['see_all']
    row = listing['rows'][0]
    assert row['preview'].startswith('<script>private') and row['application'] == 'sample-app' and row['application_declared']
    assert row['input_tokens'] == 3 and row['output_tokens'] == 4 and row['created'].endswith('+00:00') and 'owner' not in row
    assert ids('/api/v1/responses?status=failed') == []
    assert browser.get('/responses/'+first['id']).status_code == 200
    record = browser.get(f'/api/v1/responses/{first["id"]}').json()
    assert record['can_delete'] and record['request_id'] == '42' and record['previous'] is None and record['following'] == []
    assert record['request']['input'][0]['content'].startswith('<script>') and record['response']['output'][0]['type'] == 'reasoning'
    assert browser.get('/responses/'+first['id']+'?format=json').json() == first
    sign_in(browser, 'jordan')
    assert ids('/api/v1/responses') != [] and first['id'] not in ids('/api/v1/responses')
    page = browser.get('/api/v1/responses?scope=all&user=pat&q=escaped&limit=1').json()
    assert [row['id'] for row in page['rows']] == [first['id']] and page['see_all'] and page['user_groups']['pat'] == 'plain'
    assert first['id'] not in ids('/api/v1/responses?scope=all&group=admin')
    assert first['id'] in ids('/api/v1/responses?scope=all&group=plain')
    assert browser.get('/api/v1/responses?since=yesterday').json()['error']['code'] == 'invalid_request'
    assert first['id'] in ids('/api/v1/responses?scope=all&since=2000-01-01T00:00:00%2B00:00')
    assert first['id'] not in ids('/api/v1/responses?scope=all&until=2000-01-01T00:00')
    deleted = browser.post('/responses/'+first['id'], data={'do': 'delete'})
    assert deleted.url.path == '/responses' and deleted.url.params['said'] == 'Response deleted.'
    assert browser.get('/responses/'+first['id']).status_code == 404
    assert browser.get('/api/v1/responses/'+first['id']).json()['error']['code'] == 'response_not_found'


def test_console_pagination_and_clearance_after_session_changes(desk):
    browser, _, users = desk
    for index in range(11):
        seed_response(browser, users, text='input '+str(index))
    sign_in(browser, 'pat')
    page = browser.get('/api/v1/responses?limit=10').json()
    assert page['pages'] == 2 and len(page['rows']) == 10
    assert len(browser.get('/api/v1/responses?limit=10&page=2').json()['rows']) == 1
    # A bookmark past the end opens the last page there is, with its rows (QA-070).
    beyond = browser.get('/api/v1/responses?limit=10&page=999999').json()
    assert beyond['page'] == 2 and beyond['rows'][0]['preview'] == 'input 0'
    response = seed_response(browser, users, 'jordan', text='sensitive')
    with browser.app.state.responses.db:
        browser.app.state.responses.db.execute('UPDATE responses SET level=? WHERE id=?', ('restricted', response['id']))
    sign_in(browser, 'jordan')
    assert browser.get('/responses/'+response['id']).status_code == 200
    users.change('jordan', own={'max_sensitivity': 'normal'})
    assert browser.get('/responses/'+response['id']).status_code == 404
    assert browser.get('/api/v1/responses/'+response['id']).status_code == 404


def test_account_delete_cleans_responses_through_front_hook(desk):
    browser, switch, users = desk
    response = seed_response(browser, users)
    sign_in(browser, 'jordan')
    answer = browser.post('/api/v1/users/pat', json={'do': 'remove'})
    assert answer.status_code == 200
    assert browser.app.state.responses.db.execute('SELECT COUNT(*) FROM responses WHERE id=?', (response['id'],)).fetchone()[0] == 0


def test_ledger_and_record_pages_fit_escape_and_link_the_chain(desk):
    from test_console_browser import browser_context, playwright
    browser, _, users = desk
    first = seed_response(browser, users, text='<img src=x onerror="window.unsafe=true">', application_label='sample-app')
    second = seed_response(browser, users, text='follow-up', previous_response_id=first['id'])
    sign_in(browser, 'pat')
    with playwright.sync_playwright() as engine:
        context, page = browser_context(engine, browser)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/responses')
        table = page.locator('#responses-table')
        playwright.expect(table.locator('tbody tr')).to_have_count(2)
        for width in (1440, 768, 390, 320):
            page.set_viewport_size({'width': width, 'height': 900})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        page.set_viewport_size({'width': 1440, 'height': 900})
        page.locator('#responses-search').fill('follow')
        page.get_by_role('button', name='Apply filters').click()
        playwright.expect(table.locator('tbody tr')).to_have_count(1)
        playwright.expect(page).to_have_url('http://console.test/responses?q=follow')
        table.locator('tbody tr a').first.click()
        playwright.expect(page).to_have_url(f'http://console.test/responses/{second["id"]}')
        page.get_by_role('link', name='← Previous response').click()
        playwright.expect(page.locator('#response-input')).to_contain_text('<img src=x')
        playwright.expect(page.get_by_role('link', name='Next response →')).to_have_attribute('href', f'/responses/{second["id"]}')
        for width in (390, 320):
            page.set_viewport_size({'width': width, 'height': 900})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        page.get_by_role('button', name='Delete').click()
        page.get_by_role('button', name='Delete this stored response?').click()
        playwright.expect(page.get_by_text('Response deleted.')).to_be_visible()
        playwright.expect(page.locator('#responses-table tbody tr')).to_have_count(1)
        assert page.evaluate('window.unsafe') is None and not errors
        context.close()
