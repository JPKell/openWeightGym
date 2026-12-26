"""Video jobs reuse real batch storage, stable identities and authenticated control routes."""
import asyncio
import base64
from functools import partial
import io
import json
from types import SimpleNamespace

import httpx
import pytest

from test_video_requests import profile
from test_weightroom import desk,sign_in


@pytest.fixture
def api(desk,monkeypatch):
    browser,wire,users=desk
    front=wire.front.state.mirrorwall
    selected=profile()
    async def catalogue(user,kind='image'):
        return [{'id':'wan','model_id':'stable-video','capabilities':{'video_generation':True},
                 'video_workflow':{**selected['sdcpp'],'exclusive':True}}] if kind=='video' else []
    async def model_ids(user):
        return {'wan':'stable-video'}
    monkeypatch.setattr(front,'catalogue',catalogue)
    monkeypatch.setattr(front.batches,'model_ids',model_ids)
    monkeypatch.setattr(front.batches,'work',lambda *args:None)
    sign_in(browser,'jordan')
    token=browser.cookies['weightroom']
    def request(method,path,**kwargs):
        async def call():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=wire.front),base_url='http://front:8442') as client:
                return await client.request(method,path,headers={'authorization':'Bearer '+token,**kwargs.pop('headers',{})},**kwargs)
        return browser.portal.call(call)
    return SimpleNamespace(get=partial(request,'GET'),post=partial(request,'POST'),delete=partial(request,'DELETE'),
                           front=front,users=users,browser=browser,wire=wire)


def test_create_retrieve_content_range_and_delete_keep_owner(api):
    response=api.post('/v1/videos',json={'model':'wan','prompt':'Rain','seconds':'2.1'})
    assert response.status_code==202,response.text
    row=response.json();identifier=row['id']
    assert row['object']=='video' and row['frames']==33 and row['status']=='queued'
    batch=api.front.batches.store.get(identifier)
    assert batch['endpoint']=='/v1/videos/generations'
    owner=api.front.store.owner(identifier)
    assert owner==api.users.by_name('jordan').identity
    assert api.get('/v1/videos').json()['data'][0]['id']==identifier
    job_url = '/owg/jobs/' + identifier
    queued = api.get(job_url).json()
    assert queued['kind'] == 'video' and queued['model'] == 'wan' and queued['progress']['total'] == 1
    foreign = {'authorization': 'Bearer '+api.users.new_key('pat')}
    assert api.get(job_url, headers=foreign).status_code == 404
    assert api.get(job_url+'/events', headers=foreign).status_code == 404
    assert api.get('/owg/jobs', headers=foreign, params={'after': identifier}).status_code == 404
    assert api.get('/v1/videos/'+identifier+'/content').status_code==409
    assert api.delete('/v1/videos/'+identifier).status_code==409
    asset=api.front.store.save(owner,b'\x1aE\xdf\xa3webm-fixture',kind='video',job=identifier,
                              metadata={'width':832,'height':480,'seconds':33/16,'job':identifier,'batch_line':0})
    asset_url = '/owg/assets/' + asset['id']
    assert api.get(asset_url).json()['job'] == identifier
    assert api.delete(asset_url).status_code == 409
    api.front.batches.store.keep(identifier,0,200,'',{'data':[{'asset_id':asset['id']}]})
    api.front.batches.store.finish(identifier)
    listed = api.get('/owg/jobs?kind=video&status=completed').json()['data']
    assert [row['id'] for row in listed] == [identifier]
    assert listed[0]['outputs'] == [{'asset_id': asset['id']}]
    assert listed[0]['progress']['done'] == 1
    followed = api.get(job_url+'/events', headers={'Last-Event-ID': '6'})
    assert followed.text.startswith('id: 7\nevent: job.ended\ndata: ')
    assert json.loads(followed.text.split('data: ', 1)[1]) == listed[0]
    content=api.get('/v1/videos/'+identifier+'/content',headers={'range':'bytes=0-3'})
    assert content.status_code==206 and content.content==b'\x1aE\xdf\xa3'
    assert content.headers['content-type']=='video/webm'
    unified = api.get(asset_url+'/content', headers={'range': 'bytes=0-3'})
    assert unified.status_code == 206 and unified.content == content.content
    assert api.get(asset_url+'/content?variant=thumbnail').status_code == 404
    assert api.get('/v1/videos/'+identifier+'/content',headers={'range':'bytes=999-'}).status_code==416
    assert api.delete('/v1/videos/'+identifier).json()['deleted']
    assert api.get('/v1/videos/'+identifier).status_code==404
    assert api.get(asset_url).status_code == 404


def test_media_jobs_cancel_and_remove_a_record_without_removing_assets(api):
    job = api.post('/v1/videos', json={'model': 'wan', 'prompt': 'Rain'}).json()
    identifier = job['id']
    path = '/owg/jobs/' + identifier
    owner = api.users.identity('jordan')
    asset = api.front.store.save(owner, b'\x1aE\xdf\xa3webm-fixture', kind='video', job=identifier,
                                 metadata={'width': 832, 'height': 480, 'seconds': 1})
    foreign = {'authorization': 'Bearer '+api.users.new_key('pat')}
    assert api.post(path+'/cancel', headers=foreign).status_code == 404
    assert api.delete(path).status_code == 409
    assert api.post(path+'/cancel').json()['status'] == 'cancelled'
    assert api.post(path+'/cancel').json()['outputs'] == [{'asset_id': asset['id']}]
    assert api.delete(path).json()['deleted']
    assert api.get(path).status_code == 404
    assert api.get('/v1/videos/'+identifier).status_code == 404
    assert api.get('/owg/assets/'+asset['id']+'/content').status_code == 200
    assert api.front.store.owner(identifier) == owner


def test_unified_assets_use_the_owner_library_and_real_media_type(api, monkeypatch):
    from PIL import Image

    owner = api.users.identity('jordan')
    png = io.BytesIO()
    Image.new('RGB', (4, 5)).save(png, 'PNG')
    image = api.front.store.save(owner, png.getvalue(), filename='mislabelled.jpg')
    image_url = '/owg/assets/' + image['id']
    record = api.get(image_url).json()
    assert (record['kind'], record['media_type'], record['width'], record['height']) == ('upload', 'image/png', 4, 5)
    assert api.get(image_url+'/content?variant=thumbnail').headers['content-type'] == 'image/png'
    assert api.get(image_url+'/content?variant=bad').status_code == 400
    assert api.get(image_url+'/content', headers={'Range': 'bytes=999-'}).status_code == 416

    monkeypatch.setattr('soundroom.store.probe', lambda content: (1, 16000, 1))
    audio = api.wire.front.state.soundroom.store
    clip = audio.save(owner, b'fLaCfixture')
    audio.share(owner, clip['id'], ['plain'], set(api.users.groups))
    audio_url = '/owg/assets/' + clip['id']
    assert api.get(audio_url).json()['seconds'] == 1
    assert api.get(audio_url+'/content').headers['content-type'] == 'audio/flac'
    foreign = {'authorization': 'Bearer ' + api.users.new_key('pat')}
    for url in (image_url, audio_url):
        assert api.get(url, headers=foreign).status_code == 404
        assert api.get(url+'/content', headers=foreign).status_code == 404
        assert api.delete(url, headers=foreign).status_code == 404
        assert api.delete(url).json()['deleted']
        assert api.get(url).status_code == 404


def test_asset_upload_context_and_owner_scoped_cursor(api):
    from PIL import Image

    png = io.BytesIO()
    Image.new('RGB', (4, 5)).save(png, 'PNG')
    file = {'file': ('reference.png', png.getvalue(), 'image/png')}
    spoofed = {'x-suite-application': 'declared-app'}
    first = api.post('/owg/assets', headers=spoofed, files=file, data={'project': 'deck:one'})
    assert first.status_code == 201, first.text
    uid = first.json()['id']
    assert first.json()['application'] == 'declared-app' and first.json()['application_declared'] == 1
    app_key = api.users.new_key('jordan', via='pat', hours=1)
    second = api.post('/owg/assets', headers={**spoofed, 'authorization': 'Bearer '+app_key},
                      files=file, data={'project': 'deck:one', 'operation': 'illustrate'})
    assert second.status_code == 201, second.text
    assert second.json()['application'] == 'pat' and second.json()['application_declared'] == 0
    page = api.get('/owg/assets?limit=1&project=deck:one&kind=upload').json()
    assert page['has_more'] and page['last_id'] == second.json()['id']
    next_page = api.get('/owg/assets', params={'project': 'deck:one', 'after': page['last_id']}).json()
    assert not next_page['has_more'] and next_page['first_id'] == uid
    foreign = {'authorization': 'Bearer '+api.users.new_key('pat')}
    assert api.get('/owg/assets', headers=foreign).json()['data'] == []
    assert api.get('/owg/assets', headers=foreign, params={'after': uid}).status_code == 404
    assert api.post('/owg/assets', files=file, data={'project': 'bad space'}).status_code == 400


def test_owned_asset_inputs_reach_normal_media_admission(api, monkeypatch):
    from PIL import Image

    requests = []

    # An ordinary ASGI error response keeps capture from recording a generation.
    from starlette.responses import JSONResponse

    async def admitted(request, user, where, body):
        requests.append(json.loads(body))
        return JSONResponse({'error': {'message': 'mocked admission'}}, status_code=429)

    monkeypatch.setattr(api.wire.front.state.routing, 'answer', admitted)
    buffer = io.BytesIO()
    Image.new('RGB', (4, 5)).save(buffer, 'PNG')
    png = buffer.getvalue()
    owner = api.users.identity('jordan')
    image = api.front.store.save(owner, png)
    source = {'asset_id': image['id']}
    asked = {'model': 'studio', 'prompt': 'Edit', 'image': [source], 'mask': source}
    assert api.post('/v1/images/edits', json=asked).status_code == 429
    assert requests[-1]['image'] == [base64.b64encode(png).decode()]
    assert requests[-1]['mask'] == base64.b64encode(png).decode()
    foreign = {'authorization': 'Bearer ' + api.users.new_key('pat')}
    assert api.post('/v1/images/edits', headers=foreign, json=asked).status_code == 404
    assert len(requests) == 1

    monkeypatch.setattr('soundroom.store.probe', lambda content: (1, 16000, 1))
    audio = api.wire.front.state.soundroom.store.save(owner, b'fLaCfixture')
    script = {'model': 'studio', 'script': [{'text': 'Line', 'voice_audio': {'asset_id': audio['id']}}]}
    assert api.post('/v1/audio/generations', json=script).status_code == 429
    assert requests[-1]['script'][0]['voice_audio'] == base64.b64encode(b'fLaCfixture').decode()
    assert api.post('/v1/audio/generations', headers=foreign, json=script).status_code == 404
    assert len(requests) == 2


def test_background_media_submission_keeps_the_apps_authority(api, monkeypatch):
    from PIL import Image

    async def image_model(user, kind):
        return [{'id': 'studio', 'model_id': 'stable-image', 'image_workflow': {'family': 'sdxl', 'limits': {'max_width': 1024}}}]

    async def audio_model(user, name):
        return {'id': name, 'model_id': 'stable-audio', 'capabilities': {'audio': 'music'},
                'audio_profile': {'family': 'stable_audio', 'kind': 'music', 'limits': {'max_seconds': 10}}}

    monkeypatch.setattr(api.front, 'media_catalogue', image_model)
    monkeypatch.setattr(api.wire.front.state.soundroom, 'model_of', audio_model)
    sso = api.wire.front.state.sso
    sso.register('pat', {'redirects': ['https://app.example/cb'], 'groups': ['admin'], 'models': True})
    key = api.users.new_key('jordan', via='pat', hours=1)
    headers = {'authorization': 'Bearer '+key, 'x-suite-application': 'spoofed'}
    png = io.BytesIO()
    Image.new('RGB', (4, 5)).save(png, 'PNG')
    asset = api.front.store.save(api.users.identity('jordan'), png.getvalue())
    image = api.post('/v1/images/edits', json={'model': 'studio', 'prompt': 'Paint', 'image': {'asset_id': asset['id']},
                                            'background': True, 'project': 'test', 'operation': 'image'}, headers=headers)
    music = api.post('/v1/audio/generations', json={'model': 'music', 'prompt': 'Rain', 'background': True}, headers=headers)
    assert image.status_code == music.status_code == 202, (image.text, music.text)
    large = api.post('/v1/images/generations', json={'model': 'studio', 'prompt': 'Paint', 'width': 1040,
                                                     'background': True}, headers=headers)
    long = api.post('/v1/audio/generations', json={'model': 'music', 'prompt': 'Rain', 'duration': 11,
                                                  'background': True}, headers=headers)
    assert large.status_code == long.status_code == 400
    assert api.delete('/owg/assets/'+asset['id']).status_code == 409
    assert api.front.batches.store.get(image.json()['id'])['endpoint'] == '/v1/images/edits'
    assert api.front.batches.store.get(music.json()['id'])['endpoint'] == '/v1/audio/generations'
    for response in (image, music):
        identifier = response.json()['id']
        job = api.get('/owg/jobs/'+identifier).json()
        assert job['application'] == 'pat' and job['application_declared'] is False
        authority = api.front.batches.media_authority(identifier)
        assert authority['caller']().via == 'pat'
    assert api.front.batches.media_authority(image.json()['id'])['trace'] == 'image'
    asked = []

    async def generate(request, user, where, body):
        from starlette.responses import StreamingResponse
        asked.append((user.name, user.via, request.headers['x-loadcoach-trace']))
        frame = {'type': 'image_edit.completed', 'b64_json': base64.b64encode(png.getvalue()).decode(), 'seed': 233}
        return StreamingResponse(iter(['data: ' + json.dumps(frame) + '\n\n']), media_type='text/event-stream')

    monkeypatch.setattr(api.wire.front.state.routing, 'answer', generate)
    identifier = image.json()['id']
    async def work():
        transport = httpx.ASGITransport(app=api.wire.front)
        async with httpx.AsyncClient(transport=transport, base_url='http://turnstile.internal:8442') as door:
            monkeypatch.setattr(api.front.batches, 'door', door)
            await api.front.batches.work_through(identifier, api.users.by_name)

    api.browser.portal.call(work)
    job = api.get('/owg/jobs/'+identifier).json()
    assert asked == [('jordan', 'pat', 'image')]
    assert job['progress']['done'] == 1
    asset_id = job['outputs'][0]['asset_id']
    assert api.get('/owg/assets/'+asset_id).json()['project'] == 'test'
    sso.register('pat', {'models': False})
    assert api.front.batches.media_authority(image.json()['id'])['caller']() is None


def test_direct_image_generation_records_context_settings_and_outputs(api, monkeypatch):
    from PIL import Image
    from starlette.responses import JSONResponse

    image = io.BytesIO()
    Image.new('RGB', (4, 5)).save(image, 'PNG')
    encoded = base64.b64encode(image.getvalue()).decode()

    async def generate(request, user, where, body):
        assert request.headers['x-loadcoach-trace'] == 'make-1'
        assert 'project' not in json.loads(body)
        return JSONResponse({'data': [{'b64_json': encoded, 'seed': 123, 'width': 4, 'height': 5}]},
                            headers={'x-loadcoach-request-id': '42'})

    monkeypatch.setattr(api.wire.front.state.routing, 'answer', generate)
    generated = api.post('/v1/images/generations', json={'model': 'studio', 'prompt': 'Paint', 'project': 'deck',
                                                        'operation': 'make-1'})
    assert generated.status_code == 200, generated.text
    identifier = generated.headers['x-suite-media-job']
    produced = generated.json()['data'][0]['asset_id']
    job = api.get('/owg/jobs/'+identifier).json()
    assert job['request'] == {'model': 'studio', 'prompt': 'Paint'}
    assert job['request_ids'] == ['42']
    assert job['progress']['done'] == 1 and job['status'] == 'completed'
    assert job['effective']['outputs'] == [{'asset_id': produced, 'seed': 123, 'width': 4, 'height': 5}]
    asset = api.get('/owg/assets/'+produced).json()
    assert (asset['job'], asset['project'], asset['operation']) == (identifier, 'deck', 'make-1')
    stored = api.get('/loadcoach/me').json()['media_bytes']
    assert stored == {'image': len(image.getvalue()), 'audio': 0, 'video': 0, 'upload': 0}
    assert api.browser.get('/api/v1/account').json()['me']['media_bytes'] == stored  # My account → Media storage
    assert api.browser.get('/api/v1/users?name=jordan').json()['user']['media_bytes'] == stored


def test_unsupported_inputs_foreign_assets_and_platform_switch_fail_before_queueing(api):
    for extra in ({'init_image':'https://example.com/private.png'},{'init_image':{'asset_id':'image_'+'a'*32}},
                  {'ref_audios':['audio']},{'native_arguments':'--unsafe'}):
        response=api.post('/v1/videos',json={'model':'wan','prompt':'Rain',**extra})
        assert response.status_code==400,response.text
    assert api.front.store.jobs(api.users.by_name('jordan').identity)==[]
    changes=api.wire.front.state.console_settings.changes
    changes.seen('weightroom',{'allow_video_generation':{'value':False}})
    # The same live console-policy writer used by the settings API controls the service gate.
    setting=api.post('/loadcoach/settings/weightroom',json={'allow_video_generation':False})
    assert setting.status_code==200,setting.text
    assert api.post('/v1/videos',json={'model':'wan','prompt':'Rain'}).status_code==403


def test_no_log_video_never_creates_sql_jobs_or_files(api,monkeypatch):
    async def execute(*args,**kwargs):
        return httpx.Response(200,json={'data':[{'asset_id':'temporary'}]})
    monkeypatch.setattr(api.front,'execute_line',execute)
    before={table:api.front.store.db.execute('SELECT COUNT(*) FROM '+table).fetchone()[0]
            for table in ('mirrorwall_assets','mirrorwall_jobs','batches','files')}
    # Compute's live policy refuses no-log work by default, even for an account with the ability.
    refused=api.post('/v1/videos',json={'model':'wan','prompt':'Private rain','temporary':True})
    assert refused.status_code==403 and 'no-log generation' in refused.text
    async def allowed(user):
        return user.can('unlogged')
    monkeypatch.setattr(api.front.batches,'can_unlogged',allowed)  # as when compute's policy allows it
    response=api.post('/v1/videos',json={'model':'wan','prompt':'Private rain','temporary':True})
    assert response.status_code==202,response.text
    row=response.json();assert row['temporary']
    api.browser.portal.call(asyncio.sleep,.01)
    after={table:api.front.store.db.execute('SELECT COUNT(*) FROM '+table).fetchone()[0] for table in before}
    assert before==after
    assert api.front.store.owner(row['id']) is None
    listed=api.get('/v1/videos')
    assert listed.headers['x-suite-image-temporary']=='1'


def test_video_history_cursor_reaches_jobs_older_than_one_hundred_other_media_jobs(api):
    owner=api.users.by_name('jordan').identity
    for index in range(105):
        kind='video' if index in (0,1,104) else 'image'
        api.front.store.bind_job('history-'+str(index),owner,'stable-video','wan',
                                 {'kind':kind,'request':{'model':'wan','prompt':'History'}})
    first=api.get('/v1/videos?limit=2').json()
    assert [one['id'] for one in first['data']]==['history-104','history-1'] and first['has_more']
    second=api.get('/v1/videos?limit=2&after=history-1').json()
    assert [one['id'] for one in second['data']]==['history-0'] and not second['has_more']
    assert api.get('/v1/videos?order=asc&limit=1').json()['data'][0]['id']=='history-0'


def test_live_retention_setting_expires_completed_content(api,monkeypatch):
    response=api.post('/v1/videos',json={'model':'wan','prompt':'Rain'})
    identifier=response.json()['id'];owner=api.users.by_name('jordan').identity
    asset=api.front.store.save(owner,b'\x1aE\xdf\xa3fixture',kind='video',job=identifier,
                              metadata={'width':832,'height':480,'seconds':1,'job':identifier})
    api.front.batches.store.keep(identifier,0,200,'',{'data':[{'asset_id':asset['id']}]})
    api.front.batches.store.finish(identifier)
    with api.front.store.db:api.front.store.db.execute('UPDATE mirrorwall_assets SET created=0 WHERE id=?',(asset['id'],))
    read=api.front.limits.read
    monkeypatch.setattr(api.front.limits,'read',lambda key:1 if key=='video_retention_days' else read(key))
    rows=api.get('/v1/videos').json()['data']
    assert rows[0]['status']=='failed' and rows[0]['error']['code']=='expired'
    assert api.front.store.content(owner,asset['id']) is None


def test_native_video_batch_line_resolves_owned_inputs_and_uses_video_transport(api,monkeypatch):
    import json,base64
    from mirrorwall.stream import encode
    from test_video_requests import image
    owner=api.users.by_name('jordan')
    reference=api.front.store.save(owner.identity,base64.b64decode(image()))
    identifier=api.post('/v1/videos',json={'model':'wan','prompt':'Rain'}).json()['id']
    sent=[]
    def respond(request):
        sent.append((request.url.path,json.loads(request.content)))
        return httpx.Response(200,headers={'content-type':'text/event-stream'},content=encode({
            'type':'video_generation.completed','asset_id':'fixture-output','frame_count':33,'fps':16}))
    async def run():
        async with httpx.AsyncClient(base_url='http://front',transport=httpx.MockTransport(respond)) as door:
            monkeypatch.setattr(api.front.batches,'door',door)
            return await api.front.execute_line(identifier,{'line':0},
                {'model':'wan','prompt':'Rain','seconds':2.1,'input_reference':{'asset_id':reference['id']}},owner,{})
    answer=api.browser.portal.call(run)
    assert answer.status_code==200
    assert sent[0][0]=='/v1/videos/generations' and sent[0][1]['stream'] is True
    assert sent[0][1]['init_image']==image() and 'video_asset_ids' not in sent[0][1]
    with pytest.raises(ValueError,match='unfinished'):
        api.front.store.delete(owner.identity,reference['id'])
