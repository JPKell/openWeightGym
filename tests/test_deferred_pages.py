"""Navigation stays usable while independently authorized page data is pending."""

import asyncio

import httpx
import pytest
from starlette.testclient import TestClient

from engines import engine_for
from loadcoach.log import Log
from loadcoach.usage import report
from weightroom.app import Settings, build_app


@pytest.fixture
def deferred_console(tmp_path):
    """Use deterministic delayed data sources without network, inference or worker discovery."""
    entered, release = asyncio.Event(), asyncio.Event()
    calls = []
    usage = {**report(Log(':memory:').db, {}), 'everyone': True, 'keep_days': 0}
    state = {'delay': False, 'authorized': True, 'fail': False}

    async def upstream(request):
        """Keep authentication fast and delay only the actual report or file read."""
        path = request.url.path
        if path == '/loadcoach/me':
            return httpx.Response(200, json={'name': 'owner', 'identity': 'owner',
                'can': ['manage-models', 'see-log'], 'models': [], 'choices': {'show_telemetry': False}}) if state['authorized'] else httpx.Response(401)
        if path in ('/turnstile/models', '/loadcoach/usage', '/loadcoach/requests', '/loadcoach/events', '/turnstile/models/files',
                    '/turnstile/artifacts/files', '/turnstile/artifacts/downloads'):
            calls.append(path)
            if state['delay']:
                entered.set()
                await release.wait()
        if path == '/turnstile/models' and state.get('fail_models'):
            return httpx.Response(503, json={'error': {'message': 'Models are temporarily unavailable.'}})
        if path == '/turnstile/artifacts/files' and state['fail']:
            return httpx.Response(503, json={'error': {'message': 'The nodes did not answer.'}})
        values = {
            '/turnstile/models': {'models': [], 'to_measure': [], 'measuring': None},
            '/turnstile/machines': {'machines': [{'name': 'compute', 'state': 'ready', 'status_live': True}]},
            '/turnstile/machines/compute/engines': {'engines': [{'id': 'llama_cpp', 'label': 'llama.cpp', 'enabled': True, 'schema': engine_for().schema()}]},
            '/turnstile/models/files': {'nodes': []},
            '/turnstile/artifacts/files': {'artifact_machine': 'front', 'places': [], 'files': [], 'front_enabled': False,
                                           'store_available': False, 'cleanup': {}, 'nodes': [], 'distributions': []},
            '/turnstile/artifacts/downloads': {'downloads': []},
            '/loadcoach/usage': usage,
            '/loadcoach/requests': {'requests': [], 'total': 0, 'page': 1, 'choices': {}, 'accesses': []},
            '/loadcoach/events': {'events': []},
            '/loadcoach/event-choices': {'choices': {key: [] for key in ('kind', 'what', 'model', 'trace', 'user')}, 'user_groups': {}, 'groups': []},
        }
        return httpx.Response(200, json=values[path]) if path in values else httpx.Response(503, json={'error': {'message': 'Unavailable'}})

    client = httpx.AsyncClient(transport=httpx.MockTransport(upstream), base_url='http://front:8442')
    app = build_app(Settings(compute='http://compute', key='service', data=str(tmp_path)), client)
    with TestClient(app) as browser:
        browser.cookies.set('weightroom', 'owner-key')
        yield browser, calls, state, entered, release


def test_navigation_does_not_wait_for_reports_or_model_files(deferred_console):
    browser, calls, _, _, _ = deferred_console
    response = browser.get('/models')  # the React console's page: its data comes after
    assert response.status_code == 200 and '<div id="root"></div>' in response.text
    assert not calls
    response = browser.get('/api/v1/models')
    assert response.status_code == 200 and response.json()['catalogue']['rows'] == []
    assert '/turnstile/models/files' not in calls  # the list never waits for the files Add model offers
    response = browser.get('/api/v1/models/editor')
    assert response.status_code == 200 and response.json()['engine'] == 'llama_cpp' and response.json()['files'] == []
    assert calls.count('/turnstile/models/files') == 1


def test_slow_report_does_not_block_navigation_and_expired_sessions_are_refused(deferred_console):
    browser, _, state, entered, release = deferred_console
    state['delay'] = True

    async def during_report():
        """Navigate on the same event loop while the catalogue's upstream read is suspended."""
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=browser.app), base_url='http://testserver',
                                     cookies={'weightroom': 'owner-key'}) as client:
            pending = asyncio.create_task(client.get('/api/v1/models'))
            await asyncio.wait_for(entered.wait(), 1)
            response = await asyncio.wait_for(client.get('/models'), .5)
            assert response.status_code == 200 and '<div id="root"></div>' in response.text
            release.set()
            response = await pending
            assert response.status_code == 200 and response.json()['catalogue']['rows'] == []

    browser.portal.call(during_report)
    state['authorized'] = False
    assert browser.get('/api/v1/models').status_code == 401


def test_files_page_comes_first_and_its_files_after(deferred_console):
    browser, calls, state, _, _ = deferred_console
    response = browser.get('/files?tier=storage&said=Done.')
    assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
    assert 'id="files-content" data-deferred-loader' in response.text and 'Loading model files' in response.text
    assert '/files?tier=storage&amp;said=Done.&amp;part=page' in response.text and 'Done.' in response.text
    assert 'hx-trigger="load, every 2s"' in response.text  # the downloads ask for themselves straight away
    assert not calls  # neither the nodes' files nor the downloads were waited for
    part = browser.get('/files?tier=storage&part=page')
    assert part.status_code == 200 and '<html' not in part.text
    assert part.text.lstrip().startswith('<div id="files-content">') and 'id="files-places"' in part.text and 'id="files-storage"' in part.text
    assert calls == ['/turnstile/artifacts/files']  # the part does not ask for the downloads, which are not in it
    whole = browser.get('/files?complete=1')
    assert '<html' in whole.text and 'id="files-places"' in whole.text and 'data-deferred-loader' not in whole.text
    assert '/turnstile/artifacts/downloads' in calls
    state['fail'] = True
    failed = browser.get('/files?part=page')
    assert failed.status_code == 503 and 'id="files-content" data-load-error' in failed.text and 'part=page' in failed.text
