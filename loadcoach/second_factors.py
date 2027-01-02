"""What an account may prove itself with besides its password: passkeys and recovery codes, as they are kept.

The accounts store keeps them (users.py). A passkey is a public key, of no use to anyone who reads it. A recovery code is
long and random, as an API key is, so one fast hash of it is enough; it works once. The passkey protocol itself is in
turnstile/passkeys.py, and authenticator apps are in users.py.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
import time
from typing import Any

from db.connection import Connection

RECOVERY_CODES = 10


def tidy(code: str) -> str:
    """A recovery code as it is hashed: without the dashes, spaces and capitals of how it is shown or typed."""
    return "".join(code.split()).replace("-", "").lower()


def is_recovery(code: str) -> bool:
    """Whether what was typed as a code is a recovery code, and not an authenticator's six digits."""
    return len(tidy(code)) == 16


class SecondFactors:
    """The passkeys and recovery codes in one accounts store. An account is named by its identity, which a rename keeps."""

    def __init__(self, db: Connection) -> None:
        """Use the accounts store's open connection."""
        self.db = db

    @staticmethod
    def digest(account: str, code: str) -> str:
        """The stored form of a recovery code: it works for one account only."""
        return hashlib.sha256(f"recovery:{account}:{tidy(code)}".encode()).hexdigest()

    def new_recovery_codes(self, account: str) -> list[str]:
        """Ten new codes, in place of any before them. They are shown this once."""
        codes = []
        for _ in range(RECOVERY_CODES):
            text = base64.b32encode(secrets.token_bytes(10)).decode().lower()
            codes.append("-".join(text[at : at + 4] for at in range(0, 16, 4)))
        with self.db:
            self.db.execute("DELETE FROM recovery_codes WHERE account = ?", (account,))
            for code in codes:
                self.db.execute("INSERT INTO recovery_codes (hash, account) VALUES (?, ?)", (self.digest(account, code), account))
        return codes

    def recovery_codes_left(self, account: str) -> int:
        """How many codes still work."""
        return int(self.db.execute("SELECT COUNT(*) FROM recovery_codes WHERE account = ?", (account,)).fetchone()[0])

    def holds(self, account: str, code: str) -> bool:
        """Whether this recovery code still works, without using it up."""
        return self.db.execute("SELECT 1 FROM recovery_codes WHERE hash = ?", (self.digest(account, code),)).fetchone() is not None

    def use(self, account: str, code: str) -> bool:
        """Use a recovery code up. False if it did not work, or another sign-in was first."""
        with self.db:
            return bool(self.db.execute("DELETE FROM recovery_codes WHERE hash = ?", (self.digest(account, code),)).rowcount)

    def passkeys(self, account: str, domain: str | None = None) -> list[dict[str, Any]]:
        """An account's passkeys, or only those that work on one domain."""
        rows = self.db.execute(
            "SELECT id, domain, name, created, last_used FROM passkeys WHERE account = ? ORDER BY created", (account,)
        ).fetchall()
        found = [dict(zip(("id", "domain", "name", "created", "last_used"), row, strict=True)) for row in rows]
        return [one for one in found if domain is None or one["domain"] == domain]

    def passkey(self, identifier: str) -> dict[str, Any] | None:
        """One passkey with what its answers are checked with."""
        row = self.db.execute("SELECT id, account, domain, public_key, counter, name FROM passkeys WHERE id = ?", (identifier,)).fetchone()
        return dict(zip(("id", "account", "domain", "public_key", "counter", "name"), row, strict=True)) if row else None

    def add_passkey(self, account: str, identifier: str, domain: str, public_key: str, counter: int, name: str) -> None:
        """Keep a new passkey."""
        with self.db:
            self.db.execute(
                "INSERT INTO passkeys (id, account, domain, public_key, counter, name, created) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (identifier, account, domain, public_key, counter, name, time.time()),
            )

    def used_passkey(self, identifier: str, before: int, counter: int) -> bool:
        """Record a use. False if the passkey is gone or was used in the meantime."""
        with self.db:
            return bool(
                self.db.execute(
                    "UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ? AND counter = ?",
                    (counter, time.time(), identifier, before),
                ).rowcount
            )

    def remove_passkey(self, account: str, identifier: str) -> bool:
        """Forget one of an account's passkeys. False if it has no such passkey."""
        with self.db:
            return bool(self.db.execute("DELETE FROM passkeys WHERE id = ? AND account = ?", (identifier, account)).rowcount)

    def forget(self, account: str) -> None:
        """Forget every passkey and recovery code of an account, inside the caller's transaction."""
        self.db.execute("DELETE FROM passkeys WHERE account = ?", (account,))
        self.db.execute("DELETE FROM recovery_codes WHERE account = ?", (account,))

    # ---- challenges given out ---------------------------------------------------------------

    def expect(self, challenge: bytes, purpose: str, seconds: int) -> None:
        """Remember a challenge until it is answered or runs out."""
        with self.db:
            self.db.execute("DELETE FROM passkey_requests WHERE expires <= ?", (time.time(),))
            self.db.execute(
                "INSERT INTO passkey_requests (hash, purpose, expires) VALUES (?, ?, ?)",
                (hashlib.sha256(challenge).hexdigest(), purpose, time.time() + seconds),
            )

    def answered(self, challenge: bytes, purpose: str) -> bool:
        """Whether this challenge was given out for this purpose and is not answered yet. It works once."""
        with self.db:
            return bool(
                self.db.execute(
                    "DELETE FROM passkey_requests WHERE hash = ? AND purpose = ? AND expires > ?",
                    (hashlib.sha256(challenge).hexdigest(), purpose, time.time()),
                ).rowcount
            )
