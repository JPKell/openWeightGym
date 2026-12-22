"""The Apps tab: the suite's apps as Weight Room's own catalogue lists them, and how each one answers `/health/ready`.

The catalogue is the `[apps.NAME]` tables of `settings/weightroom.toml` (read-only here: edit the file and restart
Weight Room). Each entry says where an app runs; its health is read from the app's own `GET /health/ready` (the suite
shape of galaxy-standards docs/health.md), never from anything the app has to be asked to do. Asking never wakes compute.
"""

from __future__ import annotations

import asyncio
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from ipaddress import ip_address
from urllib.parse import urlsplit

import httpx

NAME = re.compile(r"[a-z][a-z0-9-]{0,39}\Z")
SENSITIVITY = ("S0", "S1", "S2", "S3")
STATES = ("ok", "degraded", "down", "unreachable")  # worst last; "unreachable" is nothing answering at all
FRESH = 5.0  # seconds a poll is reused, so a crowd of open tabs asks each app once
LIMIT = 2.0  # seconds an app has to answer


@dataclass(frozen=True)
class Entry:
    """One app in the catalogue."""

    key: str
    title: str
    url: str = ""  # where people open it, such as https://jot.jpk.sh
    machine: str = ""  # the machine it runs on
    lan_ip: str = ""  # that machine's address on the LAN
    address: str = "127.0.0.1"  # where Weight Room reaches it
    port: int = 0
    sensitivity: str = ""
    health_url: str = ""  # only when it is not http://ADDRESS:PORT/health/ready
    note: str = ""

    @property
    def check(self) -> str:
        """The address asked for readiness."""
        return self.health_url or f"http://{self.address}:{self.port}/health/ready"


def catalogue(told: object) -> tuple[list[Entry], list[str]]:
    """The entries from `[apps.NAME]` tables, and a message for each table that cannot be used (never a crash)."""
    entries: list[Entry] = []
    problems: list[str] = []
    if not isinstance(told, dict):
        return entries, ["[apps] must hold one table per app, such as [apps.jot]."]
    for key, table in told.items():
        try:
            entries.append(entry(str(key), table))
        except (TypeError, ValueError) as problem:
            problems.append(f"[apps.{key}]: {problem}")
    return sorted(entries, key=lambda one: (one.title.casefold(), one.key)), problems


def entry(key: str, table: object) -> Entry:
    """One validated entry; ValueError names what is wrong."""
    if not NAME.match(key):
        raise ValueError("the name is lower-case letters, digits and hyphens")
    if not isinstance(table, dict):
        raise TypeError("it must be a table")
    unknown = sorted(set(table) - {"title", "url", "machine", "lan_ip", "address", "port", "sensitivity", "health_url", "note"})
    if unknown:
        raise ValueError("unknown setting " + ", ".join(unknown))
    text = {
        name: table.get(name, default)
        for name, default in (
            ("title", key),
            ("url", ""),
            ("machine", ""),
            ("lan_ip", ""),
            ("address", "127.0.0.1"),
            ("sensitivity", ""),
            ("health_url", ""),
            ("note", ""),
        )
    }
    if not all(isinstance(value, str) for value in text.values()):
        raise ValueError("these settings are text")
    port = table.get("port", 0)
    if isinstance(port, bool) or not isinstance(port, int) or not 0 <= port <= 65535:
        raise ValueError("port is a number from 1 to 65535")
    for name in ("lan_ip", "address"):
        if text[name]:
            try:
                ip_address(text[name])
            except ValueError:
                raise ValueError(f"{name} is an IP address") from None
    if text["sensitivity"] and text["sensitivity"] not in SENSITIVITY:
        raise ValueError("sensitivity is S0, S1, S2 or S3")
    for name in ("url", "health_url"):
        if text[name] and urlsplit(text[name]).scheme not in ("http", "https"):
            raise ValueError(f"{name} is an http or https address")
    if not text["health_url"] and not port:
        raise ValueError("give a port, or a health_url")
    return Entry(key=key, port=port, **{**text, "title": text["title"] or key})


def reading(answer: httpx.Response | None, took: float) -> dict[str, Any]:
    """What an answer says, reduced to the fields shown. Anything unreadable is the app's problem, never ours."""
    if answer is None:
        return {"state": "unreachable", "took_ms": round(took * 1000), "detail": "not answering"}
    try:
        body = answer.json()
    except ValueError:
        body = None
    if not isinstance(body, dict) or body.get("status") not in ("ok", "degraded", "down"):
        return {"state": "down", "took_ms": round(took * 1000), "detail": f"HTTP {answer.status_code}, not the suite's health shape"}
    found = body.get("checks")
    checks: dict[str, Any] = found if isinstance(found, dict) else {}
    shown = {
        str(name): {"status": str(one.get("status", "?")), "latency_ms": one.get("latency_ms"), "detail": str(one.get("detail", ""))[:80]}
        for name, one in checks.items()
        if isinstance(one, dict)
    }
    uptime = body.get("uptime_s")
    return {
        "state": body["status"],
        "took_ms": round(took * 1000),
        "version": str(body.get("version", ""))[:40],
        "standards": str(body.get("standards", ""))[:20],
        "uptime_s": uptime if isinstance(uptime, int) and not isinstance(uptime, bool) else None,
        "checks": shown,
        "detail": ", ".join(f"{name} {one['detail'] or one['status']}" for name, one in shown.items() if one["status"] != "ok"),
    }


class Watch:
    """Asks every app for readiness at most once every few seconds, and remembers since when each has been in its state."""

    def __init__(
        self, client: httpx.AsyncClient | None = None, clock: Callable[[], float] = time.monotonic, wall: Callable[[], float] = time.time
    ) -> None:
        """Use `client` for the asks (a fresh one each time when none is given), and these clocks for 'fresh' and 'since'."""
        self.client, self.clock, self.wall = client, clock, wall
        self.last: dict[str, dict[str, Any]] = {}
        self.since: dict[str, tuple[str, float]] = {}
        self.at = -FRESH
        self.lock = asyncio.Lock()

    async def one(self, entry: Entry) -> dict[str, Any]:
        """Ask one app for readiness, without waking anything, and reduce its answer."""
        began = self.clock()
        client = self.client or httpx.AsyncClient()
        try:
            answer = await client.get(entry.check, timeout=LIMIT, headers={"x-turnstile-no-wake": "1"})
        except (httpx.HTTPError, ValueError):
            answer = None
        finally:
            if self.client is None:
                await client.aclose()
        return reading(answer, self.clock() - began)

    async def look(self, entries: list[Entry]) -> dict[str, dict[str, Any]]:
        """The latest reading of each entry, asking again only when the last look is older than `FRESH`."""
        async with self.lock:
            if self.clock() - self.at >= FRESH or set(self.last) != {one.key for one in entries}:
                results = await asyncio.gather(*(self.one(one) for one in entries))
                self.at = self.clock()
                now = self.wall()
                self.last = {}
                for one, result in zip(entries, results):
                    old = self.since.get(one.key)
                    if old is None or old[0] != result["state"]:
                        self.since[one.key] = (result["state"], now)
                    result["since"] = self.since[one.key][1]
                    self.last[one.key] = result
                self.since = {key: value for key, value in self.since.items() if key in self.last}
            return self.last


def span(seconds: float | int | None) -> str:
    """A length of time in its two largest units: 3 d 4 h, 5 h 2 min, 40 s."""
    if seconds is None or seconds < 0:
        return "\u2014"
    seconds = int(seconds)
    for unit, name in ((86400, "d"), (3600, "h"), (60, "min")):
        if seconds >= unit:
            rest = (seconds % unit) // (unit // (24 if unit == 86400 else 60))
            return f"{seconds // unit} {name}" + (f" {rest} {'h' if unit == 86400 else 'min' if unit == 3600 else 's'}" if rest else "")
    return f"{seconds} s"


def present(entries: list[Entry], readings: dict[str, dict[str, Any]], now: float | None = None) -> dict[str, Any]:
    """The rows and the counts for the page. An entry with no reading yet is shown as not answering."""
    now = time.time() if now is None else now
    rows = []
    for one in entries:
        seen = readings.get(one.key) or {"state": "unreachable", "detail": "not asked yet"}
        rows.append(
            {
                "entry": one,
                **seen,
                "up_for": span(seen.get("uptime_s")),
                "state_for": span(now - seen["since"]) if seen.get("since") else "\u2014",
            }
        )
    counts = {state: sum(1 for row in rows if row["state"] == state) for state in STATES}
    return {"rows": rows, "counts": counts, "total": len(rows)}
