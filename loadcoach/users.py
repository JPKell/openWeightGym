"""Who someone is: users, their keys and passwords, and signing in.

What a user may do is their group's to say, with what the account has of its own on top. That
is in groups.py. Users live in the configured accounts store: a user is a name, a group, an on/off
switch, one or more API keys, and optionally a password. Only hashes of keys and passwords are
stored. Groups share that store; the common database layer supports SQLite and PostgreSQL.

The users are kept on the control node, where turnstile checks every key (turnstile/accounts.py).
A person signs in with a name and a password, and gets a session key: an ordinary API key that
ends after some hours. weightroom shows the form and passes on what was typed, to turnstile, which
checks it. Compute keeps no users: it is told who is asking in a signed statement (statement.py).

With a group's `second_step` on, signing in also needs a six-digit code from an authenticator
app. The code is worked out from a secret kept here and in the app, and the time.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import hashlib
import hmac
import json
import math
import secrets
import struct
import threading
import time
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime
from functools import cache
from pathlib import Path

from db import DatabaseSource, database, local_path, migrate
from db.schemas import USERS

from loadcoach.suite_crypto import PREFIX, SealedWithoutKey, open_value, totp_keyring
from loadcoach.groups import EVERYTHING, NAME, NOTHING, Group, Groups, adjusted, check_own, limited
from loadcoach.second_factors import SecondFactors, is_recovery
from loadcoach.preferences import DEFAULTS as CHOICES, validate as validate_choices

# What a person may choose for themselves, and what each is until they choose. These are about
# how things are shown to them, never about what they may do.


@dataclass(frozen=True)
class User:
    """Authenticated account identity, effective group and optional session attribution."""
    name: str
    group_name: str
    group: Group
    until: float | None = None  # when the key they came with ends; None for a key that does not end
    via: str | None = None  # the app this session was made through, if it was. It can do no more than that app
    identity: str | None = None  # the account's id, which stays the same when it is renamed
    key_identity: str | None = None  # opaque attribution id; never the key or its stored verifier
    session: bool = False  # an expiring API key is distinct from a browser/app sign-in

    def can(self, ability: str) -> bool:
        """Return whether the account's effective group grants this ability."""
        return ability in self.group.can


# Who a caller is when no user has been added yet: everything is allowed, as before users existed.
ANONYMOUS = User("anonymous", "", EVERYTHING)
# Who the `loadcoach` command is when it talks to a running LoadCoach on this machine.
COMMAND_LINE = User("command-line", "", EVERYTHING)


def hash_key(key: str) -> str:
    """API keys are long and random, so one fast hash is enough to store them safely."""
    return hashlib.sha256(key.encode()).hexdigest()


def key_identity(verifier: str) -> str:
    """Public stable attribution id derived from an already hashed random key."""
    return hashlib.sha256(('suite-key-attribution:' + verifier).encode()).hexdigest()


# Argon2id with 64 MiB, 3 passes and 1 lane: what the suite's sign-on plan chose (docs/sso-hardening-plan.md, decision 35).
ARGON2 = {"memory_cost": 64 * 1024, "iterations": 3, "lanes": 1}
EARLIER = "scrypt$"  # how a hash made before Argon2id begins
_hashing = threading.BoundedSemaphore(4)  # each takes 64 MiB, so a burst of sign-ins waits its turn instead of filling memory


def hash_password(password: str) -> str:
    """Passwords are short and guessable, so they get a deliberately slow, salted hash that also needs memory."""
    from cryptography.hazmat.primitives.kdf.argon2 import Argon2id  # here, since a plugin's runtime has this module without the library

    with _hashing:
        return Argon2id(salt=secrets.token_bytes(16), length=32, **ARGON2).derive_phc_encoded(password.encode())


def check_password(stored: str, password: str) -> bool:
    """True if `password` matches a hash made by hash_password, or by the scrypt one before it. For the control node to use."""
    from cryptography.exceptions import InvalidKey
    from cryptography.hazmat.primitives.kdf.argon2 import Argon2id

    with _hashing:
        if not stored.startswith(EARLIER):
            try:
                Argon2id.verify_phc_encoded(password.encode(), stored)
            except (InvalidKey, ValueError):
                return False
            return True
        try:
            _, log_n, r, p, salt, digest = stored.split("$")
            again = hashlib.scrypt(
                password.encode(), salt=bytes.fromhex(salt), n=2 ** int(log_n), r=int(r), p=int(p), maxmem=2**26, dklen=32
            )
        except ValueError:
            return False
        return secrets.compare_digest(again.hex(), digest)


@cache
def nobody() -> str:
    """What a wrong name is checked against, so that it takes as long to refuse as a wrong password does."""
    return hash_password(secrets.token_urlsafe(16))


from loadcoach.setting_catalog import default_for
TRIES = default_for('turnstile', 'sign_in_max_failures')
LOCKED_FOR = default_for('turnstile', 'sign_in_lockout_minutes') * 60


def code_at(secret: str, step: int) -> str:
    """The six digits an authenticator app shows for this secret during one 30-second step.

    This is the standard everyone's app follows (RFC 6238): a keyed hash of the step number,
    and six digits picked out of it.
    """
    digest = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    start = digest[-1] & 15
    return f"{(struct.unpack('>I', digest[start : start + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def step_of(secret: str, code: str, now: float) -> int | None:
    """Which 30-second step this code belongs to, or None if it is not right for now.

    The step before and the step after are accepted too, since clocks differ a little.
    """
    for step in (int(now // 30) + drift for drift in (0, -1, 1)):
        if hmac.compare_digest(code_at(secret, step), str(code)):
            return step
    return None


class SignInRefused(Exception):
    """A sign-in that did not succeed. `code` is a short name for why, for a program to act on."""

    def __init__(self, status: int, code: str, message: str, secret: str | None = None, retry_after: int = 0) -> None:
        """Initialize the failure message and its status metadata."""
        super().__init__(message)
        self.status, self.code, self.secret = status, code, secret
        self.retry_after = retry_after


def keep_private(source: DatabaseSource) -> None:
    """Make the database readable by its owner only. It holds key hashes and, for sensitive work, text."""
    path = local_path(source)
    if path is None:
        return
    for file in (path, Path(str(path) + "-wal"), Path(str(path) + "-shm")):  # SQLite keeps two working files beside it
        if file.exists():
            file.chmod(0o600)


TOTP = "users.totp"  # the label sealed seeds are bound to (suite_crypto)


class Users:
    """The users database. Every change is written at once and applies to the next request."""

    def __init__(self, path: DatabaseSource, groups: dict[str, Group]) -> None:
        """`groups` is the first set, from the configuration file. It is taken over once, if there are none yet."""
        source = database(path)
        self.db = source.connect(check_same_thread=False)
        keep_private(path)
        if source.engine == "sqlite":
            self.db.execute("PRAGMA foreign_keys = ON")
        migrate(source, self.db, "loadcoach.users", USERS)
        for (name,) in self.db.execute("SELECT name FROM users WHERE identity IS NULL"):
            self.db.execute("UPDATE users SET identity = ? WHERE name = ?", (secrets.token_hex(16), name))
        self.db.commit()
        self.groups = Groups(self.db, groups)
        self.used: dict[str, int] = {}  # name -> the step of the last code accepted, so none works twice
        self.policy_getter = None
        self.keyring = totp_keyring()  # authenticator seeds are encrypted when a key is deployed (suite_crypto)
        self.seal_seeds()
        from loadcoach.sign_in import FailureCounter
        self.failures = FailureCounter(self.db, self.security_setting)
        nobody()  # made now, so that the first wrong name is not slower than the rest
        self.factors = SecondFactors(self.db)  # passkeys and recovery codes
        self.passkey_domain: Callable[[], str | None] = lambda: None  # single sign-on says which; without it no passkey works

    def security_setting(self, name):
        """Read the current policy at use; standalone account stores use catalogue defaults."""
        from loadcoach.setting_catalog import default_for
        return self.policy_getter(name) if self.policy_getter else default_for('turnstile', name)

    def check_password_length(self, password):
        """Validate a new password against the live minimum-length policy."""
        minimum = self.security_setting('password_min_length')
        if not isinstance(password, str) or len(password) < minimum:
            raise ValueError(f'New passwords must contain at least {minimum} characters.')

    def any(self) -> bool:
        """Return whether the accounts store contains at least one user."""
        return self.db.execute("SELECT 1 FROM users LIMIT 1").fetchone() is not None

    def user(self, name: str, group_name: str, own: str | None = None, until: float | None = None, via: str | None = None) -> User | None:
        """A user with what they may do: their group, then what the account has of its own, then the app they came through.

        None if they came through an app that is no longer there. A session made through an app
        ends with the app.
        """
        # A group that no longer exists grants nothing.
        group = adjusted(self.groups.get(group_name, NOTHING), json.loads(own) if own else {})
        if via:
            app = self.by_name(via)
            if app is None:
                return None
            group = limited(group, app.group)
        return User(name, group_name, group, until, via, self.identity(name))

    def identity(self, name: str) -> str | None:
        """Immutable account ID for ownership of data stored on another machine."""
        row = self.db.execute("SELECT identity FROM users WHERE name = ?", (name,)).fetchone()
        return row[0] if row else None

    def by_key(self, key: str) -> User | None:
        """The enabled user this API key belongs to, if any. A session key that has ended belongs to nobody."""
        row = self.db.execute(
            "SELECT name, grp, own, expires, via, kind FROM users JOIN keys ON user = name"
            " WHERE hash = ? AND enabled <> 0 AND (expires IS NULL OR expires > ?)",
            (hash_key(key), time.time()),
        ).fetchone()
        if row and (user := self.user(*row[:5])):
            from dataclasses import replace
            if not self.session_active(hash_key(key), row[5]):
                return None
            return replace(user, key_identity=key_identity(hash_key(key)), session=row[5] == 'session')
        return None

    def session_active(self, verifier, kind):
        """Enforce idle expiry for direct authentication and signed tool delegations alike."""
        if kind != 'session':
            return True
        last = self.db.execute('SELECT last_seen FROM session_details WHERE key_hash=?', (verifier,)).fetchone()
        now, hours = time.time(), self.security_setting('session_idle_hours')
        if not last:
            # Legacy sign-ins have no activity record. Begin tracking at first use.
            with self.db:
                self.db.execute('INSERT INTO session_details(key_hash,agent,peer,last_seen) VALUES(?,?,?,?) '
                                'ON CONFLICT(key_hash) DO NOTHING', (verifier,'','',now))
            return True
        if hours and last and last[0] <= now-hours*3600:
            with self.db:
                self.db.execute("UPDATE keys SET expires=? WHERE hash=? AND kind='session'", (now,verifier))
            return False
        interval = min(60,hours*1800) if hours else 60
        if last and last[0] < now-interval:
            with self.db:
                self.db.execute('UPDATE session_details SET last_seen=? WHERE key_hash=? AND last_seen<?',
                                (now, verifier, now-interval))
        return True

    def by_identity(self, identity: str) -> User | None:
        """The enabled user whose account has this id, if any. The id stays the same when the account is renamed."""
        row = self.db.execute("SELECT name FROM users WHERE identity = ?", (identity,)).fetchone()
        return row and self.by_name(row[0])

    def record_access(self, address: str, key: str, user: User | None) -> tuple[str, str]:
        """Atomically count a verified peer's key attempt; retain known owners even after expiry."""
        from ipaddress import ip_address
        address = str(ip_address(address))
        owner = (user.identity or '', user.name) if user else self.db.execute(
            'SELECT u.identity,u.name FROM keys k JOIN users u ON u.name=k.user WHERE k.hash=?',
            (hash_key(key),)).fetchone()
        identity, name = owner or ('', '')
        now = time.time()
        with self.db:
            self.db.execute('INSERT INTO client_accesses(ip,owner_id,owner_name,first_at,last_at,accepted,failed) '
                            'VALUES(?,?,?,?,?,?,?) ON CONFLICT(ip,owner_id) DO UPDATE SET '
                            'owner_name=excluded.owner_name,'
                            'first_at=CASE WHEN client_accesses.first_at<excluded.first_at THEN client_accesses.first_at ELSE excluded.first_at END,'
                            'last_at=CASE WHEN client_accesses.last_at>excluded.last_at THEN client_accesses.last_at ELSE excluded.last_at END,'
                            'accepted=client_accesses.accepted+excluded.accepted,'
                            'failed=client_accesses.failed+excluded.failed',
                            (address, identity, name, now, now, int(user is not None), int(user is None)))
        return identity, name

    def client_accesses(self, identity: str | None = None, limit: int = 25) -> dict:
        """Return bounded access summaries and registered IP choices within the account scope."""
        where, values = (' WHERE c.owner_id=?', (identity,)) if identity is not None else ('', ())
        addresses = [row[0] for row in self.db.execute('SELECT DISTINCT c.ip FROM client_accesses c' + where + ' ORDER BY c.ip', values)]
        rows = self.db.execute('SELECT c.ip,c.owner_id,COALESCE(u.name,c.owner_name),c.first_at,c.last_at,c.accepted,c.failed '
                               'FROM client_accesses c LEFT JOIN users u ON u.identity=c.owner_id' +
                               where + ' ORDER BY c.last_at DESC,c.ip LIMIT ?', (*values, min(max(limit, 1), 100)))
        return {'ips': addresses, 'rows': [dict(zip(('ip', 'owner_id', 'user', 'first_at', 'last_at', 'accepted', 'failed'), row))
                                          for row in rows]}

    def by_name(self, name: str, also_disabled: bool = False) -> User | None:
        """The enabled user with this name, if any. With `also_disabled`, a disabled one too."""
        row = self.db.execute("SELECT name, grp, own FROM users WHERE name = ? AND (enabled <> 0 OR ? <> 0)", (name, also_disabled)).fetchone()
        return row and self.user(*row)

    def own(self, name: str) -> dict:
        """What one account may do that differs from its group. Empty if nothing."""
        row = self.db.execute("SELECT own FROM users WHERE name = ?", (name,)).fetchone()
        return json.loads(row[0]) if row and row[0] else {}

    def model_renamed(self, old: str, new: str) -> list[str]:
        """Follow a model's new name wherever a group or an account lists the models it may use. Returns what was changed."""
        renamed = lambda models: [new if model == old else model for model in models]  # noqa: E731
        followed = []
        for name in self.groups:
            section = self.groups.stored(name)
            if isinstance(section.get("models"), list) and old in section["models"]:
                self.groups.put(name, {**section, "models": renamed(section["models"])})
                followed.append(f"the group {name}")
        for name, kept in self.db.execute("SELECT name, own FROM users WHERE own IS NOT NULL").fetchall():
            own = json.loads(kept)
            if old in own.get("models", []):
                self.change(name, own={**own, "models": renamed(own["models"])})
                followed.append(name)
        return followed

    def members(self, group: str) -> list[str]:
        """Who is in a group."""
        return [name for (name,) in self.db.execute("SELECT name FROM users WHERE grp = ? ORDER BY name", (group,))]

    def move_members(self, source: str, target: str) -> list[str]:
        """Move everyone in one group to another, together, and return their names."""
        if target not in self.groups:
            raise ValueError(f"No group named {target!r}.")
        moved = self.members(source)
        with self.db:
            self.db.execute("UPDATE users SET grp = ? WHERE grp = ?", (target, source))
        return moved

    def choices(self, name: str) -> dict:
        """What a user has chosen for themselves, with the usual choice for anything they have not."""
        row = self.db.execute("SELECT choices FROM users WHERE name = ?", (name,)).fetchone()
        return {**CHOICES, **(json.loads(row[0]) if row and row[0] else {})}

    def choose(self, name: str, chosen: dict) -> None:
        """Keep a user's own choices. Only the ones in CHOICES, each of the kind it is there."""
        validate_choices(chosen)
        previous = self.choices(name)
        since = time.time() if any(key.startswith(('notify_','alert_')) and previous.get(key) != value for key,value in chosen.items()) else None
        with self.db:
            self.db.execute("UPDATE users SET choices = ?,notification_started=COALESCE(?,notification_started) WHERE name = ?",
                            (json.dumps({**previous,**chosen}),since,name))

    def email(self, name: str) -> str | None:
        """The email address an administrator entered for an account, if any. Single sign-on hands it to apps."""
        row = self.db.execute("SELECT email FROM users WHERE name = ?", (name,)).fetchone()
        return row[0] if row else None

    def password_hash(self, name: str) -> str | None:
        """The stored hash of a user's password, or None if they have none."""
        row = self.db.execute("SELECT password FROM users WHERE name = ?", (name,)).fetchone()
        return row and row[0]

    def exists(self, name: str) -> bool:
        """Return whether an account with this exact stored name exists."""
        return self.db.execute("SELECT 1 FROM users WHERE name = ?", (name,)).fetchone() is not None

    def check_name(self, name: str) -> None:
        """Reject invalid or occupied account names, for both creation and renaming."""
        if not NAME.fullmatch(name):
            raise ValueError(f"{name!r}: a user name is lowercase letters, digits, dot, dash or underscore, at most 64.")
        if self.exists(name):
            raise ValueError(f"There is already a user named {name!r}.")

    def check_new(self, name: str, group: str) -> None:
        """Raise ValueError, saying why, if `name` could not be added to `group`."""
        self.check_name(name)
        if group not in self.groups:
            raise ValueError(f"No group named {group!r}. Groups: {', '.join(self.groups) or 'none defined'}")

    def add(self, name: str, group: str) -> None:
        """Validate and create an account with a new immutable identity."""
        self.check_new(name, group)
        with self.db:
            self.db.execute("INSERT INTO users (name, grp, identity) VALUES (?, ?, ?)", (name, group, secrets.token_hex(16)))

    def rename(self, name: str, new: str) -> None:
        """Rename an account and its owned work together, preserving keys and settings.

        Names keep the same lowercase spelling rules as account creation. Historical log
        entries keep their original names: rewriting them would break their hash chain.
        """
        with self.db:
            # Take the write lock before checking either name, including across processes.
            self.db.execute("BEGIN IMMEDIATE")
            if not self.exists(name):
                raise ValueError(f"No user named {name!r}.")
            self.check_name(new)
            # Defer the existing keys foreign key until both ends have their new name.
            self.db.execute("PRAGMA defer_foreign_keys = ON" if self.db.engine == "sqlite" else "SET CONSTRAINTS ALL DEFERRED")
            self.db.execute("UPDATE users SET name = ? WHERE name = ?", (new, name))
            self.db.execute("UPDATE keys SET user = ? WHERE user = ?", (new, name))
            self.db.execute("UPDATE keys SET via = ? WHERE via = ?", (new, name))
            self.failures.renamed(name, new)
            tables = set(self.db.database.tables(self.db))
            for table in ("conversations", "answering", "files", "batches"):
                if table in tables:
                    self.db.execute(f"UPDATE {table} SET user = ? WHERE user = ?", (new, name))
        if name in self.used:
            self.used[new] = self.used.pop(name)

    def new_key(self, name: str, label: str = "", hours: float | None = None, via: str | None = None, *,
                days: int | None = None, connection=None) -> str:
        """Make a key for a user and return it. This is the only time it can be seen.

        With `hours` it is a session key, and stops working that long from now. `via` names the
        app it was made through, which it can then do no more than. An explicit connection
        leaves the commit to the caller that is also binding the key to an SSO grant.
        """
        kind = 'session' if hours is not None else 'api'
        expires = None
        if kind == 'session':
            if isinstance(hours, bool) or not isinstance(hours, int | float) or not math.isfinite(hours):
                raise ValueError('Session hours must be finite.')
            expires = time.time()+hours*3600
        else:
            maximum = self.security_setting('api_key_max_days')
            days = maximum if days is None else days
            if isinstance(days, bool) or not isinstance(days, int) or not 0 <= days <= 36500:
                raise ValueError('Key lifetime must be whole days from 0 to 36500; 0 means never.')
            if maximum and (not days or days > maximum):
                raise ValueError(f'New API keys must expire within {maximum} days.')
            if days:
                expires = time.time()+days*86400
        key = "lc_" + secrets.token_urlsafe(32)
        with nullcontext(connection) if connection is not None else self.db as db:
            db.execute(
                "INSERT INTO keys (hash, user, label, created, expires, via, kind) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (hash_key(key), name, label, datetime.now().isoformat(timespec="seconds"), expires, via, kind),
            )
            if kind == 'session':
                db.execute('INSERT INTO session_details(key_hash,agent,peer,last_seen) VALUES(?,?,?,?)',
                                (hash_key(key), '', '', time.time()))
        return key

    def note_session(self, key: str, agent: str, peer: str) -> None:
        """Retain bounded device metadata separately from the session verifier."""
        with self.db:
            self.db.execute('UPDATE session_details SET agent=?,peer=? WHERE key_hash=?',
                            (agent[:300], peer[:100], hash_key(key)))

    def sessions(self, name: str, current: str) -> list[dict]:
        """Only this owner's unexpired sign-ins, with opaque revocation identifiers."""
        rows = self.db.execute('SELECT k.hash,k.created,k.expires,k.via,d.agent,d.peer,d.last_seen '
                               'FROM keys k LEFT JOIN session_details d ON d.key_hash=k.hash '
                               "WHERE k.user=? AND k.kind='session' AND k.expires>? AND k.scope IS NULL "
                               "ORDER BY k.created DESC", (name, time.time()))
        return [dict(id=key_identity(verifier), created=created, expires=expires, via=via,
                     agent=agent or '', peer=peer or '', last_seen=seen,
                     current=secrets.compare_digest(verifier, hash_key(current)))
                for verifier, created, expires, via, agent, peer, seen in rows]

    def revoke_session(self, name: str, identifier: str, current: str) -> bool:
        """Revoke exactly one other owned sign-in, never a permanent API key."""
        for session in self.sessions(name, current):
            if session['id'] == identifier and not session['current']:
                with self.db:
                    for (verifier,) in self.db.execute("SELECT hash FROM keys WHERE user=? AND kind='session' AND expires>?",
                                                      (name, time.time())).fetchall():
                        if secrets.compare_digest(key_identity(verifier), identifier):
                            return self.db.execute("DELETE FROM keys WHERE hash=? AND user=? AND kind='session'",
                                                   (verifier, name)).rowcount > 0
        return False

    async def sign_in(self, name: str, password: str, code: str | None = None, new_password: str | None = None, via: str | None = None, *, address: str = 'unknown',
                      note: Callable[..., object] = lambda **changed: None) -> str:
        """Check who someone is and return a session key for them. Raises SignInRefused if it does not hold.

        `via` names the app that is signing them in, when one is. The session is then limited to
        what that app's own account may do.

        Any program on this machine may call this, which is why it lives here: LoadCoach today,
        and the helper that must still answer when LoadCoach does not.
        """
        name = name.lower()
        group, _ = await self.verify(name, password, code, new_password, address=address, note=note)
        return self.new_key(name, f"session via {via}" if via else "session", group.session_hours, via)

    async def verify(self, name: str, password: str, code: str | None = None, new_password: str | None = None, *, address: str = 'unknown',
                     note: Callable[..., object] = lambda **changed: None) -> tuple[Group, bool]:
        """Check who someone is, as sign_in does, without making a key: their group, and whether a code was given.

        `note` is told what the sign-in changed in the account, a password chosen or an authenticator set up, for the event log.
        Raises SignInRefused if it does not hold. Single sign-on starts its own session from this.
        """
        name = name.lower()  # one identity for lookup, failed attempts and authenticator replay checks
        now = time.time()
        def throttled(seconds):
            """Describe a refused sign-in with the caller's retry delay."""
            return SignInRefused(429, 'throttled', 'Too many sign-in failures from this address. Try again later.', retry_after=seconds)
        if remaining := self.failures.remaining(name,address,now):
            raise throttled(remaining)

        def wrong(status: int, code: str, message: str) -> SignInRefused:
            """Count one wrong try against this name, and lock it for a while after too many."""
            if remaining := self.failures.failed(name,address):
                return throttled(remaining)
            return SignInRefused(status, code, message)

        account_query = "SELECT grp, password, must_change, totp, identity, own FROM users WHERE name = ? AND enabled <> 0"
        with self.db:
            row = self.db.execute(account_query, (name,)).fetchone()
        stored = row[1] if row and row[1] else None
        # The slow hash runs on another thread, so that everyone else's requests are not held up by it.
        if not await asyncio.to_thread(check_password, stored or nobody(), password) or not stored:
            raise wrong(401, "wrong", "Wrong name or password.")
        # Hashing yields to account edits: a disabled, replaced or changed account must
        # authenticate again using its current credentials and second-step settings.
        now = time.time()
        with self.db:
            current_row = self.db.execute(account_query, (name,)).fetchone()
        if current_row != row:
            raise wrong(401, "wrong", "Wrong name or password.")
        if remaining := self.failures.remaining(name,address,now):
            raise throttled(remaining)
        group_name, _, must_change, stored, identity, own = row
        group = self.groups.get(group_name, NOTHING)

        # An authenticator someone set up is asked for whether or not their group or role requires one.
        asked = self.second_step_required(name, group_name, own) or bool(stored and not stored.startswith("pending:"))
        recovery = code if code is not None and is_recovery(code) else None
        step = None
        if asked and recovery is not None:
            if not self.factors.holds(identity, recovery):
                raise wrong(403, "code_wrong", "That recovery code is not right, or was already used.")
        elif asked:
            try:
                secret, pending = self.opened(stored)
            except SealedWithoutKey:
                raise SignInRefused(503, "second_step_unavailable",
                                    "Sign-in with an authenticator is unavailable here: its key is missing.") from None
            if not secret or pending:
                if self.has_passkey(identity):
                    raise SignInRefused(403, "passkey_required", "Sign in with your passkey, or enter one of your recovery codes.")
                # Not set up yet. The password was right, so hand over a secret for their app.
                # It counts as set up the first time a code made from it comes back.
                secret = secret or base64.b32encode(secrets.token_bytes(20)).decode()
                self.db.execute("UPDATE users SET totp = ? WHERE name = ?", (self.sealed(secret, pending=True), name))
                self.db.commit()
                if code is None or step_of(secret, code, now) is None:
                    message = "Add this secret to an authenticator app, then sign in again with the code it shows."
                    raise SignInRefused(403, "second_step_setup", message, secret)
                self.db.execute("UPDATE users SET totp = ? WHERE name = ?", (self.sealed(secret), name))
                self.db.commit()
                note(second_step="confirm")
            if code is None:
                raise SignInRefused(403, "code_required", "Enter the code from your authenticator app, or a recovery code.")
            step = step_of(secret, code, now)
            if step is None or step <= self.used.get(name, 0):  # wrong, or the same code a second time
                raise wrong(403, "code_wrong", "That code is not right. Wait for the next one and try again.")

        if must_change:  # the password is one somebody else chose, so it only serves to choose their own
            minimum = self.security_setting('password_min_length')
            if not isinstance(new_password, str) or len(new_password) < minimum or new_password == password:
                raise SignInRefused(403, "password_change", f"Choose a password of your own, at least {minimum} characters.")
            self.check_password_length(new_password)

        # Only now is the code used up, so that being asked to choose a password does not cost a code.
        if recovery is not None and asked:
            if not self.factors.use(identity, recovery):
                raise wrong(403, "code_wrong", "That recovery code is not right, or was already used.")
            note(recovery_code="used", recovery_codes_left=self.factors.recovery_codes_left(identity))
        elif step is not None:
            self.used[name] = step
        if must_change and new_password is not None:
            self.change(name, password=new_password)
            note(password=True)
        self.failures.succeeded(name,address)
        return group, asked

    def has_passkey(self, identity: str) -> bool:
        """Whether this account has a passkey that works on the sign-in page as it is set now."""
        domain = self.passkey_domain()
        return bool(domain and self.factors.passkeys(identity, domain))

    def second_step_required(self, name: str, group_name: str | None = None, own: str | None = None) -> bool:
        """Whether this account may not sign in with a password alone: its group says so, or it administers and the site says so."""
        if group_name is None:
            row = self.db.execute("SELECT grp, own FROM users WHERE name = ?", (name,)).fetchone()
            if row is None:
                return False
            group_name, own = row
        if self.groups.get(group_name, NOTHING).second_step:
            return True
        person = self.user(name, group_name, own) if self.security_setting("admin_second_step") else None
        return person is not None and any(one == "superuser" or one.startswith("manage-") for one in person.group.can)

    def sealed(self, secret: str, pending: bool = False) -> str:
        """An authenticator seed as it is stored: encrypted when there is a key, `pending:` before it is confirmed."""
        value = self.keyring.seal(secret, TOTP) if self.keyring else secret
        return "pending:" + value if pending else value

    def opened(self, stored: str | None) -> tuple[str, bool]:
        """A stored seed and whether it is still pending; SealedWithoutKey when it is encrypted and no key opens it."""
        if not stored:
            return "", False
        return open_value(stored.removeprefix("pending:"), TOTP, self.keyring), stored.startswith("pending:")

    def seal_seeds(self, plain: bool = False) -> int:
        """Seal every seed not yet sealed with the current key (plain text, or a previous key's); with `plain`,
        open them all instead, for a rollback to a version that reads plain seeds. Gives how many changed."""
        if not self.keyring:
            return 0
        changed = 0
        with self.db:
            for name, stored in self.db.execute("SELECT name, totp FROM users WHERE totp IS NOT NULL").fetchall():
                bare = stored.removeprefix("pending:")
                if not plain and self.keyring.current_seal(bare) or plain and not bare.startswith(PREFIX):
                    continue
                try:
                    secret, pending = self.opened(stored)
                except SealedWithoutKey as problem:  # its key is gone: the account sets up its authenticator again
                    logging.getLogger("owg.users").warning("authenticator seed of %s left as it is: %s", name, problem)
                    continue
                value = ("pending:" + secret if pending else secret) if plain else self.sealed(secret, pending)
                changed += self.db.execute("UPDATE users SET totp = ? WHERE name = ? AND totp = ?",
                                           (value, name, stored)).rowcount
        return changed

    def start_second_step(self, name: str) -> str:
        """Begin setting up one's own authenticator: a new secret, which counts once a code made from it is confirmed."""
        secret = base64.b32encode(secrets.token_bytes(20)).decode()
        row = self.db.execute("SELECT totp FROM users WHERE name = ?", (name,)).fetchone()
        if row and row[0] and not row[0].startswith("pending:"):
            raise ValueError("An authenticator is already set up. Remove it first to set up another.")
        with self.db:
            self.db.execute("UPDATE users SET totp = ? WHERE name = ?", (self.sealed(secret, pending=True), name))
        return secret

    def confirm_second_step(self, name: str, code: str) -> None:
        """Finish setting up an authenticator with a code it shows."""
        row = self.db.execute("SELECT totp FROM users WHERE name = ?", (name,)).fetchone()
        if not row or not row[0] or not row[0].startswith("pending:"):
            raise ValueError("Start setting up an authenticator first.")
        secret, _ = self.opened(row[0])
        step = step_of(secret, code, time.time())
        if step is None:
            raise ValueError("That code is not right. Wait for the next one and try again.")
        self.used[name] = step
        with self.db:
            self.db.execute("UPDATE users SET totp = ? WHERE name = ?", (self.sealed(secret), name))

    def remove_second_step(self, name: str) -> None:
        """Forget one's own authenticator, unless one's group requires it."""
        identity = self.identity(name) or ""
        others = self.has_passkey(identity)
        if not others and self.second_step_required(name):
            raise ValueError("Your account needs a second step. Add a passkey before removing your authenticator.")
        with self.db:
            self.db.execute("UPDATE users SET totp = NULL WHERE name = ?", (name,))
            if not others:
                self.factors.forget(identity)

    def remove_passkey(self, name: str, identifier: str) -> bool:
        """Forget one of one's own passkeys, unless it is the last second step of an account that needs one."""
        identity = self.identity(name) or ""
        row = self.db.execute("SELECT totp FROM users WHERE name = ?", (name,)).fetchone()
        authenticator = bool(row and row[0] and not row[0].startswith("pending:"))
        last = not authenticator and len(self.factors.passkeys(identity)) == 1
        if last and self.second_step_required(name):
            raise ValueError("Your account needs a second step. Add another passkey or an authenticator before removing this one.")
        return self.factors.remove_passkey(identity, identifier)

    def end_sessions(self, name: str, but: str | None = None) -> None:
        """End every sign-in of this user, except the session key `but` if one is given."""
        with self.db:
            self.db.execute(
                "DELETE FROM keys WHERE user = ? AND kind='session' AND hash != ?", (name, hash_key(but) if but else "")
            )

    def sign_out(self, key: str) -> bool:
        """End the sign-in this session key belongs to. False if it is not a session key."""
        with self.db:
            return self.db.execute("DELETE FROM keys WHERE hash = ? AND kind='session'", (hash_key(key),)).rowcount > 0

    def temporary_password(self, name: str) -> str:
        """Give a user a password that only serves to choose their own, and return it. Their sign-ins end."""
        import math
        password = secrets.token_urlsafe(max(9,math.ceil(self.security_setting('password_min_length')*3/4)))
        self.change(name, password=password, must_change=True)
        self.end_sessions(name)
        return password

    def retire_earlier_passwords(self) -> list[str]:
        """Make every account whose password is still on the earlier hash choose a new one, and give their names.

        Such a password serves once more, to choose the new one. Every sign-in of those accounts ends now, in the console and
        in every app, and so does what apps kept to act for them while they are away. API keys are not passwords and stay.
        An account is done once: it is marked, and its next password gets the present hash.
        """
        with self.db:
            found = self.db.execute("SELECT name, identity FROM users WHERE password LIKE ? AND must_change = 0", (EARLIER + "%",)).fetchall()
            shared = {"sso_sessions", "sso_refresh", "sso_codes", "sso_offline_grants"} <= set(self.db.database.tables(self.db))
            for name, identity in found:
                self.db.execute("UPDATE users SET must_change = ? WHERE name = ?", (True, name))
                self.db.execute("DELETE FROM keys WHERE user = ? AND kind='session'", (name,))
                if shared:
                    self.db.execute("DELETE FROM sso_refresh WHERE session IN (SELECT id FROM sso_sessions WHERE account=?) OR offline IN "
                                    "(SELECT id FROM sso_offline_grants WHERE account=?)", (identity, identity))
                    self.db.execute("DELETE FROM sso_codes WHERE session IN (SELECT id FROM sso_sessions WHERE account=?)", (identity,))
                    self.db.execute("DELETE FROM sso_sessions WHERE account=?", (identity,))
                    self.db.execute("DELETE FROM sso_offline_grants WHERE account=?", (identity,))
        return sorted(name for name, _ in found)

    def forget_sessions(self) -> None:
        """Remove session keys that have ended. They no longer work either way; this only tidies."""
        with self.db:
            self.db.execute("DELETE FROM keys WHERE kind='session' AND expires <= ?", (time.time(),))

    def remove_key(self, name: str, key_id: str) -> bool:
        """Remove the key whose hash starts with `key_id`. False if the user has no such key."""
        with self.db:
            for (verifier,) in self.db.execute("SELECT hash FROM keys WHERE user = ? AND hash LIKE ? || '%'", (name, key_id)).fetchall():
                self.db.execute("DELETE FROM spending_allowances WHERE scope='key' AND subject=?", (key_identity(verifier),))
            done = self.db.execute("DELETE FROM keys WHERE user = ? AND hash LIKE ? || '%'", (name, key_id))
        return done.rowcount > 0

    def change(
        self,
        name: str,
        group: str | None = None,
        enabled: bool | None = None,
        password: str | None = None,
        must_change: bool = False,
        second_step: bool | None = None,
        own: dict | None = None,
        email: str | None = None,
    ):
        """Change what is given. `must_change` marks the password as one the user must replace at
        their next sign-in. `second_step=False` forgets their authenticator, passkeys and recovery codes, to set up anew.
        `own` replaces what the account may do that differs from its group; empty takes it all away.
        `email` is the address single sign-on gives apps; empty forgets it."""
        if group is not None and group not in self.groups:
            raise ValueError(f"No group named {group!r}. Groups: {', '.join(self.groups) or 'none defined'}")
        if own is not None:
            check_own(own)
        if password is not None:
            self.check_password_length(password)
        if email is not None and email and (len(email) > 254 or email.count("@") != 1 or any(char.isspace() or ord(char) < 32 for char in email)):
            raise ValueError("Give an email address such as name@example.com, or leave it empty.")
        with self.db:
            if email is not None:
                self.db.execute("UPDATE users SET email = ? WHERE name = ?", (email or None, name))
            if own is not None:
                self.db.execute("UPDATE users SET own = ? WHERE name = ?", (json.dumps(own) if own else None, name))
            if group is not None:
                self.db.execute("UPDATE users SET grp = ? WHERE name = ?", (group, name))
            if enabled is not None:
                self.db.execute("UPDATE users SET enabled = ? WHERE name = ?", (enabled, name))
            if password is not None:
                self.db.execute(
                    "UPDATE users SET password = ?, must_change = ? WHERE name = ?", (hash_password(password), must_change, name)
                )
            if (password is not None or enabled is False) and "sso_offline_grants" in self.db.database.tables(self.db):
                identity = self.identity(name)
                self.db.execute("DELETE FROM sso_offline_grants WHERE account=? OR client_id IN "
                                "(SELECT client_id FROM sso_apps WHERE account=?)", (identity, identity))
            if second_step is False:
                self.db.execute("UPDATE users SET totp = NULL WHERE name = ?", (name,))
                self.factors.forget(self.identity(name) or "")

    def remove(self, name: str) -> None:
        """Delete the account and its account/key spending allowances."""
        with self.db:
            self.factors.forget(self.identity(name) or "")
            self.db.execute("DELETE FROM spending_allowances WHERE scope='user' AND subject=?", (self.identity(name),))
            for (verifier,) in self.db.execute('SELECT hash FROM keys WHERE user=?', (name,)).fetchall():
                self.db.execute("DELETE FROM spending_allowances WHERE scope='key' AND subject=?", (key_identity(verifier),))
            self.db.execute("DELETE FROM users WHERE name = ?", (name,))

    def memberships(self, only: str | None = None) -> dict[str, str]:
        """Current group names for historical usage whose records predate group snapshots."""
        rows = self.db.execute("SELECT name, grp FROM users" + (" WHERE name = ?" if only is not None else ""),
                               (only,) if only is not None else ())
        return dict(rows)

    def listing(self, only: str | None = None) -> list[dict]:
        """Every user with their keys, or just the one named `only`. No hashes, no keys."""
        keys: dict[str, list[dict]] = {}
        sessions: dict[str, int] = {}
        for user, key_hash, label, created, expires, kind in self.db.execute(
            "SELECT user, hash, label, created, expires, kind FROM keys WHERE (expires IS NULL OR expires > ?)"
            " AND scope IS NULL", (time.time(),)  # app tokens are listed with their sign-in or grant
        ):
            if kind == 'session':
                sessions[user] = sessions.get(user, 0) + 1  # sign-ins are counted, not listed one by one
            else:
                keys.setdefault(user, []).append({"id": key_hash[:8], "label": label, "created": created,
                                                 **({'expires':expires} if expires else {})})
        return [
            {
                "name": name,
                "group": group,
                "enabled": bool(enabled),
                "password": "temporary" if has and temporary else bool(has),
                "second_step": bool(secret and not secret.startswith("pending:")),
                "passkeys": passkeys,
                "sessions": sessions.get(name, 0),
                "keys": keys.get(name, []),
                "own": json.loads(own) if own else {},  # what the account has that differs from its group
                "can": sorted(self.user(name, group, own).group.can),  # and so, everything it may do
                "email": email or "",
            }
            for name, group, enabled, has, temporary, secret, own, email, passkeys in self.db.execute(
                "SELECT name, grp, enabled, password IS NOT NULL, must_change, totp, own, email,"
                " (SELECT COUNT(*) FROM passkeys WHERE account = users.identity) FROM users"
                " WHERE CAST(? AS TEXT) IS NULL OR name = ? ORDER BY name",
                (only, only),
            )
        ]
