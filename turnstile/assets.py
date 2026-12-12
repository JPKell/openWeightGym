"""Owner-scoped app files over the existing image and audio libraries."""

import asyncio
import base64
from datetime import datetime
import email
import email.policy
from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Route

from loadcoach.observability import LABEL
from mirrorwall.store import ASSET_ID as IMAGE_ID, MAX_BYTES as IMAGE_MAX
from soundroom.store import ASSET_ID as AUDIO_ID
from turnstile.accounts import signed_in
from turnstile.extractions import PRIVATE, bounded_body
from weightroom.extraction import Problem

CONTEXT = ('project', 'conversation', 'operation')


def stored_bytes(db, owner):
    """Count the owner's original retained bytes by public asset kind."""
    rows = db.execute("""
        SELECT kind, SUM(bytes) FROM (
            SELECT CASE WHEN kind IN ('reference','mask') THEN 'upload'
                        WHEN kind='video' THEN 'video' ELSE 'image' END AS kind, bytes
              FROM mirrorwall_assets WHERE owner_id=?
            UNION ALL
            SELECT CASE WHEN kind IN ('reference','recording') THEN 'upload' ELSE 'audio' END AS kind, bytes
              FROM soundroom_assets WHERE owner_id=?
        ) owned GROUP BY kind
    """, (owner, owner)).fetchall()
    return {**dict.fromkeys(('image', 'audio', 'video', 'upload'), 0), **{kind: int(size) for kind, size in rows}}


def resolve_inputs(body, user, store, fields, remaining, *, scripts=False, references=None):
    """Replace owned retained asset references with bounded inline inputs before admission."""
    owner = (user.identity or user.name) if user else None

    def resolve(value, maximum):
        """Authorize and bound a reference before reading its file."""
        nonlocal remaining
        if not isinstance(value, dict) or set(value) != {'asset_id'}:
            return value
        identifier = value['asset_id']
        if not owner or not isinstance(identifier, str):
            raise Problem('Asset not found.', 404, 'asset_not_found')
        record = store.asset(owner, identifier)
        if not record or record['temporary'] or record['kind'] == 'video':
            raise Problem('Asset not found.', 404, 'asset_not_found')
        remaining -= (record['bytes'] + 2) // 3 * 4
        if record['bytes'] > maximum or remaining < 0:
            raise Problem('The referenced media exceeds the input size limit.', 413, 'asset_too_large')
        content = store.content(owner, identifier)
        if content is None:
            raise Problem('Asset not found.', 404, 'asset_not_found')
        if references is not None:
            references.add(identifier)
        return base64.b64encode(content).decode()

    for field, maximum in fields.items():
        if field not in body:
            continue
        value = body[field]
        if field in ('references', 'image') and isinstance(value, list):
            body[field] = [resolve(item, maximum) for item in value]
        else:
            body[field] = resolve(value, maximum)
    if scripts and isinstance(body.get('script'), list):
        for line in body['script']:
            if isinstance(line, dict) and 'voice_audio' in line:
                line['voice_audio'] = resolve(line['voice_audio'], 8*2**20)
    return body


def media_type(prefix, kind=None):
    """Identify supported media by its stored bytes rather than the uploaded filename."""
    if kind == 'video':
        return 'video/webm'
    if prefix.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if prefix.startswith(b'\xff\xd8'):
        return 'image/jpeg'
    if prefix.startswith(b'RIFF'):
        if prefix[8:12] == b'WEBP':
            return 'image/webp'
        if prefix[8:12] == b'WAVE':
            return 'audio/wav'
    if prefix.startswith(b'fLaC'):
        return 'audio/flac'
    if prefix.startswith(b'OggS'):
        return 'audio/ogg'
    if prefix.startswith(b'ID3') or prefix[:2] in (b'\xff\xfb', b'\xff\xf3', b'\xff\xf2'):
        return 'audio/mpeg'
    return 'application/octet-stream'


def routes(caller, log, images, audio, limits):
    """Expose retained owned library assets through stable IDs on the model listener."""
    headers = {**PRIVATE, 'x-content-type-options': 'nosniff'}

    def missing():
        """Use the same reply for absent, temporary and foreign records."""
        return JSONResponse({'error': {'message': 'Asset not found.', 'code': 'asset_not_found'}},
                            status_code=404, headers=headers)

    def refused(error):
        """Return a private validation error without exposing storage details."""
        return JSONResponse({'error': {'message': str(error), 'code': error.code}}, error.status, headers=headers)

    def owned(user, identifier):
        """Resolve by ID family before inspecting a private file or asking for its path."""
        if IMAGE_ID.fullmatch(identifier):
            store, kind = images, 'image'
        elif AUDIO_ID.fullmatch(identifier):
            store, kind = audio, 'audio'
        else:
            return None
        record = store.asset(user.identity or user.name, identifier)
        if not record or record['temporary']:
            return None
        return store, record, 'video' if record['kind'] == 'video' else kind

    def facts(store, record, kind):
        """Select public facts, application context and the originating job."""
        identifier = record['id']
        try:
            with store.path(identifier).open('rb') as file:
                mime = media_type(file.read(32), kind)
        except FileNotFoundError:
            mime = 'application/octet-stream'
        family = 'soundroom' if kind == 'audio' else 'mirrorwall'
        job = store.db.execute(f"SELECT job FROM {family}_job_assets WHERE asset=? AND role='output' ORDER BY job LIMIT 1",
                               (identifier,)).fetchone()
        context = store.db.execute(f"SELECT application,application_declared,project,conversation,operation "
                                   f"FROM {family}_assets WHERE id=?", (identifier,)).fetchone()
        public = dict(zip(('application', 'application_declared', *CONTEXT), context or (None, 0, None, None, None)))
        public.update({key: record[key] for key in ('id', 'bytes', 'sha256', 'created')})
        if kind == 'audio':
            public['seconds'] = record['seconds']
        else:
            public.update(width=record['width'], height=record['height'])
            if kind == 'video':
                public['seconds'] = record['metadata'].get('seconds')
        uploaded = record['kind'] in ('reference', 'mask', 'recording')
        return {**public, 'kind': 'upload' if uploaded else kind, 'media_type': mime, 'job': job[0] if job else None}

    async def list_assets(request, user):
        """List retained assets across media stores with owner-scoped cursor pagination."""
        owner = user.identity or user.name
        try:
            limit = int(request.query_params.get('limit', '20'))
            order = request.query_params.get('order', 'desc')
            if not 1 <= limit <= 100 or order not in ('asc', 'desc'):
                raise Problem('Use limit 1–100 and order asc or desc.')
            kind = request.query_params.get('kind')
            if kind is not None and kind not in ('image', 'audio', 'video', 'upload'):
                raise Problem('Use kind=image, audio, video or upload.')
            filters = {'kind': kind, 'project': request.query_params.get('project'),
                       'conversation': request.query_params.get('conversation'), 'operation': request.query_params.get('operation'),
                       'application': request.query_params.get('application'), 'job': request.query_params.get('job')}
            fields, values = [], [owner, owner]
            for name, value in filters.items():
                if value is not None:
                    fields.append(f'{name}=?')
                    values.append(value)
            for value, comparator in ((request.query_params.get('since'), '>='), (request.query_params.get('until'), '<=')):
                if value is not None:
                    stamp = datetime.fromisoformat(value)
                    if stamp.tzinfo is None:
                        raise ValueError
                    fields.append(f'created{comparator}?')
                    values.append(stamp.timestamp())
            direction, comparator = ('ASC', '>') if order == 'asc' else ('DESC', '<')
            if after := request.query_params.get('after'):
                match = owned(user, after)
                if match is None:
                    return missing()
                fields.append(f'(created,id){comparator}(?,?)')
                values.extend((match[1]['created'], after))
            condition = ' AND '.join(fields) or '1=1'
            rows = images.db.execute(f"""
                SELECT id FROM (
                    SELECT a.id,a.created,a.project,a.conversation,a.operation,a.application,
                           CASE WHEN a.kind IN ('reference','mask') THEN 'upload'
                                WHEN a.kind='video' THEN 'video' ELSE 'image' END AS kind,
                           (SELECT MIN(job) FROM mirrorwall_job_assets WHERE asset=a.id AND role='output') AS job
                      FROM mirrorwall_assets a WHERE a.owner_id=?
                    UNION ALL
                    SELECT a.id,a.created,a.project,a.conversation,a.operation,a.application,
                           CASE WHEN a.kind IN ('reference','recording') THEN 'upload' ELSE 'audio' END AS kind,
                           (SELECT MIN(job) FROM soundroom_job_assets WHERE asset=a.id AND role='output') AS job
                      FROM soundroom_assets a WHERE a.owner_id=?
                ) visible WHERE {condition}
                ORDER BY created {direction},id {direction} LIMIT ?
            """, (*values, limit+1)).fetchall()
            page = [facts(*match) for (identifier,) in rows[:limit] if (match := owned(user, identifier))]
            return JSONResponse({'object': 'list', 'data': page, 'first_id': rows[0][0] if rows else None,
                                 'last_id': rows[min(limit, len(rows))-1][0] if rows else None,
                                 'has_more': len(rows) > limit}, headers=headers)
        except Problem as error:
            return refused(error)
        except (ValueError, OverflowError, OSError):
            return refused(Problem('Use an integer limit and ISO 8601 times with a UTC offset.'))

    async def upload_asset(request, user):
        """Retain one validated multipart image or audio reference with app context."""
        active = limits.for_user(user)
        audio_max = active['audio_upload_mib'] * 2**20
        try:
            content_type = request.headers.get('content-type', '')
            if not content_type.lower().startswith('multipart/form-data'):
                raise Problem('Send a multipart file field.')
            raw = await bounded_body(request, max(IMAGE_MAX, audio_max) + 65536)
            message = email.message_from_bytes(b'Content-Type: '+content_type.encode()+b'\r\n\r\n'+raw,
                                               policy=email.policy.HTTP)
            fields = {}
            for part in message.iter_parts():
                name = part.get_param('name', header='content-disposition')
                if name not in ('file', *CONTEXT) or name in fields or part.is_multipart():
                    raise Problem('Send one file and optional project, conversation and operation fields.')
                fields[name] = part
            file = fields.pop('file', None)
            data = file.get_payload(decode=True) if file is not None else None
            if not data:
                raise Problem('Send one nonempty file.')
            context = {name: part.get_content() for name, part in fields.items()}
            if any(not isinstance(value, str) or not LABEL.fullmatch(value) for value in context.values()):
                raise Problem('Context fields must contain 1–128 ASCII letters, digits, dots, underscores, colons or dashes.')
            label = request.headers.get('x-suite-application', '')
            declared = not user.via and bool(LABEL.fullmatch(label))
            context.update(application=label if declared else user.via, application_declared=declared)
            mime = media_type(data[:32])
            if mime.startswith('image/'):
                store, kind = images, 'image'
            elif mime.startswith('audio/'):
                store, kind = audio, 'audio'
            else:
                raise Problem('Upload a PNG, JPEG, WebP, WAV, FLAC, Ogg or MP3 file.', 415, 'unsupported_media')
            if len(data) > (IMAGE_MAX if kind == 'image' else audio_max):
                raise Problem('This upload exceeds its byte limit.', 413, 'asset_too_large')
            record = await asyncio.to_thread(store.save, user.identity or user.name, data, limits=active,
                                             filename=file.get_filename() or 'upload', context=context)
            return JSONResponse(facts(store, record, kind), status_code=201, headers=headers)
        except Problem as error:
            return refused(error)
        except ValueError as error:
            return refused(Problem(str(error), 400, 'invalid_asset'))

    async def retained_asset(request, user):
        """Read retained asset facts or delete it through the owning store."""
        identifier = request.path_params['identifier']
        match = owned(user, identifier)
        if match is None:
            return missing()
        store, record, kind = match
        if request.method == 'DELETE':
            try:
                if not store.delete(user.identity or user.name, identifier):
                    return missing()
            except ValueError as error:
                return JSONResponse({'error': {'message': str(error), 'code': 'asset_in_use'}},
                                    status_code=409, headers=headers)
            return JSONResponse({'id': identifier, 'deleted': True}, headers=headers)
        return JSONResponse(facts(store, record, kind), headers=headers)

    async def asset_content(request, user):
        """Serve a private file or thumbnail using the file responder's HTTP ranges."""
        identifier = request.path_params['identifier']
        match = owned(user, identifier)
        if match is None:
            return missing()
        store, record, kind = match
        variant = request.query_params.get('variant', 'original')
        if variant not in ('original', 'thumbnail'):
            return JSONResponse({'error': {'message': 'Use variant=original or thumbnail.', 'code': 'invalid_variant'}},
                                status_code=400, headers=headers)
        thumbnail = variant == 'thumbnail'
        if thumbnail and (kind == 'audio' or kind == 'video' and not record['metadata'].get('poster_available')):
            return missing()
        path = store.path(identifier) if kind == 'audio' else store.path(identifier, thumbnail)
        try:
            with path.open('rb') as file:
                mime = 'image/png' if thumbnail else media_type(file.read(32), kind)
            stat = path.stat()
        except FileNotFoundError:
            return missing()
        return FileResponse(path, stat_result=stat, media_type=mime, headers=headers)

    return [Route('/owg/assets', signed_in(caller, log, list_assets)),
            Route('/owg/assets', signed_in(caller, log, upload_asset), methods=['POST']),
            Route('/owg/assets/{identifier}', signed_in(caller, log, retained_asset), methods=['GET', 'DELETE']),
            Route('/owg/assets/{identifier}/content', signed_in(caller, log, asset_content))]
