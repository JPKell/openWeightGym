"""Passwords hashed with Argon2id, earlier ones retired, and signing keys that take over from one another."""

import asyncio
import hashlib
import json
import os
import secrets
import stat
import time

import pytest

from loadcoach.groups import Group
from loadcoach.setting_catalog import default_for
from loadcoach.suite_crypto import Keyring
from loadcoach.users import SignInRefused, Users, check_password, hash_password
from test_app import fake_llama_server, gateway, in_an_empty_folder  # noqa: F401  (two of them set a check up)
from test_sso import ISSUER, PEOPLE, Setup
from turnstile.sso_keys import Signer, SigningKey

PASSWORD = "a long enough password"


def scrypt(password):
    """A hash as versions before Argon2id made it."""
    salt = secrets.token_bytes(16)
    return f"scrypt$15$8$1${salt.hex()}${hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=1, maxmem=2**26, dklen=32).hex()}"


def put(users, name, stored):
    """Store this hash as the account's password."""
    with users.db:
        users.db.execute("UPDATE users SET password = ?, must_change = 0 WHERE name = ?", (stored, name))


def test_passwords_are_argon2id_and_earlier_hashes_still_check():
    """New hashes carry the chosen cost; both kinds accept the right password only, and nonsense accepts none."""
    made = hash_password(PASSWORD)
    assert made.startswith("$argon2id$v=19$m=65536,t=3,p=1$") and made != hash_password(PASSWORD)
    for stored in (made, scrypt(PASSWORD)):
        assert check_password(stored, PASSWORD) and not check_password(stored, PASSWORD + "x")
    for nonsense in ("", "plain", "scrypt$1$2", "$argon2id$v=19$m=1", "$argon2i$v=19$m=65536,t=3,p=1$AAAAAAAAAAA$AAAA"):
        assert not check_password(nonsense, PASSWORD)


def test_an_earlier_password_serves_once_to_choose_a_new_one(tmp_path):
    """Its sign-ins end and it must be replaced; an account on the present hash and every API key are left alone."""
    users = Users(tmp_path / "a.db", {"plain": Group(can=frozenset({"load"}))})
    for name in ("old", "new"):
        users.add(name, "plain")
        users.change(name, password=PASSWORD)
    put(users, "old", scrypt(PASSWORD))
    key = users.new_key("old", "a program")
    sessions = {name: asyncio.run(users.sign_in(name, PASSWORD)) for name in ("old", "new")}
    assert users.retire_earlier_passwords() == ["old"] and users.retire_earlier_passwords() == []
    assert users.by_key(sessions["old"]) is None and users.by_key(sessions["new"]) and users.by_key(key)
    with pytest.raises(SignInRefused) as refused:
        asyncio.run(users.sign_in("old", PASSWORD))
    assert refused.value.code == "password_change"
    assert asyncio.run(users.sign_in("old", PASSWORD, new_password="another long password"))
    assert users.password_hash("old").startswith("$argon2id$") and users.retire_earlier_passwords() == []


def test_retiring_a_password_ends_shared_sign_ins(fake_llama_server):  # noqa: F811
    """Apps lose the shared sign-in and the offline access of a retired account, and of nobody else."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        Setup(caller)
        users, sso = caller.front.state.users, caller.front.state.sso
        put(users, "pat", scrypt(PASSWORD))
        for name in ("pat", "lee"):
            sso.start(name, users.by_name(name).group, False, "test", "127.0.0.1", "")
        assert users.retire_earlier_passwords() == ["pat"]
        assert not sso.sessions_of("pat") and len(sso.sessions_of("lee")) == 1


def signer_with(folder, keyring=None):
    """A signer over this folder."""
    return Signer(folder, keyring)


def test_keys_take_over_without_breaking_what_they_signed(tmp_path):
    """The next key is published before it signs, the previous one until the rotation after."""
    signer = signer_with(tmp_path / "keys")
    first, coming = signer.keys["current"].kid, signer.keys["next"].kid
    token = signer.sign({"aud": "kitchen"})
    assert {key["kid"] for key in signer.jwks()["keys"]} == {first, coming}
    assert not any("d" in key for key in signer.jwks()["keys"])
    assert signer.rotate() == coming and signer.keys["current"].kid == coming and signer.keys["previous"].kid == first
    assert signer.read(token) == {"aud": "kitchen"} and len(signer.jwks()["keys"]) == 3
    signer.rotate()
    with pytest.raises(ValueError, match="Not a token"):
        signer.read(token)


def test_a_leaked_key_is_dropped_at_once_and_other_processes_notice(tmp_path):
    """After --leaked nothing the earlier keys signed is accepted, by a service that was already running either."""
    service, command = signer_with(tmp_path), signer_with(tmp_path)
    token = service.sign({"aud": "kitchen"})
    kid = command.rotate(leaked=True)
    assert service.fresh().keys["current"].kid == kid and "previous" not in service.keys
    with pytest.raises(ValueError, match="Not a token"):
        service.read(token)


def test_a_key_is_replaced_by_age(tmp_path):
    """Not before its time, and the age counts from when it began to sign."""
    signer = signer_with(tmp_path)
    assert signer.rotate(older_than=3600) is None
    told = json.loads(signer.file.read_text())
    told["current"]["created"] = told["next"]["created"] = time.time() - 7200
    signer.file.write_text(json.dumps(told))
    assert signer.rotate(older_than=3600) == told["next"]["kid"]
    assert signer.rotate(older_than=3600) is None


def test_the_earlier_key_is_taken_over_and_kept_until_the_first_rotation(tmp_path):
    """Tokens signed before the update still check, and a rollback still finds its key."""
    before = SigningKey.new()
    (tmp_path / "sso-signing.pem").write_text(before.pem())
    signer = signer_with(tmp_path)
    assert signer.keys["current"].kid == before.kid and signer.before.exists()
    signer.rotate()
    assert not signer.before.exists()


def test_private_keys_are_encrypted_and_owner_only(tmp_path):
    """With a key from sops the file holds no PEM, and another key does not open it."""
    signer = signer_with(tmp_path, Keyring(os.urandom(32)))
    assert "PRIVATE KEY" not in signer.file.read_text() and stat.S_IMODE(signer.file.stat().st_mode) == 0o600
    with pytest.raises(Exception, match="encrypted with key"):
        signer_with(tmp_path, None)


def test_a_sign_out_hint_from_the_previous_key_still_names_its_app(fake_llama_server):  # noqa: F811
    """Rotation does not break signing out of an app that holds an older ID token."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        Setup(caller)
        sso = caller.front.state.sso
        token = sso.signer.sign({"iss": ISSUER, "aud": "kitchen"})
        sso.signer.rotate()
        assert sso.audience(token) == "kitchen" and sso.audience("nonsense") is None


def test_the_command_lists_and_replaces_the_signing_keys(tmp_path):
    """`weightroom user signing-keys` works on the keys folder beside the settings, and the replacement is recorded."""
    from typer.testing import CliRunner

    from weightroom.app import cli

    (tmp_path / "settings").mkdir()
    settings = tmp_path / "settings/weightroom.toml"
    settings.write_text("")
    run = lambda *more: CliRunner().invoke(cli, ["--config", str(settings), "user", "signing-keys", *more], catch_exceptions=False).output  # noqa: E731
    listed = run()
    signer = Signer(tmp_path / "keys")
    coming = signer.keys["next"].kid
    assert signer.keys["current"].kid in listed and "previous" not in listed
    assert "previous" in run("--rotate") and signer.fresh().keys["current"].kid == coming
    assert "previous" not in run("--leaked") and signer.fresh().keys["current"].kid != coming
    assert default_for("turnstile", "sso_key_days") == 90
