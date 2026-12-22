#!/usr/bin/env python3
"""Write docs/migration/routes.json: every HTTP route of every openWeightGym program (migration phase 0).

Weight Room's routes come from its built route table (pages, fragments, forms and the APIs it serves);
the other programs' from the same declarations the Docs → API reference reads (weightroom.system_docs),
plus the paths Turnstile and LoadCoach dispatch by hand (turnstile.api_contract). Nothing is served
and no live data is opened: Weight Room is built over an empty temporary folder.

Each route: program, method, path, handler, source (file:line), abilities (named in the handler or its
documentation), returns (page, fragment, JSON, redirect, stream, file, websocket: read from the source,
so a guide, not a contract). Run it again after adding or moving a route; scripts/parity-ledger.py and
the phase 0 tests read the file.
"""

from __future__ import annotations

import argparse
import ast
import inspect
import json
import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# Which program serves the routes declared in each file.
PROGRAMS = {
    "turnstile/": "turnstile",
    "mirrorwall/front.py": "turnstile",
    "mirrorwall/video_api.py": "turnstile",
    "soundroom/front.py": "turnstile",
    "loadcoach/": "loadcoach",
    "soundroom/packages.py": "loadcoach",
    "mirrorwall/runtime.py": "image-runtime",
    "soundroom/runtime.py": "audio-runtime",
    "plugins/_runtime.py": "plugin-worker",
    "spotter/": "spotter",
    "toollocker/": "toollocker",
    "voice/service.py": "voice",
    "voice/gateway.py": "voice-gateway",
    "weightroom/": "weightroom",
}
ABILITY = re.compile(
    r"""(?:['"]([a-z][a-z0-9-]+)['"]\s+(?:not\s+)?in\s+(?:person|user|caller|principal|me)\.can\b"""
    r"""|\.can\(\s*['"]([a-z][a-z0-9-]+)['"]\s*\))"""
)


def program_of(relative: str) -> str:
    """The program that serves a route declared in this file."""
    return next(name for prefix, name in PROGRAMS.items() if relative.startswith(prefix))


def returns(source: str) -> list[str]:
    """What a handler answers with, read from its source."""
    kinds = []
    templates = re.findall(r"""page\(\s*request\s*,\s*([^,)]+)""", source)
    if (
        any("part" in found or "_list" in found or "status.html" in found for found in templates)
        or "'part'" in source
        or '"part"' in source
    ):
        kinds.append("fragment")
    if templates:
        kinds.append("page")
    for kind, pattern in (
        ("JSON", r"JSONResponse|\.json\(\)\s*,|json\.dumps"),
        ("redirect", r"\bgo\(|RedirectResponse|browser_redirect"),
        ("stream", r"StreamingResponse|EventSource|text/event-stream"),
        ("file", r"FileResponse|attachment"),
    ):
        if re.search(pattern, source):
            kinds.append(kind)
    return kinds or ["other"]


def abilities(source: str) -> list[str]:
    """The abilities a handler checks by name."""
    return sorted({one or two for one, two in ABILITY.findall(source)})


def unwrapped(endpoint):
    """The handler inside Weight Room's sign-in wrapper (for_people), or the endpoint itself."""
    seen = 0
    while seen < 4:
        cells = inspect.getclosurevars(endpoint).nonlocals if inspect.isfunction(endpoint) else {}
        inner = cells.get("handler")
        if not callable(inner) or inner is endpoint:
            return endpoint
        endpoint, seen = inner, seen + 1
    return endpoint


def weightroom_routes() -> list[dict]:
    """Weight Room's route table, built over an empty folder."""
    import httpx
    from starlette.routing import Mount, WebSocketRoute

    from weightroom.app import Settings, build_app

    with tempfile.TemporaryDirectory() as data:
        app = build_app(
            Settings(compute="http://compute", key="inventory", data=data),
            httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(503))),
        )
    rows = []

    def walk(routes, prefix=""):
        """Collect each route under `routes`, with Mount prefixes joined in front of its path."""
        for route in routes:
            if isinstance(route, Mount):
                if route.routes:
                    walk(route.routes, prefix + route.path)
                else:
                    rows.append(
                        {
                            "program": "weightroom",
                            "method": "GET",
                            "path": prefix + route.path + "/{path}",
                            "handler": type(route.app).__name__,
                            "source": "",
                            "abilities": [],
                            "returns": ["file"],
                        }
                    )
                continue
            handler = unwrapped(route.endpoint)
            try:
                code = inspect.getsource(handler)
                source = f"{Path(inspect.getsourcefile(handler)).resolve().relative_to(ROOT)}:{inspect.getsourcelines(handler)[1]}"
            except (TypeError, OSError, ValueError):
                code, source = "", ""
            name = getattr(handler, "__qualname__", type(handler).__name__).replace("build_app.<locals>.", "")
            methods = ["WS"] if isinstance(route, WebSocketRoute) else sorted(set(route.methods or {"GET"}) - {"HEAD"})
            for method in methods:
                rows.append(
                    {
                        "program": "weightroom",
                        "method": method,
                        "path": prefix + route.path,
                        "handler": name,
                        "source": source,
                        "abilities": abilities(code),
                        "returns": ["websocket"] if method == "WS" else returns(code),
                    }
                )

    walk(app.routes)
    return rows


def declared_routes() -> list[dict]:
    """The other programs' declared routes, as the Docs API reference reads them."""
    from weightroom import system_docs

    rows = []
    for group in system_docs.api_reference(system_docs.source_files("api")):
        relative = group["path"]
        if relative.startswith("weightroom/"):
            continue  # already in Weight Room's built table
        tree = ast.parse((ROOT / relative).read_text(encoding="utf-8"))
        functions = {node.name: node for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}
        text = (ROOT / relative).read_text(encoding="utf-8")
        for row in group["rows"]:
            node = functions.get(row["handler"].split(".")[-1])
            code = ast.get_source_segment(text, node) or "" if node else ""
            rows.append(
                {
                    "program": program_of(relative),
                    "method": "WS" if row["method"] == "WEBSOCKET" else row["method"],
                    "path": row["path"],
                    "handler": row["handler"],
                    "source": f"{relative}:{node.lineno if node else row['line']}",
                    "abilities": sorted(set(row.get("abilities") or []) | set(abilities(code))),
                    "returns": ["websocket"] if row["method"] in ("WS", "WEBSOCKET") else returns(code),
                }
            )
    from turnstile.api_contract import code_routes

    declared, everything = code_routes()
    for method, path in sorted(everything - declared):
        rows.append(
            {
                "program": "turnstile",
                "method": method,
                "path": path,
                "handler": "dispatched by Turnstile or LoadCoach",
                "source": "turnstile/api_contract.py",
                "abilities": [],
                "returns": ["JSON"],
            }
        )
    return rows


def main() -> None:
    """Write the inventory, sorted and stable, so a diff shows what changed."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", default=str(ROOT / "docs/migration/routes.json"))
    output = Path(parser.parse_args().output)
    rows = weightroom_routes() + declared_routes()
    unique = {(row["program"], row["method"], row["path"]): row for row in rows}
    ordered = [unique[key] for key in sorted(unique)]
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(
            {"about": "Every HTTP route of every openWeightGym program. Written by scripts/inventory-routes.py.", "routes": ordered},
            indent=1,
        )
        + "\n",
        encoding="utf-8",
    )
    counts: dict[str, int] = {}
    for row in ordered:
        counts[row["program"]] = counts.get(row["program"], 0) + 1
    print(f"{len(ordered)} routes: " + ", ".join(f"{name} {count}" for name, count in sorted(counts.items())))


if __name__ == "__main__":
    main()
