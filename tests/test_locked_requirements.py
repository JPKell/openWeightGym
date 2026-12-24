"""The installer, `owg update` and `owg restart` install uv.lock's versions for a machine's extras, through one helper."""

import importlib.util
import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = (ROOT / "scripts" / "install-suite.sh").read_text()
EXTRAS = ("postgresql", "benchmarks", "knowledge", "voice", "voice-gateway")


def helper():
    """scripts/refresh-project-metadata.py, loaded as a module."""
    spec = importlib.util.spec_from_file_location("locked_requirements_fixture", ROOT / "scripts/refresh-project-metadata.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def install_packages_function() -> str:
    """The `install_packages` shell function, cut out of the installer so it can run with stand-ins."""
    return re.search(r"^install_packages\(\) \{.*?^\}\n", SCRIPT, re.S | re.M).group(0)


def run(tmp_path, uv: str, with_lock: bool, services: str = "weightroom turnstile", postgresql: int = 1) -> subprocess.CompletedProcess:
    """Run the installer's install_packages with a stand-in helper and pip that record what they are asked."""
    root = tmp_path / "root"
    (root / ".venv/bin").mkdir(parents=True)
    (root / "scripts").mkdir()
    (root / "scripts/refresh-project-metadata.py").write_text("")
    if with_lock:
        (root / "uv.lock").write_text("")
    calls = tmp_path / "calls"
    python = root / ".venv/bin/python"
    python.write_text(f'#!/usr/bin/env bash\nprintf "helper %s\\n" "$*" >> {calls}\n')
    python.chmod(0o755)
    script = f"""set -Eeuo pipefail
ROOT={root}; UV={uv}; SELECTED=({services}); USES_POSTGRESQL={postgresql}; packages="$ROOT[postgresql,benchmarks]"
join_by_comma() {{ local IFS=,; printf '%s' "$*"; }}
pip_install() {{ printf 'pip %s\\n' "$*" >> {calls}; }}
{install_packages_function()}
install_packages
"""
    done = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
    done.calls = calls.read_text().splitlines() if calls.exists() else []
    return done


def test_the_installer_hands_its_services_to_the_shared_helper(tmp_path):
    done = run(tmp_path, "/usr/bin/uv", with_lock=True)
    root = tmp_path / "root"
    assert done.returncode == 0, done.stderr
    assert done.calls == [
        f"helper {root}/scripts/refresh-project-metadata.py --root {root} --services weightroom,turnstile --postgresql 1 --uv /usr/bin/uv"
    ]
    assert "--uv" not in run(tmp_path / "pip", "", with_lock=True).calls[0]  # without uv the helper uses pip


def test_without_the_lock_pip_resolves_from_pyproject(tmp_path):
    done = run(tmp_path, "/usr/bin/uv", with_lock=False)
    assert done.returncode == 0 and done.calls == [f"pip -e {tmp_path / 'root'}[postgresql,benchmarks]"]


@pytest.mark.parametrize(
    "services,postgresql,extras",
    [
        ("loadcoach,spotter", False, []),
        ("weightroom,turnstile,toollocker", False, ["benchmarks", "knowledge", "console"]),
        ("turnstile", True, ["postgresql", "benchmarks"]),
        ("loadcoach,voice,voice-gateway", False, ["voice", "voice-gateway"]),
    ],
)
def test_the_extras_follow_the_services_and_the_database(services, postgresql, extras):
    assert helper().extras_for(services.split(","), postgresql) == extras


LOCK = {
    "package": [
        {
            "name": "openweightgym",
            "version": "0",
            "source": {"editable": "."},
            "dependencies": [{"name": "httpx"}, {"name": "pywin", "marker": "sys_platform == 'win32'"}],
            "optional-dependencies": {"postgresql": [{"name": "psycopg", "extra": ["binary"]}], "dev": [{"name": "pytest"}]},
            "dev-dependencies": {"lint": [{"name": "ruff"}]},
        },
        {"name": "httpx", "version": "0.28.1", "dependencies": [{"name": "idna"}]},
        {"name": "idna", "version": "3.22"},
        {"name": "pywin", "version": "1"},
        {"name": "psycopg", "version": "3.3.2", "optional-dependencies": {"binary": [{"name": "psycopg-binary"}]}},
        {"name": "psycopg-binary", "version": "3.3.2"},
        {"name": "pytest", "version": "9"},
        {"name": "ruff", "version": "0.15"},
    ]
}


def test_the_lock_is_followed_through_extras_and_markers_and_never_into_development_tools():
    found = helper().locked(LOCK, ["postgresql"], {"sys_platform": "linux"})
    assert found == {"httpx": "0.28.1", "idna": "3.22", "psycopg": "3.3.2", "psycopg-binary": "3.3.2"}
    assert helper().locked(LOCK, [], {"sys_platform": "linux"}) == {"httpx": "0.28.1", "idna": "3.22"}
    with pytest.raises(ValueError):
        helper().locked(LOCK, ["telepathy"])


@pytest.mark.skipif(shutil.which("uv") is None, reason="needs uv")
@pytest.mark.parametrize("extras", [(), ("benchmarks", "knowledge"), EXTRAS])
def test_the_repository_lock_reads_as_uv_exports_it(extras):
    flags = [arg for extra in extras for arg in ("--extra", extra)]
    done = subprocess.run(
        ["uv", "export", "--frozen", "--no-dev", "--no-emit-project", "--no-hashes", *flags], cwd=ROOT, capture_output=True, text=True
    )
    assert done.returncode == 0, done.stderr
    module = helper()
    exported = {}
    for line in done.stdout.splitlines():
        if line and not line.startswith(("#", " ")):
            requirement, _, marker = line.partition(" ; ")
            if not marker or module.marker_type()(marker).evaluate():
                if " @ git+" in requirement:  # a package from a git repository carries its commit, not a version
                    exported[module.normal(requirement.split(" @ ")[0])] = "git"
                    continue
                name, version = requirement.split("==")
                exported[module.normal(name)] = version
    lock = tomllib.loads((ROOT / "uv.lock").read_text())
    found = module.locked(lock, list(extras))
    from_git = {module.normal(one["name"]) for one in lock["package"] if "git" in one.get("source", {})}
    assert {name: "git" if name in from_git else version for name, version in found.items()} == exported
    assert not {"pytest", "ruff", "mypy", "pip-audit"} & set(found)


def checkout(tmp_path, receipt="services=weightroom,turnstile\ndatabase=sqlite\n"):
    """A checkout with this repository's pyproject and lock, and a receipt."""
    (tmp_path / ".venv").mkdir()
    shutil.copy(ROOT / "pyproject.toml", tmp_path)
    shutil.copy(ROOT / "uv.lock", tmp_path)
    (tmp_path / ".install-receipt").write_text(receipt)
    return tmp_path


def test_an_update_installs_only_the_locked_packages_that_differ(tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", str(tmp_path / "no-uv-here"))  # so pip installs, as on a machine without uv
    root = checkout(tmp_path)
    wanted = helper().locked(tomllib.loads((root / "uv.lock").read_text()), ["benchmarks", "knowledge", "console"])
    installed = dict(wanted, pypdf="6.20.1")
    del installed["idna"]
    calls = []
    helper().refresh(root, lambda command, **options: calls.append(command), installed.get, uv=None)
    python = str(root / ".venv/bin/python")
    assert calls[0] == [python, "-m", "pip", "install", "--no-deps", f"idna=={wanted['idna']}", f"pypdf=={wanted['pypdf']}"]
    assert calls[1][-2:] == ["--editable", str(root)]  # then the checkout, once per pyproject revision


def test_nothing_is_installed_when_the_environment_matches_and_uv_is_used_when_there(tmp_path):
    root = checkout(tmp_path, "services=loadcoach,spotter\ndatabase=sqlite\n")
    wanted = helper().locked(tomllib.loads((root / "uv.lock").read_text()), [])
    calls = []
    record = lambda command, **options: calls.append(command)  # noqa: E731
    helper().refresh(root, record, wanted.get)
    assert [command for command in calls if "--no-deps" in command and "--editable" not in command] == []
    calls.clear()
    fake_uv = tmp_path / "uv"
    fake_uv.write_text("")
    fake_uv.chmod(0o755)
    helper().refresh(root, record, {**wanted, "certifi": "1.0"}.get, uv=str(fake_uv))
    assert calls[0][:5] == [str(fake_uv), "pip", "install", "--python", str(root / ".venv/bin/python")]
    assert calls[0][5:] == ["--no-deps", f"certifi=={wanted['certifi']}"]


def test_a_dry_run_changes_nothing(tmp_path, capsys):
    root = checkout(tmp_path)
    calls = []
    helper().refresh(root, lambda command, **options: calls.append(command), {}.get, dry_run=True)
    assert calls == [] and "would change to match uv.lock (benchmarks, knowledge, console)" in capsys.readouterr().out
    assert not (root / ".venv/.owg-project-metadata").exists()


def test_a_failed_install_stops_before_the_checkout_is_registered(tmp_path):
    root = checkout(tmp_path)

    def fail(command, **options):
        raise subprocess.CalledProcessError(1, command)

    with pytest.raises(subprocess.CalledProcessError):
        helper().refresh(root, fail, {}.get)
    assert not (root / ".venv/.owg-project-metadata").exists()  # owg restart runs this again first, and stops if it fails


def test_a_package_the_lock_takes_from_git_installs_that_exact_commit(tmp_path, monkeypatch):
    """The suite's shared packages are not on PyPI: pip is given the locked repository, commit and folder."""
    monkeypatch.setenv("PATH", str(tmp_path / "no-uv-here"))
    root = checkout(tmp_path)
    lock = tomllib.loads((root / "uv.lock").read_text())
    shared = next(one for one in lock["package"] if one["name"] == "suite-backend-common")
    commit = shared["source"]["git"].split("#", 1)[1]
    wanted = helper().locked(lock, [])
    installed = {name: version for name, version in wanted.items() if name != "suite-backend-common"}
    calls = []
    helper().refresh(root, lambda command, **options: calls.append(command), installed.get, uv=None)
    assert (
        f"suite-backend-common @ git+https://github.com/JPKell/suite-packages@{commit}#subdirectory=packages/backend-common/python"
    ) in calls[0]
    assert re.fullmatch(r"[0-9a-f]{40}", commit)
