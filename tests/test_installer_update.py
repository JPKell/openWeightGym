"""Code updates select current source without resuming setup or rebuilding engines."""
import importlib.util
from io import BytesIO
import json
import os
import shutil
import shlex
import subprocess
import sys
from zipfile import ZipFile

import pytest
from starlette.applications import Starlette
from starlette.routing import Mount
from starlette.staticfiles import StaticFiles
from starlette.testclient import TestClient

from test_setup_recovery import ROOT, one_function, script_functions, shell
from test_postgresql import postgres  # noqa: F401
from db.migrations import apply_frozen


def git(*args):
    return subprocess.run(["git", *map(str, args)], check=True, text=True, capture_output=True)


@pytest.fixture
def checkout(tmp_path):
    origin = tmp_path / "origin"
    origin.mkdir()
    (origin / "install.sh").write_text("#!/bin/bash\n# fixture checkout\n")
    (origin / "pyproject.toml").write_text('[project]\nversion = "0.1.0"\n')
    (origin / "code.txt").write_text("old code\n")
    git("init", "-b", "main", origin)
    git("-C", origin, "config", "user.name", "Update fixture")
    git("-C", origin, "config", "user.email", "fixture@example.invalid")
    git("-C", origin, "add", ".")
    git("-C", origin, "commit", "-m", "initial")
    installed = tmp_path / "installed suite"
    git("clone", origin, installed)
    (origin / "code.txt").write_text("new code\n")
    git("-C", origin, "commit", "-am", "update")
    return installed


def run_update(tmp_path, installed, *, menu=False, env=None):
    source = script_functions("install.sh") + '''
source "$TEST_REPO/scripts/lib/ui.sh"
source "$TEST_REPO/scripts/lib/detect.sh"
source "$TEST_REPO/scripts/lib/receipt.sh"
source "$TEST_REPO/scripts/lib/compose.sh"
load_ui() { CHECKOUT=$INSTALL; }
forbidden() { printf 'Unexpected install action: %s\\n' "$*" >&2; exit 91; }
warm_up() { forbidden warm_up; }
interrupted_menu() { forbidden interrupted_menu; }
resume_settings() { forbidden resume_settings; }
reinstall() { forbidden reinstall; }
apply_components() { forbidden apply_components; }
loading_plates() { forbidden loading_plates; }
setting_up() { forbidden setting_up; }
write_receipt() { forbidden write_receipt; }
'''
    if menu:
        source += '''
parse_arguments --dir "$INSTALL"
ui_init
receipt_load "$INSTALL"
installed_menu
'''
    else:
        source += 'main --update --dir "$INSTALL" --yes --strata install\n'
    return shell(tmp_path, source, env={"INSTALL": str(installed), **(env or {})})


@pytest.mark.parametrize("state,operation", [("complete", "install"), ("pending", "install"),
                                           ("pending", "components"), ("legacy", "")])
def test_update_pulls_code_and_leaves_pending_engines_and_other_state_alone(tmp_path, checkout, state, operation):
    retained = {
        "settings/loadcoach.toml": 'llama_server = "/installed/server"\n',
        "runtimes/strata/partial-build": "keep failed build\n",
        "runtimes/llamacpp/current/llama-server": "keep installed engine\n",
        "data/records": "keep data\n",
    }
    if state != "legacy":
        retained[".install-receipt"] = (f"state={state}\noperation={operation}\nmode=user\n"
            "topology=compute\nservices=loadcoach,spotter,voice\nstrata=install\nstrata_host_ram_mib=20000\n"
            "sdcpp=install\naudiocpp=install\n")
    for name, content in retained.items():
        path = checkout / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
    answer = run_update(tmp_path, checkout)
    assert answer.returncode == 0, answer.stdout + answer.stderr
    assert (checkout / "code.txt").read_text() == "new code\n"
    assert all((checkout / name).read_text() == content for name, content in retained.items())
    assert not (checkout / ".venv").exists()
    if state == "pending":
        assert "unfinished installation is still saved" in answer.stdout
    elif state == "legacy":
        assert not (checkout / ".install-receipt").exists()


def test_update_in_docker_builds_the_image_for_the_new_commit_and_keeps_the_defaults_with_it(tmp_path, checkout):
    suite = tmp_path / "suite"
    (suite / "settings/defaults").mkdir(parents=True)
    (suite / "settings/defaults/old.toml").write_text("gone\n")
    (suite / "settings/weightroom.toml").write_text("kept\n")
    origin = tmp_path / "origin"
    (origin / "settings/defaults").mkdir(parents=True)
    (origin / "settings/defaults/weightroom.toml").write_text("shipped\n")
    git("-C", origin, "add", ".")
    git("-C", origin, "commit", "-m", "defaults")
    (checkout / ".install-receipt").write_text(f"mode=user\ntopology=front\nservices=weightroom,turnstile,toollocker\n"
                                               f"container=compose\nsuite_dir={suite}\nlan_address=192.0.2.10\n")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "docker").write_text('#!/bin/sh\nprintf "APP_VERSION=%s %s\\n" "$APP_VERSION" "$*" >>"$DOCKER_CALLS"\n')
    (bin_dir / "docker").chmod(0o755)
    calls = tmp_path / "docker-calls"
    answer = run_update(tmp_path, checkout, env={"PATH": f"{bin_dir}:{os.environ['PATH']}", "DOCKER_CALLS": str(calls), "NODE_AUTH_TOKEN": "a-read-token"})
    assert answer.returncode == 0, answer.stdout + answer.stderr
    assert "a-read-token" not in answer.stdout + answer.stderr + (tmp_path / "install.log").read_text()
    head = git("-C", checkout, "rev-parse", "--short=7", "HEAD").stdout.strip()
    assert calls.read_text().splitlines() == [f"APP_VERSION=0.1.0-{head} compose --project-directory {checkout} -f {checkout}/compose.yaml build"]
    assert (suite / "settings/defaults/weightroom.toml").read_text() == "shipped\n"
    assert not (suite / "settings/defaults/old.toml").exists()
    assert (suite / "settings/weightroom.toml").read_text() == "kept\n"
    assert "owg restart" in answer.stdout


def test_update_in_docker_builds_with_the_pulled_commits_build_steps(tmp_path, checkout):
    """A pull that changes how the image is built takes effect in the same update, not the next one."""
    suite = tmp_path / "suite"
    (suite / "settings").mkdir(parents=True)
    origin = tmp_path / "origin"
    (origin / "scripts/lib").mkdir(parents=True)
    (origin / "scripts/lib/compose.sh").write_text((ROOT / "scripts/lib/compose.sh").read_text().replace(
        "compose_update() {\n", 'compose_update() {\n  printf "new build steps\\n" >>"$DOCKER_CALLS"\n', 1))
    git("-C", origin, "add", ".")
    git("-C", origin, "commit", "-m", "new build steps")
    (checkout / ".install-receipt").write_text(f"mode=user\ntopology=front\nservices=weightroom,turnstile,toollocker\n"
                                               f"container=compose\nsuite_dir={suite}\nlan_address=192.0.2.10\n")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "docker").write_text('#!/bin/sh\necho "docker $*" >>"$DOCKER_CALLS"\n')
    (bin_dir / "docker").chmod(0o755)
    calls = tmp_path / "docker-calls"
    answer = run_update(tmp_path, checkout, env={"PATH": f"{bin_dir}:{os.environ['PATH']}", "DOCKER_CALLS": str(calls), "NODE_AUTH_TOKEN": "a-read-token"})
    assert answer.returncode == 0, answer.stdout + answer.stderr
    assert calls.read_text().splitlines()[0] == "new build steps"


@pytest.mark.parametrize("gh", ["signed in", "missing"])
def test_update_in_docker_takes_the_npm_token_from_the_github_cli_or_stops_before_building(tmp_path, checkout, gh):
    """The console's web build needs a token that may read packages: the GitHub CLI's sign-in gives it, never printed."""
    suite = tmp_path / "suite"
    (suite / "settings").mkdir(parents=True)
    (checkout / ".install-receipt").write_text(f"mode=user\ntopology=front\nservices=weightroom,turnstile,toollocker\n"
                                               f"container=compose\nsuite_dir={suite}\nlan_address=192.0.2.10\n")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "docker").write_text('#!/bin/sh\n[ -n "$NODE_AUTH_TOKEN" ] && echo "token set $*" >>"$DOCKER_CALLS"\n')
    (bin_dir / "docker").chmod(0o755)
    (bin_dir / "gh").write_text('#!/bin/sh\n[ "$1 $2" = "auth token" ] && echo gho_from_the_cli && exit 0\nexit 1\n' if gh == "signed in" else "#!/bin/sh\nexit 1\n")
    (bin_dir / "gh").chmod(0o755)
    calls = tmp_path / "docker-calls"
    environment = {key: value for key, value in os.environ.items() if key != "NODE_AUTH_TOKEN"}
    answer = run_update(tmp_path, checkout, env={**environment, "PATH": f"{bin_dir}:{os.environ['PATH']}", "DOCKER_CALLS": str(calls)})
    shown = answer.stdout + answer.stderr + (tmp_path / "install.log").read_text()
    assert "gho_from_the_cli" not in shown
    if gh == "signed in":
        assert answer.returncode == 0, shown
        assert calls.read_text().startswith("token set compose ")
    else:
        assert answer.returncode != 0 and "gh auth login, with read:packages" in shown
        assert not calls.exists()


def test_installed_menu_update_does_not_reinstall(tmp_path, checkout):
    answer = run_update(tmp_path, checkout, menu=True)
    assert answer.returncode == 0, answer.stdout + answer.stderr
    assert (checkout / "code.txt").read_text() == "new code\n"


def voice_download_sources(checkout):
    """Publish the real packager inputs through the fixture's normal Git update."""
    origin = checkout.parent / 'origin'
    sources = ['scripts/package-voice-desktop.py']
    sources += [f'voice/{name}.py' for name in ('__init__', 'desktop', 'desktop_audio', 'echo', 'protocol')]
    sources += [f'desktop/{name}' for name in ('requirements.txt', 'README.txt', 'Voice.cmd', 'Voice.command')]
    for name in sources:
        target = origin / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / name, target)
    git('-C', origin, 'add', '.')
    git('-C', origin, 'commit', '-m', 'publish desktop client')
    interpreter = checkout / '.venv/bin/python'
    interpreter.parent.mkdir(parents=True)
    interpreter.symlink_to(sys.executable)
    settings = checkout / 'settings/weightroom.toml'
    settings.parent.mkdir()
    settings.write_text('data = "../data"\n')


def test_update_builds_missing_and_stale_voice_download_from_installed_source(tmp_path, checkout):
    voice_download_sources(checkout)
    destination = checkout / 'weightroom/static/LoadCoach-Voice.zip'
    for old_archive in (None, b'stale archive'):
        if old_archive is not None:
            destination.write_bytes(old_archive)
        answer = run_update(tmp_path, checkout)
        assert answer.returncode == 0, answer.stdout + answer.stderr
        if old_archive is not None:
            assert 'Already up to date' in answer.stdout
        app = Starlette(routes=[Mount('/static', StaticFiles(directory=destination.parent))])
        with TestClient(app) as client:
            download = client.get('/static/LoadCoach-Voice.zip')
        assert download.status_code == 200 and download.headers['content-type'] == 'application/zip'
        with ZipFile(BytesIO(download.content)) as archive:
            assert archive.testzip() is None
            expected = {f'LoadCoach-Voice/voice/{name}' for name in (
                '__init__.py', 'desktop.py', 'desktop_audio.py', 'echo.py', 'protocol.py')}
            expected |= {f'LoadCoach-Voice/{name}' for name in (
                'requirements.txt', 'README.txt', 'Voice.cmd', 'Voice.command')}
            assert set(archive.namelist()) == expected
            assert archive.read('LoadCoach-Voice/voice/desktop.py') == (checkout / 'voice/desktop.py').read_bytes()
            assert archive.getinfo('LoadCoach-Voice/Voice.command').external_attr >> 16 == 0o100755


def test_update_reports_packaging_failure_instead_of_success(tmp_path, checkout):
    voice_download_sources(checkout)
    destination = checkout / 'weightroom/static/LoadCoach-Voice.zip'
    destination.parent.mkdir(parents=True)
    destination.write_bytes(b'previous download')
    origin = checkout.parent / 'origin'
    (origin / 'voice/desktop.py').unlink()
    git('-C', origin, 'commit', '-am', 'simulate missing desktop source')
    answer = run_update(tmp_path, checkout)
    assert answer.returncode != 0
    assert 'Voice desktop download could not be built' in answer.stderr
    assert 'Code update complete' not in answer.stdout
    assert destination.read_bytes() == b'previous download'
    assert list(destination.parent.iterdir()) == [destination]


@pytest.mark.parametrize('service,dry_run', [('weightroom', False), ('weightroom', True), ('loadcoach', False)])
def test_install_and_repair_build_voice_download_only_for_console(tmp_path, checkout, service, dry_run):
    voice_download_sources(checkout)
    git('-C', checkout, 'pull', '--ff-only')
    suite = (ROOT / 'scripts/install-suite.sh').read_text()
    start = suite.index("\nif has_service weightroom; then\n  try_step 'Building the Voice desktop download'")
    end = suite.index('\nmkdir_if_real()', start)
    source = '''set -euo pipefail
source "$TEST_REPO/scripts/lib/ui.sh"
ui_init
ROOT=$INSTALL DRY_RUN=$TEST_DRY_RUN
has_service() { [[ $1 == "$TEST_SERVICE" ]]; }
die() { ui_die "$@"; }
''' + one_function('scripts/install-suite.sh', 'quote_command') + '\n' + \
        one_function('scripts/install-suite.sh', 'run') + '\n' + \
        one_function('scripts/install-suite.sh', 'try_step') + suite[start:end]
    answer = shell(tmp_path, source, env={'INSTALL': str(checkout), 'TEST_SERVICE': service,
                                         'TEST_DRY_RUN': str(int(dry_run))})
    assert answer.returncode == 0, answer.stdout + answer.stderr
    assert (checkout / 'weightroom/static/LoadCoach-Voice.zip').exists() == (service == 'weightroom' and not dry_run)
    if dry_run:
        assert 'DRY RUN:' in answer.stdout and 'package-voice-desktop.py' in answer.stdout


@pytest.mark.parametrize("failure", ["local-edits", "unreachable-origin", "not-a-checkout"])
def test_failed_update_does_not_resume_and_retry_is_also_code_only(tmp_path, checkout, failure):
    receipt = checkout / ".install-receipt"
    saved = "state=pending\noperation=components\nstrata=install\n"
    receipt.write_text(saved)
    if failure == "local-edits":
        (checkout / "code.txt").write_text("user edits\n")
    elif failure == "unreachable-origin":
        git("-C", checkout, "remote", "set-url", "origin", tmp_path / "missing-origin")
    else:
        (checkout / ".git").rename(checkout / "retained-git")
    answer = run_update(tmp_path, checkout)
    assert answer.returncode != 0
    assert "--update" in answer.stderr and "Run the code update again:" in answer.stderr
    assert "Unexpected install action" not in answer.stderr
    assert receipt.read_text() == saved
    assert (checkout / "code.txt").read_text() == ("user edits\n" if failure == "local-edits" else "old code\n")


def test_bootstrap_update_retry_preserves_update_flag(tmp_path):
    answer = shell(tmp_path, script_functions("install.sh") + '''
source "$TEST_REPO/scripts/lib/ui.sh"
source "$TEST_REPO/scripts/lib/detect.sh"
parse_arguments --update --dir "$INSTALL"
set_retry
printf '%s\\n' "$OWG_RETRY_COMMAND" "$OWG_RETRY"
''', env={"INSTALL": str(tmp_path / "missing")})
    assert answer.returncode == 0, answer.stderr
    assert "| bash -s -- --dir" in answer.stdout and "--update" in answer.stdout
    assert "Run the code update again:" in answer.stdout


def source_helper():
    spec = importlib.util.spec_from_file_location('runtime_source_update', ROOT / 'scripts/update-runtime-source.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


HARDENED = 'NoNewPrivileges=yes\nProtectSystem=full\n'


def installed_unit(tmp_path, root, program='weightroom'):
    """Write an installed unit, already hardened, and its empty drop-in folder."""
    units = tmp_path / 'config/systemd/user'
    units.mkdir(parents=True, exist_ok=True)
    (units / f'{program}.service').write_text(f'[Service]\nExecStart="{root}/.venv/bin/{program}" --config settings.toml\n{HARDENED}')
    dropins = units / f'{program}.service.d'
    dropins.mkdir(exist_ok=True)
    return units, dropins


def test_source_update_preserves_custom_libraries_other_policies_and_rollback(tmp_path, monkeypatch):
    root = tmp_path / 'installed suite'
    units, dropins = installed_unit(tmp_path, root)
    pin = dropins / 'zz-source.conf'
    original = '[Service]\nEnvironment="CUDA_VISIBLE_DEVICES=0" "PYTHONPATH=/old/release:/custom/libs"\nMemoryMax=12G\n'
    pin.write_text(original)
    policy = dropins / 'resources.conf'
    policy.write_text('[Service]\nCPUQuota=200%\nEnvironment="LD_LIBRARY_PATH=/cuda/lib"\n')
    helper = source_helper()
    calls = []
    monkeypatch.setattr(helper.subprocess, 'run', lambda command, **kwargs: calls.append(command))
    changes = helper.plan(root, units, ['weightroom'])
    assert list(changes) == [pin]
    helper.apply(changes, tmp_path / 'recovery')
    assert f'"PYTHONPATH={root}:/old/release:/custom/libs"' in pin.read_text()
    assert '"CUDA_VISIBLE_DEVICES=0"' in pin.read_text() and 'MemoryMax=12G' in pin.read_text()
    assert policy.read_text() == '[Service]\nCPUQuota=200%\nEnvironment="LD_LIBRARY_PATH=/cuda/lib"\n'
    assert calls == [['systemctl','--user','daemon-reload']]
    manifest = next((tmp_path / 'recovery').glob('*/manifest.json'))
    saved = manifest.parent / json.loads(manifest.read_text())[str(pin)]
    assert saved.read_text() == original and saved.stat().st_mode & 0o777 == 0o600
    assert helper.plan(root, units, ['weightroom']) == {}


def test_update_hardens_every_installed_unit_once_and_keeps_its_own_choices(tmp_path, monkeypatch):
    """Phase 13: an older unit gains NoNewPrivileges and ProtectSystem; one that sets either keeps it."""
    root = tmp_path / 'installed suite'
    units, _ = installed_unit(tmp_path, root, 'spotter')
    unit = units / 'spotter.service'
    old = f'[Service]\nExecStart="{root}/.venv/bin/spotter"\nProtectSystem=strict\n\n[Install]\nWantedBy=default.target\n'
    unit.write_text(old)
    helper = source_helper()
    monkeypatch.setattr(helper.subprocess, 'run', lambda *a, **k: None)
    helper.apply(helper.plan(root, units, ['spotter']), tmp_path / 'recovery')
    text = unit.read_text()
    service = text.split('[Install]')[0]
    assert 'NoNewPrivileges=yes\n' in service and 'ProtectSystem=strict\n' in service
    assert 'ProtectSystem=full' not in text and text.endswith('[Install]\nWantedBy=default.target\n')
    assert helper.plan(root, units, ['spotter']) == {}


def test_hardening_reaches_only_the_service_section():
    """Directives go at the end of [Service], never into [Unit] or [Install], even without a final newline."""
    helper = source_helper()
    text = '[Unit]\nDescription=x\n[Service]\nExecStart=/bin/true'
    assert helper.hardening(text) == '[Unit]\nDescription=x\n[Service]\nExecStart=/bin/true\n' + HARDENED
    assert helper.hardening('[Unit]\nDescription=x\n') == '[Unit]\nDescription=x\n'
    assert helper.hardening(helper.hardening(text)) == helper.hardening(text)


def test_shipped_units_carry_the_hardening():
    """Fresh installs get the same two directives as upgraded ones."""
    for unit in sorted((ROOT / 'services').glob('*.service')):
        service = unit.read_text().split('[Service]', 1)[1].split('\n[', 1)[0]
        assert 'NoNewPrivileges=yes\n' in service and 'ProtectSystem=full\n' in service, unit.name


@pytest.mark.parametrize('delegate', ['', 'Delegate=no\n', 'Delegate=cpu pids\n', 'Delegate=yes\n'])
def test_native_worker_upgrade_enables_engine_caps_and_preserves_existing_policies(tmp_path, monkeypatch, delegate):
    root = tmp_path / 'installed suite'
    units, dropins = installed_unit(tmp_path, root, 'loadcoach')
    unit = units / 'loadcoach.service'
    original = unit.read_text().rstrip('\n')
    unit.write_text(original)  # legacy unit without a final newline
    policy = dropins / 'resources.conf'
    retained = 'MemoryHigh=11G\nMemoryMax=13G\nMemorySwapMax=0\nCPUQuota=150%\nEnvironment="LD_LIBRARY_PATH=/custom/cuda"\n'
    policy.write_text('[Service]\n' + delegate + 'DelegateSubgroup=old-supervisor\n' + retained)
    helper = source_helper()
    monkeypatch.setattr(helper.subprocess, 'run', lambda *a, **k: None)
    changes = helper.plan(root, units, ['loadcoach'])
    helper.apply(changes, tmp_path / 'recovery')
    assert '\nDelegate=memory\nDelegateSubgroup=supervisor\n' in unit.read_text()
    after = policy.read_text()
    assert retained in after and 'DelegateSubgroup=supervisor\n' in after
    if delegate == 'Delegate=cpu pids\n':
        assert 'Delegate=cpu pids memory\n' in after
    if delegate == 'Delegate=yes\n':
        assert delegate in after
    assert helper.plan(root, units, ['loadcoach']) == {}
    manifest = next((tmp_path / 'recovery').glob('*/manifest.json'))
    saved = manifest.parent / json.loads(manifest.read_text())[str(unit)]
    assert saved.read_text() == original
    assert all('MemoryMax=' not in text for text in (unit.read_text(), (ROOT / 'services/loadcoach-strata.conf').read_text()))
    template = (ROOT / 'services/loadcoach.service').read_text()
    assert 'Delegate=memory\nDelegateSubgroup=supervisor\n' in template


def test_worker_delegation_upgrade_rolls_back_on_failed_reload_and_skips_foreign_units(tmp_path, monkeypatch):
    root = tmp_path / 'installed'
    units, _ = installed_unit(tmp_path, root, 'loadcoach')
    unit = units / 'loadcoach.service'
    original = unit.read_text()
    helper = source_helper()
    def failed(command, **kwargs):
        if kwargs.get('check'):
            raise subprocess.CalledProcessError(1, command)
    monkeypatch.setattr(helper.subprocess, 'run', failed)
    with pytest.raises(subprocess.CalledProcessError):
        helper.apply(helper.plan(root, units, ['loadcoach']), tmp_path / 'recovery')
    assert unit.read_text() == original
    assert helper.plan(tmp_path / 'another installation', units, ['loadcoach']) == {}


def test_environment_file_cannot_restore_an_old_pin(tmp_path):
    root = tmp_path / 'installed'
    units, dropins = installed_unit(tmp_path, root)
    environment = tmp_path / 'runtime.env'
    environment.write_text('PRIVATE_TOKEN=do-not-print\nPYTHONPATH="/old release:/vendor"\n')
    (dropins / 'environment.conf').write_text(f'[Service]\nEnvironmentFile="{environment}"\n')
    changes = source_helper().plan(root, units, ['weightroom'])
    assert changes[environment][1] == f'PRIVATE_TOKEN=do-not-print\nPYTHONPATH="{root}:/old release:/vendor"\n'


def test_foreign_units_are_untouched_and_unsupported_commands_fail_before_writing(tmp_path):
    root = tmp_path / 'installed'
    units, dropins = installed_unit(tmp_path, tmp_path / 'different-installation')
    pin = dropins / 'source.conf'
    pin.write_text('[Service]\nEnvironment="PYTHONPATH=/older"\n')
    helper = source_helper()
    assert helper.plan(root, units, ['weightroom']) == {}
    (units / 'weightroom.service').write_text(f'[Service]\nExecStart={root}/.venv/bin/weightroom\n')
    command = dropins / 'zz-command.conf'
    command.write_text('[Service]\nExecStart=\nExecStart=/old/.venv/bin/weightroom\n')
    with pytest.raises(ValueError, match='outside this checkout'):
        helper.plan(root, units, ['weightroom'])
    assert pin.read_text() == '[Service]\nEnvironment="PYTHONPATH=/older"\n'


def test_failed_reload_restores_source_override(tmp_path, monkeypatch):
    root = tmp_path / 'installed'
    units, dropins = installed_unit(tmp_path, root)
    pin = dropins / 'source.conf'
    original = '[Service]\nEnvironment="PYTHONPATH=/old"\n'
    pin.write_text(original)
    helper = source_helper()
    def failed(command, **kwargs):
        if kwargs.get('check'):
            raise subprocess.CalledProcessError(1,command)
    monkeypatch.setattr(helper.subprocess,'run',failed)
    with pytest.raises(subprocess.CalledProcessError):
        helper.apply(helper.plan(root,units,['weightroom']),tmp_path/'recovery')
    assert pin.read_text() == original


def test_restart_selects_source_before_restarting_services(tmp_path):
    source = 'source "$TEST_REPO/scripts/lib/ui.sh"\nui_init\n' + one_function('scripts/owg','control') + '''
ROOT="$INSTALL"
refresh_runtime_sources() { printf 'source:%s\\n' "$*" >> "$SOURCE_CALLS"; }
refresh_component_versions() { printf 'versions:%s\\n' "$*" >> "$SOURCE_CALLS"; }
owg_systemctl() { printf 'service:%s\\n' "$*" >> "$SOURCE_CALLS"; }
control restart weightroom turnstile
'''
    calls = tmp_path / 'restart-calls'
    answer = shell(tmp_path,source,env={'INSTALL':str(tmp_path/'installed'),'SOURCE_CALLS':str(calls)})
    assert answer.returncode == 0, answer.stderr
    lines = calls.read_text().splitlines()
    assert lines == [f'source:{tmp_path}/installed weightroom turnstile',
                     'service:stop turnstile.service','service:stop weightroom.service',
                     'service:start weightroom.service','service:start turnstile.service',
                     f'versions:{tmp_path}/installed']


def test_restart_stops_if_source_selection_fails(tmp_path):
    source = 'source "$TEST_REPO/scripts/lib/ui.sh"\nui_init\n' + one_function('scripts/owg','control') + '''
ROOT="$INSTALL"
refresh_runtime_sources() { return 1; }
owg_systemctl() { printf 'UNEXPECTED SERVICE RESTART\\n'; }
control restart weightroom
'''
    answer = shell(tmp_path,source,env={'INSTALL':str(tmp_path/'installed')})
    assert answer.returncode == 1
    assert 'UNEXPECTED SERVICE RESTART' not in answer.stdout


def test_update_selects_checkout_even_when_git_is_already_current(tmp_path, checkout):
    interpreter = checkout / '.venv/bin/python'
    interpreter.parent.mkdir(parents=True)
    interpreter.symlink_to(sys.executable)
    helper = checkout / 'scripts/update-runtime-source.py'
    helper.parent.mkdir()
    shutil.copyfile(ROOT / 'scripts/update-runtime-source.py',helper)
    _, dropins = installed_unit(tmp_path,checkout)
    pin = dropins / 'zz-source.conf'
    tools = tmp_path / 'tools'
    tools.mkdir()
    systemctl = tools / 'systemctl'
    systemctl.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$SOURCE_CALLS"\n')
    systemctl.chmod(0o755)
    calls = tmp_path / 'source-calls'
    env = {'PATH':str(tools)+os.pathsep+os.environ['PATH'], 'SOURCE_CALLS':str(calls)}
    for index in range(2):
        pin.write_text('[Service]\nEnvironment="PYTHONPATH=/old/release"\n')
        answer = run_update(tmp_path,checkout,env=env)
        assert answer.returncode == 0, answer.stdout + answer.stderr
        assert f'PYTHONPATH={checkout}:/old/release' in pin.read_text()
        if index:
            assert 'Already up to date' in answer.stdout
    assert calls.read_text().splitlines() == ['--user daemon-reload','--user daemon-reload']


def test_code_update_records_current_versions_in_the_node_store(tmp_path, checkout):
    from loadcoach.component_versions import Versions, git_version
    from test_component_versions import program

    origin = checkout.parent / "origin"
    module = origin / "loadcoach/component_versions.py"
    module.parent.mkdir()
    shutil.copyfile(ROOT / "loadcoach/component_versions.py", module)
    git("-C", origin, "add", ".")
    git("-C", origin, "commit", "-m", "publish component recorder")
    interpreter = checkout / ".venv/bin/python"
    interpreter.parent.mkdir(parents=True)
    # Keep the test environment's dependencies; a bare interpreter symlink loses its venv.
    interpreter.write_text(f'#!/bin/sh\nexec {shlex.quote(sys.executable)} "$@"\n')
    interpreter.chmod(0o755)
    (checkout / "settings").mkdir()
    executable = program(tmp_path, "llama-server", "version: b2026")
    store = checkout / "data/core.db"
    (checkout / "settings/loadcoach.toml").write_text(f'llama_server = "{executable}"\ndatabase = "{store}"\n')
    for _ in range(2):  # even an already-current checkout must refresh its recorded identities
        answer = run_update(tmp_path, checkout)
        assert answer.returncode == 0, answer.stdout + answer.stderr
        versions = Versions(store)
        assert versions.read()["suite"]["version"] == git_version(checkout)
        assert versions.read()["llama_cpp"]["version"] == "b2026"
        versions.db.close()
    assert len((tmp_path / "calls").read_text().splitlines()) == 2


@pytest.mark.parametrize("action", ["start", "restart", "stop"])
def test_service_control_records_versions_only_after_success(tmp_path, action):
    source = 'source "$TEST_REPO/scripts/lib/ui.sh"\nui_init\n' + one_function("scripts/owg", "control") + '''
ROOT="$INSTALL"
refresh_runtime_sources() { :; }
refresh_component_versions() { echo recorded; }
owg_systemctl() { return "$SERVICE_STATUS"; }
control "$TEST_ACTION" loadcoach
'''
    for status in (0, 1):
        answer = shell(tmp_path, source, env={"INSTALL": str(tmp_path / "installed"),
                       "TEST_ACTION": action, "SERVICE_STATUS": str(status)})
        assert answer.returncode == status
        assert ("recorded" in answer.stdout) == (status == 0 and action != "stop")



def test_multi_service_restart_releases_old_postgresql_readers_before_migration(postgres,tmp_path):
    """The real restart coordinator must release old keys readers before account DDL starts."""
    from db import migrate
    from db.schemas import USERS
    with postgres.connection() as connection:
        apply_frozen(postgres,connection,'loadcoach.users',USERS[:7])
    reader=postgres.connect()
    reader.execute('SELECT * FROM keys').fetchall()
    backend=reader.execute('SELECT pg_backend_pid()').fetchone()[0]
    controller='''import os,sys
from db import Database,Store
from loadcoach.users import Users
action,unit=sys.argv[1:]
source=Database(Store(name="restart-fixture",engine="postgresql",dsn_file=os.environ["SUITE_TEST_POSTGRES_DSN_FILE"],options={"options":"-c lock_timeout=800ms"}))
if unit=="turnstile.service" and action in ("stop","restart"):
    with source.transaction() as connection:connection.execute("SELECT pg_terminate_backend(?)",(int(os.environ["OLD_READER"]),))
if unit=="weightroom.service" and action in ("start","restart"):
    users=Users(source,{})
    users.db.close()
'''
    source='source "$TEST_REPO/scripts/lib/ui.sh"\nui_init\n'+one_function('scripts/owg','control')+'''
cd "$TEST_REPO"
ROOT=$TEST_REPO
refresh_runtime_sources() { :; }
refresh_component_versions() { :; }
owg_systemctl() { "$TEST_PYTHON" -c "$TEST_CONTROLLER" "$@"; }
control restart weightroom turnstile
'''
    try:
        answer=shell(tmp_path,source,env={'TEST_PYTHON':sys.executable,'TEST_CONTROLLER':controller,
            'OLD_READER':str(backend),'SUITE_TEST_POSTGRES_DSN_FILE':postgres.store.dsn_file})
        assert answer.returncode==0,answer.stdout+answer.stderr
        with postgres.connection() as connection:
            assert 'kind' in {row[0] for row in connection.execute("SELECT column_name FROM information_schema.columns WHERE table_name='keys'")}
    finally:reader.close()



def test_multi_service_restart_does_not_start_or_record_versions_after_a_stop_failure(tmp_path):
    source='source "$TEST_REPO/scripts/lib/ui.sh"\nui_init\n'+one_function('scripts/owg','control')+'''
ROOT="$INSTALL"
refresh_runtime_sources() { :; }
refresh_component_versions() { echo UNEXPECTED_VERSIONS; }
owg_systemctl() {
  printf 'service:%s\\n' "$*" >> "$STOP_CALLS"
  [[ $1 != stop || $2 != turnstile.service ]]
}
control restart weightroom turnstile
'''
    answer=shell(tmp_path,source,env={'INSTALL':str(tmp_path/'installed'),'STOP_CALLS':str(tmp_path/'stops')})
    assert answer.returncode==1
    assert (tmp_path/'stops').read_text().splitlines()==['service:stop turnstile.service','service:stop weightroom.service']
    assert 'start weightroom.service' not in answer.stdout and 'UNEXPECTED_VERSIONS' not in answer.stdout


def metadata_helper():
    spec = importlib.util.spec_from_file_location('project_metadata_fixture', ROOT / 'scripts/refresh-project-metadata.py')
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    return helper


def test_update_refreshes_editable_package_map_without_changing_dependencies(tmp_path):
    root = tmp_path / 'checkout'
    (root / '.venv').mkdir(parents=True)
    manifest = root / 'pyproject.toml'
    manifest.write_text('[project]\nname="openWeightGym"\n[tool.setuptools]\npackages=["toollocker", "developer_tools"]\n')
    calls = []
    def run(command, **options):
        calls.append((command, options))
    helper = metadata_helper()
    helper.refresh(root, run)
    assert calls[0][0] == [str(root / '.venv/bin/python'), '-m', 'pip', 'install', '--no-deps', '--editable', str(root)]
    assert calls[1][0][1:3] == ['-I', '-c'] and 'developer_tools' in calls[1][0][-1]
    assert calls[1][1]['cwd'] == root.parent
    marker = root / '.venv/.owg-project-metadata'
    assert marker.stat().st_mode & 0o777 == 0o600
    helper.refresh(root, run)
    assert len(calls) == 2
    manifest.write_text(manifest.read_text() + '# changed registration\n')
    helper.refresh(root, run)
    assert len(calls) == 4


def test_failed_package_registration_is_retried_not_marked_complete(tmp_path):
    (tmp_path / '.venv').mkdir()
    (tmp_path / 'pyproject.toml').write_text('[project]\nname="openWeightGym"\n')
    helper = metadata_helper()
    def fail(command, **options):
        raise subprocess.CalledProcessError(1, command)
    with pytest.raises(subprocess.CalledProcessError):
        helper.refresh(tmp_path, fail)
    assert not (tmp_path / '.venv/.owg-project-metadata').exists()
    calls = []
    helper.refresh(tmp_path, lambda command, **options: calls.append(command))
    assert len(calls) == 2


def test_update_installs_newly_declared_dependencies_and_leaves_satisfied_ones_alone(tmp_path):
    (tmp_path / '.venv').mkdir()
    (tmp_path / 'pyproject.toml').write_text(
        '[project]\nname="openWeightGym"\n'
        'dependencies=["httpx", "websockets>=15,<17", "jsonschema==4.26.0", "torch", "audioop-lts; python_version < \'3.0\'"]\n')
    installed = {'httpx': '0.28.1', 'jsonschema': '4.25.0', 'torch': '2.9.0+cu130'}
    calls = []
    helper = metadata_helper()
    helper.refresh(tmp_path, lambda command, **options: calls.append(command), installed.get)
    assert calls[0] == [str(tmp_path / '.venv/bin/python'), '-m', 'pip', 'install', '--upgrade-strategy', 'only-if-needed',
                        'websockets>=15,<17', 'jsonschema==4.26.0']
    # Later updates with an unchanged manifest still add what is missing, and nothing else.
    installed.update({'websockets': '16.0', 'jsonschema': '4.26.0'})
    calls.clear()
    helper.refresh(tmp_path, lambda command, **options: calls.append(command), installed.get)
    assert calls == []
    del installed['websockets']
    helper.refresh(tmp_path, lambda command, **options: calls.append(command), installed.get)
    assert calls == [[str(tmp_path / '.venv/bin/python'), '-m', 'pip', 'install', '--upgrade-strategy', 'only-if-needed', 'websockets>=15,<17']]
