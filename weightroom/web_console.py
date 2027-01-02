"""The React console (phase 11): its built files, the routes it serves, and the data its shell shows.

Pages move one at a time. A route listed in `MIGRATED` is answered with the React app's
`index.html`; every other route keeps its Jinja page, and the two link to each other with ordinary
links. The shell (category bar, section rail, account menu, banner, node notices, telemetry strip)
is drawn by the React app from `GET /api/v1/shell`, which is computed by the same `navigation()`
the Jinja frame uses, so abilities and platform switches are still decided here.
"""

from __future__ import annotations

import json
import re
import secrets
from collections.abc import Iterable
from dataclasses import dataclass
from html import escape
from pathlib import Path
from typing import Any

from starlette.requests import Request
from starlette.responses import HTMLResponse, Response

from suite_common.middleware import build_csp

from loadcoach import suite_errors

HERE = Path(__file__).resolve().parent
# The Vite build. In the image it is copied here by the Dockerfile's web stage.
WEB_DIR = HERE.parent / "web" / "dist"
BASE = "/web/"  # Vite's `base`: the built files are served under /web/assets/
NONCE_PLACEHOLDER = "__CSP_NONCE__"

# Routes the React app answers; web/src/routes.tsx lists the same addresses. Each wave adds its pages here.
MIGRATED: tuple[str, ...] = (
    "/alerts",
    "/allowances",
    "/apps",
    "/apps/logs",
    "/batches",
    "/benchmarks/runs",
    "/benchmarks/manage",
    "/collections",
    "/workflows",
    "/benchmarks/results",
    "/benchmarks/node-measurements",
    "/benchmarks/compare",
    "/databases",
    "/chat",
    "/chat/tools",
    "/chat/classifier",
    "/chat/images",
    "/chat/extraction",
    "/chat/video",
    "/chat/transcribe",
    "/chat/music",
    "/chat/sounds",
    "/chat/speech",
    "/compute-nodes",
    "/fingerprints",
    "/groups",
    "/log",
    "/output",
    "/plugins",
    "/plugins/activity",
    "/reliability",
    "/requests",
    "/responses",
    "/settings",
    "/settings/alerts",
    "/settings/downloads",
    "/settings/history",
    "/settings/image",
    "/settings/limits",
    "/settings/machine",
    "/settings/requests",
    "/settings/retention",
    "/settings/security",
    "/settings/video",
    "/status",
    "/system/audio",
    "/system/voice",
    "/system/voice/telephone",
    "/schedules",
    "/backups",
    "/cloud-apis",
    "/roles",
    "/models",
    "/models/audio",
    "/models/image-workflows",
    "/docs",
    "/docs/ask",
    "/docs/gaps",
    "/account",
    "/account/keys",
    "/account/appearance",
    "/account/workspace",
    "/account/privacy",
    "/account/logs",
    "/account/audio",
    "/models/images",
    "/models/images/samplers",
    "/models/images/workflows",
    "/models/video",
    "/files",
    "/file",
    "/dry-fit",
    "/hub",
    "/civitai",
    "/system/components",
    "/system/voice/status",
    "/telemetry",
    "/tools",
    "/usage",
    "/users",
    "/voice",
)
# Text chat's conversations: `/chat/NUMBER`, or `/chat/tNUMBER` for a temporary one (web/src/routes.tsx `CONVERSATION`).
# The other words after /chat/ are the studios, which keep their own pages.
CONVERSATION_REF = re.compile(r"t?[0-9]{1,18}")
CONVERSATION = re.compile(r"/chat/(" + CONVERSATION_REF.pattern + ")")
# A physical host's Telemetry page: its machine fingerprint (web/src/routes.tsx `TELEMETRY_HOST`).
TELEMETRY_HOST = re.compile(r"/telemetry/[0-9a-f]{64}")
# One request's page and one log entry's page (web/src/routes.tsx `REQUEST`, `LOG_ENTRY`).
REQUEST = re.compile(r"/requests/[0-9]{1,18}")
LOG_ENTRY = re.compile(r"/log/[0-9]{1,18}")
# One stored response's page (web/src/routes.tsx `RESPONSE`).
RESPONSE = re.compile(r"/responses/[A-Za-z0-9_-]{1,128}")
# One benchmark run's page (web/src/routes.tsx `BENCHMARK_RUN`): benchmarks/store.py run ids, `batch_` and hex.
BENCHMARK_RUN = re.compile(r"/benchmarks/run/[A-Za-z0-9_-]{1,128}")
# One collection and one of its excerpts (web/src/routes.tsx `COLLECTION`): weightroom/knowledge_store.py identifiers.
COLLECTION = re.compile(r"/collections/[A-Za-z0-9_-]{1,128}(?:/sources/[A-Za-z0-9_-]{1,128})?")
# One tool conversation (web/src/routes.tsx `TOOL_CONVERSATION`): LoadCoach's conversation numbers.
TOOL_CONVERSATION = re.compile(r"/chat/tools/[0-9]{1,18}")
# One research-to-draft run (web/src/routes.tsx `WORKFLOW`): weightroom/workflow_store.py identifiers.
WORKFLOW = re.compile(r"/workflows/[A-Za-z0-9_-]{1,128}")
# One account's and one group's page (web/src/routes.tsx `ACCOUNT`, `GROUP`): their names are LoadCoach's NAME.
ACCOUNT = re.compile(r"/users/[a-z0-9][a-z0-9._-]{0,63}")
GROUP = re.compile(r"/groups/[a-z0-9][a-z0-9._-]{0,63}")
# One backup's restore preview (web/src/routes.tsx `BACKUP`): loadcoach/backups.py `BACKUP_ID`.
BACKUP = re.compile(r"/backups/[0-9]{8}T[0-9]{6}Z-(?:[a-f0-9]{6}|[a-f0-9]{24})")
# One plugin's page and one of its instances' pages (web/src/routes.tsx `PLUGIN`): slugs as plugins/_sdk.py `SLUG`.
PLUGIN = re.compile(r"/plugins/[a-z][a-z0-9_-]{0,47}(?:/instances/[a-z][a-z0-9_-]{0,47})?")
# One model's Configuration page (web/src/routes.tsx `MODEL`): every address under /models/ but the studios'.
MODEL = re.compile(r"/models/(?!(?:images|audio|video|image-workflows)(?:/|$)).+")
# A documentation section or topic (web/src/routes.tsx `DOC`); weightroom/docs_views.py `place` answers moved,
# hidden and unknown ones before the app is sent.
DOC = re.compile(r"/docs/[a-z0-9-]+(?:/[a-z0-9-]+)?")


def moved(path: str) -> bool:
    """Whether the React app answers this address: a page in `MIGRATED`, one of Text chat's conversations, a host's
    Telemetry, a request, a log entry, a stored response, a benchmark run, a collection or one of its excerpts, a workflow run, a tool conversation, an account, a group, a backup's restore preview, a plugin or
    one of its instances, a model, or a documentation page."""
    return path in MIGRATED or any(
        pattern.fullmatch(path)
        for pattern in (
            CONVERSATION,
            TELEMETRY_HOST,
            REQUEST,
            LOG_ENTRY,
            RESPONSE,
            BENCHMARK_RUN,
            COLLECTION,
            WORKFLOW,
            TOOL_CONVERSATION,
            ACCOUNT,
            GROUP,
            BACKUP,
            PLUGIN,
            MODEL,
            DOC,
        )
    )


def requirement(path: str) -> tuple[str, str]:
    """The ability a moved page needs and the refusal without it: its own `REQUIRES` entry, or its section's for a
    page reached by pattern (a plugin's pages need what Plugins needs)."""
    if path in REQUIRES:
        return REQUIRES[path]
    if PLUGIN.fullmatch(path):
        return REQUIRES["/plugins"]
    if BACKUP.fullmatch(path):
        return REQUIRES["/backups"]
    return ("", "")


def allowed(path: str, can: Iterable[str]) -> bool:
    """Whether someone with these abilities may open a moved page (`REQUIRES`; `a|b` is either)."""
    ability = requirement(path)[0]
    return not ability or bool(set(ability.split("|")) & set(can))


# A moved page that needs an ability is refused with the shared Access denied page, as its Jinja page was;
# its `/api/v1` data checks the same ability. `a|b` accepts either ability.
REQUIRES: dict[str, tuple[str, str]] = {
    "/alerts": ("manage-settings", "You may not read operational alerts."),
    "/apps": ("manage-settings", "You may not see the suite's apps."),
    "/apps/logs": ("restart-services", "Your account needs the restart-services ability to read apps' logs."),
    "/benchmarks/manage": ("manage-settings", "Your account may not manage benchmark settings."),
    "/compute-nodes": ("manage-settings", "Compute node settings require manage-settings."),
    "/databases": ("manage-settings", "You may not inspect databases."),
    "/groups": ("manage-users|manage-groups", "Your group may not add, change and remove groups, within what one may do oneself."),
    "/output": ("restart-services", "Your account needs the restart-services ability to read system logs."),
    "/plugins": ("front-manage-plugins", "You may not manage plugins."),
    "/plugins/activity": ("front-plugins|front-manage-plugins|see-log", "You may not read adaptor activity."),
    "/system/audio": ("manage-settings", "Your account may not change settings."),
    "/system/voice": ("manage-settings", "Your account may not manage voice."),
    "/system/voice/telephone": ("manage-settings", "Your account may not manage telephone."),
    "/schedules": ("manage-settings", "You may not manage schedules."),
    "/backups": ("manage-settings", "You may not manage backups."),
    "/cloud-apis": ("manage-hosted", "You may not manage cloud APIs."),
    "/roles": ("manage-models", "You may not manage roles."),
    "/models": ("manage-models", "Your account may not add, change and remove models."),
    "/models/audio": ("manage-models", "Your account may not manage audio models."),
    "/models/images": ("manage-models", "Your account may not manage image models."),
    "/models/images/samplers": ("manage-models", "Your account may not manage image models."),
    "/models/image-workflows": ("manage-workflows", "Your account may not manage image workflows."),
    "/docs/ask": ("use-tools", "Ask needs tool access. Search is available to this account."),
    "/docs/gaps": ("manage-settings", "Your account may not review documentation gaps."),
    "/models/video": ("manage-models", "Your account may not manage video models."),
    "/files": ("manage-models", "Your account may not manage model files."),
    "/file": ("manage-models", "Your account may not manage model files."),
    "/dry-fit": ("manage-models", "You may not plan model memory."),
    "/hub": ("manage-models", "Model management is required."),
    "/civitai": ("manage-models", "Model management is required."),
    "/tools": ("manage-settings", "Your account may not manage tools."),
    **{
        path: ("manage-settings", "Your account may not manage settings.")
        for path in (
            "/settings",
            "/settings/alerts",
            "/settings/downloads",
            "/settings/history",
            "/settings/image",
            "/settings/limits",
            "/settings/machine",
            "/settings/requests",
            "/settings/retention",
            "/settings/security",
            "/settings/video",
        )
    },
    "/system/components": ("manage-settings", "Seeing what each machine has installed requires manage-settings."),
    "/system/voice/status": ("manage-settings", "Your account may not manage voice."),
    "/users": ("manage-users", "Your group may not add, change and remove users, within what one may do oneself."),
    "/voice": ("front-voice|superuser", "Your account may not use voice."),
}

# The strict policy for React pages: the suite's own (SECURITY-006), plus `<style>` elements that carry
# this response's nonce (decision 39). Jinja pages keep no policy until they move.
POLICY = build_csp()

MISSING = (
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>openWeightGym</title>'
    "<p>The console's web build is missing from this installation. Run <code>owg update</code>, then "
    "<code>owg restart</code>.</p></html>"
)


def index(request: Request) -> Response:
    """The React app's page, with this response's style nonce and the strict policy. 503 without a build."""
    built = WEB_DIR / "index.html"
    if not built.is_file():
        return HTMLResponse(MISSING, status_code=503, headers={"cache-control": "no-store"})
    nonce = secrets.token_urlsafe(18)
    html = built.read_text(encoding="utf-8").replace(NONCE_PLACEHOLDER, nonce)
    return HTMLResponse(
        html,
        headers={
            "cache-control": "no-store",
            "content-security-policy": f"{POLICY}; style-src-elem 'self' 'nonce-{nonce}'",
        },
    )


# The issuer's signed-out pages (sign-in, consent, a sign-in problem, signed out) post forms whose answer is a
# redirect to the app that asked, at its own address; browsers hold such redirects to `form-action`, so these
# pages carry the strict policy without it. Nothing else is relaxed: no script runs but the app's own files.
ISSUER_POLICY = "; ".join(part for part in POLICY.split("; ") if not part.startswith("form-action"))
ISSUER_VIEWS = frozenset({"sign-in", "consent", "problem", "signed-out"})


NOTICE_VIEWS = frozenset({"error", "off"})


def issuer_page(view: str, state: dict[str, Any], title: str, status: int = 200) -> Response:
    """One of the issuer's signed-out pages, drawn by `web/src/issuer/`: the same app without the console's frame.

    The page's forms are ordinary posts, answered by the same handlers as before. See `data_page`.
    """
    if view not in ISSUER_VIEWS:
        raise ValueError(view)
    return data_page(view, state, title, status, ISSUER_POLICY)


def notice_page(view: str, state: dict[str, Any], title: str, status: int) -> Response:
    """A notice in place of a page (`error`: not found, refused, failed; `off`: a service not answering), drawn by
    `web/src/issuer/`: in the console's frame for someone signed in (`signed_in`), alone otherwise. It has no forms,
    so it keeps the whole strict policy. See `data_page`."""
    if view not in NOTICE_VIEWS:
        raise ValueError(view)
    return data_page(view, state, title, status, POLICY)


def data_page(view: str, state: dict[str, Any], title: str, status: int, policy: str) -> Response:
    """The React app's page carrying a server-made page's values: `state` travels in a JSON data block (`#owg-issuer`),
    which no browser runs, so the strict policy holds; its `<`, `>` and `&` are escaped so no value can end the block.
    503 without a build, as every React page."""
    built = WEB_DIR / "index.html"
    if not built.is_file():
        return HTMLResponse(MISSING, status_code=503, headers={"cache-control": "no-store"})
    nonce = secrets.token_urlsafe(18)
    data = json.dumps({"view": view, **state}).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    html = (
        built.read_text(encoding="utf-8")
        .replace(NONCE_PLACEHOLDER, nonce)
        .replace("<title>openWeightGym</title>", f"<title>{escape(title)}</title>", 1)
        .replace('<div id="root"></div>', f'<div id="root"></div><script type="application/json" id="owg-issuer">{data}</script>', 1)
    )
    return HTMLResponse(
        html,
        status_code=status,
        headers={
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "content-security-policy": f"{policy}; style-src-elem 'self' 'nonce-{nonce}'",
        },
    )


def assets_dir() -> Path:
    """Where the hashed build files are; they may be missing in a checkout that has not been built."""
    return WEB_DIR / "assets"


@dataclass(frozen=True)
class Frame:
    """What the Jinja frame shows besides the page: site name, banner, theme defaults and the strip switch."""

    site_name: str
    banner: dict[str, Any] | None
    theme_defaults: dict[str, str]
    strip: bool


def links(
    pairs: list[tuple[str, str]], headings: dict[str, str], children: dict[str, list[tuple[str, str]]] | None = None
) -> list[dict[str, Any]]:
    """Section links as the React rail draws them: label, address, the heading before it and its sub-pages."""
    children = children or {}
    return [
        {
            "label": label,
            "href": url,
            "heading": headings.get(url) or None,
            "children": [{"label": child, "href": address} for child, address in children.get(url, [])],
        }
        for label, url in pairs
    ]


def shell(nav: dict[str, Any], person_name: str, identity: str, can: list[str], me: dict[str, Any], frame: Frame) -> dict[str, Any]:
    """`GET /api/v1/shell`: the navigation for one path and everything else the shell draws."""
    return {
        "site_name": frame.site_name or "openWeightGym",
        "banner": frame.banner,
        "theme_defaults": frame.theme_defaults,
        "person": {"name": person_name, "identity": identity, "may_wake": "front-wake" in can},
        # How times are shown (My account → Workspace): the zone, 12 or 24 hours, and the date style.
        "preferences": {key: (me.get("choices") or {}).get(key) for key in ("timezone", "clock", "date_format", "text_size", "motion")},
        # Every category with its pages, for the bar and the mobile menu; `links` is the open section's rail.
        "categories": [
            {"name": group["name"], "href": group["links"][0][1], "links": links(group["links"], group.get("headings") or {})}
            for group in nav["groups"]
        ],
        "section": nav["section"] or None,
        "active": nav["active"] or None,
        "links": links(nav["links"], nav.get("headings") or {}, nav.get("children") or {}),
        "strip": frame.strip,
        "unavailable_nodes": [
            {
                "name": name,
                "age": (me.get("node_status", {}).get(name) or {}).get("age"),
                "wake": "front-wake" in can and name in me.get("wake_nodes", []),
            }
            for name in me.get("unavailable_machines", [])
        ],
        # Control node model storage folders that cannot be reached, for accounts that manage models.
        "storage_down": list(me.get("storage_down") or []),
        "migrated": list(MIGRATED),
    }


def meters(hosts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The strip's two bars per physical host: VRAM and GPU, else RAM and CPU."""
    shown = []
    for host in hosts:
        now = host.get("telemetry") or {}
        cards = now.get("cards") or []
        gpu = cards[0] if cards else None
        memory = (gpu or {}).get("memory_used") if gpu else (now.get("memory") or {}).get("used")
        total = (gpu or {}).get("memory_total") if gpu else (now.get("memory") or {}).get("total")
        load = (gpu or {}).get("load") if gpu else (now.get("processor") or {}).get("load")
        shown.append(
            {
                "hostname": host.get("hostname", ""),
                "href": "/telemetry/" + host["fingerprint"] if host.get("fingerprint") else "/telemetry",
                "state": host.get("state", ""),
                "disabled_nodes": list(host.get("disabled_nodes") or []),
                "gpu": gpu is not None,
                "memory_percent": round(100 * memory / total) if memory is not None and total else None,
                "load": round(load) if load is not None else None,
            }
        )
    return shown


def unauthenticated() -> Response:
    """The API's answer when nobody is signed in (API-003); the React app then goes to sign-in."""
    return suite_errors.error_response(401, "unauthenticated", "Sign in to use the console.")
