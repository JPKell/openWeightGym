"""TLS for every openWeightGym program: plain HTTP on the addresses callers use, TLS beside it.

The suite's apps reach Turnstile at https://turnstile.suite.internal, and Turnstile reaches each
compute node at <node>.node.suite.internal (galaxy-standards docs/tls.md): certificates from the
suite's own authority, renewed every day. Both kinds of listener serve the same app in one
process; only the TLS ones run their own uvicorn server, without a second lifespan.

A renewed certificate is read again in place, so new connections get it and open ones, streams
included, carry on. A client may present its own suite certificate; when the settings name the
programs allowed in, a certificate with another name is turned away, and when a certificate is
required, a connection without one is too.

The client side is here too: a context that trusts only the suite root and presents the
program's own certificate while it is valid, and a transport that checks a server reached by its
address against its suite name.
"""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import socket
import ssl
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import uvicorn
from starlette.types import ASGIApp, Receive, Scope, Send

from loadcoach import suite_log

CERT, KEY, CA = "cert.pem", "key.pem", "ca.pem"  # the names ops/step-ca/issue-cert.sh writes
RELOAD_EVERY = 60.0  # seconds between looks at the certificate files

# Open TLS connections and the certificate names their clients showed, by (client host, client port,
# server host, server port): what a request's scope carries. Plain connections are never here.
PEERS: dict[tuple, frozenset[str]] = {}
SEEN_LIMIT = 1000  # distinct (names, client host) pairs said once in the journal
_seen: set[tuple] = set()
PROGRAM = ["turnstile"]  # the name journal lines start with; serve() sets it


def connection_key(client, server) -> tuple | None:
    """The PEERS key for a scope's `client` and `server`, or None without both."""
    if not client or not server:
        return None
    return (client[0], client[1], server[0], server[1])


def say_first_sight(names: frozenset[str], host: str) -> None:
    """Note in the journal, once, which certificate a TLS client came with, so a move to client certificates can be checked."""
    which = (tuple(sorted(names)), host)
    if which in _seen or len(_seen) >= SEEN_LIMIT:
        return
    _seen.add(which)
    shown = ", ".join(which[0]) or "no client certificate"
    suite_log.emit("tls.client", f"{PROGRAM[0]}: TLS client {shown} from {host}")


def listening(host: str, port: int) -> socket.socket:
    """A socket bound to one address and port, for the server to listen on.

    It is made as a TCP socket by name. Python only switches off the short wait before sending a
    small piece on sockets made that way, and with the wait left on, every short answer through
    here took 40 thousandths of a second longer. Measured: 42 ms before, under 1 ms after.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # so that a restart need not wait for the port
    sock.bind((host, port))
    return sock


def plain_addresses(host: str, plain_hosts) -> tuple[str, ...]:
    """Where plain HTTP listens: `plain_hosts` when given, otherwise the one `host`."""
    return tuple(plain_hosts) if plain_hosts else (host,)


def peer_names(peer: dict | None) -> set[str]:
    """The DNS names and common name in a verified peer certificate, lower case."""
    if not peer:
        return set()
    names = {value.lower() for kind, value in peer.get("subjectAltName", ()) if kind == "DNS"}
    for part in peer.get("subject", ()):
        names.update(value.lower() for key, value in part if key == "commonName")
    return names


def admitted(peer: dict | None, allowed: frozenset[str], required: bool) -> bool:
    """Whether a TLS client may go on: with no certificate only when none is required; with one, when its name is allowed."""
    names = peer_names(peer)
    if not names:
        return not required
    return not allowed or bool(names & allowed)


@dataclass
class Certificate:
    """The server certificate for the TLS listeners, read again whenever its files change."""

    folder: Path
    required: bool = False
    placeholder: bool = False  # serve a throwaway certificate until the real one arrives (a node waiting for its first)
    context: ssl.SSLContext = field(init=False)
    seen: str = field(init=False, default="")

    def __post_init__(self) -> None:
        """Make the server context, trusting only the suite root for client certificates, and load the pair."""
        self.folder = Path(self.folder)
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.context.verify_mode = ssl.CERT_REQUIRED if self.required else ssl.CERT_OPTIONAL
        try:
            self.context.load_verify_locations(cafile=str(self.folder / CA))  # only the suite's root vouches for clients
        except (OSError, ssl.SSLError) as problem:
            raise SystemExit(f"{PROGRAM[0]}: no suite root ({CA}) in {self.folder}: {problem}") from None
        if not self.reload():
            if not self.placeholder:
                raise SystemExit(f"{PROGRAM[0]}: no usable certificate in {self.folder} ({CERT}, {KEY}). See tls_cert_dir in the settings examples.")
            self.context.load_cert_chain(*throwaway_pair())

    def fingerprint(self) -> str:
        """What the certificate and key files hold now, so a change is noticed even within one second."""
        digest = hashlib.sha256()
        for name in (CERT, KEY):
            digest.update((self.folder / name).read_bytes())
        return digest.hexdigest()

    def reload(self) -> bool:
        """Load the files into the live context if they changed. A half-written pair is left for the next look."""
        try:
            now = self.fingerprint()
            if now == self.seen:
                return False
            self.context.load_cert_chain(str(self.folder / CERT), str(self.folder / KEY))
        except (OSError, ssl.SSLError, ValueError):
            return False
        self.seen = now
        return True

    async def keep_fresh(self, every: float = RELOAD_EVERY) -> None:
        """Look at the files every so often for as long as the server runs."""
        while True:
            await asyncio.sleep(every)
            if self.reload():
                suite_log.emit("tls.certificate_reloaded", f"{PROGRAM[0]}: loaded the renewed certificate from {self.folder}")


def throwaway_pair() -> tuple[str, str]:
    """A self-signed certificate nobody trusts, for a TLS listener that must start before its real one exists."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "waiting-for-certificate.invalid")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now).not_valid_after(now + datetime.timedelta(days=1))
            .sign(key, hashes.SHA256()))
    folder = Path(tempfile.mkdtemp(prefix="owg-tls-"))
    (folder / CERT).write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (folder / KEY).write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    (folder / KEY).chmod(0o600)
    return str(folder / CERT), str(folder / KEY)


def not_after(cert_file: Path) -> datetime.datetime | None:
    """When a PEM certificate file stops being valid, or None if it is missing or unreadable."""
    from cryptography import x509

    try:
        return x509.load_pem_x509_certificate(Path(cert_file).read_bytes()).not_valid_after_utc
    except (OSError, ValueError):
        return None


@dataclass
class ClientIdentity:
    """A client context that trusts only the suite root and presents this program's own certificate.

    A renewed certificate is loaded into the same context, so clients and pools made with it use
    it for their next connections. Looking for a renewal costs two small reads, done at most every
    `every` seconds. A node asking for a new certificate uses `bare()`, which presents none, so an
    expired one never stands in its way.
    """

    folder: Path
    ca_file: Path | None = None
    every: float = 30.0
    context: ssl.SSLContext = field(init=False)
    seen: str = field(init=False, default="")
    looked: float = field(init=False, default=0.0)

    def __post_init__(self) -> None:
        """Trust only the suite root, then load the certificate if there is one."""
        self.folder = Path(self.folder)
        self.ca_file = Path(self.ca_file) if self.ca_file else self.folder / CA
        self.context = self.bare()
        self.reload(force=True)

    def bare(self) -> ssl.SSLContext:
        """A client context with the suite root only, presenting no certificate."""
        context = ssl.create_default_context(cafile=str(self.ca_file))
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        return context

    def reload(self, force: bool = False) -> bool:
        """Load the certificate into the live context if its files changed."""
        now = time.monotonic()
        if not force and now - self.looked < self.every:
            return False
        self.looked = now
        try:
            digest = hashlib.sha256((self.folder / CERT).read_bytes() + (self.folder / KEY).read_bytes()).hexdigest()
            if digest == self.seen:
                return False
            self.context.load_cert_chain(str(self.folder / CERT), str(self.folder / KEY))
        except (OSError, ssl.SSLError, ValueError):
            return False
        self.seen = digest
        return True


class NamedTransport(httpx.AsyncHTTPTransport):
    """An HTTPS transport that checks a server reached by its address against its suite name.

    `names(host)` gives the certificate name for a host, such as jpk-main.node.suite.internal for
    10.77.10.84, or None to check the host itself. With an identity, a renewed client certificate is
    picked up without making a new client.
    """

    def __init__(self, names: Callable[[str], str | None], identity: ClientIdentity | None = None,
                 context: ssl.SSLContext | None = None, **kwargs) -> None:
        """`kwargs` go to httpx's transport (limits and so on)."""
        self.names, self.identity = names, identity
        super().__init__(verify=identity.context if identity else context, **kwargs)

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        """Name the server to check, then send as usual."""
        if self.identity:
            self.identity.reload()
        if request.url.scheme == "https":
            name = self.names(request.url.host)
            if name:
                request.extensions = {**request.extensions, "sni_hostname": name}
        return await super().handle_async_request(request)


def names_for(urls: dict[str, str]) -> Callable[[str], str | None]:
    """A `names` lookup from {certificate name: URL}: the name for each URL's host."""
    table = {urlsplit(url).hostname: name for name, url in urls.items() if url}
    return lambda host: table.get(host)


class RequireClientCertificate:
    """Refuse requests over a TLS connection whose client showed no certificate, except on the paths given.

    Checking here rather than in the handshake lets a node whose certificate expired while it slept
    still ask for a new one (it signs that request with its machine key). Plain connections are not
    affected; they are bound to addresses only trusted callers reach.
    """

    def __init__(self, app, required: Callable[[], bool], exempt: tuple[str, ...] = ()) -> None:
        """`required()` is read per request, so the switch can follow settings."""
        self.app, self.required, self.exempt = app, required, exempt

    async def __call__(self, scope, receive, send):
        """Pass a request on unless it came over TLS without a certificate while one is required."""
        if scope["type"] in ("http", "websocket") and self.required() and scope.get("path") not in self.exempt:
            names = PEERS.get(connection_key(scope.get("client"), scope.get("server")))
            if names is not None and not names:
                if scope["type"] == "websocket":
                    return await send({"type": "websocket.close", "code": 4403})
                body = b'{"error":{"message":"A suite client certificate is required.","type":"tls_error","code":"client_certificate_required"}}'
                await send({"type": "http.response.start", "status": 403,
                            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
                return await send({"type": "http.response.body", "body": body})
        return await self.app(scope, receive, send)


class PortAliases:
    """Tell each request on a TLS port the service port it stands for (Turnstile's `tls_ports`).

    In a container plain HTTP and TLS share one address, so TLS listens on ports of its own while the
    app chooses the service by the port a request came in on. Only the TLS server is wrapped.
    """

    def __init__(self, app: ASGIApp, aliases: dict[int, int]) -> None:
        """`aliases` maps a TLS port to its service port."""
        self.app, self.aliases = app, aliases

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Pass the request on with its server port replaced by the service port."""
        server = scope.get("server")
        if scope["type"] in ("http", "websocket") and server and server[1] in self.aliases:
            scope = {**scope, "server": (server[0], self.aliases[server[1]])}
        return await self.app(scope, receive, send)


def checked(protocol: type, allowed: frozenset[str], required: bool, aliases: dict[int, int] | None = None) -> type:
    """The HTTP protocol class, closing a connection whose client certificate is not admitted.

    asyncio hands a TLS connection to the protocol only after the handshake, so the peer
    certificate is known here; a wrong one never reaches the app. With `aliases` the names are kept
    under the service port, which is the port the request's scope carries (PortAliases).
    """

    class Checked(protocol):  # type: ignore[misc,valid-type]
        """The same protocol, refusing a connection whose certificate is not admitted."""

        def connection_made(self, transport) -> None:  # noqa: ANN001 - asyncio's transport
            """Start as usual, then close at once if the peer is not let in; otherwise remember its names."""
            super().connection_made(transport)
            peer = transport.get_extra_info("peercert")
            if not admitted(peer, allowed, required):
                transport.close()
                return
            client, server = transport.get_extra_info("peername"), transport.get_extra_info("sockname")
            if server and aliases and server[1] in aliases:
                server = (server[0], aliases[server[1]])
            self.peer_key = connection_key(client, server)
            if self.peer_key:
                PEERS[self.peer_key] = frozenset(peer_names(peer))
                say_first_sight(PEERS[self.peer_key], str(client[0]))

        def connection_lost(self, exc) -> None:  # noqa: ANN001 - asyncio's exception or None
            """Forget the connection's names with the connection."""
            PEERS.pop(getattr(self, "peer_key", None), None)
            super().connection_lost(exc)

    Checked.__name__ = f"Checked{protocol.__name__}"
    return Checked


async def serve(app, plain: list[socket.socket], secure: list[socket.socket], certificate: Certificate | None,
                allowed=(), required: bool = False, servers: list | None = None, tasks=(), program: str = "turnstile",
                aliases: dict[int, int] | None = None) -> None:
    """Run the plain listeners, and the TLS ones beside them once the app has started.

    The plain server owns the app's lifespan. Whichever server is told to stop, the other stops too.
    `servers`, when given, receives the uvicorn servers, so a caller can tell them to stop. `tasks`
    are coroutines that run as long as the servers do (a node's certificate renewal).
    """
    PROGRAM[0] = program
    main = uvicorn.Server(uvicorn.Config(app, access_log=False, log_config=None))
    if servers is not None:
        servers.append(main)
    extra = [asyncio.create_task(task) for task in tasks]
    if not secure or certificate is None:
        try:
            await main.serve(sockets=plain)
        finally:
            for task in extra:
                task.cancel()
        return
    config = uvicorn.Config(PortAliases(app, aliases) if aliases else app, access_log=False, lifespan="off", log_config=None)
    config.load()
    config.ssl = certificate.context
    config.http_protocol_class = checked(config.http_protocol_class, frozenset(name.lower() for name in allowed), required, aliases)
    tls = uvicorn.Server(config)
    if servers is not None:
        servers.append(tls)

    async def after_start() -> None:
        """Open the TLS listeners only once the plain server has run the app's startup."""
        while not main.started:
            if main.should_exit:
                return
            await asyncio.sleep(0.05)
        await tls.serve(sockets=secure)

    async def together() -> None:
        """When either server is told to stop, stop the other too."""
        while not (main.should_exit or tls.should_exit):
            await asyncio.sleep(0.2)
        main.should_exit = tls.should_exit = True

    fresh = asyncio.create_task(certificate.keep_fresh())
    watch = asyncio.create_task(together())
    try:
        await asyncio.gather(main.serve(sockets=plain), after_start())
    finally:
        for task in (fresh, watch, *extra):
            task.cancel()
