"""Certificates for compute nodes, issued by the control node (galaxy-standards decision 42).

A node makes its own key and asks here for a certificate named <node>.node.suite.internal,
signing the request with its machine key like everything else it sends. Only the certificate
request travels; the key never leaves the node. The suite's certificate authority stays on the
control node's host-only address: Turnstile signs with a provisioner of its own (owg-nodes) whose
policy allows only *.node.suite.internal names, through the `step` command.

A node asks on start, every hour when under 16 hours remain, and right after waking, so one that
slept past its certificate's 24 hours is renewed before work is routed to it.
"""

from __future__ import annotations

import asyncio
import re
import tempfile
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import ec, rsa

DOMAIN = "node.suite.internal"
PATH = "/turnstile/nodes/certificate"
NODE_NAME = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
MAX_CSR_BYTES = 8192


class Refused(ValueError):
    """A request this control node will not sign; the message says why."""


def name_for(node: str) -> str:
    """The certificate name of a node: jpk-main → jpk-main.node.suite.internal."""
    if not NODE_NAME.match(node or ""):
        raise Refused(f"Node name {node!r} cannot be a certificate name: use lower-case letters, digits and hyphens.")
    return f"{node}.{DOMAIN}"


def checked_request(pem: str, expected: str) -> x509.CertificateSigningRequest:
    """A certificate request that is well formed, signed by its own key, and asks for exactly `expected`."""
    if not isinstance(pem, str) or len(pem.encode()) > MAX_CSR_BYTES:
        raise Refused("Send one PEM certificate request.")
    try:
        csr = x509.load_pem_x509_csr(pem.encode())
    except ValueError:
        raise Refused("That is not a PEM certificate request.") from None
    if not csr.is_signature_valid:
        raise Refused("The certificate request is not signed by its own key.")
    key = csr.public_key()
    if isinstance(key, ec.EllipticCurvePublicKey):
        if key.curve.name not in ("secp256r1", "secp384r1"):
            raise Refused("Use a P-256 or P-384 key.")
    elif isinstance(key, rsa.RSAPublicKey):
        if key.key_size < 2048:
            raise Refused("Use an RSA key of at least 2048 bits.")
    else:
        raise Refused("Use an EC (P-256) or RSA key.")
    try:
        names = csr.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName)
    except x509.ExtensionNotFound:
        names = []
    common = [one.value for one in csr.subject.get_attributes_for_oid(x509.oid.NameOID.COMMON_NAME)]
    if names != [expected] or any(one != expected for one in common):
        raise Refused(f"The request must name {expected} and nothing else.")
    return csr


class Signer:
    """Signs node certificate requests with the owg-nodes provisioner, through the `step` command."""

    def __init__(self, password_file: str, provisioner: str = "owg-nodes", ca_url: str = "https://ca.suite.internal:9000",
                 root: str = "", step: str = "step", lifetime: str = "24h") -> None:
        """`root` is the suite root certificate file; `password_file` the provisioner's password, readable only by this service."""
        self.password_file, self.provisioner, self.ca_url = password_file, provisioner, ca_url
        self.root, self.step, self.lifetime = root, step, lifetime

    @property
    def ready(self) -> bool:
        """Whether this control node can sign at all."""
        return bool(self.password_file and Path(self.password_file).is_file() and self.root and Path(self.root).is_file())

    def root_pem(self) -> str:
        """The suite root certificate, which the node trusts for every suite connection."""
        return Path(self.root).read_text()

    async def sign(self, csr_pem: str) -> str:
        """The signed certificate chain (leaf, then intermediate) for an already checked request."""
        with tempfile.TemporaryDirectory(prefix="owg-node-csr-") as folder:
            request, certificate = Path(folder) / "node.csr", Path(folder) / "node.crt"
            request.write_text(csr_pem)
            process = await asyncio.create_subprocess_exec(
                self.step, "ca", "sign", str(request), str(certificate), "--provisioner", self.provisioner,
                "--provisioner-password-file", self.password_file, "--ca-url", self.ca_url, "--root", self.root,
                "--not-after", self.lifetime, "--force",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
            try:
                _, said = await asyncio.wait_for(process.communicate(), timeout=30)
            except TimeoutError:
                process.kill()
                raise OSError("the certificate authority did not answer within 30 seconds") from None
            if process.returncode != 0 or not certificate.is_file():
                raise OSError("the certificate authority refused: " + said.decode(errors="replace").strip()[-300:])
            return certificate.read_text()


def routes(signer: Signer, from_compute, to_compute, log, error) -> list:
    """`POST /turnstile/nodes/certificate`, for configured nodes only, each for its own name."""
    from starlette.requests import Request
    from starlette.responses import JSONResponse
    from starlette.routing import Route

    async def issue(request: Request):
        """Sign the node's own certificate request, or say why not."""
        body = await request.body()
        if len(body) > MAX_CSR_BYTES * 2 or not from_compute(request, body):
            return error(403, "Not authorized.")
        node = request.state.machine
        if not signer.ready:
            return to_compute(request, error(503, "This control node does not issue node certificates: node_ca_password_file is not set."))
        try:
            import json
            pem = json.loads(body).get("csr")
            expected = name_for(node)
            checked_request(pem, expected)
            chain = await signer.sign(pem)
        except Refused as why:
            log.add("node", "certificate-refused", node, "", why=str(why))
            return to_compute(request, error(400, str(why)))
        except (ValueError, AttributeError):
            return to_compute(request, error(400, 'Send {"csr": "<PEM certificate request>"}.'))
        except OSError as problem:
            log.add("node", "certificate-failed", node, "", why=str(problem)[:300])
            return to_compute(request, error(502, "The certificate authority could not sign the request. Try again shortly."))
        leaf = x509.load_pem_x509_certificate(chain.encode())
        log.add("node", "certificate-issued", node, "", name=expected, serial=format(leaf.serial_number, "x"),
                not_after=leaf.not_valid_after_utc.strftime("%Y-%m-%dT%H:%M:%SZ"))
        return to_compute(request, JSONResponse({"certificate": chain, "ca": signer.root_pem(), "name": expected,
                                                 "not_after": leaf.not_valid_after_utc.strftime("%Y-%m-%dT%H:%M:%SZ")}))

    return [Route(PATH, issue, methods=["POST"])]
