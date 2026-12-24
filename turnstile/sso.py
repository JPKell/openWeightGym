"""Single sign-on: the control node as an OpenID Connect provider for the owner's web apps.

People sign in once, on the owner's own sign-in page or on the console, and every registered app
they are allowed into signs them in without asking again. Accounts, groups, passwords and second
steps stay here; apps never see a password.

How the pieces fit (the plan is docs/single-sign-on-plan.md):

- An app sends the browser to the issuer's `/oauth/authorize`. The issuer is weightroom on its
  own host name; it shows pages and keeps the shared sign-in cookie, and asks this module for
  every decision with its own `sign-in` key.
- With no shared sign-in yet, a single-use **challenge** is made. The browser goes to the sign-in
  page, whose backend sends what the person typed here (`challenge_sign_in`). `Users.verify`
  checks it exactly as a console sign-in is checked: throttling, the second step, a password that
  must change. The browser then comes back to the issuer, which **resumes** the request.
- The challenge is bound to the browser that started it (`flow`: a hash of a cookie only the
  issuer sets), so a challenge seen elsewhere cannot be resumed.
- The app exchanges a single-use code, with PKCE, for an access token, an ID token and a refresh
  token. The access token is an ordinary session key made through the app's own account, so
  every check keys already have applies to it, and `scope` limits what it may reach.
- Refresh tokens rotate. Using a spent one revokes its offline grant or ends its shared sign-in.

All state lives in the control node accounts store, beside the accounts it refers to.
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from db import migrate
from db.schemas import SSO

# What an app may ask for, and how a person is told about it on the consent page.
SCOPES = {
    "openid": "Know who you are",
    "profile": "See your account name",
    "email": "See your email address",
    "groups": "See which group you are in",
    "owg-models": "Use the models you may use, on your behalf",
    "owg-account": "Change your password and authenticator",
    "owg-console": "Use the console as yourself",  # the console's own client alone (phase 10)
    "offline_access": "Let this app act on your behalf after you sign out",
}
CHALLENGE_SECONDS = 600  # time to sign in on the sign-in page
CODE_SECONDS = 60  # an authorization code must be exchanged at once
TICKET_SECONDS = 30  # a hand-over between the console and the issuer
ID_TOKEN_SECONDS = 300
VIA = ("sign-in page", "console", "fallback")


def b64(data: bytes) -> str:
    """Base64url without padding, as JOSE writes it."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def digest(value: str) -> str:
    """The stored form of a random secret: one fast hash is enough for something this long."""
    return hashlib.sha256(value.encode()).hexdigest()


def same(stored: str | None, given: str | None) -> bool:
    """Compare a stored hash with a presented secret in constant time."""
    return bool(stored and given) and secrets.compare_digest(stored, digest(given))


class Refused(Exception):
    """A request single sign-on will not carry out.

    `error` is the OAuth error code an app is told. `to_app` is True when it may be sent back to
    the app's redirect address; otherwise the issuer shows it on its own page, because the
    address could not be trusted.
    """

    def __init__(self, error: str, message: str, status: int = 400, to_app: bool = False) -> None:
        """Keep the OAuth error code, the reason in words and the HTTP status."""
        super().__init__(message)
        self.error, self.status, self.to_app = error, status, to_app


@dataclass(frozen=True)
class App:
    """One registered app, as `sso_apps` keeps it."""

    client_id: str
    account: str  # the identity of the app's own account, which caps what its sessions may do
    title: str
    kind: str  # confidential (has a secret) or public (PKCE only)
    secret: str | None
    redirects: tuple[str, ...]
    logout_redirects: tuple[str, ...]
    trusted: bool
    sign_in_page: bool
    groups: tuple[str, ...]
    models: bool
    enabled: bool
    offline: bool
    home: str = ""  # where a launcher opens the app; empty when it has none
    added: tuple[str, ...] = ()  # identities of accounts that may use it although their group may not
    removed: tuple[str, ...] = ()  # identities of accounts that may not, although their group may
    icon: str = ""  # a picture's address for launchers; empty when it has none
    description: str = ""  # a line about the app for launchers
    everyone: bool = False  # the console's sign-in client: every account may sign in, as at the console's own form

    def admits(self, person) -> bool:
        """Whether a person may sign in to this app: their group may, unless taken away from them; or given to them alone."""
        if person is None:
            return False
        if self.everyone:
            return True
        identity = getattr(person, "identity", None)
        if identity in self.removed:
            return False
        return person.group_name in self.groups or identity in self.added

    def allows(self, scope: str) -> bool:
        """Whether this app may ever be given a scope."""
        if scope == "owg-models":
            return self.models
        if scope == "owg-account":
            return self.sign_in_page
        if scope == "owg-console":
            return self.client_id == CONSOLE
        if scope == "offline_access":
            return self.offline
        return scope in SCOPES


APP_COLUMNS = ("client_id,account,title,kind,secret,redirects,logout_redirects,trusted,sign_in_page,groups,models,enabled,offline,"
               "home,accounts_added,accounts_removed,icon,description")
# The console's client ID. In app lists it is the console's entry, which decides who is shown it. Since phase 10 it is
# also the console's own OAuth client (`console_client`), once the console's address is set and Weight Room has asked
# for its secret: any account may sign in through it, and its access tokens carry the `owg-console` scope, which
# reaches what the person's account may do, as a console session key does.
CONSOLE = "console"
DESCRIPTION_MAX = 200


def app_of(row) -> App:
    """An App from one `sso_apps` row."""
    (client_id, account, title, kind, secret, redirects, logout, trusted, page, groups, models, enabled, offline, home, added, removed,
     icon, description) = row
    return App(client_id, account, title, kind, secret, tuple(json.loads(redirects)), tuple(json.loads(logout)),
               bool(trusted), bool(page), tuple(json.loads(groups)), bool(models), bool(enabled), bool(offline),
               home or "", tuple(json.loads(added or "[]")), tuple(json.loads(removed or "[]")), icon or "", description or "")


def check_description(value) -> str:
    """A launcher's line about an app: plain text on one line, at most DESCRIPTION_MAX characters."""
    if not isinstance(value, str) or len(value.strip()) > DESCRIPTION_MAX or any(ord(char) < 32 for char in value):
        raise ValueError(f"Description: one line of at most {DESCRIPTION_MAX} characters.")
    return value.strip()


def check_address(value: str, what: str) -> str:
    """A redirect address an app may register: absolute, without a fragment, HTTPS unless on this machine."""
    if not isinstance(value, str) or len(value) > 2048 or any(ord(char) <= 32 for char in value):
        raise ValueError(f"{what}: give a full address.")
    try:
        parts = urlsplit(value)
        parts.port
    except ValueError:
        raise ValueError(f"{what}: {value!r} is not a valid address.") from None
    local = parts.hostname in ("localhost", "127.0.0.1", "::1")
    if parts.scheme not in ("https", "http") or not parts.hostname or parts.fragment or parts.username or parts.password:
        raise ValueError(f"{what}: {value!r} must be an absolute address without a fragment or credentials.")
    if parts.scheme == "http" and not local:
        raise ValueError(f"{what}: {value!r} must use HTTPS. Plain HTTP is accepted only for localhost while developing.")
    return value


def with_query(address: str, **values) -> str:
    """An address with these query values added to any it already has."""
    parts = urlsplit(address)
    query = parse_qsl(parts.query, keep_blank_values=True) + [(key, value) for key, value in values.items() if value is not None]
    return urlunsplit(parts._replace(query=urlencode(query)))


# ---- signing ----------------------------------------------------------------------------------


class Signer:
    """The issuer's RSA key: it signs ID tokens and is published at the JWKS address.

    Kept in the keys folder, readable by its owner only. RS256 is the one algorithm every
    OpenID Connect app supports.
    """

    def __init__(self, folder: Path) -> None:
        """Load the signing key, or make one the first time."""
        self.file = Path(folder) / "sso-signing.pem"
        if self.file.exists():
            self.key = serialization.load_pem_private_key(self.file.read_bytes(), password=None)
        else:
            self.key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
            from voice.telephone_keys import atomic_secret
            self.file.parent.mkdir(parents=True, exist_ok=True)
            atomic_secret(self.file, self.key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                            serialization.NoEncryption()).decode())
        public = self.key.public_key()
        der = public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        self.kid = b64(hashlib.sha256(der).digest())[:16]
        numbers = public.public_numbers()
        self.jwk = {"kty": "RSA", "use": "sig", "alg": "RS256", "kid": self.kid,
                    "n": b64(numbers.n.to_bytes((numbers.n.bit_length() + 7) // 8, "big")),
                    "e": b64(numbers.e.to_bytes((numbers.e.bit_length() + 7) // 8, "big"))}

    def jwks(self) -> dict:
        """The public keys an app checks ID tokens with."""
        return {"keys": [self.jwk]}

    def sign(self, claims: dict) -> str:
        """A compact JWT carrying these claims."""
        header = b64(json.dumps({"alg": "RS256", "typ": "JWT", "kid": self.kid}, separators=(",", ":")).encode())
        body = b64(json.dumps(claims, separators=(",", ":")).encode())
        signature = self.key.sign(f"{header}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
        return f"{header}.{body}.{b64(signature)}"


# ---- the provider -----------------------------------------------------------------------------


class SingleSignOn:
    """Registered apps, shared sign-ins and the tokens made from them."""

    def __init__(self, users, log, folder: Path, setting=lambda name: None) -> None:
        """Bind to the accounts store; `setting(name)` reads a live turnstile setting."""
        self.users, self.log, self.db, self.setting = users, log, users.db, setting
        migrate(self.db.database, self.db, "turnstile.sso", SSO)
        self.folder = Path(folder)
        self._signer: Signer | None = None

    @property
    def signer(self) -> Signer:
        """The signing key, made on first use, so that a node without single sign-on never makes one."""
        if self._signer is None:
            self._signer = Signer(self.folder)
        return self._signer

    @property
    def issuer(self) -> str:
        """The issuer's public address, without a trailing slash. Empty when single sign-on is off."""
        return (self.setting("sso_issuer") or "").rstrip("/")

    def access_seconds(self) -> int:
        """How long an access token lasts."""
        return int(self.setting("sso_access_minutes") or 5) * 60

    def on(self) -> None:
        """Refuse when single sign-on has not been set up."""
        if not self.issuer:
            raise Refused("temporarily_unavailable", "Single sign-on is not set up: set its issuer address in Settings → Security.", 503)

    # ---- apps ---------------------------------------------------------------------------------

    def app(self, client_id: str) -> App | None:
        """A registered app by client ID, or None. `console` is the console's own client, when it is set up."""
        if client_id == CONSOLE:
            return self.console_client()
        row = self.db.execute(f"SELECT {APP_COLUMNS} FROM sso_apps WHERE client_id = ?", (client_id,)).fetchone()
        return app_of(row) if row else None

    def app_for(self, account: str) -> App | None:
        """The app registered for an account identity, or None."""
        row = self.db.execute(f"SELECT {APP_COLUMNS} FROM sso_apps WHERE account = ?", (account,)).fetchone()
        return app_of(row) if row else None

    def apps(self) -> list[App]:
        """Every registered app, by title."""
        return [app_of(row) for row in self.db.execute(f"SELECT {APP_COLUMNS} FROM sso_apps ORDER BY title")]

    def console_entry(self) -> App:
        """The console as app lists show it: its title, home, icon and description from Settings, and who is shown it."""
        row = self.db.execute("SELECT groups,accounts_added,accounts_removed FROM sso_console WHERE id = 1").fetchone()
        groups, added, removed = (json.loads(one) for one in (row or ("[]", "[]", "[]")))
        text = lambda name: (self.setting(name) or "").strip()  # noqa: E731
        return App(CONSOLE, "", text("sso_console_title") or "openWeightGym", "console", None, (), (), True, False,
                   tuple(groups), True, True, False, text("sso_console_home") or text("sso_console_address"),
                   tuple(added), tuple(removed), text("sso_console_icon"), text("sso_console_description"))

    def console_address(self) -> str:
        """The console's public address, without a trailing slash; empty when it is not set."""
        return (self.setting("sso_console_address") or "").strip().rstrip("/")

    def console_client(self) -> App | None:
        """The console as an OAuth client: confidential and trusted, for every account, back to `<console>/auth/callback`.

        None until the console's address is set and Weight Room has asked for the client's secret (`console_secret`).
        """
        address = self.console_address()
        row = self.db.execute("SELECT secret FROM sso_console WHERE id = 1").fetchone()
        if not address or not row or not row[0]:
            return None
        entry = self.console_entry()
        return App(CONSOLE, "", entry.title, "confidential", row[0], (address + "/auth/callback",),
                   (address + "/", address + "/sign-in"), True, False, entry.groups, False, True, False,
                   entry.home, entry.added, entry.removed, entry.icon, entry.description, everyone=True)

    def console_secret(self) -> dict[str, str]:
        """A new secret for the console's client, for Weight Room as it starts. The old one stops working at once."""
        self.on()
        address = self.console_address()
        if not address:
            raise Refused("temporarily_unavailable", "Set the console's address in Settings → Security first.", 503)
        secret = "owgs_" + secrets.token_urlsafe(32)
        with self.db:
            self.db.execute("UPDATE sso_console SET secret = ? WHERE id = 1", (digest(secret),))
        return {"client_id": CONSOLE, "client_secret": secret, "issuer": self.issuer, "redirect_uri": address + "/auth/callback",
                "scope": "openid profile email groups owg-console"}

    def listed(self) -> list[App]:
        """Every registered app and the console, by title: what a person's app list chooses from."""
        return sorted([*self.apps(), self.console_entry()], key=lambda app: app.title.casefold())

    def apps_for(self, person) -> list[App]:
        """The enabled apps, the console among them, that a person is shown, by title. An app whose own account is gone is left out."""
        return [app for app in self.listed() if app.enabled and app.admits(person)
                and (app.client_id == CONSOLE or self.users.by_identity(app.account))]

    def _store_access(self, app: App, groups=None, added=None, removed=None) -> None:
        """Save who may use an app, or who is shown the console."""
        values = {"groups": groups, "accounts_added": added, "accounts_removed": removed}
        names = [name for name, value in values.items() if value is not None]
        where, key = ("id = ?", 1) if app.client_id == CONSOLE else ("client_id = ?", app.client_id)
        table = "sso_console" if app.client_id == CONSOLE else "sso_apps"
        self.db.execute(f"UPDATE {table} SET {', '.join(name + '=?' for name in names)} WHERE {where}",
                        (*(json.dumps(values[name]) for name in names), key))

    def account_access(self, name: str) -> list[dict]:
        """For an account's page: each app, whether its group may use it, and whether the account may."""
        person = self.users.by_name(name, also_disabled=True)
        if person is None:
            raise ValueError(f"No user named {name!r}.")
        return [{"client_id": app.client_id, "title": app.title, "group": person.group_name in app.groups,
                 "allowed": app.admits(person), "enabled": app.enabled} for app in self.listed()]

    def set_account_access(self, name: str, client_ids: list[str]) -> list[dict]:
        """Let an account use exactly these apps: what differs from its group is kept as its own, given or taken away."""
        person = self.users.by_name(name, also_disabled=True)
        if person is None:
            raise ValueError(f"No user named {name!r}.")
        wanted = set(client_ids)
        if unknown := wanted - {app.client_id for app in self.listed()}:
            raise ValueError(f"No registered app {', '.join(sorted(unknown))}.")
        with self.db:
            for app in self.listed():
                added, removed = [one for one in app.added if one != person.identity], [one for one in app.removed if one != person.identity]
                by_group = person.group_name in app.groups
                if app.client_id in wanted and not by_group:
                    added.append(person.identity)
                elif app.client_id not in wanted and by_group:
                    removed.append(person.identity)
                if (tuple(added), tuple(removed)) != (app.added, app.removed):
                    self._store_access(app, added=added, removed=removed)
        return self.account_access(name)

    def group_access(self, group: str) -> list[dict]:
        """For a group's page: each app and whether the group's members may use it."""
        if group not in self.users.groups:
            raise ValueError(f"No group named {group!r}.")
        return [{"client_id": app.client_id, "title": app.title, "allowed": group in app.groups, "enabled": app.enabled}
                for app in self.listed()]

    def set_group_access(self, group: str, client_ids: list[str]) -> list[dict]:
        """Let a group's members use exactly these apps, each member's own exceptions kept."""
        if group not in self.users.groups:
            raise ValueError(f"No group named {group!r}.")
        wanted = set(client_ids)
        if unknown := wanted - {app.client_id for app in self.listed()}:
            raise ValueError(f"No registered app {', '.join(sorted(unknown))}.")
        with self.db:
            for app in self.listed():
                groups = [one for one in app.groups if one != group] + ([group] if app.client_id in wanted else [])
                if set(groups) != set(app.groups):
                    self._store_access(app, groups=groups)
        return self.group_access(group)

    def register(self, account_name: str, settings: dict) -> tuple[App, str | None]:
        """Register an account as an app, or change its registration. Returns it and a new secret, shown once.

        `settings` may set title, kind, redirects, logout_redirects, trusted, sign_in_page, groups,
        models, enabled, offline, and for launchers home (where it opens), icon (a picture's address) and description. A confidential app gets a secret when it is registered; changing kind
        from public to confidential makes one too.
        """
        account = self.users.identity(account_name)
        if account is None:
            raise ValueError(f"No user named {account_name!r}.")
        known = {"title", "kind", "redirects", "logout_redirects", "trusted", "sign_in_page", "groups", "models", "enabled", "offline", "home", "icon", "description"}
        if extra := settings.keys() - known:
            raise ValueError(f"An app's registration may set {sorted(known)}, nothing else; not {sorted(extra)}.")
        current = self.app_for(account)
        merged = {"title": account_name, "kind": "confidential", "redirects": [], "logout_redirects": [], "trusted": False,
                  "sign_in_page": False, "groups": [], "models": False, "enabled": True, "offline": False, "home": "",
                  "icon": "", "description": ""}
        if current:
            merged.update(title=current.title, kind=current.kind, redirects=list(current.redirects),
                          logout_redirects=list(current.logout_redirects), trusted=current.trusted, sign_in_page=current.sign_in_page,
                          groups=list(current.groups), models=current.models, enabled=current.enabled, offline=current.offline,
                          home=current.home, icon=current.icon, description=current.description)
        merged.update(settings)
        title = merged["title"]
        if not isinstance(title, str) or not title.strip() or len(title) > 80:
            raise ValueError("Give the app a name of at most 80 characters.")
        if merged["kind"] not in ("confidential", "public"):
            raise ValueError("kind is confidential (the app keeps a secret on its server) or public (PKCE only).")
        for field in ("trusted", "sign_in_page", "models", "enabled", "offline"):
            if not isinstance(merged[field], bool):
                raise ValueError(f"{field} is true or false.")
        for field in ("redirects", "logout_redirects", "groups"):
            if not isinstance(merged[field], list) or not all(isinstance(one, str) for one in merged[field]) or len(merged[field]) > 20:
                raise ValueError(f"{field} is a list of at most 20 entries.")
        redirects = [check_address(one, "Redirect address") for one in dict.fromkeys(merged["redirects"])]
        logout = [check_address(one, "Sign-out address") for one in dict.fromkeys(merged["logout_redirects"])]
        if not isinstance(merged["home"], str):
            raise ValueError("home is the app's address, or empty.")
        home = check_address(merged["home"].strip(), "Home address") if merged["home"].strip() else ""
        if not isinstance(merged["icon"], str):
            raise ValueError("icon is a picture's address, or empty.")
        icon = check_address(merged["icon"].strip(), "Icon address") if merged["icon"].strip() else ""
        description = check_description(merged["description"])
        if unknown := [group for group in merged["groups"] if group not in self.users.groups]:
            raise ValueError(f"No group named {', '.join(unknown)}.")
        secret = None
        stored = current.secret if current else None
        if merged["kind"] == "confidential" and not stored:
            secret = "owgs_" + secrets.token_urlsafe(32)
            stored = digest(secret)
        if merged["kind"] == "public":
            stored = None
        with self.db:
            if merged["sign_in_page"]:  # there is one sign-in page
                self.db.execute("UPDATE sso_apps SET sign_in_page = 0 WHERE account <> ?", (account,))
            values = (title.strip(), merged["kind"], stored, json.dumps(redirects), json.dumps(logout), merged["trusted"],
                      merged["sign_in_page"], json.dumps(list(dict.fromkeys(merged["groups"]))), merged["models"], merged["enabled"],
                      merged["offline"], home, icon, description)
            if current:
                self.db.execute("UPDATE sso_apps SET title=?,kind=?,secret=?,redirects=?,logout_redirects=?,trusted=?,sign_in_page=?,"
                                "groups=?,models=?,enabled=?,offline=?,home=?,icon=?,description=? WHERE account=?", (*values, account))
                if not merged["offline"] or not merged["enabled"]:
                    self.db.execute("DELETE FROM sso_offline_grants WHERE client_id=?", (current.client_id,))
            else:
                self.db.execute("INSERT INTO sso_apps (client_id,account,title,kind,secret,redirects,logout_redirects,trusted,"
                                "sign_in_page,groups,models,enabled,offline,home,icon,description,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                                ("owg_" + secrets.token_urlsafe(16), account, *values, time.time()))
        return self.app_for(account), secret

    def new_secret(self, account_name: str) -> str:
        """Replace a confidential app's secret and return the new one, shown once. The old one stops working at once."""
        app = self.app_for(self.users.identity(account_name) or "")
        if app is None or app.kind != "confidential":
            raise ValueError(f"{account_name} is not registered as an app that keeps a secret.")
        secret = "owgs_" + secrets.token_urlsafe(32)
        with self.db:
            self.db.execute("UPDATE sso_apps SET secret = ? WHERE client_id = ?", (digest(secret), app.client_id))
        return secret

    def unregister(self, account_name: str) -> bool:
        """Remove an account's registration. Its sign-ins through the app end with it."""
        app = self.app_for(self.users.identity(account_name) or "")
        if app is None:
            return False
        with self.db:
            self.db.execute("DELETE FROM sso_refresh WHERE client_id = ?", (app.client_id,))
            self.db.execute("DELETE FROM sso_codes WHERE client_id = ?", (app.client_id,))
            self.db.execute("DELETE FROM keys WHERE sso IS NOT NULL AND via = ?", (account_name,))
            self.db.execute("DELETE FROM sso_apps WHERE client_id = ?", (app.client_id,))
        return True

    def client(self, client_id: str, secret: str | None) -> App:
        """The app making a token request, checked: a confidential app must prove its secret."""
        app = self.app(client_id or "")
        if app is None or not app.enabled:
            raise Refused("invalid_client", "Unknown or disabled client.", 401)
        if app.kind == "confidential" and not same(app.secret, secret):
            raise Refused("invalid_client", "Wrong client secret.", 401)
        return app

    # ---- shared sign-ins ----------------------------------------------------------------------

    def session(self, secret: str | None) -> dict | None:
        """The live shared sign-in a cookie value stands for, with its account, or None."""
        if not secret:
            return None
        row = self.db.execute("SELECT s.id,s.account,s.auth_time,s.amr,s.expires,u.name FROM sso_sessions s JOIN users u ON u.identity=s.account "
                              "WHERE s.secret = ? AND s.expires > ? AND u.enabled <> 0", (digest(secret), time.time())).fetchone()
        return dict(zip(("id", "account", "auth_time", "amr", "expires", "name"), row)) if row else None

    def session_by_id(self, sid: str) -> dict | None:
        """A live shared sign-in by its ID, or None."""
        row = self.db.execute("SELECT s.id,s.account,s.auth_time,s.amr,s.expires,u.name FROM sso_sessions s JOIN users u ON u.identity=s.account "
                              "WHERE s.id = ? AND s.expires > ? AND u.enabled <> 0", (sid, time.time())).fetchone()
        return dict(zip(("id", "account", "auth_time", "amr", "expires", "name"), row)) if row else None

    def start(self, name: str, group, code_used: bool, via: str, address: str, agent: str) -> str:
        """Start a shared sign-in for someone whose password was just checked. Returns its ID; it has no cookie yet."""
        sid = secrets.token_urlsafe(24)
        now = time.time()
        with self.db:
            self.db.execute("INSERT INTO sso_sessions (id,secret,account,created,expires,auth_time,amr,remember,peer,agent,last_seen,via) "
                            "VALUES (?,NULL,?,?,?,?,?,0,?,?,?,?)",
                            (sid, self.users.identity(name), now, now + group.session_hours * 3600, now,
                             json.dumps(["pwd", "otp"] if code_used else ["pwd"]), address[:100], agent[:300], now, via))
        return sid

    def cookie_for(self, sid: str) -> str:
        """A new cookie value for a shared sign-in; any earlier one stops working."""
        secret = secrets.token_urlsafe(32)
        with self.db:
            self.db.execute("UPDATE sso_sessions SET secret = ? WHERE id = ?", (digest(secret), sid))
        return secret

    def end(self, sid: str) -> bool:
        """End a shared sign-in, and with it everything made from it: app tokens and the console's session."""
        with self.db:
            self.db.execute("DELETE FROM keys WHERE sso = ?", (sid,))
            self.db.execute("DELETE FROM sso_refresh WHERE session = ? AND offline IS NULL", (sid,))
            self.db.execute("DELETE FROM sso_codes WHERE session = ?", (sid,))
            return self.db.execute("DELETE FROM sso_sessions WHERE id = ?", (sid,)).rowcount > 0

    def end_for(self, name: str) -> None:
        """End every shared sign-in of an account: after a password change, or when it is disabled."""
        for (sid,) in self.db.execute("SELECT id FROM sso_sessions WHERE account = ?", (self.users.identity(name) or "",)).fetchall():
            self.end(sid)

    def sessions_of(self, name: str) -> list[dict]:
        """One account's live shared sign-ins, with the apps each has signed in to. No secrets."""
        account = self.users.identity(name) or ""
        rows = self.db.execute("SELECT id,created,expires,peer,agent,last_seen,via,amr FROM sso_sessions WHERE account=? AND expires>? "
                               "ORDER BY created DESC", (account, time.time())).fetchall()
        listed = []
        for sid, created, expires, peer, agent, seen, via, amr in rows:
            apps = sorted({title for (title,) in self.db.execute(
                "SELECT a.title FROM sso_refresh r JOIN sso_apps a ON a.client_id=r.client_id "
                "WHERE r.session=? AND r.offline IS NULL", (sid,))})
            if self.db.execute("SELECT 1 FROM keys WHERE sso=? AND via IS NULL LIMIT 1", (sid,)).fetchone():
                apps.insert(0, "Console")
            listed.append({"id": sid, "created": created, "expires": expires, "peer": peer, "agent": agent, "last_seen": seen,
                           "via": via, "second_step": "otp" in json.loads(amr), "apps": apps})
        return listed

    def offline_grants(self, name: str) -> list[dict]:
        """Active offline grants for one account, without token material."""
        rows = self.db.execute("SELECT g.id,a.title,g.created,g.expires FROM sso_offline_grants g "
                               "JOIN sso_apps a ON a.client_id=g.client_id WHERE g.account=? AND g.expires>? "
                               "ORDER BY g.created DESC", (self.users.identity(name) or "", time.time()))
        return [dict(zip(("id", "app", "created", "expires"), row)) for row in rows]

    def forget(self) -> None:
        """Remove what has ended. None of it works either way; this only tidies."""
        now = time.time()
        for (sid,) in self.db.execute("SELECT id FROM sso_sessions WHERE expires <= ?", (now,)).fetchall():
            self.end(sid)
        with self.db:
            self.db.execute("DELETE FROM sso_offline_grants WHERE expires <= ?", (now,))
            self.db.execute("DELETE FROM sso_challenges WHERE expires <= ?", (now,))
            self.db.execute("DELETE FROM sso_codes WHERE expires <= ?", (now - 3600,))  # kept a while, so that reuse is noticed
            self.db.execute("DELETE FROM sso_tickets WHERE expires <= ?", (now,))

    # ---- authorizing --------------------------------------------------------------------------

    def checked_request(self, params: dict) -> tuple[App, dict]:
        """Validate an authorization request. Errors that cannot go back to the app are shown by the issuer."""
        app = self.app(str(params.get("client_id", "")))
        if app is None or not app.enabled:
            raise Refused("invalid_client", "This app is not registered for single sign-on, or it has been turned off.")
        redirect = params.get("redirect_uri", "")
        if redirect not in app.redirects:
            raise Refused("invalid_request", "This app asked to come back to an address it has not registered.")
        # From here on the address is the app's own, so what is wrong is told to the app there.
        return app, self.rest_of_request(app, params, redirect)

    def rest_of_request(self, app: App, params: dict, redirect: str) -> dict:
        """Validate the rest of an authorization request whose app and redirect address are known."""
        try:
            return self.request_fields(app, params, redirect)
        except Refused as refused:
            refused.asked = {"redirect_uri": redirect, **({"state": str(params["state"])[:512]} if params.get("state") else {})}
            raise

    def request_fields(self, app: App, params: dict, redirect: str) -> dict:
        """The authorization request's fields, checked."""
        if params.get("response_type") != "code":
            raise Refused("unsupported_response_type", "Only the authorization code flow is offered.", to_app=True)
        scopes = list(dict.fromkeys(str(params.get("scope", "")).split()))
        if "openid" not in scopes:
            raise Refused("invalid_scope", "The openid scope is required.", to_app=True)
        if refused := [scope for scope in scopes if not app.allows(scope)]:
            raise Refused("invalid_scope", f"This app may not ask for {', '.join(refused)}.", to_app=True)
        if params.get("code_challenge_method") != "S256" or not 43 <= len(str(params.get("code_challenge", ""))) <= 128:
            raise Refused("invalid_request", "PKCE is required: send code_challenge with code_challenge_method=S256.", to_app=True)
        prompts = set(str(params.get("prompt", "")).split())
        if prompts - {"none", "login", "consent"} or ("none" in prompts and len(prompts) > 1):
            raise Refused("invalid_request", "prompt may be none, login or consent.", to_app=True)
        max_age = params.get("max_age")
        if max_age is not None and (not str(max_age).isdigit()):
            raise Refused("invalid_request", "max_age is a whole number of seconds.", to_app=True)
        for field in ("state", "nonce", "login_hint"):
            if len(str(params.get(field, ""))) > 512:
                raise Refused("invalid_request", f"{field} may be at most 512 characters.", to_app=True)
        kept = {"client_id": app.client_id, "redirect_uri": redirect, "scope": " ".join(scopes),
                "code_challenge": params["code_challenge"], "prompt": sorted(prompts),
                **{field: str(params[field]) for field in ("state", "nonce", "login_hint") if params.get(field)},
                **({"max_age": int(max_age)} if max_age is not None else {})}
        return kept

    def back(self, asked: dict, **values) -> dict:
        """The decision to send the browser back to the app with these values, and the request's state."""
        return {"redirect": with_query(asked["redirect_uri"], **values, state=asked.get("state"), iss=self.issuer)}

    def authorize(self, params: dict, cookie: str | None, flow: str) -> dict:
        """Decide what an authorization request does next.

        Returns one of: `{"redirect": address}` back to the app, with a code or an error;
        `{"challenge": id}` when the person must sign in; `{"consent": {...}}` when they must
        agree first. Raises Refused for what must not go back to the app.
        """
        self.on()
        try:
            app, asked = self.checked_request(params)
        except Refused as refused:
            if refused.to_app and getattr(refused, "asked", None):
                return self.back(refused.asked, error=refused.error, error_description=str(refused))
            raise
        try:
            session = self.session(cookie)
            if session and ("login" in asked["prompt"] or ("max_age" in asked and time.time() - session["auth_time"] > asked["max_age"])):
                session = None
            if session is None:
                if "none" in asked["prompt"]:
                    return self.back(asked, error="login_required")
                return {"challenge": self.challenge(asked, flow, "sign-in")}
            return self.carry_on(app, asked, session, flow)
        except Refused as refused:
            if refused.to_app:
                return self.back(asked, error=refused.error, error_description=str(refused))
            raise

    def carry_on(self, app: App, asked: dict, session: dict, flow: str) -> dict:
        """With someone signed in: check they may use the app, ask for consent if needed, then hand the app a code."""
        person = self.users.by_identity(session["account"])
        if not app.admits(person):
            self.log.add("sso", "refused", session["name"], app=app.title, why="group")
            return self.back(asked, error="access_denied", error_description="Your account may not use this app.")
        scopes = set(asked["scope"].split())
        offline = "offline_access" in scopes
        if offline and not person.group.offline_days:
            return self.back(asked, error="access_denied", error_description="Your group does not allow offline grants.")
        if not app.trusted:
            agreed = self.db.execute("SELECT scope FROM sso_consents WHERE account=? AND client_id=?", (session["account"], app.client_id)).fetchone()
            needs_grant = offline and not self.db.execute(
                "SELECT 1 FROM sso_offline_grants WHERE account=? AND client_id=? AND expires>?",
                (session["account"], app.client_id, time.time())).fetchone()
            if "consent" in asked["prompt"] or needs_grant or not agreed or scopes - set(agreed[0].split()):
                if "none" in asked["prompt"]:
                    return self.back(asked, error="consent_required")
                challenge = self.challenge(asked, flow, "consent", session["id"])
                return {"consent": {"challenge": challenge, "app": app.title, "name": session["name"],
                                    "scopes": [{"scope": scope, "means": SCOPES[scope]} for scope in asked["scope"].split()]}}
        return self.back(asked, code=self.code(app, asked, session))

    def challenge(self, asked: dict, flow: str, stage: str, sid: str | None = None) -> str:
        """Keep a request while the person signs in or agrees. Its ID is shown once."""
        if not flow or len(flow) > 128:
            raise Refused("invalid_request", "This browser did not keep the issuer's cookie. Allow cookies for the sign-in address and try again.")
        token = secrets.token_urlsafe(24)
        with self.db:
            self.db.execute("INSERT INTO sso_challenges (id,flow,request,stage,session,expires) VALUES (?,?,?,?,?,?)",
                            (digest(token), digest(flow), json.dumps(asked), stage, sid, time.time() + CHALLENGE_SECONDS))
        return token

    def pending(self, token: str, stage: str | None = None) -> dict:
        """A challenge that has not run out, by its ID."""
        row = self.db.execute("SELECT flow,request,stage,session FROM sso_challenges WHERE id=? AND expires>?",
                              (digest(token or ""), time.time())).fetchone()
        if row is None or (stage and row[2] != stage):
            raise Refused("invalid_request", "This sign-in has run out or was already used. Go back to the app and start again.", 404)
        return {"flow": row[0], "request": json.loads(row[1]), "stage": row[2], "session": row[3]}

    def described(self, token: str) -> dict:
        """What the sign-in page is told about a challenge: enough to show, nothing to sign in with."""
        found = self.pending(token, "sign-in")
        app = self.app(found["request"]["client_id"])
        return {"app": app.title if app else "", "trusted": bool(app and app.trusted), "scopes": found["request"]["scope"].split(),
                "login_hint": found["request"].get("login_hint"), "expires_in": CHALLENGE_SECONDS}

    async def challenge_sign_in(self, token: str, name: str, password: str, code: str | None, new_password: str | None,
                                via: str, address: str, agent: str) -> dict:
        """Check what was typed on the sign-in page for a challenge. Returns where to send the browser next.

        Raises SignInRefused for the sign-in page to show, exactly as the console's form does.
        """
        found = self.pending(token, "sign-in")
        group, code_used = await self.users.verify(name, password, code, new_password, address=address)
        sid = self.start(name.lower(), group, code_used, via, address, agent)
        with self.db:
            self.db.execute("UPDATE sso_challenges SET stage='signed-in', session=? WHERE id=?", (sid, digest(token)))
        app = self.app(found["request"]["client_id"])
        self.log.add("sso", "signed-in", name.lower(), address, app=app.title if app else "", via=via, second_step=code_used)
        return {"redirect_to": with_query(self.issuer + "/oauth/authorize/resume", challenge=token)}

    def cancel(self, token: str) -> dict:
        """The person chose not to sign in: the app is told so."""
        found = self.pending(token)
        self.drop(token)
        return self.back(found["request"], error="access_denied", error_description="The person did not sign in.")

    def drop(self, token: str) -> None:
        """A challenge is used once."""
        with self.db:
            self.db.execute("DELETE FROM sso_challenges WHERE id=?", (digest(token),))

    def resume(self, token: str, flow: str) -> dict:
        """After a sign-in on the sign-in page: carry on with the request, in the browser that started it.

        The decision carries `session`, the shared sign-in's new cookie value, for the issuer to keep.
        """
        found = self.pending(token, "signed-in")
        if not same(found["flow"], flow):
            raise Refused("invalid_request", "This sign-in was started in another browser. Go back to the app and start again.", 403)
        self.drop(token)
        session = self.session_by_id(found["session"])
        if session is None:
            raise Refused("invalid_request", "This sign-in has ended. Go back to the app and start again.", 404)
        cookie = self.cookie_for(session["id"])
        app = self.app(found["request"]["client_id"])
        if app is None or not app.enabled:
            raise Refused("invalid_client", "This app is no longer registered for single sign-on.")
        decision = self.carry_on(app, found["request"], session, flow)
        return {**decision, "session": cookie, "expires": session["expires"]}

    def consent(self, token: str, flow: str, allow: bool) -> dict:
        """The person agreed, or did not, on the consent page."""
        found = self.pending(token, "consent")
        if not same(found["flow"], flow):
            raise Refused("invalid_request", "This request was started in another browser. Go back to the app and start again.", 403)
        self.drop(token)
        asked, session = found["request"], self.session_by_id(found["session"] or "")
        app = self.app(asked["client_id"])
        if session is None or app is None or not app.enabled:
            raise Refused("invalid_request", "This sign-in has ended. Go back to the app and start again.", 404)
        if not allow:
            self.log.add("sso", "consent-refused", session["name"], app=app.title)
            return self.back(asked, error="access_denied", error_description="The person did not agree.")
        with self.db:
            self.db.execute("INSERT INTO sso_consents (account,client_id,scope,created) VALUES (?,?,?,?) "
                            "ON CONFLICT(account,client_id) DO UPDATE SET scope=excluded.scope,created=excluded.created",
                            (session["account"], app.client_id, asked["scope"], time.time()))
        self.log.add("sso", "consented", session["name"], app=app.title, scope=asked["scope"])
        return self.back(asked, code=self.code(app, asked, session))

    def code(self, app: App, asked: dict, session: dict) -> str:
        """A single-use authorization code for the app."""
        code = secrets.token_urlsafe(32)
        with self.db:
            self.db.execute("INSERT INTO sso_codes (hash,client_id,session,redirect,scope,nonce,pkce,expires,used,family) "
                            "VALUES (?,?,?,?,?,?,?,?,0,?)",
                            (digest(code), app.client_id, session["id"], asked["redirect_uri"], asked["scope"], asked.get("nonce"),
                             asked["code_challenge"], time.time() + CODE_SECONDS, secrets.token_urlsafe(16)))
        return code

    # ---- tokens -------------------------------------------------------------------------------

    def token(self, form: dict, client_id: str, secret: str | None) -> dict:
        """The token endpoint: exchange a code, or a refresh token, for tokens."""
        self.on()
        app = self.client(client_id, secret)
        grant = form.get("grant_type")
        if grant == "authorization_code":
            return self.exchange(app, form)
        if grant == "refresh_token":
            return self.refresh(app, form)
        raise Refused("unsupported_grant_type", "grant_type is authorization_code or refresh_token.")

    def exchange(self, app: App, form: dict) -> dict:
        """Exchange an authorization code. A code used twice ends the sign-in it came from."""
        code_hash = digest(str(form.get("code", "")))
        row = self.db.execute("SELECT client_id,session,redirect,scope,nonce,pkce,expires,used,family FROM sso_codes WHERE hash=?",
                              (code_hash,)).fetchone()
        if row is None:
            raise Refused("invalid_grant", "Unknown or expired code.")
        client_id, sid, redirect, scope, nonce, pkce, expires, used, family = row
        verifier = str(form.get("code_verifier", ""))
        if client_id != app.client_id or expires <= time.time() or form.get("redirect_uri") != redirect:
            raise Refused("invalid_grant", "The code was not issued to this app, for this address, or it has expired.")
        if not 43 <= len(verifier) <= 128 or not secrets.compare_digest(b64(hashlib.sha256(verifier.encode()).digest()), pkce):
            self.log.add("sso", "token-refused", "", app=app.title, why="PKCE verifier did not match")
            raise Refused("invalid_grant", "The code_verifier does not match the code_challenge.")
        offline = "offline_" + family if "offline_access" in scope.split() else None
        result = None
        with self.db.lock, self.db:
            if not used and self.db.execute("UPDATE sso_codes SET used=1 WHERE hash=? AND used=0",
                                            (code_hash,)).rowcount:
                session = self.session_by_id(sid)
                if offline:
                    person = self.person_for(app, session)
                    if not app.offline or not person.group.offline_days:
                        raise Refused("invalid_grant", "This account may no longer use offline access.")
                    now = time.time()
                    self.db.execute("DELETE FROM sso_offline_grants WHERE account=? AND client_id=?",
                                    (person.identity, app.client_id))
                    expires = now + person.group.offline_days * 86400
                    self.db.execute("INSERT INTO sso_offline_grants (id,account,client_id,created,expires,auth_time,amr) "
                                    "VALUES (?,?,?,?,?,?,?)",
                                    (offline, person.identity, app.client_id, now, expires, session["auth_time"], session["amr"]))
                    session = {**session, "expires": expires}
                result = self.issue(app, sid, session, scope, family, nonce, offline)
        if result is None:
            session = self.session_by_id(sid)
            if offline:
                self.end_offline(offline)
            self.end(sid)
            self.log.add("sso", "token-refused", session["name"] if session else "", app=app.title, why="code reused; the sign-in was ended")
            raise Refused("invalid_grant", "This code was already used.")
        if offline:
            self.log.add("sso", "offline-granted", session["name"], app=app.title)
        return result

    def refresh(self, app: App, form: dict) -> dict:
        """Rotate a refresh token, keeping the original sign-in or offline expiry."""
        token_hash = digest(str(form.get("refresh_token", "")))
        row = self.db.execute("SELECT family,session,scope,used,offline FROM sso_refresh WHERE hash=? AND client_id=?",
                              (token_hash, app.client_id)).fetchone()
        if row is None:
            raise Refused("invalid_grant", "Unknown refresh token, or the sign-in it belongs to has ended.")
        family, sid, scope, used, offline = row
        with self.db.lock, self.db:
            if not used and self.db.execute("UPDATE sso_refresh SET used=1 WHERE hash=? AND used=0",
                                            (token_hash,)).rowcount:
                if wanted := str(form.get("scope", "")).split():
                    if set(wanted) - set(scope.split()):
                        raise Refused("invalid_scope", "A refresh may only narrow the scopes first granted.")
                    scope = " ".join(dict.fromkeys(wanted))
                session = self.offline_session(offline) if offline else self.session_by_id(sid)
                return self.issue(app, sid, session, scope, family, None, offline)
        session = self.offline_session(offline) if offline else self.session_by_id(sid)
        if offline:
            ended = self.end_offline(offline)
        else:
            ended = self.end(sid)
        if ended:
            self.log.add("sso", "token-refused", session["name"] if session else "", app=app.title,
                         why="refresh token reused; the offline grant was ended" if offline else "refresh token reused; the sign-in was ended")
        raise Refused("invalid_grant", "This refresh token was already used or revoked. Sign in again.")

    def offline_session(self, identifier: str) -> dict | None:
        """The identity and authentication facts retained until an offline grant expires."""
        row = self.db.execute("SELECT g.account,g.auth_time,g.amr,g.expires,u.name FROM sso_offline_grants g "
                              "JOIN users u ON u.identity=g.account WHERE g.id=? AND g.expires>? AND u.enabled<>0",
                              (identifier, time.time())).fetchone()
        return dict(zip(("account", "auth_time", "amr", "expires", "name"), row)) if row else None

    def end_offline(self, identifier: str) -> bool:
        """Revoke the grant, its whole refresh family, and its live access keys."""
        with self.db:
            return self.db.execute("DELETE FROM sso_offline_grants WHERE id=?", (identifier,)).rowcount > 0

    def person_for(self, app: App, session: dict | None):
        """Require the currently enabled person and the app's current group permission."""
        person = session and self.users.by_identity(session["account"])
        if person is None:
            raise Refused("invalid_grant", "The sign-in has ended. Sign in again.")
        if not app.admits(person):
            raise Refused("invalid_grant", "This account may no longer use this app.")
        return person

    def issue(self, app: App, sid: str, session: dict | None, scope: str, family: str, nonce: str | None,
              offline: str | None) -> dict:
        """Write the token pair and bind its access key within the code or refresh transaction."""
        person = self.person_for(app, session)
        account = None if app.client_id == CONSOLE else self.users.by_identity(app.account)
        if (account is None and app.client_id != CONSOLE) or any(not app.allows(one) for one in scope.split()):
            raise Refused("invalid_grant", "This account may no longer use this app with these scopes.")
        if offline and (not app.offline or not person.group.offline_days):
            raise Refused("invalid_grant", "This account may no longer use offline access.")
        seconds = min(self.access_seconds(), max(1, int(session["expires"] - time.time())))
        # The console's tokens are capped by the person alone, as its session keys are; any other app's by its account too.
        access = self.users.new_key(person.name, f"single sign-on: {app.title}", seconds / 3600, via=account.name if account else None,
                                    connection=self.db)
        refresh = "owgr_" + secrets.token_urlsafe(32)
        now = time.time()
        self.db.execute("UPDATE keys SET sso=?, scope=?, offline=? WHERE hash=?",
                        (None if offline else sid, scope, offline, digest(access)))
        self.db.execute("INSERT INTO sso_refresh (hash,family,client_id,session,scope,used,created,offline) "
                        "VALUES (?,?,?,?,?,0,?,?)", (digest(refresh), family, app.client_id, sid, scope, now, offline))
        if not offline:
            self.db.execute("UPDATE sso_sessions SET last_seen=? WHERE id=?", (now, sid))
        claims = {"iss": self.issuer, "sub": person.identity, "aud": app.client_id, "azp": app.client_id, "iat": int(now),
                  "exp": int(now) + ID_TOKEN_SECONDS, "auth_time": int(session["auth_time"]), "sid": sid, "amr": json.loads(session["amr"]),
                  **({"nonce": nonce} if nonce else {}), **self.claims(person, scope)}
        return {"access_token": access, "token_type": "Bearer", "expires_in": seconds, "refresh_token": refresh,
                "id_token": self.signer.sign(claims), "scope": scope}

    def app_tool_token(self, user, audience, trace):
        """Sign 60 seconds of delegation for an enabled app and currently permitted caller."""
        self.on()
        app = self.app(audience)
        if not app or not app.enabled or not self.users.by_identity(app.account) or not app.admits(user):
            raise Refused('invalid_target', 'This caller may not use the registered MCP app.', 403)
        actor = {'sub': 'toollocker'}
        if user.via:
            source_id = self.users.identity(user.via)
            source = self.app_for(source_id) if source_id else None
            if source:
                if not source.enabled or not source.admits(user):
                    raise Refused('invalid_grant', 'The calling app is unavailable to this account.', 403)
                actor['act'] = {'sub': source.client_id}
        now = int(time.time())
        return self.signer.sign({'iss': self.issuer, 'sub': user.identity, 'aud': app.client_id, 'iat': now,
                                 'exp': now + 60, 'purpose': 'mcp-on-behalf-of', 'act': actor, 'trace': trace})

    def claims(self, person, scope: str) -> dict:
        """What the granted scopes say about a person."""
        scopes = set(scope.split())
        said: dict = {}
        if "profile" in scopes:
            said.update(preferred_username=person.name, name=person.name)
        if "email" in scopes and (email := self.users.email(person.name)):
            said.update(email=email, email_verified=True)  # entered by an administrator, never by the person
        if "groups" in scopes:
            said["groups"] = [person.group_name]
        return said

    def userinfo(self, key: str) -> dict:
        """What an access token's scopes say about the person it was made for, as things are now."""
        row = self.db.execute("SELECT scope FROM keys WHERE hash=? AND scope IS NOT NULL", (digest(key or ""),)).fetchone()
        person = row and self.users.by_key(key)
        if not person:
            raise Refused("invalid_token", "Missing, expired or revoked access token.", 401)
        return {"sub": person.identity, **self.claims(self.users.by_name(person.name) or person, row[0])}

    def revoke(self, token: str, app: App) -> None:
        """Revoke a refresh token (its whole family) or an access token, as RFC 7009 asks: quietly if unknown."""
        row = self.db.execute("SELECT family,offline FROM sso_refresh WHERE hash=? AND client_id=?", (digest(token), app.client_id)).fetchone()
        with self.db:
            if row and row[1]:
                self.db.execute("DELETE FROM sso_offline_grants WHERE id=?", (row[1],))
            elif row:
                self.db.execute("DELETE FROM sso_refresh WHERE family=?", (row[0],))
            if app.client_id == CONSOLE:
                self.db.execute("DELETE FROM keys WHERE hash=? AND scope IS NOT NULL AND via IS NULL", (digest(token),))
            else:
                self.db.execute("DELETE FROM keys WHERE hash=? AND scope IS NOT NULL AND via=(SELECT name FROM users WHERE identity=?)",
                                (digest(token), app.account))

    def scope_of(self, key: str) -> str | None:
        """The scopes of a single sign-on access token, or None for any other key."""
        if not key:
            return None
        row = self.db.execute("SELECT scope FROM keys WHERE hash=?", (digest(key),)).fetchone()
        return row[0] if row else None

    # ---- the console --------------------------------------------------------------------------

    def ticket(self, purpose: str, sid: str) -> str:
        """A short, single-use hand-over between the console's host and the issuer's."""
        token = secrets.token_urlsafe(32)
        with self.db:
            self.db.execute("INSERT INTO sso_tickets (hash,purpose,session,expires) VALUES (?,?,?,?)",
                            (digest(token), purpose, sid, time.time() + TICKET_SECONDS))
        return token

    def redeem(self, token: str, purpose: str) -> dict:
        """Use a ticket once: the shared sign-in it carries."""
        with self.db:
            row = self.db.execute("SELECT session FROM sso_tickets WHERE hash=? AND purpose=? AND expires>?",
                                  (digest(token or ""), purpose, time.time())).fetchone()
            self.db.execute("DELETE FROM sso_tickets WHERE hash=?", (digest(token or ""),))
        session = row and self.session_by_id(row[0])
        if not session:
            raise Refused("invalid_request", "This hand-over has run out or was already used. Sign in again.", 404)
        return session

    def console_signed_in(self, name: str, group, code_used: bool, key: str, address: str, agent: str) -> str:
        """The console's form signed someone in: start a shared sign-in for that session. Returns the ticket that hands it to the issuer."""
        sid = self.start(name, group, code_used, "console", address, agent)
        with self.db:
            self.db.execute("UPDATE keys SET sso=? WHERE hash=?", (sid, digest(key)))
        return self.ticket("adopt", sid)

    def adopt(self, token: str) -> dict:
        """The issuer takes over a shared sign-in the console started, as its cookie."""
        session = self.redeem(token, "adopt")
        return {"session": self.cookie_for(session["id"]), "expires": session["expires"]}

    def console_ticket(self, cookie: str | None) -> str | None:
        """For the console's silent sign-in: a ticket for this browser's shared sign-in, or None if there is none."""
        session = self.session(cookie)
        return self.ticket("console", session["id"]) if session else None

    def console_session(self, token: str) -> dict:
        """Redeem a console ticket: an ordinary console session key, ending with the shared sign-in."""
        session = self.redeem(token, "console")
        key = self.users.new_key(session["name"], "session", max(1, session["expires"] - time.time()) / 3600)
        with self.db:
            self.db.execute("UPDATE keys SET sso=? WHERE hash=?", (session["id"], digest(key)))
        self.log.add("sso", "signed-in", session["name"], app="Console", via="shared sign-in")
        return {"key": key, "name": session["name"], "ends": session["expires"]}

    def sso_of_key(self, key: str) -> str | None:
        """The shared sign-in a session key was made from, if any."""
        row = self.db.execute("SELECT sso FROM keys WHERE hash=?", (digest(key or ""),)).fetchone()
        return row[0] if row else None

    # ---- signing out --------------------------------------------------------------------------

    def end_session(self, cookie: str | None, params: dict) -> dict:
        """RP-initiated sign-out: end the browser's shared sign-in; go back to the app if it registered where."""
        session = self.session(cookie)
        if session:
            self.end(session["id"])
            self.log.add("sso", "signed-out", session["name"])
        target = params.get("post_logout_redirect_uri")
        client_id = params.get("client_id") or self.audience(params.get("id_token_hint", ""))
        app = self.app(client_id or "") if client_id else None
        if target and app and target in app.logout_redirects:
            return {"redirect": with_query(target, state=params.get("state"))}
        return {"signed_out": bool(session)}

    def audience(self, id_token: str) -> str | None:
        """The app an ID token we signed was for, from a sign-out request's hint. Its expiry does not matter here."""
        try:
            header, body, signature = id_token.split(".")
            padded = lambda part: base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))  # noqa: E731
            self.signer.key.public_key().verify(padded(signature), f"{header}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
            claims = json.loads(padded(body))
        except Exception:  # noqa: BLE001 - any malformed or foreign token is simply not a hint
            return None
        return claims.get("aud") if claims.get("iss") == self.issuer else None

    # ---- discovery ----------------------------------------------------------------------------

    def discovery(self) -> dict:
        """The OpenID Provider configuration apps read to set themselves up."""
        self.on()
        base = self.issuer
        return {
            "issuer": base,
            "authorization_endpoint": base + "/oauth/authorize",
            "token_endpoint": base + "/oauth/token",
            "userinfo_endpoint": base + "/oauth/userinfo",
            "jwks_uri": base + "/oauth/jwks",
            "end_session_endpoint": base + "/oauth/end-session",
            "revocation_endpoint": base + "/oauth/revoke",
            "response_types_supported": ["code"],
            "response_modes_supported": ["query"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "subject_types_supported": ["public"],
            "id_token_signing_alg_values_supported": ["RS256"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post", "none"],
            "scopes_supported": list(SCOPES),
            "claims_supported": ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "amr", "sid", "azp",
                                 "preferred_username", "name", "email", "email_verified", "groups"],
            "prompt_values_supported": ["none", "login", "consent"],
            "authorization_response_iss_parameter_supported": True,
        }
