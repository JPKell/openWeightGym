"""Turnstile's TLS listeners and its suite health paths.

A made-up suite certificate authority issues Turnstile's certificate and the apps' client
certificates, as ops/step-ca/issue-cert.sh does on the front machine. The listeners run for real
on loopback, in a thread, beside a plain one, serving one small app.
"""

import asyncio
import datetime
import ipaddress
import socket
import ssl
import threading
import time
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route

from turnstile import health, listeners
from turnstile.app import load_settings

from test_turnstile import front  # noqa: F401 - the shared fixture
from settings_files import write_settings

NOW = datetime.datetime.now(datetime.timezone.utc)


def authority(name="Suite root"):
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(NOW - datetime.timedelta(minutes=5))
            .not_valid_after(NOW + datetime.timedelta(days=1))
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
            .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False, key_encipherment=False, data_encipherment=False,
                                         key_agreement=False, key_cert_sign=True, crl_sign=True, encipher_only=False, decipher_only=False), critical=True)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False).sign(key, hashes.SHA256()))
    return cert, key


def issued(ca, name, client=False, address=True):
    ca_cert, ca_key = ca
    key = ec.generate_private_key(ec.SECP256R1())
    names = [x509.DNSName(name)] + ([] if client or not address else [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))])
    usage = x509.oid.ExtendedKeyUsageOID.CLIENT_AUTH if client else x509.oid.ExtendedKeyUsageOID.SERVER_AUTH
    cert = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)]))
            .issuer_name(ca_cert.subject).public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(NOW - datetime.timedelta(minutes=5)).not_valid_after(NOW + datetime.timedelta(hours=24))
            .add_extension(x509.SubjectAlternativeName(names), critical=False)
            .add_extension(x509.ExtendedKeyUsage([usage]), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False).sign(ca_key, hashes.SHA256()))
    return cert, key


def write(folder: Path, pair, ca=None, cert_name="cert.pem", key_name="key.pem"):
    folder.mkdir(parents=True, exist_ok=True)
    cert, key = pair
    (folder / cert_name).write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (folder / key_name).write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                      serialization.NoEncryption()))
    if ca is not None:
        (folder / "ca.pem").write_bytes(ca[0].public_bytes(serialization.Encoding.PEM))
    return folder


def free_port() -> int:
    with listeners.listening("127.0.0.1", 0) as sock:
        return sock.getsockname()[1]


class Running:
    """listeners.serve in a thread of its own, on one plain and one TLS port of loopback."""

    def __init__(self, certificate, allowed=(), required=False, alias=False):
        async def where(request):
            names = listeners.PEERS.get(listeners.connection_key(request.scope.get("client"), request.scope.get("server")))
            return JSONResponse({"scheme": request.url.scheme, "port": request.scope["server"][1],
                                 "names": sorted(names) if names is not None else None})

        self.plain_port, self.tls_port = free_port(), free_port()
        aliases = {self.tls_port: self.plain_port} if alias else None
        app = Starlette(routes=[Route("/where", where)])
        plain = [listeners.listening("127.0.0.1", self.plain_port)]
        secure = [listeners.listening("127.0.0.1", self.tls_port)]
        self.loop = asyncio.new_event_loop()
        self.task, self.servers = None, []

        def run():
            asyncio.set_event_loop(self.loop)
            self.task = self.loop.create_task(listeners.serve(app, plain, secure, certificate, allowed, required, self.servers, aliases=aliases))
            try:
                self.loop.run_until_complete(self.task)
            except (asyncio.CancelledError, Exception):
                pass

        self.thread = threading.Thread(target=run, daemon=True)
        self.thread.start()
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:  # both kinds answer only once the app has started
            try:
                httpx.get(f"http://127.0.0.1:{self.plain_port}/where", timeout=0.5)
                with socket.create_connection(("127.0.0.1", self.tls_port), timeout=0.5):
                    break
            except (OSError, httpx.HTTPError):
                time.sleep(0.05)

    def stop(self):
        """Tell one server to stop, as a signal would; the other follows it."""
        self.servers[-1].should_exit = True
        self.thread.join(timeout=10)
        assert not self.thread.is_alive() and all(one.should_exit for one in self.servers)


@pytest.fixture
def suite(tmp_path):
    ca = authority()
    server = write(tmp_path / "turnstile", issued(ca, "turnstile.suite.internal"), ca)
    clients = {name: write(tmp_path / name, issued(ca, f"{name}.suite.internal", client=True)) for name in ("jot", "stranger")}
    outsider = write(tmp_path / "outsider", issued(authority("Somebody else"), "jot.suite.internal", client=True))
    return ca, server, clients, outsider


def trusting(ca_folder: Path, client: Path | None = None) -> ssl.SSLContext:
    context = ssl.create_default_context(cafile=str(ca_folder / "ca.pem"))
    if client:
        context.load_cert_chain(str(client / "cert.pem"), str(client / "key.pem"))
    return context


def ask(port, context, path="/where"):
    with httpx.Client(verify=context, timeout=5) as client:
        return client.get(f"https://127.0.0.1:{port}{path}")


def test_tls_and_plain_listeners_serve_the_same_app_and_any_suite_client_is_let_in(suite):
    ca, server, clients, outsider = suite
    running = Running(listeners.Certificate(server))
    try:
        assert httpx.get(f"http://127.0.0.1:{running.plain_port}/where").json() == {"scheme": "http", "port": running.plain_port, "names": None}
        assert ask(running.tls_port, trusting(server)).json() == {"scheme": "https", "port": running.tls_port, "names": []}  # no certificate: still optional
        assert ask(running.tls_port, trusting(server, clients["jot"])).status_code == 200
        with pytest.raises(httpx.HTTPError):  # a certificate from another authority never gets through the handshake
            ask(running.tls_port, trusting(server, outsider))
        with pytest.raises(httpx.HTTPError):  # and the plain port does not speak TLS
            ask(running.plain_port, trusting(server))
    finally:
        running.stop()


def test_named_clients_and_a_required_certificate_turn_everyone_else_away(suite):
    ca, server, clients, _ = suite
    running = Running(listeners.Certificate(server, required=True), allowed=("JOT.suite.internal",), required=True)
    try:
        assert ask(running.tls_port, trusting(server, clients["jot"])).json()["scheme"] == "https"
        for context in (trusting(server, clients["stranger"]), trusting(server)):
            with pytest.raises(httpx.HTTPError):
                ask(running.tls_port, context)
    finally:
        running.stop()


def test_a_renewed_certificate_is_served_without_a_restart(suite, tmp_path):
    ca, server, _, _ = suite
    certificate = listeners.Certificate(server)
    first = x509.load_pem_x509_certificate((server / "cert.pem").read_bytes()).serial_number
    running = Running(certificate)

    def served_serial():
        context = trusting(server)
        with socket.create_connection(("127.0.0.1", running.tls_port), timeout=5) as raw:
            with context.wrap_socket(raw, server_hostname="turnstile.suite.internal") as tls:
                return x509.load_der_x509_certificate(tls.getpeercert(binary_form=True)).serial_number

    try:
        assert served_serial() == first and certificate.reload() is False  # nothing changed: nothing loaded
        (server / "key.pem").write_text("half written")  # a renewal caught between its two files
        assert certificate.reload() is False and served_serial() == first
        write(server, issued(ca, "turnstile.suite.internal"))
        assert certificate.reload() is True
        renewed = x509.load_pem_x509_certificate((server / "cert.pem").read_bytes()).serial_number
        assert renewed != first and served_serial() == renewed
    finally:
        running.stop()


def test_a_folder_without_a_usable_certificate_stops_startup(tmp_path, suite):
    ca, _, _, _ = suite
    empty = tmp_path / "empty"
    empty.mkdir()
    (empty / "ca.pem").write_bytes(ca[0].public_bytes(serialization.Encoding.PEM))
    with pytest.raises(SystemExit, match="no usable certificate"):
        listeners.Certificate(empty)


def test_peer_names_and_admission():
    peer = {"subject": ((("commonName", "Jot.suite.internal"),),), "subjectAltName": (("DNS", "jot.suite.internal"), ("IP Address", "10.0.0.1"))}
    assert listeners.peer_names(peer) == {"jot.suite.internal"}
    assert listeners.admitted(peer, frozenset(), required=True)
    assert listeners.admitted(peer, frozenset({"jot.suite.internal"}), required=False)
    assert not listeners.admitted(peer, frozenset({"tasky.suite.internal"}), required=False)
    assert listeners.admitted(None, frozenset({"tasky.suite.internal"}), required=False)
    assert not listeners.admitted({}, frozenset(), required=True)
    assert listeners.plain_addresses("0.0.0.0", ()) == ("0.0.0.0",)
    assert listeners.plain_addresses("0.0.0.0", ("127.0.0.1", "10.77.10.42")) == ("127.0.0.1", "10.77.10.42")


def test_tls_on_its_own_port_is_told_the_service_port_and_keeps_its_client_names(suite):
    """Turnstile's tls_ports (a container, where plain HTTP and TLS share one address): the app still
    chooses the service by the port, and the client certificate is still found for the request."""
    ca, server, clients, _ = suite
    running = Running(listeners.Certificate(server), alias=True)
    try:
        answer = ask(running.tls_port, trusting(server, clients["jot"])).json()
        assert answer == {"scheme": "https", "port": running.plain_port, "names": ["jot.suite.internal"]}
        assert httpx.get(f"http://127.0.0.1:{running.plain_port}/where").json()["scheme"] == "http"
    finally:
        running.stop()


def test_tls_ports_are_read_and_checked(tmp_path):
    file = tmp_path / "weightroom.toml"
    write_settings(file, 'compute = "http://c:1"\n[turnstile]\nhost = "0.0.0.0"\ntls_host = "0.0.0.0"\ntls_cert_dir = "certs"\n'
                    'tls_ports = [18442, 18443, 18444]\n')
    assert load_settings(file).tls_ports == (18442, 18443, 18444)  # the same address for both, on different ports
    for wrong in ('tls_ports = [18442]', 'tls_ports = [8442, 18443, 18444]', 'tls_ports = [18442, 18442, 18444]',
                  'tls_ports = ["18442", 18443, 18444]', 'tls_ports = 18442'):
        write_settings(file, f'compute = "http://c:1"\n[turnstile]\n{wrong}\n')
        with pytest.raises(SystemExit):
            load_settings(file)


def test_listener_settings_are_read_and_checked(tmp_path):
    file = tmp_path / "weightroom.toml"
    write_settings(file, 'compute = "http://c:1"\n[turnstile]\nhost = "0.0.0.0"\nplain_hosts = ["127.0.0.1", "10.77.10.42"]\n'
                    'tls_host = "10.88.0.1"\ntls_cert_dir = "certs"\ntls_client_names = ["jot.suite.internal"]\n')
    settings = load_settings(file)
    assert settings.plain_hosts == ("127.0.0.1", "10.77.10.42") and settings.tls_host == "10.88.0.1"
    assert settings.tls_cert_dir == str((tmp_path / "certs").resolve()) and settings.tls_client_names == ("jot.suite.internal",)
    assert settings.tls_require_client_certificate is False
    write_settings(file, 'compute = "http://c:1"\n')
    assert (load_settings(file).plain_hosts, load_settings(file).tls_host) == ((), "")
    for wrong in ('tls_host = "10.88.0.1"',  # no certificate folder
                  'host = "0.0.0.0"\ntls_host = "10.88.0.1"\ntls_cert_dir = "certs"',  # plain HTTP would take every address
                  'plain_hosts = ["10.88.0.1"]\ntls_host = "10.88.0.1"\ntls_cert_dir = "certs"',
                  'plain_hosts = "127.0.0.1"', 'tls_require_client_certificate = "yes"'):
        write_settings(file, f'compute = "http://c:1"\n[turnstile]\n{wrong}\n')
        with pytest.raises(SystemExit):
            load_settings(file)


def test_health_needs_no_key_and_readiness_never_wakes_compute(front):  # noqa: F811
    coach, door, _, compute, woken, _ = front
    compute.asleep = 10_000
    before = compute.tries
    assert coach.get("/health").json() == {"status": "ok"}
    answer = door.get("/health/ready")
    body = answer.json()
    assert answer.status_code == 200 and body["service"] == "turnstile" and body["standards"] == health.STANDARDS
    assert set(body) == {"status", "service", "version", "standards", "uptime_s", "time", "checks"}
    assert body["checks"]["database"]["status"] == "ok"
    assert body["checks"]["models"] == {"status": "degraded", "latency_ms": body["checks"]["models"]["latency_ms"], "detail": "compute_asleep"}
    assert body["status"] == "degraded" and body["time"].endswith("Z")
    assert compute.tries == before and not woken  # observed, never asked
    assert '"compute"' not in answer.text and "pat" not in answer.text  # no node or account names


def test_readiness_is_down_when_the_accounts_store_fails(front):  # noqa: F811
    coach, *_ = front
    users = coach.app.state.users

    class Broken:
        def execute(self, *args, **kwargs):
            raise RuntimeError("disk gone: /secret/path")

    real = users.db
    users.db = Broken()
    try:
        answer = coach.get("/health/ready")
    finally:
        users.db = real
    assert answer.status_code == 503 and answer.json()["status"] == "down"
    assert answer.json()["checks"]["database"]["detail"] == "database_unavailable" and "secret" not in answer.text


# ---- the public reverse proxy (api.jpk.sh) ------------------------------------------------------

PROXY = "api-proxy.suite.internal"
NGINX = ("10.88.0.1", 40000)  # nginx's side of its TLS connection to Turnstile
TLS_SERVER = ("10.88.0.1", 8442)


@pytest.fixture
def behind_proxy(tmp_path, monkeypatch):
    """Turnstile trusting PROXY, with a client for nginx's connection and one for anyone else's."""
    import httpx as _httpx
    from starlette.testclient import TestClient

    from front_helpers import machine_key, with_node
    from loadcoach.groups import Group
    from loadcoach.users import Users
    from test_turnstile import Compute
    from turnstile.app import Settings, build_app

    users = Users(str(tmp_path / "accounts.db"), {"plain": Group(can=frozenset({"load"}))})
    users.add("pat", "plain")
    good = {"authorization": "Bearer " + users.new_key("pat")}
    compute = Compute(machine_key(tmp_path))
    settings = Settings(compute="compute", data=str(tmp_path), wait=0.5, machine_key_file=str(tmp_path / "machine.key"),
                        tls_proxy_names=(PROXY,), proxy_unsafe_per_minute=3, sign_in_max_failures=1)
    app = with_node(build_app(settings, _httpx.AsyncClient(transport=compute), lambda *sent: None, users=users), "compute")
    monkeypatch.setitem(listeners.PEERS, (*NGINX, *TLS_SERVER), frozenset({PROXY}))
    monkeypatch.setitem(listeners.PEERS, ("10.89.19.7", 40001, *TLS_SERVER), frozenset({"jot.suite.internal"}))
    with TestClient(app, base_url="https://10.88.0.1:8442", client=NGINX) as nginx:
        app_client = TestClient(app, base_url="https://10.88.0.1:8442", client=("10.89.19.7", 40001))
        try:
            yield nginx, app_client, users, good
        finally:
            app_client.close()


def addresses(users) -> set[str]:
    return {row["ip"] for row in users.client_accesses()["rows"]}


def test_only_the_trusted_proxy_may_say_where_its_client_is(behind_proxy):
    nginx, app_client, users, good = behind_proxy
    assert nginx.get("/v1/models", headers={**good, "x-real-ip": "203.0.113.9"}).status_code != 401
    assert "203.0.113.9" in addresses(users) and "10.88.0.1" not in addresses(users)
    app_client.get("/v1/models", headers={**good, "x-real-ip": "198.51.100.1"})  # an app cannot forge it
    assert "198.51.100.1" not in addresses(users) and "10.89.19.7" in addresses(users)


def test_through_the_proxy_only_v1_and_owg_are_published(behind_proxy):
    nginx, app_client, _, good = behind_proxy
    for path in ("/turnstile/accounts", "/loadcoach/status", "/health/ready", "/", "/v1x"):
        answer = nginx.get(path, headers={**good, "x-real-ip": "203.0.113.9"})
        assert answer.status_code == 404 and answer.json()["error"]["code"] == "not_found", path
    assert app_client.get("/health/ready").status_code == 200  # the suite's apps are untouched


def test_repeated_bad_keys_lock_the_address_out_and_no_other(behind_proxy):
    nginx, _, _, good = behind_proxy
    there = {"x-real-ip": "203.0.113.9"}
    for _ in range(4):  # four times the per-account limit of one failure
        assert nginx.get("/v1/models", headers={**there, "authorization": "Bearer wrong"}).status_code == 401
    locked = nginx.get("/v1/models", headers={**good, **there})
    assert locked.status_code == 429 and int(locked.headers["retry-after"]) > 0 and locked.json()["error"]["code"] == "rate_limited"
    assert nginx.get("/v1/models", headers={**good, "x-real-ip": "203.0.113.10"}).status_code != 429


def test_changes_per_key_are_limited_through_the_proxy_only(behind_proxy):
    nginx, app_client, _, good = behind_proxy
    there = {**good, "x-real-ip": "203.0.113.9"}
    for _ in range(3):
        assert nginx.post("/v1/embeddings", headers=there, json={}).status_code != 429
    assert nginx.post("/v1/embeddings", headers=there, json={}).status_code == 429
    assert nginx.get("/v1/models", headers=there).status_code != 429  # reading is not a change
    assert app_client.post("/v1/embeddings", headers=good, json={}).status_code != 429


def test_the_proxy_names_are_learned_from_the_real_tls_handshake(suite, tmp_path):
    from starlette.applications import Starlette as _Starlette
    from turnstile.proxy import TrustedProxy

    ca, server, clients, _ = suite
    proxy_certs = write(tmp_path / "proxy", issued(ca, PROXY, client=True))

    async def where(request):
        return JSONResponse({"client": request.client.host if request.client else None})

    app = TrustedProxy(_Starlette(routes=[Route("/v1/where", where)]), names=(PROXY,))
    certificate = listeners.Certificate(server)
    plain, tls = free_port(), free_port()
    loop, servers = asyncio.new_event_loop(), []
    task = loop.create_task(listeners.serve(app, [listeners.listening("127.0.0.1", plain)],
                                            [listeners.listening("127.0.0.1", tls)], certificate, (), False, servers))
    thread = threading.Thread(target=lambda: (asyncio.set_event_loop(loop), loop.run_until_complete(task)), daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            try:
                with socket.create_connection(("127.0.0.1", tls), timeout=0.5):
                    break
            except OSError:
                time.sleep(0.05)
        said = lambda context: ask(tls, context, "/v1/where").json()["client"]  # noqa: E731
        header = {"x-real-ip": "203.0.113.9"}
        with httpx.Client(verify=trusting(server, proxy_certs), timeout=5) as nginx:
            assert nginx.get(f"https://127.0.0.1:{tls}/v1/where", headers=header).json()["client"] == "203.0.113.9"
        with httpx.Client(verify=trusting(server, clients["jot"]), timeout=5) as jot:
            assert jot.get(f"https://127.0.0.1:{tls}/v1/where", headers=header).json()["client"] == "127.0.0.1"
        assert said(trusting(server)) == "127.0.0.1"
    finally:
        servers[-1].should_exit = True
        thread.join(10)
