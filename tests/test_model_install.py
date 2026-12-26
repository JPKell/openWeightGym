"""Storage preflight, verified installation and per-node/global model configuration."""
import asyncio
from copy import deepcopy
import json
from pathlib import Path
import time
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from front_helpers import loadcoach_through, machine_key
from loadcoach import statement
from loadcoach.files import SPARE
from loadcoach.groups import Group
from loadcoach.users import Users
from turnstile.app import Settings, build_app
from turnstile.model_configuration import generation, with_generation
from turnstile.model_install import execute, plan
from test_two_machines import Two
from test_weightroom import change_model, desk, gguf, model_view, sign_in


def node(name, files=(), free=10 * SPARE):
    return {'name': name, 'answering': True, 'files': list(files), 'places': [
        {'name': 'llm', 'folder': '/' + name + '/models/llm', 'free': free, 'filesystem': '1'}]}


def test_bundle_space_preflight_counts_every_file_and_preserves_storage():
    files = [{'path': '/front/models/llm/' + name, 'size': SPARE, 'place': 'llm'} for name in ('weights.gguf', 'projector.gguf')]
    settings = {'flags': {'model': files[0]['path'], 'mmproj': files[1]['path'], 'ctx-size': 8192}, 'gpus': 'any'}
    with pytest.raises(ValueError, match='Not enough model storage space on cpu .*No files or models were changed'):
        plan(settings, [node('front', files), node('cpu', free=2 * SPARE)], 'cpu', 'front')
    prepared = plan(settings, [node('front', files), node('cpu')], 'cpu', 'front')
    assert [(step['source'], step['node'], step['path']) for step in prepared['steps']] == [
        ('front', 'cpu', '/cpu/models/llm/weights.gguf'), ('front', 'cpu', '/cpu/models/llm/projector.gguf')]  # one copy each, no staging
    assert prepared['settings']['flags']['model'] == '/cpu/models/llm/weights.gguf'
    assert prepared['settings']['flags']['mmproj'] == '/cpu/models/llm/projector.gguf'
    assert settings['flags']['model'] == '/front/models/llm/weights.gguf'


def test_a_file_already_in_the_destination_storage_is_used_where_it_is():
    here = {'path': '/cpu/models/llm/weights.gguf', 'size': SPARE, 'place': 'llm'}
    elsewhere = {**here, 'path': '/front/models/llm/weights.gguf'}
    settings = {'flags': {'model': here['path'], 'ctx-size': 2048}, 'gpus': 0}
    prepared = plan(settings, [node('front', [elsewhere]), node('cpu', [here], free=0)], 'cpu', 'front')
    assert prepared['steps'] == [] and prepared['settings']['flags']['model'] == here['path']  # no copy, so no room is needed


def test_bundle_cannot_merge_different_sources_into_one_destination_file():
    first = {'path':'/first/models/llm/same.gguf','size':100,'place':'llm'}
    second = {**first,'path':'/second/models/llm/same.gguf'}
    settings = {'flags':{'model':first['path'],'mmproj':second['path'],'ctx-size':2048},'gpus':0}
    with pytest.raises(ValueError,match='would collide'):
        plan(settings,[node('first',[first]),node('second',[second]),node('cpu')],'cpu')


def test_audio_discovery_includes_package_data_but_preserves_installation_receipts(tmp_path):
    from loadcoach.files import model_files_in
    folder=tmp_path/'audio'; package=folder/'package';package.mkdir(parents=True)
    for name in ('model.gguf','tokenizer.json','.suite-package-fixture.json'):
        (package/name).write_text('fixture')
    assert {file.name for file in model_files_in(str(folder))} == {'model.gguf','tokenizer.json'}


def test_hash_conflict_prevents_every_copy_even_with_equal_sizes():
    source = {'path': '/front/models/llm/a.gguf', 'size': 100, 'place': 'llm'}
    there = {**source, 'path': '/cpu/models/llm/a.gguf'}
    settings = {'flags': {'model': source['path'], 'ctx-size': 2048}, 'gpus': 0}
    prepared = plan(settings, [node('front', [source]), node('cpu', [there])], 'cpu', 'front')
    calls = []
    async def digest(machine, path):
        return 'different' if machine == 'cpu' else 'source'
    async def copy(*args):
        calls.append(args)
    with pytest.raises(ValueError, match='SHA-256'):
        asyncio.run(execute(prepared, digest, copy, {}))
    assert calls == []


def test_generation_merge_keeps_destination_loading_flags_and_context():
    source = {'flags': {'model': '/a.gguf', 'temp': .2, 'reasoning': 'off', 'ctx-size': 32000, 'parallel': 4}, 'gpus': ['CUDA0']}
    target = {'flags': {'model': '/b.gguf', 'temp': .8, 'top-k': 40, 'ctx-size': 4096, 'parallel': 1,
                        'threads': 8, 'cache-type-k': 'q8_0'}, 'gpus': 0}
    merged = with_generation(target, generation(source))
    assert merged['gpus'] == 0 and merged['flags']['ctx-size'] == 4096 and merged['flags']['parallel'] == 1
    assert merged['flags']['threads'] == 8 and merged['flags']['cache-type-k'] == 'q8_0'
    assert merged['flags']['temp'] == .2 and merged['flags']['reasoning'] == 'off' and 'top-k' not in merged['flags']


def test_install_on_the_node_that_stores_the_file_loads_it_in_place_and_creates_the_model(tmp_path, monkeypatch):
    storage = tmp_path / 'models' / 'llm'
    storage.mkdir(parents=True)
    file = Path(gguf(storage / 'tiny.gguf', general__architecture='tiny'))
    original = file.read_bytes()
    users = Users(str(tmp_path / 'accounts.db'), {'manager': Group(can=frozenset({'manage-models'}))})
    users.add('manager', 'manager')
    headers = {'authorization': 'Bearer ' + users.new_key('manager')}
    monkeypatch.setattr('loadcoach.app.room', lambda folder: {'total': 10 * SPARE, 'free': 0, 'filesystem': 'same'})  # nothing is copied, so no room is needed
    with loadcoach_through(tmp_path, users, places={'llm': str(storage)},
                           llama_server='/bin/true', gpus=('CUDA0',), data=str(tmp_path)) as front:
        response = front.post('/turnstile/models/install', headers=headers, json={'name':'tiny', 'machine':'compute',
                              'source_machine':'compute', 'settings':{'flags':{'model':str(file), 'ctx-size':2048}, 'gpus':0}})
        assert response.status_code == 202, response.text
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            job = front.get('/turnstile/artifacts/distributions', headers=headers).json()['distributions'][-1]
            if job['state'] in ('complete', 'failed'):
                break
            time.sleep(.05)
        assert job['state'] == 'complete', job
        model = front.get('/loadcoach/models', headers=headers).json()['models'][0]
        assert model['flags']['model'] == str(file)
    assert [one.name for one in storage.iterdir()] == ['tiny.gguf'] and file.read_bytes() == original


def test_global_save_synchronizes_signed_nodes_but_loading_changes_remain_local(tmp_path):
    users = Users(str(tmp_path / 'accounts.db'), {'manager': Group(can=frozenset({'manage-models'}))})
    users.add('manager', 'manager')
    headers = {'authorization':'Bearer ' + users.new_key('manager')}
    primary_key = machine_key(tmp_path)
    rig_key = str(tmp_path / 'rig.key'); statement.replace_key(rig_key, 'r' * 40)
    states = {'compute':{'flags':{'model':'/gpu/a.gguf','ctx-size':8192,'parallel':4,'temp':.7},'gpus':['CUDA0']},
              'rig':{'flags':{'model':'/cpu/a.gguf','ctx-size':2048,'parallel':1,'temp':.7,'threads':8},'gpus':0}}
    offline = []
    def worker(name, key):
        async def answer(request):
            if request.url.path == '/loadcoach/models':
                if name in offline:
                    return JSONResponse({'error':{'message':'offline'}},503)
                return JSONResponse({'models':[{'name':'a','model_id':name,'sha256':'a'*64,**states[name]}], 'cards':['CUDA0'], 'defaults':{}})
            if request.url.path == '/loadcoach/models/a':
                states[name] = json.loads(await request.body())
                return JSONResponse({'name':'a',**states[name]})
            return JSONResponse({'error':{'message':'unused fixture endpoint'}},404)
        return statement.Statements(Starlette(routes=[Route('/{path:path}', answer, methods=['GET','POST'])]),key)
    wire = Two(worker('compute', primary_key), worker('rig', rig_key))
    settings = Settings(compute='compute', data=str(tmp_path), machine_key_file=primary_key,
                        machines={'rig':{'compute':'http://compute:9442','machine_key_file':rig_key}})
    with TestClient(build_app(settings, httpx.AsyncClient(transport=wire), users=users), base_url='http://front:8442') as front:
        path = '/turnstile/machines/compute/model-api/models/a'
        changed = deepcopy(states['compute']); changed['flags'].update(temp=.2, reasoning='off', **{'ctx-size':16000})
        response = front.post(path, headers=headers, json=changed)
        assert response.status_code == 200, response.text
        assert states['rig']['gpus'] == 0 and states['rig']['flags']['ctx-size'] == 2048 and states['rig']['flags']['parallel'] == 1
        assert states['rig']['flags']['temp'] == .2 and states['rig']['flags']['reasoning'] == 'off'
        offline.append('rig')
        local = deepcopy(states['compute']); local['flags']['ctx-size'] = 24000
        assert front.post(path, headers=headers, json=local).status_code == 200
        global_change = deepcopy(local); global_change['flags']['temp'] = .9
        refused = front.post(path, headers=headers, json=global_change)
        assert refused.status_code == 409 and states['compute']['flags']['temp'] == .2


def test_catalogue_pills_and_node_settings_render_for_every_model_type(desk, tmp_path):
    from loadcoach.models import Models
    browser, _, _ = desk
    library = Models(str(tmp_path / 'loadcoach.db'))
    for name, engine in [('language','llama_cpp'), ('picture','sdcpp'), ('song','audiocpp')]:
        settings = {'engine':engine,'flags':{'model':gguf(tmp_path / (name+'.gguf')),'ctx-size':2048 if engine == 'llama_cpp' else 0},'gpus':0}
        if engine == 'sdcpp': settings['sdcpp'] = {'family':'sdxl','split_mode':'single'}
        if engine == 'audiocpp': settings['audiocpp'] = {'family':'ace_step','kind':'music','path':settings['flags']['model']}
        library.put(name,settings)
    sign_in(browser,'jordan')
    for kind, included, excluded in [('llm','language','picture'),('image','picture','song'),('audio','song','language')]:
        listed = browser.get('/api/v1/models', params={'kind': kind})
        assert listed.status_code == 200
        names = [row['name'] for row in listed.json()['catalogue']['rows']]
        assert included in names and excluded not in names
        if kind == 'llm':  # an installation that is not there cannot be retried, and says why
            missing = browser.post('/api/v1/model-installations/missing/retry')
            assert missing.status_code >= 400 and missing.json()['error']['message']
        detail = browser.get('/models/'+included)
        assert detail.status_code == 200, detail.text
        view = model_view(browser, '/models/'+included)
        assert view['kind'] == ('llm' if kind == 'llm' else 'multimedia') and view['may_manage']  # Copy or move, or Add model to node
        if kind != 'llm':
            assert [bench['id'] for bench in view['scores']['benchmarks']] == ['load']  # Load-time measurements only
            # An image or audio model can be removed from its own page, keeping its files (QA-084).
            removed = change_model(browser, '/models/'+included, do='remove', engine=view['model']['engine'])
            said = parse_qs(urlsplit(removed.json()['href']).query)['said'][0]
            assert said == 'Removed '+included+'. Its file is left where it is.' and library.get(included) is None

@pytest.mark.parametrize('engine', ['sdcpp', 'audiocpp'])
def test_multimedia_benchmarks_allow_loading_and_refuse_other_work(tmp_path, engine):
    from engines import engine_for
    from test_benchmarks import queue_fixture
    app, submitted = queue_fixture(tmp_path, capabilities=engine_for(engine).capabilities({}))
    for definition in app.state.store.definitions():
        app.state.store.configure(definition['id'], True, definition['formula'])
    with TestClient(app) as client:
        headers = {'authorization':'Bearer test'}
        for benchmark in ('context', 'speed', 'reasoning'):
            refused = client.post('/benchmarks',headers=headers,json={'benchmark':benchmark,'models':['small']})
            assert refused.status_code == 400, refused.text
            assert not submitted
        loaded = client.post('/benchmarks',headers=headers,json={'benchmark':'load','models':['small']})
        assert loaded.status_code == 202, loaded.text
        outstanding = client.post('/benchmarks/outstanding',headers=headers,json={'model':'small'})
        assert outstanding.status_code == 202, outstanding.text
        assert {task['metadata']['benchmark'] for task in submitted} == {'load'}


def test_image_loading_waits_for_native_weights_without_generation():
    from mirrorwall.runtime import create_app
    import httpx
    class Native:
        starts = 0
        # The native server's own capability report, read once its components are ready.
        client = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={'path': request.url.path})),
                                   base_url='http://native')
        async def start(self):
            self.starts += 1
        async def stop(self):
            pass
    native = Native()
    with TestClient(create_app({'token':'private'},native)) as client:
        headers = {'authorization':'Bearer private'}
        assert client.get('/health',headers=headers).status_code == 200 and native.starts == 0
        assert client.post('/load').status_code == 401 and native.starts == 0
        result = client.post('/load',headers=headers)
        assert result.json()['loaded'] and not result.json()['context_available'] and native.starts == 1
        assert result.json()['runtime_capabilities'] == {'path': '/sdcpp/v1/capabilities'}


@pytest.mark.parametrize('engine', ['sdcpp','audiocpp'])
def test_multimedia_probe_uses_runner_load_and_cleanup_only(engine):
    from types import SimpleNamespace
    from engines.llama_cpp.probes import Probes
    settings = {'engine':engine,'flags':{'model':'/fixture.gguf','ctx-size':0},'gpus':0,engine:{}}
    calls=[]; servers={}
    async def start(server):
        calls.append('start');server.process=SimpleNamespace(pid=1234,returncode=None);server.url='http://fixture'
    async def stop(server):
        calls.append('stop')
    async def post(url,**kwargs):
        calls.append(url)
        return httpx.Response(200,json={'loaded':True},request=httpx.Request('POST',url))
    def resident(server):
        server.rss_peak_mib=server.rss_mib=100
    runner=SimpleNamespace(models=SimpleNamespace(get=lambda name:settings,fingerprint=lambda settings,name:'mark'),
        fit=lambda *args:(settings,(),[]),servers=servers,start=start,stop=stop,sample_resident=resident,
        assert_cpu_memory=lambda *args,**kwargs:None,client=SimpleNamespace(post=post))
    probes=Probes(runner,lambda:False,lambda task:True)
    task={'id':'task','model':'model','fingerprint':'mark','subject':{'settings':settings}}
    result=asyncio.run(probes.load_sample(task,{'context':0,'inputs':0,'outputs':0}))
    assert result['values']['success'] and result['values']['context_available'] is False
    assert calls == (['start','http://fixture/load','stop'] if engine=='sdcpp' else ['start','stop'])
    assert servers == {}
    with pytest.raises(ValueError,match='load-only'):
        asyncio.run(probes.load_sample(task,{'context':128,'inputs':64,'outputs':1}))


@pytest.mark.parametrize('failure', [None, 'sha256', 'receiver'])
def test_cross_node_install_streams_into_the_verified_atomic_receiver(tmp_path, failure):
    import hashlib
    from starlette.responses import Response
    from spotter.app import Settings as SpotterSettings, build_app as build_spotter
    source, destination = tmp_path/'source', tmp_path/'destination'
    source.mkdir(); destination.mkdir()
    content = b'fixture model bytes'
    (source/'weights.gguf').write_bytes(content)
    users = Users(str(tmp_path/'accounts.db'), {'manager':Group(can=frozenset({'manage-models'}))})
    users.add('manager','manager')
    headers = {'authorization':'Bearer '+users.new_key('manager')}
    primary_key=machine_key(tmp_path); rig_key=str(tmp_path/'rig.key');statement.replace_key(rig_key,'r'*40)
    created=[]
    def worker(name, folder, key):
        async def answer(request):
            if request.url.path == '/loadcoach/files':
                return JSONResponse({'places':[{'name':'llm','folder':str(folder),'free':10*SPARE,'filesystem':'one'}],
                    'files':[{'path':str(file),'size':file.stat().st_size,'place':'llm'} for file in folder.glob('*.gguf')]})
            if request.url.path == '/loadcoach/models':
                rows = [{'name':'source','model_id':'source-id','flags':{'model':str(source/'weights.gguf'),'ctx-size':8192,'temp':.9},'gpus':['CUDA0']}] if name == 'compute' else []
                return JSONResponse({'models':rows,'cards':['CUDA0'],'defaults':{}})
            if request.url.path == '/loadcoach/engines':
                return JSONResponse({'engines':[{'id':'llama_cpp','enabled':True,'available':True}]})
            if request.url.path == '/loadcoach/files/hash':
                file=Path(request.query_params['path'])
                if file.parent != folder or not file.is_file():return JSONResponse({'error':{'message':'missing'}},404)
                return JSONResponse({'sha256':hashlib.sha256(file.read_bytes()).hexdigest()})
            if request.url.path == '/loadcoach/files/content':
                assert request.query_params['path']==str(source/'weights.gguf')
                return Response(b'corrupt model bytes' if failure == 'sha256' else content,media_type='application/octet-stream')
            if request.url.path == '/loadcoach/models/copied':
                settings=json.loads(await request.body())
                assert Path(settings['flags']['model']).read_bytes()==content
                created.append(settings)
                return JSONResponse(settings,201)
            return JSONResponse({'error':{'message':'unused fixture endpoint'}},404)
        return statement.Statements(Starlette(routes=[Route('/{path:path}',answer,methods=['GET','POST'])]),key)
    receiver = build_spotter(SpotterSettings(services={},database=str(tmp_path/'spotter.db'), history=str(tmp_path/'history.db'),
        machine_key_file=rig_key,places={'llm':str(destination)}))
    class Wire(httpx.AsyncBaseTransport):
        wires = {8442:httpx.ASGITransport(app=worker('compute',source,primary_key)),
                 9442:httpx.ASGITransport(app=worker('rig',destination,rig_key)),9444:httpx.ASGITransport(app=receiver)}
        async def handle_async_request(self,request):
            if request.url.port == 9444 and failure == 'receiver':
                raise httpx.ConnectTimeout('Spotter port blocked', request=request)
            return await self.wires[request.url.port].handle_async_request(request)
    settings=Settings(compute='compute',data=str(tmp_path),machine_key_file=primary_key,ports=(8442,8443,8444),
        machines={'rig':{'compute':'http://compute:9442','spotter':'http://compute:9444','machine_key_file':rig_key}})
    with TestClient(build_app(settings,httpx.AsyncClient(transport=Wire()),users=users),base_url='http://front:8442') as front:
        result=front.post('/turnstile/models/install',headers=headers,json={'name':'copied','machine':'rig','source_machine':'compute','source_model_id':'source-id',
            'settings':{'flags':{'model':str(source/'weights.gguf'),'ctx-size':2048,'temp':.1},'gpus':0,'order':10}})
        assert result.status_code==202,result.text
        deadline=time.monotonic()+5
        while time.monotonic()<deadline:
            job=front.get('/turnstile/artifacts/distributions',headers=headers).json()['distributions'][-1]
            if job['state'] in ('failed','complete'):break
            time.sleep(.05)
        assert job['state']==('failed' if failure else 'complete'),job
        assert bool(created) is (failure is None)
        if failure == 'receiver':
            assert job['done'] == 0 and 'Spotter at http://compute:9444' in job['why'] and 'firewall' in job['why']
            assert front.get('/turnstile/machines/rig/model-api/models', headers=headers).status_code == 200
        if created:
            assert created[0]['flags']['temp'] == .9 and created[0]['flags']['ctx-size'] == 2048 and created[0]['gpus'] == 0
        assert (destination/'weights.gguf').exists() is (failure is None)
        assert not list(destination.glob('*.part'))
        assert (source/'weights.gguf').read_bytes()==content


def test_installations_that_need_one_file_on_one_node_copy_it_once():
    stored = {'path': '/front/models/llm/weights.gguf', 'size': SPARE, 'place': 'llm'}
    settings = {'flags': {'model': stored['path'], 'ctx-size': 2048}, 'gpus': 0}
    nodes = [node('front', [stored]), node('cpu'), node('gpu')]
    plans = [plan(settings, nodes, each, 'front') for each in ('cpu', 'cpu', 'gpu')]  # two models on cpu, one on gpu
    placed = {('front', stored['path']): 'fixture-sha'}
    transfers = []
    async def digest(machine, path):
        await asyncio.sleep(0)
        if (machine, path) not in placed:
            raise ValueError(f'Could not verify {path} on {machine}.')
        return placed[(machine, path)]
    async def transfer(step, wanted, job):
        transfers.append(step['node'])
        await asyncio.sleep(0)  # the other installation runs meanwhile, and must wait rather than copy again
        placed[(step['node'], step['path'])] = wanted
    locks = {}
    def claim(machine, path):
        return locks.setdefault((machine, path), asyncio.Lock())
    async def all_three():
        return await asyncio.gather(*(execute(one, digest, transfer, {}, claim) for one in plans))
    results = asyncio.run(all_three())
    assert sorted(transfers) == ['cpu', 'gpu']
    assert [one['flags']['model'] for one in results] == ['/cpu/models/llm/weights.gguf'] * 2 + ['/gpu/models/llm/weights.gguf']


@pytest.mark.parametrize('taken', [False, True])
def test_one_request_installs_a_model_on_several_nodes_or_on_none(tmp_path, taken):
    import hashlib
    from starlette.responses import Response
    from spotter.app import Settings as SpotterSettings, build_app as build_spotter
    source, destination = tmp_path/'source', tmp_path/'destination'
    source.mkdir(); destination.mkdir()
    content = b'fixture model bytes'
    (source/'weights.gguf').write_bytes(content)
    users = Users(str(tmp_path/'accounts.db'), {'manager':Group(can=frozenset({'manage-models'}))})
    users.add('manager','manager')
    headers = {'authorization':'Bearer '+users.new_key('manager')}
    primary_key=machine_key(tmp_path); rig_key=str(tmp_path/'rig.key');statement.replace_key(rig_key,'r'*40)
    created=[]
    def worker(name, folder, key):
        async def answer(request):
            if request.url.path == '/loadcoach/files':
                return JSONResponse({'places':[{'name':'llm','folder':str(folder),'free':10*SPARE,'filesystem':'one'}],
                    'files':[{'path':str(file),'size':file.stat().st_size,'place':'llm'} for file in folder.glob('*.gguf')]})
            if request.url.path == '/loadcoach/models':
                # With `taken`, the second node has a model of that name already, so neither node may start.
                rows = [{'name':'copied','model_id':'old','flags':{'model':'/elsewhere.gguf','ctx-size':2048},'gpus':0}] if taken and name == 'rig' else []
                return JSONResponse({'models':rows,'cards':['CUDA0'],'defaults':{}})
            if request.url.path == '/loadcoach/engines':
                return JSONResponse({'engines':[{'id':'llama_cpp','enabled':True,'available':True}]})
            if request.url.path == '/loadcoach/files/hash':
                file=Path(request.query_params['path'])
                if file.parent != folder or not file.is_file():return JSONResponse({'error':{'message':'missing'}},404)
                return JSONResponse({'sha256':hashlib.sha256(file.read_bytes()).hexdigest()})
            if request.url.path == '/loadcoach/files/content':
                return Response(content,media_type='application/octet-stream')
            if request.url.path == '/loadcoach/models/copied':
                settings=json.loads(await request.body())
                assert Path(settings['flags']['model']).read_bytes()==content
                created.append(name)
                return JSONResponse(settings,201)
            return JSONResponse({'error':{'message':'unused fixture endpoint'}},404)
        return statement.Statements(Starlette(routes=[Route('/{path:path}',answer,methods=['GET','POST'])]),key)
    receiver = build_spotter(SpotterSettings(services={},database=str(tmp_path/'spotter.db'), history=str(tmp_path/'history.db'),
        machine_key_file=rig_key,places={'llm':str(destination)}))
    class Wire(httpx.AsyncBaseTransport):
        wires = {8442:httpx.ASGITransport(app=worker('compute',source,primary_key)),
                 9442:httpx.ASGITransport(app=worker('rig',destination,rig_key)),9444:httpx.ASGITransport(app=receiver)}
        async def handle_async_request(self,request):
            return await self.wires[request.url.port].handle_async_request(request)
    settings=Settings(compute='compute',data=str(tmp_path),machine_key_file=primary_key,ports=(8442,8443,8444),
        machines={'rig':{'compute':'http://compute:9442','spotter':'http://compute:9444','machine_key_file':rig_key}})
    with TestClient(build_app(settings,httpx.AsyncClient(transport=Wire()),users=users),base_url='http://front:8442') as front:
        result=front.post('/turnstile/models/install',headers=headers,json={'name':'copied','machines':['compute','rig','compute'],'source_machine':'compute',
            'settings':{'flags':{'model':str(source/'weights.gguf'),'ctx-size':2048},'gpus':0}})
        if taken:
            assert result.status_code==409 and result.json()['error']['message']=='rig: There is already a model named copied on rig. Nothing was started.'
            assert not front.get('/turnstile/artifacts/distributions',headers=headers).json()['distributions']
        else:
            assert result.status_code==202,result.text
            assert [job['machine'] for job in result.json()['jobs']]==['compute','rig']  # each node once, in the order asked
            deadline=time.monotonic()+5
            while time.monotonic()<deadline:
                jobs=front.get('/turnstile/artifacts/distributions',headers=headers).json()['distributions']
                if all(job['state'] in ('failed','complete') for job in jobs):break
                time.sleep(.05)
            assert [job['state'] for job in jobs]==['complete','complete'],jobs
    assert sorted(created)==([] if taken else ['compute','rig'])
    assert (destination/'weights.gguf').exists() is not taken
    assert (source/'weights.gguf').read_bytes()==content
