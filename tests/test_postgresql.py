"""Repository contracts against a disposable PostgreSQL database selected by the test runner."""

from __future__ import annotations

import os
import json
import time
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from benchmarks.store import Benchmarks
from db import Database, DatabaseRegistry, migrate
from db.recovery import RecoveryStore, inspect_store
from db.schemas import SPOTTER, TASKS, TOOL_SCHEMAS
from loadcoach.batches import Batches
from loadcoach.app import build_app
from loadcoach.config import Config
from loadcoach.groups import read_group
from loadcoach.log import Log
from loadcoach.backups import create_backup, new_id
from loadcoach.database_admin import DatabaseSource as AdminSource, catalogs, make_sql_dump
from loadcoach.models import Models
from loadcoach.outside import Services
from loadcoach.reliability import Reliability
from loadcoach.role_evidence import RoleEvidence
from loadcoach.roles import Roles
from loadcoach.settings import Changes
from loadcoach.usage import report
from loadcoach.users import Users
from front_helpers import loadcoach_through
from plugins._registry import Registry
from weightroom.chat_store import Conversations
from weightroom.alerts import Alerts
from weightroom.schedules import Schedules
from loadcoach.schedule_grants import ScheduleGrants
from db.migrations import apply_frozen


def test_postgresql_responses_clearance_retention_backup_and_transfer(postgres, tmp_path):
    from db.recovery import backup_store
    from db.transfer import copy_store
    from turnstile.responses import response_body
    from weightroom.response_store import Responses
    from weightroom.extraction import Problem

    users = Users(postgres, {'members': read_group('members', {'can': ['load']})})
    users.add('owner', 'members'); users.add('other', 'members')
    kept = Responses(postgres)
    request = {'model': 'test', 'input': [{'id': 'msg_input', 'type': 'message', 'role': 'user', 'content': 'Hi'}]}
    response = response_body({'choices': [{'message': {'content': 'Hello'}, 'finish_reason': 'stop'}]}, request)
    kept.save(users.by_name('owner'), request, response, 'normal', 42)
    assert kept.one(users.by_name('owner'), response['id'])['response'] == response
    assert kept.listing(users.by_name('owner'), {'q': 'Hi'})[1] == 1
    assert kept.listing(users.by_name('other'), {})[1] == 0
    with pytest.raises(Problem):
        kept.one(users.by_name('other'), response['id'])
    owner = users.by_name('owner')
    kept.db.close(); users.db.close()
    backup = backup_store(RecoveryStore('accounts', postgres, ('weightroom.accounts',)), tmp_path/'payload')
    assert backup['verification']['counts']['public.responses'] == 1
    target = Database.sqlite(tmp_path/'copied.db')
    assert copy_store(postgres, target)['state'] == 'verified'
    copied = Responses(target)
    assert copied.one(owner, response['id'])['response'] == response
    copied.forget(owner.identity)
    assert copied.listing(owner, {})[1] == 0
    copied.db.close()


def test_postgresql_offline_grant_survives_transfer_and_is_revoked_with_its_keys(postgres, tmp_path):
    from db.schemas import SSO
    from db.transfer import copy_store
    from test_sso import BACK, CHALLENGE, ISSUER, VERIFIER
    from turnstile.sso import SingleSignOn
    from urllib.parse import parse_qs, urlsplit

    users = Users(postgres, {'members': read_group('members', {'offline_days': 3})})
    users.add('person', 'members')
    users.add('app', 'members')
    apply_frozen(postgres, users.db, 'turnstile.sso', SSO[:1])
    with users.db:
        users.db.execute("INSERT INTO sso_apps (client_id,account,title,kind,redirects,logout_redirects,trusted,groups,created) "
                         "VALUES (?,?,?,?,?,?,?,?,?)",
                         ('client', users.identity('app'), 'App', 'public', json.dumps([BACK]), '[]', 1, '["members"]', time.time()))
    log = Log(postgres)
    assert log.writable() and log.read() == []  # the trial entry is taken back
    setting = {'sso_issuer': ISSUER}.get
    sso = SingleSignOn(users, log, tmp_path/'keys', setting)
    assert not sso.app('client').offline
    sso.register('app', {'offline': True})
    sid = sso.start('person', users.groups.get('members'), False, 'console', '', '')
    redirect = sso.authorize({'client_id': 'client', 'redirect_uri': BACK, 'scope': 'openid offline_access',
                              'response_type': 'code', 'code_challenge': CHALLENGE, 'code_challenge_method': 'S256'},
                             sso.cookie_for(sid), 'flow')['redirect']
    code = parse_qs(urlsplit(redirect).query)['code'][0]
    tokens = sso.token({'grant_type': 'authorization_code', 'redirect_uri': BACK, 'code': code,
                        'code_verifier': VERIFIER}, 'client', None)
    sso.end(sid)
    users.db.close()
    log.db.close()

    target = Database.sqlite(tmp_path/'moved.db')
    assert copy_store(postgres, target)['state'] == 'verified'
    with postgres.transaction() as connection:
        connection.execute("DROP SCHEMA public CASCADE")
        connection.execute("CREATE SCHEMA public")
    assert copy_store(target, postgres)['state'] == 'verified'
    copied = Users(postgres, {})
    log = Log(postgres)
    issuer = SingleSignOn(copied, log, tmp_path/'keys', setting)
    refreshed = issuer.token({'grant_type': 'refresh_token', 'refresh_token': tokens['refresh_token']}, 'client', None)
    assert issuer.userinfo(refreshed['access_token'])['sub'] == copied.identity('person')
    grant, = issuer.offline_grants('person')
    assert grant['expires'] - grant['created'] == 3 * 86400
    assert issuer.end_offline(grant['id'])
    assert copied.by_key(refreshed['access_token']) is None
    assert copied.db.execute('SELECT COUNT(*) FROM sso_refresh').fetchone()[0] == 0
    copied.db.close()
    log.db.close()


def test_postgresql_mixed_response_batch_lines_and_transfer(postgres, tmp_path):
    from loadcoach.batches import lines_of
    from db.transfer import copy_store

    kept = Batches(postgres)
    content = b'{"custom_id":"response","url":"/v1/responses","body":{"model":"test","input":"Hi"}}'
    file = kept.put_file('owner', 'mixed.jsonl', 'batch', content)
    batch = kept.start('owner', '/v1/chat/completions', file['id'], lines_of(content, '/v1/chat/completions'))
    assert kept.next_line(batch['id'])['endpoint'] == '/v1/responses'
    kept.db.close()
    target = Database.sqlite(tmp_path/'copied.db')
    assert copy_store(postgres, target)['state'] == 'verified'
    copied = Batches(target)
    assert copied.next_line(batch['id'])['endpoint'] == '/v1/responses'
    copied.db.close()


def test_postgresql_existing_groups_get_tool_ability_once(postgres):
    from test_model_tools import check_group_migration
    check_group_migration(postgres)


def test_postgresql_db1_history_import_is_idempotent_and_refuses_conflicts(postgres, tmp_path):
    import sqlite3
    from db.consolidation import readonly
    from db.consolidation_import import telemetry, reliability

    log = Log(postgres)
    users = Users(postgres, {"admin": read_group("admin", {"can": ["superuser"]})})
    users.add("owner", "admin")
    kept = Reliability(log.db)
    host = "a" * 64
    with log.db:
        log.db.execute("INSERT INTO machine_hosts VALUES(?,?,?,?)", (host, "test", '[]', 2))
    source = tmp_path / "history.db"
    with sqlite3.connect(source) as old:
        old.executescript('CREATE TABLE readings(at REAL PRIMARY KEY,numbers TEXT);')
        old.execute("INSERT INTO readings VALUES(?,?)", (1, '{"memory":10}'))
    with readonly(source) as old:
        assert telemetry(old, log.db, host, apply=True)["after"] == 1
        assert telemetry(old, log.db, host, apply=True)["missing"] == 0
        with log.db:
            log.db.execute("UPDATE machine_telemetry SET numbers='{}'")
        with pytest.raises(ValueError, match="conflict"):
            telemetry(old, log.db, host, apply=True)
    past = Log(str(tmp_path / "reliability.db"))
    previous = Reliability(past.db)
    previous.record(7, "owner", "small", ("mid", "fp", ""), 0, "success", now=10, owner_id=users.identity("owner"))
    past.db.close()
    log.take("compute", [{"id": 7, "at": 10, "kind": "request", "what": "asked", "user": "owner",
        "caller": "test", "model": "small", "trace": None, "level": None,
        "detail": '{"model_id":"mid"}', "text": None, "hash": None}], [], 0)
    with readonly(tmp_path / "reliability.db") as old:
        assert reliability(old, users.db, kept.db, apply=True)["after"] == 1
        assert reliability(old, users.db, kept.db, apply=True)["missing"] == 0
    log.db.close(); users.db.close()


def test_postgresql_front_task_creation_finish_and_transfer(postgres, tmp_path):
    import asyncio
    import httpx
    import secrets
    from starlette.requests import Request
    from turnstile.tasks import TaskRecords
    from db.transfer import copy_store

    users = Users(postgres, {"admin": read_group("admin", {"can": ["superuser"]})})
    users.add('owner', 'admin')
    log, batches = Log(postgres), Batches(postgres)
    evidence = RoleEvidence(log.db)
    async def ask(user, method, path, *args, **kwargs):
        values = {'/v1/models': {'data': [{'id': 'small', 'owned_by': 'loadcoach', 'model_id': 'mid', 'content_sha256': 'a' * 64}]},
                  '/loadcoach/probe-subject/small': {'fingerprint': 'fp', 'subject': {'model_id': 'mid', 'settings': {'flags': {}}}, 'front_probe_dispatch': 1},
                  '/loadcoach/probe-environment': {'engine_hash': 'engine', 'machine_hash': 'machine'}}
        return httpx.Response(200, json=values[path]) if path in values else httpx.Response(404, json={})
    async def dispatch(*args):
        return None
    tasks = TaskRecords(batches, users, log, evidence, ask, dispatch, ['compute'])
    def request(path, body, headers=()):
        content = json.dumps(body).encode()
        async def receive():
            return {'type': 'http.request', 'body': content, 'more_body': False}
        return Request({'type': 'http', 'method': 'POST', 'path': path, 'headers': list(headers), 'query_string': b''}, receive)
    number, token = 'batch_' + secrets.token_hex(12), secrets.token_urlsafe(32)
    body = {'id': number, 'token': token, 'model': 'small'}
    async def run():
        assert (await tasks.create(request('/loadcoach/tasks', body), users.by_name('owner'))).status_code == 201
        assert (await tasks.create(request('/loadcoach/tasks', body), users.by_name('owner'))).status_code == 200
        finish = {'state': 'completed', 'result': {'ok': True}}
        assert (await tasks.finish(request('', finish), tasks.get(number))).status_code == 200
        assert (await tasks.finish(request('', finish), tasks.get(number))).status_code == 200
        assert batches.db.execute('SELECT COUNT(*) FROM files').fetchone()[0] == 2
        assert batches.db.execute('SELECT COUNT(*) FROM benchmark_task_finishes').fetchone()[0] == 1
    asyncio.run(run())
    batches.db.close(); log.db.close(); users.db.close()
    target = Database.sqlite(tmp_path / 'front-copy.db')
    assert copy_store(postgres, target)['state'] == 'verified'
    with target.connection() as copied:
        assert copied.execute('SELECT machine FROM benchmark_tasks WHERE id=?', (number,)).fetchone() == ('compute',)
        assert copied.execute('SELECT COUNT(*) FROM benchmark_task_finishes').fetchone() == (1,)


def test_postgresql_recurring_schedules_grants_and_transfer(postgres, tmp_path):
    from db import Database
    from db.transfer import copy_store
    from test_schedules import GROUPS, NOW, spec

    users = Users(postgres, GROUPS)
    users.add('owner', 'admin')
    grants = ScheduleGrants(users.db, users)
    value = spec(missed='latest')
    grants.put('a'*32, 'x'*40, value, users.by_name('owner'))
    kept = Schedules(postgres)
    kept.create('a'*32, 'Daily', users.identity('owner'), 'owner', value, 'x'*40, NOW)
    due = kept.rows()[0]['next_at']
    kept.claim(due+2*86400)
    kept.claim(due+2*86400)
    assert len(kept.occurrences()) == 3 and len(kept.occurrences(active=True)) == 1
    number = kept.occurrences(active=True)[0]['id']
    kept.finish(number, 'completed', 'Fixture completion', due+2*86400)
    kept.db.close(); users.db.close()
    target = Database.sqlite(tmp_path/'schedule-copy.db')
    assert copy_store(postgres, target)['state'] == 'verified'
    restored = Schedules(target)
    assert restored.occurrences()[0]['state'] == 'completed'
    assert restored.rows()[0]['grant_token'] == 'x'*40
    identities = Users(target, GROUPS)
    assert ScheduleGrants(identities.db, identities).authorized('a'*32, 'x'*40)[0].name == 'owner'
    restored.db.close(); identities.db.close()


def test_postgresql_alert_episodes_and_transfer(postgres, tmp_path):
    from db import Database
    from db.transfer import copy_store

    kept = Alerts(postgres)
    reading = {'key': 'gpu:0', 'active': True, 'title': 'GPU heat', 'explanation': '90°C'}
    kept.observe('GPU temperature', [reading], 100)
    identifier = kept.rows(open_only=True)[0]['id']
    kept.acknowledge(identifier, 'owner')
    kept.observe('GPU temperature', [reading], 110)
    kept.observe('GPU temperature', None, 120)
    assert kept.rows(open_only=True)[0]['state'] == 'unknown'
    kept.observe('GPU temperature', [dict(reading, active=False)], 130)
    assert not kept.rows(open_only=True) and kept.rows()[0]['acknowledged_by'] == 'owner'
    kept.db.close()
    target = Database.sqlite(tmp_path / 'alerts.db')
    assert copy_store(postgres, target)['state'] == 'verified'
    restored = Alerts(target)
    assert restored.rows()[0]['id'] == identifier and restored.rows()[0]['resolved_at'] == 130
    restored.db.close()


@pytest.fixture
def postgres():
    dsn_file = os.environ.get("SUITE_TEST_POSTGRES_DSN_FILE")
    if not dsn_file:
        pytest.skip("set SUITE_TEST_POSTGRES_DSN_FILE to run PostgreSQL repository contracts")
    database = Database.postgresql(dsn_file, "test-postgresql", "test PostgreSQL")
    with database.connection() as connection:
        connection.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = current_database() AND pid <> pg_backend_pid() "
            "AND usename = current_user AND backend_type = 'client backend'"
        )
        connection.execute("DROP SCHEMA IF EXISTS public CASCADE")
        connection.execute("CREATE SCHEMA public")
        connection.commit()
    return database


def test_postgresql_operational_health_and_backup_identity(postgres, tmp_path, backup_keys):
    from db.health import stores_health
    from loadcoach.backups import manifests

    with postgres.transaction() as connection:
        connection.execute("CREATE TABLE health_fixture (id INTEGER PRIMARY KEY)")
        connection.execute("INSERT INTO health_fixture VALUES (1)")
    store = RecoveryStore("health", postgres, ("loadcoach.core", "toollocker.identity"))
    row = stores_health([store], "compute")[0]
    assert row["state"] == "reachable"
    assert row["facts"]["connection_limit"] >= row["facts"]["connections"] > 0
    assert row["facts"]["autovacuum"] and not row["facts"]["read_only"]
    assert row["services"] == ["loadcoach", "toollocker"]
    root = tmp_path / "backups"
    backup_keys.configure(root)
    create_backup(root, new_id(), "compute", [], [], [], [], 0, stores=[store])
    evidence = manifests(root)
    assert stores_health([store], "compute", evidence)[0]["backup"]["state"] == "fresh"
    evidence[0]["stores"][0]["source_identity"] = "different-database"
    assert stores_health([store], "compute", evidence)[0]["backup"]["state"] == "missing"
    evidence[0]["stores"][0].pop("source_identity")
    assert stores_health([store], "compute", evidence)[0]["backup"]["state"] == "missing"


def test_postgresql_health_with_an_unprivileged_login(postgres, monkeypatch):
    import uuid
    from psycopg import sql
    from db.health import stores_health

    role = "health_" + uuid.uuid4().hex
    admin = postgres.connect(isolation_level=None)
    admin.execute(sql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD {}").format(
        sql.Identifier(role), sql.Literal("disposable-test-password")).as_string())
    reader = Database.postgresql(postgres.store.dsn_file, "reader")
    monkeypatch.setattr(reader, "connect", lambda **options: postgres.connect(
        user=role, password="disposable-test-password", **options))
    store = RecoveryStore("reader", reader, ("loadcoach.core",))
    try:
        row = stores_health([store], "compute")[0]
        assert row["state"] == "reachable" and row["facts"]["connections"] >= 2
        admin.execute(sql.SQL("ALTER ROLE {} SET default_transaction_read_only = on").format(sql.Identifier(role)).as_string())
        row = stores_health([store], "compute")[0]
        assert row["state"] == "warning" and row["facts"]["read_only"]
        assert any("writers may fail" in warning for warning in row["warnings"])
    finally:
        admin.execute(sql.SQL("DROP ROLE {}").format(sql.Identifier(role)).as_string())
        admin.close()


def test_postgresql_llama_engine_roundtrip_preserves_identity_and_measurements(postgres, tmp_path):
    import hashlib
    weights = tmp_path / 'engine-fixture.gguf'
    weights.write_bytes(b'C09 persistence fixture, not native weights')
    legacy = {'gpus': 1, 'flags': {'model': str(weights), 'ctx-size': 2048}}
    models = Models(postgres)
    try:
        models.put('legacy', legacy)
        stat = weights.stat()
        models.keep_hash(str(weights), hashlib.sha256(weights.read_bytes()).hexdigest(), stat.st_size, stat.st_mtime)
        identity = models.identity('legacy')
        fingerprint = models.fingerprint(models.get('legacy'), 'legacy')
        models.measured('legacy', legacy, [512])
        models.resident_measure('legacy', legacy, 256)
        models.put('legacy', {'engine': 'llama_cpp', **legacy})
        explicit = models.get('legacy')
        assert explicit['engine'] == 'llama_cpp'
        assert models.identity('legacy') == identity and models.file_revision('legacy') == 0
        assert models.fingerprint(explicit, 'legacy') == fingerprint
        assert models.measure('legacy')['mib'] == [512]
        assert models.resident_measure('legacy', explicit) == 256
        models.db.close()
        models = Models(postgres)
        assert models.stored('legacy')['engine'] == 'llama_cpp'
        assert models.fingerprint(models.get('legacy'), 'legacy') == fingerprint
        changes = Changes(postgres)
        try:
            engines = {'llama_cpp': {'enabled': True, 'executable': '/fixture/llama-server'}}
            changes.put('loadcoach', 'engines', engines, 'owner')
            assert changes.of('loadcoach')['engines'] == engines
        finally:
            changes.db.close()
    finally:
        models.db.close()


def test_postgresql_loadcoach_repositories(postgres, tmp_path):
    changes = Changes(postgres)
    changes.put("weightroom", "timezone", "UTC", "owner")
    assert changes.of("weightroom") == {"timezone": "UTC"}

    services = Services(postgres, tmp_path)
    services.put("remote", {"url": "https://example.test", "models": {}})
    assert services.names() == ["remote"]

    users = Users(postgres, {"plain": read_group("plain", {})})
    users.add("pat", "plain")
    users.change("pat", enabled=True, password="long-enough")
    key = users.new_key("pat", "test")
    assert users.by_key(key).name == "pat"
    users.rename("pat", "pat-renamed")
    assert users.by_key(key).name == "pat-renamed"

    log = Log(postgres, keep_text=2)
    request = log.add("request", "asked", "pat-renamed", "local", model="small")
    ending = log.add("request", "done", "pat-renamed", "local", model="small", of=request,
                     prompt_tokens=10, answer_tokens=4, tokens_per_second=2.5, cost=.01)
    assert ending > request > 0
    assert log.about(request)[-1]["answer_tokens"] == 4
    assert log.usage("pat-renamed")["prompt_tokens"] == 10
    from loadcoach.log import public_number
    assert log.requests(None, 10, completed=True)["requests"][0]["id"] == public_number(None, request)
    assert log.paces()["speed"]["small"] == 2.5
    assert log.spent("pat-renamed") == .01
    usage = report(log.db, {"period": "1", "timezone": "UTC"}, groups={"pat-renamed": "plain"})
    assert usage["totals"]["requests"] == 1
    assert log.db.execute("SELECT data_type FROM information_schema.columns WHERE table_name='events' AND column_name='detail'").fetchone()[0] == "text"
    assert log.verify()[1] is None

    models = Models(postgres)
    models.put("small", {"flags": {"model": str(tmp_path / "small.gguf")}, "gpus": 0})
    assert models.identity("small") and models.names() == ["small"]
    roles = Roles(postgres)
    roles.put("chat", {"models": {"small": 1}})
    roles.put("code", {"models": {"small": 1}})
    assert roles.names() == ["chat", "code"]

    reliability = Reliability(log.db)
    evidence = RoleEvidence(log.db)
    identity = models.identity("small")
    reliability.record(request, "pat-renamed", "small", (identity, "fp", "chat"), 0, "success")
    assert reliability.summary((identity, "fp", "chat"))["counts"]["success"] == 1
    assert reliability.report()[0]["model_id"] == identity
    evidence.accept({"definitions": [{"id": "quality", "name": "Quality", "formula": "score",
                                       "direction": "high", "version": 1}],
                     "results": [{"model_id": identity, "fingerprint": "fp", "benchmark": "quality",
                                  "run": "run", "measured_at": time.time(), "score": 1.0,
                                  "formula": "score", "version": 1, "engine_hash": None,
                                  "machine_hash": None, "speed": None, "load": None}]})
    assert evidence.definitions()[0]["id"] == "quality"

    batches = Batches(postgres)
    upload = batches.put_file("pat-renamed", "requests.jsonl", "batch", b"{}")
    batch = batches.start("pat-renamed", "/v1/chat/completions", upload["id"],
                          [{"custom_id": "one", "body": {"model": "small"}}])
    batches.keep(batch["id"], 0, 200, "request", {"ok": True})
    assert batches.get(batch["id"])["request_counts"] == {"total": 1, "completed": 1, "failed": 0}
    assert batches.db.execute("SELECT data_type FROM information_schema.columns WHERE table_name='batch_lines' AND column_name='body'").fetchone()[0] == "jsonb"
    migrate(postgres, batches.db, "loadcoach.tasks", TASKS)
    batches.db.execute("INSERT INTO benchmark_tasks VALUES(?,?,?,?,?,?,?)",
                       (batch["id"], "hash", "small", "fp", "{}", "{}", identity))
    batches.db.commit()


def test_postgresql_front_and_service_repositories(postgres, tmp_path):
    chats = Conversations(postgres)
    number = chats.start("identity", "Hello")
    chats.say(number, "user", "Hi")
    chats.answering(number, 0, "identity", "small")
    assert chats.get(number, "identity")["messages"][0]["content"] == "Hi"
    assert chats.cut_off()[0]["conversation"] == number
    chats.session(number, "plugin/instance/profile", "native-session")
    assert chats.get(number, "identity")["sessions"] == {"plugin/instance/profile": "native-session"}
    chats.answered(number, 0)
    assert chats.cut_off() == []

    benchmarks = Benchmarks(postgres)
    run = benchmarks.create("identity", "small", "load")
    assert benchmarks.get(run)["state"] == "creating"
    benchmarks.activate(run, {"fingerprint": "fp", "subject": {"settings": {"flags": {}}}, "environment": {}})
    benchmarks.plan(run, {"samples": ["load"]})
    benchmarks.keep(run, "load", {"success": True, "load_seconds": 1.0}, "answer", "log", {"case": {}})
    assert benchmarks.plan(run) == {"samples": ["load"]}
    assert benchmarks.samples(run)[0]["values"]["load_seconds"] == 1.0
    benchmarks.paused(True)
    assert benchmarks.paused() is True

    root, data = tmp_path / "plugins", tmp_path / "plugin-data"
    root.mkdir()
    registry = Registry(root, data, postgres)
    actor = {"identity": "identity", "name": "pat", "can": ["see-log"]}
    registry.record(actor, "alias", "plugin", "instance", "profile", "done")
    assert registry.activity(actor)[0]["model"] == "alias"

    connection = postgres.connect()
    migrate(postgres, connection, "spotter.history", SPOTTER)
    connection.execute("INSERT INTO readings VALUES(?,?)", (time.time(), "{}"))
    migrate(postgres, connection, "toollocker.tools", TOOL_SCHEMAS)
    connection.execute("INSERT INTO tool_schemas VALUES(?,?)", ("server__tool", "{}"))
    connection.commit()
    assert set(postgres.tables(connection)) >= {"readings", "tool_schemas", "uses"}


def test_mixed_store_registry_keeps_sqlite_and_postgresql_independent(postgres, tmp_path):
    registry = DatabaseRegistry.from_config(
        {"stores": {
            "local": {"engine": "sqlite", "path": "chat.db"},
            "server": {"engine": "postgresql", "dsn_file": os.environ["SUITE_TEST_POSTGRES_DSN_FILE"]},
        }, "bindings": {"weightroom.chat": "local", "weightroom.benchmarks": "server"}},
        tmp_path,
    )
    assert registry.database("weightroom.chat").engine == "sqlite"
    assert registry.database("weightroom.benchmarks").engine == "postgresql"


def test_loadcoach_application_starts_and_serves_from_postgresql(postgres, tmp_path):
    # Both LoadCoach's own store and the control node's accounts on PostgreSQL, with turnstile in the control node as on the two machines.
    accounts = Users(postgres, {"admin": read_group("admin", {"can": ["superuser"]})})
    with loadcoach_through(tmp_path, accounts, database=postgres, keys=str(tmp_path), token_file=str(tmp_path / "loadcoach.token"),
                           model_idle_minutes=0) as client:
        assert client.get("/loadcoach/status").status_code == 200
        created = client.post("/loadcoach/users", json={"name": "owner", "group": "admin"})
        assert created.status_code == 201
        headers = {"authorization": "Bearer " + created.json()["key"]}
        assert client.get("/loadcoach/users", headers=headers).json()["users"][0]["name"] == "owner"


def test_postgresql_backup_is_listed_restored_and_exported_without_credentials(postgres, tmp_path, backup_keys):
    backup_keys.configure(tmp_path / 'backups')
    changes = Changes(postgres)
    changes.put("weightroom", "timezone", "UTC", "owner")
    with postgres.transaction() as connection:
        connection.execute('CREATE TABLE "wild*name" (value TEXT NOT NULL)')
        connection.execute('CREATE TABLE "wildXname" (value TEXT NOT NULL)')
        connection.execute('INSERT INTO "wild*name" VALUES (?)', ("only-star",))
        connection.execute('INSERT INTO "wildXname" VALUES (?)', ("not-selected",))
    store = RecoveryStore("compute.core", postgres, ("loadcoach.core",))

    inventory = inspect_store(store)
    assert inventory["status"] == "included"
    assert inventory["schema_versions"]["loadcoach.settings"] == 3
    backup_id = new_id(1_700_000_000, b"\x0a\x0b\x0c")
    made = create_backup(
        tmp_path / "backups",
        backup_id,
        "compute",
        [],
        [inventory],
        [],
        ["loadcoach.service"],
        1,
        stores=[store],
    )
    recorded = made["stores"][0]
    assert recorded["engine"] == "postgresql"
    assert recorded["verification"]["state"] == "verified"
    assert recorded["verification"]["counts"]["public.settings_changed"] == 1
    assert recorded["verification"]["schema_versions"] == recorded["schema_versions"]
    assert recorded["verification"]["restore_list_entries"] > 0
    from loadcoach.backup_crypto import ARCHIVE
    from loadcoach.backup_restore import verify
    recovered = verify(tmp_path / 'backups' / backup_id / ARCHIVE, backup_keys.identity,
                       output=tmp_path / 'staged-recovery')
    assert recovered['authenticated'] and recovered['recovery_key_tested']
    assert recovered['postgresql_restore_required'] and not recovered['live_data_changed']
    serialized = json.dumps(made)
    assert "suite_p2_test" not in serialized and "postgresql://" not in serialized

    source = AdminSource("core", None, "LoadCoach", database=postgres, bindings=("loadcoach.core",))
    catalog = catalogs({"core": source}, "compute")[0]
    assert catalog["engine"] == "PostgreSQL"
    assert any(table["name"] == "public.settings_changed" and table["records"] == 1 for table in catalog["tables"])
    dump, method = make_sql_dump(source, "public.settings_changed")
    try:
        text = dump.read_text()
        assert method == "pg_dump plain SQL"
        assert "CREATE TABLE public.settings_changed" in text and "UTC" in text
        assert "CREATE TABLE public.suite_schema_migrations" not in text
    finally:
        dump.unlink(missing_ok=True)
    exact, _ = make_sql_dump(source, "public.wild*name")
    try:
        text = exact.read_text()
        assert "only-star" in text and "not-selected" not in text
        assert 'CREATE TABLE public."wild*name"' in text
    finally:
        exact.unlink(missing_ok=True)


def test_offline_sqlite_postgresql_sqlite_roundtrip_preserves_identity_audit_and_blobs(postgres, tmp_path):
    from db.transfer import copy_store, evidence, reader, sequences
    from test_database_migration import seeded
    source, key = seeded(tmp_path / "original.db", tmp_path)
    # Retain raw answers/logs even though PostgreSQL TEXT cannot store NUL.
    kept = Benchmarks(source)
    kept.keep('nul-fixture', 'nul', {}, 'música\0answer', 'driver\0log', {})
    kept.keep('plain-fixture', 'plain', {}, 'unchanged', 'unchanged', {})
    kept.keep('plain-fixture', 'plain', {}, 'ignored\0retry', 'ignored\0retry', {})
    assert kept.samples('plain-fixture')[0]['output'] == 'unchanged'
    kept.db.close()
    source_bytes = source.path.read_bytes()
    with reader(source) as original:
        before = evidence(original)
    migrated = copy_store(source, postgres)
    assert migrated["state"] == "verified" and migrated["chain"]["checked"] == 1
    assert source.path.read_bytes() == source_bytes
    with reader(postgres) as target:
        assert evidence(target) == before and sequences(target)["messages"] == 900
    assert Users(postgres, {"admin": read_group("admin", {"can": ["superuser"]})}).by_key(key).name == "owner"
    target_benchmarks = Benchmarks(postgres)
    assert target_benchmarks.samples('nul-fixture')[0]['output'] == 'música\0answer'
    assert target_benchmarks.samples('nul-fixture')[0]['log'] == 'driver\0log'
    target_benchmarks.keep('native-nul', 'nul', {}, 'native\0output', 'native\0log', {})
    target_benchmarks.db.close()
    # A new event must extend the original hashes without recalculating old ones.
    log = Log(postgres)
    assert log.verify() == (1, None)
    log.add("migration", "accepted", "owner")
    assert log.verify() == (2, None)
    roundtrip = Database.sqlite(tmp_path / "roundtrip.db")
    returned = copy_store(postgres, roundtrip)
    assert returned["chain"]["checked"] == 2
    assert Log(roundtrip).verify() == (2, None)
    returned_benchmarks = Benchmarks(roundtrip)
    assert returned_benchmarks.samples('native-nul')[0]['output'] == 'native\0output'
    returned_benchmarks.db.close()
    chats = Conversations(roundtrip)
    chats.say(1, "assistant", "after roundtrip")
    assert chats.db.execute("SELECT MAX(id) FROM messages").fetchone()[0] == 901


def test_postgresql_parallel_event_writers_extend_one_valid_chain(postgres):
    from concurrent.futures import ThreadPoolExecutor
    logs = [Log(postgres) for _ in range(4)]
    def append(index):
        for number in range(10):
            logs[index].add("parallel", "proof", must=True, index=index, number=number)
    with ThreadPoolExecutor(max_workers=4) as executor:
        list(executor.map(append, range(4)))
    assert logs[0].verify() == (39, None)
    for log in logs:
        log.db.close()


def test_turnstile_uses_shared_postgresql_plugin_store(postgres, tmp_path):
    from turnstile.app import Settings as TurnstileSettings, build_app as build_turnstile
    root = tmp_path / "plugins"
    root.mkdir()
    settings = TurnstileSettings(compute="127.0.0.1", data=str(tmp_path / "data"), plugins_dir=str(root), databases={
        "stores": {"shared_plugins": {"engine": "postgresql", "dsn_file": os.environ["SUITE_TEST_POSTGRES_DSN_FILE"]}},
        "bindings": {"weightroom.plugins": "shared_plugins"}})
    with TestClient(build_turnstile(settings)) as client:
        registry = client.app.state.plugins.registry
        assert registry.db.database.engine == "postgresql"
        registry.record({"identity": "stable", "name": "owner", "can": []}, "alias", "plugin", "instance", "profile", "done")
        assert registry.db.execute("SELECT COUNT(*) FROM uses").fetchone()[0] == 1
        assert not (tmp_path / "data/plugins.db").exists()
def test_retired_compute_transfers_across_engines_without_recreating_front_tables(postgres, tmp_path):
    from test_database_consolidation import retirement_fixture
    from db.consolidation_retire import retire
    from db.schemas import RETIRED_COMPUTE_TABLES
    from db.transfer import copy_store, tables
    source, proof = retirement_fixture(tmp_path)
    retire(source.path, proof, apply=True)
    # The deployed retired compute retained users v3; later account-owned tables belong to the control node.
    with source.transaction() as connection:
        connection.execute('DROP TABLE spending_allowances')
        connection.execute('DROP TABLE client_accesses')
        connection.execute('DROP TABLE session_details')
        connection.execute('DROP TABLE sign_in_failures')
        for table in ('passkeys', 'passkey_requests', 'recovery_codes'):
            connection.execute(f'DROP TABLE {table}')
        connection.execute("DELETE FROM suite_schema_migrations WHERE stream='loadcoach.users' AND version>3")
    assert copy_store(source, postgres)['state'] == 'verified'
    with postgres.connection() as connection:
        assert not set(RETIRED_COMPUTE_TABLES) & set(tables(connection))
        assert connection.execute('SELECT name,settings FROM models').fetchall() == [('kept', '{"flags":{}}')]
        assert 'spending_allowances' not in tables(connection)
        assert connection.execute("SELECT MAX(version) FROM suite_schema_migrations WHERE stream='loadcoach.users'").fetchone() == (3,)
    back = Database.sqlite(tmp_path / 'returned.db')
    assert copy_store(postgres, back)['state'] == 'verified'


@pytest.mark.parametrize('outcome', ['accepted', 'failed', 'interrupted'])
def test_postgresql_private_migration_acceptance_rollback_and_recovery(postgres, tmp_path, monkeypatch, outcome, backup_keys):
    """Real engines/configuration/recovery; six repository-backed smoke fixtures."""
    import dataclasses
    from types import SimpleNamespace
    from db import migration
    from db.transfer import MigrationError, copy_store
    from test_database_migration import seeded

    (tmp_path / 'settings').mkdir()
    (tmp_path / 'data').mkdir()
    backup_keys.configure(tmp_path / 'data/backups')
    source, key = seeded(tmp_path / 'data/loadcoach.db', tmp_path)
    with source.connection() as connection:
        migrate(source, connection, 'toollocker.tools', TOOL_SCHEMAS)
        with connection:
            connection.execute('INSERT INTO tool_schemas VALUES(?,?)', ('read-only-fixture', '{"type":"object"}'))
    for name in ('loadcoach', 'spotter', 'toollocker'):
        (tmp_path / 'settings' / (name + '.toml')).write_text('')
        (tmp_path / 'settings' / (name + '.env')).write_text(f'OWG_{name.upper()}__DATA=../data\n')
    history = Database.sqlite(tmp_path / 'data/spotter.db')
    with history.connection() as connection:
        migrate(history, connection, 'spotter.history', SPOTTER)
    monkeypatch.setattr(migration, 'systemctl', lambda *a, **kw: SimpleNamespace(returncode=1))
    fixtures = tmp_path / 'keys/smoke.json'
    migration.write_json(fixtures, {name: [{'url': 'http://fixture/' + name, 'assert': {'fixture': True}}]
                                    for name in migration.SMOKES})
    secret = tmp_path / 'keys/target.dsn'
    secret.write_text(Path(postgres.store.dsn_file).read_text())
    secret.chmod(0o600)
    target_spec = {**dataclasses.asdict(postgres.store), 'dsn_file': str(secret)}
    profile = {'schema': 1, 'hosts': {'combined': {'root': str(tmp_path)}}, 'owner': 'combined',
               'binding': 'loadcoach.core', 'target': target_spec,
               'target_space': {'host': 'combined', 'path': str(tmp_path)}, 'smoke_file': str(fixtures)}
    migration.write_json(tmp_path / 'keys/profile.json', profile)
    assert migration.load_profile(tmp_path / 'keys', 'profile') == profile
    def call(host, operation, **payload):
        return migration.handle({'root': host['root'], 'operation': operation, **payload})
    checks = []
    def smoke(filename, token):
        inventory = migration.host_inventory(tmp_path)
        selected = next(ref for ref in inventory['references'] if ref['binding'] == 'loadcoach.core')
        current = migration.database(selected['database'])
        identities = Users(current, {'admin': read_group('admin', {'can': ['superuser']})})
        try:
            assert identities.by_key(key).name == 'owner'  # sign-in identity/key fixture
            db = identities.db
            assert db.execute('SELECT name FROM models').fetchone() == ('tiny',)
            assert db.execute("SELECT COUNT(*) FROM events WHERE kind='request'").fetchone()[0] == 2
            assert db.execute("SELECT content FROM messages WHERE role='assistant'").fetchone() == ('retained answer',)
            assert db.execute('SELECT COUNT(*) FROM benchmark_samples').fetchone()[0] == 1
            assert db.execute('SELECT tool FROM tool_schemas').fetchone() == ('read-only-fixture',)
            checks.append(current.engine)
            if outcome == 'failed' and len(checks) == 1:
                raise MigrationError('Acceptance check failed: request')
            return {name: 'passed' for name in migration.SMOKES}
        finally:
            identities.db.close()
    plan = migration.preview(profile, call)
    job, report_path = new_id(), tmp_path / 'report.json'
    if outcome == 'interrupted':
        call(profile['hosts']['combined'], 'lock', job=job, token='private-token')
        assert copy_store(source, postgres)['state'] == 'verified'
        call(profile['hosts']['combined'], 'switch', job=job, changes=plan['changes']['combined'])
        migration.write_json(report_path, {'state': 'cutover', 'plan': plan})
        lease = tmp_path / 'pending.json'
        migration.write_json(lease, {'id': job})
        result = migration.recover_job({'id': job, 'report': str(report_path), 'lease': str(lease),
                                       'profile': profile, 'token': 'private-token'}, call, smoke)
        assert result['state'] == 'rolled-back' and not lease.exists()
        assert checks == ['sqlite']
    else:
        result = migration.run_job(profile, plan['approval'], job, report_path, call, smoke)
        assert result['state'] == ('complete' if outcome == 'accepted' else 'rolled-back')
        assert checks == (['postgresql'] if outcome == 'accepted' else ['postgresql', 'sqlite'])
        assert result['recovery']['combined']['verification']['state'] == 'verified'
    assert not migration._marker(tmp_path).exists()
    assert source.path.is_file()


def test_postgresql_usage_sums_are_plain_numbers(postgres):
    """PostgreSQL sums BIGINTs as NUMERIC; the usage /loadcoach/me sends must still be plain integers."""
    log = Log(postgres)
    log.add("request", "done", "owgadmin", model="m", prompt_tokens=20, answer_tokens=11)
    usage = log.usage("owgadmin")
    assert usage == {"requests": 1, "prompt_tokens": 20, "answer_tokens": 11}
    assert all(type(value) is int for value in usage.values()) and json.dumps(usage)
    log.add("request", "done", "owgadmin", model="hosted", cost=0.25, service="provider")
    spent = log.spent("owgadmin")
    assert spent == 0.25 and type(spent) is float and json.dumps(round(spent, 4))


def test_postgresql_user_details_serialize_nonzero_usage(postgres, tmp_path):
    import httpx
    from turnstile.app import Settings as TurnstileSettings, build_app as build_turnstile

    settings = TurnstileSettings(
        compute='127.0.0.1', data=str(tmp_path / 'data'), plugins_dir=str(tmp_path / 'plugins'),
        groups={'admin': read_group('admin', {'can': ['superuser']})},
        databases={'stores': {'accounts': {'engine': 'postgresql', 'dsn_file': os.environ['SUITE_TEST_POSTGRES_DSN_FILE']}},
                   'bindings': {'weightroom.accounts': 'accounts'}})
    wire = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={})))
    with TestClient(build_turnstile(settings, client=wire)) as client:
        users, log = client.app.state.users, client.app.state.log
        users.add('owner', 'admin')
        key = users.new_key('owner', 'test')
        log.add('request', 'done', 'owner', model='sample', prompt_tokens=20, answer_tokens=11)
        response = client.get('/loadcoach/users/owner', headers={'authorization': 'Bearer ' + key})
        assert response.status_code == 200, response.text
        for row in response.json()['usage']:
            assert row['requests'] == 1 and row['prompt_tokens'] == 20 and row['answer_tokens'] == 11


def test_postgresql_audio_without_group_and_empty_event_group(postgres, tmp_path):
    from soundroom.store import Store
    from test_soundroom import wav_bytes
    batches = Batches(postgres)
    store = Store(batches.db, tmp_path / 'audio')
    clip = store.save('owner', wav_bytes(), kind='reference')
    store.share('owner', clip['id'], ['team'], {'team'})
    assert [row['id'] for row in store.listing('owner')] == [clip['id']]
    assert store.listing('other') == []
    assert [row['id'] for row in store.listing('other', 'team')] == [clip['id']]
    voice = store.save_voice('owner', 'Sample', clip['id'], consent=True)
    assert [row['id'] for row in store.voices('owner')] == [voice['id']]
    assert store.voices('other') == []
    log = Log(postgres)
    log.add('qa', 'created', 'owner')
    assert log.read(members=[]) == []
    log.db.close(); batches.db.close()


def test_postgresql_request_endings_use_existing_parent_index(postgres, monkeypatch):
    log = Log(postgres, chained=False)
    for index in range(300):
        number = log.add('request', 'asked', 'owner', model='sample')
        log.add('request', 'done', 'owner', model='sample', of=number, answer_tokens=index)
    log.db.execute('ANALYZE events')
    execute, captured = type(log.db).execute, []
    def observed(connection, sql, values=()):
        if sql.startswith('SELECT COALESCE(a.source, a.id)'):
            captured.append((sql, values))
        return execute(connection, sql, values)
    monkeypatch.setattr(type(log.db), 'execute', observed)
    result = log.requests('owner', 5)
    assert len(result['requests']) == 5 and result['total'] == 300
    assert all(row['outcome'] == 'done' for row in result['requests'])
    execute(log.db, 'SET enable_seqscan = off')
    sql, values = captured[0]
    plan = execute(log.db, 'EXPLAIN (FORMAT JSON) ' + sql, values).fetchone()[0]
    if isinstance(plan, str):
        plan = json.loads(plan)
    def indexed(node):
        return (node.get('Index Name') == 'events_request_parent' and "'of'" in node.get('Index Cond', '')) or any(indexed(child) for child in node.get('Plans', []))
    assert indexed(plan[0]['Plan']), json.dumps(plan, indent=2)
    log.db.close()


def test_writes_during_a_live_backup_do_not_fail_its_restore_check(postgres, tmp_path, monkeypatch):
    """Counts and dump share one snapshot; counted first and dumped later, busy stores never verified."""
    from db import postgresql_tools

    with postgres.connection() as connection:
        connection.execute("CREATE TABLE busy_spans (n INTEGER)")
        connection.execute("INSERT INTO busy_spans VALUES (1)")
        connection.commit()
    real = postgresql_tools._run

    def written_meanwhile(database, name, arguments, **options):
        if name == "pg_dump":
            with postgres.connection() as writer:
                writer.execute("INSERT INTO busy_spans VALUES (2)")
                writer.commit()
        return real(database, name, arguments, **options)

    monkeypatch.setattr(postgresql_tools, "_run", written_meanwhile)
    archive = tmp_path / "busy.pgdump"
    metadata, dump = postgresql_tools.snapshot_dump(postgres, archive)
    assert metadata["counts"]["public.busy_spans"] == 1 and dump["restore_list_entries"]
    verified = postgresql_tools.verify_custom_restore(postgres, archive, metadata)
    assert verified["counts"]["public.busy_spans"] == 1
    with postgres.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM busy_spans").fetchone()[0] == 2


def test_the_span_writers_hourly_retention_is_not_held_to_its_write_timeout(postgres, monkeypatch):
    """Writes stay bounded at 250 ms; expiry and the poll sweep get longer (cancelled hourly on the control node)."""
    import time
    from loadcoach import observability as obs
    from loadcoach.log import Log
    from loadcoach.observation_store import Store

    seen = []

    def slow_prune(connection, **_):
        seen.append(connection.execute("SHOW statement_timeout").fetchone()[0])
        connection.execute("SELECT pg_sleep(0.4)")  # longer than a write may take

    failures = []
    monkeypatch.setattr("loadcoach.observation_store.prune", slow_prune)
    monkeypatch.setattr("loadcoach.observability.diagnostic", lambda *args, **_: failures.append(args))
    log = Log(postgres)
    store = Store(postgres)
    store.last_prune = time.monotonic() - 3601
    span = {"request_id": "a" * 32, "trace_id": "b" * 32, "service": "fixture", "operation": "http",
            "owner_id": "alice", "at": time.time(), "seconds": 0.01, "outcome": "success"}
    try:
        store.submit({**span, "id": "c" * 16})
        assert store.flush()
        store.submit({**span, "id": "d" * 16})  # the writer's next batch still runs under 250 ms
        assert store.flush()
    finally:
        store.close()
    assert seen == ["1min"] and failures == []
    with postgres.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM observation_spans").fetchone()[0] == 2
    log.db.close()


def test_postgresql_takes_the_accounts_store_with_its_phone_tables(postgres, tmp_path):
    """The phone tables key on users and keys: a transfer creates loadcoach.users first (phase 8 rehearsal)."""
    from db.migrations import run
    from db.schemas import STREAMS, TELEPHONE
    from db.transfer import copy_store

    source = Database.sqlite(tmp_path / "accounts.db", "accounts")
    with source.connection() as connection:
        run(source, connection, "loadcoach.users", STREAMS["loadcoach.users"])
        run(source, connection, "loadcoach.telephone", TELEPHONE)
        connection.commit()
    assert copy_store(source, postgres)["state"] == "verified"
    back = Database.sqlite(tmp_path / "back.db", "accounts")
    assert copy_store(postgres, back)["state"] == "verified"
