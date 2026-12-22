"""Record the JSON shape of every /v1 and /owg answer the tests see (migration phase 0, opt-in).

    OWG_CAPTURE_SHAPES=1 .venv/bin/pytest -n 8

writes tests/baseline/api-shapes.json: for each method, route template (docs/migration/routes.json) and
status, the shape of the JSON bodies the tests received: keys and value types, never values. Later phases
compare their answers with it: the public API is frozen. Answers from stand-in upstream processes on
127.0.0.1 (llama-server and the like) are not the suite's API and are left out.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "tests/baseline/api-shapes.json"
PARTS = ROOT / "tests/baseline/.api-shapes"
SEEN: dict[str, object] = {}


def templates() -> list[tuple[re.Pattern[str], str]]:
    """Each client-facing route template, as a pattern matching its concrete paths (most specific first)."""
    routes = json.loads((ROOT / "docs/migration/routes.json").read_text())["routes"]
    found = sorted(
        {row["path"] for row in routes if row["path"].startswith(("/v1/", "/owg/"))}, key=lambda path: (path.count("{"), -len(path))
    )

    def pattern(path: str) -> re.Pattern[str]:
        escaped = re.escape(path)
        escaped = re.sub(r"\\\{[^\\]*:path\\\}", ".+", escaped)
        return re.compile("^" + re.sub(r"\\\{[^\\]*\\\}", "[^/]+", escaped) + "$")

    return [(pattern(path), path) for path in found]


def shape(value):
    """Keys and types, never values."""
    if isinstance(value, dict):
        return {key: shape(item) for key, item in sorted(value.items())}
    if isinstance(value, list):
        merged = None
        for item in value[:50]:
            merged = shape(item) if merged is None else merge(merged, shape(item))
        return [merged] if merged is not None else []
    return {bool: "bool", int: "number", float: "number", str: "string", type(None): "null"}.get(type(value), type(value).__name__)


def merge(one, two):
    """Two shapes of the same answer, joined: keys from both, differing types as `a|b`."""
    if isinstance(one, dict) and isinstance(two, dict):
        return {key: merge(one[key], two[key]) if key in one and key in two else one.get(key, two.get(key)) for key in sorted({*one, *two})}
    if isinstance(one, list) and isinstance(two, list):
        return [merge(one[0], two[0])] if one and two else (one or two)
    if one == two:
        return one
    kinds = set()
    for side in (one, two):
        kinds.update(side.split("|") if isinstance(side, str) else [json.dumps(side, sort_keys=True)])
    return "|".join(sorted(kinds))


def install() -> None:
    """Wrap httpx's send so every answer to a client-facing path is recorded."""
    patterns = templates()

    def record(request: httpx.Request, response: httpx.Response) -> None:
        path = request.url.path
        if not path.startswith(("/v1/", "/owg/")) or request.url.host in ("127.0.0.1", "localhost"):
            return
        if "json" not in response.headers.get("content-type", ""):
            return
        try:
            body = json.loads(response.content)
        except (httpx.ResponseNotRead, ValueError, UnicodeDecodeError):
            return
        template = next((name for pattern, name in patterns if pattern.match(path)), path)
        key = f"{request.method} {template} {response.status_code}"
        SEEN[key] = merge(SEEN[key], shape(body)) if key in SEEN else shape(body)

    plain, asynchronous = httpx.Client.send, httpx.AsyncClient.send

    def send(self, request, **options):
        response = plain(self, request, **options)
        record(request, response)
        return response

    async def send_async(self, request, **options):
        response = await asynchronous(self, request, **options)
        record(request, response)
        return response

    httpx.Client.send, httpx.AsyncClient.send = send, send_async


def wanted() -> bool:
    """Only when asked: recording costs time and is a record, not a check."""
    return bool(os.environ.get("OWG_CAPTURE_SHAPES"))


def finish(worker: str | None) -> None:
    """A worker writes its part; the controller (or a single process) joins the parts into one file."""
    PARTS.mkdir(parents=True, exist_ok=True)
    if worker:
        (PARTS / f"{worker}.json").write_text(json.dumps(SEEN))
        return
    joined: dict[str, object] = dict(SEEN)
    for part in PARTS.glob("*.json"):
        for key, value in json.loads(part.read_text()).items():
            joined[key] = merge(joined[key], value) if key in joined else value
        part.unlink()
    PARTS.rmdir()
    ordered = dict(sorted(joined.items(), key=lambda item: (item[0].split(" ")[1], item[0])))
    OUTPUT.write_text(json.dumps(ordered, indent=1, sort_keys=False) + "\n")
