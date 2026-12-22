"""`.env.example` lists every variable the programs read, reads back as the shipped defaults, and holds no secret."""

import re
import subprocess
import sys
import tomllib
from pathlib import Path

from loadcoach.suite_settings import file_prefix, overlay, variables

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / ".env.example"
LINE = re.compile(r"^# ([A-Z][A-Z0-9_]*)=(.*)$")
# The conformance check's names for a secret (galaxy-standards CFG-003).
SECRETISH = re.compile(r"(SECRET|PASSWORD|TOKEN|API_KEY|PRIVATE_KEY|DATABASE_URL)$", re.I)
SERVICES = ("loadcoach", "turnstile", "weightroom", "toollocker", "mirrorwall", "soundroom", "spotter", "db", "engines")
READ = re.compile(r"""(?:environ\.get\(|environ\[|getenv\()\s*["']((?:OWG|SUITE)_[A-Z0-9_]+|LOG_LEVEL|ENV)["']""")


def listed() -> dict[str, str]:
    """Each variable the file shows, with its example value."""
    return {m.group(1): m.group(2) for line in EXAMPLE.read_text().splitlines() if (m := LINE.match(line))}


def test_the_committed_file_is_current():
    """It is generated from settings/defaults; a changed default needs `scripts/env-example.py`."""
    done = subprocess.run([sys.executable, str(ROOT / "scripts" / "env-example.py"), "--check"], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr


def test_no_line_sets_anything_and_no_secret_is_plain():
    """Copied as it is, it changes nothing; a secret appears only as a *_FILE path."""
    for line in EXAMPLE.read_text().splitlines():
        assert not line.strip() or line.startswith("#"), line
    for name in listed():
        assert not SECRETISH.search(name) or name.endswith("_FILE"), name


def test_each_settings_variable_reads_back_as_its_default():
    """Every OWG_<FILE>__<KEY> line, set as shown, gives the shipped default."""
    names = listed()
    for defaults in sorted((ROOT / "settings" / "defaults").glob("*.toml")):
        told = tomllib.loads(defaults.read_text())
        mine = {name: value for name, value in names.items() if name.startswith(file_prefix(defaults))}
        assert mine and len(variables(defaults, mine, {})) == len(mine), defaults.name
        assert overlay(defaults, told, environ=mine, env_file={}) == told, defaults.name


def test_every_variable_a_program_reads_is_listed():
    """A new process-wide OWG_ or SUITE_ variable in a program needs a line (and a comment) here."""
    read = {
        match.group(1)
        for package in SERVICES
        for source in (ROOT / package).rglob("*.py")
        for match in READ.finditer(source.read_text(encoding="utf-8", errors="ignore"))
    }
    assert read, "the search found nothing: its pattern is out of date"
    assert read - listed().keys() == set()
