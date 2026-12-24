"""Text chat (the React page): its rail, options, composer and following an answer, without a model or GPU.

The browser checks need the built page (`web/dist`, made by `make web` or `npx vite build`) and are skipped without it."""

import json
import shutil

import pytest

from loadcoach.models import Models
from plugin_helpers import SOURCE
from weightroom.chat_store import Conversations
from test_console_browser import browser_context, playwright
from test_weightroom import desk, sign_in  # noqa: F401
from weightroom import web_console

built = pytest.mark.skipif(not (web_console.WEB_DIR / 'index.html').exists(), reason='the React console is not built (make web)')


def history(desk, tmp_path):
    server, _, users = desk
    registry = server.app.state.plugins
    shutil.copytree(SOURCE / 'hermes', registry.root / 'hermes', ignore=shutil.ignore_patterns('__pycache__', 'settings.json', '.settings.lock'))
    registry.save_instance('hermes', 'offline', 'http://127.0.0.1:1', {}, enabled=True)
    registry.enable('hermes', True)
    registry.inventory('hermes', 'offline', [{'id': 'gandalf'}])
    registry.model('hermes', 'offline', 'gandalf', 'hermes:gandalf', True)
    users.change('jordan', own={'add': ['front-voice']})
    models = Models(str(tmp_path / 'loadcoach.db'))
    for name in ('small', 'second'):
        models.put(name, {'flags': {'model': str(tmp_path / (name + '.gguf'))}})
    store = Conversations(str(tmp_path / 'data' / 'chat.db'))
    owner = users.by_name('jordan').identity
    numbers = []
    for index in range(24):
        number = store.start(owner, f'Conversation {index:02}', system='Be clear.', sampling={'temperature': .5})
        store.say(number, 'user', 'An earlier question')
        store.say(number, 'assistant', '\n\n'.join(['A long paragraph for scrolling. ' * 8] * 12), model='small', finish='stop')
        numbers.append(number)
    return store, numbers


def test_chat_api_saves_options_and_keeps_each_conversation_to_its_owner(desk, tmp_path):
    server, _, _ = desk
    store, numbers = history(desk, tmp_path)
    ref = numbers[-1]
    owner = desk[2].by_name('jordan').identity
    sign_in(server, 'jordan')
    listed = server.get('/api/v1/chat').json()
    assert listed['conversations'][0]['id'] == str(ref) and len(listed['conversations']) == 24
    assert {'id': 'hermes:gandalf', 'plugin': True} in listed['models'] and {'id': 'small', 'plugin': False} in listed['models']
    assert server.get(f'/api/v1/chat/{ref}').status_code == 200  # read once: the service gives each message's model its stable id
    before = store.get(ref, owner)['messages']
    saved = server.post(f'/api/v1/chat/{ref}', json={'system': 'Use short sentences.', 'sampling': {'temperature': 2}, 'thinking': True})
    assert saved.status_code == 200 and saved.json()['system'] == 'Use short sentences.'
    assert store.get(ref, owner)['sampling'] == {'temperature': 2} and store.get(ref, owner)['messages'] == before
    invalid = server.post(f'/api/v1/chat/{ref}', json={'sampling': {'temperature': 2.01}})
    assert invalid.status_code == 422 and '0 to 2' in invalid.json()['error']['message']
    assert store.get(ref, owner)['system'] == 'Use short sentences.'
    unknown = server.post(f'/api/v1/chat/{ref}', json={'owner': 'pat'})
    assert unknown.status_code == 422
    renamed = server.post(f'/api/v1/chat/{ref}', json={'title': 'New title'})
    assert renamed.status_code == 200 and renamed.json()['title'] == 'New title'
    sign_in(server, 'pat')
    for method, path, body in [('POST', '', {'system': 'tampered'}), ('POST', '', {'title': 'tampered'}), ('DELETE', '', None),
                               ('POST', '/messages', {'do': 'say', 'content': 'hi', 'model': 'small'}), ('POST', '/stop', {}), ('GET', '/stream', None)]:
        result = server.request(method, f'/api/v1/chat/{ref}{path}', **({'json': body} if body is not None else {}))
        assert result.status_code == 404 and result.json()['error']['code'] == 'not_found', (method, path)
    assert store.get(ref, owner)['title'] == 'New title'
    sign_in(server, 'jordan')
    deleted = server.delete(f'/api/v1/chat/{ref}')
    assert deleted.status_code == 200 and store.get(ref, owner) is None
    assert store.get(numbers[0], owner) is not None
    elsewhere = server.post(f'/api/v1/chat/{numbers[0]}', json={'title': 'x'}, headers={'origin': 'http://evil.example'})
    assert elsewhere.status_code == 403 and store.get(numbers[0], owner)['title'] == 'Conversation 00'


def no_stream(page):
    """Nothing is on its way in these conversations; a stand-in keeps the page from opening real streams."""
    page.add_init_script("""window.streams = [];
    window.EventSource = class { constructor(url) { this.url = url; this.readyState = 1; window.streams.push(this); }
      addEventListener(name, listener) { this['on' + name] = listener; } close() { this.readyState = 2; } };""")


def rail_of(page, width):
    """The conversation rail: beside the conversation on a wide screen, in the Conversations drawer on a narrow one."""
    if width < 1280:
        page.get_by_role('button', name='Conversations', exact=True).click()
        return page.get_by_role('dialog')
    return page.locator('aside[aria-label="Conversation controls"]')


@built
@pytest.mark.parametrize('width', [1440, 390])
def test_chat_heading_rename_saves_cancels_and_syncs_with_the_rail(desk, tmp_path, width):
    server, _, users = desk
    store, numbers = history(desk, tmp_path)
    ref = numbers[-1]
    owner = users.by_name('jordan').identity
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        def refuse(route, path):
            if route.request.method == 'POST' and json.loads(route.request.post_data or '{}').get('title') == 'Retry this name':
                route.fulfill(status=503, content_type='application/json', body='{"error":{"code":"dependency_unavailable","message":"Please try again."}}')
                return True
            return False
        browser, page = browser_context(engine, server, capture=refuse)
        no_stream(page)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.set_viewport_size({'width': width, 'height': 1000})
        page.goto(f'http://console.test/chat/{ref}')
        heading = page.locator('[data-conversation-heading]')
        playwright.expect(heading).to_be_visible()
        before = store.get(ref, owner)
        field = page.locator('#chat-main [data-chat-rename] [name=title]')
        heading.dblclick()
        playwright.expect(field).to_be_focused()
        playwright.expect(field).to_have_value(before['title'])
        assert field.evaluate('el => el.selectionEnd - el.selectionStart') == len(before['title'])
        field.fill('Discard this name')
        field.press('Escape')
        playwright.expect(field).to_have_count(0)
        playwright.expect(heading).to_be_focused()
        assert store.get(ref, owner)['title'] == before['title']
        heading.press('F2')
        playwright.expect(field).to_have_value(before['title'])
        field.fill('Retry this name')
        field.press('Enter')
        playwright.expect(page.locator('#chat-main [data-chat-rename-error]')).to_have_text('Please try again.')
        playwright.expect(field).to_have_value('Retry this name')
        title = '<b>My renamed chat</b> & notes'
        field.fill(title)
        field.press('Enter')
        playwright.expect(heading).to_have_text(title)
        playwright.expect(heading.locator('b')).to_have_count(0)
        playwright.expect(page).to_have_title(title + ' · openWeightGym')
        assert store.get(ref, owner)['title'] == title and store.get(ref, owner)['messages'] == before['messages']
        heading.press('Enter')
        field.fill('A' * 120)
        page.locator('#chat-main').get_by_role('button', name='Save conversation name').click()
        playwright.expect(heading).to_have_text('A' * 120)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        rail = rail_of(page, width)
        row = rail.locator(f'[data-conversation="{ref}"]')
        playwright.expect(row.locator('[data-chat-title]')).to_have_text('A' * 120)
        row.locator('[data-chat-title]').dblclick()
        row.locator('[name=title]').fill('Renamed from the rail')
        row.get_by_role('button', name='Save conversation name').click()
        playwright.expect(row.locator('[data-chat-title]')).to_be_focused()
        if width < 1280:
            page.keyboard.press('Escape')
        playwright.expect(heading).to_have_text('Renamed from the rail')
        playwright.expect(page).to_have_title('Renamed from the rail · openWeightGym')
        page.reload()
        playwright.expect(heading).to_have_text('Renamed from the rail')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors, errors
        browser.close()


@built
@pytest.mark.parametrize('width', [1440, 390])
def test_chat_delete_needs_two_clicks_and_recovers_after_a_failure(desk, tmp_path, width):
    server, _, users = desk
    store, numbers = history(desk, tmp_path)
    ref = numbers[-1]
    owner = users.by_name('jordan').identity
    sign_in(server, 'jordan')
    attempts = []
    with playwright.sync_playwright() as engine:
        def first_fails(route, path):
            if route.request.method != 'DELETE':
                return False
            attempts.append(path)
            if len(attempts) == 1:
                route.fulfill(status=503, content_type='application/json', body='{"error":{"code":"dependency_unavailable","message":"Please try again."}}')
                return True
            return False
        browser, page = browser_context(engine, server, capture=first_fails)
        no_stream(page)
        page.set_viewport_size({'width': width, 'height': 1000})
        page.goto(f'http://console.test/chat/{ref}')
        playwright.expect(page.locator('[data-conversation-heading]')).to_be_visible()
        rail = rail_of(page, width)
        original = f'Delete {store.get(ref, owner)["title"]}'
        button = rail.get_by_role('button', name=original, exact=True)
        page.clock.install()
        button.click()
        armed = rail.get_by_role('button', name='Del? ' + original, exact=True)
        playwright.expect(armed).to_have_text('Del?')
        assert not attempts and store.get(ref, owner) is not None
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        armed.press('Escape')
        if width < 1280:  # Escape also closes the drawer
            rail = rail_of(page, width)
            button = rail.get_by_role('button', name=original, exact=True)
            armed = rail.get_by_role('button', name='Del? ' + original, exact=True)
        playwright.expect(button).to_be_visible()
        playwright.expect(button.locator('svg')).to_have_count(1)
        button.press('Enter')
        playwright.expect(armed).to_be_visible()
        page.clock.run_for(10001)
        playwright.expect(button).to_be_visible()
        assert not attempts
        button.click()
        armed.click()
        playwright.expect(rail.locator('[data-sidebar-error]')).to_have_text('Please try again.')
        playwright.expect(button).to_be_enabled()
        assert len(attempts) == 1 and store.get(ref, owner) is not None
        button.click()
        playwright.expect(armed).to_be_visible()
        assert len(attempts) == 1
        armed.press('Enter')
        playwright.expect(page).to_have_url('http://console.test/chat')  # the open conversation went, so a new one is begun
        assert attempts == [f'/api/v1/chat/{ref}'] * 2
        assert store.get(ref, owner) is None and store.get(numbers[0], owner) is not None
        browser.close()


@built
@pytest.mark.loadcoach_config(unlogged=True)  # Temporary is offered only where policy allows it
def test_chat_options_models_layout_and_composer_in_chromium(desk, tmp_path):
    server, _, _ = desk
    store, numbers = history(desk, tmp_path)
    ref = numbers[-1]
    owner = desk[2].by_name('jordan').identity
    users = desk[2]
    users.change('jordan', own={'add': ['unlogged']})
    sign_in(server, 'jordan')
    submitted = []
    with playwright.sync_playwright() as engine:
        def keep_again(route, path):
            if route.request.method == 'POST' and path == f'/api/v1/chat/{ref}/messages':
                submitted.append(json.loads(route.request.post_data))
                route.fulfill(status=202, content_type='application/json', body=json.dumps({'id': str(ref)}))  # no answer is generated
                return True
            return False
        browser, page = browser_context(engine, server, capture=keep_again)
        no_stream(page)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(f'http://console.test/chat/{ref}')
        playwright.expect(page.locator('[data-conversation-heading]')).to_be_visible()
        rail = page.locator('aside[aria-label="Conversation controls"]')
        scroll = rail.locator('ul')
        for width in (1280, 1440, 1920):
            page.set_viewport_size({'width': width, 'height': 1000})
            bounds = page.evaluate("""() => {
              const chat = document.querySelector('#chat-main').getBoundingClientRect();
              const rail = document.querySelector('aside[aria-label="Conversation controls"]').getBoundingClientRect();
              return {railRight: rail.right, chatLeft: chat.left, chatWidth: chat.width};
            }""")
            assert bounds['railRight'] < bounds['chatLeft'] and bounds['chatWidth'] <= 800.5, bounds
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert scroll.evaluate('el => el.scrollHeight > el.clientHeight')  # the rail scrolls by itself, not the page
        assert rail.evaluate('el => el.getBoundingClientRect().bottom <= innerHeight')
        search = rail.get_by_role('searchbox', name='Find a conversation')
        search.fill('save')  # hidden rename buttons must not become search matches
        playwright.expect(rail.locator('[data-conversation]')).to_have_count(0)
        search.fill('Conversation 00')
        playwright.expect(rail.locator('[data-conversation]')).to_have_count(1)
        search.fill('')

        composer = page.get_by_role('form', name='Say more')
        composer.locator('[data-composer-options] > summary').click()
        temporary = composer.get_by_role('checkbox', name='Temporary')
        playwright.expect(temporary).to_be_disabled()  # a kept conversation stays kept
        picker = composer.get_by_role('combobox', name='Model')
        playwright.expect(picker).to_have_text('small')
        picker.click()
        page.get_by_role('option', name='second', exact=True).click()
        playwright.expect(picker).to_have_text('second')
        session = composer.get_by_label('Plugin conversation')
        playwright.expect(session).to_have_count(0)
        picker.click()
        page.get_by_role('option', name='hermes:gandalf · Plugin', exact=True).click()
        playwright.expect(session).to_be_visible()
        picker.click()
        page.get_by_role('option', name='second', exact=True).click()
        playwright.expect(session).to_have_count(0)
        composer.get_by_label('System prompt').fill('Persisted without sending a message.')
        composer.get_by_label('temperature 0–2').fill('1.25')
        composer.get_by_role('checkbox', name='Reasoning').click()
        playwright.expect(composer.locator('[data-options-status]')).to_have_text('Saved.')
        assert store.get(ref, owner)['system'] == 'Persisted without sending a message.'
        assert store.get(ref, owner)['sampling'] == {'temperature': 1.25} and store.get(ref, owner)['thinking'] is False

        # Ask again's Options edit the same draft, and open and close by themselves.
        again = page.locator('[data-retry-options]')
        playwright.expect(again.get_by_label('System prompt')).to_be_hidden()
        again.locator('[data-composer-options] > summary').click()
        playwright.expect(again.get_by_label('System prompt')).to_have_value('Persisted without sending a message.')
        playwright.expect(again.get_by_role('checkbox', name='Reasoning')).to_have_attribute('aria-checked', 'false')
        playwright.expect(again.get_by_role('combobox', name='Model')).to_have_text('second')
        again.get_by_label('System prompt').fill('Changed beside Ask again.')
        playwright.expect(composer.get_by_label('System prompt')).to_have_value('Changed beside Ask again.')
        again.get_by_role('button', name='Ask again', exact=True).click()
        for _ in range(50):
            if submitted:
                break
            page.wait_for_timeout(100)
        assert submitted == [{'do': 'again', 'model': 'second'}]
        assert store.get(ref, owner)['system'] == 'Changed beside Ask again.'  # saved before it was asked again

        page.reload()
        composer = page.get_by_role('form', name='Say more')
        playwright.expect(composer.get_by_role('combobox', name='Model')).to_have_text('second')  # remembered for this conversation in this browser
        composer.locator('[data-composer-options] > summary').click()
        playwright.expect(composer.get_by_label('System prompt')).to_have_value('Changed beside Ask again.')
        composer.locator('[data-composer-options] > summary').click()

        # A small scroll cannot hide the composer; scrolling back up to read can, and scrolling down brings it back.
        box = page.locator('[data-composer]')
        page.evaluate('scrollTo(0, document.body.scrollHeight)')
        page.wait_for_timeout(100)
        page.evaluate('scrollBy(0, -40)')
        page.wait_for_timeout(100)
        playwright.expect(box).not_to_have_attribute('inert', '')
        page.evaluate('scrollBy(0, -220)')
        playwright.expect(box).to_have_attribute('inert', '')
        page.evaluate('scrollBy(0, 40)')
        page.wait_for_timeout(100)
        playwright.expect(box).to_have_attribute('inert', '')
        page.evaluate('scrollBy(0, 220)')
        playwright.expect(box).not_to_have_attribute('inert', '')

        page.set_viewport_size({'width': 390, 'height': 844})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        playwright.expect(rail).to_be_hidden()
        drawer = rail_of(page, 390)
        drawer.locator(f'[data-conversation="{numbers[0]}"] [data-chat-title]').click()
        playwright.expect(page).to_have_url(f'http://console.test/chat/{numbers[0]}')
        playwright.expect(page.locator('[data-conversation-heading]')).to_have_text('Conversation 00')
        playwright.expect(page.get_by_role('dialog')).to_have_count(0)
        page.go_back()
        playwright.expect(page.locator('[data-conversation-heading]')).to_have_text(store.get(ref, owner)['title'])
        assert not errors, errors
        browser.close()


@built
def test_chat_follows_an_answer_only_while_the_reader_is_at_its_end(desk, tmp_path):
    server, _, _ = desk
    store, numbers = history(desk, tmp_path)
    ref = numbers[-1]
    sign_in(server, 'jordan')
    state = {'pending': True, 'refused': 0}
    with playwright.sync_playwright() as engine:
        def on_its_way(route, path):
            if path == f'/api/v1/chat/{ref}?peek=1' and not state['pending'] and not state['refused']:
                state['refused'] += 1  # the first read once it is kept fails: the finished answer must stay
                route.fulfill(status=503, content_type='application/json', body='{"error":{"code":"dependency_unavailable","message":"Retrying."}}')
                return True
            if path.split('?')[0] == f'/api/v1/chat/{ref}' and state['pending']:
                talk = server.get(path).json()
                talk['pending'] = {'state': 'in line'}
                route.fulfill(status=200, content_type='application/json', body=json.dumps(talk))
                return True
            return False
        browser, page = browser_context(engine, server, capture=on_its_way)
        no_stream(page)
        page.set_viewport_size({'width': 1440, 'height': 700})
        page.goto(f'http://console.test/chat/{ref}')
        playwright.expect(page.get_by_text('Waiting in line…')).to_be_visible()
        playwright.expect(page.get_by_role('button', name='Stop', exact=True)).to_be_visible()
        chat = f"window.streams.find(one => one.url === '/api/v1/chat/{ref}/stream')"
        page.wait_for_function(f'Boolean({chat})')  # the telemetry strip has a stream of its own
        # Near the end, as the page itself judges it: a notice that appears above can move the end a little.
        at_end = 'document.scrollingElement.scrollHeight - innerHeight - scrollY < 100'
        page.wait_for_function(at_end)  # a conversation opens at its latest words
        grown = lambda text: page.evaluate(f"text => {chat}.onmessage({{data: JSON.stringify({{state: 'answering', content: text}})}})", text)
        grown('A first step. ' * 40 + '\n\nA longer step. ' * 60)
        page.wait_for_function(at_end)  # followed while the reader is at the end, by far more than the margin
        page.evaluate('scrollBy(0, -600)')
        reading = page.evaluate('scrollY')
        grown('A first step. ' * 40 + '\n\nA longer step. ' * 60 + '\n\nMore. ' * 200)
        page.wait_for_timeout(150)
        assert abs(page.evaluate('scrollY') - reading) < 2  # someone who scrolled up to read is left where they are
        state['pending'] = False
        page.evaluate(f"{chat}.ondone()")
        playwright.expect(page.get_by_text('More.', exact=False).first).to_be_visible()  # still shown while the read is retried
        playwright.expect(page.get_by_role('form', name='Say more')).to_be_visible()
        playwright.expect(page.get_by_text('Waiting in line…')).to_have_count(0)
        assert state['refused'] == 1
        browser.close()
