"""Real workspace controls and result states in wide and narrow browsers."""

import ast
import json

import pytest

from test_weightroom import desk, sign_in  # noqa: F401
from test_console_browser import browser_context, playwright


@pytest.mark.parametrize('width', [1440, 390])
def test_classifier_builder_comparison_drafts_exports_and_errors(desk, width):
    server, _, _ = desk
    sign_in(server, 'jordan')
    calls, failures = [], []
    def mock(route):
        action = route.request.url.rsplit('/', 1)[-1]
        if action == 'models':
            return route.fulfill(json={'models': [{'id': name, 'capabilities': {'classifier': 'kev', 'limits': {'choices': 255}}} for name in ('first', 'second')],
                                      'nodes': [{'name': 'compute', 'cards': [{'card': 'GPU0'}]}], 'manage': True, 'downloads': True,
                                      'api_base': 'http://console.test:8442', 'uncalibrated': 'Probabilities are uncalibrated.'})
        body = json.loads(route.request.post_data)
        calls.append(body)
        if failures:
            return route.fulfill(status=failures.pop(), json={'error': {'code': 'bad_request', 'message': 'Classifier request was refused.'}})
        answers = {}
        for key, q in body['questions'].items():
            if q['type'] == 'noul':
                answers[key] = {'type': 'noul', 'noul': .8 if body['model'] == 'first' else .2}
            elif q['type'] == 'choice':
                keys = list(q['criteria'])
                answers[key] = {'type': 'choice', 'choice': keys[0], 'probabilities': dict(zip(keys, [.8] + [.2 / (len(keys)-1)]*(len(keys)-1))), 'confidence': .7}
            else:
                answers[key] = {'type': 'score', 'score': 1.2, 'legend': dict(enumerate(q['criteria'])),
                                'probabilities': {'0': .2, '1': .4, '2': .4}, 'confidence': .4}
        route.fulfill(json={'model': body['model'], 'answers': answers, 'usage': {'input_tokens': 125, 'output_tokens': 0}})
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({'width': width, 'height': 1000})
        page.route('**/api/v1/chat/classifier/*', mock)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        assert page.goto('http://console.test/chat/classifier').status == 200
        playwright.expect(page.locator('#classifier-model option')).to_have_count(2)
        page.locator('#classifier-compare').select_option('second')
        page.locator('[data-run]').click()
        playwright.expect(page.locator('[data-result]')).to_have_count(4)
        playwright.expect(page.locator('[data-disagreement]')).to_have_count(2)
        assert len(calls) == 2
        page.locator('#classifier-state').fill('Private draft for the first model')
        page.locator('#classifier-model').select_option('second')
        page.locator('#classifier-state').fill('Draft on second')
        page.locator('#classifier-model').select_option('first')
        playwright.expect(page.locator('#classifier-state')).to_have_value('Private draft for the first model')
        page.locator('#classifier-starter').select_option('urgency')
        page.locator('[data-load-starter]').click()
        playwright.expect(page.locator('[data-criterion]')).to_have_count(5)
        page.locator('#classifier-compare').select_option([])
        page.locator('[data-question-id]').first.fill('q' * 128)  # the longest accepted ID wraps in its card (QA-100)
        page.locator('[data-run]').click()
        playwright.expect(page.locator('[data-results]')).to_contain_text('Expected level')
        assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
        page.get_by_text('Developer drawer', exact=True).click()
        for kind in ('python', 'openai'):
            page.locator('#classifier-code').select_option(kind)
            ast.parse(page.locator('#classifier-developer').text_content())
        page.get_by_text('History in this tab', exact=True).click()
        with page.expect_download() as download:
            page.locator('[data-export=json]').click()
        assert download.value.suggested_filename.endswith('.json')
        failures.append(400)
        page.locator('[data-run]').click()
        playwright.expect(page.locator('[data-classifier-error]')).to_contain_text('Classifier request was refused.')
        assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
        assert errors == []
        browser.close()


def test_classifier_empty_unavailable_and_disabled(desk):
    server, _, _ = desk
    sign_in(server, 'jordan')
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.goto('http://console.test/chat/classifier')
        playwright.expect(page.locator('[data-classifier-empty]')).to_be_visible()
        playwright.expect(page.locator('[data-run]')).to_be_disabled()
        page.route('**/api/v1/chat/classifier/models', lambda route: route.fulfill(status=503, json={'error': {'code': 'dependency_unavailable', 'message': 'Service unavailable'}}))
        page.reload()
        # A dependency that is down is asked again three times (the console's waking-up retry) before it is reported.
        playwright.expect(page.locator('[data-classifier-error]')).to_contain_text('Service unavailable', timeout=30000)
        browser.close()
    saved = server.post('/settings/weightroom', data={'value-allow_classifiers': 'false'})
    assert saved.status_code == 200
    assert server.get('/chat/classifier').status_code == 403
    assert server.get('/api/v1/chat/classifier/models').status_code == 403


def test_request_json_follows_question_edits_before_any_run(desk):
    """The draft request shows the questions as they are edited, added and removed (QA-101)."""
    server, _, _ = desk
    sign_in(server, 'jordan')
    def mock(route):
        route.fulfill(json={'models': [{'id': 'first', 'capabilities': {'classifier': 'kev', 'limits': {'choices': 255}}}],
                            'nodes': [{'name': 'compute', 'cards': [{'card': 'GPU0'}]}], 'manage': True, 'downloads': True,
                                      'api_base': 'http://console.test:8442', 'uncalibrated': 'Probabilities are uncalibrated.'})
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.route('**/api/v1/chat/classifier/*', mock)
        page.goto('http://console.test/chat/classifier')
        playwright.expect(page.locator('#classifier-model option')).to_have_count(1)
        page.locator('#classifier-starter').select_option('urgency')
        page.locator('[data-load-starter]').click()
        page.get_by_text('Developer drawer', exact=True).click()
        page.locator('#classifier-code').select_option('request')
        drafted = lambda: json.loads(page.locator('#classifier-developer').text_content())['questions']
        page.locator('[data-question-id]').first.fill('qa-current-id')
        page.locator('[data-instructions]').first.fill('Rate how urgent this is.')
        page.locator('[data-instructions]').first.blur()
        assert list(drafted()) == ['qa-current-id'] and drafted()['qa-current-id']['instructions'] == 'Rate how urgent this is.'
        page.locator('[data-add-question]').click()
        assert list(drafted()) == ['qa-current-id', 'question_2']
        browser.close()
