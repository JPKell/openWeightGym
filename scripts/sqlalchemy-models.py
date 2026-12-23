#!/usr/bin/env python3
"""Write db/models.py, SQLAlchemy tables of the front's stores, or check it (--check) (phase 8).

Needs an empty PostgreSQL the caller owns: --dsn-file names an owner-only file with its DSN (a role that
may create databases). One scratch database per store is made, reflected and dropped.
"""

from __future__ import annotations

import argparse
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
TARGET = ROOT / "db/models.py"


def build(dsn_file: str) -> str:
    """The generated module, from scratch databases next to the one `dsn_file` names."""
    from psycopg import conninfo, sql

    from db.database import Database
    from db.models_source import generate

    base = Database.postgresql(dsn_file, "models", "models")
    made: list[str] = []
    scratch = Path(dsn_file).with_name(f".models-{uuid.uuid4().hex}")
    scratch.mkdir(mode=0o700)
    try:
        with base.connection() as admin:
            admin.raw.autocommit = True
            dsn = conninfo.conninfo_to_dict(Path(dsn_file).read_text().strip())

            def database_for(store: str) -> Database:
                """A new empty scratch database for one store."""
                name = f"owg_models_{store}_{uuid.uuid4().hex[:8]}"
                admin.raw.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
                made.append(name)
                file = scratch / store
                file.write_text(conninfo.make_conninfo(**{**dsn, "dbname": name}))
                file.chmod(0o600)
                return Database.postgresql(file, store, store)

            source = generate(database_for)
            for name in made:
                admin.raw.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))
    finally:
        for file in scratch.iterdir():
            file.unlink()
        scratch.rmdir()
    return format_source(source)


def format_source(source: str) -> str:
    """The module as `ruff format` writes it."""
    import shutil
    import subprocess

    ruff = shutil.which("ruff") or str(Path(sys.executable).with_name("ruff"))
    return subprocess.run(
        [ruff, "format", "--stdin-filename", str(TARGET), "-"], input=source, capture_output=True, text=True, check=True
    ).stdout


def main() -> int:
    """Write db/models.py, or with --check say whether it is current."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn-file", required=True, help="owner-only file with a PostgreSQL DSN")
    parser.add_argument("--check", action="store_true", help="fail if db/models.py is not current")
    asked = parser.parse_args()
    source = build(asked.dsn_file)
    if asked.check:
        if TARGET.read_text() != source:
            print("db/models.py is out of date: run scripts/sqlalchemy-models.py --dsn-file FILE", file=sys.stderr)
            return 1
        return 0
    TARGET.write_text(source)
    print(f"Wrote {TARGET.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
