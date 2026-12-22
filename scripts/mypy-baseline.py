#!/usr/bin/env python3
"""Hold old code to its mypy errors today: a file may not get more than the baseline says.

    python scripts/mypy-baseline.py            check (CI, `make ci`): fails when any file has more errors than
                                               scripts/mypy-baseline.json, or has errors and is not listed
    python scripts/mypy-baseline.py --update   rewrite the baseline after errors were fixed (it only shrinks;
                                               refused when a count would grow)
    python scripts/mypy-baseline.py --init     write the first baseline

New modules are checked with `strict` and no baseline (`[[tool.mypy.overrides]]` in pyproject.toml), so
they stay at zero. Run it with the locked environment: `uv run --group lint python scripts/mypy-baseline.py`.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASELINE = ROOT / "scripts" / "mypy-baseline.json"
PACKAGES = [
    "loadcoach",
    "db",
    "turnstile",
    "toollocker",
    "spotter",
    "voice",
    "weightroom",
    "mirrorwall",
    "soundroom",
    "engines",
    "plugins",
    "benchmarks",
    "developer_tools",
]
ERROR = re.compile(r"^(?P<file>[^:\n]+\.py):\d+(?::\d+)?: error: ")


def counts() -> Counter[str]:
    """Errors per file from one mypy run over the packages."""
    run = subprocess.run(
        [sys.executable, "-m", "mypy", "--no-error-summary", "--no-pretty", *PACKAGES], cwd=ROOT, capture_output=True, text=True
    )
    if run.returncode not in (0, 1):
        sys.exit(f"mypy failed to run:\n{run.stdout}{run.stderr}")
    return Counter(match["file"] for line in run.stdout.splitlines() if (match := ERROR.match(line)))


def main() -> int:
    """Check, initialise or shrink the baseline, as the arguments say; the exit code is for CI."""
    now = counts()
    if "--init" in sys.argv or "--update" in sys.argv:
        old = json.loads(BASELINE.read_text()) if BASELINE.exists() and "--update" in sys.argv else {}
        grown = {name: (old.get(name, 0), n) for name, n in now.items() if "--update" in sys.argv and n > old.get(name, 0)}
        if grown:
            print("The baseline only shrinks. These files have more errors than it allows:")
            for name, (before, after) in sorted(grown.items()):
                print(f"  {name}: {before} -> {after}")
            return 1
        BASELINE.write_text(json.dumps(dict(sorted(now.items())), indent=1) + "\n")
        print(f"Wrote {BASELINE.relative_to(ROOT)}: {sum(now.values())} errors in {len(now)} files.")
        return 0
    allowed: dict[str, int] = json.loads(BASELINE.read_text())
    worse = {name: (allowed.get(name, 0), n) for name, n in now.items() if n > allowed.get(name, 0)}
    for name, (before, after) in sorted(worse.items()):
        print(f"{name}: {after} mypy errors, baseline {before}")
    better = sum(allowed[name] - now.get(name, 0) for name in allowed if now.get(name, 0) < allowed[name])
    if worse:
        print("Fix the new errors (`python -m mypy <file>`). The baseline never grows.")
        return 1
    print(
        f"mypy: no file is worse than the baseline ({sum(now.values())} errors in {len(now)} files)."
        + (f" {better} fewer than the baseline: run with --update." if better else "")
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
