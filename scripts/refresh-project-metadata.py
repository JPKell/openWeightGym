"""Bring an installed checkout's Python environment in line with its code, before services start.

With `uv.lock` in the checkout, every package the lock names for this machine's extras (the
services it runs, and PostgreSQL) is installed at its locked version, and only those that differ:
most updates install nothing. Development tools are never installed. Without the lock, only core
dependencies the environment lacks or does not satisfy are installed, and satisfied ones stay.
Then, once per pyproject revision, the editable package is registered again, since an editable
install can retain an old package map after git pull.

The installer (scripts/install-suite.sh), `owg update` and `owg restart` all run this, so the
packages a machine gets are decided in one place. `--dry-run` only says what would change.
"""

import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tomllib


def requirement_type():
    """The requirement parser pip itself uses, so the check needs nothing pip does not ship."""
    try:
        from pip._vendor.packaging.requirements import Requirement
    except ImportError:
        from packaging.requirements import Requirement
    return Requirement


def unmet(declared, installed_version=None):
    """The declared requirements this environment lacks or whose installed version falls outside them."""
    from importlib import metadata

    if installed_version is None:

        def installed_version(name):
            """The version installed in this environment, or None."""
            try:
                return metadata.version(name)
            except metadata.PackageNotFoundError:
                return None

    Requirement = requirement_type()
    missing = []
    for line in declared:
        wanted = Requirement(line)
        if wanted.marker is not None and not wanted.marker.evaluate():
            continue
        version = installed_version(wanted.name)
        if version is None or (wanted.specifier and not wanted.specifier.contains(version, prereleases=True)):
            missing.append(line)
    return missing


def extras_for(services, postgresql: bool) -> list[str]:
    """The optional dependency groups a machine running `services` needs. The installer and updates share this rule."""
    services = set(services)
    found = ["postgresql"] if postgresql else []
    if services & {"weightroom", "turnstile"}:
        found.append("benchmarks")
    if "weightroom" in services:
        found += ["knowledge", "console"]
    found += [name for name in ("voice", "voice-gateway") if name in services]
    return found


def normal(name: str) -> str:
    """A package name as Python packaging compares names."""
    return re.sub(r"[-_.]+", "-", name).lower()


def marker_type():
    """The environment-marker parser pip itself uses."""
    try:
        from pip._vendor.packaging.markers import Marker
    except ImportError:
        from packaging.markers import Marker
    return Marker


def locked(lock: dict, extras, environment=None) -> dict[str, str]:
    """Every package `uv.lock` installs for this project with `extras` here: {normalized name: version}.

    Follows the project's own dependencies and the chosen extras' (never its development groups),
    each package's dependencies and the extras they ask of one another, skipping what a marker
    rules out for this Python and platform.
    """
    Marker = marker_type()
    packages = {normal(one["name"]): one for one in lock.get("package", [])}
    project = next(one for one in lock["package"] if one.get("source", {}).get("editable") == ".")
    optional = project.get("optional-dependencies", {})
    unknown = [name for name in extras if name not in optional]
    if unknown:
        raise ValueError(f"uv.lock has no extra named {', '.join(unknown)}")
    asked = list(project.get("dependencies", [])) + [one for name in extras for one in optional[name]]
    wanted: dict[str, str] = {}
    with_extras: dict[str, set] = {}
    context = {"extra": "", **(environment or {})}
    while asked:
        dependency = asked.pop()
        if dependency.get("marker") and not Marker(dependency["marker"]).evaluate(context):
            continue
        name = normal(dependency["name"])
        package = packages[name]
        if name not in wanted:
            wanted[name] = package["version"]
            with_extras[name] = set()
            asked += package.get("dependencies", [])
        for extra in set(dependency.get("extra", [])) - with_extras[name]:
            with_extras[name].add(extra)
            asked += package.get("optional-dependencies", {}).get(extra, [])
    return wanted


def differing(wanted: dict[str, str], installed_version=None) -> dict[str, tuple[str | None, str]]:
    """The locked packages this environment lacks or has at another version: {name: (installed, locked)}."""
    from importlib import metadata

    try:
        from pip._vendor.packaging.version import Version
    except ImportError:
        from packaging.version import Version
    if installed_version is None:

        def installed_version(name):
            """The version installed in this environment, or None."""
            try:
                return metadata.version(name)
            except metadata.PackageNotFoundError:
                return None

    moves = {}
    for name, version in sorted(wanted.items()):
        have = installed_version(name)
        if have is None or Version(have) != Version(version):
            moves[name] = (have, version)
    return moves


def receipt(root: Path) -> dict[str, str]:
    """The installation receipt's plain key=value lines (what owg reads), or nothing."""
    for place in (root / ".install-receipt", root / "data/install-receipt"):
        try:
            text = place.read_text()
        except OSError:
            continue
        return dict(line.split("=", 1) for line in text.splitlines() if "=" in line and not line.startswith("#"))
    return {}


def find_uv(root: Path, given: str | None = None) -> str | None:
    """The uv that installs packages: the one given, the installer's own copy, or one on PATH. None means pip."""
    for candidate in (given, str(root / ".tools/uv"), shutil.which("uv")):
        if candidate and os.access(candidate, os.X_OK):
            return candidate
    return None


def requirement(lock: dict, name: str, version: str) -> str:
    """What pip installs for one locked package: `name==version` from the index, or for a package the
    lock takes from a git repository (the suite's shared packages), that exact commit."""
    package = next((one for one in lock.get("package", []) if normal(one["name"]) == name), {})
    git = package.get("source", {}).get("git")
    if not git:
        return f"{name}=={version}"
    from urllib.parse import parse_qs, urlsplit

    url, commit = git.split("#", 1) if "#" in git else (git, "")
    parts = urlsplit(url)
    query = parse_qs(parts.query)
    if not commit:
        raise ValueError(f"uv.lock names no commit for {name}")
    base = parts._replace(query="", fragment="").geturl()
    subdirectory = query.get("subdirectory", [""])[0]
    return f"{name} @ git+{base}@{commit}" + (f"#subdirectory={subdirectory}" if subdirectory else "")


def sync_locked(root: Path, extras, run=subprocess.run, installed_version=None, uv=None, dry_run=False, say=print):
    """Install the locked version of each package that differs here, without their dependencies (the lock names them all)."""
    lock = tomllib.loads((root / "uv.lock").read_text())
    moves = differing(locked(lock, extras), installed_version)
    named = ", ".join(extras) or "no extras"
    if not moves:
        say(f"Python packages match uv.lock ({named}).")
        return moves
    for name, (have, version) in moves.items():
        say(f"  {name}: {have or 'not installed'} -> {version}")
    if dry_run:
        say(f"{len(moves)} package(s) would change to match uv.lock ({named}).")
        return moves
    specs = [requirement(lock, name, version) for name, (_, version) in moves.items()]
    python = str(root / ".venv/bin/python")
    command = [uv, "pip", "install", "--python", python] if uv else [python, "-m", "pip", "install"]
    run([*command, "--no-deps", *specs], cwd=root, check=True, timeout=1200)
    say(f"Installed {len(moves)} package(s) from uv.lock ({named}).")
    return moves


def refresh(root: Path, run=subprocess.run, installed_version=None, services=None, postgresql=None, uv=None, dry_run=False):
    """Install what the lock (or, without one, pyproject) asks for, then register the current package list once
    per project metadata revision; fail before restart. `services` and `postgresql` default to the receipt's."""
    project = root / "pyproject.toml"
    if not project.is_file():
        return
    content = project.read_bytes()
    settings = tomllib.loads(content.decode())
    if settings.get("project", {}).get("name", "").lower() != "openweightgym":
        return
    python = root / ".venv/bin/python"
    if (root / "uv.lock").is_file():
        kept = receipt(root)
        if services is None:
            services = [name for name in kept.get("services", "").split(",") if name]
        if postgresql is None:
            postgresql = kept.get("database", "") in ("postgresql", "mixed")
        sync_locked(root, extras_for(services, postgresql), run, installed_version, find_uv(root, uv), dry_run)
    else:
        needed = unmet(settings["project"].get("dependencies", []), installed_version)
        if dry_run:
            print("Would install: " + ", ".join(needed) if needed else "Core dependencies are satisfied.")
        elif needed:
            # Only what is missing: satisfied packages (a CUDA torch, a pinned library) stay as they are.
            run([str(python), "-m", "pip", "install", "--upgrade-strategy", "only-if-needed", *needed], cwd=root, check=True, timeout=600)
    if dry_run:
        return
    marker = root / ".venv/.owg-project-metadata"
    digest = hashlib.sha256(content).hexdigest()
    if marker.is_file() and marker.read_text().strip() == digest:
        return
    run([str(python), "-m", "pip", "install", "--no-deps", "--editable", str(root)], cwd=root, check=True, timeout=300)
    packages = sorted({name.split(".")[0] for name in settings.get("tool", {}).get("setuptools", {}).get("packages", [])})
    # Isolated mode excludes cwd and PYTHONPATH: the installed package map itself must work.
    probe = (
        "import importlib.util; names="
        + repr(packages)
        + "; missing=[n for n in names if importlib.util.find_spec(n) is None]; assert not missing, missing"
    )
    run([str(python), "-I", "-c", probe], cwd=root.parent, check=True, timeout=30)
    marker.write_text(digest + "\n")
    marker.chmod(0o600)


def main():
    """Refresh editable package discovery for the installed checkout or report a repair error."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--services", help="comma-separated programs this machine runs (default: the receipt's)")
    parser.add_argument("--postgresql", choices=("0", "1"), help="whether it uses PostgreSQL (default: the receipt's database)")
    parser.add_argument("--uv", help="the uv to install with (default: .tools/uv, then uv on PATH, then pip)")
    parser.add_argument("--dry-run", action="store_true", help="say what would change, and change nothing")
    args = parser.parse_args()
    services = None if args.services is None else [name for name in args.services.split(",") if name]
    postgresql = None if args.postgresql is None else args.postgresql == "1"
    try:
        refresh(args.root.resolve(), services=services, postgresql=postgresql, uv=args.uv, dry_run=args.dry_run)
    except (OSError, ValueError, KeyError, StopIteration, subprocess.SubprocessError) as problem:
        parser.exit(
            1,
            f"Could not bring the Python packages in line with this checkout ({type(problem).__name__}: {problem}).\n"
            "Services keep running the packages they started with: do not restart them yet. Retry owg update; to go back,\n"
            f"git -C {args.root} checkout PREVIOUS (the commit owg update reported) and run owg repair.\n",
        )


if __name__ == "__main__":
    main()
