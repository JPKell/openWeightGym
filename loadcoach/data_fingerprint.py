"""Fingerprint an installation's data, read-only, so a deploy can be shown to lose nothing (migration phase 0).

    owg data-fingerprint [--output FILE] [--content]
    owg data-fingerprint --compare BEFORE.json AFTER.json

For every SQLite database under `data/`: each table's row count and the SHA-256 of its rows in a fixed order.
For every other folder under `data/`, and for `models/` and `keys/`: the number of files, their total size and
the SHA-256 of the sorted list of relative paths and sizes (`--content` hashes the files themselves, slowly for
models). For the settings files the machine owns (`settings/*.toml`): the SHA-256 of each file. Nothing is
written to the installation; databases are opened read-only. Key files are listed by name and size only.

`--compare` reports what differs between two fingerprints. Running services keep writing (the event log,
telemetry, observation spans), so counts may grow between the two; a table or folder that shrinks or
disappears is marked LOST? and makes the comparison fail (exit 1).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any

DATABASE_SUFFIXES = (".db", ".sqlite", ".sqlite3")
SKIPPED_SUFFIXES = ("-wal", "-shm", "-journal", ".lock")


def quoted(name: str) -> str:
    """An SQLite identifier, quoted."""
    return '"' + name.replace('"', '""') + '"'


def encoded(value: object) -> object:
    """A cell as JSON can hold it."""
    return value.hex() if isinstance(value, bytes) else value


def table_fingerprint(connection: sqlite3.Connection, table: str) -> dict[str, Any]:
    """Row count and SHA-256 of one table's rows, ordered by rowid or, without one, by every column."""
    columns = [row[1] for row in connection.execute(f"PRAGMA table_info({quoted(table)})")]
    without_rowid = bool(
        connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? AND sql LIKE '%WITHOUT ROWID%'", (table,)).fetchone()
    )
    order = ", ".join(quoted(column) for column in columns) if without_rowid else "rowid"
    digest, count = hashlib.sha256(), 0
    for row in connection.execute(f"SELECT * FROM {quoted(table)} ORDER BY {order}"):
        digest.update(json.dumps([encoded(value) for value in row], default=repr).encode())
        digest.update(b"\n")
        count += 1
    return {"rows": count, "sha256": digest.hexdigest()}


def database_fingerprint(path: Path) -> dict[str, Any]:
    """Every table of one SQLite database, opened read-only."""
    connection = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30)
    try:
        tables = [
            row[0]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        ]
        return {"tables": {table: table_fingerprint(connection, table) for table in tables}}
    except sqlite3.DatabaseError as problem:
        return {"error": type(problem).__name__}
    finally:
        connection.close()


def folder_fingerprint(folder: Path, content: bool) -> dict[str, Any]:
    """Files, total size and a digest of the sorted (path, size) list, or of the contents with `content`."""
    digest, files, size = hashlib.sha256(), 0, 0
    for path in sorted(item for item in folder.rglob("*") if item.is_file() and not item.is_symlink()):
        if path.name.endswith(SKIPPED_SUFFIXES):
            continue
        relative, length = path.relative_to(folder).as_posix(), path.stat().st_size
        digest.update(f"{relative}\0{length}\n".encode())
        if content:
            with path.open("rb") as stream:
                for block in iter(lambda: stream.read(1 << 20), b""):
                    digest.update(block)
        files, size = files + 1, size + length
    return {"files": files, "bytes": size, "sha256": digest.hexdigest(), "content": content}


def fingerprint(root: Path, content: bool = False) -> dict[str, Any]:
    """The whole installation's data."""
    data = root / "data"
    result: dict[str, Any] = {
        "root": str(root),
        "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "databases": {},
        "folders": {},
        "settings": {},
    }
    if data.is_dir():
        for path in sorted(data.rglob("*")):
            if path.is_file() and path.suffix in DATABASE_SUFFIXES and not path.is_symlink():
                result["databases"][path.relative_to(root).as_posix()] = database_fingerprint(path)
        for folder in sorted(item for item in data.iterdir() if item.is_dir()):
            result["folders"][folder.relative_to(root).as_posix()] = folder_fingerprint(folder, content)
    for name in ("models", "keys"):
        if (root / name).is_dir():
            result["folders"][name] = folder_fingerprint(root / name, content and name != "keys")
    for path in sorted((root / "settings").glob("*.toml")):
        result["settings"][path.relative_to(root).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def compare(before: dict[str, Any], after: dict[str, Any]) -> tuple[list[str], bool]:
    """Lines describing what changed, and whether anything looks lost."""
    lines, lost = [], False
    for database, was in sorted(before["databases"].items()):
        now = after["databases"].get(database)
        if now is None:
            lines.append(f"LOST? {database}: database missing")
            lost = True
            continue
        for table, old in sorted(was.get("tables", {}).items()):
            new = now.get("tables", {}).get(table)
            if new is None:
                lines.append(f"LOST? {database} {table}: table missing")
                lost = True
            elif new["rows"] < old["rows"]:
                lines.append(f"LOST? {database} {table}: {old['rows']} -> {new['rows']} rows")
                lost = True
            elif new != old:
                lines.append(f"changed {database} {table}: {old['rows']} -> {new['rows']} rows")
        for table in sorted(set(now.get("tables", {})) - set(was.get("tables", {}))):
            lines.append(f"new {database} {table}")
    for database in sorted(set(after["databases"]) - set(before["databases"])):
        lines.append(f"new {database}")
    for folder, old in sorted(before["folders"].items()):
        new = after["folders"].get(folder)
        if new is None or new["files"] < old["files"]:
            lines.append(f"LOST? {folder}: {old['files']} -> {new['files'] if new else 0} files")
            lost = True
        elif new != old:
            lines.append(f"changed {folder}: {old['files']} -> {new['files']} files, {old['bytes']} -> {new['bytes']} bytes")
    for path, old in sorted(before["settings"].items()):
        new = after["settings"].get(path)
        if new is None:
            lines.append(f"LOST? {path}: settings file missing")
            lost = True
        elif new != old:
            lines.append(f"changed {path}")
    return lines, lost


def main(argv: list[str] | None = None) -> int:
    """Print or write a fingerprint, or compare two."""
    parser = argparse.ArgumentParser(prog="owg data-fingerprint", description=__doc__.splitlines()[0])
    parser.add_argument("--root", default=str(Path(__file__).resolve().parents[1]), help="the installation (default: this checkout)")
    parser.add_argument("--output", help="write the fingerprint here instead of printing it")
    parser.add_argument("--content", action="store_true", help="hash file contents too (slow for models)")
    parser.add_argument("--compare", nargs=2, metavar=("BEFORE", "AFTER"), help="compare two fingerprints")
    asked = parser.parse_args(argv)
    if asked.compare:
        before, after = (json.loads(Path(name).read_text()) for name in asked.compare)
        lines, lost = compare(before, after)
        print("\n".join(lines) or "No difference.")
        return 1 if lost else 0
    text = json.dumps(fingerprint(Path(asked.root), asked.content), indent=1) + "\n"
    if asked.output:
        Path(asked.output).write_text(text)
        print(f"Wrote {asked.output}")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
