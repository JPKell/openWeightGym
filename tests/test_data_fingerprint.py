"""owg data-fingerprint: read-only table and folder fingerprints, and a comparison that catches loss."""

import json
import sqlite3

from loadcoach.data_fingerprint import fingerprint, main


def installation(root):
    (root / "data" / "shared").mkdir(parents=True)
    (root / "keys").mkdir()
    (root / "settings").mkdir()
    (root / "models").mkdir()
    with sqlite3.connect(root / "data" / "accounts.db") as db:
        db.execute("CREATE TABLE events (id INTEGER PRIMARY KEY, what TEXT, blob BLOB)")
        db.execute("CREATE TABLE pairs (a TEXT, b TEXT, PRIMARY KEY (a, b)) WITHOUT ROWID")
        db.executemany("INSERT INTO events (what, blob) VALUES (?, ?)", [("one", b"\x00"), ("two", None)])
        db.execute("INSERT INTO pairs VALUES ('x', 'y')")
    (root / "data" / "shared" / "a.png").write_bytes(b"png")
    (root / "keys" / "machine.key").write_text("secret-key-material")
    (root / "settings" / "weightroom.toml").write_text('site_name = "x"\n')
    (root / "models" / "tiny.gguf").write_bytes(b"gguf")


def test_fingerprint_is_stable_read_only_and_keeps_secrets_out(tmp_path):
    installation(tmp_path)
    database = tmp_path / "data" / "accounts.db"
    before = database.stat()
    first, second = fingerprint(tmp_path), fingerprint(tmp_path)
    assert first["databases"] == second["databases"] and first["folders"] == second["folders"]
    tables = first["databases"]["data/accounts.db"]["tables"]
    assert {name: table["rows"] for name, table in tables.items()} == {"events": 2, "pairs": 1}
    assert first["folders"]["data/shared"]["files"] == 1 and first["folders"]["models"]["bytes"] == 4
    assert first["folders"]["keys"]["content"] is False and "secret-key-material" not in json.dumps(first)
    assert list(first["settings"]) == ["settings/weightroom.toml"]
    after = database.stat()
    assert (after.st_size, after.st_mtime_ns) == (before.st_size, before.st_mtime_ns)
    assert not (tmp_path / "data" / "accounts.db-wal").exists()


def test_compare_reports_growth_and_fails_on_loss(tmp_path, capsys):
    installation(tmp_path)
    before = tmp_path / "before.json"
    assert main(["--root", str(tmp_path), "--output", str(before)]) == 0
    with sqlite3.connect(tmp_path / "data" / "accounts.db") as db:
        db.execute("INSERT INTO events (what) VALUES ('three')")
    grown = tmp_path / "grown.json"
    main(["--root", str(tmp_path), "--output", str(grown)])
    capsys.readouterr()
    assert main(["--compare", str(before), str(grown)]) == 0
    assert "changed data/accounts.db events: 2 -> 3 rows" in capsys.readouterr().out
    with sqlite3.connect(tmp_path / "data" / "accounts.db") as db:
        db.execute("DELETE FROM events WHERE id < 3")
    (tmp_path / "data" / "shared" / "a.png").unlink()
    shrunk = tmp_path / "shrunk.json"
    main(["--root", str(tmp_path), "--output", str(shrunk)])
    capsys.readouterr()
    assert main(["--compare", str(before), str(shrunk)]) == 1
    said = capsys.readouterr().out
    assert "LOST? data/accounts.db events: 2 -> 1 rows" in said and "LOST? data/shared: 1 -> 0 files" in said
