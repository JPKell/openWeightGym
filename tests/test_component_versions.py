"""Persisted native versions and hourly refreshes without launching model workers."""

import asyncio
import subprocess
import sys
from types import SimpleNamespace

import pytest

from loadcoach.component_versions import EVERY, Versions, git_version, interval_seconds, reported_version, update_installation
from test_setup_recovery import ROOT, one_function, shell
from test_postgresql import postgres  # noqa: F401
from db.migrations import apply_frozen
from settings_files import write_settings


def program(tmp_path, name, output, status=0):
    """A version-only native program that records every invocation."""
    path = tmp_path / name
    path.write_text(f'#!/bin/sh\n[ "$1" = --version ] || exit 99\necho called >> "{tmp_path / "calls"}"\n'
                    f"printf '%s\\n' '{output}'\nexit {status}\n")
    path.chmod(0o755)
    return str(path)


def test_suite_identity_is_nearest_tag_and_actual_commit(tmp_path):
    """A commit after a release must still show the release and current revision."""
    def git(*args):
        return subprocess.check_output(["git", "-C", str(tmp_path), *args], text=True).strip()
    git("init", "-q")
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "release")
    git("tag", "v1.2.3")
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "next")
    assert git_version(tmp_path) == f'v1.2.3 ({git("rev-parse", "--short=12", "HEAD")})'


def test_native_versions_survive_reopen_and_refresh_only_after_sixty_minutes(tmp_path, monkeypatch):
    executable = program(tmp_path, "llama-server", "backend: CUDA runtime version 12\nversion: 1234 (abcd)")
    config = SimpleNamespace(engines={}, llama_server=executable)
    now = [10000]
    monkeypatch.setattr("loadcoach.component_versions.time.time", lambda: now[0])
    versions = Versions(tmp_path / "versions.db")
    asyncio.run(versions.refresh(config))
    assert versions.read()["llama_cpp"]["version"] == "1234 (abcd)"
    versions.db.close()
    versions = Versions(tmp_path / "versions.db")
    now[0] += EVERY - 1
    asyncio.run(versions.refresh(config))
    assert (tmp_path / "calls").read_text().splitlines() == ["called"]
    now[0] += 1
    asyncio.run(versions.refresh(config))
    assert len((tmp_path / "calls").read_text().splitlines()) == 2
    report = {"services": [{"id": "loadcoach", "installed": True}, {"id": "spotter", "installed": True}],
              "engines": [{"id": "llama_cpp", "installed": True}]}
    asyncio.run(versions.attach(report))
    assert report["services"][0]["version"] == report["services"][1]["version"] == versions.read()["suite"]["version"]
    assert report["engines"][0]["version"] == "1234 (abcd)"
    assert len((tmp_path / "calls").read_text().splitlines()) == 2  # rendering never runs an engine
    versions.db.close()


@pytest.fixture
def version_checkout(tmp_path):
    root=tmp_path/'checkout'; root.mkdir()
    subprocess.run(['git','init','-q',str(root)],check=True)
    def advance():
        subprocess.run(['git','-C',str(root),'-c','user.name=Test','-c','user.email=test@example.test',
                        'commit','--allow-empty','-qm','revision'],check=True)
        return git_version(root)
    advance()
    return root,advance


@pytest.mark.parametrize('operation',['attach','refresh'])
def test_restart_discards_stale_suite_identity_without_reprobing_engines(tmp_path,monkeypatch,version_checkout,operation):
    root,advance=version_checkout
    monkeypatch.setattr('loadcoach.component_versions.time.time',lambda:10000)
    executable=program(tmp_path,'llama-server','version: b123 (abcd)')
    config=SimpleNamespace(engines={},llama_server=executable)
    versions=Versions(tmp_path/'versions.db',root)
    asyncio.run(versions.refresh(config))
    previous=versions.read()['suite']['version']
    versions.db.close()
    current=advance()
    assert current!=previous
    versions=Versions(tmp_path/'versions.db',root)
    report={'services':[{'id':'loadcoach','installed':True}],'engines':[{'id':'llama_cpp','installed':True}]}
    if operation=='refresh':
        asyncio.run(versions.refresh(config))
    asyncio.run(versions.attach(report))
    assert report['services'][0]['version']==current
    assert report['engines'][0]['version']=='b123 (abcd)'
    assert (tmp_path/'calls').read_text().splitlines()==['called']
    versions.db.close()


def test_front_inventory_refreshes_expired_suite_identity_without_a_spotter(tmp_path,monkeypatch,version_checkout):
    root,advance=version_checkout
    now=[10000]
    monkeypatch.setattr('loadcoach.component_versions.time.time',lambda:now[0])
    versions=Versions(tmp_path/'versions.db',root)
    report={'services':[{'id':'turnstile','installed':True}],'engines':[]}
    asyncio.run(versions.attach(report))
    previous=report['services'][0]['version']
    current=advance()
    now[0]+=EVERY-1
    asyncio.run(versions.attach(report))
    assert report['services'][0]['version']==previous
    now[0]+=1
    asyncio.run(versions.attach(report))
    assert report['services'][0]['version']==current
    assert not (tmp_path/'calls').exists()
    versions.db.close()


def test_failed_probe_is_unknown_and_does_not_prevent_other_engines(tmp_path):
    broken = program(tmp_path, "llama-server", "unsupported option", status=1)
    audio = program(tmp_path, "audiocpp_server", "audio.cpp v0.9.2 (abcdef)")
    config = SimpleNamespace(engines={"audiocpp": {"enabled": False, "executable": audio}}, llama_server=broken)
    versions = Versions(tmp_path / "versions.db")
    versions.save("llama_cpp", "previous binary")
    asyncio.run(versions.refresh(config, force=True))
    assert not versions.read()["llama_cpp"]["version"]
    assert "status 1" in versions.read()["llama_cpp"]["version_error"]
    assert versions.read()["audiocpp"]["version"] == "audio.cpp v0.9.2 (abcdef)"
    versions.db.close()


def test_installation_forces_refresh_in_configured_store(tmp_path):
    (tmp_path / "settings").mkdir()
    executable = program(tmp_path, "llama-server", "version: b999 (abcd)")
    write_settings(tmp_path / "settings/loadcoach.toml", f'llama_server = "{executable}"\ndatabase = "{tmp_path / "core.db"}"\n')
    asyncio.run(update_installation(tmp_path))
    asyncio.run(update_installation(tmp_path))
    versions = Versions(tmp_path / "core.db")
    assert versions.read()["llama_cpp"]["version"] == "b999 (abcd)"
    assert len((tmp_path / "calls").read_text().splitlines()) == 2
    versions.db.close()


def test_update_reads_overrides_without_running_pending_settings_migrations(tmp_path, monkeypatch):
    """OWG update must finish while running services still hold the preceding schema."""
    import json
    from db import Database
    (tmp_path / 'settings').mkdir()
    first = program(tmp_path, 'first-engine', 'version: old')
    current = program(tmp_path, 'current-engine', 'version: current')
    store = Database.sqlite(tmp_path / 'core.db')
    with store.connection() as connection:
        connection.execute('CREATE TABLE settings_changed (program TEXT,name TEXT,value TEXT,by TEXT,at REAL)')
        connection.execute('INSERT INTO settings_changed VALUES (?,?,?,?,?)',
                           ('loadcoach','llama_server',json.dumps(current),'owner',1))
        connection.commit()
    write_settings(tmp_path / 'settings/loadcoach.toml', f'llama_server = "{first}"\ndatabase = "{tmp_path / "core.db"}"\n')

    def no_settings_migration(*args):
        raise AssertionError('An update version read must not acquire the settings schema lock.')
    monkeypatch.setattr('loadcoach.settings.migrate', no_settings_migration)
    asyncio.run(update_installation(tmp_path))
    versions = Versions(store)
    assert versions.read()['llama_cpp']['version'] == 'current'
    assert 'settings_seen' not in store.tables(versions.db)
    assert 'settings_resets' not in store.tables(versions.db)
    assert versions.db.execute('SELECT by,at FROM settings_changed').fetchall() == [('owner',1)]
    versions.db.close()


def test_update_version_step_finishes_with_old_postgresql_readers(postgres, tmp_path):
    """Use the updater's actual module command while a preceding service schema is in use."""
    import os
    from db import migrate
    from db.schemas import SETTINGS
    with postgres.connection() as connection:
        apply_frozen(postgres, connection, 'loadcoach.settings', SETTINGS[:1])
    settings = tmp_path / 'settings'
    settings.mkdir()
    executable = program(tmp_path, 'version-engine', 'version: b-postgresql')
    dsn_file = os.environ['SUITE_TEST_POSTGRES_DSN_FILE']
    write_settings(settings/'loadcoach.toml', f'llama_server = "{executable}"\n[databases.stores.core]\nengine = "postgresql"\n'
        f'dsn_file = "{dsn_file}"\n[databases.bindings]\n"loadcoach.core" = "core"\n')
    with postgres.connection() as previous_service:
        previous_service.execute('SELECT * FROM settings_seen').fetchall()
        result = subprocess.run([sys.executable, '-m', 'loadcoach.component_versions', '--root', str(tmp_path)],
                                capture_output=True, text=True, timeout=10)
        assert result.returncode == 0, result.stderr
        # A version refresh leaves the old service's schema alone.
        assert not previous_service.execute("SELECT 1 FROM information_schema.columns WHERE table_name='settings_seen' AND column_name='started'").fetchone()
    versions = Versions(postgres)
    assert versions.read()['llama_cpp']['version'] == 'b-postgresql'
    versions.db.close()


def test_probe_rejects_unbounded_output(tmp_path):
    executable = program(tmp_path, "verbose-engine", "x" * 17000)
    with pytest.raises(ValueError, match="too long"):
        asyncio.run(reported_version(executable))


@pytest.mark.parametrize("dry_run", [False, True])
def test_suite_installer_records_versions_after_engine_installation(tmp_path, dry_run):
    install = tmp_path / "installed suite"
    (install / "settings").mkdir(parents=True)
    executable = program(tmp_path, "llama-server", "version: b2026 (abcd)")
    write_settings(install / "settings/loadcoach.toml", f'llama_server = "{executable}"\ndatabase = "{tmp_path / "core.db"}"\n')
    source = (ROOT / "scripts/install-suite.sh").read_text()
    hook = '\n' + source.split("# Save versions after optional engines", 1)[1].split("\n", 1)[1].split("\nrender_unit()", 1)[0]
    # Run the actual installer hook and its dry-run guard, without provisioning services.
    answer = shell(tmp_path, '''
set -euo pipefail
ROOT=$INSTALL PY=$TEST_PYTHON DRY_RUN=$TEST_DRY_RUN
ui_step() { shift 2; "$@"; }
run() { :; }
die() { printf '%s\\n' "$@" >&2; exit 1; }
''' + one_function("scripts/install-suite.sh", "try_step") + hook,
        env={"INSTALL": str(install), "TEST_PYTHON": sys.executable, "TEST_DRY_RUN": str(int(dry_run))})
    assert answer.returncode == 0, answer.stdout + answer.stderr
    assert (tmp_path / "core.db").exists() is not dry_run
    assert (tmp_path / "calls").exists() is not dry_run
    if not dry_run:
        versions = Versions(tmp_path / "core.db")
        assert versions.read()["llama_cpp"]["version"] == "b2026 (abcd)"
        versions.db.close()


@pytest.mark.parametrize("minutes", [0, -1, True, "5", float("nan"), float("inf")])
def test_version_interval_rejects_invalid_values(minutes):
    with pytest.raises(ValueError, match="component_versions_every"):
        interval_seconds(minutes)


def test_configured_interval_refreshes_both_suite_and_native_versions(tmp_path, monkeypatch, version_checkout):
    root, advance = version_checkout
    now = [10000]
    monkeypatch.setattr("loadcoach.component_versions.time.time", lambda: now[0])
    executable = program(tmp_path, "llama-server", "version: b77")
    config = SimpleNamespace(engines={}, llama_server=executable)
    versions = Versions(tmp_path / "versions.db", root, minutes=5)
    asyncio.run(versions.refresh(config))
    previous = versions.read()["suite"]["version"]
    current = advance()
    now[0] += 299
    asyncio.run(versions.refresh(config))
    assert versions.read()["suite"]["version"] == previous
    assert len((tmp_path / "calls").read_text().splitlines()) == 1
    now[0] += 1
    asyncio.run(versions.refresh(config))
    assert versions.read()["suite"]["version"] == current
    assert len((tmp_path / "calls").read_text().splitlines()) == 2
    versions.db.close()


def test_background_checker_reads_live_interval_and_recovers_after_a_failed_check(tmp_path, monkeypatch, capsys):
    versions = Versions(tmp_path / "versions.db")
    minutes, checks, waits, sleeps = [60], [], [], []

    async def wait():
        waits.append(True)

    async def refresh(**kwargs):
        checks.append((versions.every, kwargs["settings"]))
        if len(checks) == 1:
            raise OSError("store unavailable")

    async def sleep(seconds):
        sleeps.append(seconds)
        minutes[0] = 0.5
        if len(sleeps) == 2:
            raise asyncio.CancelledError

    monkeypatch.setattr(versions, "refresh", refresh)
    monkeypatch.setattr("loadcoach.component_versions.asyncio.sleep", sleep)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(versions.watch(settings=tmp_path / "loadcoach.toml", minutes=lambda: minutes[0],
                                   gate=SimpleNamespace(wait=wait)))
    assert [every for every, _ in checks] == [3600, 30]
    assert all(path == tmp_path / "loadcoach.toml" for _, path in checks)
    assert len(waits) == 2 and sleeps == [60, 30]
    assert "store unavailable" in capsys.readouterr().err
    versions.db.close()


def test_front_runs_a_checker_and_applies_saved_interval_changes_and_resets(tmp_path, monkeypatch):
    import threading
    import httpx
    from starlette.testclient import TestClient
    from loadcoach.groups import Group
    from loadcoach.settings import said
    from loadcoach.users import Users
    from test_turnstile import Compute
    from front_helpers import machine_key
    from turnstile.app import build_app, load_settings

    path = tmp_path / "weightroom.toml"
    write_settings(path, 'compute = "http://compute:8442"\n[turnstile]\nkeep_console_settings_on_front = true\ncomponent_versions_every = 5\n')
    entered, cancelled, captured = threading.Event(), threading.Event(), {}

    async def watch(self, **kwargs):
        captured.update(kwargs)
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    monkeypatch.setattr(Versions, "watch", watch)
    users = Users(str(tmp_path / "accounts.db"), {"admin": Group(can=frozenset({"manage-settings"}))})
    users.add("pat", "admin")
    headers = {"authorization": "Bearer " + users.new_key("pat")}
    app = build_app(load_settings(path), httpx.AsyncClient(transport=Compute(machine_key(tmp_path))), users=users)
    changes = app.state.console_settings.changes
    changes.seen("turnstile", said({"component_versions_every": 5}, {"component_versions_every": 5}, {}))
    with TestClient(app, base_url="http://front:8442") as client:
        assert entered.wait(2)
        assert captured["settings"] == tmp_path / "loadcoach.toml"
        assert captured["minutes"]() == 5
        for value in (0, -1, True, "invalid"):
            assert client.post("/loadcoach/settings/turnstile", json={"component_versions_every": value}, headers=headers).status_code == 400
        assert not changes.of("turnstile")
        assert client.post("/loadcoach/settings/turnstile", json={"component_versions_every": 10}, headers=headers).status_code == 200
        assert captured["minutes"]() == 10
        assert client.post("/loadcoach/settings/turnstile", json={"component_versions_every": None}, headers=headers).status_code == 200
        assert captured["minutes"]() == 5
    assert cancelled.is_set()
    users.db.close()
