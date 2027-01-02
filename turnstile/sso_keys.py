"""The issuer's signing keys, and how they take over from one another (galaxy-standards docs/sso-hardening-plan.md, step 2).

Three RSA keys are kept in `sso-signing-keys.json` in the keys folder, readable by its owner only:

- **next**: published already, so that apps know it before it signs anything;
- **current**: signs ID tokens;
- **previous**: signs nothing, and is published until the next rotation, so that what it signed still checks.

A rotation makes the next key current and the current one previous. A leaked key is different: `rotate(leaked=True)` drops the
current and previous keys at once. Nobody is signed out by either, since sessions and refresh tokens are not signed.

Each private key is encrypted with the key that encrypts authenticator seeds (`totp_key` from sops, suite_crypto), where there is
one. `sso-signing.pem` is the one key of earlier versions: it is taken over as the current key, and left in place until the first
rotation, so that `owg rollback` still finds it.
"""

from __future__ import annotations

import base64
import fcntl
import hashlib
import json
import os
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from loadcoach.suite_crypto import Keyring, open_value, totp_keyring

LABEL = "sso.signing_key"
STATES = ("next", "current", "previous")


def b64(data: bytes) -> str:
    """Base64url without padding, as JOSE writes it."""
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def unb64(text: str) -> bytes:
    """The bytes a base64url text without padding stands for."""
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class SigningKey:
    """One RSA key pair. RS256 is the one algorithm every OpenID Connect app supports."""

    def __init__(self, private: rsa.RSAPrivateKey, created: float) -> None:
        """Work out the key's id and its published form."""
        self.private, self.created = private, created
        public = private.public_key()
        der = public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        self.kid = b64(hashlib.sha256(der).digest())[:16]
        numbers = public.public_numbers()
        self.jwk = {
            "kty": "RSA",
            "use": "sig",
            "alg": "RS256",
            "kid": self.kid,
            "n": b64(numbers.n.to_bytes((numbers.n.bit_length() + 7) // 8, "big")),
            "e": b64(numbers.e.to_bytes((numbers.e.bit_length() + 7) // 8, "big")),
        }

    @classmethod
    def new(cls) -> SigningKey:
        """A fresh 3072-bit key."""
        return cls(rsa.generate_private_key(public_exponent=65537, key_size=3072), time.time())

    @classmethod
    def read(cls, pem: str, created: float) -> SigningKey:
        """A key from its private PEM."""
        private = serialization.load_pem_private_key(pem.encode(), password=None)
        if not isinstance(private, rsa.RSAPrivateKey):
            raise ValueError("The issuer's signing key is not an RSA key.")
        return cls(private, created)

    def pem(self) -> str:
        """The private key as PEM, for the file."""
        return self.private.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        ).decode()


class Signer:
    """The issuer's keys: one signs ID tokens, and all are published at the JWKS address."""

    def __init__(self, folder: Path, keyring: Keyring | None = None) -> None:
        """Load the keys, or make them the first time."""
        self.folder = Path(folder)
        self.file = self.folder / "sso-signing-keys.json"
        self.before = self.folder / "sso-signing.pem"
        self.keyring = keyring or totp_keyring()
        self.keys: dict[str, SigningKey] = {}
        self.seen: tuple[int, int] | None = None
        self.load()

    @contextmanager
    def locked(self) -> Iterator[None]:
        """One process at a time changes the file: the service and the command may both try."""
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        with open(self.folder / ".sso-signing-keys.lock", "w") as held:
            os.chmod(held.fileno(), 0o600)
            fcntl.flock(held, fcntl.LOCK_EX)
            yield

    def stamp(self) -> tuple[int, int] | None:
        """What tells one version of the file from another, or None while there is no file."""
        try:
            found = self.file.stat()
        except FileNotFoundError:
            return None
        return found.st_mtime_ns, found.st_ino

    def load(self) -> None:
        """Read the keys; the first time, take over the earlier version's key or make one."""
        if self.stamp() is None:
            with self.locked():
                if self.stamp() is None:
                    current = (
                        SigningKey.read(self.before.read_text(), self.before.stat().st_mtime) if self.before.exists() else SigningKey.new()
                    )
                    self.write({"current": current, "next": SigningKey.new()})
        stamp = self.stamp()
        told = json.loads(self.file.read_text())
        self.keys = {
            state: SigningKey.read(open_value(told[state]["key"], LABEL, self.keyring), told[state]["created"])
            for state in STATES
            if state in told
        }
        self.seen = stamp

    def write(self, keys: dict[str, SigningKey]) -> None:
        """Replace the file, each private key encrypted where there is a key for that."""
        from voice.telephone_keys import atomic_secret

        told: dict[str, Any] = {}
        for state, key in keys.items():
            pem = key.pem()
            told[state] = {
                "kid": key.kid,
                "created": key.created,
                "key": self.keyring.seal(pem, LABEL) if self.keyring else pem,
            }
        atomic_secret(self.file, json.dumps(told, indent=1))

    def fresh(self) -> Signer:
        """This signer, with the keys read again if another process changed them."""
        if self.stamp() != self.seen:
            self.load()
        return self

    def rotate(self, leaked: bool = False, older_than: float | None = None) -> str | None:
        """Let the next key sign. With `leaked`, the keys so far are dropped at once. Returns the new current key's id.

        `older_than` rotates only when the current key has signed for that many seconds, and otherwise returns None. It counts
        from when the key began to sign, which is when it was made for a first key, and when it took over for a later one.
        """
        with self.locked():
            self.load()
            current = self.keys["current"]
            if older_than is not None and time.time() - current.created < older_than:
                return None
            coming = self.keys.get("next") or SigningKey.new()
            coming.created = time.time()
            self.write({"current": coming, "next": SigningKey.new(), **({} if leaked else {"previous": current})})
            self.before.unlink(missing_ok=True)
            self.load()
            return coming.kid

    def jwks(self) -> dict[str, Any]:
        """The public keys an app checks ID tokens with."""
        return {"keys": [self.keys[state].jwk for state in ("current", "next", "previous") if state in self.keys]}

    def sign(self, claims: dict[str, Any]) -> str:
        """A compact JWT carrying these claims."""
        key = self.keys["current"]
        header = b64(json.dumps({"alg": "RS256", "typ": "JWT", "kid": key.kid}, separators=(",", ":")).encode())
        body = b64(json.dumps(claims, separators=(",", ":")).encode())
        signature = key.private.sign(f"{header}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
        return f"{header}.{body}.{b64(signature)}"

    def read(self, token: str) -> dict[str, Any]:
        """The claims of a JWT one of these keys signed. Raises ValueError for any other. Its expiry is not checked."""
        try:
            header, body, signature = token.split(".")
            kid = json.loads(unb64(header)).get("kid")
            key = next(key for key in self.keys.values() if key.kid == kid)
            key.private.public_key().verify(unb64(signature), f"{header}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
            claims = json.loads(unb64(body))
        except (ValueError, AttributeError, StopIteration, InvalidSignature):
            raise ValueError("Not a token of this issuer's.") from None
        if not isinstance(claims, dict):
            raise ValueError("Not a token of this issuer's.")
        return claims
