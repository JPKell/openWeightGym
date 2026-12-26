"""Settings from the environment, in the suite's way (galaxy-standards docs/config.md, CFG-001 to CFG-003).

Phase 6 of the suite-standards migration moves each program's settings out of its TOML file and into
environment variables. Every program reads its settings file through `loadcoach.config.read_settings`
or `read_file` here, and both lay the variables over the file.

A variable names the settings file and the key's place in it, `__` between levels:

    OWG_WEIGHTROOM__PORT=8440                    port in weightroom.toml
    OWG_WEIGHTROOM__TURNSTILE__PORTS=[8442, 8443] ports in weightroom.toml's [turnstile] table
    OWG_VOICE_GATEWAY__PUBLIC_PORT=8447          public_port in voice-gateway.toml

The file is named, not the program, because programs read one another's files (Spotter reads
loadcoach.toml, Turnstile and ToolLocker read weightroom.toml), and each must see the same value. So the
suite's bare names (`PORT`, `DATA_DIR`, `PUBLIC_URL`) are not used for a key: on a machine running
several programs they would not say whose it is. `LOG_LEVEL` and `ENV` stay process-wide, read by
`suite_log`.

The variables come from the settings file's `.env` beside it (`settings/weightroom.env`, owner-only),
and from the process environment, which wins. Every write of a plain key goes to the `.env` (`moved_out`,
called by `weightroom.settings_file.save_settings`, and the installer's first settings), and
`owg settings export-env` moves any a TOML file still holds.

A value is read as the key's current one is typed: a key the file or its defaults hold as text takes the
variable as it is, or as a quoted TOML string; a number, true/false or list is read as a TOML value
(`[8442, 8443]`). A key neither holds is read as a TOML value when it is one, and as text otherwise.
Tables (the machines, groups, databases, engines, apps and servers) stay in the TOML files (owner's
decision, 2026-12-21); a variable that would replace a table stops the program, as does a variable for a
secret that is not a `*_FILE` path (CFG-003).

Plain keys are read from the `.env` and the environment only (plan step 6, 1.0.2): a program whose TOML
file still sets one stops and says to run `owg settings export-env`, which `owg update` runs itself.

Standard library only: the installer uses this before openWeightGym's own environment exists.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import time
import tomllib
from pathlib import Path
from typing import Any, Mapping

PREFIX = "OWG_"
LEVEL = "__"
# A key with such a name holds a secret, and only a path to one may come from the environment.
SECRET = re.compile(r"(^|[_-])(key|apikey|token|secret|password|authorization|credentials?|dsn)$", re.IGNORECASE)
# The tables whose plain keys move with the top level: Turnstile's own section of weightroom.toml.
SECTIONS = ("turnstile",)
HEADER = (
    "# Settings for {name}, moved out of it by `owg settings export-env`. Owner-only; never a secret here.\n"
    "# One OWG_<FILE>__<KEY> per line (`__` between levels); values as in TOML, text may stand unquoted.\n"
    "# The process environment wins over this file, and this file over {name}.\n"
)

# Deploy-time secrets come from sops (suite-secrets), written here by its deploy.sh, one file per name
# (owner root, group: the service's, 0440). App-managed credentials stay in OWG_KEYS_DIR.
SECRETS_DIR = Path(os.environ.get("SUITE_SECRETS_DIR", "/srv/suite/secrets")) / "openweightgym"

_VARIABLE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$")
_KEY = re.compile(r"^\s*([A-Za-z0-9_-]+)\s*=")
_TABLE = re.compile(r"^\s*\[([^\[\]]+)\]\s*(?:#.*)?$")


def file_prefix(path: Path) -> str:
    """The variable prefix for one settings file: `OWG_VOICE_GATEWAY__` for voice-gateway.toml."""
    return PREFIX + re.sub(r"[^A-Z0-9]", "_", path.stem.upper()) + LEVEL


def keys_dir(settings: Path) -> Path:
    """The owner-only folder of credentials the app makes and keeps itself (notification, telephone and
    download keys, machine keys): OWG_KEYS_DIR, or `keys/` beside the settings folder. Deploy-time secrets
    from sops are elsewhere (SECRETS_DIR), so a key file's own folder is never taken for this one."""
    told = os.environ.get("OWG_KEYS_DIR")
    return Path(told).expanduser().resolve() if told else (settings.parent.parent / "keys").resolve()


def from_sops(path: Path) -> bool:
    """Whether a file is a deployed suite secret: restored from sops, never copied by the app's own tools."""
    try:
        return Path(path).resolve().is_relative_to(SECRETS_DIR.parent.resolve())
    except OSError:
        return False


def env_path(path: Path) -> Path:
    """The `.env` file beside a settings file: settings/weightroom.env for settings/weightroom.toml."""
    return path.with_suffix(".env")


def variable_name(path: Path, place: tuple[str, ...]) -> str:
    """The variable for one key of one file: OWG_WEIGHTROOM__TURNSTILE__PORTS."""
    return file_prefix(path) + LEVEL.join(part.upper().replace("-", "_") for part in place)


def read_env_file(env: Path) -> dict[str, str]:
    """The variables an `.env` file sets, in order: {name: value text}. A missing file sets none."""
    try:
        text = env.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    return parse_env(text, env)


def parse_env(text: str, env: Path | str = ".env") -> dict[str, str]:
    """The variables in an `.env` file's text: {name: value text}."""
    found = {}
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not (match := _VARIABLE.match(line)):
            raise SystemExit(f"{env}:{number}: not NAME=value")
        found[match.group(1)] = match.group(2).strip()
    return found


def variables(
    path: Path, environ: Mapping[str, str] | None = None, env_file: Mapping[str, str] | None = None
) -> dict[tuple[str, ...], str]:
    """The variables for this file, from its `.env` (or `env_file`, one read elsewhere) and then the
    environment: {(key, nested key, ...): text}."""
    environ = os.environ if environ is None else environ
    prefix = file_prefix(path)
    found = {}
    for source in (read_env_file(env_path(path)) if env_file is None else env_file, environ):
        for name, value in source.items():
            if name.upper().startswith(prefix) and len(name) > len(prefix):
                place = tuple(part.lower() for part in name[len(prefix) :].split(LEVEL))
                if not all(place):
                    raise SystemExit(f"{name}: an empty name between '{LEVEL}'")
                found[place] = value
    return found


def typed(name: str, text: str, current: Any) -> Any:
    """The variable's text as the value its key holds: text stays text, anything else is read as TOML."""
    try:
        value = tomllib.loads(f"value = {text}")["value"]
    except tomllib.TOMLDecodeError:
        if current is None or isinstance(current, str):
            return text
        raise SystemExit(f"{name}: {text!r} is not a {type(current).__name__} (written as in TOML)") from None
    if isinstance(current, str) and not isinstance(value, str):
        return text  # text stays text: "123" is not a number here
    if current is not None and not isinstance(value, type(current)) and not (isinstance(current, float) and isinstance(value, int)):
        raise SystemExit(f"{name}: needs a {type(current).__name__}, not {text!r}")
    if isinstance(value, dict):
        raise SystemExit(f"{name}: tables stay in the settings file")
    return value


def written(value: Any) -> str:
    """One value as an `.env` line holds it: TOML, with text left unquoted where that reads back the same."""
    if isinstance(value, str):
        plain = value and value == value.strip() and "\n" not in value and "#" not in value and value[0] not in "\"'"
        if plain:
            try:
                tomllib.loads(f"value = {value}")
            except tomllib.TOMLDecodeError:
                return value
        return json.dumps(value)
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, list):
        return "[" + ", ".join(written(item) if not isinstance(item, str) else json.dumps(item) for item in value) + "]"
    raise TypeError(f"cannot write {value!r} in an .env file")


def overlay(
    path: Path, told: dict[str, Any], environ: Mapping[str, str] | None = None, env_file: Mapping[str, str] | None = None
) -> dict[str, Any]:
    """The settings `told` (defaults with the file laid over them) with this file's `.env` laid over that, then
    the process environment over both: each variable is typed as the value it replaces, so an `.env` value
    gives a process variable its type (the TOML holds no plain keys since step 6)."""
    from_file = variables(path, {}, env_file)
    from_process = variables(path, environ, {})
    if not from_file and not from_process:
        return told
    result = _copy(told)
    for place, text in [*sorted(from_file.items()), *sorted(from_process.items())]:
        name = variable_name(path, place)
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


def read_file(path: Path, environ: Mapping[str, str] | None = None) -> dict[str, Any]:
    """A settings file's tables as `tomllib` reads them, with its `.env` and the environment laid over them
    (no defaults). A file that still sets plain keys is refused (`refuse_plain`)."""
    file = tomllib.loads(path.read_text())
    refuse_plain(path)
    return overlay(path, file, environ)


_plain_seen: dict[str, tuple[int, int, tuple[str, ...]]] = {}


def plain_in_file(path: Path) -> list[str]:
    """The plain keys a settings file still sets: exactly what `owg settings export-env` would move (tables,
    secrets, multi-line values and the legacy names a migration still renames stay). Cached by the file's
    size and modification time, since programs read their settings again while they run."""
    info = path.stat()
    where = str(path)
    if (seen := _plain_seen.get(where)) and seen[:2] == (info.st_mtime_ns, info.st_size):
        return list(seen[2])
    left = tuple(".".join(place) for place, _, _ in split_plain(path.read_text(encoding="utf-8"), legacy_keys(path))[1])
    _plain_seen[where] = (info.st_mtime_ns, info.st_size, left)
    return list(left)


def refuse_plain(path: Path) -> None:
    """Stop a program whose settings file still sets plain keys: they are read from its `.env` and the
    environment only (plan step 6), so a value left in the TOML would be silently unused."""
    if left := plain_in_file(path):
        raise SystemExit(
            f"{path}: {', '.join(left)} must be set in {env_path(path).name} beside it, not in the TOML file. "
            "Run `owg settings export-env` to move them (the TOML is backed up first)."
        )


def env_comments(path: Path, table: str | None = None) -> dict[str, str]:
    """The comment above each variable of a settings file's `.env`, by its top-level key, or by its key in
    `table` (Turnstile's own section of weightroom.toml) when one is named."""
    try:
        text = env_path(path).read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    found: dict[str, str] = {}
    above: list[str] = []
    prefix = file_prefix(path)
    for line in text.splitlines():
        if line.startswith("#"):
            above.append(line.lstrip("# ").rstrip())
        elif (match := _VARIABLE.match(line)) and match.group(1).startswith(prefix):
            parts = match.group(1)[len(prefix) :].lower().split(LEVEL)
            if table is not None and not (len(parts) == 2 and parts[0] == table):
                above = []
                continue
            key = parts[-1] if table is not None else parts[0]
            if above:
                found.setdefault(key, " ".join(part for part in above if part))
            above = []
        else:
            above = []
    return found


def split_plain(
    text: str, keep: frozenset[str] = frozenset(), with_comments: bool = True
) -> tuple[str, list[tuple[tuple[str, ...], Any, list[str]]]]:
    """Take the plain keys out of TOML text: the text without them, and [(place, value, comment lines)].

    Plain keys are those before the first table and in Turnstile's section, whose value is not a table and
    not a multi-line string. A secret's key stays (the backups flag it there), and so does a key named in `keep` (a legacy name a migration still looks for). The
    comment lines right above a key go with it, unless `with_comments` is false (an ordinary save, whose new key
    may sit below comments about something else). The result reads back as the same settings.
    """
    lines = text.splitlines(keepends=True)
    taken: list[tuple[tuple[str, ...], Any, list[str]]] = []
    removed: set[int] = set()
    table: str | None = None
    number = 0
    while number < len(lines):
        line = lines[number]
        if header := _TABLE.match(line):
            table = header.group(1).strip()
            number += 1
            continue
        key = _KEY.match(line)
        if not key or (table is not None and table not in SECTIONS) or key.group(1) in keep or SECRET.search(key.group(1)):
            number += 1
            continue
        rest = line.split("=", 1)[1].lstrip()
        if rest.startswith(('"""', "'''", "{")):
            number += 1
            continue
        end = number + 1
        snippet = line
        while end <= len(lines):
            try:
                value = tomllib.loads(snippet)[key.group(1)]
                break
            except tomllib.TOMLDecodeError:
                if end == len(lines):
                    value = None
                    break
                snippet += lines[end]
                end += 1
        if value is None or isinstance(value, dict):
            number += 1
            continue
        above = number
        while with_comments and above > 0 and lines[above - 1].lstrip().startswith("#") and above - 1 not in removed:
            above -= 1
        comments = [one.rstrip("\n") for one in lines[above:number]]
        place: tuple[str, ...] = (key.group(1),) if table is None else (table, key.group(1))
        taken.append((place, value, comments))
        removed.update(range(above, end))
        number = end
    kept = "".join(line for index, line in enumerate(lines) if index not in removed)
    kept = re.sub(r"\n{3,}", "\n\n", kept).lstrip("\n")
    before, after = tomllib.loads(text), tomllib.loads(kept)
    for place, value, _ in taken:
        holder = after.get(place[0], {}) if len(place) == 2 else after
        was = _dig(before, place)
        if place[-1] in holder or (was != value and not (was != was and value != value)):  # nan is itself
            raise ValueError(f"moving {'.'.join(place)} out of the file would change it")
    return kept, taken


def write_env(path: Path, taken: list[tuple[tuple[str, ...], Any, list[str]]]) -> Path:
    """Lay these keys into the settings file's `.env` (made owner-only if new), replacing a variable's line in place."""
    env = env_path(path)
    try:
        lines = env.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        lines = HEADER.format(name=path.name).splitlines()
    index = {match.group(1): number for number, line in enumerate(lines) if (match := _VARIABLE.match(line))}
    for place, value, comments in taken:
        name = variable_name(path, place)
        line = f"{name}={written(value)}"
        if name in index:
            lines[index[name]] = line
        else:
            lines += ["", *comments, line] if comments else [line]
            index[name] = len(lines) - 1
    _replace(env, "\n".join(lines) + "\n")
    return env


def forget(path: Path, places: list[tuple[str, ...]]) -> bool:
    """Take these keys out of a settings file's `.env`, as commenting them out of the TOML once did.
    True when the `.env` changed."""
    env = env_path(path)
    if not env.is_file():
        return False
    names = {variable_name(path, place) for place in places}
    lines = env.read_text(encoding="utf-8").splitlines()
    kept = [line for line in lines if not ((match := _VARIABLE.match(line)) and match.group(1) in names)]
    if kept == lines:
        return False
    _replace(env, "\n".join(kept) + "\n")
    return True


def moved_out(path: Path, text: str) -> str:
    """The TOML text to save: its plain keys go to the file's `.env` instead, made when first needed."""
    kept, taken = split_plain(text, legacy_keys(path), with_comments=False)
    if taken:
        write_env(path, taken)
    return kept


def export(path: Path) -> list[str]:
    """Move a settings file's plain keys into its `.env` (`owg settings export-env`). The TOML is backed up first."""
    text = path.read_text(encoding="utf-8")
    kept, taken = split_plain(text, legacy_keys(path))
    if not env_path(path).is_file() or taken:
        write_env(path, taken)
    if kept != text:
        backup = path.with_name(path.name + f".before-export-env-{time.time_ns()}")
        with os.fdopen(os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as output:
            output.write(text)
        _replace(path, kept, mode=path.stat().st_mode & 0o777)
    return [".".join(place) for place, _, _ in taken]


def legacy_keys(path: Path) -> frozenset[str]:
    """Old names a one-time migration still renames or moves in this file; they stay in the TOML until it has."""
    from loadcoach import setting_names

    return frozenset({*setting_names.RENAMED, *setting_names.RETIRED, *setting_names.MOVED_TO_NODE})


def _dig(table: dict[str, Any], place: tuple[str, ...]) -> Any:
    """The value at one place in nested tables, or None."""
    for part in place[:-1]:
        table = table.get(part, {})
    return table.get(place[-1])


def _replace(path: Path, text: str, mode: int = 0o600) -> None:
    """Replace a file atomically with `text`, owner-only unless another mode is given."""
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as output:
            output.write(text)
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


def _copy(table: dict[str, Any]) -> dict[str, Any]:
    """A copy deep enough that laying a variable over it leaves the caller's tables alone."""
    return {key: _copy(value) if isinstance(value, dict) else value for key, value in table.items()}


def main(argv: list[str] | None = None) -> int:
    """`owg settings export-env [--dry-run]`: move each settings file's plain keys into its `.env`."""
    import argparse

    parser = argparse.ArgumentParser(prog="owg settings", description="Settings files and their environment.")
    parser.add_argument("--root", type=Path, required=True)
    commands = parser.add_subparsers(dest="command", required=True)
    exporting = commands.add_parser("export-env", help="move each settings file's plain keys into its .env")
    exporting.add_argument("--dry-run", action="store_true", help="say what would move; change nothing")
    told = parser.parse_args(argv)
    files = [file for file in sorted((told.root / "settings").glob("*.toml")) if file.is_file() and not file.is_symlink()]
    if not files:
        print(f"No settings files in {told.root / 'settings'}.")
        return 1
    for file in files:
        if told.dry_run:
            names = [".".join(place) for place, _, _ in split_plain(file.read_text(encoding="utf-8"), legacy_keys(file))[1]]
        else:
            names = export(file)
        verb = "would move" if told.dry_run else "moved"
        print(f"{file.name}: {verb} {len(names)} setting(s) to {env_path(file).name}" + (f": {', '.join(names)}" if names else ""))
    if not told.dry_run:
        print("The programs read the same values from there; nothing needs restarting. Tables stay in the TOML files.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
