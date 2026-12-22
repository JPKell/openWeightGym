"""This compute node's own TLS certificate, from the control node (galaxy-standards decision 42).

The node makes its key once and keeps it (key.pem, 0600). When there is no certificate, when it
has under 16 hours left, or when it has expired while the machine slept, the node sends a
certificate request for <node>.node.suite.internal to the control node, signed with the machine
key, and writes what comes back. LoadCoach's and Spotter's TLS listeners and the node's own calls
to the control node read the files again within a minute.

The request goes over TLS checked against the suite root (ca.pem, put on the node once), without
a client certificate, so an expired one never stands in the way. The answer must carry the
control node's proof for this request's nonce, as every answer to the node does.
"""

from __future__ import annotations

import asyncio
import datetime
import json
import os
import secrets
import time
from pathlib import Path

import httpx
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from loadcoach import suite_log, tls
from loadcoach.statement import HEADER, PROOF, make, proof, read_key

PATH = "/turnstile/nodes/certificate"
DOMAIN = "node.suite.internal"
RENEW_BEFORE = datetime.timedelta(hours=16)  # as ops/step-ca/renew.sh does for every suite certificate
LOOK_EVERY = 30.0  # seconds between looks; a wake from sleep is noticed by the wall clock jumping


def write_atomically(path: Path, data: bytes, mode: int) -> None:
    """Replace `path` in one step, so a reader never sees half a file."""
    temporary = path.with_name(path.name + ".new")
    with open(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode), "wb") as out:
        out.write(data)
    os.replace(temporary, path)


class NodeCertificate:
    """Keeps <folder>/cert.pem valid for <machine_name>.node.suite.internal."""

    def __init__(self, folder: str | Path, front: str, key_file: str, machine_name: str, front_name: str = "turnstile.suite.internal",
                 client: httpx.AsyncClient | None = None, now=lambda: datetime.datetime.now(datetime.timezone.utc)) -> None:
        """`front` is Turnstile's https URL; `front_name` the name its certificate must carry."""
        self.folder, self.front, self.key_file = Path(folder), front.rstrip("/"), key_file
        self.machine_name, self.front_name, self.client, self.now = machine_name, front_name, client, now
        self.name = f"{machine_name}.{DOMAIN}"
        self.failures = 0

    @property
    def cert(self) -> Path:
        """The certificate file the listeners and clients read."""
        return self.folder / tls.CERT

    def due(self) -> bool:
        """Whether to ask for a certificate now: none, unreadable, another name, or under 16 hours left."""
        ends = tls.not_after(self.cert)
        if ends is None or ends - self.now() < RENEW_BEFORE:
            return True
        try:
            names = x509.load_pem_x509_certificate(self.cert.read_bytes()).extensions.get_extension_for_class(
                x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName)
        except (OSError, ValueError, x509.ExtensionNotFound):
            return True
        return names != [self.name]

    def key(self) -> ec.EllipticCurvePrivateKey:
        """The node's private key, made once and kept here only."""
        path = self.folder / tls.KEY
        if path.is_file():
            return serialization.load_pem_private_key(path.read_bytes(), password=None)
        self.folder.mkdir(parents=True, exist_ok=True)
        os.chmod(self.folder, 0o700)
        made = ec.generate_private_key(ec.SECP256R1())
        write_atomically(path, made.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                  serialization.NoEncryption()), 0o600)
        return made

    def request(self) -> str:
        """A certificate request for this node's name, signed with its key."""
        csr = (x509.CertificateSigningRequestBuilder()
               .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, self.name)]))
               .add_extension(x509.SubjectAlternativeName([x509.DNSName(self.name)]), critical=False)
               .sign(self.key(), hashes.SHA256()))
        return csr.public_bytes(serialization.Encoding.PEM).decode()

    def bare_client(self) -> httpx.AsyncClient:
        """TLS checked against the suite root and the control node's name, presenting no certificate."""
        if self.client is not None:
            return self.client
        context = tls.ClientIdentity(self.folder).bare()
        return httpx.AsyncClient(timeout=httpx.Timeout(30, connect=5),
                                 transport=tls.NamedTransport(lambda host: self.front_name, context=context))

    async def renew(self) -> bool:
        """Ask the control node for a certificate and write it. False, with the reason printed, if that did not work."""
        body = json.dumps({"csr": self.request()}).encode()
        key = read_key(self.key_file)
        said, nonce = make(key, "POST", PATH, body, machine=self.machine_name)
        client = self.bare_client()
        try:
            answer = await client.post(self.front + PATH, content=body, headers={HEADER: said, "content-type": "application/json"})
        except httpx.HTTPError as problem:
            suite_log.emit("node_certificate.request_failed", f"could not ask the control node for a certificate: {type(problem).__name__}: {problem}", "warning")
            return False
        finally:
            if client is not self.client:
                await client.aclose()
        if not secrets.compare_digest(answer.headers.get(PROOF, ""), proof(key, nonce)):
            suite_log.emit("node_certificate.answer_unproven", f"the certificate answer ({answer.status_code}) did not come from the control node; ignored", "warning")
            return False
        if answer.status_code != 200:
            suite_log.emit("node_certificate.refused", f"the control node did not issue a certificate ({answer.status_code}): {answer.text[:300]}", "warning")
            return False
        given = answer.json()
        chain, root = given.get("certificate", ""), given.get("ca", "")
        leaf = x509.load_pem_x509_certificate(chain.encode())
        names = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName)
        if names != [self.name] or leaf.public_key().public_numbers() != self.key().public_key().public_numbers():
            suite_log.emit("node_certificate.mismatch", "the certificate from the control node is not for this node's name and key; ignored", "warning")
            return False
        ca = self.folder / tls.CA
        if root and not ca.is_file():
            write_atomically(ca, root.encode(), 0o644)
        elif root and ca.read_text().strip() != root.strip():
            suite_log.emit("node_certificate.root_differs", "the control node sent a different suite root than ca.pem holds; kept ca.pem. Replace it by hand if the root changed.", "warning")
        write_atomically(self.cert, chain.encode(), 0o644)
        suite_log.emit("node_certificate.renewed", f"new certificate for {self.name}, valid until {leaf.not_valid_after_utc:%Y-%m-%d %H:%M}Z")
        return True

    async def keep_valid(self, every: float = LOOK_EVERY) -> None:
        """Renew when due for as long as LoadCoach runs; after a failure, try again sooner, up to every few minutes."""
        while True:
            if self.due():
                self.failures = 0 if await self.renew() else self.failures + 1
            wall = time.time()
            await asyncio.sleep(min(every * (2 ** min(self.failures, 3)), 300) if self.failures else every)
            if time.time() - wall > every * 3:
                suite_log.emit("node_certificate.clock_jump", "the clock jumped (woke from sleep?); checking the certificate now")
