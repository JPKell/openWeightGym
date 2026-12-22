"""Settings from the environment, in the suite's way (galaxy-standards docs/config.md, CFG-001 to CFG-003).

Phase 6 of the suite-standards migration moves each program's settings out of its TOML file and into
environment variables, one step at a time. This is the first step: every program reads its settings
file through `loadcoach.config.read_settings`, and that lays the environment over the file here.

A variable names the settings file and the key's place in it, `__` between levels:

    OWG_WEIGHTROOM__PORT=8440                   port in weightroom.toml
    OWG_WEIGHTROOM__TURNSTILE__PORTS=[8442, 8443] ports in weightroom.toml's [turnstile] table
    OWG_VOICE_GATEWAY__PUBLIC_PORT=8447         public_port in voice-gateway.toml

The file is named, not the program, because programs read one another's files (Spotter reads
loadcoach.toml, Turnstile and ToolLocker read weightroom.toml), and each must see the same value. So the
suite's bare names (`PORT`, `DATA_DIR`, `PUBLIC_URL`) are not used for a key: on a machine running
several programs they would not say whose it is. `LOG_LEVEL` and `ENV` stay process-wide, read by
`suite_log`.

The value is read as the key's current one is typed: a key the file or its defaults hold as text takes
the variable as it is; a number, true/false or list is read as a TOML value (`[8442, 8443]`). A key
neither holds is read as a TOML value when it is one, and as text otherwise. Tables (the machines,
groups, databases, apps and servers) stay in files (owner's decision, 2026-12-21); a variable that would
replace a table stops the program, as does a variable for a secret that is not a `*_FILE` path (CFG-003).

Each process says once per file, as a warning, which keys it still reads from the TOML file. Once
that list is empty on every machine, the fallback is removed (plan step 6).
"""

from __future__ import annotations

import logging
import os
import re
import tomllib
from pathlib import Path
from typing import Any, Mapping

PREFIX = "OWG_"
LEVEL = "__"
# A key with such a name holds a secret, and only a path to one may come from the environment.
SECRET = re.compile(r"(^|[_-])(key|apikey|token|secret|password|authorization|credentials?|dsn)$", re.IGNORECASE)

_told: set[str] = set()
_log = logging.getLogger("owg.settings")


def file_prefix(path: Path) -> str:
    """The variable prefix for one settings file: `OWG_VOICE_GATEWAY__` for voice-gateway.toml."""
    return PREFIX + re.sub(r"[^A-Z0-9]", "_", path.stem.upper()) + LEVEL


def variables(path: Path, environ: Mapping[str, str] | None = None) -> dict[tuple[str, ...], str]:
    """The variables for this file: {(key, nested key, ...): text}, key names in lower case."""
    environ = os.environ if environ is None else environ
    prefix = file_prefix(path)
    found = {}
    for name, value in environ.items():
        if name.upper().startswith(prefix) and len(name) > len(prefix):
            place = tuple(part.lower() for part in name[len(prefix) :].split(LEVEL))
            if not all(place):
                raise SystemExit(f"{name}: an empty name between '{LEVEL}'")
            found[place] = value
    return found


def typed(name: str, text: str, current: Any) -> Any:
    """The variable's text as the value its key holds: text stays text, anything else is read as TOML."""
    if isinstance(current, str):
        return text
    try:
        value = tomllib.loads(f"value = {text}")["value"]
    except tomllib.TOMLDecodeError:
        if current is None:
            return text
        raise SystemExit(f"{name}: {text!r} is not a {type(current).__name__} (written as in TOML)") from None
    if current is not None and not isinstance(value, type(current)) and not (isinstance(current, float) and isinstance(value, int)):
        raise SystemExit(f"{name}: needs a {type(current).__name__}, not {text!r}")
    if isinstance(value, dict):
        raise SystemExit(f"{name}: tables stay in the settings file")
    return value


def overlay(path: Path, told: dict[str, Any], environ: Mapping[str, str] | None = None) -> dict[str, Any]:
    """The settings `told` (defaults with the file laid over them) with this file's variables laid over that."""
    found = variables(path, environ)
    if not found:
        return told
    result = _copy(told)
    prefix = file_prefix(path)
    for place, text in sorted(found.items()):
        name = prefix + LEVEL.join(part.upper() for part in place)
        if SECRET.search(place[-1]):
            raise SystemExit(f"{name}: a secret comes from a file; set {name}_FILE to its path instead (CFG-003)")
        table = result
        for part in place[:-1]:
            inner = table.get(part)
            if inner is None:
                inner = table[part] = {}
            if not isinstance(inner, dict):
                raise SystemExit(f"{name}: {part} is not a table in {path.name}")
            table = inner
        current = table.get(place[-1])
        if isinstance(current, dict):
            raise SystemExit(f"{name}: {place[-1]} is a table, which stays in {path.name}")
        table[place[-1]] = typed(name, text, current)
    return result


def still_in_file(path: Path, file: dict[str, Any], environ: Mapping[str, str] | None = None) -> list[str]:
    """The keys this machine's settings file sets that no variable does yet, tables left out ([turnstile] looked into)."""
    found = set(variables(path, environ))
    left = []

    def walk(table: dict[str, Any], place: tuple[str, ...]) -> None:
        """Add each key of this table (and of Turnstile's section) that no variable sets."""
        for key, value in table.items():
            here = (*place, key.lower())
            if isinstance(value, dict):
                if not place and key == "turnstile":  # Turnstile's own section, not a structured setting
                    walk(value, here)
            elif here not in found:
                left.append(".".join(here))

    walk(file, ())
    return sorted(left)


def say_still_in_file(path: Path, file: dict[str, Any], environ: Mapping[str, str] | None = None) -> None:
    """Warn once per process and file which keys are still read from the TOML file."""
    where = str(path.resolve())
    if where in _told:
        return
    _told.add(where)
    if left := still_in_file(path, file, environ):
        _log.warning(
            "settings still read from %s, not the environment: %s",
            path.name,
            ", ".join(left),
            extra={"data": {"file": path.name, "keys": left}},
        )


def _copy(table: dict[str, Any]) -> dict[str, Any]:
    """A copy deep enough that laying a variable over it leaves the caller's tables alone."""
    return {key: _copy(value) if isinstance(value, dict) else value for key, value in table.items()}
