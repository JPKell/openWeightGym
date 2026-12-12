"""App-visible retained media jobs over the console's batch-backed records."""

import asyncio
from datetime import datetime
import json
import time

from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route

from turnstile.accounts import address, key_of, signed_in
from turnstile.extractions import PRIVATE
from weightroom.extraction import Problem


# Both media frontends keep their owners in the same logical store as the batch executor.
JOBS = """
    SELECT j.id,j.owner_id,j.model_name,j.created,b.status,b.ended,
           CASE WHEN b.endpoint LIKE '/v1/videos/%' THEN 'video' ELSE 'image' END AS kind
      FROM mirrorwall_jobs j JOIN batches b ON b.id=j.id WHERE j.owner_id=? AND j.deleted=0
    UNION ALL
    SELECT j.id,j.owner_id,j.model_name,j.created,b.status,b.ended,'audio' AS kind
      FROM soundroom_jobs j JOIN batches b ON b.id=j.id WHERE j.owner_id=? AND j.deleted=0
"""

ACTIVE = frozenset({'validating', 'in_progress', 'finalizing', 'paused', 'cancelling'})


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
        identifier, owner, model, created, status, ended, kind = row
        batch = batches.get(identifier)
        counts = batch['request_counts'] if batch else {'total': 0, 'completed': 0, 'failed': 0}
        front = audio if kind == 'audio' else images
        family = 'soundroom' if kind == 'audio' else 'mirrorwall'
        output = []
        for asset, metadata in db.execute(
            f"SELECT a.id,a.metadata FROM {family}_assets a JOIN {family}_job_assets j ON a.id=j.asset "
            "WHERE j.job=? AND j.role='output' AND a.owner_id=? ORDER BY a.created,a.id",
            (identifier, owner),
        ):
            stored = json.loads(metadata)
            output.append({'asset_id': asset, **{field: stored[field] for field in ('seed', 'output', 'step') if field in stored}})
        snapshot = front.progress.get(identifier) or {}
        done = counts['completed'] + counts['failed']
        return {'id': identifier, 'object': 'media.job', 'kind': kind, 'model': model, 'status': status,
                'created': created, 'completed': ended, 'outputs': output,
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
                family = 'soundroom' if row[6] == 'audio' else 'mirrorwall'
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
                front = audio if row[6] == 'audio' else images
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
