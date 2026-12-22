"""`owg update` installs the locked versions: uv.lock's runtime packages for the chosen extras, then this checkout."""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = (ROOT / "scripts" / "install-suite.sh").read_text()


def install_packages_function() -> str:
    """The `install_packages` shell function, cut out of the installer so it can run with stand-ins."""
    return re.search(r"^install_packages\(\) \{.*?^\}\n", SCRIPT, re.S | re.M).group(0)


def run(tmp_path, uv: str, with_lock: bool, extras: str = "postgresql benchmarks") -> subprocess.CompletedProcess:
    root = tmp_path / "root"
    root.mkdir()
    if with_lock:
        (root / "uv.lock").write_text("")
    calls = tmp_path / "calls"
    script = f"""set -Eeuo pipefail
ROOT={root}; UV={uv}; extras=({extras}); packages="$ROOT[{extras.replace(" ", ",")}]"
pip_install() {{ printf 'pip %s\\n' "$*" >> {calls}; }}
{install_packages_function()}
install_packages
"""
    done = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
    done.calls = calls.read_text().splitlines() if calls.exists() else []
    return done


def test_the_locked_requirements_are_installed_before_the_checkout(tmp_path):
    fake = tmp_path / "uv"
    fake.write_text(
        '#!/usr/bin/env bash\nprintf "uv %s\\n" "$*" >> '
        + str(tmp_path / "uv-calls")
        + '\nwhile [[ $# -gt 0 ]]; do [[ $1 == -o ]] && echo "starlette==1.10.0" > "$2"; shift; done\n'
    )
    fake.chmod(0o755)
    done = run(tmp_path, str(fake), with_lock=True)
    assert done.returncode == 0, done.stderr
    uv_call = (tmp_path / "uv-calls").read_text()
    assert "export --frozen --no-dev --no-emit-project --no-hashes" in uv_call and "--extra postgresql --extra benchmarks" in uv_call
    assert len(done.calls) == 2 and done.calls[0].startswith("pip -r ") and done.calls[1] == f"pip --no-deps -e {tmp_path / 'root'}"


def test_a_failed_export_installs_nothing_and_fails(tmp_path):
    fake = tmp_path / "uv"
    fake.write_text("#!/usr/bin/env bash\nexit 3\n")
    fake.chmod(0o755)
    done = run(tmp_path, str(fake), with_lock=True)
    assert done.returncode != 0 and done.calls == []


@pytest.mark.parametrize("uv,with_lock", [("", True), ("/usr/bin/uv", False)])
def test_without_uv_or_the_lock_pip_resolves_from_pyproject(tmp_path, uv, with_lock):
    done = run(tmp_path, uv, with_lock=with_lock)
    assert done.returncode == 0 and done.calls == [f"pip -e {tmp_path / 'root'}[postgresql,benchmarks]"]


@pytest.mark.skipif(shutil.which("uv") is None, reason="needs uv")
def test_the_repository_lock_exports_for_every_extra_the_installer_uses():
    flags = [arg for extra in ("postgresql", "benchmarks", "knowledge", "voice", "voice-gateway") for arg in ("--extra", extra)]
    done = subprocess.run(
        ["uv", "export", "--frozen", "--no-dev", "--no-emit-project", "--no-hashes", *flags], cwd=ROOT, capture_output=True, text=True
    )
    assert done.returncode == 0, done.stderr
    assert "starlette==1.10.0" in done.stdout and "psycopg-binary==" in done.stdout
