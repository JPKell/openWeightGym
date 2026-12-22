#!/usr/bin/env bash
# openWeightGym's hook for the suite's nightly backup (galaxy-standards ops/backup/suite-backup.sh,
# docs/backups.md): copies the newest verified recovery sets into the folder the job gives it; the job
# seals the folder with age and copies it to the NAS, USB and VPS. The sets are age-encrypted already.
#
# Installed twice on the control node, as root (Backups guide, "The suite's nightly copies"):
#   /etc/suite/backup.d/openweightgym.sh        the control node's own newest set
#   /etc/suite/backup.d/openweightgym-nodes.sh  each compute node's newest copy (turnstile/node_backups.py)
#   /etc/suite/backup.d/openweightgym.conf      OWG_DATA=/path/to/openWeightGym/data
# so that a node that missed its backup fails on its own line in the job's status, without costing the
# night's copy of the control node. A set older than OWG_BACKUP_MAX_AGE_HOURS (26) counts as missed.
set -euo pipefail
out="${1:?usage: $0 OUTPUT_DIR}"
here="$(dirname "$0")"
conf="${OWG_BACKUP_CONF:-$here/openweightgym.conf}"
# shellcheck disable=SC1090
[ -r "$conf" ] && . "$conf"
: "${OWG_DATA:?set OWG_DATA in $conf}"
case "$(basename "$0" .sh)" in
  *-nodes) part=nodes ;;
  *) part=front ;;
esac
exec python3 -I - "$OWG_DATA/backups" "$out" "$part" "${OWG_BACKUP_MAX_AGE_HOURS:-26}" <<'PY'
import hashlib, json, re, shutil, sys, time
from datetime import datetime
from pathlib import Path

root, out, part, hours = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], float(sys.argv[4])
SET = re.compile(r"[0-9]{8}T[0-9]{6}Z-(?:[a-f0-9]{6}|[a-f0-9]{24})")
ARCHIVE = "archive.tar.gz.age"


def newest(folder):
    """The newest verified set in one folder, as (created, path, manifest), or None."""
    found = []
    for path in folder.iterdir() if folder.is_dir() else ():
        if path.is_symlink() or not path.is_dir() or not SET.fullmatch(path.name) or not (path / ARCHIVE).is_file():
            continue
        try:
            manifest = json.loads((path / "manifest.json").read_text())
            created = datetime.fromisoformat(manifest["created_at"]).timestamp()
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if manifest.get("verification", {}).get("state") == "verified" and manifest.get("archive_sha256"):
            found.append((created, path, manifest))
    return max(found, default=None, key=lambda row: row[0])


def copy(row, target):
    """Copy one set, and check its archive is the one its manifest records."""
    _, path, manifest = row
    target.mkdir(parents=True, mode=0o700)
    for name in (ARCHIVE, "manifest.json"):
        shutil.copy2(path / name, target / name)
    digest = hashlib.sha256()
    with open(target / ARCHIVE, "rb") as data:
        for block in iter(lambda: data.read(1 << 20), b""):
            digest.update(block)
    if digest.hexdigest() != manifest["archive_sha256"]:
        raise SystemExit(f"{path}: the archive does not match its manifest")


problems = []
folders = {"front": root} if part == "front" else {
    node.name: node for node in sorted((root / "nodes").iterdir()) if node.is_dir() and not node.is_symlink()
} if (root / "nodes").is_dir() else {}
if not folders:
    problems.append("no node copies yet" if part == "nodes" else f"no backups in {root}")
for name, folder in folders.items():
    row = newest(folder)
    if row is None:
        problems.append(f"{name}: no verified set")
        continue
    copy(row, out / name / row[1].name)
    if time.time() - row[0] > hours * 3600:
        problems.append(f"{name}: newest verified set {row[1].name} is older than {hours:g} hours")
if problems:
    print("; ".join(problems), file=sys.stderr)
    raise SystemExit(1)
PY
