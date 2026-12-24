"""The console's suite-auth pieces on their own: its session key, its forms' CSRF field and its session store."""

import asyncio
import os
import stat

import pytest

from db.alembic_history import upgrade as alembic_upgrade
from db.database import Database
from db.models_source import streams
from weightroom import console_auth
from weightroom.app import with_csrf_fields


def test_the_session_key_is_made_once_and_only_its_owner_may_read_it(tmp_path):
    first = console_auth.session_secret(tmp_path / "keys")
    again = console_auth.session_secret(tmp_path / "keys")
    mode = stat.S_IMODE(os.stat(tmp_path / "keys" / console_auth.SECRET_FILE).st_mode)
    assert first == again and len(first) >= 64 and mode == 0o600


def test_every_post_form_carries_the_csrf_field_and_no_other_form_does():
    html = b'<form method="post" action="/x"><form method=get action="/y"><FORM class="a" METHOD=POST><form action="/z">'
    sent = with_csrf_fields(html, 'a"b').decode()
    assert sent.count('<input type="hidden" name="csrf_token" value="a&quot;b">') == 2
    assert '<form method=get action="/y"><FORM' in sent and sent.endswith('<form action="/z">')


def test_only_a_local_path_is_a_place_to_return_to():
    assert [console_auth.safe_return(path) for path in ("/chat?x=1", "//evil.example", "https://evil.example/", "\\\\x", "chat")] == [
        "/chat?x=1",
        "/",
        "/",
        "/",
        "/",
    ]


def sessions_on(database):
    """A suite-auth session store on this accounts store, made current as Turnstile leaves it."""
    from sqlalchemy.ext.asyncio import async_sessionmaker
    from suite_auth import SessionStore
    from suite_auth.crypto import Sealer

    alembic_upgrade(database, streams("accounts"))
    engine = console_auth.async_engine(database)
    return engine, SessionStore(async_sessionmaker(engine, expire_on_commit=False), Sealer("k" * 64, "session-tokens"))


def round_trip(database):
    """Create, read, refresh and end a session, as the console does."""
    from suite_auth import TokenSet

    engine, store = sessions_on(database)

    async def run():
        sid, made = await store.create({"sub": "s1", "name": "pat", "groups": ["plain"]}, TokenSet("lc_one", 0, "owgr_one", "id"))
        read = await store.get(sid)

        async def refresh(tokens):
            return TokenSet("lc_two", 9e9, "owgr_two", tokens.id_token)

        renewed = await store.refresh_tokens(read.id_hash, refresh)
        again = await store.get(sid)
        await store.delete(read.id_hash)
        gone = await store.get(sid)
        await engine.dispose()
        return made, read, renewed, again, gone

    made, read, renewed, again, gone = asyncio.run(run())
    assert read.claims["name"] == "pat" and read.csrf == made.csrf and read.tokens.access_token == "lc_one"
    assert renewed.access_token == again.tokens.access_token == "lc_two" and gone is None


def test_sessions_live_in_the_sqlite_accounts_store(tmp_path):
    round_trip(Database.sqlite(tmp_path / "accounts.db"))


def test_sessions_live_in_the_postgresql_accounts_store():
    dsn_file = os.environ.get("SUITE_TEST_POSTGRES_DSN_FILE")
    if not dsn_file:
        pytest.skip("set SUITE_TEST_POSTGRES_DSN_FILE to run PostgreSQL repository contracts")
    database = Database.postgresql(dsn_file, "test-postgresql", "test PostgreSQL")
    with database.connection() as connection:
        connection.execute("DROP SCHEMA IF EXISTS public CASCADE")
        connection.execute("CREATE SCHEMA public")
        connection.commit()
    round_trip(database)
