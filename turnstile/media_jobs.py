"""App-visible retained media jobs over the console's batch-backed records."""

import asyncio
from datetime import datetime
from dataclasses import replace
import json
import time

from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route

from loadcoach.groups import limited
from loadcoach.observability import LABEL
from loadcoach.usage import ENDINGS, amount
from turnstile.accounts import address, key_of, signed_in
from turnstile.app_view import without_identity
from turnstile.extractions import PRIVATE
from weightroom.extraction import Problem
from turnstile import api


# Both media frontends keep their owners in the same logical store as the batch executor.
JOBS = """
    SELECT j.id,j.owner_id,j.model_name,j.created,b.status,b.ended,
           j.app_context,
           CASE WHEN b.endpoint LIKE '/v1/videos/%' THEN 'video' ELSE 'image' END AS kind
      FROM mirrorwall_jobs j JOIN batches b ON b.id=j.id WHERE j.owner_id=? AND j.deleted=0
    UNION ALL
    SELECT j.id,j.owner_id,j.model_name,j.created,b.status,b.ended,j.app_context,'audio' AS kind
      FROM soundroom_jobs j JOIN batches b ON b.id=j.id WHERE j.owner_id=? AND j.deleted=0
"""

ACTIVE = frozenset({'validating', 'in_progress', 'finalizing', 'paused', 'cancelling'})
BACKGROUND_FIELDS = tuple(api.Background.model_fields)  # in order: `background` first


def app_context(request, user, body, users, sso, *, background=True):
    """Validate server-owned attribution and take context out of engine fields."""
    if background and not user.identity:
        raise Problem('Sign in to submit a background media job.', 401, 'invalid_api_key')
    if background and request.headers.get('x-loadcoach-log', '').lower() == 'off':
        raise Problem('Background media jobs require logging.')
    app_account = users.identity(user.via) if user.via else None
    if background and user.via and not app_permitted(sso.app_for(app_account or ''), user):
        raise Problem('The app account is not authorized for background media.', 403, 'scope_missing')
    context = {'app_account': app_account}
    label = request.headers.get('x-suite-application', '')
    context['application_declared'] = not user.via and bool(LABEL.fullmatch(label))
    context['application'] = label if context['application_declared'] else user.via
    for field in BACKGROUND_FIELDS[1:]:
        if field in body:
            value = body.pop(field)
            if not isinstance(value, str) or not LABEL.fullmatch(value):
                raise Problem(f'{field} must contain 1–128 ASCII letters, digits, dots, underscores, colons or dashes.')
            context[field] = value
    context['trace'] = request.headers.get('x-loadcoach-trace')
    if operation := context.get('operation'):
        if context['trace'] is not None and context['trace'] != operation:
            raise Problem('operation must match X-LoadCoach-Trace when both are provided.')
        context['trace'] = operation
    elif context['trace'] is not None and not LABEL.fullmatch(context['trace']):
        raise Problem('Invalid X-LoadCoach-Trace.')
    return context


def app_permitted(app, person):
    """Check the app registration and current membership at every admission."""
    return app is not None and app.enabled and app.models and app.admits(person)


def authorization(db, number, family=None):
    """Read only the worker binding attached by the authenticated submission handler."""
    families = (family,) if family else ('mirrorwall', 'soundroom')
    query = " UNION ALL ".join(f"SELECT owner_id,app_context FROM {one}_jobs WHERE id=? AND deleted=0" for one in families)
    row = db.execute(query, (number,) * len(families)).fetchone()
    return (row[0], json.loads(row[1])) if row and row[1] is not None else None


def worker_user(binding, users, sso):
    """Resolve the current owner and reapply the SSO app account's current limits."""
    owner, context = binding
    person = users.by_identity(owner)
    if person is None or not context['app_account']:
        return person
    app = sso.app_for(context['app_account'])
    account = users.by_identity(context['app_account'])
    if account is None or not app_permitted(app, person):
        return None
    return replace(person, via=account.name, group=limited(person.group, account.group))


def recorded_request(body):
    """Keep original settings without duplicating inline media or saved voice audio."""
    inline = {'audio', 'file', 'image', 'mask', 'references', 'voice_audio', 'input_reference',
              'reference_images', 'control_video', 'init_image'}
    record = {key: value for key, value in body.items() if key not in inline}
    if isinstance(record.get('script'), list):
        record['script'] = [{key: value for key, value in line.items() if key not in inline}
                            for line in record['script'] if isinstance(line, dict)]
    return record


class DirectGeneration:
    """Bind one admitted live generation to the same job and asset records as queued work."""

    def __init__(self, front, user, path, body, context, references, request_id=""):
        """Create a single non-resumable batch line and an owned media binding."""
        self.store = front.batches.store
        self.request_id = request_id
        self.stage_requests = []
        model = body['model']
        audio = path.startswith('/v1/audio/')
        video = path.startswith('/v1/videos/')
        saved = recorded_request(body)
        envelope = {'request': saved, 'source_assets': sorted(references)}
        if video:
            envelope['kind'] = 'video'
        source = self.store.put_file(user.name, 'direct-media.jsonl', 'batch', b'')

        def bind(identifier, connection):
            """Bind the live job when its batch line commits."""
            front.store.bind_job(identifier, user.identity, '', model, envelope, references,
                                 connection=connection, app_context={**context, 'direct': True})
            if not audio:
                connection.execute('INSERT INTO mirrorwall_uploads (file_id,owner_id) VALUES (?,?)',
                                   (source['id'], user.identity))

        endpoint = '/v1/audio/direct' if audio else '/v1/videos/direct' if video else '/v1/images/direct'
        try:
            batch = self.store.start(user.name, endpoint, source['id'], [{'custom_id': 'direct', 'body': saved}],
                                     {'owner_id': user.identity}, bind=bind)
        except Exception:
            self.store.remove_file(source['id'])
            raise
        self.identifier = batch['id']
        self.assets = []
        self.finished = False

    def stage(self, request_id):
        """Remember each compute request used by a published workflow."""
        if request_id and request_id not in self.stage_requests:
            self.stage_requests.append(request_id)

    def captured(self, event):
        """Remember retained outputs without collecting previews or bytes."""
        if event.get('asset_id') and event['asset_id'] not in self.assets:
            self.assets.append(event['asset_id'])
        return event

    def finish(self, status):
        """Close the live record on success, upstream failure or client disconnect."""
        if self.finished:
            return
        self.finished = True
        if status == 200 and not self.assets:
            status = 502
        result = {'data': [{'asset_id': identifier} for identifier in self.assets], 'request_ids': self.stage_requests}
        if status != 200:
            result['error'] = {'code': 'media_interrupted', 'message': 'Generation ended before its normal completion.'}
        self.store.keep(self.identifier, 0, status, self.request_id, result)
        self.store.finish(self.identifier)


def interrupt_direct(batches):
    """End live generations that did not finish before the previous control node stopped."""
    rows = batches.db.execute("SELECT id FROM batches WHERE status='in_progress' AND endpoint IN "
                              "('/v1/images/direct','/v1/audio/direct','/v1/videos/direct')").fetchall()
    for (identifier,) in rows:
        batches.keep(identifier, 0, 503, '', {'error': {'code': 'interrupted', 'message': 'The control node restarted.'}})
        batches.finish(identifier)


def routes(caller, log, images, audio):
    """Register owner-scoped job reads on the model listener."""
    batches = images.batches.store
    db = batches.db

    def row_for(owner, identifier):
        """Look up one retained job with an exact owner and batch ID."""
        row = db.execute(f'SELECT * FROM ({JOBS}) owned WHERE id=?', (owner, owner, identifier)).fetchone()
        if row is None:
            raise Problem('Media job not found.', 404, 'job_not_found')
        return row

    def public(row):
        """Expose requested model names, retained asset IDs and progress from the batch."""
        identifier, owner, model, created, status, ended, context, kind = row
        batch = batches.get(identifier)
        counts = batch['request_counts'] if batch else {'total': 0, 'completed': 0, 'failed': 0}
        front = audio if kind == 'audio' else images
        family = 'soundroom' if kind == 'audio' else 'mirrorwall'
        output, effective = [], []
        measured = 'a.seconds,NULL' if kind == 'audio' else 'a.width,a.height'
        for asset, metadata, first, second in db.execute(
            f"SELECT a.id,a.metadata,{measured} FROM {family}_assets a JOIN {family}_job_assets j ON a.id=j.asset "
            "WHERE j.job=? AND j.role='output' AND a.owner_id=? ORDER BY a.created,a.id",
            (identifier, owner),
        ):
            stored = json.loads(metadata)
            output.append({'asset_id': asset, **{field: stored[field] for field in ('seed', 'output', 'step') if field in stored}})
            settings = {field: stored[field] for field in ('seed', 'width', 'height', 'seconds', 'fps', 'frames',
                                                           'sampler', 'scheduler', 'steps', 'guidance', 'cfg_scale',
                                                           'workflow_version') if field in stored}
            if isinstance(stored.get('settings'), dict):
                settings = {**without_identity(recorded_request(stored['settings'])), **settings}
            if isinstance(stored.get('workflow'), dict):
                settings['workflow_version'] = stored['workflow'].get('version')
            if isinstance(stored.get('stages'), dict):
                settings['stages'] = without_identity(stored['stages'])
            if kind == 'audio':
                settings.setdefault('seconds', first)
            else:
                settings.setdefault('width', first)
                settings.setdefault('height', second)
            effective.append({'asset_id': asset, **settings})
        saved = db.execute(f'SELECT payload FROM {family}_jobs WHERE id=? AND owner_id=?', (identifier, owner)).fetchone()
        envelope = json.loads(saved[0]) if saved else {}
        asked = envelope.get('request', envelope)
        request_ids = []
        failure = None
        for (raw,) in db.execute('SELECT result FROM batch_lines WHERE batch=? AND result IS NOT NULL ORDER BY line', (identifier,)):
            line = json.loads(raw)
            stage_requests = line['body'].get('request_ids', []) if isinstance(line.get('body'), dict) else []
            for number in (line.get('request_id'), *stage_requests):
                if number and number not in request_ids:
                    request_ids.append(number)
            if failure is None and line.get('status_code', 200) >= 400:
                error = line.get('body', {}).get('error', {}) if isinstance(line.get('body'), dict) else {}
                code = error.get('code') if isinstance(error, dict) else None
                failure = {'code': code or 'generation_failed', 'message': 'A media generation request failed.'}
        snapshot = front.progress.get(identifier) or {}
        done = counts['completed'] + counts['failed']
        context = json.loads(context) if context else {}
        account = front.users.by_identity(owner)
        started, gpu_seconds, cost = [], [], []
        for number in request_ids:
            if not str(number).isdigit():
                continue
            events = log.about(int(number), request=True)
            if not events or account is None or events[0]['user'] != account.name:
                continue
            started.append(datetime.fromisoformat(events[0]['at']).timestamp())
            ending = next((event for event in reversed(events) if event['kind'] == 'request' and event['what'] in ENDINGS), None)
            if ending:
                gpu = amount(ending.get('gpu_seconds'))
                price = amount(ending.get('cost'))
                if gpu is not None:
                    gpu_seconds.append(gpu)
                if price is not None:
                    cost.append(price)
        return {'id': identifier, 'object': 'media.job', 'kind': kind, 'model': model, 'status': status,
                'created': created, 'started': min(started) if started else None, 'completed': ended, 'outputs': output,
                'request': without_identity(recorded_request(asked)) if isinstance(asked, dict) else {},
                'source_assets': envelope.get('source_assets', []),
                'effective': {'outputs': effective}, 'request_ids': request_ids, 'error': failure,
                'usage': {'gpu_seconds': float(sum(gpu_seconds)) if gpu_seconds else None,
                          'cost': float(sum(cost)) if cost else None},
                **{field: context.get(field) for field in ('application', 'application_declared', 'project', 'conversation', 'operation')},
                'progress': {'done': done, 'total': counts['total'], 'failed': counts['failed'],
                             'queue_position': snapshot.get('queue_position')}}

    def refused(error):
        """Send errors with the same private cache policy as successful records."""
        return JSONResponse({'error': {'message': str(error), 'code': error.code}}, error.status, headers=PRIVATE)

    async def media_job(request, user):
        """Read a retained job or remove its media record while keeping its files."""
        try:
            identifier = request.path_params['identifier']
            row = row_for(user.identity or user.name, identifier)
            if request.method == 'DELETE':
                if row[4] in ACTIVE:
                    raise Problem('Stop the job and wait for it to end before deleting it.', 409, 'job_running')
                family = 'soundroom' if row[7] == 'audio' else 'mirrorwall'
                with db:
                    db.execute(f"UPDATE {family}_jobs SET deleted=1,model_id='',model_name='',payload='{{}}' WHERE id=? AND owner_id=?",
                               (identifier, row[1]))
                (audio if family == 'soundroom' else images).progress.pop(identifier, None)
                return JSONResponse({'id': identifier, 'deleted': True}, headers=PRIVATE)
            return JSONResponse(public(row), headers=PRIVATE)
        except Problem as error:
            return refused(error)

    async def cancel_media_job(request, user):
        """Cancel an owned image, audio or video batch and preserve completed files."""
        try:
            owner, identifier = user.identity or user.name, request.path_params['identifier']
            row = row_for(owner, identifier)
            binding = authorization(db, identifier)
            if binding and binding[1].get('direct'):
                raise Problem('Live media requests are cancelled by closing their connection.', 409, 'job_not_cancellable')
            if row[4] in ('in_progress', 'paused'):
                images.batches.cancel_batch(identifier, user, address(request))
                row = row_for(owner, identifier)
            elif row[4] not in ('cancelling', 'cancelled'):
                raise Problem('This media job cannot be cancelled in its current state.', 409, 'job_not_cancellable')
            return JSONResponse(public(row), headers=PRIVATE)
        except Problem as error:
            return refused(error)

    async def media_job_events(request, user):
        """Follow current progress and previews, starting with a fresh snapshot on every attachment."""
        owner, identifier = user.identity or user.name, request.path_params['identifier']
        try:
            row_for(owner, identifier)
            last = int(request.headers.get('last-event-id', '0'))
            if not 0 <= last < 2**53:
                raise ValueError
        except Problem as error:
            return refused(error)
        except ValueError:
            return refused(Problem('Last-Event-ID must be a nonnegative sequence number.'))

        async def snapshots():
            """Send changes until the owned job ends or the caller stops holding access."""
            sequence, previous, heartbeat = last, None, time.monotonic()
            while True:
                current = caller(key_of(request))
                if not current or (current.identity or current.name) != owner:
                    return
                try:
                    row = row_for(owner, identifier)
                except Problem:
                    return
                result = public(row)
                front = audio if row[7] == 'audio' else images
                progress = front.progress.get(identifier) or {}
                if isinstance(progress.get('preview_b64'), str):
                    result['preview_b64'] = progress['preview_b64']
                if result != previous:
                    sequence += 1
                    previous, heartbeat = result, time.monotonic()
                    event = 'job.progress' if row[4] in ACTIVE else 'job.ended'
                    yield f'id: {sequence}\nevent: {event}\ndata: ' + json.dumps(result) + '\n\n'
                elif time.monotonic() - heartbeat >= 15:
                    heartbeat = time.monotonic()
                    yield ': keep-alive\n\n'
                if row[4] not in ACTIVE:
                    return
                await asyncio.sleep(.5)

        return StreamingResponse(snapshots(), media_type='text/event-stream', headers=PRIVATE)

    async def list_media_jobs(request, user):
        """Page across the image, video and audio job stores of this owner."""
        owner = user.identity or user.name
        try:
            limit = int(request.query_params.get('limit', '20'))
            order = request.query_params.get('order', 'desc')
            if not 1 <= limit <= 100 or order not in ('asc', 'desc'):
                raise Problem('Use limit 1–100 and order asc or desc.')
            kind = request.query_params.get('kind')
            status = request.query_params.get('status')
            if kind is not None and kind not in ('image', 'audio', 'video'):
                raise Problem('Use kind=image, audio or video.')
            where, values = [], [owner, owner]
            if kind:
                where.append('kind=?')
                values.append(kind)
            if status:
                where.append('status=?')
                values.append(status)
            filters = {'project': request.query_params.get('project'), 'conversation': request.query_params.get('conversation'),
                       'operation': request.query_params.get('operation'), 'application': request.query_params.get('application')}
            for name, value in filters.items():
                if value is not None:
                    expression = f"json_extract(app_context, '$.{name}')" if db.engine == 'sqlite' else f"app_context::jsonb ->> '{name}'"
                    where.append(f"({expression})=?")
                    values.append(value)
            for value, comparator in ((request.query_params.get('since'), '>='), (request.query_params.get('until'), '<=')):
                if value is not None:
                    stamp = datetime.fromisoformat(value)
                    if stamp.tzinfo is None:
                        raise ValueError
                    where.append(f'created{comparator}?')
                    values.append(stamp.timestamp())
            direction, comparator = ('ASC', '>') if order == 'asc' else ('DESC', '<')
            if after := request.query_params.get('after'):
                cursor = row_for(owner, after)
                where.append(f'(created,id){comparator}(?,?)')
                values.extend((cursor[3], after))
            clause = ' AND '.join(where) or '1=1'
            rows = db.execute(f'SELECT * FROM ({JOBS}) owned WHERE {clause} ORDER BY created {direction},id {direction} LIMIT ?',
                              (*values, limit+1)).fetchall()
            data = [public(row) for row in rows[:limit]]
            return JSONResponse({'object': 'list', 'data': data, 'first_id': data[0]['id'] if data else None,
                                 'last_id': data[-1]['id'] if data else None, 'has_more': len(rows) > limit}, headers=PRIVATE)
        except Problem as error:
            return refused(error)
        except (ValueError, OverflowError, OSError):
            return refused(Problem('Use an integer limit and ISO 8601 times with a UTC offset.'))

    return [Route('/owg/jobs', signed_in(caller, log, list_media_jobs)),
            Route('/owg/jobs/{identifier}', signed_in(caller, log, media_job), methods=['GET', 'DELETE']),
            Route('/owg/jobs/{identifier}/cancel', signed_in(caller, log, cancel_media_job), methods=['POST']),
            Route('/owg/jobs/{identifier}/events', signed_in(caller, log, media_job_events))]
