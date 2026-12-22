"""Settings from the environment laid over the TOML files (loadcoach/suite_settings.py, phase 6 step 1)."""

from __future__ import annotations

import logging
from pathlib import Path

import pytest

from loadcoach import suite_settings
from loadcoach.config import read_settings


def settings(tmp_path: Path, name: str, text: str, defaults: str = "") -> Path:
    path = tmp_path / "settings" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    if defaults:
        (path.parent / "defaults").mkdir(exist_ok=True)
        (path.parent / "defaults" / name).write_text(defaults)
    return path


def test_without_variables_the_file_is_read_as_before(tmp_path, monkeypatch):
    for name in [name for name in __import__("os").environ if name.startswith("OWG_")]:
        monkeypatch.delenv(name)
    path = settings(
        tmp_path, "weightroom.toml", "port = 9440\n[turnstile]\nports = [8442, 8443]\n", defaults='host = "127.0.0.1"\nport = 8440\n'
    )
    assert read_settings(path) == {"host": "127.0.0.1", "port": 9440, "turnstile": {"ports": [8442, 8443]}}


def test_variables_named_for_the_file_lay_over_file_and_defaults_typed_as_the_key(tmp_path, monkeypatch):
    path = settings(
        tmp_path,
        "weightroom.toml",
        'port = 9440\nsecure = false\n[turnstile]\nports = [8442, 8443]\nhost = "0.0.0.0"\n[machines.a]\ncompute = "10.0.0.2"\n',
        defaults='host = "127.0.0.1"\nport = 8440\n',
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
    path = settings(tmp_path, "voice-gateway.toml", "public_port = 8447\n")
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
    path = settings(tmp_path, "weightroom.toml", 'port = 8440\n[machines.a]\ncompute = "x"\n')
    monkeypatch.setenv(name, value)
    with pytest.raises(SystemExit, match=says) as stopped:
        read_settings(path)
    assert name in str(stopped.value)
    assert "plain" not in str(stopped.value)  # a secret's value is never repeated


def test_a_secret_path_may_come_from_the_environment(tmp_path, monkeypatch):
    path = settings(tmp_path, "weightroom.toml", 'key_file = "../keys/weightroom.key"\n')
    monkeypatch.setenv("OWG_WEIGHTROOM__KEY_FILE", "/srv/suite/secrets/openweightgym/weightroom.key")
    assert read_settings(path)["key_file"] == "/srv/suite/secrets/openweightgym/weightroom.key"


def test_each_process_says_once_which_keys_the_file_still_holds(tmp_path, monkeypatch, caplog):
    path = settings(
        tmp_path,
        "weightroom.toml",
        'port = 8440\nhost = "x"\n[turnstile]\nports = [1]\n[machines.a]\ncompute = "y"\n',
        defaults='data = "."\n',
    )
    monkeypatch.setenv("OWG_WEIGHTROOM__HOST", "z")
    monkeypatch.setattr(suite_settings, "_told", set())
    with caplog.at_level(logging.WARNING, logger="owg.settings"):
        read_settings(path)
        read_settings(path)
    said = [record for record in caplog.records if record.name == "owg.settings"]
    assert len(said) == 1
    assert said[0].getMessage() == "settings still read from weightroom.toml, not the environment: port, turnstile.ports"
    assert suite_settings.still_in_file(path, {"host": "x"}, {"OWG_WEIGHTROOM__HOST": "z"}) == []


def test_laying_variables_over_leaves_the_callers_tables_alone():
    told = {"turnstile": {"ports": [1]}}
    laid = suite_settings.overlay(Path("weightroom.toml"), told, {"OWG_WEIGHTROOM__TURNSTILE__PORTS": "[2]"})
    assert laid["turnstile"]["ports"] == [2] and told["turnstile"]["ports"] == [1]
