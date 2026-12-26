"""TLS between the control node and its compute nodes (migration phase 3).

A made-up suite authority stands in for step-ca: a small `step` program signs the node's request
with it, as `step ca sign` does with the owg-nodes provisioner. The node asks Turnstile for its
certificate with a request signed by the machine key, through the real app.
"""

import datetime
import json
import socket
import stat
import sys
import threading
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from front_helpers import machine_key, with_node
from loadcoach import statement, tls
from loadcoach.groups import Group
from loadcoach.node_certificate import NodeCertificate
from loadcoach.users import Users
from test_turnstile import Compute
from test_turnstile_tls import authority, issued, write
from turnstile import node_certificates
from turnstile.app import Settings, build_app
from settings_files import write_settings

FAKE_STEP = '''#!{python}
import sys, datetime, os
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
args = sys.argv[1:]
assert args[:2] == ["ca", "sign"], args
csr = x509.load_pem_x509_csr(open(args[2], "rb").read())
assert args[args.index("--provisioner") + 1] == "owg-nodes"
assert open(args[args.index("--provisioner-password-file") + 1]).read().strip() == "pw"
ca_cert = x509.load_pem_x509_certificate(open(os.environ["FAKE_CA_CERT"], "rb").read())
ca_key = serialization.load_pem_private_key(open(os.environ["FAKE_CA_KEY"], "rb").read(), None)
names = csr.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName)
if not all(n.endswith(".node.suite.internal") for n in names):
    sys.stderr.write("policy refuses " + ",".join(names)); sys.exit(1)
now = datetime.datetime.now(datetime.timezone.utc)
cert = (x509.CertificateBuilder().subject_name(csr.subject).issuer_name(ca_cert.subject).public_key(csr.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=1))
        .not_valid_after(now + datetime.timedelta(hours=24))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(n) for n in names]), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256()))
open(args[3], "wb").write(cert.public_bytes(serialization.Encoding.PEM))
'''


@pytest.fixture
def ca(tmp_path, monkeypatch):
    """A suite authority on disk, and a fake `step` that signs with it."""
    pair = authority()
    folder = tmp_path / "ca"
    folder.mkdir()
    (folder / "ca.pem").write_bytes(pair[0].public_bytes(serialization.Encoding.PEM))
    (folder / "ca.key").write_bytes(pair[1].private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                          serialization.NoEncryption()))
    step = tmp_path / "step"
    step.write_text(FAKE_STEP.format(python=sys.executable))
    step.chmod(step.stat().st_mode | stat.S_IXUSR)
    (tmp_path / "pw").write_text("pw\n")
    monkeypatch.setenv("FAKE_CA_CERT", str(folder / "ca.pem"))
    monkeypatch.setenv("FAKE_CA_KEY", str(folder / "ca.key"))
    return pair, folder, step


@pytest.fixture
def front(tmp_path, ca, monkeypatch):
    """Turnstile with node certificates on, and one node, `compute`, whose machine key the tests hold."""
    _, folder, step = ca
    users = Users(str(tmp_path / "accounts.db"), {"plain": Group(can=frozenset({"load"}))})
    compute = Compute(machine_key(tmp_path))
    settings = Settings(compute="compute", data=str(tmp_path), wait=0.5, machine_key_file=str(tmp_path / "machine.key"),
                        tls_cert_dir=str(folder), node_ca_password_file=str(tmp_path / "pw"))
    monkeypatch.setattr(node_certificates.Signer, "__init__", lambda self, *a, root="", **k: (
        setattr(self, "password_file", str(tmp_path / "pw")), setattr(self, "provisioner", "owg-nodes"),
        setattr(self, "ca_url", "https://ca.suite.internal:9000"), setattr(self, "root", root),
        setattr(self, "step", str(step)), setattr(self, "lifetime", "24h"), None)[-1])
    app = with_node(build_app(settings, httpx.AsyncClient(transport=compute), lambda *sent: None, users=users), "compute")
    with TestClient(app, base_url="http://front:8442") as client:
        yield client, tmp_path


def signed(tmp_path, body: bytes, machine="compute", path=node_certificates.PATH):
    key = statement.read_key(str(tmp_path / "machine.key"))
    said, nonce = statement.make(key, "POST", path, body, machine=machine)
    return {statement.HEADER: said, "content-type": "application/json"}, key, nonce


def test_the_node_gets_a_certificate_for_its_own_name_only(front, tmp_path):
    client, _ = front
    node = NodeCertificate(tmp_path / "node", "http://front:8442", str(tmp_path / "machine.key"), "compute")
    body = json.dumps({"csr": node.request()}).encode()
    headers, key, nonce = signed(tmp_path, body)
    answer = client.post(node_certificates.PATH, content=body, headers=headers)
    assert answer.status_code == 200 and answer.headers[statement.PROOF] == statement.proof(key, nonce)
    leaf = x509.load_pem_x509_certificate(answer.json()["certificate"].encode())
    assert leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName) == ["compute.node.suite.internal"]
    assert "BEGIN CERTIFICATE" in answer.json()["ca"]

    other = NodeCertificate(tmp_path / "other", "http://front:8442", str(tmp_path / "machine.key"), "jpk1")  # another node's name
    body = json.dumps({"csr": other.request()}).encode()
    headers, _, _ = signed(tmp_path, body)
    refused = client.post(node_certificates.PATH, content=body, headers=headers)
    assert refused.status_code == 400 and "compute.node.suite.internal" in refused.json()["error"]["message"]

    assert client.post(node_certificates.PATH, content=body, headers={"content-type": "application/json"}).status_code == 403
    headers, _, _ = signed(tmp_path, b'{"csr": "nonsense"}')
    assert client.post(node_certificates.PATH, content=b'{"csr": "nonsense"}', headers=headers).status_code == 400


def test_the_node_renews_through_turnstile_and_keeps_its_key(front, tmp_path):
    client, _ = front
    folder = tmp_path / "node"
    transport = httpx.ASGITransport(app=client.app)

    async def run():
        async with httpx.AsyncClient(transport=transport) as asking:
            node = NodeCertificate(folder, "http://front:8442", str(tmp_path / "machine.key"), "compute", client=asking)
            assert node.due()
            assert await node.renew()
            assert not node.due()
            return node

    import asyncio
    node = asyncio.run(run())
    assert stat.S_IMODE((folder / "key.pem").stat().st_mode) == 0o600 and stat.S_IMODE(folder.stat().st_mode) == 0o700
    assert (folder / "ca.pem").is_file()
    later = NodeCertificate(folder, "", "", "compute",
                            now=lambda: datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=9))
    assert later.due()  # under 16 hours left
    assert node.key().public_key().public_numbers() == later.key().public_key().public_numbers()  # the same key, kept


def test_a_node_certificate_request_must_name_exactly_the_node():
    with pytest.raises(node_certificates.Refused):
        node_certificates.name_for("Bad_Name")
    assert node_certificates.name_for("jpk-main") == "jpk-main.node.suite.internal"


def tls_server(folder: Path, answer_name="server"):
    """A TLS server on loopback presenting folder's certificate; returns its port and a stop function."""
    import ssl

    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(folder / "cert.pem", folder / "key.pem")
    listener = socket.create_server(("127.0.0.1", 0))
    port = listener.getsockname()[1]

    def serve():
        while True:
            try:
                conn, _ = listener.accept()
            except OSError:
                return
            try:
                with context.wrap_socket(conn, server_side=True) as tls_conn:
                    tls_conn.recv(4096)
                    body = json.dumps({"who": answer_name}).encode()
                    tls_conn.sendall(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: "
                                     + str(len(body)).encode() + b"\r\nconnection: close\r\n\r\n" + body)
            except (OSError, ssl.SSLError):
                pass

    threading.Thread(target=serve, daemon=True).start()
    return port, listener.close


def test_a_node_reached_by_its_address_is_checked_against_its_suite_name(tmp_path):
    import asyncio

    ca = authority()
    write(tmp_path / "named", issued(ca, "jpk-main.node.suite.internal", address=False), ca)  # its name, not its address
    port, stop = tls_server(tmp_path / "named")
    front = write(tmp_path / "front", issued(ca, "turnstile.suite.internal", client=True), ca)
    identity = tls.ClientIdentity(front)

    async def ask(names):
        async with httpx.AsyncClient(transport=tls.NamedTransport(names, identity)) as client:
            return (await client.get(f"https://127.0.0.1:{port}/")).json()

    try:
        assert asyncio.run(ask(tls.names_for({"jpk-main.node.suite.internal": f"https://127.0.0.1:{port}"}))) == {"who": "server"}
        with pytest.raises(httpx.ConnectError):  # the address alone is not a name the certificate carries
            asyncio.run(ask(lambda host: None))
        with pytest.raises(httpx.ConnectError):  # nor another node's name
            asyncio.run(ask(lambda host: "jpk1.node.suite.internal"))
    finally:
        stop()


def test_a_required_certificate_is_checked_per_request_with_the_renewal_path_exempt(monkeypatch):
    async def ok(request):
        return JSONResponse({"ok": True})

    app = tls.RequireClientCertificate(Starlette(routes=[Route("/x", ok), Route("/renew", ok, methods=["POST"])]),
                                       required=lambda: True, exempt=("/renew",))
    monkeypatch.setitem(tls.PEERS, ("10.77.10.84", 5000, "10.77.10.42", 8442), frozenset())
    monkeypatch.setitem(tls.PEERS, ("10.89.19.7", 5001, "10.77.10.42", 8442), frozenset({"jot.suite.internal"}))
    bare = TestClient(app, base_url="https://10.77.10.42:8442", client=("10.77.10.84", 5000))
    assert bare.get("/x").status_code == 403 and bare.get("/x").json()["error"]["code"] == "client_certificate_required"
    assert bare.post("/renew").status_code == 200
    assert TestClient(app, base_url="https://10.77.10.42:8442", client=("10.89.19.7", 5001)).get("/x").status_code == 200
    assert TestClient(app, base_url="http://127.0.0.1:8442", client=("127.0.0.1", 5002)).get("/x").status_code == 200  # plain


def test_https_nodes_need_turnstile_s_own_certificate(tmp_path):
    from turnstile.app import load_settings

    file = tmp_path / "weightroom.toml"
    write_settings(file, '[machines.jpk-main]\ncompute = "https://10.77.10.84:8442"\n')
    with pytest.raises(SystemExit, match="tls_cert_dir"):
        load_settings(file)
    write_settings(file, '[turnstile]\nplain_hosts = ["127.0.0.1"]\ntls_hosts = ["10.88.0.1", "10.77.10.42"]\ntls_cert_dir = "certs"\n'
                    'node_ca_password_file = "pw"\n[machines.jpk-main]\ncompute = "https://10.77.10.84:8442"\n')
    settings = load_settings(file)
    assert settings.tls_hosts == ("10.88.0.1", "10.77.10.42") and settings.node_ca_password_file == str((tmp_path / "pw").resolve())


def test_spotter_reaches_loadcoach_on_loopback_when_its_lan_address_serves_tls(tmp_path):
    from spotter.app import load_settings as spotter_settings

    write_settings(tmp_path / "loadcoach.toml", 'host = "10.77.10.84"\nplain_hosts = ["127.0.0.1"]\ntls_host = "10.77.10.84"\n'
                                             'tls_cert_dir = "../keys/tls"\nmachine_key_file = "machine.key"\n')
    write_settings(tmp_path / "spotter.toml", 'host = "10.77.10.84"\nplain_hosts = ["127.0.0.1"]\ntls_host = "10.77.10.84"\n')
    settings = spotter_settings(tmp_path / "spotter.toml")
    assert settings.compute == "http://127.0.0.1:8442"
    assert settings.tls_cert_dir == str((tmp_path / "../keys/tls").resolve()) and settings.tls_client_names == ("turnstile.suite.internal",)
    write_settings(tmp_path / "spotter.toml", 'host = "10.77.10.84"\ntls_host = "10.77.10.84"\n')  # plain would take the TLS address
    with pytest.raises(SystemExit, match="tls_host"):
        spotter_settings(tmp_path / "spotter.toml")


def test_loadcoach_listener_settings_are_checked(tmp_path):
    from loadcoach.config import load_config

    (tmp_path / "machine.key").write_text("k" * 64)
    base = 'machine_key_file = "machine.key"\ngpus = []\n'
    write_settings(tmp_path / "loadcoach.toml", base + 'host = "10.77.10.84"\nplain_hosts = ["127.0.0.1"]\ntls_host = "10.77.10.84"\n'
                                             'tls_cert_dir = "tls"\nfront = "https://10.77.10.42:8442"\n')
    config = load_config(tmp_path / "loadcoach.toml")
    assert config.plain_hosts == ("127.0.0.1",) and config.tls_cert_dir == str((tmp_path / "tls").resolve())
    for wrong in ('tls_host = "10.77.10.84"\n', 'host = "0.0.0.0"\ntls_host = "10.77.10.84"\ntls_cert_dir = "tls"\n',
                  'front = "https://10.77.10.42:8442"\n'):
        write_settings(tmp_path / "loadcoach.toml", ('gpus = []\n' if 'front' in wrong else base) + wrong)
        with pytest.raises(SystemExit):
            load_config(tmp_path / "loadcoach.toml")
