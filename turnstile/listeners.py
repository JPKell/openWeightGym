"""Turnstile's listeners: plain HTTP on the addresses its callers use, and TLS on the suite address.

The suite's apps reach Turnstile at https://turnstile.suite.internal (galaxy-standards docs/tls.md):
a certificate from the suite's own authority, renewed every day. Both kinds of listener serve the
same app in one process; only the TLS ones run their own uvicorn server, without a second lifespan.

A renewed certificate is read again in place, so new connections get it and open ones, streams
included, carry on. A client may present its own suite certificate; when the settings name the
apps allowed in, a certificate with another name is turned away, and when a certificate is
required, a connection without one is too.
"""

from __future__ import annotations

import asyncio
import hashlib
import socket
import ssl
from dataclasses import dataclass, field
from pathlib import Path

import uvicorn

CERT, KEY, CA = "cert.pem", "key.pem", "ca.pem"  # the names ops/step-ca/issue-cert.sh writes
RELOAD_EVERY = 60.0  # seconds between looks at the certificate files

# Open TLS connections and the certificate names their clients showed, by (client host, client port,
# server host, server port): what a request's scope carries. Plain connections are never here.
PEERS: dict[tuple, frozenset[str]] = {}
SEEN_LIMIT = 1000  # distinct (names, client host) pairs said once in the journal
_seen: set[tuple] = set()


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
    print(f"turnstile: TLS client {shown} from {host}", flush=True)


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
    context: ssl.SSLContext = field(init=False)
    seen: str = field(init=False, default="")

    def __post_init__(self) -> None:
        """Make the server context, trusting only the suite root for client certificates, and load the pair."""
        self.folder = Path(self.folder)
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.context.verify_mode = ssl.CERT_REQUIRED if self.required else ssl.CERT_OPTIONAL
        self.context.load_verify_locations(cafile=str(self.folder / CA))  # only the suite's root vouches for clients
        if not self.reload():
            raise SystemExit(f"turnstile: no usable certificate in {self.folder} ({CERT}, {KEY}). See tls_cert_dir in settings/examples/weightroom.toml.")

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
                print(f"turnstile: loaded the renewed certificate from {self.folder}", flush=True)


def checked(protocol: type, allowed: frozenset[str], required: bool) -> type:
    """The HTTP protocol class, closing a connection whose client certificate is not admitted.

    asyncio hands a TLS connection to the protocol only after the handshake, so the peer
    certificate is known here; a wrong one never reaches the app.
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
                allowed=(), required: bool = False, servers: list | None = None) -> None:
    """Run the plain listeners, and the TLS ones beside them once the app has started.

    The plain server owns the app's lifespan. Whichever server is told to stop, the other stops too.
    `servers`, when given, receives the uvicorn servers, so a caller can tell them to stop.
    """
    main = uvicorn.Server(uvicorn.Config(app, access_log=False))
    if servers is not None:
        servers.append(main)
    if not secure or certificate is None:
        await main.serve(sockets=plain)
        return
    config = uvicorn.Config(app, access_log=False, lifespan="off")
    config.load()
    config.ssl = certificate.context
    config.http_protocol_class = checked(config.http_protocol_class, frozenset(name.lower() for name in allowed), required)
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
        fresh.cancel()
        watch.cancel()
