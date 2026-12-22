"""The suite nightly job's hook: copies the newest verified sets, and fails each part on its own."""

import hashlib
import json
import shutil
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def make_set(folder, backup_id, hours_old, content=b"age-encryption.org/v1\nsealed"):
    """One published set: its archive and the sidecar manifest."""
    path = folder / backup_id
    path.mkdir(parents=True)
    (path / "archive.tar.gz.age").write_bytes(content)
    created = (datetime.now(UTC) - timedelta(hours=hours_old)).isoformat()
    (path / "manifest.json").write_text(
        json.dumps(
            {
                "id": backup_id,
                "created_at": created,
                "verification": {"state": "verified"},
                "archive_sha256": hashlib.sha256(content).hexdigest(),
            }
        )
    )
    return path


def install(tmp_path):
    """The script installed under both names beside its configuration, as on the control node."""
    hooks = tmp_path / "backup.d"
    hooks.mkdir()
    for name in ("openweightgym.sh", "openweightgym-nodes.sh"):
        shutil.copy2(ROOT / "scripts" / "suite-backup-hook.sh", hooks / name)
    (hooks / "openweightgym.conf").write_text(f"OWG_DATA={tmp_path / 'data'}\n")
    return hooks


def run(hook, out):
    out.mkdir()
    return subprocess.run([str(hook), str(out)], capture_output=True, text=True)


def test_each_part_copies_its_newest_verified_set(tmp_path):
    backups = tmp_path / "data" / "backups"
    make_set(backups, "20261221T080000Z-aaaaaa", 25)
    make_set(backups, "20261222T080000Z-bbbbbb", 1)
    make_set(backups / "nodes" / "jpk-main", "20261222T080000Z-cccccc", 1)
    hooks = install(tmp_path)
    front, nodes = run(hooks / "openweightgym.sh", tmp_path / "front"), run(hooks / "openweightgym-nodes.sh", tmp_path / "nodes")
    assert front.returncode == 0 and nodes.returncode == 0, front.stderr + nodes.stderr
    assert sorted(p.relative_to(tmp_path / "front").as_posix() for p in (tmp_path / "front").rglob("*") if p.is_file()) == [
        "front/20261222T080000Z-bbbbbb/archive.tar.gz.age",
        "front/20261222T080000Z-bbbbbb/manifest.json",
    ]
    assert (tmp_path / "nodes" / "jpk-main" / "20261222T080000Z-cccccc" / "archive.tar.gz.age").is_file()


def test_a_node_that_missed_its_backup_fails_only_the_nodes_part(tmp_path):
    backups = tmp_path / "data" / "backups"
    make_set(backups, "20261222T080000Z-bbbbbb", 1)
    make_set(backups / "nodes" / "jpk-main", "20261219T080000Z-cccccc", 72)
    hooks = install(tmp_path)
    assert run(hooks / "openweightgym.sh", tmp_path / "front").returncode == 0
    nodes = run(hooks / "openweightgym-nodes.sh", tmp_path / "nodes")
    assert nodes.returncode == 1 and "jpk-main" in nodes.stderr and "older than 26 hours" in nodes.stderr


def test_an_archive_that_does_not_match_its_manifest_fails(tmp_path):
    backups = tmp_path / "data" / "backups"
    path = make_set(backups, "20261222T080000Z-bbbbbb", 1)
    (path / "archive.tar.gz.age").write_bytes(b"changed")
    hooks = install(tmp_path)
    done = run(hooks / "openweightgym.sh", tmp_path / "front")
    assert done.returncode == 1 and "does not match" in done.stderr


def test_no_node_copies_yet_is_a_failure_to_notice(tmp_path):
    make_set(tmp_path / "data" / "backups", "20261222T080000Z-bbbbbb", 1)
    done = run(install(tmp_path) / "openweightgym-nodes.sh", tmp_path / "nodes")
    assert done.returncode == 1 and "no node copies yet" in done.stderr
