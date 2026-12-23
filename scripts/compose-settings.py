#!/usr/bin/env python3
"""Rewrite a copied control-node settings folder for the containers (phase 9 switchover).

Run it on the copy under /srv/suite/openweightgym/settings, never on the checkout's own folder, which
the systemd units keep using for going back. Without --apply it prints what it would change.

What changes, and why (docs/migration/phase9-runbook.md):

- the checkout's absolute path becomes /app, where the image keeps the code and mounts data, settings
  and keys (a tool server's `.venv/bin/python`, the files tool's folder);
- Weight Room listens on 0.0.0.0, because Docker publishes its port to the container's address, and
  trusts the network's gateway as its proxy, since nginx's requests arrive from there;
- Turnstile's plain HTTP listens on 0.0.0.0 and its TLS on the same address with ports of its own
  (`tls_ports`, each 10000 above its plain port), which Docker publishes on 10.88.0.1 and the LAN;
- each `[apps.NAME]` table with a public `url` and no `health_url` is asked for readiness at
  URL/health/ready through nginx, since a container cannot reach the host's 127.0.0.1:420NN.

Each file it changes is kept beside itself as NAME.before-compose-TIMESTAMP. Values that hold
credentials are never printed: a changed line is reported by its variable name.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
import tomllib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from loadcoach import suite_settings  # noqa: E402

CODE = "/app"
GATEWAY = "10.89.21.1"
EVERYWHERE = "0.0.0.0"
QUIET = ("SECRET", "TOKEN", "PASSWORD", "KEY")


def set_variable(text: str, name: str, value: str) -> str:
    """The .env text with NAME=value: the existing line replaced, or a new one added at the end."""
    lines = text.splitlines()
    for number, line in enumerate(lines):
        if line.split("=", 1)[0].strip() == name and not line.lstrip().startswith("#"):
            lines[number] = f"{name}={value}"
            break
    else:
        lines.append(f"{name}={value}")
    return "\n".join(lines) + "\n"


def front_variables(folder: Path) -> dict[str, str]:
    """The weightroom.env variables the containers need, worked out from what the files say now."""
    front = folder / "weightroom.toml"
    told = suite_settings.read_file(front, environ={})
    turnstile = told.get("turnstile", {})
    ports = list(turnstile.get("ports", [8442, 8443, 8444]))
    proxies = list(told.get("trusted_proxies", ["127.0.0.1"]))
    if GATEWAY not in proxies:
        proxies.append(GATEWAY)
    name = lambda *place: suite_settings.variable_name(front, place)  # noqa: E731
    return {
        name("host"): EVERYWHERE,
        name("trusted_proxies"): suite_settings.written(proxies),
        name("turnstile", "host"): EVERYWHERE,
        name("turnstile", "plain_hosts"): suite_settings.written([EVERYWHERE]),
        name("turnstile", "tls_hosts"): suite_settings.written([EVERYWHERE]),
        name("turnstile", "tls_ports"): suite_settings.written([port + 10000 for port in ports]),
    }


def app_health(text: str) -> tuple[str, list[str]]:
    """weightroom.toml's text with a `health_url` for each [apps.NAME] table that has a url but none."""
    told = tomllib.loads(text).get("apps", {})
    lines, said = text.splitlines(), []
    for name, table in told.items():
        if not isinstance(table, dict) or table.get("health_url") or not str(table.get("url", "")).startswith("https://"):
            continue
        heading = f"[apps.{name}]"
        start = next((n for n, line in enumerate(lines) if line.strip() == heading), None)
        if start is None:
            continue
        url = str(table["url"]).rstrip("/") + "/health/ready"
        lines.insert(start + 1, f"health_url = {json.dumps(url)}  # in Docker: through nginx (scripts/compose-settings.py)")
        said.append(f"[apps.{name}] health_url: (unset) → {url}")
    return "\n".join(lines) + ("\n" if text.endswith("\n") else ""), said


def plan(folder: Path, root: str) -> dict[Path, tuple[str, list[str]]]:
    """{file: (new text, what changed)} for every file that changes."""
    changes: dict[Path, tuple[str, list[str]]] = {}
    for path in sorted([*folder.glob("*.toml"), *folder.glob("*.env")]):
        text = path.read_text(encoding="utf-8")
        new, said = text, []
        if root and root.rstrip("/") != CODE:
            old = root.rstrip("/")
            for line in text.splitlines():
                if old in line and not line.lstrip().startswith("#"):
                    key = line.split("=", 1)[0].strip() or line.strip()
                    said.append(f"{key}: {old} → {CODE}" if not any(word in key.upper() for word in QUIET) else f"{key}: path")
            new = new.replace(old + "/", CODE + "/").replace(f'"{old}"', f'"{CODE}"')
        if path.name == "weightroom.toml":
            new, more = app_health(new)
            said += more
        if path.name == "weightroom.env":
            for name, value in front_variables(folder).items():
                before = suite_settings.parse_env(new, path).get(name)
                if before != value:
                    new = set_variable(new, name, value)
                    said.append(f"{name}: {before if before is not None else '(unset)'} → {value}")
        if new != text:
            changes[path] = (new, said)
    if (folder / "weightroom.toml").is_file() and not (folder / "weightroom.env").exists():
        env = folder / "weightroom.env"
        text = "".join(f"{name}={value}\n" for name, value in front_variables(folder).items())
        changes[env] = (text, [f"{name}: (unset) → {value}" for name, value in front_variables(folder).items()])
    return changes


def main(argv: list[str] | None = None) -> int:
    """Print or apply the rewrite."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--settings", type=Path, required=True, help="the copied settings folder")
    parser.add_argument("--from-root", default="", help="the checkout the folder was copied from, such as /home/me/openWeightGym")
    parser.add_argument("--apply", action="store_true", help="write the changes (otherwise only print them)")
    asked = parser.parse_args(argv)
    folder = asked.settings.resolve()
    if not (folder / "weightroom.toml").is_file():
        raise SystemExit(f"{folder} has no weightroom.toml: this is for a control node's settings")
    changes = plan(folder, asked.from_root)
    if not changes:
        print("Nothing to change.")
        return 0
    stamp = time.time_ns()
    for path, (text, said) in changes.items():
        print(path.name)
        for line in said:
            print("  " + line)
        if asked.apply:
            if path.exists():
                shutil.copy2(path, path.with_name(f"{path.name}.before-compose-{stamp}"))
            mode = path.stat().st_mode & 0o777 if path.exists() else 0o600
            temporary = path.with_name(path.name + ".new")
            temporary.write_text(text, encoding="utf-8")
            temporary.chmod(mode)
            temporary.replace(path)
    print("Applied." if asked.apply else "Not applied: run again with --apply.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
