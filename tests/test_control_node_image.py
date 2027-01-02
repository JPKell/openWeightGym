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


def test_the_runtime_can_sign_node_certificates():
    """Turnstile runs `step ca sign` for each compute node's certificate: the runtime stage carries the binary."""
    runtime = DOCKERFILE.split("Runtime: no compilers", 1)[1]
    assert re.search(r"^COPY --from=smallstep/step-cli:\S+@sha256:\S+ /usr/local/bin/step /usr/local/bin/step$", runtime, re.M)


def test_the_runtime_can_make_encrypted_backups():
    """The control node's backups need age and PostgreSQL 18's client tools in the container."""
    runtime = DOCKERFILE.split("Runtime: no compilers", 1)[1]
    installed = " ".join(re.findall(r"apt-get install -y --no-install-recommends ([^\\&]+)", runtime)).split()
    assert {"age", "postgresql-client-18"} <= set(installed)


def test_runtime_runs_unprivileged_without_pip_or_git():
    """The final stage drops root, the package installer and git; the build records the commit instead."""
    runtime = DOCKERFILE.split("Runtime: no compilers", 1)[1]
    assert re.search(r"^USER 10001", runtime, re.M) and "site-packages/pip" in runtime
    installed = re.search(r"apt-get install -y --no-install-recommends ([^\\&]+)", runtime).group(1).split()
    assert "git" not in installed and "OWG_COMMIT=${OWG_COMMIT}" in runtime


def test_the_console_is_built_in_a_stage_of_its_own_and_node_stays_out_of_the_runtime():
    """Phase 11: Vite builds the React console with the npm token as a build secret; only its output is copied on."""
    web = DOCKERFILE.split(" AS web", 1)[1].split("# ---- 2.", 1)[0]
    assert "--mount=type=secret,id=npm_token,env=NODE_AUTH_TOKEN npm ci" in web and "npm run build" in web
    assert "NODE_AUTH_TOKEN=" not in DOCKERFILE and "ARG NODE_AUTH_TOKEN" not in DOCKERFILE  # never an argument or a layer
    assert "COPY --from=web /web/dist web/dist" in DOCKERFILE
    runtime = DOCKERFILE.split("Runtime: no compilers", 1)[1]
    assert "npm" not in runtime and not re.search(r"^FROM node", runtime, re.M) and "node_modules" not in runtime
    assert "secrets: [npm_token]" in COMPOSE and "npm_token: {environment: NODE_AUTH_TOKEN}" in COMPOSE
    ignored = (ROOT / ".dockerignore").read_text().split()
    assert "web/node_modules/" in ignored and "web/dist/" in ignored


def test_the_version_label_reads_the_recorded_commit_without_git(tmp_path, monkeypatch):
    """No repository (the image): the Components page shows the commit and tag the build recorded."""
    from loadcoach.component_versions import git_version

    monkeypatch.setenv("OWG_COMMIT", "eef96413abcdef0123")
    monkeypatch.setenv("OWG_TAG", "v0.3.2")
    assert git_version(tmp_path) == "v0.3.2 (eef96413abcd)"
    monkeypatch.setenv("PATH", str(tmp_path))  # no git binary at all
    assert git_version(tmp_path) == "v0.3.2 (eef96413abcd)"
    monkeypatch.delenv("OWG_COMMIT")
    assert git_version(tmp_path) == ""


def test_nothing_private_reaches_the_build_context():
    """Settings, secrets, keys, data, models and the git history stay out of the image."""
    ignored = set((ROOT / ".dockerignore").read_text().split())
    for entry in (".git", ".env", "settings/*.toml", "settings/*.env", "secrets/", "keys/", "data/", "models/", "*.db", ".venv/"):
        assert entry in ignored, entry


def test_every_service_is_hardened_and_runs_a_project_command():
    """Each compose service merges the hardening block and starts one of the project's own commands."""
    scripts = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["scripts"]
    services = re.split(r"^  (?=[a-z-]+:\n)", COMPOSE.split("\nservices:\n", 1)[1].split("\nnetworks:\n", 1)[0], flags=re.M)[1:]
    assert {block.split(":", 1)[0] for block in services} == {"weightroom", "turnstile", "toollocker", "voice-gateway"}
    for block in services:
        name = block.split(":", 1)[0]
        assert "<<: [*hardening, *image]" in block if name == "turnstile" else "<<: [*hardening, *image, *joined]" in block
        command = re.search(r'command: \["([a-z-]+)"', block).group(1)
        assert command in scripts, command
    hardening = COMPOSE.split("x-hardening:", 1)[1].split("\n\n", 1)[0]
    for setting in ("read_only: true", 'cap_drop: ["ALL"]', "no-new-privileges:true", "${OWG_UID"):
        assert setting in hardening, setting
    # The suite forbids host networking (docs/docker.md): the others join Turnstile's namespace on the bridge.
    assert re.findall(r"network_mode: (.+)", COMPOSE) == ['"service:turnstile"']
    assert "subnet: 10.89.21.0/24, gateway: 10.89.21.1" in COMPOSE  # port 42021 in the suite's registry
    published = re.findall(r'"([^"]+):(\d+(?:-\d+)?):(\d+(?:-\d+)?)"', COMPOSE)
    assert published and all(
        address in ("127.0.0.1", "10.88.0.1", "${OWG_LAN_ADDRESS:?set OWG_LAN_ADDRESS}") for address, _, _ in published
    )  # never every address
    # Plain HTTP is not published on the host (phase 14): only nginx's console port and the TLS ports.
    assert [(a, p, t) for a, p, t in published if a == "127.0.0.1"] == [("127.0.0.1", "8440", "8440")]


@pytest.mark.skipif(not shutil.which("docker"), reason="docker is not installed")
def test_compose_file_is_valid():
    """docker compose accepts the file and resolves the shared blocks."""
    env = {"PATH": "/usr/bin:/bin", "OWG_LAN_ADDRESS": "10.77.10.42", "OWG_UID": "1000", "OWG_GID": "1000"}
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
    assert all(service["read_only"] for service in services.values())
    assert list(services["turnstile"]["networks"]) == ["app"]
    assert all(
        service["network_mode"] == "service:turnstile" and "ports" not in service
        for name, service in services.items()
        if name != "turnstile"
    )
    turnstile = {(port.get("host_ip"), port["published"], port["target"]) for port in services["turnstile"]["ports"]}
    assert ("10.88.0.1", "8442", 18442) in turnstile and ("127.0.0.1", "8442", 8442) not in turnstile
    assert ("127.0.0.1", "8440", 8440) in turnstile and not any(target == 9443 for _, _, target in turnstile)  # ToolLocker stays inside
    # Turnstile has every shared mount and, alone, the control node's model storage.
    mounts = {
        name: {(v["source"], v["target"], v.get("read_only", False)) for v in service["volumes"]} for name, service in services.items()
    }
    models = ("/mnt/owg", "/mnt", False)
    logs = ("/run/suite-app-logs", "/run/suite-app-logs", True)  # Weight Room alone reads the apps' logs
    assert mounts["turnstile"] - {models} == mounts["weightroom"] - {logs} == mounts["toollocker"]
    assert logs in mounts["weightroom"] and "docker.sock" not in COMPOSE
    storage = next(v for v in services["turnstile"]["volumes"] if v["target"] == "/mnt")
    assert storage["bind"]["propagation"] == "rslave"  # the NAS mounts later, from the host
    assert all(models not in held for name, held in mounts.items() if name != "turnstile")
    assert all(logs not in held for name, held in mounts.items() if name != "weightroom")
