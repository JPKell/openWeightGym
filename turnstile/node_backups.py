"""Copies of the compute nodes' verified backup archives, kept on the control node.

A node's recovery set is made and checked on the node (`loadcoach/backups.py`). So that it outlives the
node's disk, the control node fetches the encrypted archive right after it verifies (a scheduled backup,
or **Back up selected nodes** on System → Backups) and keeps it under `data/backups/nodes/NODE/ID/`,
where the suite's nightly job collects it (`scripts/suite-backup-hook.sh`). Only ciphertext moves: the
node's signed answer proves where it came from, and the bytes must match the manifest's
`archive_sha256`. Each node's copies keep the same number of sets as the backup asked for.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import shutil
from pathlib import Path
from typing import Any, Awaitable, Callable

from loadcoach.backup_crypto import ARCHIVE, private_directory
from loadcoach.backups import BACKUP_ID, backup_root, rotate

NODE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
# A node's archive holds its databases and settings, not model files; this bounds a broken answer.
MOST = 16 * 1024**3
Ask = Callable[..., Awaitable[Any]]


def node_root(data: str | Path, node: str) -> Path:
    """Where the control node keeps one node's copies."""
    if not NODE.fullmatch(node) or node in {".", ".."}:
        raise ValueError(f"Not a node name: {node!r}")
    return backup_root(data) / "nodes" / node


def _publish(root: Path, backup_id: str, archive: bytes, manifest: dict[str, Any]) -> None:
    """Write one copy beside the others, whole or not at all, then rotate."""
    work = root / f".{backup_id}-copy"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(mode=0o700)
    for name, content in ((ARCHIVE, archive), ("manifest.json", (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode())):
        descriptor = os.open(work / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "wb") as out:
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
    target = root / backup_id
    if target.exists():
        shutil.rmtree(target)
    work.rename(target)


async def keep(ask: Ask, user: Any, node: str, backup_id: str, data: str | Path, retention: int) -> str:
    """Fetch one verified node archive into the control node's copies; a short note of what happened.

    Raises ValueError (or OSError) when there is nothing to keep or the bytes are not the ones recorded.
    """
    if not BACKUP_ID.fullmatch(backup_id):
        raise ValueError("Not a recovery-set ID.")
    root = node_root(data, node)
    answer = await ask(user, "GET", f"/loadcoach/backups/{backup_id}", machine=node)
    if answer is None or answer.status_code != 200:
        raise ValueError("the node did not return the set's manifest")
    manifest = answer.json()
    expected = manifest.get("archive_sha256")
    if manifest.get("id") != backup_id or manifest.get("verification", {}).get("state") != "verified" or not isinstance(expected, str):
        raise ValueError("the node's set is not verified")
    present = root / backup_id / ARCHIVE
    if present.is_file() and await asyncio.to_thread(lambda: hashlib.sha256(present.read_bytes()).hexdigest()) == expected:
        return "already copied to the control node"
    answer = await ask(user, "GET", f"/loadcoach/backups/{backup_id}/archive", machine=node, timeout=900)
    if answer is None or answer.status_code != 200:
        raise ValueError("the node did not send the archive")
    archive = answer.content
    if len(archive) > MOST or hashlib.sha256(archive).hexdigest() != expected:
        raise ValueError("the archive does not match its manifest")
    kept = {**manifest, "copy": {"from": node, "of": "the node's verified archive, byte for byte"}}

    def store() -> None:
        """Make each folder owner-only, publish the copy and drop the oldest."""
        for folder in (root.parent.parent, root.parent, root):
            private_directory(folder)
        _publish(root, backup_id, archive, kept)
        rotate(root, retention)

    await asyncio.to_thread(store)
    return "copied to the control node"
