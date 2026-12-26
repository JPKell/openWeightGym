"""Settings from the environment laid over the TOML files (loadcoach/suite_settings.py, phase 6).

Since step 6 (1.0.2) plain keys are read from each file's `.env` and the environment only, so the reading
tests export a file first, as `owg update` does on a machine."""

from __future__ import annotations

import tomllib
from pathlib import Path

import pytest

from loadcoach import suite_settings
from loadcoach.config import read_settings


def settings(tmp_path: Path, name: str, text: str, defaults: str = "", exported: bool = False) -> Path:
    """Write a settings file (and its defaults); `exported` moves its plain keys to the .env, as on a machine."""
    path = tmp_path / "settings" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    if defaults:
        (path.parent / "defaults").mkdir(exist_ok=True)
        (path.parent / "defaults" / name).write_text(defaults)
    if exported:
        suite_settings.export(path)
    return path


def test_without_variables_the_file_is_read_as_before(tmp_path, monkeypatch):
    for name in [name for name in __import__("os").environ if name.startswith("OWG_")]:
        monkeypatch.delenv(name)
    path = settings(
        tmp_path,
        "weightroom.toml",
        "port = 9440\n[turnstile]\nports = [8442, 8443]\n",
        defaults='host = "127.0.0.1"\nport = 8440\n',
        exported=True,
    )
    assert read_settings(path) == {"host": "127.0.0.1", "port": 9440, "turnstile": {"ports": [8442, 8443]}}


def test_variables_named_for_the_file_lay_over_file_and_defaults_typed_as_the_key(tmp_path, monkeypatch):
    path = settings(
        tmp_path,
        "weightroom.toml",
        'port = 9440\nsecure = false\n[turnstile]\nports = [8442, 8443]\nhost = "0.0.0.0"\n[machines.a]\ncompute = "10.0.0.2"\n',
        defaults='host = "127.0.0.1"\nport = 8440\n',
        exported=True,
    )
    monkeypatch.setenv("OWG_WEIGHTROOM__PORT", "9550")
    monkeypatch.setenv("OWG_WEIGHTROOM__HOST", "10.0.0.1")
    monkeypatch.setenv("OWG_WEIGHTROOM__SECURE", "true")
    monkeypatch.setenv("OWG_WEIGHTROOM__TURNSTILE__PORTS", "[9442, 9443]")
    monkeypatch.setenv("OWG_WEIGHTROOM__TURNSTILE__HOST", "123")  # text stays text
    monkeypatch.setenv("OWG_WEIGHTROOM__ORIGINS", "https://a.example")  # unset key, not TOML: text
    monkeypatch.setenv("OWG_SPOTTER__PORT", "1")  # another file's: not this one's
    told = read_settings(path)
    assert told["port"] == 9550 and told["host"] == "10.0.0.1" and told["secure"] is True
    assert told["turnstile"] == {"ports": [9442, 9443], "host": "123"}
    assert told["origins"] == "https://a.example"
    assert told["machines"] == {"a": {"compute": "10.0.0.2"}}


def test_a_hyphenated_file_is_named_with_underscores(tmp_path, monkeypatch):
    path = settings(tmp_path, "voice-gateway.toml", "public_port = 8447\n", exported=True)
    monkeypatch.setenv("OWG_VOICE_GATEWAY__PUBLIC_PORT", "8448")
    monkeypatch.setenv("OWG_VOICE__PUBLIC_PORT", "1")
    assert read_settings(path)["public_port"] == 8448


@pytest.mark.parametrize(
    "name,value,says",
    [
        ("OWG_WEIGHTROOM__PORT", "eighty", "not a int"),
        ("OWG_WEIGHTROOM__PORT", '"8440"', "needs a int"),
        ("OWG_WEIGHTROOM__MACHINES", "[]", "is a table"),
        ("OWG_WEIGHTROOM__PORT__INNER", "1", "port is not a table"),
        ("OWG_WEIGHTROOM__AUTH_KEY", "plain", "_FILE"),
        ("OWG_WEIGHTROOM__TURNSTILE__NODE_CA_PASSWORD", "plain", "CFG-003"),
        ("OWG_WEIGHTROOM____PORT", "1", "empty name"),
    ],
)
def test_a_variable_that_cannot_be_used_stops_startup_saying_which(tmp_path, monkeypatch, name, value, says):
    path = settings(tmp_path, "weightroom.toml", 'port = 8440\n[machines.a]\ncompute = "x"\n', exported=True)
    monkeypatch.setenv(name, value)
    with pytest.raises(SystemExit, match=says) as stopped:
        read_settings(path)
    assert name in str(stopped.value)
    assert "plain" not in str(stopped.value)  # a secret's value is never repeated


def test_a_secret_path_may_come_from_the_environment(tmp_path, monkeypatch):
    path = settings(tmp_path, "weightroom.toml", 'key_file = "../keys/weightroom.key"\n', exported=True)
    monkeypatch.setenv("OWG_WEIGHTROOM__KEY_FILE", "/srv/suite/secrets/openweightgym/weightroom.key")
    assert read_settings(path)["key_file"] == "/srv/suite/secrets/openweightgym/weightroom.key"


def test_a_file_that_still_sets_plain_keys_stops_the_program_saying_which(tmp_path):
    path = settings(tmp_path, "weightroom.toml", FRONT)
    with pytest.raises(SystemExit, match=r"host, port, origins, turnstile.ports must be set in weightroom.env .*owg settings export-env"):
        read_settings(path)
    with pytest.raises(SystemExit, match="must be set in weightroom.env"):
        suite_settings.read_file(path)
    suite_settings.export(path)  # what stays (a legacy name, a secret, a multi-line value, the tables) is read as before
    told = read_settings(path)
    assert told["front_settings"] is True and told["banner"] == "two\nlines" and told["port"] == 8440


def test_laying_variables_over_leaves_the_callers_tables_alone():
    told = {"turnstile": {"ports": [1]}}
    laid = suite_settings.overlay(Path("weightroom.toml"), told, {"OWG_WEIGHTROOM__TURNSTILE__PORTS": "[2]"})
    assert laid["turnstile"]["ports"] == [2] and told["turnstile"]["ports"] == [1]


FRONT = '''# Where the console listens.
host = "0.0.0.0"
port = 8440
front_settings = true
auth_key = "inline, flagged by the backups"
banner = """two
lines"""
origins = [
  "https://a.example",
  "https://b.example",
]

[turnstile]
# Gateway ports.
ports = [8442, 8443]

[machines.gpu]
compute = "https://10.0.0.2:8442"
'''


def front(tmp_path: Path) -> Path:
    path = settings(tmp_path, "weightroom.toml", FRONT)
    path.chmod(0o640)
    return path


def test_export_moves_plain_keys_and_their_comments_and_reads_back_the_same(tmp_path, monkeypatch):
    path = front(tmp_path)
    before = tomllib.loads(path.read_text())  # what the file said before (it has no defaults)
    moved = suite_settings.export(path)
    assert moved == ["host", "port", "origins", "turnstile.ports"]
    assert read_settings(path) == before
    env = suite_settings.env_path(path)
    assert env.stat().st_mode & 0o777 == 0o600 and path.stat().st_mode & 0o777 == 0o640
    text = env.read_text()
    assert "# Where the console listens.\nOWG_WEIGHTROOM__HOST=0.0.0.0\nOWG_WEIGHTROOM__PORT=8440" in text
    assert "# Gateway ports.\nOWG_WEIGHTROOM__TURNSTILE__PORTS=[8442, 8443]" in text
    left = tomllib.loads(path.read_text())
    assert set(left) == {"front_settings", "auth_key", "banner", "turnstile", "machines"}  # legacy, secret, multi-line, tables
    assert left["turnstile"] == {} and left["machines"]["gpu"]["compute"] == "https://10.0.0.2:8442"
    assert [one.name for one in path.parent.glob("weightroom.toml.before-export-env-*")]
    assert suite_settings.export(path) == []  # a second time moves nothing
    assert read_settings(path) == before


def test_a_written_plain_key_goes_to_the_env_and_a_table_to_the_toml(tmp_path):
    from weightroom.settings_file import save_settings, set_toml_value

    path = front(tmp_path)
    suite_settings.export(path)
    text = set_toml_value(path.read_text(), "turnstile.ports", [8442, 8443, 8445])
    text = set_toml_value(text, "storage_mount", "/mnt/nas")
    text = set_toml_value(text, "machines.gpu.wake_mac", "aa:bb:cc:dd:ee:ff")
    assert save_settings(path, text, "test")
    told = read_settings(path)
    assert told["turnstile"]["ports"] == [8442, 8443, 8445] and told["storage_mount"] == "/mnt/nas"
    assert "ports" not in tomllib.loads(path.read_text())["turnstile"]
    assert "OWG_WEIGHTROOM__TURNSTILE__PORTS=[8442, 8443, 8445]" in suite_settings.env_path(path).read_text()
    assert tomllib.loads(path.read_text())["machines"]["gpu"]["wake_mac"] == "aa:bb:cc:dd:ee:ff"
    # Only the .env changes: still a change.
    assert save_settings(path, set_toml_value(path.read_text(), "port", 9440), "test")
    assert read_settings(path)["port"] == 9440
    assert not save_settings(path, set_toml_value(path.read_text(), "port", 9440), "test")


@pytest.mark.parametrize(
    "value", ["plain", "true", "123", "#hash", " padded", '"quoted"', "[a]", "", "a=b", 1.5, 7, False, ["x", "y"], [1, 2]]
)
def test_an_env_value_reads_back_as_written(value):
    text = suite_settings.written(value)
    assert suite_settings.typed("X", text, value) == value
    assert suite_settings.typed("X", text, None) == value


def test_a_write_makes_the_env_when_there_is_none_and_moves_every_plain_key(tmp_path):
    from weightroom.settings_file import save_settings, set_toml_value

    path = front(tmp_path)
    assert save_settings(path, set_toml_value(path.read_text(), "port", 9440), "test")
    assert "port" not in tomllib.loads(path.read_text()) and suite_settings.env_path(path).exists()
    told = read_settings(path)
    assert (told["port"], told["host"], told["turnstile"]["ports"]) == (9440, "0.0.0.0", [8442, 8443])


def test_backups_take_the_env_beside_each_settings_file_only(tmp_path):
    from loadcoach.backups import _inline_secret, settings_files

    path = front(tmp_path)
    suite_settings.export(path)
    (path.parent / "other.env").write_text("SECRET_TOKEN=x\n")
    names = [one.archive for one in settings_files(str(path))]
    assert names == ["settings/weightroom.env", "settings/weightroom.toml"]
    assert _inline_secret(suite_settings.env_path(path)) is None
    (path.parent / "loadcoach.env").write_text("OWG_LOADCOACH__API_TOKEN=x\n")
    assert _inline_secret(path.parent / "loadcoach.env") == "api_token"


def test_the_installer_sets_a_setting_where_it_lives(tmp_path):
    import subprocess
    import sys

    path = front(tmp_path)
    script = Path(__file__).resolve().parent.parent / "scripts/install-suite-support.py"
    for exported in (False, True):
        if exported:
            suite_settings.export(path)
        done = subprocess.run(
            [sys.executable, str(script), "set-setting", "--config", str(path), "--key", "storage_mount", "--value", f"/mnt/{exported}"],
            capture_output=True,
            text=True,
        )
        assert done.returncode == 0, done.stderr
        assert read_settings(path)["storage_mount"] == f"/mnt/{exported}"
    assert "storage_mount" not in tomllib.loads(path.read_text())


def test_owg_settings_export_env_dry_run_changes_nothing(tmp_path, capsys):
    path = front(tmp_path)
    original = path.read_text()
    assert suite_settings.main(["--root", str(tmp_path), "export-env", "--dry-run"]) == 0
    assert "weightroom.toml: would move 4 setting(s) to weightroom.env: host, port, origins, turnstile.ports" in capsys.readouterr().out
    assert path.read_text() == original and not suite_settings.env_path(path).exists()
    assert suite_settings.main(["--root", str(tmp_path), "export-env"]) == 0
    assert suite_settings.env_path(path).exists()


def test_the_peer_node_migration_sees_a_machine_name_moved_to_the_env(tmp_path, monkeypatch):
    """On jpk-main, 2026-12-22: machine_name had moved to loadcoach.env, the migration read only the TOML,
    took the node for the legacy `compute` and added former_machine_name = "compute"."""
    from loadcoach import setting_names

    node = settings(tmp_path, "loadcoach.toml", 'host = "0.0.0.0"\nmachine_name = "gpu-one"\n\n[engines]\nllama = "auto"\n')
    suite_settings.export(node)
    text = node.read_text()
    assert setting_names.rename_node(node, "gpu-one.lan", say=lambda line: None) == ""
    setting_names.rename_installation(node.parent, say=lambda line: None)
    assert node.read_text() == text and "former_machine_name" not in read_settings(node)


def test_a_legacy_node_renamed_after_export_has_its_new_name_in_the_env(tmp_path):
    from loadcoach import setting_names

    node = settings(tmp_path, "loadcoach.toml", 'host = "0.0.0.0"\nmachine_name = "compute"\n')
    suite_settings.export(node)
    assert setting_names.rename_node(node, "gpu-two.lan", say=lambda line: None) == "gpu-two"
    told = read_settings(node)
    assert told["machine_name"] == "gpu-two" and told["former_machine_name"] == "compute"
    assert "machine_name" not in tomllib.loads(node.read_text())
    assert setting_names.rename_node(node, "gpu-two.lan", say=lambda line: None) == ""  # once only


def test_app_managed_credentials_stay_in_the_keys_folder_whatever_folder_a_key_file_is_in(tmp_path, monkeypatch):
    path = settings(tmp_path, "weightroom.toml", 'key_file = "/srv/suite/secrets/openweightgym/weightroom_key"\n')
    monkeypatch.delenv("OWG_KEYS_DIR", raising=False)
    assert suite_settings.keys_dir(path) == (tmp_path / "keys").resolve()
    monkeypatch.setenv("OWG_KEYS_DIR", str(tmp_path / "elsewhere"))
    assert suite_settings.keys_dir(path) == (tmp_path / "elsewhere").resolve()


def test_deployed_suite_secrets_are_known_as_such(tmp_path, monkeypatch):
    monkeypatch.setattr(suite_settings, "SECRETS_DIR", tmp_path / "secrets" / "openweightgym")
    assert suite_settings.from_sops(tmp_path / "secrets" / "openweightgym" / "weightroom_key")
    assert not suite_settings.from_sops(tmp_path / "keys" / "weightroom.key")
