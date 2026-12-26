"""A group page left open after the group was removed cannot bring it back (QA-046)."""

from test_weightroom import desk, sign_in  # noqa: F401  (the first sets a check up)


def test_saving_a_removed_group_from_a_stale_page_is_refused_and_does_not_recreate_it(desk):
    browser, _, users = desk
    sign_in(browser, 'jordan')
    browser.post('/api/v1/groups', json={'name': 'qa-stale'})
    assert browser.get('/groups/qa-stale').status_code == 200  # the page another tab keeps open
    removed = browser.post('/api/v1/groups/qa-stale', json={'do': 'remove'})
    assert removed.json()['said'] == 'Removed qa-stale.' and browser.get('/groups/qa-stale').status_code == 404
    stale = browser.post('/api/v1/groups/qa-stale', json={'do': 'save', 'priority': 'high', 'max_sensitivity': 'normal'})
    assert stale.status_code == 404 and 'it was removed, so nothing was saved' in stale.json()['error']['message']
    assert users.groups.get('qa-stale') is None
    # Only the whole page is saved now; a part of it is refused before anything is sent.
    assert browser.post('/api/v1/groups/qa-stale', json={'do': 'limits', 'priority': 'high'}).status_code == 400
    assert users.groups.get('qa-stale') is None


def test_the_api_replaces_only_a_group_that_exists_when_asked_to(desk):
    browser, _, users = desk
    sign_in(browser, 'jordan')
    browser.post('/api/v1/groups', json={'name': 'qa-kept'})
    users.groups.remove('qa-kept')
    browser.post('/api/v1/groups', json={'name': 'qa-kept'})
    saved = browser.post('/api/v1/groups/qa-kept', json={'do': 'save', 'priority': 'low', 'max_sensitivity': 'normal'})
    assert saved.json()['said'] == 'Saved.' and users.groups.stored('qa-kept')['priority'] == 'low'
