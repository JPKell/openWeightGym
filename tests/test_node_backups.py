"""The control node's copies of node archives: byte for byte, checked against the manifest, rotated, owner-only."""

import asyncio
import hashlib
import json

import httpx
import pytest

from loadcoach.backup_crypto import ARCHIVE
from loadcoach.backups import new_id
from turnstile import node_backups


class Node:
    """A node answering the manifest and archive routes, as LoadCoach does."""

    def __init__(self):
        self.sets, self.calls = {}, []

    def make(self, stamp, content=b"age-encryption.org/v1\nciphertext", **manifest):
        backup_id = new_id(stamp, b"\x01\x02\x03")
        self.sets[backup_id] = (
            content,
            {"id": backup_id, "verification": {"state": "verified"}, "archive_sha256": hashlib.sha256(content).hexdigest(), **manifest},
        )
        return backup_id

    async def ask(self, user, method, where, body=b"", port=None, machine="", timeout=30):
        self.calls.append(where)
        backup_id = where.split("/")[3]
        if backup_id not in self.sets:
            return httpx.Response(404, json={})
        content, manifest = self.sets[backup_id]
        return httpx.Response(200, content=content) if where.endswith("/archive") else httpx.Response(200, json=manifest)


def keep(node, backup_id, data, retention=3, name="jpk-main"):
    return asyncio.run(node_backups.keep(node.ask, None, name, backup_id, data, retention))


def test_a_verified_archive_is_copied_once_owner_only(tmp_path):
    node = Node()
    made = node.make(1_700_000_000)
    assert keep(node, made, tmp_path) == "copied to the control node"
    folder = tmp_path / "backups" / "nodes" / "jpk-main" / made
    assert (folder / ARCHIVE).read_bytes() == node.sets[made][0]
    assert json.loads((folder / "manifest.json").read_text())["copy"]["from"] == "jpk-main"
    for path in (tmp_path / "backups", tmp_path / "backups" / "nodes", folder.parent, folder):
        assert oct(path.stat().st_mode & 0o777) == "0o700", path
    assert oct((folder / ARCHIVE).stat().st_mode & 0o777) == "0o600"
    assert keep(node, made, tmp_path) == "already copied to the control node"
    assert [call for call in node.calls if call.endswith("/archive")] == [f"/loadcoach/backups/{made}/archive"]


def test_bytes_that_do_not_match_the_manifest_are_not_kept(tmp_path):
    node = Node()
    made = node.make(1_700_000_000)
    node.sets[made] = (b"something else", node.sets[made][1])
    with pytest.raises(ValueError, match="does not match"):
        keep(node, made, tmp_path)
    assert not (tmp_path / "backups" / "nodes" / "jpk-main" / made).exists()


def test_an_unverified_or_missing_set_is_refused(tmp_path):
    node = Node()
    made = node.make(1_700_000_000, verification={"state": "failed"})
    with pytest.raises(ValueError, match="not verified"):
        keep(node, made, tmp_path)
    with pytest.raises(ValueError, match="manifest"):
        keep(node, new_id(1_700_000_005, b"\x09\x09\x09"), tmp_path)
    with pytest.raises(ValueError, match="node name"):
        keep(node, made, tmp_path, name="../front")


def test_each_nodes_copies_keep_the_backups_retention(tmp_path):
    node = Node()
    made = [node.make(1_700_000_000 + day * 86400, created_at=f"2023-11-{14 + day}T00:00:00+00:00") for day in range(4)]
    for backup_id in made:
        keep(node, backup_id, tmp_path, retention=2)
    kept = sorted(path.name for path in (tmp_path / "backups" / "nodes" / "jpk-main").iterdir())
    assert kept == sorted(made[-2:])
