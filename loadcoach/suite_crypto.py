"""Fields encrypted in their column, in the suite's way (galaxy-standards docs/data.md, DATA-004).

S3 values (today: authenticator seeds, `users.totp`) are kept as `enc1:<key id>:<base64url(nonce|ciphertext)>`,
AES-256-GCM with a 32-byte key read from a secret file. The key id, the first 12 hex digits of the key's
SHA-256, is stored with each value, so a key can be rotated: values sealed with the previous key still open
while it is kept, and are sealed again with the current one. The field's label and the key id are bound in as
associated data, so a value cannot be moved to another field unnoticed. A value without the prefix is plain
text from before encryption, and opens as itself until it is sealed.

backend-common's `crypto` module, which the standard names, does not exist yet; keep this format when it does.

The keys are deploy-time secrets from sops (suite-secrets): `totp_key`, and during rotation `totp_key_previous`,
in /srv/suite/secrets/openweightgym/ (`suite_settings.SECRETS_DIR`). Each file holds the key as base64.
`OWG_TOTP_KEY_FILE` names another current key file (tests; an installation without sops). Without a key file,
seeds stay plain text, as before.
"""

from __future__ import annotations

import base64
import hashlib
import os
import secrets
from pathlib import Path

PREFIX = "enc1:"


class SealedWithoutKey(ValueError):
    """An encrypted value, and no key here that opens it."""


def key_id(key: bytes) -> str:
    """The id stored with each value sealed with this key."""
    return hashlib.sha256(key).hexdigest()[:12]


def read_key(path: Path) -> bytes:
    """A key file's 32-byte key (base64, surrounding space ignored)."""
    key = base64.b64decode(path.read_text(encoding="ascii").strip(), validate=True)
    if len(key) != 32:
        raise ValueError(f"{path}: a field key is 32 bytes, written as base64")
    return key


def new_key() -> str:
    """A fresh key, as a key file holds it."""
    return base64.b64encode(secrets.token_bytes(32)).decode()


class Keyring:
    """The current key, which seals, and older ones, which only open."""

    def __init__(self, current: bytes, *previous: bytes) -> None:
        """Keep the keys by id; the first is the one that seals."""
        self.current = key_id(current)
        self.keys = {key_id(key): key for key in (current, *previous)}

    @classmethod
    def from_files(cls, current: Path, *previous: Path) -> Keyring | None:
        """The keys in these files; None when the current one is missing. A missing previous key is skipped."""
        if not current.is_file():
            return None
        return cls(read_key(current), *(read_key(path) for path in previous if path.is_file()))

    def seal(self, text: str, label: str) -> str:
        """`text` encrypted with the current key, for the field `label`."""
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM

        nonce = secrets.token_bytes(12)
        sealed = AESGCM(self.keys[self.current]).encrypt(nonce, text.encode(), f"{label}|{self.current}".encode())
        return f"{PREFIX}{self.current}:{base64.urlsafe_b64encode(nonce + sealed).decode().rstrip('=')}"

    def open(self, value: str, label: str) -> str:
        """The text a value holds; plain text from before encryption is returned as it is."""
        return open_value(value, label, self)

    def current_seal(self, value: str) -> bool:
        """Whether a value is already sealed with the current key."""
        return value.startswith(f"{PREFIX}{self.current}:")


def open_value(value: str, label: str, keyring: Keyring | None) -> str:
    """The text a stored value holds, with or without a keyring; SealedWithoutKey if it cannot be opened here."""
    if not value.startswith(PREFIX):
        return value
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    kid, _, body = value[len(PREFIX) :].partition(":")
    key = keyring.keys.get(kid) if keyring else None
    if key is None:
        raise SealedWithoutKey(f"{label} is encrypted with key {kid}, which this program does not have")
    raw = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
    try:
        return AESGCM(key).decrypt(raw[:12], raw[12:], f"{label}|{kid}".encode()).decode()
    except InvalidTag:
        raise SealedWithoutKey(f"{label} does not open with key {kid}: altered, or another field's") from None


def totp_keyring() -> Keyring | None:
    """The keys for authenticator seeds: OWG_TOTP_KEY_FILE, or the sops-deployed `totp_key` (and `totp_key_previous`)."""
    from loadcoach.suite_settings import SECRETS_DIR

    named = os.environ.get("OWG_TOTP_KEY_FILE")
    current = Path(named) if named else SECRETS_DIR / "totp_key"
    return Keyring.from_files(current, current.with_name(current.name + "_previous"))
