"""Authenticator seeds encrypted in their column (loadcoach/suite_crypto.py, phase 6 step 4)."""

from __future__ import annotations

import asyncio
import sqlite3

import pytest

from loadcoach import suite_crypto
from loadcoach.groups import Group
from loadcoach.users import SignInRefused, Users, code_at

NOW = 1800000000


def stored(path, name="pat"):
    return sqlite3.connect(path).execute("SELECT totp FROM users WHERE name = ?", (name,)).fetchone()[0]


def careful(path):
    users = Users(str(path), {"careful": Group(second_step=True)})
    if not users.db.execute("SELECT 1 FROM users WHERE name = 'pat'").fetchone():
        users.add("pat", "careful")
        users.change("pat", password="correct horse")
    return users


def set_up(users, monkeypatch):
    monkeypatch.setattr("loadcoach.users.time.time", lambda: NOW)
    with pytest.raises(SignInRefused) as setup:
        asyncio.run(users.sign_in("pat", "correct horse"))
    secret = setup.value.secret
    asyncio.run(users.sign_in("pat", "correct horse", code_at(secret, NOW // 30)))
    return secret


def key(tmp_path, monkeypatch, name="totp_key"):
    path = tmp_path / name
    path.write_text(suite_crypto.new_key() + "\n")
    monkeypatch.setenv("OWG_TOTP_KEY_FILE", str(tmp_path / "totp_key"))
    return path


def test_a_value_opens_only_with_its_key_and_its_field():
    ring = suite_crypto.Keyring(b"k" * 32)
    sealed = ring.seal("JBSWY3DPEHPK3PXP", "users.totp")
    assert sealed.startswith(f"enc1:{ring.current}:") and "JBSWY3DP" not in sealed
    assert ring.open(sealed, "users.totp") == "JBSWY3DPEHPK3PXP"
    assert ring.open("plain from before", "users.totp") == "plain from before"
    with pytest.raises(suite_crypto.SealedWithoutKey):
        ring.open(sealed, "users.other")
    with pytest.raises(suite_crypto.SealedWithoutKey):
        suite_crypto.Keyring(b"o" * 32).open(sealed, "users.totp")
    assert ring.seal("same", "f") != ring.seal("same", "f")  # a fresh nonce each time


def test_seeds_are_sealed_at_setup_and_sign_in_works(tmp_path, monkeypatch):
    key(tmp_path, monkeypatch)
    users = careful(tmp_path / "a.db")
    secret = set_up(users, monkeypatch)
    assert stored(tmp_path / "a.db").startswith("enc1:") and secret not in stored(tmp_path / "a.db")
    with pytest.raises(SignInRefused) as replay:
        asyncio.run(users.sign_in("pat", "correct horse", code_at(secret, NOW // 30)))
    assert replay.value.code == "code_wrong"
    asyncio.run(users.sign_in("pat", "correct horse", code_at(secret, NOW // 30 + 1)))


def test_plain_seeds_are_sealed_at_start_and_open_again_for_a_rollback(tmp_path, monkeypatch):
    monkeypatch.delenv("OWG_TOTP_KEY_FILE", raising=False)
    monkeypatch.setattr(suite_crypto, "totp_keyring", lambda: None)
    users = careful(tmp_path / "a.db")
    secret = set_up(users, monkeypatch)
    assert stored(tmp_path / "a.db") == secret  # no key: plain, as before
    monkeypatch.undo()
    monkeypatch.setattr("loadcoach.users.time.time", lambda: NOW)
    key(tmp_path, monkeypatch)
    users = careful(tmp_path / "a.db")
    assert stored(tmp_path / "a.db").startswith("enc1:")
    asyncio.run(users.sign_in("pat", "correct horse", code_at(secret, NOW // 30 + 1)))
    assert users.seal_seeds(plain=True) == 1 and stored(tmp_path / "a.db") == secret


def test_rotation_reseals_with_the_new_key_while_the_previous_one_opens(tmp_path, monkeypatch):
    old = key(tmp_path, monkeypatch)
    users = careful(tmp_path / "a.db")
    secret = set_up(users, monkeypatch)
    first = stored(tmp_path / "a.db")
    old.rename(tmp_path / "totp_key_previous")
    key(tmp_path, monkeypatch)
    users = careful(tmp_path / "a.db")
    assert stored(tmp_path / "a.db") != first and users.keyring.current_seal(stored(tmp_path / "a.db"))
    asyncio.run(users.sign_in("pat", "correct horse", code_at(secret, NOW // 30 + 1)))


def test_a_pending_seed_keeps_its_marker_outside_the_seal(tmp_path, monkeypatch):
    key(tmp_path, monkeypatch)
    users = careful(tmp_path / "a.db")
    monkeypatch.setattr("loadcoach.users.time.time", lambda: NOW)
    with pytest.raises(SignInRefused) as setup:
        asyncio.run(users.sign_in("pat", "correct horse"))
    assert stored(tmp_path / "a.db").startswith("pending:enc1:")
    with pytest.raises(SignInRefused) as again:
        asyncio.run(users.sign_in("pat", "correct horse"))
    assert again.value.secret == setup.value.secret  # the same secret until it has been used


def test_without_its_key_a_sealed_seed_refuses_sign_in_but_not_the_start(tmp_path, monkeypatch):
    key(tmp_path, monkeypatch)
    users = careful(tmp_path / "a.db")
    set_up(users, monkeypatch)
    (tmp_path / "totp_key").write_text(suite_crypto.new_key())  # the key is lost; another is deployed
    users = careful(tmp_path / "a.db")  # starts; the seed is left as it was
    with pytest.raises(SignInRefused) as refused:
        asyncio.run(users.sign_in("pat", "correct horse", "123456"))
    assert refused.value.status == 503 and refused.value.code == "second_step_unavailable"
