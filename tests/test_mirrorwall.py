"""Private image ownership, temporary retention and bounded stream contracts."""
import asyncio
import base64
import io
import json
import zipfile

from PIL import Image
import pytest
import httpx

from loadcoach.batches import Batches
from mirrorwall.store import Store
from mirrorwall import stream
from mirrorwall import civitai
from test_weightroom import desk, sign_in


def image_bytes():
    output = io.BytesIO()
    Image.new('RGB', (32, 24), 'blue').save(output, format='PNG')
    return output.getvalue()


def test_private_assets_and_thumbnails_use_stable_owner_ids_and_no_log_is_memory_only(tmp_path):
    batches = Batches(str(tmp_path / 'accounts.db'))
    store = Store(batches.db, tmp_path / 'data')
    one = store.save('owner-id', image_bytes())
    assert store.content('other-owner', one['id']) is None
    assert store.content('other-owner', one['id'], True) is None
    assert store.content('owner-id', one['id']) == image_bytes()
    assert store.path(one['id']).stat().st_mode & 0o777 == 0o600
    quiet = store.save('owner-id', image_bytes(), temporary=True)
    assert store.content('owner-id', quiet['id']) == image_bytes()
    assert not store.path(quiet['id']).exists()
    assert not store.db.execute('SELECT 1 FROM mirrorwall_assets WHERE id=?', (quiet['id'],)).fetchone()
    assert not store.delete('other-owner', one['id'])
    assert store.delete('owner-id', one['id'])
    assert store.content('owner-id', one['id']) is None


def test_workflow_versions_cannot_be_claimed_by_another_owner(tmp_path):
    batches = Batches(str(tmp_path / 'accounts.db'))
    store = Store(batches.db, tmp_path)
    one = store.save_preset('one', 'Product', 'klein', 'model-1', {'steps':6})
    with pytest.raises(ValueError, match='yours'):
        store.save_preset('two', 'Stolen', 'klein', 'model-1', {}, one['id'])
    two = store.save_preset('one', 'Product', 'klein', 'model-1', {'steps':8}, one['id'])
    assert two['version'] == 2 and two['settings']['steps'] == 8
    assert store.presets('two') == []
    assert not store.remove_preset('two', one['id'], 2)
    assert not store.remove_preset('one', one['id'], 1)
    assert len(store.preset_history('one', one['id'])) == 2
    assert store.remove_preset('one', one['id'], 2)
    assert store.presets('one') == [] and store.preset_history('one', one['id']) is None
    assert store.db.execute('SELECT COUNT(*) FROM mirrorwall_preset_versions').fetchone()[0] == 0


def test_image_batches_and_their_files_do_not_follow_a_recreated_username(tmp_path):
    batches=Batches(str(tmp_path/'accounts.db'));store=Store(batches.db,tmp_path)
    source=batches.put_file('same-name','images.jsonl','batch',b'private input')
    store.bind_upload(source['id'],'old-owner')
    assert store.visible('old-owner',source)
    assert not store.visible('new-owner',source)
    batch=batches.start('same-name','/v1/images/generations',source['id'],[{'custom_id':'one','body':{'model':'flux','prompt':'A boat'}}])
    assert not store.visible('old-owner',batch)  # an interrupted ownership bind fails closed
    store.bind_job(batch['id'],'old-owner','model-id','flux',{})
    batches.keep(batch['id'],0,200,'',{'data':[{'asset_id':'private-render'}]})
    ended=batches.finish(batch['id']);result=batches.file(ended['output_file_id'])
    assert store.visible('old-owner',result)
    assert not store.visible('new-owner',result)


def test_civitai_filters_previews_and_installs_only_hash_verified_model_data(tmp_path):
    import hashlib
    content=b'fixture image weights';sha=hashlib.sha256(content).hexdigest()
    requests=[]
    def provider(request):
        requests.append(request)
        if request.url.path=='/api/v1/model-versions/123':
            return httpx.Response(200,json={'files':[
                {'name':'style.safetensors','sizeKB':len(content)/1024,'hashes':{'SHA256':sha},'downloadUrl':'https://civitai.com/api/download/models/123'},
                {'name':'../escape.pth','sizeKB':1,'hashes':{'SHA256':sha},'downloadUrl':'https://localhost/private'},
                {'name':'unsafe.py','sizeKB':1,'hashes':{'SHA256':sha},'downloadUrl':'https://civitai.com/api/download/models/123'}]})
        return httpx.Response(200,content=content)
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
            files=await civitai.files(client,'civitai/123','private-token')
            assert len(files)==1
            progress={};target=tmp_path/'style.safetensors'
            await civitai.fetch(client,'civitai/123',files[0],target,'private-token',progress)
            assert target.read_bytes()==content and not target.with_suffix('.safetensors.part').exists()
            assert json.loads(target.with_name(target.name+'.source.json').read_text())['sha256']==sha
    asyncio.run(run())
    assert all('private-token' not in str(request.url) for request in requests)
    assert all(request.headers['authorization']=='Bearer private-token' for request in requests)
    preview={'url':'https://image.civitai.com/preview.png','nsfw':'X'}
    assert civitai.preview(preview) is None
    assert civitai.preview(preview,True)==preview['url']
    assert civitai.preview({'url':'http://127.0.0.1/private','nsfw':False},True) is None


def test_image_stream_survives_chunk_boundaries_and_does_not_retain_pixels_in_diagnostics():
    value = {'type':'image_generation.completed','b64_json':'pixel-data','settings':{'steps':6}}
    encoded = stream.encode(value)
    async def chunks():
        for index in range(0, len(encoded), 7): yield encoded[index:index+7]
    async def collect():
        return [one async for one in stream.events(chunks())]
    assert asyncio.run(collect()) == [value]
    capture = stream.Capture('text/event-stream')
    for index in range(0, len(encoded), 7): capture.feed(encoded[index:index+7])
    assert capture.outcome() == 'success'
    assert b'pixel-data' not in capture.snapshot()
    assert stream.completed(capture.snapshot())


def test_adult_previews_require_global_permission_and_each_users_opt_in(desk,monkeypatch):
    from functools import partial
    from types import SimpleNamespace
    browser,switch,users=desk
    captured=[]
    async def search(http,words,token='',adult=False):
        captured.append(adult)
        return []
    monkeypatch.setattr(civitai,'search',search)
    changes=switch.front.state.console_settings.changes
    changes.seen('turnstile',{'image_adult_previews':{'value':False}})
    def ask(method,path,**kwargs):
        # The control node app also serves WeightRoom's background polls: use its existing
        # event loop rather than sharing its clients and stores across TestClient loops.
        async def request():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=switch.front),base_url='http://front:8442') as client:
                return await client.request(method,path,**kwargs)
        return browser.portal.call(request)
    api=SimpleNamespace(get=partial(ask,'GET'),post=partial(ask,'POST'))
    sign_in(browser,'jordan')
    jordan={'authorization':'Bearer '+browser.cookies['weightroom']}
    setting='/loadcoach/settings/turnstile'
    preferences='/mirrorwall/preferences'
    searches=('/turnstile/artifacts/hub?source=civitai&search=style&adult=true&adult=true',
              '/turnstile/artifacts/hub?source=civitai&search=style&adult=true',
              '/turnstile/artifacts/%68ub?source=civitai&search=style&adult=true')
    assert api.get(preferences,headers=jordan).json()=={'adult_previews':False,'adult_previews_allowed':False}
    assert 'id="mw-adult"' not in browser.get('/civitai').text
    assert api.post(preferences,headers=jordan,json={'adult_previews':True}).status_code==403
    for path in searches:assert api.get(path,headers=jordan).status_code==200
    assert captured==[False]*len(searches)
    assert api.post(setting,headers=jordan,json={'image_adult_previews':'true'}).status_code==400
    assert api.post(setting,headers=jordan,json={'image_adult_previews':True}).status_code==200
    assert 'id="mw-adult"' not in browser.get('/civitai').text
    assert 'id="mw-adult"' in browser.get('/account/workspace').text
    # Global permission alone does not opt anyone in, even through a forged query.
    assert api.get(searches[0],headers=jordan).status_code==200 and captured[-1] is False
    assert browser.post('/mirrorwall-api/preferences',json={'adult_previews':True}).json()['adult_previews'] is True
    for path in searches:assert api.get(path,headers=jordan).status_code==200
    assert captured[-len(searches):]==[True]*len(searches)
    sign_in(browser,'sam')
    sam={'authorization':'Bearer '+browser.cookies['weightroom']}
    assert browser.get('/mirrorwall-api/preferences').json()['adult_previews'] is False
    assert api.get(searches[1],headers=sam).status_code==200 and captured[-1] is False
    assert api.get(preferences,headers=jordan).json()['adult_previews'] is True
    # Disabling the global policy takes effect immediately without deleting opt-ins.
    assert api.post(setting,headers=jordan,json={'image_adult_previews':False}).status_code==200
    assert 'id="mw-adult"' not in browser.get('/civitai').text
    assert api.get(preferences,headers=jordan).json()['adult_previews'] is False
    assert api.get(searches[0],headers=jordan).status_code==200 and captured[-1] is False
    assert api.post(setting,headers=jordan,json={'image_adult_previews':True}).status_code==200
    assert api.get(preferences,headers=jordan).json()['adult_previews'] is True
    reset=api.post(setting,headers=jordan,json={'image_adult_previews':None})
    assert reset.status_code==200,reset.text
    assert api.get(preferences,headers=jordan).json()['adult_previews_allowed'] is False
    sign_in(browser,'pat')
    plain={'authorization':'Bearer '+browser.cookies['weightroom']}
    assert api.post(setting,headers=plain,json={'image_adult_previews':True}).status_code==403


def test_the_json_sweep_lists_every_key_the_server_accepts(desk):
    from mirrorwall.model import SWEEP_FIELDS
    browser, switch, users = desk
    sign_in(browser, 'jordan')
    text = browser.get('/chat/images').text
    keys = text.split('id="mw-sweep-keys-label"', 1)[1].split('</ul>', 1)[0]
    assert all(f'<code>{key}</code>' in keys for key, _ in SWEEP_FIELDS)
    assert [key for key, _ in SWEEP_FIELDS] == ['seed', 'steps', 'guidance', 'cfg_scale', 'width', 'height', 'sampler', 'scheduler']


def test_browser_pages_assets_and_mutations_require_current_identity_and_origin(desk):
    browser, switch, users = desk
    assert browser.get('/chat/images', follow_redirects=False).status_code == 303
    sign_in(browser, 'jordan')
    answer = browser.get('/chat/images')
    assert answer.status_code == 200 and 'Image generation' in answer.text
    # The model pages are React console pages, started from the console API.
    for path in ('/models/images', '/models/images/workflows'):
        assert browser.get(path).status_code == 200, path
    assert browser.get('/api/v1/media-models?kind=image').json()['manage'] is True
    assert browser.get('/mirrorwall-static/images.js').status_code == 200
    created = browser.post('/mirrorwall-api/assets', json={'b64_json':base64.b64encode(image_bytes()).decode(),'filename':'ref.png'})
    assert created.status_code == 201, created.text
    identifier = created.json()['id']
    assert browser.get('/mirrorwall-api/assets/'+identifier+'/thumbnail').status_code == 200
    assert browser.delete('/mirrorwall-api/assets/'+identifier, headers={'origin':'https://elsewhere.example'}).status_code == 403
    sign_in(browser, 'pat')
    assert browser.get('/mirrorwall-api/assets/'+identifier+'/content').status_code == 404
    assert browser.get('/models/images').status_code == 403
    assert browser.get('/models/images/workflows').status_code == 200  # anyone keeps their own workflows
    assert browser.get('/api/v1/media-models?kind=image').json()['manage'] is False
    assert browser.get('/api/v1/media-models?kind=video').status_code == 403
    assert browser.delete('/mirrorwall-api/assets/'+identifier).status_code == 404
    sign_in(browser, 'jordan')
    assert browser.delete('/mirrorwall-api/assets/'+identifier).json()['deleted']


def test_selected_image_zip_preserves_bytes_ownership_and_temporary_privacy(desk):
    browser, switch, users = desk
    sign_in(browser, 'jordan')
    store = switch.front.state.mirrorwall.store
    owner = users.by_name('jordan').identity
    one = store.save(owner, image_bytes(), kind='output')
    quiet = store.save(owner, image_bytes(), kind='output', temporary=True)
    other = store.save(users.by_name('pat').identity, image_bytes(), kind='output')
    endpoint = '/mirrorwall-api/assets/download'
    result = browser.post(endpoint, json={'ids': [one['id'], quiet['id'], one['id']]})
    assert result.status_code == 200 and result.headers['content-type'] == 'application/zip'
    assert result.headers['x-suite-image-temporary'] == '1'
    assert 'no-store' in result.headers['cache-control']
    with zipfile.ZipFile(io.BytesIO(result.content)) as archive:
        assert archive.namelist() == [one['id']+'.png', quiet['id']+'.png']
        assert all(archive.read(name) == image_bytes() for name in archive.namelist())
    assert not store.path(quiet['id']).exists()
    assert browser.post(endpoint, json={'ids': [one['id'], other['id']]}).status_code == 404
    assert browser.post(endpoint, json={'ids': [one['id']]}, headers={'origin': 'https://elsewhere.example'}).status_code == 403
    for ids in ([], ['../private'], [True], [one['id']]*201):
        assert browser.post(endpoint, json={'ids': ids}).status_code == 400
    sign_in(browser, 'pat')
    assert browser.post(endpoint, json={'ids': [one['id']]}).status_code == 404
    assert store.asset(owner, one['id']) is not None


@pytest.mark.parametrize('width', [1440, 390])
def test_civitai_preview_choice_is_saved_in_user_workspace(desk, monkeypatch, width):
    from test_console_browser import browser_context, playwright
    server, switch, _ = desk
    policy = [True]
    monkeypatch.setattr(switch.front.state.mirrorwall, 'adult_previews_allowed', lambda: policy[0])
    sign_in(server, 'jordan')
    assert server.post('/account/preferences/images', headers={'origin': 'https://other.test'}, data={'mw-adult': 'on'}).status_code == 403
    with playwright.sync_playwright() as engine:
        browser, page = browser_context(engine, server)
        page.set_viewport_size({'width': width, 'height': 1000})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://console.test/civitai')
        assert page.get_by_label('Enable adult previews', exact=True).count() == 0
        page.get_by_role('link', name='My preview preferences', exact=True).click()
        adult = page.get_by_label('Enable adult previews', exact=True)
        playwright.expect(adult).not_to_be_checked()
        adult.check()
        page.get_by_role('button', name='Save preview preferences', exact=True).click()
        playwright.expect(adult).to_be_checked()
        assert server.get('/mirrorwall-api/preferences').json()['adult_previews'] is True
        assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
        policy[0] = False
        page.goto('http://console.test/account/workspace')
        assert adult.count() == 0
        playwright.expect(page.get_by_text('Adult previews are disabled in system settings.', exact=True)).to_be_visible()
        refused = server.post('/account/preferences/images', data={'mw-adult': 'on'})
        assert refused.status_code == 400 and 'Adult previews are disabled' in refused.text
        policy[0] = True
        page.goto('http://console.test/account/workspace')
        playwright.expect(adult).to_be_checked()
        adult.uncheck()
        page.get_by_role('button', name='Save preview preferences', exact=True).click()
        playwright.expect(adult).not_to_be_checked()
        assert server.get('/mirrorwall-api/preferences').json()['adult_previews'] is False
        assert not errors, errors
        browser.close()
    sign_in(server, 'pat')
    assert 'id="mw-adult"' not in server.get('/account/workspace').text
    assert server.post('/account/preferences/images', data={'mw-adult': 'on'}).status_code == 403


def test_sweeps_expand_to_bounded_sequential_image_lines():
    from mirrorwall.front import Front
    front=Front(None,None,None)
    rows=front.lines({'request':{'model':'flux','prompt':'A boat','n':2},'sweep':{'seed':[40,50],'steps':[6,12]},'references':['private-ref']})
    assert len(rows)==8
    assert [(row['body']['seed'],row['body']['steps']) for row in rows]==[(40,6),(41,6),(40,12),(41,12),(50,6),(51,6),(50,12),(51,12)]
    assert all(row['body']['n']==1 and row['body']['reference_asset_ids']==['private-ref'] for row in rows)
    with pytest.raises(ValueError,match='128'):
        front.lines({'request':{'model':'flux','prompt':'A boat','n':8},'sweep':{'seed':list(range(32))}})


def test_private_asset_pagination_cannot_cross_owners(desk):
    browser,switch,users=desk
    sign_in(browser,'jordan')
    one=browser.post('/mirrorwall-api/assets',json={'b64_json':base64.b64encode(image_bytes()).decode()}).json()
    assert browser.get('/mirrorwall-api/assets?kind=reference').json()['assets'][0]['id']==one['id']
    assert browser.get('/mirrorwall-api/assets?kind=reference&before=0').json()['assets']==[]
    assert browser.get('/mirrorwall-api/assets?before=nan').status_code==400
    sign_in(browser,'pat')
    assert browser.get('/mirrorwall-api/assets?kind=reference').json()['assets']==[]


def test_image_models_remain_available_without_entering_language_chat(desk,tmp_path,monkeypatch):
    from engines.contracts import Installation
    from engines import engine_for
    from loadcoach.models import Models
    browser,switch,users=desk
    monkeypatch.setattr(engine_for('sdcpp'),'installation',lambda config:Installation('sdcpp',True,'sd-server'))
    Models(str(tmp_path/'loadcoach.db')).put('image-only',{'engine':'sdcpp','flags':{'model':str(tmp_path/'image.gguf'),'ctx-size':0},'gpus':1,'sdcpp':{'family':'flux2-klein','components':{'text_encoder':str(tmp_path/'te.gguf'),'vae':str(tmp_path/'vae.gguf')}}})
    sign_in(browser,'jordan')
    page=browser.get('/chat')
    assert page.status_code==200
    assert '<option value="image-only">' not in page.text
    from starlette.testclient import TestClient
    me=TestClient(switch.front).get('/loadcoach/me',headers={'authorization':'Bearer '+browser.cookies['weightroom']}).json()
    assert 'image-only' in me['models']
    assert me['chat']['models']['image-only']['image_generation']


def test_a_file_that_is_not_an_image_says_so_plainly():
    """Not PIL's text, which names a Python object at a memory address (QA-085)."""
    from mirrorwall.store import Store
    with pytest.raises(ValueError) as refused:
        Store.decoded(b'plain text, not an image')
    assert str(refused.value) == 'This file could not be read as an image. Choose a PNG, JPEG or WebP image.'


@pytest.mark.parametrize('family,alignment', [('sdxl', 16), ('qwen-image-2.1', 32), ('flux2-dev', 16)])
def test_image_discovery_bounds_use_generation_validation(family, alignment):
    from mirrorwall.requests import checked_request, image_parameters

    settings = {'sdcpp': {'family': family}}
    fields = image_parameters(settings)
    width, height = fields['width'], fields['height']
    assert width['step'] == height['step'] == alignment
    base = {'model': 'image', 'prompt': 'A sky', 'height': height['min']}
    edges = {'width': width['max'], 'steps': fields['steps']['max'],
             'guidance': fields['guidance']['max'], 'cfg_scale': fields['cfg_scale']['max'],
             'sampler': fields['sampler'][-1], 'scheduler': fields['scheduler'][-1]}
    assert checked_request({**base, **edges}, settings)['width'] == width['max']
    for name, value in [('width', width['max'] + alignment), ('width', width['min'] + 1),
                        ('steps', fields['steps']['max'] + 1), ('guidance', fields['guidance']['max'] + 1),
                        ('cfg_scale', fields['cfg_scale']['max'] + 1)]:
        with pytest.raises(ValueError):
            checked_request({**base, **edges, name: value}, settings)
