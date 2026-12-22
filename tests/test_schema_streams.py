"""Every schema stream the code migrates is in db.schemas.STREAMS, so backups, exports and verified
transfers know it. The phone store's `loadcoach.telephone` was missing: a transfer of the accounts
store refused it as "an unknown or renamed schema migration" (phase 8 rehearsal, 2026-12-22)."""

import re
import subprocess
from pathlib import Path

from db.schemas import STREAMS

ROOT = Path(__file__).resolve().parent.parent
CALL = re.compile(r"""\bmigrate\([^)]*?['"]([a-z_]+\.[a-z_.]+)['"]""")


def test_every_migrated_stream_is_registered():
    listed = subprocess.run(["git", "ls-files", "*.py"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    named = {
        (path, stream)
        for path in listed
        if not path.startswith("tests/")
        for stream in CALL.findall((ROOT / path).read_text(errors="replace"))
    }
    assert named, "the scan found no migrate() calls"
    missing = sorted((path, stream) for path, stream in named if stream not in STREAMS)
    assert not missing, missing


def test_a_transfer_accepts_a_store_with_the_phone_tables(tmp_path):
    """The accounts store with its phone tables passes the transfer's schema check."""
    from db.database import Database
    from db.migrations import run
    from db.schemas import TELEPHONE
    from db.transfer import reader, schema_streams

    store = Database.sqlite(tmp_path / "accounts.db", "accounts")
    with store.connection() as connection:
        run(store, connection, "loadcoach.users", STREAMS["loadcoach.users"])
        run(store, connection, "loadcoach.telephone", TELEPHONE)
        connection.commit()
    with reader(store) as original:
        assert schema_streams(original)["loadcoach.telephone"] == len(TELEPHONE)


def test_a_transfer_creates_tables_before_the_foreign_keys_that_name_them():
    """PostgreSQL checks a foreign key's table at creation: the phone tables key on users and keys."""
    from db.transfer import creation_order

    order = creation_order({"loadcoach.telephone": 2, "loadcoach.users": len(STREAMS["loadcoach.users"]), "loadcoach.log": 1})
    assert order.index("loadcoach.users") < order.index("loadcoach.telephone")
    every = {stream: len(migrations) for stream, migrations in STREAMS.items()}
    full = creation_order(every)
    assert sorted(full) == sorted(every) and full[-1] == "loadcoach.retirement"


def test_a_transfer_replaces_the_rows_a_migration_seeds(tmp_path):
    """sso_console's migration inserts its one row; the transfer copies the source's in its place."""
    from db.database import Database
    from db.migrations import run
    from db.transfer import copy_store, reader

    source = Database.sqlite(tmp_path / "accounts.db", "accounts")
    with source.connection() as connection:
        run(source, connection, "loadcoach.users", STREAMS["loadcoach.users"])
        run(source, connection, "turnstile.sso", STREAMS["turnstile.sso"])
        connection.execute("UPDATE sso_console SET groups = ? WHERE id = 1", ('["staff"]',))
        connection.commit()
    target = Database.sqlite(tmp_path / "copy.db", "accounts")
    assert copy_store(source, target)["state"] == "verified"
    with reader(target) as copied:
        assert copied.execute("SELECT id, groups FROM sso_console").fetchall() == [(1, '["staff"]')]
