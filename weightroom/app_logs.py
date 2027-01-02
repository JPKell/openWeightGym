"""The Logs page of the Apps tab: what the suite's apps printed, read through the front machine's log helper.

Weight Room runs in a container and is not given Docker's socket, which is root on the host. galaxy-standards'
`ops/app-logs` answers at a socket of its own and can only list the suite's apps and read their containers' logs.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from loadcoach.suite_log import redact, redact_text
from weightroom.suite_apps import Entry
from weightroom.system_log_views import CONTINUATION, workspace

SOCKET = Path("/run/suite-app-logs/logs.sock")
MOST_LINES = 5000
ANSWER = 32 * 1024 * 1024  # bytes; the helper itself stops at 8 Mi characters
LIMIT = 30.0  # seconds; the helper gives up at 20
NOT_INSTALLED = (
    "The log helper is not installed on the front machine. "
    "Run sudo /opt/suite-standards/ops/app-logs/setup.sh there, then restart Weight Room."
)


class Unavailable(Exception):
    """The helper gave no logs; the message says why, for the person reading the page."""


async def ask(question: dict[str, Any]) -> dict[str, Any]:
    """One question to the helper and its answer."""
    try:
        async with asyncio.timeout(LIMIT):
            reader, writer = await asyncio.open_unix_connection(str(SOCKET), limit=ANSWER)
            try:
                writer.write(json.dumps(question).encode() + b"\n")
                await writer.drain()
                told = json.loads(await reader.readline())
            finally:
                writer.close()
    except FileNotFoundError:
        raise Unavailable(NOT_INSTALLED) from None
    except (OSError, ValueError):  # refused, timed out (an OSError), cut off or too long
        raise Unavailable("The log helper on the front machine is not answering. See journalctl -u 'suite-app-logs@*' there.") from None
    if not isinstance(told, dict):
        raise Unavailable("The log helper on the front machine gave an answer that cannot be read.")
    if "error" in told:
        raise Unavailable(str(told["error"].get("message") or "The log helper refused."))
    return told


def choices(apps: list[dict[str, Any]], entries: list[Entry]) -> list[dict[str, str]]:
    """The helper's apps by title. The catalogue may name an app differently, so its entry is found by port first."""
    titles = {one.key: one.title for one in entries}
    ports = {one.port: one.title for one in entries if one.port}
    found = [
        {"name": str(app["name"]), "title": ports.get(app.get("port", 0)) or titles.get(app["name"]) or str(app["name"])} for app in apps
    ]
    return sorted(found, key=lambda one: (one["title"].casefold(), one["name"]))


def clean(line: str) -> str:
    """A line without the secrets an app should not have printed. Suite apps redact their own; this is a second look."""
    stamp, space, text = line.partition(" ")
    if text.startswith("{"):
        try:
            return stamp + space + json.dumps(redact(json.loads(text)), ensure_ascii=False)
        except (ValueError, RecursionError):
            pass
    return stamp + space + redact_text(text)


def message(raw: str) -> str:
    """What a suite JSON line says, in one line: its message, then the request it was about. '' for any other line."""
    try:
        said = json.loads(raw.partition(" ")[2])
    except (ValueError, RecursionError):
        return ""
    if not isinstance(said, dict) or not (said.get("msg") or said.get("event")):
        return ""
    words = [str(said.get("msg") or said["event"])]
    if said.get("route") and str(said["route"]) not in words[0]:  # a request line's message has the three already
        words.append(f"{said.get('method') or ''} {said['route']} {said.get('status') or ''}".strip())
    if said.get("duration_ms") is not None:
        words.append(f"{said['duration_ms']} ms")
    problem = said.get("error")
    if isinstance(problem, dict) and problem.get("type"):
        words.append(f"{problem['type']}: {problem.get('message', '')}")
    return " · ".join(words)


def joined(lines: list[str]) -> list[str]:
    """Docker puts a time before every line, so a traceback's own lines lose theirs to stay with the entry they continue."""
    told: list[str] = []
    after_text = False
    for line in lines:
        text = line.partition(" ")[2]
        told.append(text if after_text and CONTINUATION.match(text) else line)
        after_text = not text.startswith("{")
    return told


def journal(containers: list[dict[str, Any]], app: str) -> dict[str, Any]:
    """The containers' lines as one journal in time order, in the shape System logs has."""
    lines: list[tuple[float, str]] = []
    services: dict[str, list[str]] = {}
    for container in containers:
        for entry in workspace(joined([clean(str(line)) for line in container["lines"]]), app, str(container["service"]), "UTC")["entries"]:
            lines.append((entry["epoch"] or 0, entry["raw"]))
            services.setdefault(entry["raw"], []).append(entry["source"])
    lines.sort(key=lambda one: one[0])
    shown = workspace([raw for _, raw in lines], app, "", "UTC")
    for entry in shown["entries"]:
        entry["source"] = services[entry["raw"]].pop(0)
        entry["message"] = message(entry["raw"]) or entry["message"]
    return shown
