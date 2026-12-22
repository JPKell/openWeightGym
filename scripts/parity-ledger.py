#!/usr/bin/env python3
"""Write docs/migration/parity.md: one row per feature, for proving nothing is lost in the migration.

Rows come from docs/migration/routes.json (scripts/inventory-routes.py), the console's navigation
(weightroom.navigation.NAV_SECTIONS), the settings catalogue (loadcoach.setting_catalog), the
abilities groups may hold, the command-line commands and the background jobs. "Tests" are the test
files that name the feature (a route's path, a setting's or ability's name, a command); a row with
none is listed under "Not covered yet" at the top.

The "Ported", "Verified live" and "Notes" columns are kept by hand: running this again keeps what
they say for every row that still exists, matched by the row's id. Run it after the route inventory.
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
OUTPUT = ROOT / "docs/migration/parity.md"
MANUAL = ("ported", "verified", "notes")

# Background work each program does by itself, found by looking for loops that sleep (2026-12-21).
JOBS = [
    ("weightroom", "watch", "weightroom/app.py", "polls compute for the Status page"),
    ("weightroom", "watch_alerts", "weightroom/app.py", "collects operational alerts and sends notifications"),
    ("weightroom", "sweep", "weightroom/conversations.py", "conversation retention and temporary-chat expiry"),
    ("weightroom", "ScheduleWorker", "weightroom/schedules.py", "runs saved schedules and the built-in control node backup"),
    ("weightroom", "worker", "weightroom/database_console.py", "database console jobs"),
    ("turnstile", "tidy", "turnstile/app.py", "daily: sessions, SSO, event-log and observation pruning, reliability"),
    ("turnstile", "rotate_due_keys", "turnstile/app.py", "scheduled machine-key rotation"),
    ("turnstile", "checkpoint_installations", "turnstile/app.py", "model installation progress"),
    ("turnstile", "Machines.run", "turnstile/machines.py", "polls every node"),
    ("turnstile", "renew", "turnstile/realtime.py", "realtime session renewal"),
    ("turnstile", "snapshots", "turnstile/media_jobs.py", "media job progress"),
    ("turnstile", "mirror", "plugins/_turnstile.py", "plugin catalogue mirror"),
    ("turnstile", "Controller.run", "plugins/_controller.py", "plugin workers"),
    ("loadcoach", "forget_old_entries", "loadcoach/app.py", "log and batch retention"),
    ("loadcoach", "send_log", "loadcoach/front.py", "forwards event entries to the control node"),
    ("loadcoach", "keep_valid", "loadcoach/node_certificate.py", "node certificate renewal"),
    ("loadcoach", "keep_fresh", "loadcoach/tls.py", "TLS listener certificate reload"),
    ("loadcoach", "Qualification.run", "loadcoach/qualification.py", "idle image-model qualification"),
    ("loadcoach", "component_versions.watch", "loadcoach/component_versions.py", "installed component versions"),
    ("loadcoach", "settings.follow", "loadcoach/settings.py", "follows settings changes from the control node"),
    ("loadcoach", "ObservationStore.run", "loadcoach/observation_store.py", "observation span writer"),
    ("loadcoach", "Packages.follow", "soundroom/packages.py", "audio package installs"),
    ("spotter", "keep_watch", "spotter/app.py", "telemetry readings"),
    ("spotter", "keep_files", "spotter/app.py", "model-file index"),
    ("voice", "maintain", "voice/service.py", "voice sessions"),
    ("voice-gateway", "reap", "voice/gateway.py", "ends idle calls"),
    ("voice-gateway", "refresh_prompts", "voice/gateway.py", "saved voice prompts"),
]


# What each job's loop calls each round, as tests name it: a test of the work covers the job.
WORK = {
    "watch_alerts": ["collect_alerts", "notifications.process"],
    "tidy": ["forget_sessions", "sso.forget", "log.prune", "prune_observations", "reliability.prune", "Reliability.prune"],
    "rotate_due_keys": ["rotate_due_keys_once"],
    "checkpoint_installations": ["store.checkpoint"],
    "forget_old_entries": ["log.prune", "observation_store.prune", "Batches.prune"],
    "send_log": ["send_now", "compute_sends_its_entries", "compute_keeps_what_front_does_not_have"],
    "keep_valid": ["NodeCertificate"],
    "keep_fresh": ["listener.reload"],
    "keep_watch": ["readings_are_kept"],
    "keep_files": ["FileIndex"],
    "maintain": ["voice_maintain"],
    "reap": ["browser_sessions"],
    "refresh_prompts": ["prompt_recordings"],
}


# Installer paths (phase 5 piece B). Who uses each, from the two installations' receipts and shell
# history on 2026-12-21: k-srv (front, Ubuntu 26.04, user mode) and jpk-main (compute, Arch, user mode).
# A flag set through the interactive prompts counts as used. Flags not listed here: used by neither.
INSTALLER_USED = {
    "install.sh --dir": "both (owg passes it)",
    "install.sh --topology": "both (prompt: front, compute)",
    "install.sh --yes": "both (owg --yes)",
    "install.sh --express": "both (alias of --yes)",
    "install.sh --admin": "k-srv (prompt)",
    "install.sh --front-url": "jpk-main (from --join)",
    "install.sh --join": "jpk-main",
    "install.sh --code": "jpk-main",
    "install.sh --llama": "both (auto)",
    "install.sh --database": "both (sqlite)",
    "install.sh --platform-services": "both (default)",
    "install.sh --wake-mac": "jpk-main (prompt)",
    "install.sh --wake-address": "jpk-main (prompt)",
    "install.sh --behind-proxy": "k-srv (prompt)",
    "install.sh --plain": "both",
    "install.sh --update": "both (owg update)",
    "install.sh --components": "jpk-main (owg install)",
    "install.sh --uninstall": "both (owg uninstall, before reinstalls)",
    "install.sh --strata": "both (keep)",
    "install.sh --strata-host-ram-mib": "both (default)",
    "install.sh --sdcpp": "jpk-main (install)",
    "install.sh --sdcpp-backend": "jpk-main (cuda)",
    "install.sh --audiocpp": "jpk-main (install)",
    "install.sh --audiocpp-backend": "jpk-main (cuda)",
    "install.sh --whispercpp": "jpk-main (install)",
    "install.sh --whispercpp-backend": "jpk-main (cuda)",
    "install.sh --classifier-tools": "jpk-main (install)",
    "install.sh --help": "both",
    "install.sh -h": "both",
    "install-suite.sh --install-postgresql": "neither (install.sh passes it only for PostgreSQL)",
    "install-suite.sh --provision-postgresql": "neither (install.sh passes it only for PostgreSQL)",
    "install-suite.sh --compute-url": "neither (install.sh passes it only for a front with a fixed compute)",
    "uninstall.sh --dir": "both (owg uninstall)",
    "uninstall.sh --plain": "both",
    "uninstall.sh --yes": "both (owg uninstall --yes)",
    "uninstall.sh --for-reinstall": "both (install.sh over an old installation)",
    "uninstall.sh --help": "both",
    "uninstall.sh -h": "both",
    "mode user": "both",
    "mode system (/opt/openweightgym, /etc/openweightgym, service account)": "neither",
    "first install, interactive (curl piped to bash, prompts)": "k-srv (7 times), jpk-main (once)",
    "first install, pairing (curl piped to bash with --join URL --code CODE)": "jpk-main (5 times)",
    "topology all (front and compute on one machine)": "neither",
    "topology front": "k-srv",
    "topology compute": "jpk-main",
    "distro apt (Debian, Ubuntu)": "k-srv (Ubuntu 26.04)",
    "distro pacman (Arch)": "jpk-main (Omarchy)",
    "distro dnf / yum (Fedora, RHEL)": "neither",
    "distro zypper (openSUSE)": "neither",
    "WSL2 notes and checks": "neither",
    "database sqlite": "both",
    "database postgresql (install, provision, pgvector, DSNs)": "neither",
    "NAS model storage (owg nas, --nas*)": "neither",
    "voice services (--voice)": "neither",
    "power rule (--power-control)": "neither",
    "linger (services run without a login)": "jpk-main (enabled), k-srv (wanted, not enabled)",
}
# The owner's piece B choice (2026-12-21): only these went; every other path stays.
RETIRED = {
    "distro dnf / yum (Fedora, RHEL)": "retired 2026-12-21 (phase 5 piece B)",
    "distro zypper (openSUSE)": "retired 2026-12-21 (phase 5 piece B)",
    "WSL2 notes and checks": "retired 2026-12-21 (phase 5 piece B)",
}
# Paths that are not flags: (id, where).
INSTALLER_PATHS = [
    ("mode user", "install.sh"),
    ("mode system (/opt/openweightgym, /etc/openweightgym, service account)", "install.sh, uninstall.sh, scripts/lib/receipt.sh"),
    ("first install, interactive (curl piped to bash, prompts)", "install.sh"),
    ("first install, pairing (curl piped to bash with --join URL --code CODE)", "install.sh"),
    ("topology all (front and compute on one machine)", "install.sh, scripts/install-suite.sh"),
    ("topology front", "install.sh"),
    ("topology compute", "install.sh"),
    ("distro apt (Debian, Ubuntu)", "scripts/lib/detect.sh"),
    ("distro pacman (Arch)", "scripts/lib/detect.sh"),
    ("distro dnf / yum (Fedora, RHEL)", "scripts/lib/detect.sh, scripts/install-suite.sh"),
    ("distro zypper (openSUSE)", "scripts/lib/detect.sh, scripts/install-suite.sh"),
    ("WSL2 notes and checks", "install.sh, scripts/lib/detect.sh"),
    ("database sqlite", "scripts/install-suite.sh"),
    ("database postgresql (install, provision, pgvector, DSNs)", "scripts/install-suite.sh, uninstall.sh"),
    ("NAS model storage (owg nas, --nas*)", "install.sh, scripts/lib/nas.sh, scripts/owg"),
    ("voice services (--voice)", "install.sh, scripts/install-suite.sh"),
    ("power rule (--power-control)", "install.sh"),
    ("linger (services run without a login)", "install.sh"),
]
INSTALLER_TESTS = {
    "mode system": r"--system|mode=system|SYSTEM=1",
    "distro dnf": r"\bdnf\b|fedora",
    "distro zypper": r"zypper|suse",
    "distro apt": r"apt-get|ubuntu",
    "distro pacman": r"pacman|\barch\b",
    "WSL2": r"wsl|WSL",
    "database postgresql": r"--database postgresql|provision-postgresql",
    "NAS model": r"--nas|nas_share",
    "voice services": r"'--voice'|--voice\b",
    "power rule": r"power-control|power_rule",
    "topology all": r"--topology all|'all'",
    "first install, pairing": r"--join",
    "first install, interactive": r"ask_yes_no|interactive",
    "linger": r"linger",
    "mode user": r"mode=user",
    "database sqlite": r"--database sqlite",
    "topology front": r"--topology front|'front'",
    "topology compute": r"--topology compute|'compute'",
}


def installer_flags() -> list[tuple[str, str]]:
    """Every option the installer scripts parse: (\"script --flag\", file)."""
    found = []
    for script in ("install.sh", "scripts/install-suite.sh", "uninstall.sh"):
        text = (ROOT / script).read_text(encoding="utf-8")
        for match in re.finditer(r"^\s+((?:--?[a-z][a-z0-9-]*\|?)+)\)", text, re.M):
            for flag in match.group(1).split("|"):
                if flag:
                    found.append((f"{Path(script).name} {flag}", script))
    return list(dict.fromkeys(found))


def test_corpus() -> dict[str, str]:
    """Every test file's text, by name."""
    return {path.name: path.read_text(encoding="utf-8", errors="ignore") for path in sorted((ROOT / "tests").glob("*.py"))}


def path_pattern(path: str) -> re.Pattern[str]:
    """A route path as tests write it: parameters as anything, or as the literal template."""
    parts = re.split(r"(\{[^}]+\})", path)
    body = "".join(r"""[^'"\s?#]+""" if part.startswith("{") else re.escape(part) for part in parts)
    return re.compile(r"""['"f/]""" + body.lstrip("/") + r"""(?=['"?#\s)]|$)""" if body.startswith("/") else body)


def covering(pattern: re.Pattern[str], corpus: dict[str, str]) -> list[str]:
    """The test files whose text matches."""
    return [name for name, text in corpus.items() if pattern.search(text)]


def word(name: str) -> re.Pattern[str]:
    """A setting, ability or command name, quoted or on its own."""
    return re.compile(r"""(?<![\w-])""" + re.escape(name) + r"""(?![\w-])""")


def commands() -> list[tuple[str, str, str]]:
    """(program, command, file:line) for every typer command and every `owg` command."""
    found = []
    programs = {
        "loadcoach/cli.py": "loadcoach",
        "loadcoach/classifier_jobs.py": "loadcoach classifier",
        "mirrorwall/install.py": "mirrorwall",
        "spotter/app.py": "spotter",
        "toollocker/door.py": "toollocker",
        "turnstile/app.py": "turnstile",
        "voice/gateway.py": "voice-gateway",
        "voice/service.py": "voice",
        "weightroom/app.py": "weightroom",
    }
    for relative, program in programs.items():
        for node in ast.walk(ast.parse((ROOT / relative).read_text(encoding="utf-8"))):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for decorator in node.decorator_list:
                if isinstance(decorator, ast.Call) and getattr(decorator.func, "attr", "") == "command":
                    named = next((arg.value for arg in decorator.args if isinstance(arg, ast.Constant)), None)
                    found.append((program, named or node.name.replace("_", "-"), f"{relative}:{node.lineno}"))
    owg = (ROOT / "scripts/owg").read_text(encoding="utf-8")
    block = owg[owg.index('case "$command" in\n') :]
    block = block[: block.index("esac")]
    for match in re.finditer(r"^\s+([a-z|-]+)\)", block, re.M):
        for name in match.group(1).split("|"):
            if not name.startswith("-") and name not in ("help", "log"):
                found.append(("owg", name, "scripts/owg"))
    return found


def kept(path: Path) -> dict[str, dict[str, str]]:
    """The hand-kept columns of the current ledger, by row id."""
    if not path.exists():
        return {}
    rows = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if len(cells) == 8 and cells[0].startswith("`") and cells[0].endswith("`"):
            rows[cells[0].strip("`")] = dict(zip(MANUAL, cells[5:8]))
    return rows


def cell(text: str) -> str:
    """Safe inside a Markdown table."""
    return text.replace("|", "\\|").replace("\n", " ")


def tests_cell(names: list[str]) -> str:
    """At most three test files, and how many more."""
    if not names:
        return "**none**"
    shown = ", ".join(name.removesuffix(".py") for name in names[:3])
    return shown + (f" +{len(names) - 3}" if len(names) > 3 else "")


def new_home(kind: str, program: str, returns: list[str]) -> str:
    """Where the plan moves it (audit/migrate-openweightgym.md)."""
    if kind == "page":
        return "React page (11)"
    if kind == "route" and program == "weightroom":
        return "React page (11)" if set(returns) & {"page", "fragment"} else "console API on FastAPI (7)"
    if kind == "route":
        return "FastAPI router, same path (7)"
    if kind == "setting":
        return "settings store; secrets as `*_FILE` (6)"
    if kind == "command":
        return "unchanged (owg CLI; 9 changes what it runs)"
    if kind == "job":
        return "same program (7)"
    return "suite-auth abilities (10)"


def rows(corpus: dict[str, str]) -> list[dict]:
    """Every feature, with the test files that name it."""
    from loadcoach import setting_catalog
    from loadcoach.groups import ABILITIES
    from weightroom.app import FRONT_ABILITIES
    from weightroom.navigation import NAV_SECTIONS

    found = []
    for section, groups in NAV_SECTIONS.items():
        for heading, urls in groups:
            for url in urls:
                found.append(
                    {
                        "id": f"page {url}",
                        "section": "Pages",
                        "feature": f"{section} → {heading}: `{url}`",
                        "today": "weightroom",
                        "tests": covering(path_pattern(url), corpus),
                        "home": new_home("page", "weightroom", []),
                    }
                )
    inventory = json.loads((ROOT / "docs/migration/routes.json").read_text(encoding="utf-8"))["routes"]
    for route in inventory:
        found.append(
            {
                "id": f"{route['program']} {route['method']} {route['path']}",
                "section": f"Routes: {route['program']}",
                "feature": f"`{route['method']} {route['path']}` ({', '.join(route['returns'])}"
                + (f"; needs {', '.join(route['abilities'])}" if route["abilities"] else "")
                + ")",
                "today": route["source"] or route["handler"],
                "tests": covering(path_pattern(route["path"]), corpus),
                "home": new_home("route", route["program"], route["returns"]),
            }
        )
    for (program, name), entry in sorted(setting_catalog.CATALOG.items()):
        label = getattr(entry, "label", "") or name
        found.append(
            {
                "id": f"setting {program}.{name}",
                "section": "Settings",
                "feature": f"`{program}.{name}`: {label}",
                "today": f"loadcoach/setting_catalog.py ({getattr(entry, 'page', '') or 'general'})",
                "tests": covering(word(name), corpus),
                "home": new_home("setting", program, []),
            }
        )
    for name in sorted({**ABILITIES, **FRONT_ABILITIES}):
        found.append(
            {
                "id": f"ability {name}",
                "section": "Abilities",
                "feature": f"`{name}`",
                "today": "loadcoach/groups.py" if name in ABILITIES else "weightroom/app.py FRONT_ABILITIES",
                "tests": covering(word(name), corpus),
                "home": new_home("ability", "", []),
            }
        )
    for program, name, where in commands():
        pattern = (
            word(name)
            if program != "owg"
            else re.compile(
                r"owg[^\n]{0,40}\b" + re.escape(name) + r'\b|["\']' + re.escape(name) + r'["\']' + r'|["\']--' + re.escape(name) + r'["\']'
            )
        )  # owg update and repair are install.sh --update / --repair
        found.append(
            {
                "id": f"command {program} {name}",
                "section": "Commands",
                "feature": f"`{program} {name}`",
                "today": where,
                "tests": covering(pattern, corpus),
                "home": new_home("command", program, []),
            }
        )
    for program, name, where, what in JOBS:
        short = name.split(".")[-1]
        pattern = re.compile("|".join([word(short).pattern] + [re.escape(one) for one in WORK.get(short, [])]))
        found.append(
            {
                "id": f"job {program} {name}",
                "section": "Background jobs",
                "feature": f"{program}: `{name}`, {what}",
                "today": where,
                "tests": covering(pattern, corpus),
                "home": new_home("job", program, []),
            }
        )
    passed = set(re.findall(r"--[a-z][a-z0-9-]*", " ".join(re.findall(r"options(?:\+?=)\(([^)]*)\)", (ROOT / "install.sh").read_text()))))
    for name, where in installer_flags() + INSTALLER_PATHS:
        used = INSTALLER_USED.get(name, "")
        if not used and name.startswith("install-suite.sh "):
            used = "both, through install.sh" if name.split()[1] in passed else "neither (direct runs of install-suite.sh only)"
        flag = name.split()[-1] if name.split()[-1].startswith("-") else ""
        key = next((key for key in INSTALLER_TESTS if name.startswith(key)), None)
        pattern = re.compile(INSTALLER_TESTS[key]) if key else re.compile(r"""['"\s]""" + re.escape(flag) + r"""(?![\w-])""")
        found.append(
            {
                "id": f"installer {name}",
                "section": "Installer paths",
                "feature": f"{name}: used by {used or 'neither'}",
                "today": where,
                "tests": covering(pattern, corpus),
                "home": RETIRED.get(name, "kept (owner, 2026-12-21)"),
            }
        )
    return found


def main() -> None:
    """Write the ledger, keeping its hand-kept columns."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", default=str(OUTPUT))
    output = Path(parser.parse_args().output)
    manual = kept(output)
    features = rows(test_corpus())
    sections: dict[str, list[dict]] = {}
    for row in features:
        sections.setdefault(row["section"], []).append(row)
    uncovered = [row for row in features if not row["tests"]]
    lines = [
        "# Parity ledger",
        "",
        "One row per feature of openWeightGym, so every migration phase can show nothing was lost",
        "(`~/repos/galaxy-standards/audit/migrate-openweightgym.md`, phase 0). Written by",
        "`scripts/parity-ledger.py` from `docs/migration/routes.json` (`scripts/inventory-routes.py`), the",
        "navigation, the settings catalogue, the abilities, the commands and the background jobs.",
        "",
        "- **Tests**: test files that name the feature (its path, name or command). A path built at run time",
        '  in a test is not seen, so "none" means "none found by name", to be checked before writing one.',
        "- **New home**: where the plan moves it, with the phase.",
        "- **Ported**, **Verified live**, **Notes**: kept by hand. Regenerating keeps them by row id. Mark",
        '  "Ported" with the commit, "Verified live" with the date checked on k-srv or the node, and a bug',
        '  that is not fixed during the move as "known, unchanged" in Notes (rule 1).',
        "",
        f"{len(features)} features; {len(uncovered)} without a test that names them.",
        "",
        "## Summary",
        "",
        "| Section | Features | Without a test |",
        "|---|---:|---:|",
    ]
    for name, members in sections.items():
        lines.append(f"| {name} | {len(members)} | {sum(1 for row in members if not row['tests'])} |")
    for name, members in sections.items():
        lines += [
            "",
            f"## {name}",
            "",
            "| Id | Feature | Today | Tests | New home | Ported | Verified live | Notes |",
            "|---|---|---|---|---|---|---|---|",
        ]
        for row in members:
            hand = manual.get(row["id"], {})
            lines.append(
                "| "
                + " | ".join(
                    [
                        f"`{cell(row['id'])}`",
                        cell(row["feature"]),
                        cell(row["today"]),
                        tests_cell(row["tests"]),
                        cell(row["home"]),
                        *(hand.get(key, "") for key in MANUAL),
                    ]
                )
                + " |"
            )
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(
        f"{len(features)} features, {len(uncovered)} without a test: "
        + ", ".join(f"{name} {sum(1 for row in members if not row['tests'])}/{len(members)}" for name, members in sections.items())
    )


if __name__ == "__main__":
    main()
