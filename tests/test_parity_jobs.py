"""Characterisation checks for background jobs the parity ledger found no test for (migration phase 0).

Each job is a loop around a piece of work; these pin what one round of that work does today, so a
later port (FastAPI, Postgres, a worker process) can be checked against it.
"""

import asyncio
import datetime
import json
import time
from types import SimpleNamespace

import httpx
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from starlette.testclient import TestClient

from front_helpers import Signed, caller, machine_key
from loadcoach.tls import CA, CERT, KEY, Certificate
from turnstile.installation_store import Installations
from voice.service import build_app as voice_service


def test_checkpoint_installations_writes_only_progress_that_changed(tmp_path):
    """turnstile `checkpoint_installations`: every two seconds, active model installs keep their progress."""
    store = Installations(str(tmp_path / "accounts.db"))
    owner = SimpleNamespace(identity="owner-id", name="owner")
    job = {"id": "one", "kind": "model-install", "destination": "compute", "state": "copying", "done": 0}
    store.add(job, owner, {"name": "small"})
    saved = lambda: store.db.execute("SELECT progress, updated FROM model_installations WHERE id=?", ("one",)).fetchone()  # noqa: E731
    first = saved()
    store.checkpoint([dict(job)])
    assert saved() == first  # unchanged progress is not rewritten
    store.checkpoint([{**job, "done": 40}])
    assert json.loads(saved()[0])["done"] == 40 and saved()[1] >= first[1]
    store.db.close()


def certificate_pair(folder, name):
    """Write a self-signed pair named `name`, which is also the root the listener trusts."""
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now)
        .not_valid_after(now + datetime.timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    pem = cert.public_bytes(serialization.Encoding.PEM)
    (folder / CERT).write_bytes(pem)
    (folder / CA).write_bytes(pem)
    (folder / KEY).write_bytes(
        key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    )


def test_keep_fresh_loads_a_renewed_certificate_and_leaves_a_half_written_one(tmp_path):
    """loadcoach `keep_fresh`: the TLS listeners take on renewed certificate files without a restart."""
    certificate_pair(tmp_path, "first.test")
    listener = Certificate(tmp_path)
    assert listener.reload() is False  # nothing changed since it started
    certificate_pair(tmp_path, "second.test")
    assert listener.reload() is True
    (tmp_path / KEY).write_text("half written")
    assert listener.reload() is False  # a broken pair is left for the next look; the loaded one stays


def test_voice_maintain_ends_an_expired_session_and_lets_its_model_hold_go(tmp_path):
    """voice `maintain`: sessions past their limit end, and a model nobody holds any more is released."""
    (tmp_path / "service.key").write_text("service")
    asked = []

    async def coach(request):
        asked.append((request.method, request.url.path))
        if request.url.path == "/loadcoach/status":
            return httpx.Response(200, json={"loaded": [{"model": "small", "state": "ready"}], "lock": None, "draining": None})
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "small", "owned_by": "loadcoach", "capabilities": {"chat": True}}]})
        return httpx.Response(200, json={})

    speech = SimpleNamespace(ready_since=time.time(), warm=lambda: asyncio.sleep(0), close=lambda: None)
    settings = {
        "compute": "http://turnstile",
        "key_file": str(tmp_path / "service.key"),
        "machine_key_file": machine_key(tmp_path),
        "hold_every": 0.05,
        "hold_after_last_call": 0.05,
        "max_session_minutes": 0.002,
        "profiles": {"default": {"model": "small", "modes": ["direct"]}},
    }
    app = voice_service(settings, speech, httpx.AsyncClient(transport=httpx.MockTransport(coach)))
    with TestClient(app) as client:
        made = client.post(
            "/voice/sessions",
            auth=Signed(caller("caller", ["front-voice"], ["small"])),
            json={"session_id": "one", "conversation_mode": "direct"},
        )
        assert made.status_code == 200, made.text
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and ("one" in app.state.sessions or ("DELETE", "/loadcoach/hold/small") not in asked):
            time.sleep(0.05)
    assert "one" not in app.state.sessions
    assert ("POST", "/loadcoach/hold") in asked and ("DELETE", "/loadcoach/hold/small") in asked
