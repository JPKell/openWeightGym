"""Write a machine's settings file in tests the way openWeightGym keeps it since 1.0.2 (phase 6, step 6).

A machine's `settings/NAME.toml` holds its tables (machines, groups, databases…), secrets and multi-line
values; its plain keys live in `settings/NAME.env` beside it, the only place the programs read them.
`write_settings` takes the TOML text a test would once have written whole and splits it the same way
`owg settings export-env` does, replacing any `.env` an earlier write left.
"""

from __future__ import annotations

from pathlib import Path

from loadcoach import suite_settings


def write_settings(path: Path | str, text: str) -> int:
    """Write settings text as a machine keeps it: tables in the TOML file, plain keys in its `.env`."""
    import tomllib

    path = Path(path)
    try:
        tomllib.loads(text)
    except tomllib.TOMLDecodeError:  # a test of a broken file: written as it is
        suite_settings.env_path(path).unlink(missing_ok=True)
        return path.write_text(text)
    kept, taken = suite_settings.split_plain(text, suite_settings.legacy_keys(path))
    path.write_text(kept)
    suite_settings.env_path(path).unlink(missing_ok=True)
    if taken:
        suite_settings.write_env(path, taken)
    return len(text)

