"""My account's preference pages for the React console: their data, saves, notices and export."""

import json
import time
from urllib.parse import quote, urlencode
from zoneinfo import available_timezones

from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from loadcoach.preferences import DEFAULTS
from loadcoach.setting_catalog import entries as setting_entries

FIELDS = {
    'appearance': ('show_telemetry', 'text_size', 'motion'),
    'workspace': ('start_page', 'chat_model', 'timezone', 'date_format', 'clock'),
    'privacy': ('alert_security', 'alert_spending', 'alert_jobs'),
    'notifications': tuple(entry.name for entry in setting_entries('account') if entry.kind!='secret'),
}


def chat_models(person):
    """Match the chat composer's permitted text models and role strengths."""
    details = person.me.get('chat', {}).get('models', {})
    models = [name for name in person.me.get('models', []) if not any(
        details.get(name, {}).get(kind) for kind in ('video_generation', 'image_generation', 'audio', 'classifier', 'rerank', 'embedding'))
        and details.get(name, {}).get('chat', True)]
    return models + [role + strength for role in person.me.get('roles', []) for strength in ('', ':best', ':available', ':fast')]


def device_name(agent):
    """Recognizable coarse device labels; legacy sessions keep an honest fallback."""
    browser = next((label for token, label in [('Edg/', 'Edge'), ('Firefox/', 'Firefox'), ('Chrome/', 'Chrome'),
                                              ('Safari/', 'Safari')] if token in agent), 'Browser or application')
    system = next((label for token, label in [('Android', 'Android'), ('iPhone', 'iPhone'), ('iPad', 'iPad'),
                                              ('Windows', 'Windows'), ('Macintosh', 'macOS'), ('Linux', 'Linux')]
                   if token in agent), '')
    return browser + (' · ' + system if system else '')


def workflow_notices(data, choices, identity, clearance, workflows):
    """Share owner-scoped workflow notices between the account desk and delivery worker."""
    if choices.get('alert_jobs'):
        rows = workflows.store.db.execute("SELECT id,title,state,updated,level FROM workflows WHERE owner=? "
                                          "AND state IN ('completed','review_research','review_draft','failed_research','failed_draft') "
                                          "AND updated>=? ORDER BY updated DESC LIMIT 25",
                                          (identity, data['since'])).fetchall()
        for identifier, title, state, updated, level in rows:
            if workflows.knowledge.permitted(clearance, level):
                label = {'completed':'Completed', 'review_research':'Research ready for review', 'review_draft':'Draft ready for review',
                         'failed_research':'Research failed', 'failed_draft':'Draft failed'}[state]
                data['items'].append(dict(id='workflow-' + identifier, title=title + ' · ' + label, at=updated,
                                          category='Work', href='/workflows/' + quote(identifier, safe=''),
                                          unread=updated > choices.get('notices_read_at', 0)))
    data['items'].sort(key=lambda item: item['at'] or time.time(), reverse=True)
    data['items'] = data['items'][:50]
    data['unread'] = sum(item['unread'] for item in data['items'])
    return data


def routes(for_people, for_api, ask, go, platform, workflows, *, notifications=None, notification_note=None, typed=None):
    """My account's preference pages for the React console (`/api/v1/account/{page}`), its notices and export."""
    from loadcoach import suite_errors
    from weightroom import settings_views
    no_store = {'cache-control': 'private, no-store'}

    def destinations(person):
        """The pages one may open after sign-in, with a stored one that is now disabled kept and marked."""
        rows = [{'value': path, 'label': label} for path, label in [('/status', 'Status'), ('/chat', 'Text chat'),
                ('/requests', 'My model requests')] if platform().path_enabled(path)]
        stored = person.me.get('choices', {}).get('start_page', '/status')
        if stored not in {row['value'] for row in rows}:
            rows.append({'value': stored, 'label': stored + ' · currently unavailable'})
        return rows

    async def page_api(request, person):
        """`GET /api/v1/account/{page}` (`appearance`, `workspace` or `privacy`): the account's `choices` and what the
        page offers. Workspace adds `destinations`, `models` (chat models and roles), `zones` and, with Civitai and
        `manage-models`, `image_preferences`; Alerts & privacy adds `notification_settings`, `credentials`,
        `deliveries`, `notices` (or `notices_error`) and `retention_days`."""
        section = request.path_params['page']
        if section not in ('appearance', 'workspace', 'privacy'):
            return suite_errors.error_response(404, 'not_found', 'No such account page.')
        choices = {key: value for key, value in {**DEFAULTS, **person.me.get('choices', {})}.items() if key != 'notices_read_at'}
        body = {'choices': choices}
        if section == 'workspace':
            body.update(zones=sorted(available_timezones()), models=chat_models(person), destinations=destinations(person))
            if platform().path_enabled('/civitai') and 'manage-models' in person.can:
                preferences = await ask('GET', '/mirrorwall/preferences', person.key)
                body['image_preferences'] = preferences.json() if preferences.is_success else None
        elif section == 'privacy':
            if notifications is not None:
                from weightroom.notification_views import context as notification_context
                found = notification_context(notifications, 'account', person.me.get('identity', ''), person.me.get('choices', {}),
                                             'manage-settings' in person.can)
                described = {entry.name: entry for entry in setting_entries('account')}
                body.update(notification_settings=[{'name': row['name'], 'label': described[row['name']].label, 'kind': described[row['name']].kind,
                                                    'value': row['value'], 'disabled': row['disabled']} for row in found['notification_settings']],
                            credentials=settings_views.credentials_view(found['notification_credentials'], found['notification_key_status']),
                            deliveries=settings_views.deliveries_view(found['notification_deliveries']))
            answer = await feed(request, person)
            if answer.status_code == 200:
                notices = json.loads(answer.body)
                body['notices'] = [{**item, 'at': settings_views.instant(item.get('at'))} for item in notices['items']]
                body['retention_days'] = notices.get('retention_days')
            else:
                body.update(notices=[], notices_error='Your notices are temporarily unavailable. Retry shortly.')
        return JSONResponse(body, headers=no_store)

    async def save_api(request, person):
        """`POST /api/v1/account/preferences/{section}` `{"values": {name: value}}`: save one section's preferences
        (`appearance`, `workspace`, `privacy` or `notifications`); a name left out keeps its default. A disabled
        starting page or a chat model this account may not use is 422."""
        section = request.path_params['section']
        if section not in FIELDS:
            return suite_errors.error_response(404, 'not_found', 'Unknown preference section.')
        if section == 'notifications' and not person.me.get('identity'):
            return suite_errors.error_response(422, 'validation_failed', 'Sign in to an account before configuring delivery.')
        try:
            values = (await request.json()).get('values', {})
            if not isinstance(values, dict):
                raise ValueError
        except (ValueError, AttributeError):
            return suite_errors.error_response(400, 'bad_request', 'Send the preferences as JSON.')
        chosen = {key: (values.get(key) is True if type(DEFAULTS[key]) is bool else str(values.get(key, DEFAULTS[key])))
                  for key in FIELDS[section]}
        stored = person.me.get('choices', {})
        if chosen.get('start_page') and not platform().path_enabled(chosen['start_page']):
            if chosen['start_page'] != stored.get('start_page'):
                return suite_errors.error_response(422, 'validation_failed', 'That starting page is disabled.')
            chosen.pop('start_page')
        if chosen.get('chat_model') and chosen['chat_model'] not in chat_models(person):
            if chosen['chat_model'] != stored.get('chat_model'):
                return suite_errors.error_response(422, 'validation_failed', 'Choose a model or role available to your account.')
            chosen.pop('chat_model')  # an unavailable stored default is kept without granting access to it
        answer = await ask('POST', '/loadcoach/me', person.key, json=chosen)
        if answer.status_code != 200:
            return suite_errors.relayed(answer, 'Your preferences could not be saved. Try again.')
        return JSONResponse({'said': 'Preferences saved.'}, headers=no_store)

    async def images_api(request, person):
        """`POST /api/v1/account/images` `{"adult_previews": bool}`: the Civitai preview opt-in, through the image policy."""
        if not platform().path_enabled('/civitai') or 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Civitai settings are unavailable to your account.')
        try:
            adult = (await request.json()).get('adult_previews') is True
        except (ValueError, AttributeError):
            return suite_errors.error_response(400, 'bad_request', 'Send the choice as JSON.')
        answer = await ask('POST', '/mirrorwall/preferences', person.key, json={'adult_previews': adult})
        if not answer.is_success:
            return suite_errors.relayed(answer, 'Preview preferences could not be saved. Try again.')
        return JSONResponse({'said': 'Preview preferences saved.', 'image_preferences': answer.json()}, headers=no_store)

    async def feed(request, person):
        """Read and present the caller's current authorized notices."""
        answer = await ask('GET', '/loadcoach/account-notices', person.key)
        if not answer.is_success:
            return JSONResponse({'error': {'message': 'Notices are unavailable.'}}, status_code=503)
        data = answer.json()
        choices = person.me.get('choices', DEFAULTS)
        workflow_notices(data,choices,person.me.get('identity',person.name),person.me,workflows)
        return JSONResponse(data, headers={'cache-control': 'private, no-store'})

    async def read_api(request, person):
        """`POST /api/v1/account/notices/read`: mark every notice up to now as read."""
        answer = await ask('POST', '/loadcoach/me', person.key, json={'notices_read_at': time.time()})
        if not answer.is_success:
            return suite_errors.error_response(503, 'dependency_unavailable', 'Could not mark notices as read. Retry shortly.')
        return JSONResponse({'said': 'Notices marked as read.'}, headers=no_store)

    async def export(request, person):
        """Export account and audio preferences without credentials."""
        audio = await ask('GET', '/soundroom/preferences', person.key)
        if not audio.is_success:
            return Response('Audio preferences could not be exported. Retry shortly.', status_code=503)
        return JSONResponse({'version': 1, 'preferences': {key: value for key, value in person.me.get('choices', {}).items()
                                                          if key in DEFAULTS and key != 'notices_read_at'},
                             'audio': audio.json()}, headers={'content-disposition': 'attachment; filename="my-preferences.json"',
                                                             'cache-control': 'private, no-store'})

    extra = []
    if notifications is not None:
        from weightroom.notification_views import routes as notification_routes
        async def notify_render(request, person, said, failed):
            """Send delivery feedback back to Alerts & privacy, with the credential it names."""
            refused = getattr(request.state, 'notification_refused', '')
            return go('/account/privacy?' + urlencode({'said': said, **({'failed': '1'} if failed else {}), **({'refused': refused} if refused else {})}))
        extra = notification_routes('/account/notifications',for_people,typed,go,notifications,notify_render,notification_note,personal=True)
    return extra + [
        Route('/api/v1/account/preferences/{section}', for_api(save_api), methods=['POST']),
        Route('/api/v1/account/images', for_api(images_api), methods=['POST']),
        Route('/api/v1/account/notices/read', for_api(read_api), methods=['POST']),
        Route('/api/v1/account/{page}', for_api(page_api)),
        Route('/account/notices', for_people(feed)),
        Route('/account/preferences.json', for_people(export)),
    ]
