"""The control node in Docker (phase 9): owg drives compose, and the copied settings suit the containers."""

import importlib.util
import os
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest
from settings_files import write_settings

ROOT = Path(__file__).resolve().parent.parent


def compose_settings():
    spec = importlib.util.spec_from_file_location("compose_settings", ROOT / "scripts/compose-settings.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def copied(tmp_path):
    folder = tmp_path / "settings"
    folder.mkdir()
    write_settings(
        folder / "weightroom.toml",
        '[turnstile]\nports = [8442, 8443, 8444]\n\n[apps.jot]\ntitle = "Jot"\nurl = "https://jot.example"\nport = 42019\n\n'
        '[apps.own]\nurl = "https://own.example"\nhealth_url = "https://own.example/up"\n',
    )
    (folder / "weightroom.env").write_text(
        '# comment\nOWG_WEIGHTROOM__HOST=127.0.0.1\nOWG_WEIGHTROOM__TRUSTED_PROXIES=["127.0.0.1"]\n'
        'OWG_WEIGHTROOM__TURNSTILE__HOST=0.0.0.0\nOWG_WEIGHTROOM__TURNSTILE__PLAIN_HOSTS=["127.0.0.1"]\n'
        'OWG_WEIGHTROOM__TURNSTILE__TLS_HOSTS=["10.88.0.1", "10.77.10.42"]\nOWG_WEIGHTROOM__NOTIFY_SMTP_USER=kept\n'
    )
    write_settings(
        folder / "toollocker.toml",
        '[servers.files]\ncommand = [\n  "/home/me/openWeightGym/.venv/bin/python", "-m", "toollocker.tools.files",\n'
        '  "/home/me/openWeightGym/data/shared",\n]\n[servers.mine]\ncommand = ["/home/me/openWeightGym/.venv/bin/python", '
        '"-m", "toollocker.tools", "/home/me/openWeightGym"]\n',
    )
    return folder


def test_the_copied_settings_listen_for_docker_and_use_the_image_paths(copied, capsys):
    module = compose_settings()
    assert module.main(["--settings", str(copied), "--from-root", "/home/me/openWeightGym"]) == 0
    assert "Not applied" in capsys.readouterr().out
    assert "127.0.0.1" in (copied / "weightroom.env").read_text()  # a dry run changes nothing

    assert module.main(["--settings", str(copied), "--from-root", "/home/me/openWeightGym", "--apply"]) == 0
    said = capsys.readouterr().out
    assert "NOTIFY_SMTP_USER" not in said
    env = (copied / "weightroom.env").read_text()
    assert "OWG_WEIGHTROOM__HOST=0.0.0.0\n" in env
    assert 'OWG_WEIGHTROOM__TRUSTED_PROXIES=["127.0.0.1", "10.89.21.1"]\n' in env
    assert 'OWG_WEIGHTROOM__TURNSTILE__PLAIN_HOSTS=["0.0.0.0"]\n' in env
    assert 'OWG_WEIGHTROOM__TURNSTILE__TLS_HOSTS=["0.0.0.0"]\n' in env
    assert "OWG_WEIGHTROOM__TURNSTILE__TLS_PORTS=[18442, 18443, 18444]\n" in env
    assert "OWG_WEIGHTROOM__NOTIFY_SMTP_USER=kept\n" in env and env.startswith("# comment\n")
    tools = (copied / "toollocker.toml").read_text()
    assert "/home/me" not in tools
    assert '"/app/.venv/bin/python"' in tools and '"/app/data/shared"' in tools and '"/app"]' in tools
    front = tomllib.loads((copied / "weightroom.toml").read_text())["apps"]
    assert front["jot"]["health_url"] == "https://jot.example/health/ready" and front["jot"]["port"] == 42019
    assert front["own"]["health_url"] == "https://own.example/up"  # one of its own is kept
    assert len(list(copied.glob("*.before-compose-*"))) == 3

    assert module.main(["--settings", str(copied), "--from-root", "/home/me/openWeightGym", "--apply"]) == 0
    assert "Nothing to change." in capsys.readouterr().out


def test_it_refuses_a_folder_that_is_not_a_control_node(tmp_path):
    with pytest.raises(SystemExit, match="weightroom.toml"):
        compose_settings().main(["--settings", str(tmp_path)])


FAKE_DOCKER = r"""#!/usr/bin/env bash
printf 'APP_VERSION=%s %s\n' "${APP_VERSION:-}" "$*" >>"$DOCKER_CALLS"
case "$1 $2" in
  "image inspect") exit 0 ;;
  "image ls") printf '%s\n' ${OWG_IMAGES:-} ; exit 0 ;;
  "image rm") [[ $3 == "${IN_USE:-}" ]] && exit 1; exit 0 ;;
esac
[[ " $* " == *" run --rm --no-deps -T turnstile python -m db.upgrade "* ]] && exit "${UPGRADE_EXIT:-0}"
if [[ $1 == exec && $* == *health/ready* ]]; then printf '{"checks":{"model_storage":{"status":"ok"%s}}}' "${STORAGE_DETAIL:-}"; fi
if [[ $1 == inspect ]]; then printf 'healthy\n'; fi
exit 0
"""


@pytest.fixture
def installation(tmp_path):
    root = tmp_path / "openWeightGym"
    (root / "scripts/lib").mkdir(parents=True)
    shutil.copy(ROOT / "scripts/owg", root / "scripts/owg")
    for part in ("ui", "detect", "receipt", "compose"):
        shutil.copy(ROOT / f"scripts/lib/{part}.sh", root / f"scripts/lib/{part}.sh")
    (root / "pyproject.toml").write_text('[project]\nversion = "0.3.9"\n')
    (root / "compose.yaml").write_text("services: {}\n")
    (root / ".install-receipt").write_text(
        "container=compose\nservices=weightroom,turnstile,toollocker\nlan_address=192.0.2.10\nmode=user\ntopology=front\n"
    )
    for command in (
        ["init", "-b", "main"],
        ["config", "user.name", "Fixture"],
        ["config", "user.email", "fixture@example.invalid"],
        ["add", "."],
        ["commit", "-qm", "fixture"],
    ):
        subprocess.run(["git", "-C", str(root), *command], check=True, capture_output=True)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "docker").write_text(FAKE_DOCKER)
    (bin_dir / "docker").chmod(0o755)
    return root, bin_dir, tmp_path / "docker-calls"


def owg(installation, *arguments, **extra):
    root, bin_dir, calls = installation
    environment = {
        **os.environ,
        **extra,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "DOCKER_CALLS": str(calls),
        "OWG_NO_TTY": "1",
        "XDG_STATE_HOME": str(root.parent / "state"),
        "OWG_LOG": str(root.parent / "owg.log"),
    }
    answer = subprocess.run(
        ["bash", str(root / "scripts/owg"), "--plain", "--yes", *arguments], env=environment, text=True, capture_output=True, timeout=60
    )
    told = calls.read_text().splitlines() if calls.exists() else []
    calls.unlink(missing_ok=True)
    return answer, told


def sha(root):
    return subprocess.run(
        ["git", "-C", str(root), "rev-parse", "--short=7", "HEAD"], check=True, capture_output=True, text=True
    ).stdout.strip()


def test_restart_stops_every_program_then_starts_the_commits_image_and_records_it(installation):
    root = installation[0]
    answer, calls = owg(installation, "restart")
    assert answer.returncode == 0, answer.stderr
    tag = f"0.3.9-{sha(root)}"
    compose = f"compose --project-directory {root} -f {root}/compose.yaml"
    assert f"APP_VERSION={tag} {compose} stop turnstile weightroom toollocker" in calls
    assert f"APP_VERSION={tag} {compose} up -d --no-build --force-recreate turnstile weightroom toollocker" in calls
    assert any("exec -T weightroom python -m loadcoach.component_versions --root /app" in call for call in calls)
    receipt = (root / ".install-receipt").read_text()
    assert f"image=openweightgym:{tag}\n" in receipt


def test_one_program_restarts_alone_but_turnstile_takes_the_programs_in_its_namespace(installation):
    _, calls = owg(installation, "restart", "weightroom")
    assert any(call.endswith("up -d --no-build --force-recreate weightroom") for call in calls)
    _, calls = owg(installation, "restart", "turnstile")
    assert any(call.endswith("up -d --no-build --force-recreate turnstile weightroom toollocker") for call in calls)
    _, calls = owg(installation, "stop", "turnstile")
    assert any(call.endswith("stop turnstile") for call in calls)


def test_rollback_starts_the_image_the_last_restart_replaced(installation):
    root = installation[0]
    with open(root / ".install-receipt", "a") as receipt:
        receipt.write("image=openweightgym:0.3.8-aaaaaaa\n")
    answer, _ = owg(installation, "restart")
    assert answer.returncode == 0, answer.stderr
    receipt = (root / ".install-receipt").read_text()
    assert "previous_image=openweightgym:0.3.8-aaaaaaa\n" in receipt
    answer, calls = owg(installation, "rollback")
    assert answer.returncode == 0, answer.stderr
    assert any(call.startswith("APP_VERSION=0.3.8-aaaaaaa ") and "up -d --no-build --force-recreate" in call for call in calls)
    receipt = (root / ".install-receipt").read_text()
    assert "image=openweightgym:0.3.8-aaaaaaa\n" in receipt and f"previous_image=openweightgym:0.3.9-{sha(root)}\n" in receipt


def test_a_restart_keeps_only_the_image_it_started_and_the_one_it_replaced(installation):
    root, bin_dir, _ = installation
    tag = f"0.3.9-{sha(root)}"
    with open(root / ".install-receipt", "a") as receipt:
        receipt.write("image=openweightgym:0.3.8-aaaaaaa\n")
    images = f"openweightgym:{tag} openweightgym:0.3.8-aaaaaaa openweightgym:0.3.7-bbbbbbb openweightgym:0.3.6-ccccccc openweightgym:0.3.5-ddddddd"
    answer, calls = owg(installation, "restart", OWG_IMAGES=images, IN_USE="openweightgym:0.3.5-ddddddd")
    assert answer.returncode == 0, answer.stderr
    removed = [call.split()[-1] for call in calls if " image rm " in call]
    assert removed == ["openweightgym:0.3.7-bbbbbbb", "openweightgym:0.3.6-ccccccc", "openweightgym:0.3.5-ddddddd"]
    assert "Removed 2 older openweightgym image(s)" in answer.stdout + answer.stderr


def test_logs_and_status_read_the_containers(installation):
    answer, calls = owg(installation, "logs", "turnstile", "-n", "5")
    assert answer.returncode == 0, answer.stderr
    assert any(call.endswith("logs --tail 5 turnstile") for call in calls)
    answer, calls = owg(installation, "status")
    assert answer.returncode == 0, answer.stderr
    assert "turnstile" in answer.stdout and any(call.startswith("APP_VERSION= inspect") for call in calls)


@pytest.mark.parametrize("command", ["status", "restart"])
def test_status_and_restart_say_when_model_storage_is_down(installation, command):
    """A NAS that is off does not fail either command, and both say so; nothing is said when it answers."""
    answer, _ = owg(installation, command, STORAGE_DETAIL=',"detail":"storage_unavailable"')
    assert answer.returncode == 0, answer.stderr
    assert "Model storage cannot be reached" in answer.stdout + answer.stderr
    answer, _ = owg(installation, command)
    assert answer.returncode == 0 and "Model storage" not in answer.stdout + answer.stderr


def test_a_systemd_installation_is_unchanged(installation):
    root = installation[0]
    (root / ".install-receipt").write_text("services=weightroom\nmode=user\n")
    answer, calls = owg(installation, "rollback")
    assert answer.returncode != 0 and "in Docker" in answer.stdout + answer.stderr
    assert calls == []


def test_postgresql_stores_are_upgraded_by_their_owner_before_the_programs_start(installation):
    """The programs' role may change no schema, so owg restart runs db.upgrade first, and stops if it fails."""
    root = installation[0]
    suite = root.parent / "suite"
    (suite / "settings").mkdir(parents=True)
    with (root / ".install-receipt").open("a") as receipt:
        receipt.write(f"suite_dir={suite}\n")
    _, calls = owg(installation, "restart")
    assert not any("db.upgrade" in call for call in calls)  # SQLite stores: nothing to run
    write_settings(
        suite / "settings/weightroom.toml", '[databases.stores.accounts]\nengine = "postgresql"\ndsn_file = "a"\nmigrate_dsn_file = "m"\n'
    )
    _, calls = owg(installation, "restart")
    upgrade = next(i for i, call in enumerate(calls) if "python -m db.upgrade --config settings/weightroom.toml" in call)
    start = next(i for i, call in enumerate(calls) if "up -d --no-build" in call)
    assert upgrade < start
    answer, calls = owg(installation, "restart", UPGRADE_EXIT="1")
    assert answer.returncode != 0 and not any("up -d --no-build" in call for call in calls)
