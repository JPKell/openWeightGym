"""Live documentation search stays current, scoped and separate from code references (`/api/v1/docs`)."""

import re

from test_weightroom import desk, sign_in  # noqa: F401
from weightroom import docs_views, system_docs
from weightroom.navigation import navigation


def test_docs_navigation_keeps_home_guides_and_code_separate():
    admin = navigation('/docs/code/loadcoach', ['manage-settings'], False)
    assert admin['section'] == 'Docs' and admin['active'] == '/docs/code/loadcoach'
    assert admin['links'][0] == ('Documentation', '/docs')
    assert ('Code references', '/docs/code') in admin['links']
    assert admin['children']['/docs/code'][0] == ('Models', '/docs/code/models')
    assert navigation('/docs', ['manage-settings'], False)['children'] == {}
    public = navigation('/docs', [], False)
    assert public['links'] == [('Documentation', '/docs'), ('Getting started', '/docs/getting-started'), ('Web app', '/docs/web-app')]


def article(server, address, **params):
    """The rendered article of a documentation page (`/docs/…?module=…`), read as the React page reads it, through
    any redirect of a moved address."""
    from urllib.parse import parse_qsl, urlsplit
    for _ in range(3):
        parts = urlsplit(address)
        response = server.get('/api/v1' + parts.path, params={**dict(parse_qsl(parts.query)), **params})
        assert response.status_code == 200, (address, response.text)
        if 'redirect' not in response.json():
            return response.json()['article_html']
        address, params = response.json()['redirect'], {}
    raise AssertionError('redirect loop: ' + address)


def found(server, **params):
    """The addresses a documentation search finds."""
    response = server.get('/api/v1/docs', params=params)
    assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
    return [one['url'] for one in response.json()['results']]


def test_settings_policy_guide_is_rendered_searchable_and_permission_scoped(desk):
    server, _, _ = desk
    sign_in(server, 'jordan')
    address = '/docs/operations/settings-policy'
    assert server.get(address).status_code in (200, 503)  # the React app, or its missing build
    shown = article(server, address)
    for heading in ('Settings catalogue and restarts', 'Sign-in policy', 'Notification delivery',
                    'Download credentials and concurrency', 'Site-managed remote MCP servers'):
        assert heading in shown
    assert address in found(server, q='remote MCP', scope='operations')
    sign_in(server, 'pat')
    assert server.get(address).status_code == 403
    refused = server.get('/api/v1' + address)
    assert refused.status_code == 403 and refused.json()['error']['code'] == 'forbidden'
    assert address not in found(server, q='remote MCP')


def test_docs_home_and_search_are_permission_scoped_even_after_admin_search(desk):
    server, _, _ = desk
    sign_in(server, 'jordan')
    home = server.get('/api/v1/docs').json()
    assert home['can'] == {'ask': True, 'gaps': True, 'system': True} and home['article_html'] == ''
    assert 'Code references' in [one['title'] for one in home['sections']]
    assert any(one['slug'] == 'operations' for one in home['sections']) and home['page_guides']
    assert home['page_count'] == sum(1 + len(one['topics']) for one in home['sections'])
    assert '/docs/data/backups' in found(server, q='recipients.txt')
    sign_in(server, 'pat')
    for params in ({}, {'q': 'recipients.txt'}, {'scope': 'code'}):
        response = server.get('/api/v1/docs', params=params)
        assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
        text = response.text
        assert 'Code references' not in text
        assert '/docs/data/backups' not in text
        assert '/docs/operations/installation' not in text
    assert server.get('/api/v1/docs', params={'scope': 'code'}).json()['searching'] is False  # a hidden section is no scope
    assert '/docs/web-app/chat' in found(server, q='Shift+Enter')
    for address in ('/docs/code', '/docs/code/loadcoach', '/docs/api/source', '/docs/api', '/docs/system'):
        assert server.get(address).status_code == 403
        assert server.get('/api/v1' + address).status_code == 403


def test_code_references_are_separate_and_legacy_source_urls_keep_modules(desk):
    server, _, _ = desk
    sign_in(server, 'jordan')
    guide = article(server, '/docs/modules/loadcoach')
    assert 'aria-label="Source modules"' not in guide
    assert 'href="/docs/code/loadcoach"' in guide
    code = article(server, '/docs/code/loadcoach', module='loadcoach/users.py')
    assert 'Users.sign_in' in code and 'aria-label="Source modules"' in code
    for old, new in (('/docs/modules/loadcoach', '/docs/code/loadcoach'), ('/docs/system/accounts', '/docs/code/accounts'), ('/docs/api/source', '/docs/code/api')):
        response = server.get(old + '?module=loadcoach/users.py', follow_redirects=False)
        assert response.status_code == 308
        assert response.headers['location'] == new + '?module=loadcoach/users.py'
        assert server.get('/api/v1' + old, params={'module': 'loadcoach/users.py'}).json() == {'redirect': new + '?module=loadcoach%2Fusers.py'}
    assert server.get('/docs/code/accounts?module=../../.env').status_code in (200, 503)  # the page; its data refuses
    assert server.get('/api/v1/docs/code/accounts', params={'module': '../../.env'}).status_code == 404
    assert 'id="system-map"' in article(server, '/docs/system')


def test_search_scopes_empty_escaping_and_result_shape(desk):
    server, _, _ = desk
    sign_in(server, 'jordan')
    shown = server.get('/api/v1/docs', params={'q': 'Shift+Enter', 'scope': 'web-app'}).json()
    assert shown['searching'] and shown['q'] == 'Shift+Enter' and shown['scope'] == 'web-app'
    result = next(one for one in shown['results'] if one['url'] == '/docs/web-app/chat')
    assert result.keys() == {'url', 'title', 'summary', 'category', 'excerpt'} and result['category'] == 'Web app'
    assert found(server, q='Shift+Enter', scope='data') == []
    code = server.get('/api/v1/docs', params={'q': 'loadcoach', 'scope': 'code'}).json()['results']
    assert code and {one['category'] for one in code} == {'Code references'}
    unsafe = server.get('/api/v1/docs', params={'q': '<img src=x onerror=alert(1)>'})
    assert unsafe.status_code == 200 and unsafe.json()['q'] == '<img src=x onerror=alert(1)>'  # the page draws it as text
    assert server.get('/api/v1/docs/no-such-section').status_code == 404
    assert server.get('/api/v1/docs/web-app/no-such-topic').json()['error']['code'] == 'not_found'


def test_article_neighbours_and_contents(desk):
    server, _, _ = desk
    sign_in(server, 'pat')
    page = server.get('/api/v1/docs/web-app/chat').json()
    assert page['section']['slug'] == 'web-app' and page['topic']['url'] == '/docs/web-app/chat'
    assert {'id': 'chat-options', 'label': 'Options and keys'} in page['contents']
    siblings = [page['section']['url'], *(one['url'] for one in page['section']['topics'])]
    index = siblings.index('/docs/web-app/chat')
    assert page['previous']['url'] == siblings[index - 1]
    assert (page['following'] or {}).get('url') == (siblings[index + 1] if index + 1 < len(siblings) else None)
    overview = server.get('/api/v1/docs/web-app').json()
    assert overview['topic'] is None and overview['previous'] is None and overview['following']['url'] == siblings[1]


def test_search_invalidates_on_document_edit_and_reports_a_read_failure(desk, monkeypatch, tmp_path):
    server, _, _ = desk
    sign_in(server, 'pat')
    original_written = system_docs.written
    token = tmp_path / 'revision.txt'
    token.write_text('one')
    monkeypatch.setattr(docs_views, 'revision', lambda sections: token.read_text())
    assert found(server, q='revisionneedle') == []
    def changed(topic, **kwargs):
        if topic['slug'] == 'chat':
            return {'contents': [], 'overview': 'revisionneedle', 'sections': []}
        return original_written(topic, **kwargs)
    monkeypatch.setattr(system_docs, 'written', changed)
    token.write_text('two')
    assert '/docs/web-app/chat' in found(server, q='revisionneedle')
    def unavailable(topic, **kwargs):
        raise OSError('unavailable')
    monkeypatch.setattr(system_docs, 'written', unavailable)
    token.write_text('three')
    failure = server.get('/api/v1/docs', params={'q': 'revisionneedle'})
    assert failure.status_code == 200 and 'temporarily unavailable' in failure.json()['search_error']
    assert failure.headers['cache-control'] == 'no-store'
    reading = server.get('/api/v1/docs/web-app/chat')
    assert reading.status_code == 503 and reading.json()['error']['code'] == 'dependency_unavailable'


def test_all_pre_discovery_documentation_addresses_remain_reachable(desk):
    import json
    from pathlib import Path
    server, _, _ = desk
    sign_in(server, 'jordan')
    for address in json.loads(Path(__file__).with_name('docs_legacy_urls.json').read_text()):
        response = server.get(address)
        assert response.status_code in (200, 503), address  # the React app, or its missing build
        reached = server.get('/api/v1' + response.url.path, params=dict(response.url.params))
        assert reached.status_code == 200 and 'redirect' not in reached.json(), address
