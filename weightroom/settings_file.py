"""Changing one value in a TOML settings file while keeping every comment and line around it.

Used by the installer, which fills in a machine's settings from the examples, and by pairing,
which records a GPU node that joined. Every write of a settings file goes through `save_settings`.
Standard library only: the installer may run this before
openWeightGym's own Python environment exists.
"""

from __future__ import annotations

import json
import os
import re
import stat
import tempfile
import time
import tomllib
from pathlib import Path


def save_settings(path: Path, text: str, reason: str) -> bool:
    """Validate and atomically replace changed settings, retaining their mode and a private backup.

    Its plain keys are written to the file's `.env` instead, the only place the programs read them
    (loadcoach/suite_settings.py); a changed `.env` keeps its own private backup."""
    from loadcoach import suite_settings

    original = path.read_text()
    if text == original:
        return False
    tomllib.loads(text)
    env = suite_settings.env_path(path)
    before = env.read_bytes() if env.is_file() else None
    text = suite_settings.moved_out(path, text)
    after = env.read_bytes() if env.is_file() else None
    if before is not None and after != before:  # the plain keys' previous values, kept privately as the TOML's are
        kept = env.with_name(env.name + f".before-{reason}-{time.time_ns()}")
        with os.fdopen(os.open(kept, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as output:
            output.write(before)
    if text == original:
        return before != after
    backup = path.with_name(path.name + f".before-{reason}-{time.time_ns()}")
    with os.fdopen(os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as output:
        output.write(path.read_bytes())
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as output:
        pending = Path(output.name)
        try:
            os.fchmod(output.fileno(), stat.S_IMODE(path.stat().st_mode))
            output.write(text)
            output.flush()
            os.replace(pending, path)
        finally:
            pending.unlink(missing_ok=True)
    return True


def toml_value(value: object) -> str:
    """One value written as TOML."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, str):
        return json.dumps(value)
    if isinstance(value, list):
        return "[" + ", ".join(toml_value(item) for item in value) + "]"
    raise TypeError(f"cannot write {value!r} as TOML")


def set_toml_value(text: str, dotted: str, value: object) -> str:
    """Set one key of one table, keeping every other line and comment as it was.

    The key's own line is replaced; failing that, a commented-out example of it; failing that, it
    is added at the end of its table. Only single-line values are replaced.
    """
    table, _, key = dotted.rpartition(".")
    lines = text.splitlines(keepends=True)
    current, start, end, found, commented = "", 0, None, None, None
    for number, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith("[") and not stripped.startswith("[["):
            if current == table and end is None and number:
                end = number
            current = stripped.strip("[]").strip()
            if current == table:
                start, end = number + 1, None
            continue
        if current != table:
            continue
        if re.match(rf"{re.escape(key)}\s*=", stripped) and found is None:
            found = number
        elif re.match(rf"#\s*{re.escape(key)}\s*=", stripped) and commented is None:
            commented = number
    if current == table and end is None:
        end = len(lines)
    if not table:
        end = next((number for number, line in enumerate(lines) if line.strip().startswith("[")), len(lines))
    written = f"{key} = {toml_value(value)}\n"
    if found is not None:
        old = lines[found].split("=", 1)[1].strip()
        if old.count("[") != old.count("]"):
            raise ValueError(f"{dotted} spans several lines; set it by hand")
        lines[found] = written
    elif commented is not None and (not table or start <= commented < (end or len(lines))):
        lines[commented] = written
    elif end is not None:
        while end > start and not lines[end - 1].strip():  # after the table's last line, not its trailing blank ones
            end -= 1
        if end and not lines[end - 1].endswith("\n"):
            lines[end - 1] += "\n"
        lines.insert(end, written)
    else:
        lines.append(f"\n[{table}]\n{written}")
    return "".join(lines)
