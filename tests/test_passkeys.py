"""Passkeys, recovery codes and the second step of administrators, with a software authenticator standing in for a device."""

import hashlib
import json
import secrets
import struct
import time

import cbor2
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

from loadcoach.users import code_at
from test_app import fake_llama_server, gateway, in_an_empty_folder  # noqa: F401  (two of them set a check up)
from test_sso import ISSUER, PEOPLE, Setup, bearer
from turnstile.passkeys import Passkeys
from turnstile.sso_keys import b64, unb64

PAGE = "https://example"  # the sign-in page, parent of the issuer's host
PASSWORD = "correct horse"


class Device:
    """A phone with one passkey."""

    def __init__(self, origin=PAGE, verified=True):
        """Make its key. `verified` is whether it checks the person's fingerprint."""
        self.key, self.id, self.origin, self.verified, self.counter = (
            ec.generate_private_key(ec.SECP256R1()),
            secrets.token_bytes(16),
            origin,
            verified,
            0,
        )
        self.user = None

    def client(self, kind, options):
        return json.dumps({"type": kind, "challenge": options["challenge"], "origin": self.origin, "crossOrigin": False}).encode()

    def data(self, domain, flags):
        return hashlib.sha256(domain.encode()).digest() + bytes([flags | (4 if self.verified else 0)]) + struct.pack(">I", self.counter)

    def make(self, options):
        """Answer a registration request."""
        self.user = unb64(options["user"]["id"])
        numbers = self.key.public_key().public_numbers()
        cose = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32, "big"), -3: numbers.y.to_bytes(32, "big")})
        held = self.data(options["rp"]["id"], 0x41) + bytes(16) + struct.pack(">H", len(self.id)) + self.id + cose
        return {
            "id": b64(self.id),
            "rawId": b64(self.id),
            "type": "public-key",
            "response": {
                "clientDataJSON": b64(self.client("webauthn.create", options)),
                "attestationObject": b64(cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": held})),
            },
        }

    def answer(self, options):
        """Answer a sign-in request."""
        client, held = self.client("webauthn.get", options), self.data(options["rpId"], 1)
        signature = self.key.sign(held + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256()))
        return {
            "id": b64(self.id),
            "rawId": b64(self.id),
            "type": "public-key",
            "response": {
                "clientDataJSON": b64(client),
                "authenticatorData": b64(held),
                "signature": b64(signature),
                "userHandle": b64(self.user or b""),
            },
        }


class Person:
    """Someone with an owg-account access token from the sign-in page, which is an app too."""

    def __init__(self, caller, name="pat"):
        self.caller = caller
        self.it = it = Setup(caller, groups=["plain", "careful", "owner"])
        it.app = caller.post("/owg/sso/apps/kitchen", headers=it.admin, json={"sign_in_page": True}).json() | {
            "client_secret": it.app["client_secret"]
        }
        told = {"sso_issuer": ISSUER, "sso_sign_in_page": PAGE, "sso_access_minutes": 5}
        caller.front.state.sso.setting = told.get
        caller.front.state.users.policy_getter = self.policy
        self.admins_need_it = False
        self.name, self.token = name, {}
        self.users = caller.front.state.users
        self.sign()

    def policy(self, name):
        from loadcoach.setting_catalog import default_for

        return self.admins_need_it if name == "admin_second_step" else default_for("turnstile", name)

    def sign(self):
        """An access token for the person's own account, as the sign-in page gets one."""
        went = self.it.through(self.name, scope="openid owg-account")
        self.token = bearer(self.it.exchange(went["redirect"]).json()["access_token"])

    def account(self, path, **body):
        return self.caller.post("/owg/account/" + path, headers=self.token, json=body)

    def told(self):
        return self.caller.get("/owg/account/sign-in", headers=self.token).json()

    def enrol(self, device, name="Phone"):
        """Add this device's passkey."""
        options = self.caller.post("/owg/account/passkeys", headers=self.token, json={"action": "start", "password": PASSWORD}).json()[
            "options"
        ]
        return self.account("passkeys", action="finish", name=name, credential=device.make(options))

    def challenge(self):
        return self.it.authorize().json()["challenge"]

    def options(self, challenge):
        return self.caller.post(f"/owg/sso/challenges/{challenge}/passkey", headers=self.it.page).json()["options"]

    def with_passkey(self, challenge, credential):
        return self.caller.post(f"/owg/sso/challenges/{challenge}/passkey/sign-in", headers=self.it.page, json={"credential": credential})


def test_a_passkey_signs_in_without_a_password(fake_llama_server):  # noqa: F811
    """It is added with the password, then stands for the password and the second step in every app."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        pat, phone = Person(caller), Device()
        assert pat.account("passkeys", action="start", password="wrong").json()["error"]["code"] == "password_wrong"
        assert pat.enrol(phone).status_code == 201
        assert [one["name"] for one in pat.told()["passkeys"]] == ["Phone"]
        challenge = pat.challenge()
        described = caller.get(f"/owg/sso/challenges/{challenge}", headers=pat.it.page).json()
        options = pat.options(challenge)
        assert described["passkeys"] is True and options["rpId"] == "example" and options["userVerification"] == "required"
        assert pat.with_passkey(challenge, phone.answer(options)).status_code == 200
        went = caller.post("/owg/sso/resume", headers=pat.it.front, json={"challenge": challenge, "flow": "browser-1"}).json()
        token = pat.it.exchange(went["redirect"]).json()["id_token"]
        assert caller.front.state.sso.signer.read(token)["amr"] == ["pop", "mfa"]
        logged = caller.log.read(0, 200, None, "sso")
    assert any(entry["what"] == "signed-in" and entry["user"] == "pat" and "Phone" in json.dumps(entry) for entry in logged)


@pytest.mark.parametrize(
    "fault", ["replayed", "another challenge", "another site", "unverified", "forged", "removed", "disabled", "nonsense"]
)
def test_a_passkey_answer_that_does_not_hold_is_refused(fake_llama_server, fault):  # noqa: F811
    """Each way an answer can be wrong is refused, and nobody is signed in."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        pat, phone = Person(caller), Device()
        pat.enrol(phone)
        challenge = pat.challenge()
        options = pat.options(challenge)
        if fault == "another site":
            phone.origin = "https://evil.example"
        phone.verified = fault != "unverified"
        answer = phone.answer(options)
        if fault == "another challenge":
            challenge = pat.challenge()
        elif fault == "forged":
            phone.key = ec.generate_private_key(ec.SECP256R1())
            answer = phone.answer(options)
        elif fault == "removed":
            assert pat.account("passkeys", action="remove", password=PASSWORD, id=b64(phone.id)).status_code == 200
        elif fault == "disabled":
            pat.users.change("pat", enabled=False)
        elif fault == "nonsense":
            answer = {"id": ["x"], "response": {"clientDataJSON": b64(json.dumps({"challenge": options["challenge"]}).encode())}}
        elif fault == "replayed":
            assert pat.with_passkey(challenge, answer).status_code == 200
            challenge = pat.challenge()
        before = len(caller.front.state.sso.sessions_of("pat"))
        refused = pat.with_passkey(challenge, answer)
        assert refused.status_code == 401 and refused.json()["error"]["code"] == "passkey_wrong", refused.text
        assert len(caller.front.state.sso.sessions_of("pat")) == before


def test_a_passkey_is_not_added_twice_late_or_for_someone_else(fake_llama_server):  # noqa: F811
    """A registration answer works once, for the account that asked, from the sign-in page, on a device that checks the person."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        pat, phone = Person(caller), Device()
        options = pat.account("passkeys", action="start", password=PASSWORD).json()["options"]
        made = phone.make(options)
        pat.name = "lee"
        pat.sign()
        assert pat.account("passkeys", action="finish", credential=made).status_code == 400
        pat.name = "pat"
        pat.sign()
        assert pat.account("passkeys", action="finish", credential=made).status_code == 201
        assert pat.account("passkeys", action="finish", credential=made).status_code == 400
        assert pat.enrol(phone).status_code == 400  # the same passkey again
        assert pat.enrol(Device(origin="https://evil.example")).status_code == 400 and pat.enrol(Device(verified=False)).status_code == 400
        assert len(pat.told()["passkeys"]) == 1


def test_recovery_codes_stand_in_once_for_a_lost_device(fake_llama_server):  # noqa: F811
    """Ten codes, each working once for its owner, and new ones replace the old."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        pat = Person(caller, "lee")
        assert pat.account("recovery-codes", password=PASSWORD).json()["error"]["code"] == "second_step"  # nothing to recover yet
        pat.admins_need_it = True
        pat.enrol(Device())
        first = caller.post("/owg/account/recovery-codes", headers=pat.token, json={"password": PASSWORD}).json()["codes"]
        codes = pat.account("recovery-codes", password=PASSWORD).json()["codes"]
        assert len(set(codes)) == 10 and pat.told()["recovery_codes_left"] == 10
        refused = pat.it.sign_in(pat.challenge(), "lee", PASSWORD)
        assert refused.json()["error"]["code"] == "passkey_required"
        assert pat.it.sign_in(pat.challenge(), "lee", PASSWORD, code=first[0]).json()["error"]["code"] == "code_wrong"
        assert pat.it.sign_in(pat.challenge(), "lee", PASSWORD, code=codes[0].upper().replace("-", " ")).status_code == 200
        assert pat.it.sign_in(pat.challenge(), "lee", PASSWORD, code=codes[0]).json()["error"]["code"] == "code_wrong"
        assert pat.told()["recovery_codes_left"] == 9
        assert codes[1] not in json.dumps([list(row) for row in pat.users.db.execute("SELECT * FROM recovery_codes").fetchall()])
        logged = [entry for entry in caller.log.read(0, 300, None, "user") if entry["what"] == "changed"]
    assert any("recovery_codes_left" in json.dumps(entry) for entry in logged)


def test_administrators_need_a_second_step_once_it_is_switched_on(fake_llama_server):  # noqa: F811
    """One setting, by what the account may do: others still sign in with a password alone, and nobody is locked out."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        lee = Person(caller, "lee")
        assert lee.it.sign_in(lee.challenge(), "lee").status_code == 200
        lee.admins_need_it = True
        assert lee.it.sign_in(lee.challenge(), "pat").status_code == 200
        setup = lee.it.sign_in(lee.challenge(), "lee").json()["error"]
        assert setup["code"] == "second_step_setup"
        assert lee.it.sign_in(lee.challenge(), "lee", code=code_at(setup["secret"], int(time.time() // 30))).status_code == 200
        refused = lee.account("second-step", action="remove", password=PASSWORD)
        assert refused.status_code == 400 and refused.json()["error"]["code"] == "second_step"
        phone = Device()
        assert lee.enrol(phone).status_code == 201
        assert lee.account("second-step", action="remove", password=PASSWORD).status_code == 200
        assert lee.account("passkeys", action="remove", password=PASSWORD, id=b64(phone.id)).status_code == 400  # the last one


def test_an_authenticator_someone_chose_to_set_up_is_asked_for(fake_llama_server):  # noqa: F811
    """Setting one up counts, though the group does not require it; an administrator can forget every second step."""
    with gateway(fake_llama_server, groups=PEOPLE) as caller:
        pat = Person(caller)
        secret = pat.account("second-step", action="start", password=PASSWORD).json()["secret"]
        step = int(time.time() // 30)
        assert pat.it.sign_in(pat.challenge()).status_code == 200  # not confirmed yet
        assert pat.account("second-step", action="confirm", password=PASSWORD, code=code_at(secret, step)).status_code == 200
        assert pat.it.sign_in(pat.challenge()).json()["error"]["code"] == "code_required"
        assert pat.it.sign_in(pat.challenge(), code=code_at(secret, step + 1)).status_code == 200
        pat.enrol(Device())
        pat.account("recovery-codes", password=PASSWORD)
        pat.users.change("pat", second_step=False)
        told = pat.told()
        assert not told["authenticator"] and told["passkeys"] == [] and told["recovery_codes_left"] == 0
        assert pat.it.sign_in(pat.challenge()).status_code == 200


@pytest.mark.parametrize(("issuer", "page", "domain", "origins"), [
    ("https://auth.jpk.example", "https://jpk.example/", "jpk.example", ["https://jpk.example", "https://auth.jpk.example"]),
    ("https://auth.example.com", "", "auth.example.com", ["https://auth.example.com"]),
    ("https://example.com", "https://login.example.com", "example.com", ["https://login.example.com", "https://example.com"]),
    ("https://auth.example.com", "https://login.example.com", "login.example.com", ["https://login.example.com"]),
    ("https://10.0.0.1", "", None, []), ("", "https://jpk.example", None, []),
])  # fmt: skip
def test_the_domain_passkeys_belong_to(issuer, page, domain, origins):
    """It is the parent of the two addresses, so that a passkey works on both forms, and only on those two."""
    place = Passkeys(None, lambda: issuer, lambda: page).place()
    assert place == ((domain, origins) if domain else None)
