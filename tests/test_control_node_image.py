"""The control node's image and compose file (migration plan phase 9), checked without building them."""

import json
import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
DOCKERFILE = (ROOT / "Dockerfile").read_text()
COMPOSE = (ROOT / "compose.yaml").read_text()


def test_base_images_are_pinned_by_digest():
    """Every FROM and copied image names a digest, so a rebuild cannot pick up a different base."""
    images = re.findall(r"^FROM (\S+)", DOCKERFILE, re.M) + re.findall(r"COPY --from=(\S+:\S+)", DOCKERFILE)
    assert images and all("@sha256:" in image for image in images)


def test_runtime_runs_unprivileged_without_pip():
    """The final stage drops root and the package installer."""
    runtime = DOCKERFILE.split("# ---- 2. Runtime", 1)[1]
    assert re.search(r"^USER 10001", runtime, re.M) and "site-packages/pip" in runtime


def test_nothing_private_reaches_the_build_context():
    """Settings, secrets, keys, data, models and the git history stay out of the image."""
    ignored = set((ROOT / ".dockerignore").read_text().split())
    for entry in (".git", ".env", "settings/*.toml", "settings/*.env", "secrets/", "keys/", "data/", "models/", "*.db", ".venv/"):
        assert entry in ignored, entry


def test_every_service_is_hardened_and_runs_a_project_command():
    """Each compose service merges the hardening block and starts one of the project's own commands."""
    scripts = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["scripts"]
    services = re.split(r"^  (?=[a-z-]+:\n)", COMPOSE.split("\nservices:\n", 1)[1], flags=re.M)[1:]
    assert {block.split(":", 1)[0] for block in services} == {"weightroom", "turnstile", "toollocker", "voice-gateway"}
    for block in services:
        assert "<<: [*hardening, *image]" in block
        command = re.search(r'command: \["([a-z-]+)"', block).group(1)
        assert command in scripts, command
    hardening = COMPOSE.split("x-hardening:", 1)[1].split("\n\n", 1)[0]
    for setting in ("read_only: true", 'cap_drop: ["ALL"]', "no-new-privileges:true", "network_mode: host", "${OWG_UID"):
        assert setting in hardening, setting


@pytest.mark.skipif(not shutil.which("docker"), reason="docker is not installed")
def test_compose_file_is_valid():
    """docker compose accepts the file and resolves the shared blocks."""
    env = {"PATH": "/usr/bin:/bin", "OWG_ROOT": "/srv/openweightgym", "OWG_UID": "1000", "OWG_GID": "1000"}
    answer = subprocess.run(
        ["docker", "compose", "-f", str(ROOT / "compose.yaml"), "--profile", "voice", "config", "--format", "json"],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    if answer.returncode and "is not a docker command" in answer.stderr:
        pytest.skip("docker compose is not installed")
    assert answer.returncode == 0, answer.stderr
    services = json.loads(answer.stdout)["services"]
    assert all(service["read_only"] and service["network_mode"] == "host" for service in services.values())
