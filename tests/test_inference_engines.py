"""C09 extraction contracts exercised with isolated mock engines after test clearance.

Native integration uses openWeightGym's fake server only. No installed engine or model is updated.
"""
import asyncio
import hashlib
import json
import re
import tomllib

import httpx
import pytest
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from engines import catalogue, checked_installations, engine_for
from engines.llama_cpp.adapter import command_line
from loadcoach.config import Config, load_config
from loadcoach.models import Models, base, check_model, kin_base, memory_base
from loadcoach.runner import Runner, Ticket, Refusal
from loadcoach.probes import Probes
from loadcoach.cli import as_toml
from loadcoach import statement
from loadcoach.groups import Group
from loadcoach.users import Users
from turnstile.app import Settings as FrontConfig, build_app as build_front
from front_helpers import machine_key
from test_app import add_user, fake_llama_server, gateway, in_an_empty_folder, model  # noqa: F401
from test_two_machines import Two
from model_form import Form
from test_weightroom import desk, model_view, sign_in  # noqa: F401
from settings_files import write_settings


def test_implicit_llama_selection_preserves_fingerprints_measurements_and_file_revision(tmp_path):
    weights = tmp_path / "weights.gguf"
    weights.write_bytes(b"fingerprint fixture")
    settings = {"gpus": 1, "flags": {"model": str(weights), "ctx-size": 2048}}
    library = Models(str(tmp_path / "models.db"))
    library.put("before", settings)
    stat = weights.stat()
    library.keep_hash(str(weights), hashlib.sha256(weights.read_bytes()).hexdigest(), stat.st_size, stat.st_mtime)
    identity, fingerprint = library.identity("before"), library.fingerprint(library.get("before"), "before")
    library.measured("before", settings, [512])
    explicit = {"engine": "llama_cpp", **settings}
    assert base(settings) == base(explicit)
    assert kin_base(settings) == kin_base(explicit)
    assert memory_base(settings) == memory_base(explicit)
    library.put("before", explicit)
    assert library.identity("before") == identity and library.file_revision("before") == 0
    assert library.fingerprint(library.get("before"), "before") == fingerprint
    assert library.measure("before")["mib"] == [512]
    assert library.stored("before")["engine"] == "llama_cpp"
    exported = tomllib.loads(as_toml("before", explicit))
    assert exported["models"]["before"] == explicit
    library.db.close()


@pytest.mark.parametrize('budget', [True, -1, 1.5, '2048', None, 2**31 + 1])
def test_llama_hybrid_budget_rejects_invalid_values(budget):
    with pytest.raises(ValueError, match='host_ram_mib'):
        check_model('moe', {'flags': {'model': '/model.gguf', 'ctx-size': 512},
                           'gpus': 1, 'host_ram_mib': budget}, ('CUDA0',))


def test_llama_hybrid_launch_resolves_path_and_preserves_native_flags_and_policy(tmp_path, monkeypatch):
    binary = tmp_path / 'llama-server'
    binary.write_text('#!/bin/sh\nexit 0\n')
    binary.chmod(0o755)
    monkeypatch.setenv('PATH', str(tmp_path))
    settings = {'gpus': 1, 'host_ram_mib': 2048, 'flags': {'model': '/model.gguf', 'ctx-size': 512,
                'cpu-moe': True, 'moe-cache-mib': 4096, 'moe-cache-cpu-share': .5}}
    config = Config(gpus=('CUDA0',))
    engine = engine_for(settings)
    launch = engine.launch(config, 1234, settings, ('CUDA0',))
    assert launch.command[0] == str(binary)
    assert '--cpu-moe' in launch.command and '--host_ram_mib' not in launch.command
    assert launch.command[launch.command.index('--moe-cache-cpu-share') + 1] == '0.5'
    assert launch.memory_mib == 2048 and launch.process_group
    assert launch.environment['GGML_CUDA_ENABLE_UNIFIED_MEMORY'] == '0'
    assert tomllib.loads(as_toml('moe', settings))['models']['moe'] == settings
    legacy_settings = {'gpus': 1, 'flags': {'model': '/model.gguf', 'ctx-size': 512}}
    legacy = engine.launch(config, 1234, legacy_settings, ('CUDA0',))
    assert legacy.command[0] == 'llama-server' and not legacy.process_group and legacy.memory_mib == 0


@pytest.mark.parametrize('flags,budget,gpus,reason', [
    ({'cpu-moe': 'yes'}, 2048, 1, 'cpu-moe'),
    ({'n-cpu-moe': True}, 2048, 1, 'n-cpu-moe'),
    ({'n-cpu-moe': -1}, 2048, 1, 'n-cpu-moe'),
    ({'cpu-moe': True, 'moe-cache-mib': 1.5}, 2048, 1, 'moe-cache-mib'),
    ({'cpu-moe': True, 'moe-cache-mib': -1}, 2048, 1, 'moe-cache-mib'),
    ({'moe-cache-cpu-share': float('nan')}, 2048, 1, 'finite number'),
    ({'moe-cache-cpu-share': 10**400}, 2048, 1, 'finite number'),
    ({'moe-cache-cpu-share': True}, 2048, 1, 'finite number'),
    ({'moe-cache-cpu-share': 1.1}, 2048, 1, 'finite number'),
    ({'moe-cache-cpu-share': .5}, 2048, 1, 'positive moe-cache-mib'),
    ({'moe-cache-mib': 512}, 2048, 1, 'requires host experts'),
    ({'cpu-moe': True, 'moe-cache-mib': 512}, 0, 1, 'positive model-level host_ram_mib'),
    ({'cpu-moe': True, 'moe-cache-mib': 512}, 0, 0, 'requires GPU placement'),
])
def test_invalid_native_moe_configuration_is_rejected_before_loading(flags, budget, gpus, reason):
    settings = {'flags': {'model': '/model.gguf', 'ctx-size': 512, **flags}, 'gpus': gpus, 'host_ram_mib': budget}
    with pytest.raises(ValueError, match=reason):
        check_model('moe', settings, ('CUDA0',))


@pytest.mark.parametrize('placement', [{'cpu-moe': True}, {'n-cpu-moe': 12}, {'override-tensor': r'blk\..*\.ffn_.*_exps.*=CPU'}])
def test_native_moe_configuration_accepts_supported_expert_placements(placement):
    check_model('moe', {'flags': {'model': '/model.gguf', 'ctx-size': 512, 'moe-cache-mib': 512,
                                 'moe-cache-cpu-share': 0, **placement},
                        'host_ram_mib': 2048, 'gpus': 1}, ('CUDA0',))


def test_llama_hybrid_budget_round_trips_through_the_scoped_model_api(fake_llama_server):
    with gateway(fake_llama_server, {'example': model('missing.gguf', 0)}) as caller:
        owner = add_user(caller, 'owner', 'admin')
        settings = {'gpus': 1, 'host_ram_mib': 2048,
                    'flags': {'model': 'missing.gguf', 'ctx-size': 512, 'cpu-moe': True, 'moe-cache-mib': 512}}
        response = caller.post('/loadcoach/models/moe?node=compute', headers=owner, json=settings)
        assert response.status_code == 201, response.text
        row = next(one for one in caller.get('/loadcoach/models?node=compute', headers=owner).json()['models'] if one['name'] == 'moe')
        assert row['host_ram_mib'] == 2048 and row['host_ram_budget_mib'] == 2048
        refused = caller.post('/loadcoach/models/moe?node=compute', headers=owner,
                              json={**settings, 'host_ram_mib': 0})
        assert refused.status_code == 400 and 'positive model-level host_ram_mib' in refused.text


def test_engine_registry_is_explicit_and_rejects_unimplemented_engines():
    assert engine_for({}).id == engine_for({"engine": "llama_cpp"}).id == "llama_cpp"
    assert engine_for("strata").installation(Config()).enabled is False
    for invalid in ("missing", None, ["llama_cpp"]):
        with pytest.raises(ValueError, match="Unknown inference engine"):
            engine_for({"engine": invalid})
    with pytest.raises(ValueError, match="absolute path"):
        check_model("example", {"engine": "strata", "flags": {"model": "model.gguf", "ctx-size": 2048}}, ())


def test_engine_node_settings_validate_without_executing_programs(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("Node settings inspection must not execute a program")
    monkeypatch.setattr("asyncio.create_subprocess_exec", forbidden)
    config_file = tmp_path / "loadcoach.toml"
    write_settings(config_file, 'gpus = []\n[engines.llama_cpp]\nenabled = true\nexecutable = "/missing/llama-server"\n')
    configured = load_config(config_file)
    assert configured.llama_server == "/missing/llama-server"
    entry, strata, image, audio, whisper = catalogue(configured)
    assert image["enabled"] is False and image["capabilities"]["image_generation"] is True
    assert audio["enabled"] is False and audio["capabilities"]["audio"] and not audio["capabilities"]["chat"]
    assert strata["enabled"] is False and strata["available"] is False
    assert entry["id"] == "llama_cpp" and entry["available"] is False
    assert not {"matrix_template", "create_template"} & entry["schema"].keys()  # the Add model form and the model page are React
    checked_installations({"strata": {}}, "llama-server")
    for invalid in ({"llama_cpp": {"enabled": "yes"}}, {"llama_cpp": {"shell": "true"}}, {"strata": {"hooks": "unsafe"}}):
        with pytest.raises(ValueError):
            checked_installations(invalid, "llama-server")
    write_settings(config_file, 'gpus = []\nllama_server = "/old/server"\n[engines.llama_cpp]\nexecutable = "/new/server"\n')
    with pytest.raises(SystemExit, match="conflicts"):
        load_config(config_file)


def test_engine_argv_and_environment_preserve_llama_cpu_gpu_and_lora_contracts():
    configured = Config(llama_server="/private/llama-server")
    settings = {"flags": {"model": "model.gguf", "ctx-size": 2048, "flash-attn": "on"},
                "adapters": {"terse": {"file": "terse.gguf", "scale": .5}}}
    launched = engine_for(settings).launch(configured, 54321, settings, ("CUDA0", "CUDA1"))
    assert launched.command == command_line(configured.llama_server, 54321, settings["flags"], ("CUDA0", "CUDA1"), settings["adapters"])
    assert launched.environment["CUDA_DEVICE_ORDER"] == "PCI_BUS_ID"
    assert launched.environment["GGML_CUDA_ENABLE_UNIFIED_MEMORY"] == "0"
    assert launched.environment["GGML_CUDA_DISABLE_GRAPHS"] == "1"
    cpu = engine_for().launch(configured, 54321, {"flags": {"model": "model.gguf", "ctx-size": 512}}, ())
    assert cpu.command[5:7] == ["--device", "none"]


def test_disabled_engine_refuses_before_queueing_or_launching(tmp_path):
    library = Models(str(tmp_path / "models.db"))
    library.put("example", {"gpus": 0, "flags": {"model": "missing.gguf", "ctx-size": 2048}})
    runner = Runner(Config(engines={"llama_cpp": {"enabled": False}}), None, models=library)
    with pytest.raises(Refusal, match="disabled"):
        asyncio.run(runner.acquire(Ticket("example", "owner", "test", "normal")))
    with pytest.raises(ValueError, match="unavailable"):
        Probes(runner, lambda: False, lambda _: True).subject("example")
    assert runner.waiting == [] and runner.servers == {}
    library.db.close()


def test_engine_version_cache_is_scoped_to_installation(monkeypatch, tmp_path):
    first, second = tmp_path / "first", tmp_path / "second"
    first.write_bytes(b"first")
    second.write_bytes(b"second")
    configured = Config(llama_server=str(first))
    runner = Runner(configured, None)
    calls = []
    async def version(executable):
        calls.append(executable)
        return executable
    monkeypatch.setattr(engine_for(), "version", version)
    async def inspect():
        assert await runner.version() == str(first)
        assert await runner.version({"engine": "llama_cpp"}) == str(first)
        configured.llama_server = str(second)
        assert await runner.version() == str(second)
    asyncio.run(inspect())
    assert calls == [str(first), str(second)]
    runner.models.db.close()


def test_engine_catalogue_and_explicit_model_api_keep_permissions(fake_llama_server):
    with gateway(fake_llama_server, {"example": model("missing.gguf", 0)}) as caller:
        owner = add_user(caller, "owner", "admin")
        guest = add_user(caller, "guest", "plain", by=owner)
        assert caller.get("/loadcoach/engines", headers=guest).status_code == 403
        entry, strata, image, audio, whisper = caller.get("/loadcoach/engines", headers=owner).json()["engines"]
        assert image["enabled"] is False
        assert strata["enabled"] is False
        assert entry["id"] == "llama_cpp"
        response = caller.post("/loadcoach/models/explicit", headers=owner,
                               json={"engine": "llama_cpp", "gpus": 0, "flags": {"model": "missing.gguf", "ctx-size": 2048}})
        assert response.status_code == 201
        assert caller.post("/loadcoach/models/invalid", headers=owner,
                           json={"engine": "strata", "gpus": 0, "flags": {"model": "missing.gguf", "ctx-size": 2048}}).status_code == 400


def test_console_model_and_node_forms_use_engine_schema_and_keep_changes_pending(desk, tmp_path):
    browser, _, _ = desk
    sign_in(browser, "jordan")
    offered = browser.get("/api/v1/models/editor", params={"add_to": "compute"}).json()
    assert offered["engine"] == "llama_cpp" and any(one["id"] == "llama_cpp" and one["enabled"] for one in offered["engines"])
    added = browser.post("/api/v1/models", params={"node": "compute"}, json={"fields": {"engine": "llama_cpp", "name": "explicit", "file": "missing.gguf", "ctx": "2048", "cards": "0",
                                                                                        "embedding": False, "reranking": False, "projector": None}})  # unticked boxes, as the Models page sends them
    assert added.status_code == 201 and added.json()["href"] == "/models/explicit?node=compute"
    assert browser.get(added.json()["href"]).status_code == 200
    made = model_view(browser, added.json()["href"])
    # The engine is fixed on the page (sent as a hidden field); the node matrix has a column for compute, the one it configures.
    assert made["engine"]["id"] == "llama_cpp" and ["engine", "llama_cpp"] in Form(made).fields
    assert [(column["machine"], column["selected"]) for column in made["columns"]] == [("compute", True)] and made["node"] == "compute"
    assert set(model_view(browser, added.json()["href"] + "&part=state")) == {"model", "build", "file_href"}  # what the page polls for
    listing = browser.get("/api/v1/models", params={"node": "compute"}).json()
    assert listing["node"] == "compute" and any(row["href"] == "/models/explicit?node=compute" for row in listing["catalogue"]["rows"])
    # desk omits the worker lifespan; the GPU endpoint refreshes its settings report.
    assert browser.post("/api/v1/compute-nodes/gpus", json={"machine": "compute"}).status_code == 200
    saved = browser.post("/api/v1/compute-nodes/engines", json={"machine": "compute", "engine": "llama_cpp", "options": {"enabled": True, "executable": "/pending/server"}})
    assert saved.status_code == 200, saved.text
    assert "restarts" in saved.json()["said"]
    engine = next(one for one in browser.get("/api/v1/compute-nodes?machine=compute").json()["node"]["engines"] if one["id"] == "llama_cpp")
    assert engine["configured"]["executable"] == "/pending/server" and engine["pending"] is True
    # Unknown node selection must not write to the primary instance.
    refused = browser.post("/api/v1/models", params={"node": "missing"}, json={"fields": {"engine": "llama_cpp", "name": "wrong-node", "file": "wrong.gguf", "ctx": "512", "cards": "0"}})
    assert refused.status_code >= 400
    library = Models(str(tmp_path / "loadcoach.db"))
    assert library.stored("wrong-node") is None
    library.db.close()


def test_engine_changes_wait_for_restart_and_file_reset_keeps_namespace_path(fake_llama_server, tmp_path):
    database = str(tmp_path / "worker.db")
    installation = {"llama_cpp": {"enabled": True, "executable": fake_llama_server}}
    file = {"engines": installation}
    with gateway(fake_llama_server, {"example": model("example.gguf", 0)},
                 database=database, engines=installation, file=file) as caller:
        owner = add_user(caller, "owner", "admin")
        first = caller.post("/v1/chat/completions", headers=owner, json={"model": "example"})
        assert first.status_code == 200
        disabled = {"llama_cpp": {"enabled": False, "executable": fake_llama_server}}
        saved = caller.post("/loadcoach/settings/loadcoach", headers=owner,
                            json={"engines": disabled, "llama_server": fake_llama_server})
        assert saved.status_code == 200, saved.text
        assert caller.get("/loadcoach/engines", headers=owner).json()["engines"][0]["enabled"] is True
        second = caller.post("/v1/chat/completions", headers=owner, json={"model": "example"})
        assert second.status_code == 200 and second.json()["pid"] == first.json()["pid"]
        config_file = tmp_path / "loadcoach.toml"
        write_settings(config_file, f'gpus = []\ndatabase = {json.dumps(database)}\n[engines.llama_cpp]\nenabled = true\nexecutable = {json.dumps(fake_llama_server)}\n')
        restarted = load_config(config_file)
        assert restarted.engines["llama_cpp"]["enabled"] is False
        reset = caller.post("/loadcoach/settings/loadcoach", headers=owner,
                            json={"engines": None, "llama_server": None})
        assert reset.status_code == 200, reset.text
        restored = load_config(config_file)
        assert restored.engines["llama_cpp"]["enabled"] is True
        assert restored.llama_server == fake_llama_server


def test_disabled_engine_is_visible_to_managers_but_unavailable_for_calls(fake_llama_server):
    with gateway(fake_llama_server, {"example": model("example.gguf", 0)},
                 engines={"llama_cpp": {"enabled": False}}) as caller:
        owner = add_user(caller, "owner", "admin")
        assert caller.get("/v1/models", headers=owner).json()["data"] == []
        entry, *_ = caller.get("/loadcoach/engines", headers=owner).json()["engines"]
        assert entry["enabled"] is False and "Disabled" in entry["why"]
        assert caller.get("/loadcoach/models", headers=owner).json()["models"][0]["engine"] == "llama_cpp"
        assert caller.get("/loadcoach/flags", headers=owner).status_code == 503
        response = caller.post("/v1/chat/completions", headers=owner, json={"model": "example"})
        # Disabled locations leave the caller-visible catalogue, preserving the usual
        # not-found response rather than leaking an unavailable model through the control node.
        assert response.status_code == 404
        assert caller.get("/loadcoach/status", headers=owner).json()["loaded"] == []


def test_named_engine_management_is_signed_scoped_and_never_falls_back(tmp_path):
    users = Users(str(tmp_path / "accounts.db"), {
        "operator": Group(can=frozenset({"manage-models", "manage-settings"})),
        "guest": Group(can=frozenset({"load"})),
    })
    users.add("owner", "operator")
    users.add("guest", "guest")
    owner = {"authorization": "Bearer " + users.new_key("owner")}
    guest = {"authorization": "Bearer " + users.new_key("guest")}
    primary_key, rig_key = machine_key(tmp_path), str(tmp_path / "rig.key")
    statement.replace_key(rig_key, "r" * 40)
    writes = []

    def worker(name, key):
        async def answer(request):
            path = request.url.path
            if path == "/loadcoach/engines":
                return JSONResponse({"engines": catalogue(Config()), "machine": name})
            if path == "/loadcoach/models":
                return JSONResponse({"models": []})
            if path == "/loadcoach/status":
                return JSONResponse({"memory": {}, "loaded": [], "running": [], "waiting": [], "holds": [], "busy": 0})
            if path == "/v1/models":
                return JSONResponse({"object": "list", "data": []})
            if path == "/loadcoach/facts":
                return JSONResponse({"environment": {}, "models": {}})
            if path.startswith("/loadcoach/models/") and request.method == "POST":
                writes.append((name, path, request.url.query, json.loads(await request.body())))
                return JSONResponse({"machine": name}, status_code=201)
            return JSONResponse({"error": {"message": "Not found"}}, status_code=404)
        return statement.Statements(Starlette(routes=[Route("/{path:path}", answer, methods=["GET", "POST"])]), key)

    class Wire(Two):
        offline = False

        async def handle_async_request(self, request):
            if self.offline and request.url.port == 9442:
                self.calls.append((9442, request.url.path))
                raise httpx.ConnectError("rig unavailable")
            return await super().handle_async_request(request)

    wire = Wire(worker("compute", primary_key), worker("rig", rig_key))
    settings = FrontConfig(compute="compute", data=str(tmp_path), machine_key_file=primary_key,
                             machines={"rig": {"compute": "http://compute:9442", "machine_key_file": rig_key}},
                             machines_poll_seconds=3600)
    with TestClient(build_front(settings, httpx.AsyncClient(transport=wire), users=users)) as front:
        target = "/turnstile/machines/rig"
        assert front.get(target + "/engines", headers=guest).status_code == 403
        shown = front.get(target + "/engines", headers=owner)
        assert shown.json()["machine"] == "rig"
        body = {"engine": "llama_cpp", "gpus": 0, "flags": {"model": "rig.gguf", "ctx-size": 512}}
        response = front.post(target + "/model-api/models/local?new=1", headers=owner, json=body)
        assert response.status_code == 201 and writes == [("rig", "/loadcoach/models/local", "new=1", body)]
        assert front.post(target + "/model-api/models/denied", headers=guest, json=body).status_code == 403
        assert front.post(target + "/model-api/clear", headers=owner, json={}).status_code == 405
        assert front.get("/turnstile/machines/missing/engines", headers=owner).status_code == 404
        wire.calls.clear()
        wire.offline = True
        retained = front.get(target + "/engines", headers=owner)
        assert retained.status_code == 200
        assert retained.json()["engines"] == shown.json()["engines"]
        assert front.post(target + "/model-api/models/offline", headers=owner, json=body).status_code == 503
        assert len(writes) == 1
        assert all(port == 9442 for port, path in wire.calls if path in ("/loadcoach/engines", "/loadcoach/models/offline"))
    users.db.close()
