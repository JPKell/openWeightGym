"""Private media asset reads and deletion over the existing image and audio libraries."""

from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Route

from mirrorwall.store import ASSET_ID as IMAGE_ID
from soundroom.store import ASSET_ID as AUDIO_ID
from turnstile.accounts import signed_in
from turnstile.extractions import PRIVATE


def media_type(path, kind):
    """Identify supported media by its stored bytes rather than the uploaded filename."""
    with path.open('rb') as file:
        prefix = file.read(32)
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


def routes(caller, log, images, audio):
    """Expose retained owned library assets through stable IDs on the model listener."""
    headers = {**PRIVATE, 'x-content-type-options': 'nosniff'}

    def missing():
        """Use the same reply for absent, temporary and foreign records."""
        return JSONResponse({'error': {'message': 'Asset not found.', 'code': 'asset_not_found'}},
                            status_code=404, headers=headers)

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

    async def asset(request, user):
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
        try:
            mime = media_type(store.path(identifier), kind)
        except FileNotFoundError:
            return missing()
        associations = 'soundroom_job_assets' if kind == 'audio' else 'mirrorwall_job_assets'
        job = store.db.execute(f"SELECT job FROM {associations} WHERE asset=? AND role='output' ORDER BY job LIMIT 1",
                               (identifier,)).fetchone()
        facts = {key: record[key] for key in ('id', 'bytes', 'sha256', 'created')}
        if kind == 'audio':
            facts['seconds'] = record['seconds']
        else:
            facts.update(width=record['width'], height=record['height'])
            if kind == 'video':
                facts['seconds'] = record['metadata'].get('seconds')
        return JSONResponse({**facts, 'kind': kind, 'media_type': mime, 'job': job[0] if job else None},
                            headers=headers)

    async def content(request, user):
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
            mime = 'image/png' if thumbnail else media_type(path, kind)
            stat = path.stat()
        except FileNotFoundError:
            return missing()
        return FileResponse(path, stat_result=stat, media_type=mime, headers=headers)

    return [Route('/owg/assets/{identifier}', signed_in(caller, log, asset), methods=['GET', 'DELETE']),
            Route('/owg/assets/{identifier}/content', signed_in(caller, log, content))]
