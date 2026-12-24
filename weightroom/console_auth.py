"""The console's sign-in through its own issuer, as an ordinary suite-auth client (phase 10).

Once single sign-on has an issuer and a console address, Weight Room signs people in the way
every suite app does: `/auth/login` sends the browser to the issuer, `/auth/callback` keeps a
server-side session (`__Host-session`, its tokens sealed in the accounts store's
`suite_sessions` table), and each request uses the session's access token, refreshed one at a
time, as the person's key for Turnstile. The token carries the `owg-console` scope, so it
reaches what the person's account may do, as the console's own session keys did. Unsafe
requests carry the session's CSRF token (`X-CSRF-Token`, or a `csrf_token` form field).

Without single sign-on, or without the `console` extra, the console keeps its own sign-in form.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlsplit

import httpx
from starlette.requests import HTTPConnection, Request
from starlette.responses import Response
from starlette.types import Receive, Scope, Send

if TYPE_CHECKING:
    from suite_auth import SuiteAuth
    from suite_auth.sessions import Session

    from db.database import Database

SESSION_COOKIE = "__Host-session"
CSRF_HEADER = "x-csrf-token"
CSRF_FIELD = "csrf_token"
SECRET_FILE = "console-session.key"
UNSAFE = ("POST", "PUT", "PATCH", "DELETE")
PREFIX = "/auth"  # where suite-auth's routes are mounted


def available() -> bool:
    """Whether the `console` extra (suite-auth and SQLAlchemy's asyncio support) is installed."""
    try:
        import aiosqlite  # noqa: F401
        import suite_auth  # noqa: F401
    except ImportError:
        return False
    return True


def session_secret(folder: Path) -> str:
    """The key that seals session tokens and sign-in state: made once, owner-readable only."""
    path = folder / SECRET_FILE
    with contextlib.suppress(FileNotFoundError):
        return path.read_text().strip()
    folder.mkdir(parents=True, exist_ok=True)
    value = secrets.token_urlsafe(48)
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:  # another process made it first
        return path.read_text().strip()
    with os.fdopen(descriptor, "w") as file:
        file.write(value + "\n")
    return value


def async_engine(store: Database) -> Any:
    """An asyncio SQLAlchemy engine on the accounts store, by the same file or DSN the store uses."""
    from sqlalchemy.ext.asyncio import create_async_engine

    if store.engine == "sqlite":
        if store.path is None:
            raise ValueError("The console's sessions need the accounts store on disk or on PostgreSQL.")
        return create_async_engine("sqlite+aiosqlite:///" + str(store.path))
    import psycopg

    from db.drivers.postgresql import read_dsn

    dsn_file = store.store.dsn_file

    async def connect() -> Any:
        """A new connection with the store's own DSN, read when it connects."""
        return await psycopg.AsyncConnection.connect(read_dsn(dsn_file))

    return create_async_engine("postgresql+psycopg://", async_creator=connect)


@dataclass(frozen=True)
class Shared:
    """What the console needs from single sign-on's settings."""

    issuer: str
    console: str


class ConsoleAuth:
    """suite-auth for the console, built when single sign-on is first seen set up, and again if it changes."""

    def __init__(
        self,
        *,
        shared: Callable[[], Awaitable[dict[str, Any]]],
        client: Callable[[], Awaitable[dict[str, str]]],
        store: Callable[[], Database],
        keys_folder: Callable[[], Path],
        app: Callable[[], Any],
    ) -> None:
        """`shared()` gives single sign-on's issuer and console (or nothing), `client()` asks Turnstile for the
        console's client secret, `store()` is the accounts store and `app()` this Weight Room, which serves the issuer."""
        self.shared, self.client, self.store, self.keys_folder, self.app = shared, client, store, keys_folder, app
        self.built: tuple[Shared, SuiteAuth, Any] | None = None
        self.building = asyncio.Lock()  # one build at a time: each asks Turnstile for a new client secret

    async def configured(self) -> Shared | None:
        """Single sign-on's issuer and console address when both are set and suite-auth is installed; else None."""
        told = await self.shared()
        if not told or not available():
            return None
        return Shared(told["issuer"].rstrip("/"), told["console"].rstrip("/"))

    async def auth(self) -> SuiteAuth | None:
        """suite-auth for the current settings, or None while the console signs people in itself."""
        shared = await self.configured()
        if shared is None:
            return None
        if self.built and self.built[0] == shared:
            return self.built[1]
        async with self.building:
            if self.built and self.built[0] == shared:
                return self.built[1]
            return await self.build(shared)

    async def build(self, shared: Shared) -> SuiteAuth:
        """Register for a new client secret and make suite-auth with it."""
        from sqlalchemy.ext.asyncio import async_sessionmaker
        from suite_auth import SuiteAuth

        registered = await self.client()  # a fresh secret each start: it lives in this process only
        engine = async_engine(self.store())
        http = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app()), base_url=shared.issuer, timeout=10)
        auth = SuiteAuth(
            console_settings(shared, registered, session_secret(self.keys_folder())),
            async_sessionmaker(engine, expire_on_commit=False),
            http,
        )
        if self.built:
            await self.built[2].dispose()
        self.built = (shared, auth, engine)
        return auth

    async def session(self, connection: HTTPConnection) -> Session | None:
        """The browser's console session, kept on the request, or None. Expired sessions are removed."""
        auth = await self.auth()
        sid = connection.cookies.get(SESSION_COOKIE)
        if auth is None or not sid:
            return None
        session = await auth.store.get(sid)
        if session is not None:
            connection.state.suite_session = session
        return session

    async def key(self, connection: HTTPConnection) -> str | None:
        """The person's current access token, refreshed when it is about to expire, or None if signed out.

        Raises suite-common's `DependencyUnavailable` when the issuer does not answer a refresh.
        """
        from suite_auth import IssuerError
        from suite_common.errors import SuiteError

        session = getattr(connection.state, "suite_session", None) or await self.session(connection)
        auth = self.built[1] if self.built else None
        if session is None or auth is None:
            return None
        try:
            return str(await auth.access_token(connection))  # it reads the state and headers alone, which a websocket has too
        except IssuerError:
            return None  # the shared sign-in has ended; suite-auth removed the session
        except SuiteError as problem:
            if problem.code == "unauthenticated":
                return None
            raise

    async def forget(self, connection: HTTPConnection) -> None:
        """Remove the browser's session: Turnstile no longer accepts its token."""
        session = getattr(connection.state, "suite_session", None)
        if session is not None and self.built:
            await self.built[1].store.delete(session.id_hash)

    @staticmethod
    def csrf(connection: HTTPConnection) -> str:
        """The current session's CSRF token, for the page's meta tag and forms; empty without a session."""
        session = getattr(connection.state, "suite_session", None)
        return session.csrf if session is not None else ""

    @staticmethod
    async def csrf_ok(request: Request) -> bool:
        """Whether an unsafe request carries its session's CSRF token, as a header or a form field (AUTH-006)."""
        session = getattr(request.state, "suite_session", None)
        if request.method not in UNSAFE or session is None:
            return True
        sent = request.headers.get(CSRF_HEADER, "")
        if not sent:
            kind = request.headers.get("content-type", "").split(";")[0].strip().lower()
            if kind == "application/x-www-form-urlencoded":
                with contextlib.suppress(UnicodeError, ValueError):
                    sent = parse_qs((await request.body()).decode("utf-8"), max_num_fields=4096).get(CSRF_FIELD, [""])[-1]
            elif kind == "multipart/form-data":
                with contextlib.suppress(Exception):
                    field = (await request.form()).get(CSRF_FIELD)
                    sent = field if isinstance(field, str) else ""
        return bool(sent) and secrets.compare_digest(sent, session.csrf)

    async def sign_out(self, request: Request, back_to: str) -> str | None:
        """End the browser's console session and say where the issuer ends the shared sign-in, or None without one."""
        session = getattr(request.state, "suite_session", None) or await self.session(request)
        if session is None or not self.built:
            return None
        auth = self.built[1]
        await auth.store.delete(session.id_hash)
        try:
            return str(await auth.issuer.end_session_url(session.tokens.id_token, back_to))
        except Exception:  # noqa: BLE001 - the issuer not answering: the console session has still ended
            return None

    def endpoint(self, own_session: Callable[[Request], Awaitable[Response]] | None = None) -> AuthRoutes:
        """An ASGI app to mount at /auth: suite-auth's /auth/login, /auth/callback, /auth/session and /auth/logout.

        Without an issuer, `own_session` answers `GET /auth/session` for the console's own sign-in, so the React
        console reads who is signed in the same way either way."""
        return AuthRoutes(self, own_session)


class AuthRoutes:
    """suite-auth's routes while the console signs in through its issuer; 404 otherwise. Rebuilt when the settings change."""

    def __init__(self, console: ConsoleAuth, own_session: Callable[[Request], Awaitable[Response]] | None = None) -> None:
        """Serve `console`'s suite-auth."""
        self.console = console
        self.own_session = own_session
        self.mounted: tuple[Any, Any] | None = None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Answer one request."""
        auth = await self.console.auth()
        if auth is None and self.own_session and scope["type"] == "http" and scope["path"].rstrip("/").endswith(PREFIX + "/session"):
            await (await self.own_session(Request(scope, receive)))(scope, receive, send)
            return
        if auth is None:
            await Response(
                "Single sign-on is not set up, so the console signs people in itself.", status_code=404, media_type="text/plain"
            )(scope, receive, send)
            return
        if self.mounted is None or self.mounted[0] is not auth:
            self.mounted = (auth, routes_app(auth))
        # Mounted at /auth, but suite-auth's router carries that prefix itself: give it the whole path back.
        root = scope.get("root_path", "")
        whole = dict(scope, root_path=root[: -len(PREFIX)] if root.endswith(PREFIX) else root)
        await self.mounted[1](whole, receive, send)


def console_settings(shared: Shared, registered: dict[str, str], session_key: str) -> Any:
    """suite-common settings for the console's client, from values in hand rather than the environment."""
    from pydantic import SecretStr
    from suite_common.settings import SuiteSettings

    class ConsoleSettings(SuiteSettings):  # type: ignore[misc]
        """The console's client secret comes from Turnstile and its session key from the keys folder."""

        @property
        def oidc_client_secret(self) -> SecretStr | None:
            """The secret Turnstile gave the console's client when Weight Room started."""
            return SecretStr(registered["client_secret"])

        @property
        def session_secret(self) -> SecretStr | None:
            """The key in the keys folder that seals sessions."""
            return SecretStr(session_key)

    return ConsoleSettings.model_construct(
        app_name="owg-console",
        public_url=shared.console,
        oidc_issuer=shared.issuer,
        oidc_client_id=registered["client_id"],
        oidc_scopes=registered["scope"],
    )


def routes_app(auth: SuiteAuth) -> Any:
    """suite-auth's router in a small FastAPI app of its own, with the suite's error answers."""
    from fastapi import FastAPI
    from suite_common.errors import install_error_handlers

    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    install_error_handlers(app)
    auth.install(app)
    return app


def safe_return(path: str) -> str:
    """Only a local path, so a sign-in never returns the browser anywhere else."""
    parts = urlsplit(path)
    if parts.scheme or parts.netloc or not path.startswith("/") or path.startswith("//") or "\\" in path:
        return "/"
    return path
