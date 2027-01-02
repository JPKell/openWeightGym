"""weightroom: the app on the control node. People sign in here and use everything from a browser.

The users, their keys and the groups are kept on this machine, in the accounts store weightroom
shares with turnstile. Models live on compute; retained request history lives on the control node.
Compute-dependent pages ask through turnstile with the signed-in person's key. It is a session key: when someone
signs in, weightroom passes what they typed to turnstile, which checks it and hands back a key
that ends after some hours. The browser keeps it in a cookie. weightroom keeps no list of who is
signed in. The `weightroom user` and `weightroom group` commands look after the accounts.

What it does keep, in its `data` folder, is the last status it saw, for when compute is off. It
also hosts the benchmark worker and its separate results database, and web chat's history and
turns. Chats live in data/chat.db and are answered over HTTP with the caller's own key.

    pages/    the HTML, as templates
    static/   style sheets, icons and browser scripts
"""

from __future__ import annotations

from loadcoach import observability as observation, suite_app
from loadcoach import suite_health, suite_log
from loadcoach import suite_errors

import asyncio
import json
from copy import deepcopy
import re
import math
import os
import secrets
import socket
import uuid
import sqlite3
import subprocess
import time
import sys
from contextlib import asynccontextmanager, suppress
from dataclasses import asdict, dataclass, field, replace
from functools import cache
from datetime import datetime, timezone
from pathlib import Path
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Annotated, Any
from urllib.parse import parse_qsl, parse_qs, quote, unquote, urlencode, urlsplit, urljoin
from zoneinfo import ZoneInfo

import httpx
import typer
from markdown_it import MarkdownIt
from markupsafe import Markup
import uvicorn
from weightroom.model_catalogue import catalogue as model_catalogue
from weightroom.cloud_views import accounts_view
from weightroom.account_views import routes as account_routes, device_name, chat_models
from weightroom import batch_views
from weightroom import app_logs, suite_apps
from weightroom import web_console
from weightroom import evaluation_views
from weightroom.docs_views import documentation_api, documentation_page
from starlette.applications import Starlette
from starlette.background import BackgroundTask
from starlette.exceptions import HTTPException
from starlette.middleware.exceptions import ExceptionMiddleware
from starlette.requests import HTTPConnection, Request
from starlette.websockets import WebSocket
from loadcoach.client_origin import ClientOrigin, forward as forward_origin, sign_site
from loadcoach.request_filters import FIELDS as REQUEST_FILTER_FIELDS, parse as parse_request_filters
from starlette.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.templating import Jinja2Templates

from db import DatabaseRegistry
from db.recovery import RecoveryStore
from db.maintenance import Barrier, Gate
from db.migration import (MigrationError, load_profile as migration_profile, profile_names as migration_profiles,
                          preview as migration_preview, launch as migration_launch, reports as migration_reports)
from loadcoach.config import CLI, read_settings, said_in
from loadcoach.log import LEGACY
from loadcoach.hub import search_order as hub_search_order
from loadcoach.backups import (
    backup_root,
    create_backup,
    front_plan,
    inventory as backup_inventory,
    manifest as backup_manifest,
    manifests as backup_manifests,
    new_id as new_backup_id,
    store_inventory,
)
from loadcoach.backup_crypto import encryption_status, recipients as backup_recipients
from loadcoach.database_admin import catalogs as database_catalogs, configured_sources, dump_tools, make_sql_dump, safe_filename
from db.health import stores_health, async_stores_health
from loadcoach.database_operations import DatabaseOperations
from weightroom.database_console import DatabaseConsole, NodeRefused, owner_of
from weightroom.conversations import build_app as build_conversations
from weightroom import pairing
from weightroom import console_auth as console_auth_module
from weightroom.plugin_pages import build_routes as plugin_routes
from weightroom.benchmark_views import latest_results, comparison_ranks, history_page, run_lanes, run_model_rows, measurement_matrix, run_briefing, results_workspace, model_kind as benchmark_model_kind
from benchmarks.identity import variant
from turnstile.model_configuration import (configuration as model_configuration, generation as generation_settings, comparable, shared as shared_values,
                                           translate, GLOBAL_FLAGS, PROFILE_GLOBALS)
from turnstile import library
from plugins._registry import Registry as PluginRegistry
from plugins._controller import Controller as PluginController
from loadcoach.groups import NAME
from loadcoach.roles import STRENGTHS, benchmark_shares, check_loaded_bonuses, check_weights, loaded_factors, pick
from loadcoach.waiting import completion
from loadcoach.setting_catalog import LEGACY_PALETTES, PALETTES, entries as catalog_entries, get as catalog_entry, validate_values, default_for
from loadcoach.settings import copy_of, laid_over, read_value, said, written, apply_live
from benchmarks.app import Settings as BenchmarkSettings, build_app as build_benchmarks
from benchmarks.store import Benchmarks
from loadcoach.batches import ENDPOINTS, Batches
from loadcoach.outside import Services
from loadcoach.reliability import WINDOW, Reliability
from loadcoach.role_evidence import RoleEvidence
from loadcoach.roles import Roles
from weightroom import voice_settings, display
from weightroom.navigation import navigation
from weightroom.system_docs import BY_SLUG as DOC_SECTIONS, MOVED as MOVED_DOCS, api_reference, source_files, source_reference, visible as visible_docs, written as written_doc
from weightroom import doc_markdown
from weightroom.alerts import Alerts, machine_conditions, media_storage_condition
from weightroom.notify import NotificationKeys, Notifications, account_owner
from weightroom.notification_views import context as notification_context, routes as notification_routes
from weightroom.schedules import BUILTIN_BACKUP, Schedules, ScheduleWorker
from weightroom import schedule_views
from loadcoach.schedule_time import utc_offset, validate as validate_schedule
from weightroom.pagination import controls, pagination
from engines import engine_for
from engines.llama_cpp.model import FIRST_PLACE
from weightroom import setting_labels, settings_views
from loadcoach.platform_services import PlatformServices, SERVICE_SETTINGS, file_kind
from weightroom.model_settings import PARALLEL_FLAGS, UNUSABLE_MODEL_FLAGS, parallel_fields, usable_model_flags
from loadcoach.cli import groups_cli, log_cli, users_cli
from loadcoach.groups import read_group
from loadcoach.log import COLUMNS, Log
from loadcoach.users import Users
from turnstile.app import NO_WAKE, front_stores, wake

HERE = Path(__file__).parent
COOKIE = "weightroom"
# Why a sign-in through the issuer came back without one: suite-auth's `auth_error` values.
AUTH_ERRORS = {
    "sign_in_cancelled": "The sign-in was cancelled.",
    "sign_in_expired": "The sign-in took too long or was started in another tab. Sign in again.",
    "sign_in_failed": "The sign-in could not be completed. Sign in again, or tell your administrator if it keeps failing.",
}


LEGACY_COOKIE = "frontdesk"
# What the control node itself lets people do, in the words LoadCoach uses for its own. Someone who can do everything can do these.
FRONT_ABILITIES = {"front-wake": "wake an unavailable compute node from the site", "front-voice": "use voice conversations",
                   "front-phone": "call in by telephone as yourself"}
LOOK_EVERY = 15  # seconds between looks at compute
# The addresses turnstile answers itself, from the accounts. Their answers say nothing about whether compute is up.
# Answered by turnstile from what is kept on the control node, so an answer to them says nothing about compute: the accounts, and the log (milestone 91).
ACCOUNTS = ("/loadcoach/me", "/loadcoach/users", "/loadcoach/groups", "/loadcoach/sign-", "/turnstile/",
            "/loadcoach/observation",
            "/loadcoach/requests", "/loadcoach/events", "/loadcoach/event-choices", "/loadcoach/usage", "/loadcoach/account-events", "/loadcoach/allowances", "/loadcoach/sessions", "/loadcoach/account-notices")
THIRD_PARTY_SERVICES = (("ollama", "Ollama"), ("docker", "Docker"), ("apache", "Apache"), ("nginx", "Nginx"))
THIRD_PARTY_NAMES = {name for name, _ in THIRD_PARTY_SERVICES}


@dataclass(frozen=True)
class Settings:
    """Everything weightroom is told. One TOML file, one key per field, except `key`."""

    key: str  # weightroom's own key, read from the file `key_file` names
    compute: str = ""  # retired: the nodes are turnstile's [machines.NAME]; everything is asked through turnstile
    door: str = "http://127.0.0.1"  # turnstile on this machine, without a port: every request to compute goes through it
    data: str = "."  # the folder for what weightroom keeps
    host: str = "127.0.0.1"
    port: int = 8440
    secure: bool = False  # set true once it is served over HTTPS: the cookie then travels only that way
    trusted_proxies: tuple[str, ...] = field(default_factory=lambda: tuple(default_for("weightroom","trusted_proxies")))  # file-only trust boundary for forwarded sign-in addresses
    spotter: str = ""  # retired: each node's Spotter is [machines.NAME].spotter, asked through turnstile
    chat_model_url: str = ""  # model door for web chat; turnstile on this machine unless said
    toollocker: str = ""  # MCP service base URL; empty uses turnstile on this machine, port 8443
    toollocker_runs_on_front: bool = False  # derived from Turnstile routing for recovery ownership
    plugins_dir: str = ""  # root plugin folder; defaults beside this installation's data folder
    voice_gateway: str = "http://127.0.0.1:8446"  # private gateway administration; never its public/Twilio listener
    timezone: str = ""  # the zone times are shown in, such as America/Vancouver. Empty: this machine's own
    mock_input_rate: float = 2.0  # USD per million input tokens when no recorded or model rate is known
    mock_output_rate: float = 10.0  # USD per million output tokens when no recorded or model rate is known
    third_party_services: tuple[str, ...] = ("ollama", "docker")  # optional system services shown on Machine and in System Logs
    allow_image_generation: bool = True
    allow_video_generation: bool = True
    video_max_seconds: int = default_for('weightroom','video_max_seconds')
    video_max_width: int = default_for('weightroom','video_max_width')
    video_max_height: int = default_for('weightroom','video_max_height')
    video_output_max_mib: int = default_for('weightroom','video_output_max_mib')
    video_quota_gib: int = default_for('weightroom','video_quota_gib')
    video_retention_days: int = default_for('weightroom','video_retention_days')
    video_soundtrack_remux: bool = default_for('weightroom','video_soundtrack_remux')
    allow_speech: bool = True
    allow_audio_generation: bool = True
    allow_model_downloads: bool = True
    allow_classifiers: bool = True
    site_name: str = default_for("weightroom", "site_name")
    site_banner: dict = field(default_factory=lambda: default_for("weightroom", "site_banner"))
    default_palette: str = default_for("weightroom", "default_palette")
    default_appearance: str = default_for("weightroom", "default_appearance")
    default_chat_model: str = default_for("weightroom", "default_chat_model")
    chat_keep_days: int = default_for("weightroom", "chat_keep_days")
    backup_every: str = default_for("weightroom", "backup_every")
    backup_time: str = default_for("weightroom", "backup_time")
    backup_retention: int = 10  # verified recovery sets kept on each machine; zero keeps all
    databases: dict = field(default_factory=dict)  # named local/server stores and service bindings
    alert_gpu_temperature: float = 85  # degrees Celsius; live threshold for operational alerts
    notify_webhook_url: str = default_for("weightroom","notify_webhook_url")
    notify_ntfy_url: str = default_for("weightroom","notify_ntfy_url")
    notify_ntfy_topic: str = default_for("weightroom","notify_ntfy_topic")
    notify_smtp_host: str = default_for("weightroom","notify_smtp_host")
    notify_smtp_port: int = default_for("weightroom","notify_smtp_port")
    notify_smtp_security: str = default_for("weightroom","notify_smtp_security")
    notify_smtp_from: str = default_for("weightroom","notify_smtp_from")
    notify_smtp_to: str = default_for("weightroom","notify_smtp_to")
    notify_smtp_username: str = default_for("weightroom","notify_smtp_username")
    notify_site_url: str = default_for("weightroom","notify_site_url")
    notify_min_state: str = default_for("weightroom","notify_min_state")
    notify_after_minutes: int = default_for("weightroom","notify_after_minutes")
    notify_repeat_minutes: int = default_for("weightroom","notify_repeat_minutes")
    notify_quiet_hours: str = default_for("weightroom","notify_quiet_hours")
    alert_disk_free_percent: float = default_for("weightroom","alert_disk_free_percent")
    alert_media_free_percent: float = default_for("weightroom", "alert_media_free_percent")
    alert_node_offline_minutes: float = default_for("weightroom","alert_node_offline_minutes")
    alert_gpu_memory_percent: float = default_for("weightroom","alert_gpu_memory_percent")
    alert_host_ram_percent: float = default_for("weightroom","alert_host_ram_percent")
    alert_allowance_percent: float = default_for("weightroom","alert_allowance_percent")
    chat_max_files: int = default_for("weightroom", "chat_max_files")
    chat_max_file_mib: int = default_for("weightroom", "chat_max_file_mib")
    chat_max_total_mib: int = default_for("weightroom", "chat_max_total_mib")
    chat_max_text_kib: int = default_for("weightroom", "chat_max_text_kib")
    document_max_mib: int = default_for("weightroom", "document_max_mib")
    document_max_pages: int = default_for("weightroom", "document_max_pages")
    collections_per_account: int = default_for("weightroom", "collections_per_account")
    documents_per_collection: int = default_for("weightroom", "documents_per_collection")
    chunks_per_collection: int = default_for("weightroom", "chunks_per_collection")
    chunks_per_source: int = default_for("weightroom", "chunks_per_source")
    chunk_bytes: int = default_for("weightroom", "chunk_bytes")
    chunk_overlap_bytes: int = default_for("weightroom", "chunk_overlap_bytes")
    extraction_max_mib: int = default_for("weightroom", "extraction_max_mib")
    audio_upload_mib: int = default_for("weightroom", "audio_upload_mib")
    image_max_megapixels: int = default_for("weightroom", "image_max_megapixels")
    responses_max_records: int = default_for("weightroom", "responses_max_records")
    responses_max_mib: int = default_for("weightroom", "responses_max_mib")
    observation_error_percent: float = 0.0  # zero disables the measured-window error-rate alert
    observation_p95_seconds: float = 0.0  # zero disables the approximate histogram latency alert
    observation_min_samples: int = 100  # suppress rate/latency alerts below this sample count
    observation_window_seconds: int = 300  # fixed metric window for configured application alerts
    observation_alert_hold_seconds: int = 60  # sustained condition and positive recovery window
    observation_keep_days: int = 7  # days of spans kept on the control node
    observation_success_percent: int = 100  # share of all-successful traces whose spans are kept; others always are
    observation_max_spans: int = 0  # cap on stored spans; 0 is none
    observation_quiet_routes: tuple[str, ...] = observation.POLLS  # a successful trace that starts at one of these is not kept
    audio_lyrics_model: str = "chat"  # chat model or role that writes lyrics and style on the Music page
    audio_music_model: str = ""  # music model the Music page selects first; empty: the first available
    audio_sound_model: str = ""  # sound model the Sounds page selects first
    audio_speech_model: str = ""  # speech model the Speech page selects first
    audio_transcription_model: str = ""  # transcription model the Speech page selects first
    wake_mac: str = ""  # the hardware address of compute's network card. Empty: no Wake button
    wake_address: str = "255.255.255.255"  # where the waking packet is sent: everyone on the home network
    file: dict = field(default_factory=dict)  # what the settings file says, before anything changed on the site is laid over it
    says: dict = field(default_factory=dict)  # the comment above each setting in the file, shown beside it on the site
    path: str = ""  # the settings file itself, used by the recovery inventory
    apps: dict[str, Any] = field(default_factory=dict)  # the [apps.NAME] tables: the suite's apps, listed read-only under Apps


def load_settings(path: Path) -> Settings:
    """Read the TOML file. Anything wrong with it stops startup with a message naming the cause."""
    told = read_settings(path)
    told["plugins_dir"] = str((path.parent / told.get("plugins_dir", "../plugins")).resolve())
    apps = told.pop("apps", {})  # the Apps tab's catalogue, kept on its own
    told.pop("benchmarks", None)  # retired standalone-service URL; benchmarks now runs here
    told.pop("groups", None)  # the first groups: turnstile's, taken into the accounts
    told.pop("machines", None)  # turnstile's inventory of compute machines, in this same file
    told.pop("machines_poll_seconds", None)
    told.pop("voice_url", None)  # retired: the Voice page here is the browser voice chat now
    told.pop("deploy", None)  # retired SSH deployment page; node installation uses pairing
    # turnstile's part. weightroom reaches compute only through it, at the address it listens on.
    turnstile = told.pop("turnstile", {})
    host = turnstile.get("host", "127.0.0.1")
    told["door"] = "http://" + ("127.0.0.1" if host in ("0.0.0.0", "::", "") else host)
    told.setdefault("chat_model_url", told["door"] + ":8442")
    data = path.parent / told.get("data", ".")
    # What was changed on the site is kept on compute. A copy of it is here, so that it holds while compute is off.
    saved = copy_of(data / "settings.json")
    changed = saved.get("weightroom", saved.get("frontdesk", {}))
    if changed.get("default_palette") in LEGACY_PALETTES.keys() - set(PALETTES):  # a copy kept before the suite themes
        changed = {**changed, "default_palette": LEGACY_PALETTES[changed["default_palette"]]}
    for some in ([laid_over(told, changed, "weightroom")] if changed else []) + [told]:  # with the changes, and failing that as the file has it
        try:
            key = (path.parent / some["key_file"]).read_text().strip()
            if some.get("timezone"):
                ZoneInfo(some["timezone"])  # a zone that does not exist is found here, not when a page is asked for
            rest = {name: value for name, value in some.items() if name != "key_file"}
            loaded = Settings(**{**rest, "key": key, "data": str(data), "file": told, "says": said_in(path), "path": str(path), "apps": apps,
                                 "toollocker_runs_on_front": bool(turnstile.get('toollocker_url'))})
            validate_values('weightroom', vars(loaded))
            selected = loaded.third_party_services
            return replace(loaded, third_party_services=tuple(selected))
        except (KeyError, OSError, TypeError, ValueError) as problem:
            why = problem
    raise SystemExit(f"{path}: {type(why).__name__}: {why}. It needs `compute` and `key_file`.") from None


class ServiceUnavailable(Exception):
    """The control node or the explicitly selected node did not answer."""


def apply_observation_policy(connection, settings, previous=None):
    """Publish changed span policy for every writer and pruner of the shared store."""
    from loadcoach.observation_store import set_policy
    selected = (settings.observation_keep_days, settings.observation_success_percent,
                settings.observation_max_spans, tuple(settings.observation_quiet_routes))
    if selected != previous:
        with connection:
            set_policy(connection, *selected)
    return selected


class MachineOff(Exception):
    """spotter did not answer, or weightroom was not told where it is."""


@dataclass
class FrontState:
    """Control node connection state and the latest combined fleet snapshot."""

    up: bool | None = None  # None until the first look
    since: float = field(default_factory=time.time)  # when `up` last changed
    status: dict | None = None  # the last /loadcoach/status that came back
    seen: float | None = None  # when that was


@dataclass
class Person:
    """Whoever sent this request, once it is known who that is."""

    name: str
    can: list[str]
    key: str | None = None  # their session key at LoadCoach; None if they signed in while compute was off
    me: dict = field(default_factory=dict)  # what LoadCoach says about them

    def __post_init__(self) -> None:
        # LoadCoach spells "superuser" out into its own abilities. The control node's are spelled out here.
        """Expand superuser access to include control-node-only operator abilities."""
        if "superuser" in self.can:
            self.can = [*self.can, *FRONT_ABILITIES]


def worded(name: str, value: float) -> str:
    """One telemetry number as a person reads it. The unit is told by what the number is a reading of."""
    if "memory" in name or name.startswith("free on"):
        return size(int(value))
    if "temperature" in name:
        return f"{value:.0f}\u00b0"
    return f"{value:.0f} W" if "power" in name else f"{value:.0f}%"


def current_batch_jobs(now: dict, person: Person, worker, store) -> list[dict]:
    """Show executing batches and the one supervised benchmark, never the queue."""
    jobs = {job['id']: dict(job) for job in now.get('active_batches', [])}
    number = worker.current
    if number and worker.task and not worker.task.done() and not worker.task.cancelling():
        run = store.running_job(number)
        if run and (run['user'] == person.name or 'see-all' in person.can):
            jobs[number] = {**jobs.get(number, {}), 'id': number, 'model': run['model'], 'user': run['user'],
                'caller': 'benchmark', 'seconds': max(0, time.time() - (run['started'] or time.time())),
                'request_ids': [], 'href': '/benchmarks/run/' + number,
                'description': 'running batch · ' + run['benchmark']}
    return list(jobs.values())


def chart(name: str, values: list, top: float | None = None) -> dict:
    """Prepare the scaled samples, units and heat range used by Telemetry charts.

    A step with no reading stays None; the browser bridges missing samples without inventing a value.
    `heat` is the pair of values at which the line is fully green and fully red. Without one, the line is one colour.
    """
    if not any(value is not None for value in values):
        return {"name": name, "told": None}
    sizes = "memory" in name or name.startswith("free on")
    per = 2**30 if sizes else 1  # a size is drawn in GB, so that the marks up the side fall on whole ones
    top = top and round(top / per, 1)
    if "temperature" in name:
        heat = [45, 90 if name.startswith("processor") else 85]
    elif name.startswith("free on"):
        heat = [top, 0] if top else None  # room on a drive is the other way up: red when little is left
    else:
        heat = [0, top] if top else None
    unit = " GB" if sizes else "\u00b0" if "temperature" in name else " W" if "power" in name else "%"
    told = {"values": [None if value is None else round(value / per, 2) for value in values], "unit": unit, "top": top, "heat": heat}
    return {"name": name, "told": told}


def size(count: int | None) -> str:
    """A size in bytes as a person reads it: in MB, and in GB from 1000 MB up. None means the file is not there."""
    return "missing" if count is None else f"{count / 2**30:.1f} GB" if count >= 1000 * 2**20 else f"{count / 2**20:.0f} MB"


def memory_size(count: int | None) -> str:
    """Observed memory bytes, with explicit binary units matching MiB telemetry."""
    return "unavailable" if count is None else f"{count / 2**30:.1f} GiB" if count >= 2**30 else f"{count / 2**20:.0f} MiB"


def status_nodes(inventory: dict, poll_seconds: float, now: dict | None = None) -> list[dict]:
    """Combine the fresh caller-scoped status with inventory and shared-host Spotter RAM."""
    hosts = {host["fingerprint"]: host for host in inventory.get("hosts", []) if host.get("fingerprint")}
    current: dict[str, dict] = {}
    if now:
        for machine, lock in now.get('locks', {}).items():
            current.setdefault(machine, {'cards': [], 'loaded': []})['lock'] = lock
        for key, room in (now.get("memory") or {}).items():
            # PCI addresses contain colons too; only a prefix before the vendor is a node name.
            prefix = key.split(":", 1)[0]
            machine, card = key.split(":", 1) if ":" in key and "@" not in prefix else (LEGACY, key)
            # Keep an empty service entry so excluded devices do not return from cached inventory.
            current.setdefault(machine, {"cards": [], "loaded": []})
            if "model_cards" in now and key not in now["model_cards"]:
                continue
            current[machine]["cards"].append(
                {"card": card, "total": (room or {}).get("total"), "free": (room or {}).get("free"),
                 "others": (room or {}).get("others")})
        for model in now.get("loaded", []):
            machine = model.get("machine", LEGACY)
            current.setdefault(machine, {"cards": [], "loaded": []})["loaded"].append(
                {**model, "cards": model.get("gpus", [])})
    machines = inventory.get("machines", [])
    if not machines and now:
        machines = [{"name": name, "hostname": now.get("hostname") if name == LEGACY else name,
                     "fingerprint": now.get("machine_fingerprint") if name == LEGACY else None,
                     "state": "unknown", "status_live": False, "telemetry": None, "telemetry_age": None}
                    for name in (current or {LEGACY: {}})]
    shown = []
    for node in machines:
        fresh = current.get(node["name"])
        if fresh or (now and len(machines) == 1 and node["name"] == LEGACY):
            fresh = fresh or {"cards": [], "loaded": []}
            node = {**node, **fresh, "state": "ready", "status_live": True}
        # Older workers can still report PCI-only integrated graphics as model capacity.
        # Apply this display filter to both live and cached inventory, independently of policy metadata.
        node = {**node, "cards": [card for card in node.get("cards", [])
                                  if not (card["card"].startswith(("AMD@", "Intel@")) and not card.get("total"))]}
        host = hosts.get(node.get("fingerprint"))
        host_fresh = host and host.get("telemetry") and host.get("age") is not None and host["age"] <= poll_seconds * 3
        own_stale = node.get("telemetry_age") is None or node["telemetry_age"] > poll_seconds * 3
        shown.append({**node, "telemetry": host["telemetry"], "telemetry_age": host["age"]} if host_fresh and own_stale else node)
    return shown


def disk_size(count: int | None) -> str:
    """A storage allocation with useful precision for small tables as well as large files."""
    if count is None:
        return "unavailable"
    if count < 1024:
        return f"{count} B"
    if count < 1024**2:
        return f"{count / 1024:.1f} KiB"
    if count < 1024**3:
        return f"{count / 1024**2:.1f} MiB"
    return f"{count / 1024**3:.1f} GiB"


def shown(value, indent: int | None = None) -> str:
    """A value as it is typed into a box or read on a page: text as it is, anything else as JSON, such as true or [1, 1]."""
    return value if isinstance(value, str) else json.dumps(value, indent=indent, ensure_ascii=False)


def spoken(content) -> str:
    """What a message says, as text. A message in parts gives the text of each, and a note for a part that is not text, such as a picture."""
    if isinstance(content, list):
        return "\n".join(part.get("text") or f"[{part.get('type', 'a part')}, not shown]" if isinstance(part, dict) else str(part) for part in content)
    return content if isinstance(content, str) else "" if content is None else json.dumps(content)


# What a model is told when it is asked about a log.
ASKING = "You are helping the owner of a machine that runs language models to read a log from it. Say what went wrong, and what to try. Be brief and plain. If the log does not show the cause, say so."
# How many characters of a log are sent unless the request says otherwise (`most`): about ten thousand tokens.
ASK_AT_MOST = 40_000


def tail(text: str, most: int) -> str:
    """The end of a log, `most` characters at most, beginning where a line begins. If the last line alone is longer, the end of that."""
    if len(text) <= most:
        return text
    end = text[-most:]
    whole = end if text[-most - 1] == "\n" else end.partition("\n")[2]  # a first line that was cut in two is left out
    return whole or end

# What every log entry has. Whatever else an entry holds is particular to its kind, and a page shows it as it is.
EVERY_ENTRY = {"machine", "id", "at", "kind", "what", "user", "caller", "model", "trace", "level", "of", "text"}


# What turns a model's answer into HTML. An answer is written in Markdown. Raw HTML in it is not passed on but shown as
# the characters it is, so that nothing a model writes is run by the browser. A link to anything but a web address is left as text.
MARKDOWN = MarkdownIt("commonmark", {"html": False}).enable("table")


def names_in(text: str) -> list[str]:
    """Names typed one to a line, or with commas between them, without the empty ones."""
    return [name.strip() for line in text.splitlines() for name in line.split(",") if name.strip()]


def read(text: str):
    """What was typed into a box, as a value: a number, true, false or a list if it is one, else the text itself."""
    try:
        value = json.loads(text)
    except ValueError:
        return text
    return text if value is None or isinstance(value, dict) else value


SHOWN_SETTINGS = ("engine", "flags", "strata", "gpus", "alone", "allow_split", "adapters", "min_context", "host_ram_mib", "order")
# Fields of a model's form that every node's copy shares. They appear once, unprefixed.
SHARED_FIELDS = ("engine", "projector", "embedding", "embedding_controls", "reranking", "reranking_controls", "adapter", "adapter_file", "adapter_scale", "order")


def node_form(form: dict[str, list[str]], machine: str) -> dict[str, list[str]]:
    """One other node's fields of the node matrix, as the single-node form would send them.

    Its own fields are named n:<node>:<field>. The shared ones, and the generation flags among the
    unprefixed flag rows, are added to them; a generation flag comes last so the shared value wins."""
    prefix = f"n:{machine}:"
    own = {key.removeprefix(prefix): values for key, values in form.items() if key.startswith(prefix)}
    pairs = [(flag, value) for flag, value in zip(own.get("flag", []), own.get("value", []))]
    pairs += [(flag, value) for flag, value in zip(form.get("flag", []), form.get("value", [])) if flag.strip().lstrip("-") in GLOBAL_FLAGS]
    suppressed = own.get("suppress_flag", []) + [flag for flag in form.get("suppress_flag", []) if flag in GLOBAL_FLAGS or flag == "mmproj"]
    return own | {key: form[key] for key in SHARED_FIELDS if key in form} | {"flag": [flag for flag, _ in pairs], "value": [value for _, value in pairs], "suppress_flag": suppressed}


def matrix_nodes(form: dict[str, list[str]]) -> list[str]:
    """The other nodes whose columns the node matrix sent, in the order they appear."""
    return list(dict.fromkeys(key[2:].rpartition(":")[0] for key in form if key.startswith("n:") and key[2:].rpartition(":")[0]))


def suggested(settings: dict, defaults: dict, cards: list[str]) -> list[dict]:
    """Build suggested form values from current model and engine metadata."""
    return engine_for(settings).suggestions(settings, defaults, cards)


def fit_line(model: dict, cards: list[str]) -> dict:
    """What the dry fit page needs of a model: the cards it may go on, how many of them it takes, and the points its memory is drawn through.

    A point is a context with the MiB that was measured on each card at it. Between two points
    the page draws a straight line, which is how memory grows with context. A model measured
    at one context only has a second point guessed for it: with no context at all it would
    take about what its file holds, divided over its cards as the measure was. On this machine
    that guess came out 40 to 280 MiB low, which is what llama-server needs to compute. The
    page marks such a model.
    """
    wanted = model.get("placement_gpus", 1) if model.get("gpus") == "any" else model.get("gpus", len(cards))
    need = len(wanted) if isinstance(wanted, list) else wanted
    points = [[point["context"], point["mib"]] for point in model.get("measurements", []) if point["mib"] and len(point["mib"]) == need]
    fixed = model.get('engine') in ('sdcpp', 'audiocpp', 'whispercpp')
    if model.get("gpus") == "any" and model.get("layout_measurements") and not fixed:
        # Automatic placement: one card or a two-card split, each through its own measured curve.
        layouts = [{"need": one["gpus"], **llm_curve(model, [[point["context"], point["mib"]] for point in one["measurements"]
                                                             if point["mib"] and len(point["mib"]) == one["gpus"]])}
                   for one in model["layout_measurements"]]
        layouts.sort(key=lambda one: one["need"] != need)  # the layout automatic loading measured first
        return {"cards": cards, "need": need, **llm_curve(model, points), "automatic": True, "layouts": layouts}
    if fixed:
        profile = model.get('image_profile') or {}
        if model.get('engine') == 'sdcpp' and not profile.get('qualified'):
            points = []
        if points:
            points = [[0, [max(point[1][index] for point in points) for index in range(need)]]]
        return {'cards': wanted if isinstance(wanted, list) else cards, 'need': need,
                'points': points, 'guessed': False, 'fixed': True}
    return {"cards": wanted if isinstance(wanted, list) else cards, "need": need, **llm_curve(model, points)}


def llm_curve(model: dict[str, Any], points: list[Any]) -> dict[str, Any]:
    """A language model's measured points, with a second guessed from its file when only one was measured."""
    points = [list(point) for point in points]
    guessed = len(points) == 1 and bool(model.get("size"))
    if guessed:
        # A file larger than what was measured is partly on the processor. Then a smaller context is taken to free nothing.
        share = min(1, model["size"] / 2**20 / sum(points[0][1]))
        points.insert(0, [0, [round(one * share) for one in points[0][1]]])
    return {"points": points, "guessed": guessed}


def fit_cpu_mib(model: dict) -> tuple[int, bool]:
    """Measured CPU resident peak, or the same conservative first-load bound admission uses."""
    measured = [point.get("rss_mib") for point in model.get("measurements", []) if point.get("rss_mib")]
    if measured:
        return max(measured), False
    size = model.get("size")
    return (int((size or 0) / 2**20) + 256 if size is not None else 0), True


def fit_cpu_limit(memory: dict) -> int:
    """Process-RSS planning limit; cgroup charge is checked separately at load."""
    return min(value for value in (
        max(0, (memory.get("total") or 0) - (memory.get("headroom") or 0)),
        memory.get("configured_limit")) if value is not None)


def fit_node(known: dict, machine: str) -> dict:
    """Turn a logical catalogue into one node's local dry-fit catalogue."""
    nodes = known.get("nodes") or {LEGACY: {key: known.get(key) for key in ("defaults", "cards", "build", "to_measure", "measuring")}}
    node = nodes[machine]
    models = []
    for logical in known.get("models", []):
        locations = logical.get("locations") or [{**logical, "machine": LEGACY}]
        location = next((one for one in locations if one.get("machine") == machine), None)
        if location is not None:
            models.append({**location, "name": logical["name"], "local_name": location.get("name", logical["name"])})
    return {**node, "models": models, "nodes": nodes}


def node_measuring(known: dict, node: str = "") -> dict[str, dict]:
    """Each compute node's models still to be measured, by their names there, and its measuring run.

    `known` is the merged catalogue, which carries every node under `nodes`, or one node's own
    catalogue when `node` names it. With `node`, only that node is kept."""
    nodes = known.get("nodes") or {node or LEGACY: known}
    return {name: {"to_measure": list(one.get("to_measure") or []), "measuring": one.get("measuring")}
            for name, one in nodes.items() if not node or name == node}


def measure_plan(nodes: dict[str, dict], copies: set[tuple[str, str]] | None = None) -> dict[str, list[str]]:
    """The nodes that have something to measure, each with its models' names there. `copies` keeps only those (node, name) pairs."""
    plan = {name: [model for model in one["to_measure"] if copies is None or (name, model) in copies] for name, one in nodes.items()}
    return {name: models for name, models in plan.items() if models}


def model_copies(model: dict, node: str = "") -> set[tuple[str, str]]:
    """Every (node, name there) of one model in the catalogue; a catalogue of one node has no locations and is that node's."""
    return {(place.get("machine", LEGACY), place.get("name", model["name"]))
            for place in model.get("locations") or [{"machine": node or LEGACY, "name": model["name"]}]}


def measure_button(models: list[dict], nodes: dict[str, dict], node: str = "") -> dict:
    """What the Measure memory button says: the models with a copy still to measure, and the runs under way."""
    wanted = {(name, model) for name, models_there in measure_plan(nodes).items() for model in models_there}
    runs = [{"node": name, **one["measuring"]} for name, one in nodes.items() if one.get("measuring")]
    return {"models": [model["name"] for model in models if model_copies(model, node) & wanted],
            "running": [run for run in runs if not run.get("ended")], "runs": runs}


# ---- abilities, for the Users and Groups pages -------------------------------------------------
#
# `known` is what LoadCoach says at /loadcoach/groups: every ability with its words, and under
# "own_key" the few that are meant for a program's own key.


def covered(known: dict) -> set[str]:
    """Every ability that "superuser" stands for: LoadCoach's and the control node's, but not those meant for a program's own key."""
    return (set(known["abilities"]) | set(FRONT_ABILITIES)) - set(known["own_key"]) - {"superuser"}


def held(can, known: dict) -> set[str]:
    """A list of abilities as it works out: with "superuser" spelled out."""
    return set(can) | (covered(known) if "superuser" in can else set())


def tick_list(person: Person, known: dict, can, group_can=()) -> list[dict]:
    """One row for every ability there is, for a list of tick boxes.

    A row is `ticked` if `can` holds its ability, marked `group` if the account's group gives
    it, and `greyed` if the one looking may not do it themselves, and so may not hand it out.
    """
    every = {**known["abilities"], **FRONT_ABILITIES}
    every |= {name: "" for name in (*can, *group_can) if name not in every}  # one this page has no words for is still shown, so that saving does not lose it
    have, given, mine = held(can, known), held(group_can, known), set(person.can)
    return [
        {"name": name, "words": words, "ticked": name in have, "group": name in given, "greyed": "superuser" not in mine and name not in mine, "own_key": name in known["own_key"]}
        for name, words in every.items()
    ]


def of_its_own(ticked, group_can, known: dict) -> dict:
    """What an account must be given, and what must be taken from it, to hold exactly the abilities ticked."""
    want, has = held(ticked, known), held(group_can, known)
    add, remove = want - has, has - want
    if "superuser" in add:
        add -= covered(known)  # the one word says them all
    if "superuser" in remove:
        # Its group can do everything and it is to do less. The control node read its own
        # abilities into that word, and they go with it: the ones still wanted must now be
        # given by name, and the others need no taking away.
        implied = set(FRONT_ABILITIES) - set(group_can)
        add, remove = add | (want & implied), remove - implied
    return {"add": sorted(add), "remove": sorted(remove)}


def build_app(settings: Settings, client: httpx.AsyncClient | None = None, watcher: httpx.AsyncClient | None = None,
              tools_client: httpx.AsyncClient | None = None, voice_client: httpx.AsyncClient | None = None) -> Starlette:
    """Build the web app. `client` is how it reaches LoadCoach and `watcher` how it reaches spotter, both through turnstile; tests hand in their own."""
    started_at = time.time()
    loadcoach = client or httpx.AsyncClient(base_url=settings.door + ":8442", timeout=httpx.Timeout(10, connect=2))
    tools_url = settings.toollocker or settings.door + ":8443"
    tool_http = tools_client or httpx.AsyncClient(base_url=tools_url, timeout=httpx.Timeout(130, connect=2))
    voice_http = voice_client or httpx.AsyncClient(base_url=settings.voice_gateway, timeout=httpx.Timeout(130, connect=2))
    # Spotter is asked through turnstile, which knows each node's Spotter from [machines.NAME].
    spotter = watcher or httpx.AsyncClient(base_url=settings.door + ":8444", timeout=httpx.Timeout(15, connect=2))
    zone = ZoneInfo(settings.timezone) if settings.timezone else None

    def clock(at) -> str:
        """Plain UTC text for attributes and native option labels; visible times use timestamp."""
        moment = display.moment(at)
        return moment.strftime('%d %b %Y, %H:%M UTC') if moment else 'never'

    pages = Jinja2Templates(directory=[HERE / "pages"],
                            context_processors=[lambda request: {
                                'server_timezone': display.configured_timezone(settings.timezone),
                                'log_timezone': settings.timezone or 'UTC',
                                'third_party_services': THIRD_PARTY_SERVICES,
                                'site_name':settings.site_name, 'site_banner':display.site_banner(settings.site_banner),
                                'theme_defaults':{'palette':settings.default_palette,'mode':settings.default_appearance}}])  # values put into a page are escaped, always
    pages.env.globals['model_catalogue'] = model_catalogue
    service_defaults = {name: settings.file.get(name, getattr(settings, name)) for name in SERVICE_SETTINGS}
    def platform() -> PlatformServices:
        """Read the console's effective platform feature switches."""
        return PlatformServices.from_settings(settings)
    pages.env.globals['platform'] = platform
    pages.env.globals.update(setting_label=setting_labels.describe, settings_sections=setting_labels.sections,
                             input_utc=display.input_utc)
    pages.env.filters["clock"] = clock
    pages.env.filters.update(display=display.value, node_label=display.node_label, count=display.count, timestamp=display.timestamp)
    pages.env.filters["worded"] = lambda value, name: "\u2014" if value is None else worded(name, value)  # a dash for a reading that was not given
    pages.env.filters["size"] = size
    pages.env.filters["disk_size"] = disk_size
    pages.env.filters["memory_size"] = memory_size
    pages.env.filters["memory_mib"] = lambda count: memory_size(count * 2**20 if isinstance(count, (int, float)) else None)
    pages.env.filters["mib"] = lambda count: size(count * 2**20)  # the same, for a figure that is in MiB already, as a card's memory is
    pages.env.filters["shown"] = shown
    pages.env.filters["spoken"] = spoken
    pages.env.filters["written"] = written  # a setting's value as its file would hold it
    pages.env.filters["query"] = lambda value: quote(str(value), safe="")
    pages.env.filters["markdown"] = lambda text: Markup(MARKDOWN.render(text))  # safe to put into a page as it is: see MARKDOWN
    pages.env.filters["rest"] = lambda entry: {key: value for key, value in entry.items() if key not in EVERY_ENTRY and value not in (None, "")}
    gate = Gate(settings.path)
    for private_client in (loadcoach, tool_http, spotter):
        if private_client is not None:
            private_client.event_hooks.setdefault("request", []).append(gate.outgoing)
    data = Path(settings.data)
    data.mkdir(parents=True, exist_ok=True)
    database_registry = DatabaseRegistry.from_config(
        settings.databases,
        Path(settings.path).parent if settings.path else Path.cwd(),
        {
            "weightroom.accounts": data / "accounts.db",  # turnstile's, and the weightroom command's; here for backups and the database page
            "weightroom.roles": data / "roles.db",  # turnstile's: roles, their evidence and reliability; here for backups and the database page
            "weightroom.chat": data / "chat.db",
            "weightroom.benchmarks": data / "benchmarks.db",
            "weightroom.plugins": data / "plugins.db",
            "weightroom.alerts": data / "alerts.db",
            "weightroom.schedules": data / "schedules.db",
        },
    )
    from weightroom.response_store import Responses
    from loadcoach.settings import Changes
    response_settings = Changes(database_registry.database('weightroom.accounts'))
    response_defaults = (read_settings(Path(settings.path)).get('turnstile', {}) if settings.path else {})
    from loadcoach.content_limits import ContentLimits, contracts as content_contracts
    content_limits = ContentLimits(lambda name: getattr(settings, name))
    response_store = Responses(database_registry.database('weightroom.accounts'),
        lambda: response_settings.of('turnstile').get('response_keep_days',
            response_defaults.get('response_keep_days', default_for('turnstile', 'response_keep_days'))))
    plugins = PluginRegistry(
        Path(settings.plugins_dir) if settings.plugins_dir else data.parent / "plugins",
        data,
        database_registry.database("weightroom.plugins"),
    )
    plugin_http = httpx.AsyncClient(timeout=httpx.Timeout(None, connect=2))
    plugin_controller = PluginController(plugins, plugin_http)
    # Internal ASGI calls use no socket or port. Only the worker's LoadCoach client uses HTTP.
    async def site_call(request: httpx.Request) -> None:
        """Tell turnstile the site itself is asking, for whoever it acts for, so it is answered as the site and not as an app."""
        await sign_site(request, settings.key)

    benchmarks = build_benchmarks(
        BenchmarkSettings(compute=settings.door + ":8442", database=database_registry.database("weightroom.benchmarks")), client,  # through turnstile, like every page
        sign=site_call)
    from turnstile.nodes import remember_aliases, rename_stored, verified_backup
    from loadcoach.log import Log as AliasLog
    alias_log = AliasLog(database_registry.database('weightroom.accounts'))
    former_nodes = remember_aliases(alias_log.db, {})
    benchmarks.state.store.node_aliases = former_nodes
    if former_nodes:
        rename_stored('weightroom.benchmarks', benchmarks.state.store.db, former_nodes, verified_backup(settings.data))
    alias_log.db.close()
    benchmark_client = httpx.AsyncClient(transport=httpx.ASGITransport(app=benchmarks), base_url='http://benchmarks')
    chat_inference = (httpx.AsyncClient(base_url=settings.chat_model_url, timeout=httpx.Timeout(None, connect=2))
                      if settings.chat_model_url and client is None else loadcoach)

    async def carry_origin(request: httpx.Request) -> None:
        """Authenticate this browser's IP across local control node HTTP hops without sharing context between users."""
        await forward_origin(request, settings.key)

    loadcoach.event_hooks.setdefault('request', []).append(site_call)  # turnstile alone: never to an outside chat model address
    origin_clients = (loadcoach, tool_http, spotter, chat_inference)
    for origin_client in {id(item): item for item in origin_clients if item is not None}.values():
        origin_client.event_hooks.setdefault('request', []).append(carry_origin)
    tool_log = AliasLog(database_registry.database('weightroom.accounts'))

    def chat_toolsets():
        """Read reported narrowing sets from the existing private settings store."""
        reported = next((one for one in response_settings.everything() if one['program'] == 'toollocker'), {})
        config = {one['name']: one['value'] for one in reported.get('settings', [])}
        return response_settings.of('toollocker').get('toolsets', config.get('toolsets', {}))

    response_store.limits = content_limits
    conversations = build_conversations(
        database_registry.database("weightroom.chat"), loadcoach, chat_inference, plugins=plugins, tools=tool_http,
        tool_level=lambda owner, trace: tool_log.trace_level(owner, trace),
        content_limits=content_limits, chat_keep_days=lambda: settings.chat_keep_days, tool_settings=lambda: {**response_defaults, **response_settings.of('turnstile')}, toolsets=chat_toolsets
    )
    benchmarks.state.worker.maintenance = gate
    conversations.state.knowledge.maintenance = gate
    conversations.state.maintenance = gate
    alerts = Alerts(database_registry.database("weightroom.alerts"))
    from loadcoach.suite_settings import keys_dir
    # App-managed credentials, OWG_KEYS_DIR: no longer the key file's folder, which may be a sops secret's.
    notification_folder = keys_dir(Path(settings.path)) if settings.path else Path(settings.data).parent/'keys'
    notifications = Notifications(alerts,lambda:settings,NotificationKeys(notification_folder))
    notification_targets = None

    schedules = Schedules(database_registry.database('weightroom.schedules'))
    alert_lock = asyncio.Lock()
    observation_alert_previous = {}
    chat_client = httpx.AsyncClient(transport=httpx.ASGITransport(app=conversations), base_url="http://chat")
    front_state = FrontState()
    slow: set[asyncio.Task] = set()  # things asked of LoadCoach that nobody is waiting for, such as an unload

    def kept(name: str, otherwise):
        """Something weightroom wrote to its data folder earlier, or `otherwise` if it never did."""
        try:
            return json.loads((data / name).read_text())
        except (OSError, ValueError):
            return otherwise

    def keep(name: str, thing) -> None:
        """Write something to the data folder, readable by weightroom's own account only."""
        with open(os.open(data / name, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as file:
            json.dump(thing, file)

    last = kept("last.json", {})
    front_state.status, front_state.seen = last.get("status"), last.get("seen")

    def noted(up: bool) -> None:
        """Retain the latest observed compute availability and status."""
        if front_state.up is not up:
            front_state.up, front_state.since = up, time.time()

    async def ask(method: str, path: str, key: str, **more) -> httpx.Response:
        """Call local benchmark handlers, or compute through turnstile, with the caller's key; track compute outages.

        A page never waits for compute to wake: turnstile says at once that it is not answering.
        The accounts are turnstile's own, so asking about them says nothing about compute.
        """
        headers = {"authorization": f"Bearer {key}", NO_WAKE: "1", **more.pop("headers", {})}
        try:
            target = (chat_client if path.startswith(("/loadcoach/conversations", "/loadcoach/tool-conversations", "/loadcoach/collections", "/loadcoach/workflows")) else
                      benchmark_client if path.startswith('/benchmarks') else loadcoach)
            answer = await target.request(method, path, headers=headers, **more)
            if method == "DELETE" and path.startswith("/loadcoach/users/") and answer.is_success:
                if identity := answer.json().get("identity"):
                    await conversations.state.forget(identity)
        except httpx.HTTPError:
            if path.startswith('/benchmarks'):
                return httpx.Response(503,json={'error':{'message':'Benchmark processing is unavailable.'}})
            noted(False)
            raise ServiceUnavailable from None
        if target is loadcoach:
            noted(True)  # A node refusal still proves that the control node is answering.
        if answer.headers.get("x-turnstile") == "compute-off":
            raise ServiceUnavailable
        return answer

    async def ask_spotter(method: str, path: str, key: str | None, **more) -> httpx.Response:
        """One request to spotter, through turnstile, signed with `key`. Raises MachineOff if it does not answer."""
        if spotter is None or key is None:
            raise MachineOff
        try:
            answer = await spotter.request(method, path, headers={"authorization": f"Bearer {key}", NO_WAKE: "1"}, **more)
        except httpx.HTTPError:
            raise MachineOff from None
        if answer.headers.get("x-turnstile") == "compute-off":
            raise MachineOff
        return answer

    said_last: dict = {}  # what LoadCoach was last told that each program here runs with
    applied_observation_policy = None
    applied_backup_policy = None

    async def in_step() -> None:
        """Fetch what was changed in the settings of the control node's programs, keep a copy for their next start, and say what they run with.

        weightroom reports both services, copies catalogue live fields and publishes shared span
        policy immediately. Restart fields retain their startup values. See loadcoach/settings.py.
        """
        nonlocal settings, applied_observation_policy, applied_backup_policy, zone
        copied = kept("settings.json", {})
        for program in ("weightroom", "turnstile"):
            changed = await ask("GET", f"/loadcoach/settings/{program}/changes", settings.key)
            if changed.status_code != 200:  # this key may not, or LoadCoach is older than this
                return
            copied[program] = changed.json()
        if copied != kept("settings.json", {}):
            keep("settings.json", copied)
        settings, refused = apply_live('weightroom', settings, copied.get('weightroom', {}))
        zone = ZoneInfo(settings.timezone) if settings.timezone else None
        backup_policy = (settings.backup_every, settings.backup_time, display.configured_timezone(settings.timezone), settings.backup_retention)
        if backup_policy != applied_backup_policy:
            applied_backup_policy = backup_policy
            schedule_worker.policy_changed.set()
        applied_observation_policy = apply_observation_policy(observation_log.db, settings, applied_observation_policy)
        running = {**settings.file, **{entry.name: getattr(settings, entry.name)
                    for entry in catalog_entries('weightroom') if hasattr(settings, entry.name)}}
        # turnstile writes what it runs with into the folder the two share, each time it starts.
        from loadcoach.settings import dataclass_defaults
        for program, told in (("weightroom", said(running, settings.file, settings.says, 'weightroom', path=settings.path, defaults=dataclass_defaults(settings))), ("turnstile", kept("settings-seen-turnstile.json", None))):
            start = started_at if program == 'weightroom' else (told or {}).get('_started_at', 0)
            told = {name: row for name, row in (told or {}).items() if name != '_started_at'}
            report = {'told': told, 'refused': refused if program == 'weightroom' else {}, 'started': start}
            if told and said_last.get(program) != report:
                if (await ask("POST", f"/loadcoach/settings/{program}/seen", settings.key, json=report)).status_code == 200:
                    said_last[program] = report

    async def watch() -> None:
        """Look at compute every so often, for as long as weightroom runs.

        Each look keeps the status, so there is something to show when compute stops answering.
        """
        while True:
            await gate.wait()
            try:
                status = await ask("GET", "/loadcoach/status", settings.key)
                if status.status_code == 200:
                    front_state.status, front_state.seen = status.json(), time.time()
                    keep("last.json", {"status": front_state.status, "seen": front_state.seen})
                await plugins.auth.refresh(loadcoach, "/loadcoach/plugins/mirror", key=settings.key)
            except ServiceUnavailable:
                pass
            try:
                await in_step()  # Control node settings remain available while compute is offline.
            except ServiceUnavailable:
                pass
            await asyncio.sleep(LOOK_EVERY)

    async def notification_feed(identity=''):
        """Read authorized notification recipients without waking compute nodes."""
        try:
            answer = await ask('GET','/turnstile/notification-feed',settings.key,
                               params={'identity':identity,'metadata':'1'} if identity else {},headers={NO_WAKE:'1'},timeout=10)
            if not answer.is_success:
                return None
            body = answer.json()
            if not identity:
                from weightroom.account_views import workflow_notices
                for target in body.get('targets',[]):
                    workflow_notices(target['notices'],target['choices'],target['identity'],target,conversations.state.workflows)
            return body
        except (ServiceUnavailable,httpx.HTTPError,ValueError):
            return None

    async def notification_recipient(identity):
        """Resolve one current personal notification target by stable identity."""
        body = await notification_feed(identity.removeprefix('account:'))
        return next(iter(body.get('targets',[])),{}) if body is not None else None

    notifications.recipient_lookup = notification_recipient

    def notification_note(what,person,**detail):
        """Record a notification settings action in the existing event log."""
        observation_log.add('settings',what,person.name,**detail)

    async def notification_render(request: Request, person: Person, said: str, failed: bool) -> Response:
        """Send notification feedback to the Alerts settings page (React since phase 11), with the credential it names."""
        refused = getattr(request.state, 'notification_refused', '')
        return go('/settings/alerts?' + urlencode({'said': said, **({'failed': '1'} if failed else {}), **({'refused': refused} if refused else {})}))

    async def collect_alerts(key):
        """Observe existing APIs without inference, service actions or waking compute."""
        nonlocal observation_alert_previous, notification_targets
        async with alert_lock:
            if gate.token():
                return
            gate.active += 1
            try:
                async def evidence(client, path, params=None):
                    """Read one monitoring source and record its freshness with the alert observation."""
                    if client is None or key is None:
                        return None
                    try:
                        answer = await client.get(path, headers={'authorization': f'Bearer {key}', NO_WAKE: '1'}, params=params, timeout=10)
                        return answer.json() if answer.status_code == 200 else None
                    except (httpx.HTTPError, ValueError):
                        return None
                coach, machine, operation_health, fleet, delivery_feed = await asyncio.gather(
                    evidence(loadcoach, '/loadcoach/alert-evidence'),
                    evidence(spotter, '/spotter/alert-evidence', {'system_services': ','.join(settings.third_party_services)}),
                    evidence(loadcoach, '/loadcoach/observation-metrics', {'seconds':settings.observation_window_seconds}),
                    evidence(loadcoach, '/turnstile/machines'), notification_feed())
                if gate.token():
                    return  # discard reads taken across a maintenance boundary
                now = time.time()
                from weightroom.alerts import observation_conditions
                observation_readings, observation_alert_previous = observation_conditions(operation_health, observation_alert_previous, now,
                    settings.observation_error_percent, settings.observation_p95_seconds,
                    settings.observation_min_samples, settings.observation_alert_hold_seconds)
                alerts.observe('observability', observation_readings, now, missing_recovers=False)
                for source,readings in alerts.resource_conditions(fleet,settings,now).items():
                    alerts.observe(source,readings,now,missing_recovers=False)
                alerts.observe('Media storage', [media_storage_condition(data, settings.alert_media_free_percent)], now,
                               missing_recovers=False)
                alerts.observe('Allowances',delivery_feed.get('allowance_conditions',[]) if delivery_feed is not None else None,now)
                notification_targets = delivery_feed.get('targets',[]) if delivery_feed is not None else None
                for source in ('model failures', 'spending'):
                    alerts.observe(source, coach.get(source) if coach else None, now)
                # Each node reports its own models; a node that did not answer proves no recovery.
                alerts.observe('qualification', coach.get('qualification') if coach else None, now, missing_recovers=False)
                # Turnstile combines every node's spotter; one that did not answer has no evidence, not an empty one.
                silent = set(machine.get('unavailable_nodes') or ()) if machine else set()
                if machine and silent and not set(machine.get('nodes') or ()) - silent:
                    machine = None
                if machine:
                    services, heat = machine_conditions(machine, settings.alert_gpu_temperature)
                    alerts.observe('services', services, now, missing_recovers=False)
                    alerts.observe('GPU temperature', heat, now, missing_recovers=False)
                    # Unit results remain usable if kernel access fails; absence does not
                    # close any event, so this partial snapshot is safe to retain. A node
                    # that did not answer cannot show that its memory kills are over.
                    alerts.observe('memory kills', machine['memory kills'], now, missing_recovers=not silent)
                    alerts.observe('kernel journal', [] if machine['kernel_available'] else None, now)
                else:
                    for source in ('services', 'GPU temperature', 'memory kills', 'kernel journal'):
                        alerts.observe(source, None, now)
                notifications.plan(notification_targets or (),now)
            finally:
                gate.active -= 1

    async def watch_alerts():
        """Periodically reconcile operational alerts within the existing WeightRoom process."""
        while True:
            await gate.wait()
            try:
                await collect_alerts(settings.key)
                await notifications.process(notification_targets)
            except Exception:
                # An optional monitoring failure must not kill the console or its
                # settings follower. Never print driver exceptions or credentials.
                suite_log.emit('alerts.collection_failed', 'operational alert collection failed; retrying.', 'warning', stderr=True)
            await asyncio.sleep(30)

    # ---- who is asking ----------------------------------------------------------------------

    async def who(request: Request) -> Person | None:
        """Whoever this request's cookie belongs to, or None. Raises ServiceUnavailable if turnstile does not answer.

        Turnstile answers /loadcoach/me from the accounts, which are on this machine, so this holds
        while compute is off. Only what compute adds to it, such as the models, is missing then.
        """
        through_issuer = await console_auth.configured() is not None
        cookie = await browser_key(request)
        if not cookie:
            return None
        me = await ask("GET", "/loadcoach/me", cookie)
        if me.status_code != 200:
            if through_issuer and me.status_code == 401:
                await console_auth.forget(request)  # Turnstile ended the token: the session has ended with it
            return None
        info = plugins.enrich(me.json())
        if "unavailable_machines" in info:
            noted(bool(set(info.get("machines", [])) - set(info["unavailable_machines"])))
        from types import SimpleNamespace
        observation.identify(SimpleNamespace(identity=info.get('identity'), name=info['name'], key_identity=None,
                                             can=lambda ability: ability in info['can']))
        info['tool_chat'] = False
        if 'use-tools' in info['can'] and not request.url.path.startswith('/api/v1/chat/tools/'):
            from turnstile.tool_loop import ToolClient
            from weightroom.extraction import Problem
            try:
                async with asyncio.timeout(2):
                    info['tool_chat'] = bool(await ToolClient(tool_http, '/mcp', 'Bearer '+cookie, '').listing())
            except Problem as error:
                info['tool_chat_error'] = str(error)
            except TimeoutError:
                info['tool_chat_error'] = 'ToolLocker is not answering.'
        person = Person(info["name"], info["can"], cookie, info)
        request.state.person = person
        return person

    def api_base(request: Request) -> str:
        """The model API's address as this browser reaches the control node, for examples a page shows."""
        api = urlsplit(settings.door + ':8442')
        api_host = request.url.hostname if api.hostname in ('localhost', '127.0.0.1', '::1') else api.hostname
        return f'{api.scheme}://{pairing.url_host(api_host or request.url.hostname)}:{api.port}'

    issuer_templates = {"sign_in.html": "sign-in", "sso_consent.html": "consent", "sso_error.html": "problem", "sso_signed_out.html": "signed-out"}

    def issuer_view(request: Request, template: str, status: int = 200, **more: Any) -> Response:
        """A signed-out page (the sign-in form, consent, a sign-in problem, signed out), drawn by `web/src/issuer/`.

        Called with the name and values its Jinja template took. Only what the page shows goes into it: the password
        typed before travels back (unseen, as the form's hidden field did) only while a second question is asked.
        """
        view = issuer_templates[template]
        state: dict[str, Any] = {"site_name": settings.site_name, "banner": display.site_banner(settings.site_banner),
                                 "theme_defaults": {"palette": settings.default_palette, "mode": settings.default_appearance},
                                 "csrf": console_auth.csrf(request)}
        title = settings.site_name or "openWeightGym"
        if view == "sign-in":
            wants = more.get("wants") or ""
            state |= {"why": more.get("why") or "", "back": bool(more.get("back")), "front_down": front_state.up is False,
                      "sso_restart": more.get("sso_restart") or "", "action": more.get("action") or "/sign-in",
                      "hidden": {str(key): str(value) for key, value in (more.get("hidden") or {}).items()},
                      "next": more.get("next") or "/", "name": more.get("name") or "", "wants": wants,
                      "password": (more.get("password") or "") if wants else "", "passkey": bool(more.get("passkey")),
                      "new_password": (more.get("new_password") or "") if wants == "code" else "", "minimum": int(more.get("minimum") or 8),
                      "secret": more.get("secret") or "", "restart": more.get("restart") or ""}
            title = "Sign in · " + title
        elif view == "consent":
            told = more["consent"]
            state["consent"] = {"app": str(told.get("app", "")), "name": str(told.get("name", "")), "challenge": str(told.get("challenge", "")),
                                "scopes": [{"means": str(one.get("means", ""))} for one in told.get("scopes", [])]}
            title = f"Allow {state['consent']['app']} · {title}"
        elif view == "problem":
            state["why"] = str(more.get("why") or "")
            title = "Sign-in problem · " + title
        else:
            title = "Signed out · " + title
        return web_console.issuer_page(view, state, title, status)

    notice_headings = {404: "Page not found", 403: "Access denied"}

    def notice_view(request: Request, template: str, person: Person | None, status: int, why: str = "") -> Response:
        """A refusal or failure (`refused.html`) or a service not answering (`off.html`), drawn by `web/src/issuer/`:
        in the console's frame for someone signed in, alone otherwise. A server error carries its request ID."""
        request_id = ""
        if template == "refused.html" and status >= 500:
            context = getattr(request.state, "observation", None)
            request_id = context.root.request_id if context else uuid.uuid4().hex
        view = "error" if template == "refused.html" else "off"
        heading = ("Service not answering" if view == "off" else notice_headings.get(status)
                   or ("Something went wrong" if status >= 500 else "Request could not be completed"))
        signed = bool(person and person.key)
        state = {"site_name": settings.site_name, "banner": display.site_banner(settings.site_banner),
                 "theme_defaults": {"palette": settings.default_palette, "mode": settings.default_appearance}, "csrf": "",
                 "status": status, "heading": heading, "why": str(why or ""), "request_id": request_id,
                 "signed_in": signed, "telemetry": bool(spotter) and signed}
        answer = web_console.notice_page(view, state, f"{'Service unavailable' if view == 'off' else heading} · {settings.site_name or 'openWeightGym'}", status)
        if request_id:
            answer.headers["x-request-id"] = request_id
        return answer

    def page(request: Request, template: str, person: Person | None = None, status: int = 200, **more: Any) -> Response:
        """A notice in place of a page: `refused.html` (not found, refused, failed) or `off.html` (a service not
        answering), the names the handlers have always used; `notice_view` draws them with the React console."""
        if template not in ("refused.html", "off.html"):
            raise ValueError(f"no page is drawn from {template}")
        return notice_view(request, template, person, status, str(more.get("why") or ""))

    async def http_error(request: Request, problem: HTTPException) -> Response:
        """Keep missing pages and HTTP refusals inside the console, without changing their status."""
        person = getattr(request.state, 'person', None)
        if person is None:
            try:
                person = await who(request)
            except ServiceUnavailable:
                pass  # The error page must remain usable when sign-in cannot be checked.
        why = 'There is no page at this address.' if problem.status_code == 404 else str(problem.detail)
        answer = page(request, 'refused.html', person, status=problem.status_code, why=why)
        answer.headers.update(problem.headers or {})
        return answer

    async def server_error(request: Request, problem: Exception) -> Response:
        """Show a safe error and its existing correlation ID; never display exception details."""
        observation.annotate(error_code=type(problem).__name__)
        if request.url.path.startswith('/loadcoach/'):
            return JSONResponse({'error': {'message': 'Internal server error.'}}, status_code=500)
        return page(request, 'refused.html', getattr(request.state, 'person', None), status=500,
                    why='This page could not be loaded. Try again, or contact your administrator.')

    def go(where: str) -> RedirectResponse:
        """Return a redirect that follows form submissions with a GET request."""
        return RedirectResponse(where, status_code=303)  # 303: come back with a GET, whatever was just sent

    def browser_redirect(request: Request, where: str) -> Response:
        """An authentication redirect: the page's own address goes to sign-in (the console's API answers 401 instead)."""
        return go(where)

    async def typed_lists(request: Request) -> dict[str, list[str]]:
        """The fields of a form that was sent. Each name gives a list, since a form may use a name many times."""
        limits = content_limits.for_user(getattr(request.state, 'person', None))
        maximum = (max(24 * 1024 * 1024, limits['chat_max_total_mib'] * 2**20 * 4 + 1048576) if request.url.path.startswith('/chat') else
                   limits['document_max_mib'] * 2**20 * 4 + 65536 if request.url.path.startswith('/collections') else
                   6 * 1024 * 1024 if request.url.path.startswith('/benchmarks') else 256 * 1024)
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > maximum:
                raise HTTPException(413, "The submitted form is too large.")
            body.extend(chunk)
        try:
            values = parse_qs(body.decode('utf-8'), keep_blank_values=True, max_num_fields=4096, errors='strict')
        except (UnicodeError, ValueError):
            raise HTTPException(400, "Use a UTF-8 form with at most 4096 fields.") from None
        values.pop(console_auth_module.CSRF_FIELD, None)
        return values

    async def typed(request: Request) -> dict[str, str]:
        """The fields of a form that was sent, each by its name, for a form that uses each name once."""
        return {name: values[-1] for name, values in (await typed_lists(request)).items()}

    from weightroom.sso_views import Issuer
    issuer = Issuer(ask, loadcoach, lambda: settings.key)

    def browser_address(request: Request) -> str:
        """Where the browser is, through trusted proxies only: what turnstile is told for its sign-in records."""
        from loadcoach.client_address import client_address
        return client_address(request.scope.get('suite_socket_peer', request.client.host if request.client else ''),
                              request.headers.get('x-forwarded-for', ''), settings.trusted_proxies)

    async def shared_sign_in() -> dict:
        """Single sign-on's settings when both the issuer and this console's address are set; else empty."""
        told = await issuer.config()
        return told if told.get('issuer') and told.get('console') else {}

    async def console_client() -> dict[str, str]:
        """The console's OAuth client and a new secret for it, from Turnstile (weightroom's own key)."""
        answer = await issuer.call("POST", "/owg/sso/console/client")
        if answer.status_code != 200:
            raise ServiceUnavailable("Turnstile did not register the console as a client of its issuer.")
        registered: dict[str, str] = answer.json()
        return registered

    console_auth = console_auth_module.ConsoleAuth(
        shared=shared_sign_in, client=console_client, store=lambda: database_registry.database('weightroom.accounts'),
        keys_folder=lambda: notification_folder, app=lambda: app)

    async def browser_key(request: HTTPConnection) -> str:
        """The key a browser's request carries: its console session's access token, or without single sign-on its cookie.

        Phase 10: once the console signs in through its issuer, its old session cookies no longer count.
        """
        if await console_auth.configured() is None:
            return request.cookies.get(COOKIE, request.cookies.get(LEGACY_COOKIE, ""))
        from suite_common.errors import DependencyUnavailable
        try:
            return await console_auth.key(request) or ""
        except DependencyUnavailable:
            raise ServiceUnavailable("The issuer did not answer a token refresh.") from None

    async def console_address(request: Request) -> str | None:
        """Where the console answers when it signs in through its issuer and this request came to another address; else None."""
        shared = await console_auth.configured()
        if shared is None or request.headers.get('host') == urlsplit(shared.console).netloc:
            return None
        return shared.console + request.url.path + ('?' + request.url.query if request.url.query else '')

    def ours(request: Request) -> bool:
        """True unless another site made the browser send this. A browser says where a form came from."""
        origin = request.headers.get("origin")
        return origin is None or urlsplit(origin).netloc == request.headers.get("host")

    def for_people(handler):
        """Wrap a handler so that it runs only for someone signed in, who is handed to it."""

        async def checked(request: Request) -> Response:
            """Authenticate the browser, enforce form origin and retain failed submissions."""
            if request.method not in ("GET", "HEAD", "OPTIONS") and not ours(request):
                return Response("This form was not sent from weightroom's own page.", status_code=403)
            if elsewhere := await console_address(request):  # the console's session cookie belongs to its own address
                return browser_redirect(request, elsewhere)
            try:
                person = await who(request)
            except ServiceUnavailable:
                # Their sign-in is turnstile's to confirm, and turnstile is not answering.
                return page(request, "off.html", status=503)
            if person is None:
                if await console_auth.configured():
                    if 'auth_error' in request.query_params:  # back from the issuer without a sign-in: say so, never loop
                        return go('/sign-in?' + urlencode({'auth_error': request.query_params['auth_error']}))
                    return browser_redirect(request, '/auth/login?' + urlencode({'return_to': return_path(request)}))
                return browser_redirect(request, sign_in_url(request))
            if not await console_auth.csrf_ok(request):
                return Response("This page's safety token has expired. Reload the page and try again.", status_code=403)
            try:
                if not platform().path_enabled(request.url.path, request.method, request.query_params):
                    why = 'This service is disabled in General settings → Platform services.'
                    answer = (JSONResponse({'error': {'message': why}}, status_code=403)
                              if request.url.path.startswith(('/soundroom-', '/mirrorwall-', '/voice/browser/'))
                              else Response(why, status_code=403))
                else:
                    answer = await handler(request, person)
            except ServiceUnavailable:
                answer = page(request, "off.html", person, status=503)
            if (request.method == 'GET' and answer.status_code in (403, 404)
                    and answer.headers.get('content-type', '').split(';')[0] in ('', 'text/plain')):
                answer = page(request, 'refused.html', person, status=answer.status_code,
                              why=answer.body.decode('utf-8'))
            return answer

        return checked

    async def own_session(request: Request) -> Response:
        """`GET /auth/session` while the console signs people in itself: who is signed in, in suite-auth's shape.

        No CSRF token is checked without an issuer session (only the request's origin), so `csrf_token` is empty."""
        try:
            person = await who(request)
        except ServiceUnavailable:
            return suite_errors.error_response(503, "dependency_unavailable", "Turnstile is not answering; retrying.", {"dependency": "turnstile"})
        if person is None:
            return web_console.unauthenticated()
        user: dict[str, Any] = {"sub": person.name, "name": person.name, "email": None, "groups": [], "is_admin": "superuser" in person.can}
        return JSONResponse({"user": user, "csrf_token": "", "expires_at": ""}, headers={"Cache-Control": "no-store"})

    def for_api(handler: Callable[[Request, Person], Awaitable[Response]]) -> Callable[[Request], Awaitable[Response]]:
        """`for_people` for the React console's JSON (`/api/v1`, phase 11): refusals in the suite's shape (API-003).

        Nobody signed in is 401 (the app goes to sign-in), Turnstile not answering is 503
        `dependency_unavailable` (the app waits and retries), and a failed safety token is 403 with
        `details.reason = "csrf"` (the app fetches a new token and tries once more).
        """

        async def checked(request: Request) -> Response:
            """Authenticate the browser and enforce the safety token, then hand the person to the handler."""
            if request.method not in ("GET", "HEAD", "OPTIONS") and not ours(request):
                return suite_errors.error_response(403, "forbidden", "This request was not sent from the console's own page.")
            try:
                person = await who(request)
            except ServiceUnavailable:
                return suite_errors.error_response(503, "dependency_unavailable", "Turnstile is not answering; retrying.", {"dependency": "turnstile"})
            if person is None:
                return web_console.unauthenticated()
            if not await console_auth.csrf_ok(request):
                return suite_errors.error_response(403, "forbidden", "This page's safety token has expired.", {"reason": "csrf"})
            if not platform().path_enabled(request.url.path, request.method, request.query_params):
                return suite_errors.error_response(403, "forbidden", "This service is disabled in General settings → Platform services.")
            try:
                return await handler(request, person)
            except ServiceUnavailable:
                return suite_errors.error_response(503, "dependency_unavailable", "A node this needs is not answering; retrying.", {"dependency": "node"})

        return checked

    # ---- signing in and out -----------------------------------------------------------------

    def welcome(cookie: str, seconds: float, where: str = "/status") -> RedirectResponse:
        """Send the browser to the first page, carrying its cookie."""
        answer = go(where)
        # httponly: no script on a page can read it. lax: another site cannot make the browser send it with a form.
        answer.set_cookie(COOKIE, cookie, max_age=int(seconds), httponly=True, samesite="lax", secure=settings.secure)
        return answer

    def sign_in_next(value: str) -> str:
        """Return only a local absolute path, including its query, for a successful sign-in."""
        decoded = unquote(value)
        if (not value.startswith('/') or decoded.startswith('//') or '\\' in decoded
                or any(ord(char) < 32 or ord(char) == 127 for char in decoded)
                or urlsplit(value).netloc or urlsplit(value).scheme):
            return '/status'
        return '/status' if value == '/' else value

    def sign_in_url(request: Request) -> str:
        """Keep deep links; a form returns to the console page it was sent from."""
        path = return_path(request)
        return '/sign-in' + ('?next=' + quote(path, safe='') if path != '/status' else '')

    def return_path(request: Request) -> str:
        """Where a sign-in returns to: this page, or for a form the page it came from."""
        path = request.url.path + ('?' + request.url.query if request.url.query else '')
        if request.method != 'GET':
            current = urlsplit(request.headers.get('referer', ''))
            path = current.path + ('?' + current.query if current.query else '') if current.netloc == request.url.netloc else '/'
        parsed = urlsplit(path)
        query = [(name, value) for name, value in parse_qsl(parsed.query) if name != 'part']
        return sign_in_next(parsed.path + ('?' + urlencode(query) if query else ''))

    async def sign_in_page(request: Request) -> Response:
        """Render the sign-in form without retaining its response in caches.

        When the console signs in through its issuer, this address sends the browser there instead, and says
        why a sign-in came back without one (`auth_error`).
        """
        if await console_auth.configured():
            if elsewhere := await console_address(request):
                return go(elsewhere)
            wanted = sign_in_next(request.query_params.get('next', '/status'))
            restart = '/auth/login?' + urlencode({'return_to': wanted})
            if 'auth_error' not in request.query_params:
                return go(restart)
            why = AUTH_ERRORS.get(request.query_params['auth_error'], AUTH_ERRORS['sign_in_failed'])
            return issuer_view(request, "sign_in.html", status=401, why=why, sso_restart=restart)
        answer = issuer_view(request, "sign_in.html", back="back" in request.query_params, next=sign_in_next(request.query_params['next']) if 'next' in request.query_params else '')
        return answer

    async def sign_in(request: Request) -> Response:
        """Validate the browser form and request a session from the control node account authority."""
        if not ours(request):
            return Response("This form was not sent from weightroom's own page.", status_code=403)
        if await console_auth.configured():  # the issuer signs people in; its own form is the fallback there
            form = await typed(request)
            return go('/auth/login?' + urlencode({'return_to': sign_in_next(form.get('next', '/status'))}))
        form = await typed(request)
        name, password = form.get("name", "").strip(), form.get("password", "")
        again = lambda why, status=401, **more: issuer_view(request, "sign_in.html", name=name, password=password, why=why, next=sign_in_next(form['next']) if form.get('next') else '', status=status, **more)  # noqa: E731
        if form.get("new_password", "") != form.get("new_again", ""):
            return again("The two new passwords are not the same.", wants="password")
        asked = {"name": name, "password": password}
        asked |= {field: form[field].strip() for field in ("code", "new_password") if form.get(field)}
        try:
            # Turnstile checks it, from the accounts on this machine. weightroom only says where the person is, for the log.
            from_where = {"x-loadcoach-from": browser_address(request),
                          'x-loadcoach-agent': request.headers.get('user-agent', '')[:300],
                          'x-loadcoach-proxy-seen':'1' if request.headers.get('x-forwarded-for') else '0'}
            answer = await ask("POST", "/loadcoach/sign-in", settings.key, json=asked, headers=from_where)
        except ServiceUnavailable:
            suite_log.emit('sign_in.unavailable', 'sign-in unavailable; administrator: systemctl --user start turnstile', 'warning', stderr=True)
            return again("Sign-in is unavailable right now. Try again in a minute, or tell your administrator.")
        told = answer.json()
        if answer.status_code == 201:
            destination = sign_in_next(form.get('next', '/'))
            if form.get('next', '/') in ('', '/'):
                wanted = told.get('choices', {}).get('start_page', '/status')
                if wanted in ('/status', '/chat', '/requests') and platform().path_enabled(wanted):
                    destination = wanted
            return welcome(told["key"], datetime.fromisoformat(told["ends"]).timestamp() - time.time(), destination)
        why = told.get("error", {})
        if answer.status_code == 429:
            response = again(why.get('message','Too many sign-in failures. Try again later.'),status=429)
            response.headers['Retry-After'] = answer.headers.get('retry-after','60')
            return response
        if why.get("code") == "password_change":
            return again(why["message"], wants="password", minimum=why.get('password_min_length',8))
        if why.get("code") in ("second_step_setup", "code_required", "code_wrong"):
            return again(why["message"], wants="code", secret=why.get("secret"), uri=why.get("uri"), new_password=form.get("new_password", ""))
        return again(why.get("message", f"The sign-in service returned status {answer.status_code}."))

    async def sign_out(request: Request) -> Response:
        """Revoke the browser's session key and clear its authentication cookies.

        Signed in through the issuer, the console session ends and the browser goes on to the issuer,
        which ends the shared sign-in and the console's tokens with it, and comes back here.
        """
        shared = await console_auth.configured()
        if shared is not None:
            where = await console_auth.sign_out(request, shared.console + '/') if ours(request) else None
            answer = go(where or '/sign-in')
            answer.delete_cookie(console_auth_module.SESSION_COOKIE, path='/', secure=True, httponly=True)
            answer.delete_cookie(COOKIE)
            answer.delete_cookie(LEGACY_COOKIE)
            return answer
        cookie = request.cookies.get(COOKIE, request.cookies.get(LEGACY_COOKIE, ""))
        if ours(request) and cookie:
            try:
                await ask("POST", "/loadcoach/sign-out", cookie)  # so the key stops working, not only the cookie
            except ServiceUnavailable:
                pass
        answer = go("/sign-in")
        answer.delete_cookie(COOKIE)
        answer.delete_cookie(LEGACY_COOKIE)
        return answer

    # ---- the pages --------------------------------------------------------------------------

    async def landing(request: Request, person: Person) -> Response:
        """Keep existing root bookmarks pointing at the Status landing page."""
        return go('/status' + ('?' + request.url.query if request.url.query else ''))

    async def status_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/status`: what the compute nodes are doing now, as the caller may see it, for the React Status page.

        `live` says whether live status answered. `processing` and `queued` are the request rows (`id`, `model`,
        `machine`, `user`, `caller`, `seconds`, `description`; a batch has `batch` and `href`; `stop` is `logged` or
        `unlogged` when the caller may stop it, with `stop_handle` for an unlogged one). `running` and `waiting` count
        every request (others' too; null without live status), `partial` says a node did not answer, `counts` are the
        arrivals in the last 5, 15 and 60 minutes (`count_scope` `mine` or `all`) and `others` counts others' private
        requests. Each node has `label`, `live`, its work counts, `cards`, `loaded` models (with `work`, `locked` and,
        for `manage-models`, `href`), `ram` (fresh host RAM or null), `system_memory`, `lock` and `draining`. `draining`
        at the top is the single node's reason, time and requester. `may` names the controls the caller has.
        """
        now = None
        told: dict[str, Any] = {}
        poll_seconds = 10
        try:
            inventory = await ask("GET", "/turnstile/machines", person.key)
            if inventory.status_code == 200:
                told = inventory.json()
                poll_seconds = told.get("poll_seconds", 10)
        except ServiceUnavailable:
            pass
        # Never wait for a node already known to be unavailable. Live status stays
        # caller-scoped; shared monitoring data is used only for availability.
        available = [node for node in told.get("machines", []) if node.get("state") == "ready" and node.get("status_live")]
        missing = person.me.get("unavailable_machines", [])
        if available or not told.get("machines") or any(node["name"] not in missing for node in told["machines"]):
            try:
                answer = await ask("GET", "/loadcoach/status", person.key)
                if answer.status_code == 200:
                    now = answer.json()
                    now["active_batches"] = current_batch_jobs(now, person, benchmarks.state.worker, benchmarks.state.store)
            except ServiceUnavailable:
                pass
        nodes = status_nodes(told, poll_seconds, now)
        from weightroom.status_workspace import present

        summary = None
        try:
            counts = await ask("GET", "/loadcoach/requests/counts", person.key)
            if counts.status_code == 200:
                summary = counts.json()
        except ServiceUnavailable:
            pass
        workspace = present(now, nodes, summary)

        def row(item: dict[str, Any]) -> dict[str, Any]:
            """One request lane row, with the stop the caller may use."""
            stop = None
            if not item.get("batch") and now:
                if item.get("id") and (item.get("user") == person.name or "stop" in person.can):
                    stop = "logged"
                elif item.get("stop_handle") and item.get("may_stop"):
                    stop = "unlogged"
            kept = ("id", "batch", "href", "description", "model", "priority", "machine", "user", "caller", "seconds")
            return {**{key: item.get(key) for key in kept}, "machine_label": display.node_label(item.get("machine") or ""),
                    "stop": stop, "stop_handle": item.get("stop_handle") if stop == "unlogged" else None}

        def node_view(node: dict[str, Any]) -> dict[str, Any]:
            """One node's capacity, loaded models and lock, as the page draws them."""
            live = node.get("state") == "ready" and bool(node.get("status_live"))
            recent = node.get("telemetry_age") is not None and node["telemetry_age"] <= poll_seconds * 3
            ram = (node.get("telemetry") or {}).get("memory") if recent else None
            loaded = [{"model": model["model"], "state": model.get("state"), "cards": model.get("cards", []), "mib": model.get("mib"),
                       "rss_mib": model.get("rss_mib"), "work": model.get("work"), "locked": bool(model.get("locked")),
                       "href": model_address(model["model"]) if now and "manage-models" in person.can else None}
                      for model in node.get("loaded", [])]
            return {"name": node["name"], "label": display.node_label(node["name"]), "hostname": node.get("hostname"), "live": live,
                    "running": node.get("running") if live else None, "waiting": node.get("waiting") if live else None,
                    "cards": node.get("cards", []) if live else [], "loaded": loaded if live else [],
                    "ram": {"total": ram["total"], "used": ram["used"]} if ram and ram.get("total") else None,
                    "system_memory": node.get("system_memory"), "lock": node.get("lock") if live else None,
                    "draining": bool(live and (node.get("draining") or (len(nodes) == 1 and now and now.get("draining"))))}

        draining = (now or {}).get("draining") if len(nodes) == 1 else None
        others = sum((now or {}).get("others_" + key) or 0 for key in ("running", "waiting", "hosted"))
        return JSONResponse({
            "live": now is not None, "nodes": [node_view(node) for node in nodes],
            "processing": [row(item) for item in workspace["processing"]], "queued": [row(item) for item in workspace["queued"]],
            "running": workspace["running"], "waiting": workspace["waiting"], "partial": workspace["partial"],
            "counts": workspace["counts"], "count_scope": workspace["count_scope"], "others": others,
            "draining": {"since": (lambda seen: seen.isoformat() if seen else None)(display.moment(draining.get("since"))), "by": draining.get("by"), "why": draining.get("why"),
                         "busy": (now or {}).get("busy")} if draining else None,
            "may": {"drain": "drain" in person.can, "clear": "clear-line" in person.can, "unload": "unload" in person.can},
        }, headers={"cache-control": "no-store"})

    apps_watch = suite_apps.Watch()
    app_entries, app_problems = suite_apps.catalogue(settings.apps)

    async def apps_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/apps`: the suite's apps and how each answers /health/ready, read-only, for the React Apps page.

        Each row has the catalogue entry (`key`, `title`, `url`, `machine`, `lan_ip`, `address`, `port`, `sensitivity`,
        `note`), its `state` (`ok`, `degraded`, `down` or `unreachable`), `state_for`, `detail`, `version`, `standards`,
        `up_for` and `took_ms`; `counts` are by state and `problems` name the `[apps.NAME]` tables that cannot be used.
        Needs `manage-settings`.
        """
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "You may not see the suite's apps.")
        shown = suite_apps.present(app_entries, await apps_watch.look(app_entries))
        rows = [{"entry": {key: value for key, value in asdict(row["entry"]).items() if key != "health_url"},
                 **{key: row.get(key) for key in ("state", "state_for", "detail", "version", "standards", "up_for", "took_ms")}}
                for row in shown["rows"]]
        return JSONResponse({"rows": rows, "counts": shown["counts"], "total": shown["total"], "problems": app_problems})

    async def app_logs_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/apps/logs`: what one app of the suite printed (`app`, one container's `service` or all, the newest
        `lines` of each, or `before`/`after` seconds around `at`), for the React App logs page. Read-only.

        `apps` are the apps that can be read and `services` the chosen one's containers; `truncated` says older lines were
        left out. `problem` says why there is nothing to read, such as the log helper not being installed. `at` is an ISO
        instant (UTC when it has no offset). Needs `restart-services`, as System logs does.
        """
        from weightroom.request_views import instant

        if 'restart-services' not in person.can:
            return suite_errors.error_response(403, 'forbidden', "Your account needs the restart-services ability to read apps' logs.")
        asked = request.query_params
        problem, moment, before, after, lines = '', None, 60.0, 15.0, 200
        try:
            lines = int(asked.get('lines') or 200)
            before, after = float(asked.get('before') or 60), float(asked.get('after') or 15)
            if not 1 <= lines <= app_logs.MOST_LINES or not all(math.isfinite(value) and value >= 0 for value in (before, after)):
                raise ValueError
            if asked.get('at'):
                stated = datetime.fromisoformat(asked['at'])
                moment = (stated if stated.tzinfo else stated.replace(tzinfo=timezone.utc)).timestamp()
        except (ValueError, OverflowError):
            problem = f'Ask for 1 to {app_logs.MOST_LINES} lines, a date and time, and nonnegative seconds before and after it.'
            moment, before, after, lines = None, 60.0, 15.0, 200
        apps, app, containers, truncated = [], asked.get('app') or '', [], False
        try:
            apps = app_logs.choices((await app_logs.ask({'do': 'list'}))['apps'], app_entries)
            if app and app not in {one['name'] for one in apps}:
                return suite_errors.error_response(404, 'not_found', 'Choose one of the apps listed.')
            app = app or (apps[0]['name'] if apps else '')
            if app and not problem:
                window = {} if moment is None else {'since': max(0, moment - before), 'until': moment + after}
                told = await app_logs.ask({'do': 'read', 'app': app, 'lines': lines, **window})
                containers, truncated = told['containers'], told['truncated']
        except app_logs.Unavailable as why:
            problem = str(why)
        services = sorted({one['service'] for one in containers})
        service = asked.get('service') or ''
        chosen = [one for one in containers if not service or one['service'] == service]
        return JSONResponse({
            'apps': apps, 'app': app, 'services': services, 'service': service, 'lines': str(lines),
            'at': instant(moment) if moment is not None else '', 'before': before, 'after': after,
            'truncated': truncated, 'problem': problem, 'journal': await asyncio.to_thread(app_logs.journal, chosen, app),
        }, headers={'Cache-Control': 'no-store'})

    async def carry_on(method: str, path: str, key: str) -> None:
        """Ask LoadCoach for something that may take minutes, without anyone waiting for the answer."""
        try:
            await ask(method, path, key, timeout=None)
        except ServiceUnavailable:
            pass

    async def control(request: Request, person: Person) -> Response:
        """The buttons that steer a selected LoadCoach. That node checks the caller's ability."""
        form = await typed(request)
        do, model, machine = form.get("do", ""), form.get("model", ""), node_named(person, form.get("machine") or first_node(person))
        def node_path(action: str) -> str:
            """Resolve the selected node's status-control API path."""
            return "/turnstile/machines/" + quote(machine, safe="") + "/control/" + action

        if do == "unload":
            # Ask the selected node about locks before starting its potentially long queued unload.
            seen = await ask("GET", node_path("status"), person.key)
            if seen.status_code != 200:
                return go("/status?failed=1&said=" + quote(seen.json().get("error", {}).get("message", f"LoadCoach {machine} is not answering.")))
            locked = [one["model"] for one in seen.json().get("loaded", []) if one.get("locked")] if seen.status_code == 200 else []
            if locked:
                return go("/status?failed=1&said=" + quote(f"Locked in place: {', '.join(locked)}. Unlock first, then unload."))
            # Unloading waits in line like any request, so that no answer is cut off. That can take
            # minutes, so it is sent on its way and this page does not wait for it.
            task = asyncio.create_task(carry_on("POST", node_path("unload"), person.key))
            slow.add(task)
            task.add_done_callback(slow.discard)
            return go("/status?said=" + quote(f"Asked for every model to be unloaded. It waits its turn in line, so no answer is cut off. LoadCoach: {machine}."))
        if do in ("drain", "open"):
            # Taking no new requests, so that the line empties, or taking them again.
            asked = {"on": False} if do == "open" else {"why": form.get("why", "").strip()}
            answer = await ask("POST", node_path("drain"), person.key, json=asked)
        elif do in ("lock-model", "unlock-model"):
            path = "/turnstile/machines/" + quote(machine, safe="") + "/model-lock"
            answer = await ask("POST", path, person.key, json={"name": model, "on": do == "lock-model"})
        else:
            if do not in ("clear", "unlock"):
                return go("/status?failed=1&said=" + quote("That is not something LoadCoach can be asked to do."))
            answer = await ask("POST", node_path(do), person.key)
        if answer.status_code != 200:
            return go("/status?failed=1&said=" + quote(answer.json().get("error", {}).get("message", "LoadCoach would not do that.")))
        removed, here = answer.json().get("removed", 0), answer.json().get("busy", 0)
        done = {
            "clear": f"Turned away {removed} waiting request{'' if removed == 1 else 's'}. Answers under way carry on. LoadCoach: {machine}.",
            "unlock": "The lock is broken.",
            "lock-model": f"Locked {model} in place. It stays loaded until it is unlocked here. LoadCoach: {machine}.",
            "unlock-model": f"Unlocked {model}. It can be unloaded again. LoadCoach: {machine}.",
            "drain": (f"No new requests are taken. The {here} already here will be finished." if here else "No new requests are taken. Nothing was under way.") + f" LoadCoach: {machine}.",
            "open": f"Requests are taken again. LoadCoach: {machine}.",
        }[do]
        return go("/status?said=" + quote(done))

    async def wake_compute(request: Request, person: Person) -> Response:
        """Send compute the packet that wakes it. For those whose group may, signed in here or at compute."""
        if "front-wake" not in person.can or not settings.wake_mac:
            return go("/status?failed=1&said=" + quote("Your group may not wake compute." if settings.wake_mac else "weightroom has not been told compute's hardware address."))
        wake(settings.wake_mac, settings.wake_address)
        return go("/status?said=" + quote("Asked compute to wake. From sleep it takes about twenty seconds. This page says so when it answers."))

    # ---- one request ------------------------------------------------------------------------

    async def requests_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/requests`: the caller's retained model requests for the React Model requests page.

        The filters are the address's (`q`, `level`, `status`, `node`, `model`, `user`, `ip`, `request_min`/`_max`,
        `date_min`/`_max`, `duration_min`/`_max`; `completed=1` keeps finished requests only), with `limit` and
        `page`. A date without a zone is read in the server's. `observe=1`, or any of `request_id`, `trace_id`,
        `service`, `machine`, `application`, `outcome`, `error_code`, `since`, `until`, adds the trace search and the
        operational metrics. Every recorded instant is an ISO instant in UTC. `export=csv` downloads the page of
        requests; `export=jsonl` and `export=receipt` the trace metadata.
        """
        from weightroom import request_views

        asked = request.query_params
        if asked.get('export') in ('jsonl', 'receipt'):
            params = {key: value for key, value in asked.items() if key != 'export'}
            answer = await ask('GET', '/loadcoach/observations', person.key, params={**params, 'format': asked['export'], 'limit': 1000})
            return Response(answer.content, status_code=answer.status_code, headers={
                'content-type': answer.headers.get('content-type', 'application/json'), 'cache-control': 'no-store',
                'x-content-type-options': 'nosniff'})
        limit, current = controls(asked)
        completed = asked.get('completed') == '1'
        filters = {key: asked[key] for key in REQUEST_FILTER_FIELDS if asked.get(key)}
        sent_filters, filter_error = dict(filters), ''
        try:
            for key in ('date_min', 'date_max'):
                if key in sent_filters:
                    moment = datetime.fromisoformat(sent_filters[key])
                    if moment.tzinfo is None:
                        moment = moment.replace(tzinfo=zone) if zone else moment.astimezone()
                    sent_filters[key] = moment.isoformat()
            parse_request_filters(sent_filters)
        except (ValueError, OverflowError, OSError) as problem:
            filter_error = str(problem)
        found = await api_fetch(person, '/loadcoach/requests', params={
            'limit': limit, 'page': current, 'completed': int(completed), **(sent_filters if not filter_error else {})})
        if isinstance(found, Response):
            return found
        if filter_error:
            found.update(requests=[], total=0, page=1)
        if asked.get('export') == 'csv':
            import csv
            import io

            output = io.StringIO()
            columns = ('id', 'at', 'model', 'user', 'caller', 'node', 'level', 'outcome', 'duration',
                       'compute_total', 'queue_seconds', 'first_output_seconds', 'prompt_tokens', 'answer_tokens', 'cost')
            writer = csv.writer(output)
            writer.writerow(columns)
            for row in found['requests']:
                if 'timestamp' in row:
                    row['at'] = datetime.fromtimestamp(row['timestamp'], zone).isoformat(timespec='seconds')
                writer.writerow([("'" + str(row[key]) if isinstance(row.get(key), str) and row[key].startswith(('=', '+', '-', '@')) else row.get(key)) for key in columns])
            return Response(output.getvalue(), status_code=400 if filter_error else 200, media_type='text/csv',
                            headers={'Content-Disposition': 'attachment; filename="requests.csv"', 'Cache-Control': 'no-store'})
        choices = found.get('choices', {})
        choices['model'] = sorted(set(choices.get('model', [])) | set(person.me.get('models', [])))
        observation, operations = None, None
        wanted = {key: asked[key] for key in ('request_id', 'trace_id', 'service', 'machine', 'application', 'outcome', 'error_code', 'since', 'until') if asked.get(key)}
        if wanted or asked.get('observe') == '1':
            observation = await api_fetch(person, '/loadcoach/observations', params={**wanted, 'limit': 100})
            if isinstance(observation, Response):
                observation = {'spans': [], 'error': 'Observation metadata unavailable or filters invalid. Existing requests remain readable.'}
            operations = await api_fetch(person, '/loadcoach/observation-metrics')
            if isinstance(operations, Response):
                operations = None
            else:
                for source in operations.get('sources') or []:
                    source['received'] = request_views.instant(source.get('received'))
        paging = pagination('/requests', asked, found['total'], limit, found['page'])
        return JSONResponse({
            'total': found['total'], 'page': found['page'], 'pages': paging['pages'], 'limit': limit, 'sizes': paging['sizes'],
            'completed': completed, 'filters': filters, 'filter_error': filter_error, 'choices': choices,
            'timezone': display.configured_timezone(settings.timezone), 'rows': [request_views.ledger_row(row) for row in found['requests']],
            'stats': request_views.listing(found['requests']),
            'accesses': [{**access, 'first_at': request_views.instant(access.get('first_at')), 'last_at': request_views.instant(access.get('last_at'))}
                         for access in found.get('accesses', [])],
            'observation': observation, 'operations': operations,
        }, headers={'Cache-Control': 'no-store'})

    async def request_web_page(request: Request, person: Person) -> Response:
        """A request's own address, `/requests/NUMBER`: the React page, once its record is known to be readable."""
        answer = await ask("GET", f"/loadcoach/requests/{request.path_params['number']}", person.key, params={'summary': '0'})
        if answer.status_code != 200:
            return page(request, "refused.html", person, status=answer.status_code, why=answer.json()["error"]["message"])
        return web_console.index(request)

    async def request_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/requests/NUMBER`: what is on record about one request and, while it runs, what it has been answered so far.

        `summary=1` adds the recent latency and error distribution (the page asks once, not while it polls).
        Every recorded instant is an ISO instant in UTC. `export=metadata` downloads its diagnostic metadata,
        without retained text or tool arguments."""
        from weightroom import request_views

        number = request.path_params["number"]
        facts = await api_fetch(person, f"/loadcoach/requests/{number}", params={'summary': request.query_params.get('summary', '0')})
        if isinstance(facts, Response):
            return facts
        if request.query_params.get('export') == 'metadata':
            return JSONResponse(request_views.metadata(facts), headers={'Content-Disposition': 'attachment; filename="request-metadata.json"',
                                                                       'Cache-Control': 'no-store'})
        so_far, unreadable = {}, ""
        if facts["state"]:  # still under way: look at what has come back so far
            try:
                look = await ask("GET", f"/loadcoach/peek/{number}", person.key)
                if look.status_code == 200:
                    so_far = look.json()["said"]
                elif look.status_code == 403:
                    unreadable = "Reading what someone else's request is being answered needs the ability to read kept text."
                else:
                    unreadable = "Compute is unavailable. Retained records remain readable; live progress is unknown."
            except ServiceUnavailable:
                unreadable = "Compute is unavailable. Retained records remain readable; live progress is unknown."
        feedback: dict[str, Any] = {}
        if request.query_params.get('summary') == '1' or not facts['state']:
            try:
                response = await ask('GET', f'/loadcoach/requests/{number}/feedback', person.key)
                feedback = response.json() if response.status_code == 200 else {'unavailable': True}
            except ServiceUnavailable:
                feedback = {'unavailable': True}
        payload = request_views.request_payload(facts, so_far, unreadable, feedback)
        payload['links'] = {'model': model_address(payload['asked'].get('model') or '') if 'manage-models' in person.can and not payload['asked'].get('hosted') and payload['asked'].get('model') else '',
                            'fingerprints': 'manage-models' in person.can, 'output': 'restart-services' in person.can and bool(spotter)}
        return JSONResponse(payload, headers={'Cache-Control': 'no-store'})

    async def stop_request(request: Request, person: Person) -> Response:
        """Request cancellation of one authorized logged inference request."""
        number = request.path_params["number"]
        answer = await ask("POST", f"/loadcoach/stop/{number}", person.key)
        said = f"Stopped request {number}. The others carry on." if answer.status_code == 200 else answer.json()["error"]["message"]
        back = "/status" if (await typed(request)).get("back") in ("home", "status") else f"/requests/{number}"
        return go(f"{back}?{'failed=1&' if answer.status_code != 200 else ''}said=" + quote(said))

    async def stop_unlogged_request(request: Request, person: Person) -> Response:
        """Cancel an unlogged request using its opaque control handle."""
        form = await typed(request)
        answer = await ask('POST', '/loadcoach/stop-unlogged', person.key, json={'handle': form.get('handle', '')})
        said = 'Stopped the unlogged request. The others carry on.' if answer.is_success else answer.json()['error']['message']
        return go('/status?' + ('failed=1&' if not answer.is_success else '') + 'said=' + quote(said))

    async def feedback_do(request: Request, person: Person) -> Response:
        """Validate and submit feedback for an authorized completed request."""
        number = request.path_params['number']
        form = await typed(request)
        try:
            value = int(form.get('value', ''))
        except ValueError:
            return go(f'/requests/{number}?failed=1&said=Choose+a+feedback+rating.')
        result = await ask('POST', f'/loadcoach/requests/{number}/feedback', person.key,
                           json={'value': value, 'explanation': form.get('explanation', '')})
        message = 'Feedback saved.' if result.status_code == 200 else result.json()['error']['message']
        return go(f'/requests/{number}?{"failed=1&" if result.status_code != 200 else ""}said=' + quote(message))

    def own_account(me: dict[str, Any]) -> dict[str, Any]:
        """The account as My account's pages show it beside each page (At a glance) and on its first page."""
        return {"name": me.get("name", ""), "group": me.get("group", ""), "identity": me.get("identity", ""),
                "second_step": bool(me.get("second_step")), "session_ends": settings_views.instant(me.get("session_ends")),
                "sessions": me.get("sessions", 0), "password_min_length": me.get("password_min_length", 8),
                "api_key_max_days": me.get("api_key_max_days") or 0, "media_bytes": me.get("media_bytes") or None,
                "keys": [{"id": key["id"], "label": key.get("label", ""), "created": settings_views.instant(key.get("created")),
                          "expires": settings_views.instant(key.get("expires"))} for key in me.get("keys", [])]}

    async def account_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/account`: My account's first page. `me` is the account (name, group, authenticator, this
        sign-in's end, its keys and policy limits, stored media); `sessions` its browser sign-ins (`sessions_error`
        when they cannot be read), `shared_sessions` and `offline_grants` its single sign-on, and with `front-phone`
        `phone_numbers` (verified `numbers`, `pending` ones, whether SMS is `available` and its `sender`)."""
        key = person.key or ""  # a signed-in person always has one
        me = (await ask("GET", "/loadcoach/me", key)).json()
        sessions = await ask("GET", "/loadcoach/sessions", key)
        shared = await ask("GET", "/owg/sso/sessions", key)
        shared_sign_ins = shared.json() if shared.is_success else {}

        def signed_in(row: dict[str, Any]) -> dict[str, Any]:
            """One sign-in with a readable device and its times as instants."""
            return {**row, "device": device_name(row.get("agent", "")),
                    **{key: settings_views.instant(row.get(key)) for key in ("created", "last_seen", "expires") if key in row}}
        phone_numbers = None
        if "front-phone" in person.can:
            reply = await ask("GET", "/loadcoach/phone-numbers", key, timeout=15)
            phone_numbers = reply.json() if reply.is_success else {"numbers": [], "pending": [], "available": False,
                                                                     "reason": "Phone numbers are unavailable. Try again later."}
        return JSONResponse({
            "me": own_account(me),
            "sessions": [signed_in(row) for row in (sessions.json().get("sessions", []) if sessions.is_success else [])],
            "sessions_error": not sessions.is_success,
            "shared_sessions": [signed_in(row) for row in shared_sign_ins.get("sessions", [])],
            "offline_grants": [{**grant, "expires": settings_views.instant(grant.get("expires"))} for grant in shared_sign_ins.get("offline_grants", [])],
            "phone_numbers": phone_numbers,
        }, headers={"cache-control": "private, no-store"})

    async def account_change_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/account` with `do`: `password` (`current_password`, `new_password`; ends the other sign-ins),
        `key-add` (`label`, `days`, 0 for never; answers the new `key` once), `key-remove` (`id`), `session-end` (`id`),
        `sessions-end-others`, `shared-end` (`id`, a shared sign-in or an offline grant), or with `front-phone`
        `phone-send` (`number`), `phone-verify` (`number`, `code`) and `phone-remove` (`id`). Answers `{said}`; a refusal
        carries the account service's own message."""
        key = person.key or ""
        body = await json_body(request)
        if body is None:
            return suite_errors.error_response(400, "bad_request", "Send the change as JSON.")
        do = body.get("do")

        def text(name: str) -> str:
            """A field of the change as text, empty when left out."""
            return str(body.get(name) or "")

        def said(answer: Any, message: str, more: dict[str, Any] | None = None) -> Response:
            """The change's outcome: `{said}`, or the service's refusal in the suite's shape."""
            if not answer.is_success:
                return suite_errors.relayed(answer, "That change could not be made. Try again.")
            return JSONResponse({"said": message, **(more or {})}, headers={"cache-control": "private, no-store"})
        if do == "password":
            answer = await ask("POST", f"/loadcoach/users/{person.name}", key,
                               json={"password": text("new_password"), "current_password": text("current_password")})
            return said(answer, "Password changed. Your other sign-ins have ended.")
        if do == "key-add":
            try:  # 0 asks for a key that never expires, which a policy maximum refuses; none takes the policy's lifetime
                days = None if body.get("days") in (None, "") else int(body["days"])
            except (TypeError, ValueError):
                return suite_errors.error_response(422, "validation_failed", "Choose a valid key lifetime.")
            answer = await ask("POST", f"/loadcoach/users/{person.name}/keys", key, json={"label": text("label").strip()[:60], "days": days})
            return said(answer, "Copy this key now. It is not shown again.", {"key": answer.json().get("key")} if answer.is_success else None)
        if do == "key-remove":
            return said(await ask("DELETE", f"/loadcoach/users/{person.name}/keys/{quote(text('id'), safe='')}", key), "Key removed.")
        if do == "session-end":
            return said(await ask("DELETE", "/loadcoach/sessions/" + quote(text("id"), safe=""), key), "Sign-in ended.")
        if do == "sessions-end-others":
            return said(await ask("POST", "/loadcoach/sessions/end-others", key), "Other sign-ins ended.")
        if do == "shared-end":
            answer = await ask("DELETE", "/owg/sso/sessions/" + quote(text("id"), safe=""), key)
            return said(answer, "Offline access revoked." if answer.is_success and answer.json().get("offline") else "Signed out of every app that sign-in reached.")
        if do in ("phone-send", "phone-verify", "phone-remove"):
            if "front-phone" not in person.can:
                return suite_errors.error_response(403, "forbidden", "Registering phone numbers requires front-phone.")
            action = do.removeprefix("phone-")
            payload = {name: text(name) for name in ("number", "code", "id") if name in body}
            answer = await ask("POST", "/loadcoach/phone-numbers", key, json={"action": action, **payload}, timeout=20)
            return said(answer, {"send": "SMS code sent. Enter it within 10 minutes.", "verify": "Phone number verified. Calls can now use your account.",
                                 "remove": "Phone number removed."}[action])
        return suite_errors.error_response(400, "bad_request", "Unknown account change.")

    async def account_logs_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/account/logs`: this account's own activity (`events`, filtered by `q` and `kind`, `request` or
        `user`, paged by `page` and `limit`) and how much it asked for (`usage` over 1, 7 and `days` days, with the log's
        `keep_days`); `hosted` its hosted answers' spending in the last 24 hours, with `hosted`."""
        asked = request.query_params
        limit, current = controls(asked)
        found = await api_fetch(person, "/loadcoach/account-events", params={"limit": limit, "page": current,
                                "q": asked.get("q", ""), "kind": asked.get("kind", "")})
        if isinstance(found, Response):
            return found
        mine = await api_fetch(person, f"/loadcoach/users/{person.name}", params={"days": asked.get("days", "28")})
        if isinstance(mine, Response):
            return mine
        paging = pagination("/account/logs", asked, found["total"], limit, found["page"])
        return JSONResponse({
            "events": [{**event, "at": settings_views.instant(event.get("at"))} for event in found["events"]],
            "total": found["total"], "page": paging["page"], "pages": paging["pages"], "limit": limit, "sizes": paging["sizes"],
            "usage": mine.get("usage", []), "keep_days": mine.get("keep_days"),
            "hosted": {"spent": person.me.get("hosted_spent", 0), "limit": person.me.get("max_hosted_spend")} if "hosted" in person.can else None,
        }, headers={"cache-control": "private, no-store"})

    # ---- models -----------------------------------------------------------------------------

    def model_address(name: str) -> str:
        """Build a model-management address preserving the selected compute node."""
        return "/models/" + quote(name, safe="/:")  # a name may hold a slash or a colon, and little else

    def first_node(person: Person | None) -> str:
        """The node a page shows when none is chosen: the first active node the control node lists. Empty when it lists none."""
        return next(iter((person.me if person else {}).get("machines") or []), "")

    def node_named(person: Person | None, name: str) -> str:
        """A node's current name for one an older row or link may still use, such as the old default node's."""
        return (person.me if person else {}).get("aliases", {}).get(name, name)

    async def fetch(request: Request, person: Person, path: str, **more) -> dict | Response:
        """What LoadCoach answers when asked for something a page shows, or the page that says why it would not."""
        answer = await ask("GET", path, person.key, **more)
        if answer.status_code != 200:
            return page(request, "refused.html", person, status=answer.status_code, why=answer.json()["error"]["message"])
        return answer.json()

    API_CODES = {400: "bad_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 409: "conflict",
                 410: "gone", 413: "payload_too_large", 422: "validation_failed", 429: "rate_limited"}

    async def json_body(request: Request) -> dict[str, Any] | None:
        """A React console request's JSON object, or None when it sent something else."""
        try:
            body = json.loads(await request.body() or b'{}')
        except ValueError:
            return None
        return body if isinstance(body, dict) else None

    async def api_fetch(person: Person, path: str, **more: Any) -> dict[str, Any] | Response:
        """`fetch` for the React console's JSON: what LoadCoach answers, or its refusal in the suite's shape (API-003)."""
        answer = await ask("GET", path, person.key, **more)
        if answer.status_code == 200:
            found: dict[str, Any] = answer.json()
            return found
        try:
            message = answer.json()["error"]["message"]
        except (ValueError, KeyError, TypeError):
            message = "The service did not answer as expected; try again."
        if answer.status_code >= 500:
            return suite_errors.error_response(503, "dependency_unavailable", message, {"dependency": "loadcoach"})
        return suite_errors.error_response(answer.status_code, API_CODES.get(answer.status_code, "bad_request"), message)

    def node_model_path(request: Request, path: str) -> str:
        """Build the node-specific path for a model-management operation: the chosen node's, or the first node's."""
        node = request.query_params.get("node", "") or first_node(getattr(request.state, "person", None))
        return ("/turnstile/machines/" + quote(node, safe="") + "/model-api/" + path.removeprefix("/loadcoach/")
                if node else path)

    def node_model_address(request: Request, name: str) -> str:
        """Build the browser URL for a model on the selected compute node."""
        node = request.query_params.get("node", "")
        return model_address(name) + ("?node=" + quote(node, safe="") if node else "")

    def matrix_columns(name: str, model: dict, selected: str, showing: dict, known: dict, nodes: dict,
                       choices: list[dict], typed: dict, trained: int | None) -> list[dict]:
        """One column of the node matrix for each node holding a copy of the model. The selected
        node's column keeps the single-node form's names and ids; another's are prefixed."""
        copies = model.get("locations") or []
        if not any(copy["machine"] == selected for copy in copies):
            copies = [{**model, "machine": selected, "enabled": True}, *copies]
        states = {node["name"]: node.get("state", "unknown") for node in choices}
        llama = model.get("engine", "llama_cpp") == "llama_cpp"
        columns = []
        for index, copy in enumerate(copies):
            machine, here = copy["machine"], copy["machine"] == selected
            facts = nodes.get(machine) or {}
            defaults = known["defaults"] if here else facts.get("defaults") or {}
            cards = known["cards"] if here else facts.get("cards") or []
            settings = showing if here else typed.get(machine) or {key: copy[key] for key in SHOWN_SETTINGS if key in copy}
            local = copy.get("name", name)
            columns.append({"machine": machine, "selected": here, "name": local, "logical": name,
                            "model_id": copy.get("model_id"), "enabled": copy.get("enabled", True),
                            "state": states.get(machine, "unknown"), "showing": settings, "cards": cards, "defaults": defaults if llama else {},
                            "prefix": "" if here else f"n:{machine}:", "idp": "" if here else f"node{index}-",
                            "on": f" on {machine}" if len(copies) > 1 else "",
                            "link": model_address(local) + "?node=" + quote(machine, safe=""),
                            "parallel": parallel_fields({**defaults, **settings.get("flags", {})}, trained) if llama else {},
                            "suggestions": suggested(settings, defaults, cards) if llama else []})
        return columns

    async def model_api(request: Request, person: Person, method: str, path: str, **more):
        """Send a management request to the explicitly selected compute node."""
        source_machine = more.pop("source_machine", "")
        machines = more.pop("machines", None)
        if more.pop("prepare_files", False):
            return await ask("POST", "/turnstile/models/install", person.key, json={
                "name": unquote(path.removeprefix("/loadcoach/models/")),
                **({"machines":machines} if machines is not None else {"machine":request.query_params.get("node") or first_node(person)}),
                "settings": more["json"], "source_machine": source_machine}, timeout=None)
        if method == "POST" and (path.startswith("/loadcoach/models/") or path == "/loadcoach/model-setup"):
            node = request.query_params.get("node") or first_node(person)
            return await ask(method, "/turnstile/machines/" + quote(node, safe="") + "/model-api/" + path.removeprefix("/loadcoach/"), person.key, **more)
        return await ask(method, node_model_path(request, path), person.key, **more)

    async def all_models(request: Request, person: Person) -> dict | Response:
        """One logical model with all verified compute locations, with an old-server fallback."""
        def enabled(known):
            """Filter a returned model inventory through the live platform switches."""
            if isinstance(known, dict):
                known['models'] = [model for model in known.get('models', []) if platform().model_enabled(model)]
            return known
        if request.query_params.get("node"):
            return enabled(await fetch(request, person, node_model_path(request, "/loadcoach/models")))
        answer = await ask("GET", "/turnstile/models", person.key)
        if answer.status_code == 404:
            return enabled(await fetch(request, person, "/loadcoach/models"))
        if answer.status_code != 200:
            return page(request, "refused.html", person, status=answer.status_code, why=answer.json()["error"]["message"])
        return enabled(answer.json())

    async def retry_model_install_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/model-installations/{number}/retry`: replay a saved installation through its normal authenticated
        preflight. Answers `{id}`, the new installation's; a refusal keeps its status. Needs `manage-models`."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Model management is required.')
        answer = await ask('POST', '/turnstile/models/install/' + quote(request.path_params['number'], safe='') + '/retry', person.key or '', json={})
        if not answer.is_success:
            return suite_errors.error_response(answer.status_code if answer.status_code in API_CODES else 422, API_CODES.get(answer.status_code, 'validation_failed'),
                                               answer.json()['error']['message'])
        return JSONResponse({'id': answer.json()['id']})

    def settings_from(form: dict[str, list[str]]) -> dict:
        """Read model settings from the selected compute node's catalogue."""
        selected = form.get("engine", ["llama_cpp"])[-1].strip() or "llama_cpp"
        return engine_for(selected).parse_form(form, read)

    benchmark_inventory: dict[str, Any] = {}

    async def benchmark_context(request: Request, person: Person) -> Response | dict[str, Any]:
        """What a benchmark page shows, from the caller's catalogue and authorised run list: a redirect or refusal,
        or the values `/api/v1/benchmarks/…` shapes into each page."""
        section = 'detail' if 'number' in request.path_params else request.path_params.get("section")
        if section is None:
            target = 'results' if any(key in request.query_params for key in ("run", "model")) else 'runs'
            return go('/benchmarks/' + target + ('?' + str(request.query_params) if request.query_params else ''))
        if section == 'embedders':  # the retired Embedders page: its measurements and runs are Node measurements' Embedders type
            return go('/benchmarks/node-measurements?kind=embedding')
        if section not in {"node-measurements", "results", "runs", "compare", "manage", "detail"}:
            return Response("No such benchmark page.", status_code=404)
        if section == "manage" and "manage-settings" not in person.can:
            return page(request, "refused.html", person, status=403, why="Your account may not manage benchmark settings.")
        found = await fetch(request, person, "/benchmarks")
        if isinstance(found, Response):
            return found
        catalogue = found['catalogue']
        catalogue_warning = ("Compute is not answering. Saved benchmark results remain available, but no new run can be started."
                             if found['compute_unavailable'] else "")
        models = [model for model in catalogue["data"] if model.get("owned_by") == "loadcoach" and platform().model_enabled(model)]  # in LoadCoach's order: by sort order, then by name
        definitions, runs = found['definitions'], found['runs']
        if section == 'manage':
            return dict(section=section, benchmarks=definitions, catalogue_warning=catalogue_warning)
        wanted = next((bench for bench in definitions if bench['id'] == request.query_params.get('benchmark')), {})
        kind = request.query_params.get('kind', 'classifier' if request.query_params.get('family') == 'classifier' else 'llm') if section in ('node-measurements', 'results') else 'llm'
        if kind not in ('llm', 'embedding', 'rerank', 'image', 'audio', 'classifier'):
            kind = 'llm'
        resource_ids = {'context', 'speed', 'load', 'embedding_context', 'embedding_speed', 'embedding_load', 'classifier_speed'}
        embedding_ids = {bench['id'] for bench in definitions if bench.get('embedding')}
        embedding_family = bool(request.query_params.get('family') == 'embedding'
                                or section == 'node-measurements' and wanted.get('embedding'))
        if section == 'node-measurements':
            if 'kind' not in request.query_params and embedding_family:
                kind = 'embedding'
            embedding_family = kind == 'embedding'
            models = [model for model in models if benchmark_model_kind(model) == ('llm' if kind == 'embedding' else kind)]
            if kind in ('image', 'audio', 'rerank'):
                embedding_family = False
                definitions = [bench for bench in definitions if bench['id'] == 'load']
        elif section in ('results', 'compare'):  # text language models only
            embedding_family = False
            models = [model for model in models if benchmark_model_kind(model) == ('classifier' if kind == 'classifier' else 'llm')]
        if section in ('node-measurements', 'results', 'compare'):
            definitions = [bench for bench in definitions if bool(bench.get('classifier')) == (kind == 'classifier') or bench['id'] == 'load' and section in ('node-measurements', 'results')]
            definitions = [bench for bench in definitions if bool(bench.get('embedding')) == bool(embedding_family)]
            models = [model for model in models if bool(model.get('embedding')) == bool(embedding_family)]
        all_kind_definitions = list(definitions)
        if section == 'node-measurements':
            definitions = [bench for bench in definitions if bench['id'] in resource_ids]
        if section == 'results':
            definitions = [bench for bench in definitions if bench['id'] not in resource_ids]
            models = list({model['id']: model for model in models}.values())
        requested = request.query_params.get('benchmark', '')
        if section == 'node-measurements' and requested and kind != 'classifier':
            requested = ('embedding_' if embedding_family else '') + requested.removeprefix('embedding_')
        default = next((bench for bench in definitions if section == 'results' and bench['id'] == 'json_schema'), definitions[0])
        selected = next((bench for bench in definitions if bench["id"] == requested), default)
        resource_benchmarks = [bench for bench in definitions if bench['id'] in resource_ids]
        score_benchmarks = [bench for bench in definitions if bench['id'] not in resource_ids]
        resource_selected = next((bench for bench in resource_benchmarks if bench['id'] == selected['id']),
                                 resource_benchmarks[0] if resource_benchmarks else {})
        measurement = resource_selected.get('id', 'context').removeprefix('embedding_')
        type_benchmarks = {'llm': measurement, 'embedding': 'embedding_' + measurement, 'image': 'load', 'audio': 'load', 'rerank': 'load', 'classifier': 'classifier_speed'}
        latest = latest_results(runs)
        location_latest: dict[Any, Any] = {}
        for run in runs:  # performance evidence is never collapsed across compute locations
            if run['state'] != 'completed' or run.get('retired') or not run.get('location'):
                continue
            key = (run['model'], run['location'], run['benchmark'])
            prior = location_latest.get(key)
            if prior is None or run.get('current_fingerprint') and not prior.get('current_fingerprint'):
                location_latest[key] = run
        inventory = {'machines': list(benchmark_inventory.values())}
        inventory_warning = ''
        if section in ('runs', 'node-measurements', 'results'):
            try:
                answer = await ask('GET', '/turnstile/machines', person.key)
                if answer.is_success:
                    # The monitor's model/loaded lists are not caller-scoped. Only
                    # public node topology is consumed; choices use the catalogue.
                    inventory = {'machines': [{**{key: node[key] for key in
                        ('name', 'state', 'hostname', 'lifecycle', 'accepting_work') if key in node},
                        'cards': [{key: card[key] for key in ('card', 'total') if key in card} for card in node.get('cards') or []]}
                        for node in answer.json().get('machines', [])]}
                    benchmark_inventory.clear()
                    benchmark_inventory.update({node['name']: node for node in inventory['machines']})
                else:
                    inventory_warning = 'Node inventory could not be refreshed. Showing last known nodes and saved evidence.'
            except (ServiceUnavailable, httpx.HTTPError):
                inventory_warning = 'Node inventory could not be refreshed. Showing last known nodes and saved evidence.'
        visible_models = {model['id'] for model in models}
        colours = {}
        for bench in definitions:
            values = [item[bench['id']]['score'] for model, item in latest.items()
                      if model in visible_models and bench['id'] in item and item[bench['id']]['score'] is not None]
            for model, item in latest.items():
                run = item.get(bench['id'])
                if model in visible_models and run and run['score'] is not None:
                    fraction = (run['score'] - min(values)) / (max(values) - min(values)) if max(values) != min(values) else .5
                    if bench.get('green') == 'low':
                        fraction = 1 - fraction
                    colours[(model, bench['id'])] = round(fraction * 100)  # 0 the worst here, 100 the best
        picks = set(request.query_params.getlist('model'))
        chosen = [model for model in models if model['id'] in picks]
        detail = None
        regression, regression_error = None, ''
        number = request.path_params.get('number')
        if section == 'results' and request.query_params.get('run'):
            return go('/benchmarks/run/' + quote(request.query_params['run'], safe=''))
        if number:
            detail = await fetch(request, person, '/benchmarks/' + quote(number, safe=''))
            if isinstance(detail, Response):
                return detail
            recorded = next((run for run in runs if run['id'] == number), {})
            detail.update({key: recorded[key] for key in ('current_fingerprint', 'rerun') if key in recorded})
            if request.query_params.get('baseline'):
                compared = await ask('GET', '/benchmarks/regressions', person.key,
                                     params={'run':number, 'baseline':request.query_params['baseline']})
                if compared.is_success:
                    regression = compared.json()
                else:
                    regression_error = compared.json().get('error', {}).get('message', 'Comparison unavailable.')
        def identity(run):
            """Extract a stable identity for catalogue and retained-evidence matching."""
            return (run.get('model_id') or run['model'], run['fingerprint'], run['environment'].get('engine_hash'), run['environment'].get('machine_hash'))
        history, identities = [], set()
        media_models = {model['id'] for model in catalogue['data'] if benchmark_model_kind(model) != 'llm'}
        for run in runs:
            if section == 'compare' and (run['benchmark'] in embedding_ids or run['model'] in media_models):
                continue
            if run['state'] == 'completed' and identity(run) not in identities:
                identities.add(identity(run))
                history.append(run)
        selected_runs = [run for run in history if run['id'] in request.query_params.getlist('run')]
        columns = [{'model': model['id'], 'fingerprint': model.get('fingerprint'), 'environment': {}, 'results': latest.get(model['id'], {})} for model in chosen]
        for run in selected_runs:
            results = {}
            for candidate in runs:
                if candidate['state'] == 'completed' and identity(candidate) == identity(run):
                    results.setdefault(candidate['benchmark'], candidate)
            columns.append({'model': run['model'], 'fingerprint': run['fingerprint'], 'environment': run['environment'], 'results': results})
        comparisons = request.query_params.getlist('bench') if 'selection' in request.query_params else [bench['id'] for bench in definitions]
        comparison_ranks(columns, definitions, latest, comparisons)
        history_filter = request.query_params.get('history_filter', 'all')
        if history_filter not in ('all', 'fingerprints', 'quants', 'retired'):
            history_filter = 'all'
        variants = []
        for model in chosen:
            saved = next((run for run in runs if run.get('model_id') and run['model_id'] == model.get('model_id')
                          and run.get('current_fingerprint')), None)
            variants.append({**model, **({'family': saved.get('family', variant(model['id'])['family']), 'quant': saved.get('quant', variant(model['id'])['quant'])} if saved else variant(model['id']))})
        variants.extend(selected_runs)
        def matches(run):
            """Match retained benchmark evidence to the selected model identity."""
            if history_filter == 'retired':
                return run.get('retired')
            if history_filter == 'all':
                return True
            return any(run.get('family') == model.get('family') and run.get('quant') and model.get('quant') and
                       (run['quant'] != model['quant'] if history_filter == 'quants' else
                        run['quant'] == model['quant'] and run['fingerprint'] != model.get('fingerprint')) for model in variants)
        filtered_history = [run for run in history if matches(run)]
        measurement_models = [model for model in models if bool(model.get('embedding')) == bool(selected.get('embedding'))
                              and (model.get('capabilities', {}).get('native_probes') is not False
                                   or selected['id'] == 'load' and model.get('capabilities', {}).get('load_probes'))
                              and (not model.get('capabilities', {}).get('load_probes') or selected['id'] == 'load')]
        may_run = ('benchmark' in person.can or 'superuser' in person.can) and not found['compute_unavailable']
        lanes = run_lanes(catalogue, inventory, models, selected, runs, location_latest, latest, may_run)
        if section == 'node-measurements':
            lanes = [node for node in lanes if node['service']]
        matrix = measurement_matrix(catalogue, inventory, models, resource_benchmarks, resource_selected, runs, location_latest) if section == 'node-measurements' else None
        queue = sorted((run for run in runs if run['state'] not in ('running', 'completed', 'failed', 'cancelled')),
                       key=lambda run: run['created'])
        active_runs = [run for run in runs if run['state'] == 'running']
        live_runs = []
        for active in active_runs:
            data = await fetch(request, person, '/benchmarks/' + active['id'])
            live_runs.append({'run': active, 'detail': None if isinstance(data, Response) else data})
        live = next((item['detail'] for item in live_runs if item['detail']), None)
        pagination = history_page(runs, request.query_params)
        score_models = [model for model in models if benchmark_model_kind(model) == ('classifier' if kind == 'classifier' else 'llm') and not model.get('embedding')]
        node_order = ('context', 'speed', 'load') if kind != 'classifier' else ('classifier_speed', 'load')
        heatmap_node_benchmarks = [bench for key in node_order if (bench := next((item for item in all_kind_definitions if item['id'] == key), None))] if section == 'results' else []
        heatmap_nodes: list[str] = []
        heatmap_node = ''
        heatmap_node_runs: dict[tuple[str, str], dict[str, Any]] = {}
        heatmap_node_values: dict[tuple[str, str], float | None] = {}
        heatmap_node_colours: dict[tuple[str, str], int] = {}
        if section == 'results':
            node_names: dict[str, None] = {}
            for machine in inventory.get('machines', []):
                node_names.setdefault(machine['name'], None)
            for name in sorted(set(catalogue.get('available_machines', [])) | set(catalogue.get('unavailable_machines', []))):
                node_names.setdefault(name, None)
            for model in score_models:
                for place in model.get('locations') or []:
                    node_names.setdefault(place['machine'], None)
            node_bench_ids = {bench['id'] for bench in heatmap_node_benchmarks}
            for run in runs:
                if run['state'] == 'completed' and not run.get('retired') and run['benchmark'] in node_bench_ids and run['model'] in visible_models and run.get('location'):
                    node_names.setdefault(run['location'], None)
            if not node_names and score_models:
                node_names[LEGACY] = None
            heatmap_nodes = list(node_names)
            asked_node = request.query_params.get('node', '')
            heatmap_node = asked_node if asked_node in heatmap_nodes else (heatmap_nodes[0] if heatmap_nodes else '')
            legacy_node_latest = latest_results([run for run in runs if not run.get('location')])
            metric_for = {'context': 'max_context_tokens', 'speed': 'generation_tokens_per_second',
                          'load': 'load_seconds', 'classifier_speed': 'decisions_per_second'}
            for bench in heatmap_node_benchmarks:
                metric = metric_for[bench['id']]
                values_here: list[float] = []
                for model in score_models:
                    saved = location_latest.get((model['id'], heatmap_node, bench['id'])) if heatmap_node else None
                    if not model.get('locations') and heatmap_node == LEGACY:
                        saved = saved or legacy_node_latest.get(model['id'], {}).get(bench['id'])
                    if saved:
                        heatmap_node_runs[(model['id'], bench['id'])] = saved
                        raw = (saved.get('metrics') or {}).get(metric)
                        val = float(raw) if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(raw) else None
                        heatmap_node_values[(model['id'], bench['id'])] = val
                        if val is not None:
                            values_here.append(val)
                if values_here:
                    lo, hi = min(values_here), max(values_here)
                    for model in score_models:
                        val = heatmap_node_values.get((model['id'], bench['id']))
                        if val is not None:
                            fraction = (val - lo) / (hi - lo) if hi != lo else .5
                            if bench['id'] == 'load':
                                fraction = 1 - fraction
                            heatmap_node_colours[(model['id'], bench['id'])] = round(fraction * 100)
        return dict(
                    section=section, benchmarks=definitions, benchmark=selected, models=models, selected_models=chosen,
                    comparisons=comparisons, columns=columns, history=filtered_history, history_filter=history_filter,
                    selected_runs=selected_runs, detail=detail, queue=queue, pagination=pagination,
                    briefing=run_briefing(detail, next((bench for bench in definitions if bench['id'] == detail['benchmark']), {})) if detail else None,
                    lanes=lanes, run_models=run_model_rows(lanes), live_runs=live_runs, selected_target=(request.query_params.get('pick_model'), request.query_params.get('pick_node')),
                    regression=regression, regression_error=regression_error,
                    latest=latest, measurement_models=measurement_models,
                    results=results_workspace(models, measurement_models, definitions, selected, latest, request.query_params) if section == 'results' else None,
                    resource_benchmarks=resource_benchmarks, score_benchmarks=score_benchmarks,
                    score_models=score_models,
                    heatmap_nodes=heatmap_nodes, heatmap_node=heatmap_node,
                    heatmap_node_benchmarks=heatmap_node_benchmarks, heatmap_node_runs=heatmap_node_runs,
                    heatmap_node_values=heatmap_node_values, heatmap_node_colours=heatmap_node_colours,
                    resource_selected=resource_selected, matrix=matrix, inventory_warning=inventory_warning,
                    colours=colours, runs=runs, paused=found['paused'], live=live,
                    embedding_family=embedding_family, kind=kind, type_benchmarks=type_benchmarks,
                    may_run=may_run, catalogue_warning=catalogue_warning,
                    said=request.query_params.get('said',''), failed='failed' in request.query_params,
                    partial='partial' in request.query_params)

    async def benchmark_web_page(request: Request, person: Person) -> Response:
        """`/benchmarks/runs`, `/benchmarks/run/NUMBER`, `/benchmarks/results`, `/benchmarks/node-measurements` and `/benchmarks/compare`: the React pages (phase 11). An old Results `?run=` link goes to that run's page."""
        if request.url.path == '/benchmarks/results' and request.query_params.get('run'):
            return go('/benchmarks/run/' + quote(request.query_params['run'], safe=''))
        if request.url.path.startswith('/benchmarks/run/'):  # a missing or unreadable run keeps its 404 or 403 page
            context = await benchmark_context(request, person)
            if isinstance(context, Response) and context.status_code >= 400:
                return context
        return await web_page(request, person)

    async def benchmarks_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/benchmarks/results`: the Results briefing for `kind` (`llm` or `classifier`): the complete heatmap of saved
        scores, the focused benchmark (`benchmark`) with its measurements filtered by `q`, `evidence` (`all`, `current`,
        `review`, `gaps`) and ranked against `baseline`, and the findings.
        `GET /api/v1/benchmarks/node-measurements`: one resource benchmark (`benchmark`) for one model type (`kind`) on every
        compute node, with the run workspace: its targets, running work and queue.
        `GET /api/v1/benchmarks/compare`: current models (`model`) and recorded results (`run`, listed by `history_filter`) side by
        side over the chosen benchmarks (`bench`, all unless `selection` is given), with their ranks.
        `GET /api/v1/benchmarks/runs`: every node's running and queued work, the run workspace for `benchmark` (with `pick_model`
        and `pick_node` chosen), the models whose outstanding benchmarks may be queued, and the page `page` of finished runs
        found by `q`, `history_node` and `outcome`, `per_page` (10, 25, 50 or 100) at a time. Instants are UTC.
        `GET /api/v1/benchmarks/manage`: every benchmark definition with its saved settings and recorded values (manage-settings)."""
        from weightroom import benchmark_views

        section = request.path_params['section']
        if section not in ('results', 'node-measurements', 'compare', 'runs', 'manage'):
            return suite_errors.error_response(404, 'not_found', 'No such benchmark page.')
        scoped = Request({**request.scope, 'path_params': {'section': section}}, request.receive)
        context = await benchmark_context(scoped, person)
        if isinstance(context, Response):  # LoadCoach refused or is not answering: the page it would have shown, as JSON
            status = context.status_code if context.status_code >= 400 else 400
            return suite_errors.error_response(status, API_CODES.get(status, 'unavailable'), 'Your account may not manage benchmark settings.'
                                               if section == 'manage' and status == 403 else 'The saved benchmark results are not available.')
        if section == 'manage':
            return JSONResponse(benchmark_views.manage_payload(context), headers={'cache-control': 'no-store'})
        if section == 'compare':
            return JSONResponse(benchmark_views.compare_payload(context), headers={'cache-control': 'no-store'})
        if section == 'runs':
            return JSONResponse(benchmark_views.runs_payload(context, 'stop' in person.can), headers={'cache-control': 'no-store'})
        if section == 'node-measurements':
            kinds = [kind for kind in ('llm', 'rerank', 'embedding', 'image', 'audio', 'classifier') if platform().kind_enabled(kind)]
            return JSONResponse(benchmark_views.measurements_payload(context, kinds, 'stop' in person.can), headers={'cache-control': 'no-store'})
        kinds = [kind for kind in ('llm', 'classifier') if platform().kind_enabled(kind)]
        return JSONResponse(benchmark_views.results_payload(context, kinds), headers={'cache-control': 'no-store'})

    async def benchmark_run_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/benchmarks/run/{number}`: one saved run as its page shows it: the run, its samples and their evidence, the
        briefing built from them, the completed runs of the same benchmark to compare it with, and the case comparison against
        `baseline`. The saved score is never recalculated. Instants are UTC."""
        from weightroom import benchmark_views

        context = await benchmark_context(request, person)
        if isinstance(context, Response):  # LoadCoach refused or is not answering
            status = context.status_code if context.status_code >= 400 else 400
            return suite_errors.error_response(status, API_CODES.get(status, 'unavailable'),
                                               'No such benchmark run.' if status == 404 else 'This benchmark run is not available.')
        return JSONResponse(benchmark_views.run_payload(context), headers={'cache-control': 'no-store'})

    async def benchmark_manage_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/benchmarks/manage` `{"benchmark", "formula", "enabled", "green", "server"}`: saves one benchmark's
        score formula, which end of the heatmap is green, whether it is available and (a quality benchmark) whether its cases
        share one model server. Compute validates the formula and enforces manage-settings; the answer is `said` with every
        definition as `GET` gives them."""
        from weightroom import benchmark_views

        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Your account may not manage benchmark settings.')
        try:
            body = json.loads(await request.body() or b'{}')
            asked = {'benchmark': str(body['benchmark']), 'formula': str(body.get('formula', '')), 'enabled': bool(body.get('enabled')),
                     'green': body.get('green') or None, 'server': body.get('server') or None}
        except (ValueError, KeyError, TypeError, AttributeError):
            return suite_errors.error_response(400, 'bad_request', 'Send {"benchmark", "formula", "enabled", "green", "server"}.')
        answer = await ask('POST', '/benchmarks/definitions', person.key, json=asked)
        if not answer.is_success:
            status = answer.status_code if answer.status_code < 500 else 503
            return suite_errors.error_response(status, API_CODES.get(status, 'unavailable'), answer.json()['error']['message']
                                               if 'json' in answer.headers.get('content-type', '') else 'Compute is not answering; nothing was changed.')
        scoped = Request({**request.scope, 'method': 'GET', 'path_params': {'section': 'manage'}}, request.receive)
        context = await benchmark_context(scoped, person)
        if isinstance(context, Response):
            return suite_errors.error_response(503, 'dependency_unavailable', 'Saved, but the settings could not be read back. Reload the page.')
        return JSONResponse({'said': 'Saved.', **benchmark_views.manage_payload(context)}, headers={'cache-control': 'no-store'})

    async def benchmark_page(request: Request, person: Person) -> Response:
        """Old benchmark addresses: `/benchmarks` (to Runs, or Results for a `run` or `model`) and `/benchmarks/embedders`
        redirect; any other section is not a page."""
        context = await benchmark_context(request, person)
        return context if isinstance(context, Response) else Response("No such benchmark page.", status_code=404)

    async def benchmark_do(request: Request, person: Person) -> Response:
        """Pass forms to compute, which enforces run and definition permissions."""
        section = request.path_params['section']
        form = await typed_lists(request)
        one = lambda name: form.get(name, [''])[-1]
        measurement_setup = section == 'node-measurements' or section == 'control' and one('return_page') == 'node-measurements'

        def run_back(said, flag=''):
            """Return to the selected benchmark setup with its native filters and feedback."""
            query = {'benchmark': one('benchmark'), **({flag: '1'} if flag else {}), 'said': said}
            if measurement_setup:
                query['kind'] = one('kind') if one('kind') in ('llm', 'embedding', 'rerank', 'image', 'audio', 'classifier') else 'llm'
            return go('/benchmarks/' + ('node-measurements' if measurement_setup else 'runs') + '?' + urlencode(query)
                      + ('#measurement-runs' if measurement_setup else ''))

        if section in ('runs', 'node-measurements'):
            if section == 'runs' and one('action') == 'outstanding':
                path, body, back = '/benchmarks/outstanding', {'model': one('model')}, 'runs'
            else:
                targets = []
                try:
                    targets = [json.loads(value) for value in form.get('run-target', [])]
                    if len(targets) > 100 or any(not isinstance(target, dict) or not isinstance(target.get('model'), str)
                        or not target.get('model') or not isinstance(target.get('machine'), str) or not target.get('machine') for target in targets):
                        raise ValueError('Invalid target')
                    if targets and form.get('run-model'):
                        raise ValueError('Mixed target formats')
                except (ValueError, TypeError):
                    return run_back('Choose one to 100 valid model and node targets. No runs were submitted.', 'failed')
                path, body, back = '/benchmarks', {'benchmark': one('benchmark'),
                                                    **({'targets': targets} if targets else {'models': form.get('run-model', [])})}, 'runs'
        elif section == 'control':
            path, body, back = '/benchmarks/control', {'action': one('action'), **({'run': one('run')} if one('run') else {})}, 'runs'
        else:
            return Response('No such benchmark action.', status_code=404)
        answer = await ask('POST', path, person.key, json=body)
        if not answer.is_success:
            if measurement_setup:
                return run_back(answer.json()['error']['message'], 'failed')
            came = urlsplit(request.headers.get('referer', '')).path  # the page the form is on: Start a run is on two of them
            if came.rstrip('/') == '/benchmarks':
                came = '/benchmarks/runs'
            return go((came if came.startswith('/benchmarks') else '/benchmarks/' + back) + '?failed=1&said=' + quote(answer.json()['error']['message']))
        if section == 'runs' and one('action') == 'outstanding':
            result = answer.json()
            said = f"Queued {result['queued']} outstanding benchmark{'s' if result['queued'] != 1 else ''}."
            if result.get('fresh'):
                said += f" {len(result['fresh'])} already current."
            if result.get('active'):
                said += f" {len(result['active'])} already queued or running."
            unavailable = result.get('unavailable') or []
            errors = result.get('errors') or []
            pending = result.get('pending') or []
            if unavailable:
                said += ' Environment unavailable: ' + ', '.join(unavailable) + '.'
            if errors:
                said += ' Could not queue: ' + ', '.join(
                    f"{item['benchmark']} ({item.get('message') or 'compute rejected the request'})" for item in errors) + '.'
            if pending:
                said += f' {len(pending)} task acknowledgements pending; existing task IDs will be checked before retrying.'
            return go('/benchmarks/runs?' + ('partial=1&' if unavailable or errors or pending else '') + 'said=' + quote(said))
        if section in ('runs', 'node-measurements'):
            result = answer.json()
            count = len(result.get('runs', []))
            said = f"Queued {count} run{'s' if count != 1 else ''}."
            if result.get('active'):
                said += f" {len(result['active'])} already queued or running."
            if result.get('pending'):
                said += f" {len(result['pending'])} task acknowledgements pending; existing task IDs will be checked before retrying."
            if result.get('errors'):
                said += ' Could not queue: ' + '; '.join(
                    f"{item['model']} at {item['machine']}: {item['message']}" for item in result['errors']) + '.'
            if result.get('skipped'):
                said += ' Incompatible model type: ' + ', '.join(result['skipped']) + '.'
            flag = 'partial' if result.get('errors') or result.get('pending') or result.get('skipped') else ''
            return run_back(said, flag)
        if measurement_setup:
            return run_back('Saved.')
        return go('/benchmarks/' + back + '?said=' + quote('Saved.'))

    MODEL_KINDS = [('all', 'All models'), ('llm', 'LLM'), ('rerank', 'Reranker'), ('image', 'Image'), ('audio', 'Audio'), ('classifier', 'Classifier')]

    def asked_kind(request: Request) -> str:
        """The `kind` a Models request names: one of MODEL_KINDS, LLM when it names none or another."""
        kind = request.query_params.get('kind', 'llm')
        return kind if kind in dict(MODEL_KINDS) else 'llm'

    async def compute_node_choices(person: Person) -> list[dict]:
        """The compute nodes models can be shown for and added to, each with its state."""
        answer = await ask("GET", "/turnstile/machines", person.key or '')
        return answer.json().get("machines", []) if answer.is_success else []

    def catalogue_rows(known: dict, node: str, request: Request) -> dict[str, Any]:
        """The catalogue as the React Models page shows it: `model_catalogue`'s rows, each with its kind and facts."""
        found = model_catalogue(known, node)
        rows = []
        for row in found['rows']:
            model = row['model']
            kind = 'classifier' if model.get('capabilities', {}).get('classifier') else {'sdcpp': 'image', 'audiocpp': 'audio', 'whispercpp': 'audio'}.get(model.get('engine', ''), 'llm')
            engine = model.get('engine') or 'llama_cpp'
            rows.append({
                'name': model['name'], 'engine': engine, 'vision': bool(model.get('flags', {}).get('mmproj')), 'alone': bool(model.get('alone')),
                'adapters': list(model.get('adapters') or []), 'kind': kind, 'order': model.get('order'), 'fingerprint': model.get('fingerprint') or '',
                'size': model.get('size'), 'href': row['href'] if kind != 'llm' else node_model_address(request, model['name']),
                'family': ('whisper.cpp' if engine == 'whispercpp' else model.get(engine, {}).get('family', 'Unknown')) if kind in ('image', 'audio') else '',
                'decision': model.get('capabilities', {}).get('classifier', ''),
                'contexts': row['contexts'], 'sizes': row['sizes'], 'active': row['active'], 'in_use': row['in_use'], 'search': row['search'],
                'placements': [{key: place[key] for key in ('node', 'state', 'label', 'href', 'disabled')} | {'copy': place['copy']} for place in row['placements']],
            })
        return {'rows': rows, **{key: found[key] for key in ('installations', 'nodes', 'active', 'in_use', 'offline')}}

    async def models_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/models?kind=&node=&install=`: the Models catalogue for the React page. `kind` is one of `all`,
        `llm` (the default), `rerank`, `image`, `audio` or `classifier`; `node` keeps one compute node's own models.
        Each row has its copies (`placements`) on each node, with their state and settings link; `installations` are
        the model installations under way, failed or named by `install`; `measuring` says what Measure memory would
        measure and the runs under way or ended; `adaptor_models` are plugin models (LLM and all). Needs `manage-models`."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Your account may not add, change and remove models.')
        kind, node = asked_kind(request), request.query_params.get('node', '')
        node_choices = await compute_node_choices(person)
        if node and node_choices and node not in {one['name'] for one in node_choices}:
            return suite_errors.error_response(404, 'not_found', 'That compute node is not configured.')
        try:
            known = await all_models(request, person)
        except ServiceUnavailable:
            known = {"models": [], "to_measure": [], "measuring": None}
        if isinstance(known, Response):
            return suite_errors.error_response(known.status_code if known.status_code >= 400 else 502, 'dependency_unavailable', 'The models could not be read. Try again.')
        known['models'] = [one for one in known['models'] if kind == 'all' or benchmark_model_kind(one) == kind]
        kinds = {"sdcpp": "image", "audiocpp": "audio", "whispercpp": "audio"}
        measuring = measure_button([one for one in known['models'] if kinds.get(one.get('engine'), 'llm') == 'llm' and benchmark_model_kind(one) != 'rerank'],
                                   node_measuring(known, node), node)
        wanted_jobs = request.query_params.getlist("install")
        try:
            progress = await ask("GET", "/turnstile/artifacts/distributions", person.key or '')
        except ServiceUnavailable:
            progress = None
        installations = [job for job in progress.json().get("distributions", []) if job.get('kind') == 'model-install' and
                         (job["id"] in wanted_jobs or job.get('state') not in ('complete', 'failed', 'cancelled') or
                          job.get('interrupted') and job.get('can_retry'))] if progress is not None and progress.is_success else []
        catalogue = catalogue_rows(known, node, request)
        for job in installations:  # a finished installation links to its model's settings
            job['href'] = next((place['href'] for row in catalogue['rows'] for place in row['placements']
                                if place['node'] == job.get('machine') and place['copy'].get('name') == job.get('name')),
                               '/models/' + quote(str(job.get('name', '')), safe='') + '?node=' + quote(str(job.get('machine', '')), safe=''))
        return JSONResponse({
            'kind': kind, 'kinds': [{'value': value, 'label': label} for value, label in MODEL_KINDS if platform().kind_enabled(value)],
            'node': node, 'nodes': [{key: one.get(key) for key in ('name', 'state', 'accepting_work', 'lifecycle')} for one in node_choices],
            'catalogue': catalogue, 'installations': installations, 'measuring': measuring,
            'adaptor_models': plugins.models(person.me) if kind in ('all', 'llm') else [],
            'manage_plugins': 'front-manage-plugins' in person.can, 'build': known.get('build') or '',
            'downloads': bool(platform().downloads),
        }, headers={'cache-control': 'no-store'})

    async def models_editor_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/models/editor?add_to=NODE&engine=ID&kind=`: what Add model offers for the chosen nodes: each engine
        (enabled on which nodes), the chosen engine's id (`engine`, the first enabled one when the asked one is not), the
        GPUs it may use (`cards`), the model and projector files on every node (the chosen nodes' own first) and each
        node's model storage (`file_nodes`), so the page can say why Add cannot be used yet. Needs `manage-models`."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Your account may not add, change and remove models.')
        node_choices = await compute_node_choices(person)
        names = [one['name'] for one in node_choices]
        add_nodes = [one for one in request.query_params.getlist('add_to') if one]
        if node_choices and not set(add_nodes) <= set(names):
            return suite_errors.error_response(404, 'not_found', 'That compute node is not configured.')
        async def engines_of(name):
            """One node's engines; a node too old to list them has llama.cpp alone."""
            answer = await ask("GET", "/turnstile/machines/" + quote(name, safe="") + "/engines", person.key or '')
            return answer.json().get("engines", []) if answer.is_success else [
                {"id": "llama_cpp", "label": "llama.cpp", "enabled": True, "schema": engine_for().schema()}] if answer.status_code == 404 else []
        engine_nodes = names or [name for name in [first_node(person)] if name]
        engine_choices: dict[str, dict] = {}
        for name, rows in zip(engine_nodes, await asyncio.gather(*(engines_of(name) for name in engine_nodes))):
            for row in rows:
                if not platform().model_enabled({'engine': row['id']}) or not row.get('schema', {}).get('selectable', True):
                    continue
                merged = engine_choices.setdefault(row["id"], {"id": row["id"], "label": row.get("label", row["id"]), "enabled": False, "nodes": [], "cards": []})
                if row["enabled"]:
                    merged.update(enabled=True)
                    merged["nodes"].append(name)
                if name in (add_nodes or engine_nodes):
                    merged["cards"] += [card for card in row.get("cards", []) if card not in merged["cards"]]
        enabled = [row for row in engine_choices.values() if row['enabled']]
        chosen = next((row for row in enabled if row['id'] == request.query_params.get('engine', 'llama_cpp')), enabled[0] if enabled else None)
        cards = (chosen or {}).get('cards') or [card['card'] for node in node_choices if node['name'] in (add_nodes or names) for card in node.get('cards', [])]
        available = await ask("GET", "/turnstile/models/files", person.key or '')
        file_nodes = available.json().get("nodes", []) if available.is_success else []
        ordered = sorted(file_nodes, key=lambda row: row['name'] not in add_nodes)
        def files_that_are(what: str) -> list[dict]:
            """The usable files of one kind ("model" or "projector"), each with the node it is on."""
            return [{**file, "machine": node["name"]} for node in ordered for file in node.get("files", [])
                    if (file.get("facts", {}).get("what") == what or what == "model" and file.get("facts", {}).get("what") == "classifier" and file["path"].lower().endswith(".gguf"))
                    and file.get('facts', {}).get('kind') != 'conversion source' and not file.get("moving")]
        return JSONResponse({'engines': list(engine_choices.values()), 'engine': chosen['id'] if chosen else '', 'cards': cards,
                             'files': files_that_are('model'), 'projectors': files_that_are('projector'), 'file_nodes': file_nodes},
                            headers={'cache-control': 'no-store'})

    async def measure_on_nodes(person: Person, nodes: dict[str, dict], stop: bool, copies: set[tuple[str, str]] | None = None,
                               merged: bool = True) -> str | None:
        """Start measuring on every node in `nodes` (see node_measuring) with a model to measure, or stop the runs under way.
        `copies` keeps one model's copies. `merged` is false for a control node too old to merge nodes, which knows compute alone.

        Each node measures its own copies, one after another, and gives way to any request.
        Says why nothing could be started, or None when every node that was asked agreed."""
        if stop:
            targets = {name: None for name, one in nodes.items() if one.get("measuring") and not one["measuring"].get("ended")}
        else:
            targets = {name: (models if copies is not None else None) for name, models in measure_plan(nodes, copies).items()}
        if not targets:
            return None if stop else "Every model already has its memory measured at its minimum and maximum context."
        def path(name: str) -> str:
            """Select the local or node-scoped measurement API address."""
            return "/turnstile/machines/" + quote(name, safe="") + "/model-api/model-measure-all" if merged else "/loadcoach/model-measure-all"
        answers = await asyncio.gather(*(ask("POST", path(name), person.key, json={"on": not stop, **({"names": models} if models else {})})
                                         for name, models in targets.items()))
        refused = [f"{name}: {answer.json().get('error', {}).get('message', answer.status_code)}"
                   for name, answer in zip(targets, answers) if not answer.is_success]
        return "; ".join(refused) or None

    async def measure_models_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/models/measure {"do": "start" | "stop", "node"}`: start measuring every model with a copy that has
        no measure, on each node it is on (only `node`'s, when named), or stop the runs under way. Answers `{said}`; a
        node's refusal is a 422 naming it. Needs `manage-models`."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Your account may not add, change and remove models.')
        body = await json_body(request)
        if body is None or body.get('do') not in ('start', 'stop'):
            return suite_errors.error_response(400, 'bad_request', 'Send {"do": "start" | "stop", "node"}.')
        stop, node = body['do'] == 'stop', str(body.get('node') or '')
        known = await all_models(request, person)
        if isinstance(known, Response):
            return suite_errors.error_response(502, 'dependency_unavailable', 'The models could not be read. Try again.')
        refused = await measure_on_nodes(person, node_measuring(known, node), stop, merged=bool(known.get("nodes") or node))
        if refused:
            return suite_errors.error_response(422, 'validation_failed', refused)
        return JSONResponse({'said': "Asked for the measuring to stop." if stop else "Measuring the models that have no measure. The list shows how far it has got."})

    async def model_files_picker(request: Request, person: Person) -> Response:
        """`GET /model-files`: every node's managed model files, through the signed-in session, without browser API keys
        (the Images and Audio studios). A refusal is in the suite's shape, with the node's message."""
        if "manage-models" not in person.can:
            return suite_errors.error_response(403, "forbidden", "Model management is required.")
        answer = await ask("GET", "/turnstile/models/files", person.key)
        if not answer.is_success:
            try:
                message = answer.json()["error"]["message"]
            except (ValueError, KeyError, TypeError):
                message = "The model files could not be read. Try again."
            return suite_errors.error_response(answer.status_code, API_CODES.get(answer.status_code, "dependency_unavailable"), message)
        return Response(answer.content, answer.status_code, media_type="application/json", headers={"cache-control":"no-store"})

    async def fit_scope(request: Request, person: Person) -> tuple[dict[str, Any], str, bool] | Response:
        """The catalogue Dry fit plans from, the node it is for (`?machine=`, else the first) and whether there are several."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not plan model memory.')
        try:
            known = await all_models(request, person)
        except ServiceUnavailable:
            return suite_errors.error_response(503, 'dependency_unavailable', 'The models could not be read. Try again.')
        if isinstance(known, Response):
            return suite_errors.error_response(known.status_code if known.status_code >= 400 else 502, 'dependency_unavailable', 'The models could not be read. Try again.')
        multi_node = bool(known.get("nodes")) or bool(known.get('unavailable_machines'))
        nodes = known.get("nodes") or {first_node(person): {key: known.get(key) for key in ('cards', 'defaults', 'engine_cards', 'devices', 'memory_policy')}}
        nodes = {**nodes, **{name: {} for name in known.get('unavailable_machines', []) if name not in nodes}}
        machine = node_named(person, request.query_params.get("machine") or next(iter(nodes)))
        if machine not in nodes:
            return suite_errors.error_response(404, 'not_found', f"There is no answering compute node named {machine}.")
        return {**known, 'nodes': nodes}, machine, multi_node

    async def fit_roles(person: Person, local: set[str], on: set[str]) -> list[dict[str, Any]]:
        """What each role would pick with exactly the `on` models of this node loaded, by the rule LoadCoach picks with:
        each of the node's models counts as warm if it is on, and one at an outside service stays as LoadCoach said."""
        found = await ask("GET", "/loadcoach/roles", person.key or '')
        roles: list[dict[str, Any]] = found.json()["roles"] if found.status_code == 200 else []
        for role in roles:
            answer = await ask("GET", "/loadcoach/pick", person.key or '', params={"model": role["name"]})
            seen = answer.json()["models"] if answer.status_code == 200 else []  # refused: a role with no model this person may use
            able = [{**one, 'resident': one['name'] in local and one['name'] in on,
                     "warm": one["name"] in on if one["name"] in local else one["warm"],
                     **loaded_factors(role, one['name'] in local and one['name'] in on)} for one in seen if not one["why_not"]]
            for one in able:
                if one['name'] in local and 'estimate' in one:
                    one['estimate'] = completion({'seconds': 0 if one['name'] in on else one['load']},
                        one['estimate']['work'], one['speed'], one['prompt_speed'])
            role["picks"] = {":".join(filter(None, [role["name"], strength])): pick(strength, able) for strength in (None, *STRENGTHS)}
        return [{'name': role['name'], 'order': role.get('order', []), 'picks': role['picks']} for role in roles]

    async def fit_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/dry-fit?machine=`: one compute node's planning data for Dry fit, without loading anything:
        `{nodes, machine, workspace, loadouts, roles}`. `workspace` (weightroom/fit.py) holds each local model's measured
        memory curves, placements and context limits, with what is loaded now selected, and each memory pool's budget;
        `loadouts` the node's saved sets and this account's holds, or `why` they cannot be used now; `roles` whether
        any role exists to preview. Needs `manage-models`."""
        scope = await fit_scope(request, person)
        if isinstance(scope, Response):
            return scope
        known, machine, multi_node = scope
        nodes = list(known['nodes'])
        known = fit_node(known, machine)
        status_path = f"/turnstile/machines/{quote(machine, safe='')}/control/status" if multi_node else "/loadcoach/status"
        now_answer = await ask("GET", status_path, person.key or '')
        available = now_answer.status_code == 200
        now = now_answer.json() if available else {'memory': {}, 'margin': 0, 'system_memory': {}}
        loadout_path = f'/turnstile/machines/{quote(machine, safe="")}/control/loadouts' if multi_node else '/loadcoach/loadouts'
        saved = await ask('GET', loadout_path, person.key or '') if available else None
        loadouts = saved.json() if saved is not None and saved.is_success else {'loadouts': [], 'leases': [], 'why': saved.json().get('error', {}).get('message', 'Matching compute update is required.') if saved is not None else f'Node {machine} is unavailable. Reconnect to save, review or load its sets.'}
        known['cards'] = known.get('cards') or []
        from weightroom.fit import workspace as fit_workspace
        workspace = fit_workspace(known, now, fit_line, fit_cpu_mib)
        workspace.update(machine=machine, api_path=loadout_path, available=available)
        roles = await ask("GET", "/loadcoach/roles", person.key or '')
        return JSONResponse({'nodes': nodes, 'machine': machine, 'workspace': workspace, 'loadouts': loadouts,
                             'roles': roles.status_code == 200 and bool(roles.json().get('roles'))})

    async def fit_roles_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/dry-fit/roles?machine=&on=NAME…`: `{roles: [{name, order, picks}]}`, what each role would pick
        with exactly the `on` models of the node loaded. `picks` maps each way of asking (`chat`, `chat:fast`, …) to
        `[model, why]`, or null when none of the role's models can answer this account. Needs `manage-models`."""
        scope = await fit_scope(request, person)
        if isinstance(scope, Response):
            return scope
        known, machine, _ = scope
        local = {model["name"] for model in fit_node(known, machine)["models"]}
        return JSONResponse({'roles': await fit_roles(person, local, set(request.query_params.getlist("on")))})

    FIT_SAID = {'save': 'Saved selection. Preview it before applying or loading.', 'request': 'All load-out members are ready and held for ten minutes.',
                'renew': 'Renewed this set hold for ten minutes.', 'release': 'Released this set hold.', 'delete': 'Deleted the saved selection.'}

    async def fit_change_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/dry-fit {do, machine, name, …}`: a named load-out on the node `machine` (never another).
        `save` takes `models` ([{model, cards, context | profile}]) and, to replace a saved name, its `version`;
        `preview` (with `undo` for the guarded undo) answers `{review}`, every change and warning with a `token`;
        `apply` and `request` take that `token` and `acknowledge`; `renew` and `release` take a `lease`; `delete` a name.
        Others answer `{said}`. A refusal keeps the node's status and message. Needs `manage-models`."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not plan model memory.')
        body = await json_body(request)
        if body is None:
            return suite_errors.error_response(400, 'bad_request', 'Send a JSON object.')
        machine = node_named(person, str(body.get('machine') or first_node(person)))
        action = str(body.get('do', ''))
        if action not in ('save', 'preview', 'apply', 'request', 'renew', 'release', 'delete'):
            return suite_errors.error_response(400, 'bad_request', 'That load-out action is not available.')
        version = body.get('version')
        if (action == 'save' and not isinstance(body.get('models'), list)) or (version is not None and (type(version) is not int)):
            return suite_errors.error_response(422, 'validation_failed', 'The selection or version is not valid. Review the controls and try again.')
        sent: dict[str, Any] = {'action': action, 'name': str(body.get('name', ''))}
        if action == 'save':
            sent['models'] = body['models']
        if version is not None:
            sent['version'] = version
        if action in ('preview', 'apply', 'request'):
            sent.update(undo=body.get('undo') is True, token=str(body.get('token', '')), acknowledge=body.get('acknowledge') is True)
        if action in ('renew', 'release'):
            sent['lease'] = str(body.get('lease', ''))
        # Always the named node, the primary one included: no fallback can apply another node's set.
        answer = await ask('POST', f'/turnstile/machines/{quote(machine, safe="")}/control/loadouts', person.key or '', json=sent, timeout=None)
        if not answer.is_success:
            message = (answer.json().get('error') or {}).get('message', 'The operation failed.')
            return suite_errors.error_response(answer.status_code if answer.status_code in API_CODES else 422,
                                               API_CODES.get(answer.status_code, 'validation_failed'), message)
        if action == 'preview':
            return JSONResponse({'review': answer.json()})
        if action == 'apply':
            return JSONResponse({'said': 'Restored the reviewed configuration.' if sent['undo'] else 'Applied the complete reviewed configuration.'})
        return JSONResponse({'said': FIT_SAID[action]})

    async def add_model_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/models {"fields": {NAME: value | [values]}, "nodes": [NODE, …], "artifact": {"path", "machine"}}`:
        add a model. `fields` are the engine's form fields (`engine`, `name`, `ctx`, `min_context`, `projector`, …, read
        by the engine's own form parser). With `artifact` the model's files are prepared and verified on each of `nodes`
        first (`202 {said, install: [job id, …]}`); without it the model is added at once on `?node=` (or the first node)
        from `fields.file` (`201 {said, href}`). A refusal is a 422 with the reason. Needs `manage-models`."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Your account may not add, change and remove models.')
        body = await json_body(request)
        if body is None or not isinstance(body.get('fields'), dict):
            return suite_errors.error_response(400, 'bad_request', 'Send {"fields": {…}, "nodes": […], "artifact": {"path", "machine"}}.')
        # A box left unticked (false) or a field not given (null) is left out, as a browser leaves it out of a form.
        form: dict[str, list[str]] = {str(key): [str(one) for one in value] if isinstance(value, list) else ['yes' if value is True else str(value)]
                                      for key, value in body['fields'].items() if value is not None and value is not False}
        artifact = body.get('artifact')
        if artifact is not None:
            if not isinstance(artifact, dict) or not isinstance(artifact.get('path'), str) or not isinstance(artifact.get('machine'), str):
                return suite_errors.error_response(422, 'validation_failed', 'Choose a model file from model storage.')
            form['file'] = [artifact['path']]
        name = form.get("name", [""])[-1].strip()
        try:
            made = settings_from(form)
        except ValueError as problem:
            return suite_errors.error_response(422, 'validation_failed', str(problem))
        if made.get("engine", "llama_cpp") == "llama_cpp":
            made.update(gpus="any", allow_split=True)
        if not name:
            return suite_errors.error_response(422, 'validation_failed', 'Give it a name.')
        if artifact is not None:
            nodes = list(dict.fromkeys(str(node) for node in body.get('nodes') or [] if node))
            if not nodes:
                return suite_errors.error_response(422, 'validation_failed', 'Choose at least one compute node.')
            answer = await ask("POST", "/turnstile/models/install", person.key or '', json={"name": name, "machines": nodes,
                               "settings": made, "auto_hardware": True, "source_machine": artifact['machine']}, timeout=None)
            if answer.status_code != 202:
                return suite_errors.error_response(422, 'validation_failed', answer.json()["error"]["message"])
            where = nodes[0] if len(nodes) == 1 else ", ".join(nodes[:-1]) + " and " + nodes[-1]
            return JSONResponse({'said': f"Preparing model files for {where}. The model is added to each only after its files are verified.",
                                 'install': [job["id"] for job in answer.json()["jobs"]]}, status_code=202)
        # `new`: add only. Without it LoadCoach would replace a model that has this name already.
        answer = await model_api(request, person, "POST", f"/loadcoach/models/{quote(name, safe='/:')}", json=made, params={"new": "1"})
        if answer.status_code != 201:
            return suite_errors.error_response(422, 'validation_failed', answer.json()["error"]["message"])
        return JSONResponse({'said': f"Added {name}. It can be asked for from now on.", 'href': node_model_address(request, name)}, status_code=201)

    async def model_view(request: Request, person: Person, typed_in: dict | None = None, typed_nodes: dict | None = None) -> dict[str, Any] | Response:
        """What a model's Configuration page shows of one model on the chosen node, for `GET /api/v1/models/NAME`: its
        settings on every node that has a copy (one column each), what its file says, the flags its engine knows, its
        presets, memory measuring and retained benchmark evidence. An image or audio model gives its read-only profile.

        `typed_in` and `typed_nodes` hold a loaded preset for this node and the others, shown instead of what is kept."""
        known = await all_models(request, person)
        if isinstance(known, Response):
            return suite_errors.error_response(known.status_code if known.status_code >= 400 else 502, 'dependency_unavailable', 'The model could not be read. Try again.')
        name = request.path_params["name"]
        model = next((one for one in known["models"] if one["name"] == name), None)
        if model is None:
            return suite_errors.error_response(404, 'not_found', f"There is no model named {name}.")
        selected_node = node_named(person, request.query_params.get("node") or first_node(person))
        logical_nodes = known.get("nodes") or {}  # each node's defaults and cards, when the catalogue is the logical one
        if request.query_params.get("node"):
            logical = await ask("GET", "/turnstile/models", person.key)
            if logical.is_success:
                copies = next((row.get("locations", []) for row in logical.json()["models"] if any(
                    loc["machine"] == selected_node and loc.get("model_id") == model.get("model_id")
                    for loc in row.get("locations", []))), [])
                model["locations"] = copies
                logical_nodes = logical.json().get("nodes") or {}
        nodes = await ask("GET", "/turnstile/machines", person.key)
        node_choices = [{"name": one["name"], "state": one.get("state", "unknown")}
                        for one in (nodes.json().get("machines", []) if nodes.is_success else [])]
        file_href = file_address(model["flags"]["model"]) if model.get("size") is not None else ""
        if request.query_params.get("part") == "state":  # the top of the page asking for itself again
            return {"model": model, "build": known.get("build"), "file_href": file_href}
        # Prefer current measurements, retaining saved results when settings have changed.
        scored = await ask("GET", "/benchmarks", person.key)
        benchmarks = scored.json().get("definitions", [])
        classifier = bool(model.get('capabilities', {}).get('classifier'))
        benchmarks = [bench for bench in benchmarks if bench['id'] == 'load' or bool(bench.get('classifier')) == classifier]
        multimedia = model.get("engine") in ("sdcpp", "audiocpp", "whispercpp")
        if multimedia or model.get('flags', {}).get('reranking'):
            benchmarks = [bench for bench in benchmarks if bench['id'] == 'load']
        benchmarks = [bench for bench in benchmarks if bool(bench.get('embedding')) == bool(model['flags'].get('embedding'))]
        local_runs = [{**run, 'model':name} for run in scored.json().get('runs', [])
                      if node_named(person, run.get('location') or LEGACY) == selected_node
                      and (run.get('model_id') == model.get('model_id') if run.get('model_id') and model.get('model_id') else run['model'] == name)]
        results = latest_results(local_runs).get(name, {})
        # The benchmark whose figures are shown first: the first this model has run, or the first there is.
        ids = [bench["id"] for bench in benchmarks]
        chosen = next((one for one in results if one in ids), ids[0] if ids else "")
        scores = {"benchmarks": [{"id": bench["id"], "name": bench["name"], "score_unit": bench.get("score_unit", ""), "kpis": bench.get("kpis", [])}
                                 for bench in benchmarks],
                  "results": results, "chosen": chosen, "unscored": "" if scored.status_code == 200 else scored.json()["error"]["message"]}
        common = {"name": name, "node": selected_node, "model": model, "build": known.get("build"), "file_href": file_href,
                  "scores": scores, "may_manage": "manage-models" in person.can,
                  "offline": list((person.me or {}).get("unavailable_machines") or [])}
        if multimedia:
            profile = model[model['engine']]
            model_profile = ({'family': 'whisper.cpp', 'kind': 'transcription', 'host_ram_mib': 8192, **profile}
                             if model['engine'] == 'whispercpp' else profile)
            global_keys = PROFILE_GLOBALS[model['engine']]
            return {**common, "kind": "multimedia", "profile": model_profile,
                    "global_options": {key: profile[key] for key in global_keys if key in profile},
                    "targets": [one for one in node_choices if one["name"] != selected_node
                                and one["name"] not in {place["machine"] for place in model.get("locations") or []}]}
        # What the form shows: a loaded preset, otherwise what is kept.
        showing = typed_in or {key: model[key] for key in SHOWN_SETTINGS if key in model}
        if 'engine_cards' in known:
            known['cards'] = known['engine_cards'].get(model.get('engine', 'llama_cpp'), known['cards'])
        # What the file says about itself, or why it could not be read. A long value is cut short, as the page shows it.
        read_it = await model_api(request, person, "GET", "/loadcoach/file", params={"path": model["flags"]["model"]})
        told, unread = (read_it.json(), "") if read_it.status_code == 200 else (None, read_it.json()["error"]["message"])
        if told:
            told = {**told, "metadata": {key: shown(value)[:400] for key, value in (told.get("metadata") or {}).items()}}
        # The adapters and projectors there are, to choose from: each with whether its file says it was made for this model's file.
        files = await model_api(request, person, "GET", "/loadcoach/files")
        parts = [
            {"path": one["path"], "what": one["facts"]["what"], "says": one["facts"].get("name") or "", "made_for": one["facts"].get("made_for") or "",
             "fits": model["flags"]["model"] in [fit["path"] for fit in one.get("goes_with", [])]}
            for one in (files.json()["files"] if files.status_code == 200 else [])
            if one.get("facts", {}).get("what") in ("adapter", "projector")
        ]  # fmt: skip
        # Every flag the llama-server on compute knows, in its own words, or why that could not be had.
        listed = await model_api(request, person, "GET", "/loadcoach/flags", params={"engine": model.get("engine", "llama_cpp")})
        every = listed.json() if listed.status_code == 200 else {"flags": [], "ours": [], "why": listed.json().get("error", {}).get("message", "")}
        every["flags"] = usable_model_flags(every["flags"])
        setups = await model_api(request, person, "GET", "/loadcoach/model-setup", params={"name": name})
        setup = setups.json() if setups.status_code == 200 else {"presets": [], "undo": None, "can_undo": False, "why": setups.json().get("error", {}).get("message", "")}
        measure_nodes = node_measuring({"nodes": logical_nodes}) if logical_nodes else node_measuring(known, request.query_params.get("node", ""))
        measure = {"nodes": sorted(measure_plan(measure_nodes, model_copies(model, selected_node))),
                   "busy": any(one["measuring"] and not one["measuring"].get("ended") for one in measure_nodes.values())}
        columns = matrix_columns(name, model, selected_node, showing, known, logical_nodes, node_choices, typed_nodes or {},
                                 (told or {}).get("facts", {}).get("trained_context"))
        schema = engine_for(model).schema()
        return {**common, "kind": "llm", "engine": {"id": schema["id"], "label": schema["label"]}, "columns": columns,
                "targets": [node for node in node_choices if node["name"] not in {column["machine"] for column in columns}],
                "parts": parts, "told": told, "unread": unread, "every": every, "setup": setup, "measure": measure,
                "global_flags": sorted(GLOBAL_FLAGS), "unusable_flags": sorted(UNUSABLE_MODEL_FLAGS), "loaded": typed_in is not None}

    async def model_api_view(request: Request, person: Person) -> Response:
        """`GET /api/v1/models/NAME?node=`: one model's Configuration page (`model_view`); `part=state` gives only the
        model's current state, which the page polls. 404 for a model there is not."""
        found = await model_view(request, person)
        return found if isinstance(found, Response) else JSONResponse(found, headers={"cache-control": "no-store"})

    async def model_web_page(request: Request, person: Person) -> Response:
        """A model's own address, `/models/NAME`: the React Configuration page, once the model is known to be there. With
        no node named it goes to the model's first copy."""
        known = await all_models(request, person)
        if isinstance(known, Response):
            return known
        name = request.path_params["name"]
        model = next((one for one in known["models"] if one["name"] == name), None)
        if model is None:
            return page(request, "refused.html", person, status=404, why=f"There is no model named {name}.")
        selected_node = node_named(person, request.query_params.get("node") or first_node(person))
        if not request.query_params.get("node") and model.get("locations") and model["locations"][0]["machine"] != selected_node:
            location = model["locations"][0]
            return go(model_address(location["name"]) + "?node=" + quote(location["machine"]))
        return web_console.index(request)

    async def preview_nodes(person: Person, form: dict[str, list[str]], name: str, made: dict, others: list[str], here: str) -> tuple[list, dict, str, bool]:
        """Preview the node matrix's other columns, each on its own node: the reviews, what was typed
        for each node, why it could not be done, and whether the shared settings change on any copy
        (then every copy is saved). Shared files are named as each node keeps them."""
        found = await ask("GET", "/turnstile/models", person.key)
        if not found.is_success:
            return [], {}, found.json()["error"]["message"], False
        copies = next((row["locations"] for row in found.json()["models"]
                       if any(copy["machine"] == here and copy["name"] == name for copy in row.get("locations", []))), [])
        kept = lambda copy: comparable(shared_values(model_configuration(copy)))  # noqa: E731
        ours = comparable(shared_values(made))
        reviews, typed, problems, inventory = [], {}, [], None
        drifted = any(kept(copy) != ours for copy in copies)
        for machine in others:
            copy = next((one for one in copies if one["machine"] == machine), None)
            if copy is None:
                problems.append(f"{machine} no longer has a copy of this model.")
                continue
            fields = node_form(form, machine)
            try:
                theirs = settings_from(fields)
            except ValueError as problem:
                problems.append(f"{machine}: {problem}")
                continue
            theirs["order"] = made["order"]
            if fields.get("parallel_controls"):
                defaults = (found.json().get("nodes", {}).get(machine) or {}).get("defaults") or {}
                suppressed = ("no-kv-unified",) if fields.get("parallel_enabled") else PARALLEL_FLAGS
                theirs["flags"].update({flag: None for flag in suppressed if flag in defaults})
            typed[machine] = theirs
            settings = deepcopy(theirs)
            parts = [settings["flags"].get("mmproj"), *(adapter["file"] for adapter in settings.get("adapters", {}).values())]
            if any(parts):
                if inventory is None:
                    listed = await ask("GET", "/turnstile/models/files", person.key)
                    inventory = listed.json().get("nodes", []) if listed.is_success else []
                missing = [path for path in parts if path and translate(path, here, machine, inventory) is None]
                if missing:
                    problems.append(f"{machine} has no copy of {', '.join(missing)}. Copy it there in Files first.")
                    continue
                if settings["flags"].get("mmproj"):
                    settings["flags"]["mmproj"] = translate(settings["flags"]["mmproj"], here, machine, inventory)
                for adapter in settings.get("adapters", {}).values():
                    adapter["file"] = translate(adapter["file"], here, machine, inventory)
            order = settings.pop("order")
            answer = await ask("POST", "/turnstile/machines/" + quote(machine, safe="") + "/model-api/model-setup", person.key,
                               json={"name": copy["name"], "action": "preview",
                                     "configuration": {"settings": settings, "order": 10 if order is None else order}})
            if answer.status_code != 200:
                problems.append(f"{machine}: {answer.json()['error']['message']}")
                continue
            reviews.append({"machine": machine, "name": copy["name"], "review": answer.json()})
        return reviews, typed, " ".join(problems), drifted

    async def apply_setup(request: Request, person: Person, name: str, source: dict) -> dict | str:
        """Check a configuration, preset or undo on the selected node and apply it at once, keeping an undo receipt.
        Returns what LoadCoach found, with a note of its warnings, or why it could not be applied."""
        checked = await model_api(request, person, "POST", "/loadcoach/model-setup", json={"name": name, "action": "preview", **source})
        if checked.status_code != 200:
            return checked.json()["error"]["message"]
        review = checked.json()
        if review["errors"]:
            return " ".join(review["errors"])
        if not review.get("changes"):
            return {**review, "note": "", "unchanged": True}
        answer = await model_api(request, person, "POST", "/loadcoach/model-setup",
                                 json={"name": name, "action": "apply", **source, "token": review["token"], "acknowledge": True})
        if answer.status_code != 200:
            return answer.json()["error"]["message"]
        return {**review, "note": warned(review), "unchanged": False}

    def warned(review: dict) -> str:
        """The warnings of a check, to show after saving."""
        return (" Note: " + " ".join(review["warnings"])) if review.get("warnings") else ""

    async def save_settings(request: Request, person: Person, form: dict[str, list[str]], name: str, made: dict) -> Response:
        """Save the node matrix: the selected node's column, and every other node whose column changed, together.
        A shared setting that changes is saved on every copy."""
        candidate = {"settings": {k: v for k, v in made.items() if k != "order"}, "order": FIRST_PLACE if made["order"] is None else made["order"]}
        others = matrix_nodes(form)
        def done(where: list[str], note: str = "") -> Response:
            """Feedback naming the changed nodes."""
            text = "No changes to save." if not where else "Saved." if where == [here] else "Saved on " + (
                where[0] if len(where) == 1 else ", ".join(where[:-1]) + " and " + where[-1]) + "."
            return model_said(text + note)
        here = request.query_params.get("node") or first_node(person)
        if not others:
            applied = await apply_setup(request, person, name, {"configuration": candidate})
            if isinstance(applied, str):
                return model_refused(applied)
            return done([] if applied["unchanged"] else [here], applied["note"])
        checked = await model_api(request, person, "POST", "/loadcoach/model-setup", json={"name": name, "action": "preview", "configuration": candidate})
        if checked.status_code != 200:
            return model_refused(checked.json()["error"]["message"])
        reviewed, typed_nodes, problem, drifted = await preview_nodes(person, form, name, made, others, here)
        if problem:
            return model_refused(problem)
        reviews = [{"machine": here, "name": name, "review": checked.json()}, *reviewed]
        changed = [one for one in reviews if one["review"].get("changes")]
        if drifted and any(one["machine"] != here for one in changed):  # a shared setting changes, so every copy is saved with it
            changed = reviews
        refused = [f"{one['machine']}: {' '.join(one['review']['errors'])}" for one in reviews if one["review"].get("errors")]
        if refused:
            return model_refused(" ".join(refused))
        note = "".join(warned(one["review"]) for one in changed)
        if not any(one["machine"] != here for one in changed):  # this node alone: turnstile keeps the shared settings in step
            applied = await apply_setup(request, person, name, {"configuration": candidate})
            if isinstance(applied, str):
                return model_refused(applied)
            return done([] if applied["unchanged"] else [here], applied["note"])
        answer = await ask("POST", "/turnstile/models/configure", person.key, timeout=None, json={"acknowledge": True, "changes": [
            {"machine": one["machine"], "name": one["name"], "configuration": one["review"]["candidate"], "token": one["review"]["token"]}
            for one in changed]})
        if answer.status_code != 200:
            return model_refused(answer.json()["error"]["message"])
        return done(answer.json()["applied"], note)

    def model_refused(message: str) -> Response:
        """A change to a model that was not made, and why (422)."""
        return suite_errors.error_response(422, "validation_failed", message)

    def model_said(text: str, href: str = "") -> Response:
        """A change to a model that was made: what to say, and the address to go to when the model is no longer here."""
        return JSONResponse({"said": text, **({"href": href} if href else {})})

    async def model_change_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/models/NAME?node=` with `{"do", "form"}`: change one model on the chosen node. `form` holds the
        Configuration page's fields by their names, each a list of values, as its form would send them; `do` is
        save-settings (the node matrix: this node's fields and other nodes' `n:NODE:` fields), save-preset, load-preset,
        delete-preset, undo, rename (`to`), measure, forget-measure, remove, location-add (`machine`, `transfer`, `device`),
        location-enable or location-disable (`machine`, `model_id`).

        Answers `{said}`, with `href` when the model now lives at another address (renamed, removed or being copied);
        load-preset answers `{said, view}`, the page as the preset fills it in, for Save to apply. A refusal is 422 with
        the reason, 404 for a model there is not."""
        body = await json_body(request)
        if body is None or not isinstance(body.get("form", {}), dict):
            return suite_errors.error_response(400, "bad_request", "Send the change as a JSON object.")
        form = {str(key): [str(one) for one in (value if isinstance(value, list) else [value])]
                for key, value in (body.get("form") or {}).items() if value is not None}
        form["do"] = [str(body.get("do") or "")]
        name = request.path_params["name"]
        where = f"/loadcoach/models/{quote(name, safe='/:')}"
        action = form["do"][-1]
        if action == "location-add":
            known = await all_models(request, person)
            if isinstance(known, Response):
                return model_refused("The model could not be read. Try again.")
            model = next((row for row in known['models'] if row['name'] == name), None)
            if model is None:
                return model_refused("The source model is no longer available.")
            candidate = model_configuration(model)
            destinations = list(dict.fromkeys(one for one in form.get('machine', []) if one))
            move = form.get('transfer', ['copy'])[-1] == 'move'
            if not destinations:
                return model_refused("Choose a node to copy the model to.")
            if move and len(destinations) != 1:
                return model_refused("A move takes the model to one node. Choose one, or copy it instead.")
            # Loading choices belong to the destination. Start with portable defaults.
            engine = candidate.get('engine', 'llama_cpp')
            candidate['gpus'] = 0 if form.get('device', ['gpu'])[-1] == 'cpu' else 'any' if engine == 'llama_cpp' else 1
            candidate.pop('allow_split', None)
            candidate['flags'] = {key: value for key, value in candidate['flags'].items() if key not in ('tensor-split', 'split-mode', 'main-gpu')}
            if engine == 'sdcpp':
                candidate['sdcpp']['split_mode'] = 'single'
                for key in ('layer_weights', 'vram_limit_gib'):  # layer_weights: profiles saved before it was removed
                    candidate['sdcpp'].pop(key, None)
            answer = await ask('POST', '/turnstile/models/install', person.key, json={
                'name': name, 'settings': candidate, 'source_model_id': model.get('model_id'),
                **({'machines': destinations} if len(destinations) > 1 else {'machine': destinations[0]}),
                **({'move': True} if move else {}),
                'generation': generation_settings(engine_for(model).model.effective(model_configuration(model), known.get('defaults') or {})),
                'source_machine': request.query_params.get('node') or (model.get('locations') or [{'machine': first_node(person)}])[0]['machine']}, timeout=None)
            if answer.status_code == 202:
                kind = {'sdcpp':'image','audiocpp':'audio','whispercpp':'audio'}.get(engine,'llm')
                jobs = answer.json().get('jobs') or [answer.json()]
                return model_said(f"{'Moving' if move else 'Copying'} {name}.", '/models?' + urlencode([('kind', kind), *(('install', job['id']) for job in jobs)]))
            return model_refused(answer.json()['error']['message'])
        if action in ("location-enable", "location-disable"):
            machine = form.get("machine", [""])[-1]
            model_id = form.get("model_id", [""])[-1]
            answer = await ask("POST", "/turnstile/models/location", person.key,
                               json={"machine": machine, "model_id": model_id,
                                     "enabled": action == "location-enable"})
            if answer.status_code != 200:
                return model_refused(answer.json()["error"]["message"])
            state = "Enabled" if action == "location-enable" else "Disabled"
            return model_said(f"{state} {name} on {machine}.")
        if action == "delete-preset":
            answer = await model_api(request, person, "POST", "/loadcoach/model-setup",
                                     json={"name": name, "action": "delete-preset", "preset": form.get("preset", [""])[-1]})
            if answer.status_code != 200:
                return model_refused(answer.json()["error"]["message"])
            return model_said("Preset deleted.")
        if action == "load-preset":
            # A preset fills the settings in, adapted to this model's own file, projector and adapters. Save applies it.
            label = form.get("preset", [""])[-1]
            answer = await model_api(request, person, "POST", "/loadcoach/model-setup", json={"name": name, "action": "preview", "preset": label})
            if answer.status_code != 200:
                return model_refused(answer.json()["error"]["message"])
            candidate = answer.json()["candidate"]
            view = await model_view(request, person, typed_in={**candidate["settings"], "order": candidate["order"]})
            if isinstance(view, Response):
                return view
            return JSONResponse({"said": f"Loaded the preset {label}. Save to apply it.", "view": view})
        if action == "undo":
            applied = await apply_setup(request, person, name, {"undo": form.get("undo", [""])[-1]})
            if isinstance(applied, str):
                return model_refused(applied)
            return model_said("Configuration restored." + applied["note"])
        if form.get("do", [""])[-1] == "remove":
            answer = await model_api(request, person, "DELETE", where)
            if answer.status_code != 200:
                return model_refused(answer.json()["error"]["message"])
            left = answer.json()["still_finishing"]
            finishing = f" {left} request{'' if left == 1 else 's'} for it will still be answered, and then it is unloaded." if left else ""
            kind = {'sdcpp': 'image', 'audiocpp': 'audio', 'whispercpp': 'audio'}.get(form.get("engine", [""])[-1], '')
            return model_said(f"Removed {name}.{finishing} Its file is left where it is.",
                              "/models?" + urlencode({**({"kind": kind} if kind else {}), "said": f"Removed {name}.{finishing} Its file is left where it is."}))
        if form.get("do", [""])[-1] == "measure":
            # Every copy of this model, on whichever node, that has no measure at its minimum and maximum context.
            node = request.query_params.get("node") or first_node(person)
            logical = await ask("GET", "/turnstile/models", person.key)
            if logical.is_success:
                catalogue = logical.json()
                row = next((row for row in catalogue["models"] if any(place["machine"] == node and place.get("name") == name
                                                                       for place in row.get("locations", []))), None)
                nodes, merged = node_measuring(catalogue), True
            else:
                catalogue = await all_models(request, person)
                if isinstance(catalogue, Response):
                    return model_refused("The model could not be read. Try again.")
                row = next((row for row in catalogue["models"] if row["name"] == name), None)
                nodes, merged = node_measuring(catalogue, request.query_params.get("node", "")), bool(request.query_params.get("node"))
            if row is None:
                return suite_errors.error_response(404, "not_found", f"There is no model named {name}.")
            refused = await measure_on_nodes(person, nodes, False, model_copies(row, node), merged=merged)
            if refused:
                return model_refused(refused)
            return model_said((
                f"Measuring {name}'s memory at its minimum and maximum context. It gives way as soon as anyone asks for a model; the Models list shows how far it has got."))
        if form.get("do", [""])[-1] == "forget-measure":
            await model_api(request, person, "POST", "/loadcoach/model-forget-measure", json={"name": name})
            return model_said((f"Forgot what {name} measured. The next time it loads it has its cards to itself, and is measured afresh."))
        if form.get("do", [""])[-1] == "rename":
            new = form.get("to", [""])[-1].strip()
            # Every node where the model has this name is renamed together, and what lists it follows, on the control node.
            answer = await ask("POST", "/turnstile/models/rename", person.key, json={"name": name, "to": new})
            if answer.status_code != 200:
                return model_refused(answer.json()["error"]["message"])
            renamed, followed = answer.json(), answer.json()["followed"]
            new, nodes = renamed["name"], renamed["nodes"]
            where = f" on {', '.join(nodes)}" if len(nodes) > 1 else ""
            also = f" {', '.join(followed)} now list{'s' if len(followed) == 1 else ''} it by its new name." if followed else ""
            return model_said(f"Renamed {name} to {new}{where}. Whatever asks for it must use the new name from now on.{also}", node_model_address(request, new))
        try:
            made = settings_from(form)
        except ValueError as problem:
            return model_refused(str(problem))
        # The sort order is saved with the settings and is not one of them. A box left empty puts it back at what every model starts with.
        order = form.get("order", [""])[-1].strip()
        made["order"] = read(order) if order else None
        if form.get("parallel_controls"):
            known = await all_models(request, person)
            if isinstance(known, Response):
                return model_refused("The model could not be read. Try again.")
            # Disabled controls suppress defaults; enabled controls clear an inherited
            # negative pool flag so it cannot contradict the checkbox's chosen value.
            suppressed = ("no-kv-unified",) if form.get("parallel_enabled") else PARALLEL_FLAGS
            made["flags"].update({flag: None for flag in suppressed if flag in known["defaults"]})
        if action == "save-preset":
            label = form.get("preset", [""])[-1].strip()
            if not label:
                return model_refused("Give the preset a name.")
            candidate = {"settings": {k: v for k, v in made.items() if k != "order"}, "order": FIRST_PLACE if made["order"] is None else made["order"]}
            checked = await model_api(request, person, "POST", "/loadcoach/model-setup", json={"name": name, "action": "preview", "configuration": candidate})
            if checked.status_code == 200 and checked.json()["errors"]:
                return model_refused(" ".join(checked.json()["errors"]))
            answer = checked if checked.status_code != 200 else await model_api(request, person, "POST", "/loadcoach/model-setup", json={
                "name": name, "action": "save-preset", "preset": label, "configuration": candidate, "token": checked.json()["token"],
                "acknowledge": True, "replace": bool(form.get("replace"))})
            if answer.status_code != 200:
                return model_refused(answer.json()["error"]["message"])
            return model_said(f"Saved the preset {label}.")
        if action == "save-settings":
            return await save_settings(request, person, form, name, made)
        answer = await model_api(request, person, "POST", where, json=made)
        if answer.status_code != 200:
            return model_refused(answer.json()["error"]["message"])
        return model_said("Saved.")

    # ---- batches -----------------------------------------------------------------------------

    async def batches_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/batches`: the batches this person may see, for the React Batches page: their own, or everyone's
        for someone who may see all requests.

        `q`, `status` (in_progress, completed, cancelling, cancelled, paused, or errors), `owner` and `sort` (newest,
        oldest, errors, progress) filter them; `limit` and `page` page them. Each row says what this person may do with
        it (`may_cancel`, `may_download`, `may_history`); every instant is an ISO instant in UTC. `export=csv`
        downloads every matching batch instead."""
        found = await api_fetch(person, "/loadcoach/batches")
        if isinstance(found, Response):
            return found
        view = batch_views.workspace(found['batches'], person, request.query_params)
        if request.query_params.get('export') == 'csv':
            return Response(batch_views.export_csv(view['batches']), media_type='text/csv',
                            headers={'content-disposition': 'attachment; filename="batches.csv"', 'cache-control': 'no-store'})
        limit, current = controls(request.query_params)
        total = len(view['batches'])
        current = min(current, max(1, (total + limit - 1) // limit))
        paging = pagination('/batches', request.query_params, total, limit, current)
        return JSONResponse({
            'batches': [batch_views.row(batch, person) for batch in view['batches'][(current - 1) * limit:current * limit]],
            'total': total, 'page': current, 'pages': paging['pages'], 'limit': limit, 'sizes': paging['sizes'],
            'filters': view['batch_filters'], 'owners': view['batch_owners'], 'overview': view['batch_overview'],
            'count': view['batch_count'], 'can_stop': view['batch_can_stop'], 'person': person.name,
        }, headers={'cache-control': 'no-store'})

    async def batch_do(request: Request, person: Person) -> Response:
        """Cancel a batch. What was answered so far is kept, and the rest is not asked."""
        form = await typed(request)
        destination = form.get('return_to', '/batches')
        if urlsplit(destination).path != '/batches' or urlsplit(destination).netloc or urlsplit(destination).scheme:
            destination = '/batches'
        def batch_redirect(message: str, failed: bool = False) -> Response:
            """Retain only supported batch-ledger filters when returning action feedback; a refusal is marked `failed`."""
            query = {key: value for key, value in parse_qsl(urlsplit(destination).query) if key in ('q', 'status', 'owner', 'sort', 'limit', 'page')}
            return go('/batches?' + urlencode({**query, 'said': message, **({'failed': '1'} if failed else {})}))
        if form.get("do") == "cancel-all":
            found = await fetch(request, person, "/loadcoach/batches")
            if isinstance(found, Response):
                return found
            cancelled, failed = 0, 0
            for batch in found['batches']:
                if batch['status'] != 'in_progress' or (batch['user'] != person.name and 'stop' not in person.can):
                    continue
                answer = await ask("POST", batch_cancel_path(batch['id'], batch.get('node')), person.key)
                if answer.status_code == 200:
                    cancelled += 1
                else:
                    failed += 1
            message = f"Stopped {cancelled} {'batch' if cancelled == 1 else 'batches'}. Completed answers are kept."
            if failed:
                return batch_redirect(message + f" Could not stop {failed} batches.", failed=True)
            return batch_redirect(message)
        number = form.get("batch", "")
        answer = await ask("POST", batch_cancel_path(number, form.get("node")), person.key)
        if answer.status_code != 200:
            return batch_redirect(answer.json()["error"]["message"], failed=True)
        return batch_redirect("Cancelled. The answers there were are kept, and the rest is not asked.")

    def batch_cancel_path(number: str, node: str | None) -> str:
        """Cancel a batch where it is kept: an older node's record is named, since only its owner can look it up."""
        return f"/v1/batches/{quote(number, safe='')}/cancel" + ('?' + urlencode({'node': node}) if node else '')

    async def batch_file(request: Request, person: Person) -> Response:
        """A batch's answers, or its errors, as a file to keep: one line for each request."""
        number = request.path_params["number"]
        answer = await ask("GET", f"/v1/files/{quote(number, safe='')}/content", person.key)
        if answer.status_code != 200:
            return page(request, "refused.html", person, status=answer.status_code, why=answer.json()["error"]["message"])
        return Response(answer.content, media_type="application/jsonl", headers={"content-disposition": f'attachment; filename="{number}.jsonl"'})

    # ---- cloud APIs ---------------------------------------------------------------------------

    CLOUD_ACCOUNT_FIELDS = ('index', 'name', 'url', 'provider', 'mark', 'ceiling', 'spent', 'state', 'status', 'percent', 'endpoint_context', 'models', 'key')

    async def cloud_apis_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/cloud-apis`: Cloud APIs for the React page: every account (its endpoint, provider, offered models
        with their prices and image extraction support, rolling 24-hour spending against its limit, and whether a key is
        installed, never the key or where it is kept), with the endpoint, model and spending totals. Needs `manage-hosted`.

        `POST {"do": "add" | "save" | "key" | "models" | "offer" | "remove", "name", …}` changes one account: `add` and
        `save` take `url` and `ceiling` (empty for no limit; a field left out keeps its value), `key` takes `api_key`,
        `models` takes the whole table as `models: [{ours, theirs, in, out, capability}]` (a row without both names is
        dropped; `capability` is text, vision, schema or classifier) and `offer` adds `offer: [service model IDs]` under
        their own names. A refusal is 422 with LoadCoach's reason."""
        if 'manage-hosted' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage cloud APIs.')
        if request.method == 'POST':
            try:
                body = json.loads(await request.body() or b'{}')
            except ValueError:
                body = None
            if not isinstance(body, dict) or not isinstance(body.get('name'), str) or body.get('do') not in ('add', 'save', 'key', 'models', 'offer', 'remove'):
                return suite_errors.error_response(400, 'bad_request', 'Send {"do", "name", …} with do one of add, save, key, models, offer or remove.')
            try:
                said = await cloud_change(person, body)
            except ValueError as problem:
                return suite_errors.error_response(422, 'validation_failed', str(problem))
            except ServiceUnavailable:
                return suite_errors.error_response(503, 'dependency_unavailable', 'The control node is unavailable; nothing was changed.')
            return JSONResponse({'said': said})
        found = await api_fetch(person, '/loadcoach/services')
        if isinstance(found, Response):
            return found
        view = accounts_view(found['services'])
        return JSONResponse({'accounts': [{key: account.get(key) for key in CLOUD_ACCOUNT_FIELDS} for account in view['accounts']],
                             'endpoints': view['endpoint_count'], 'models': view['model_count'], 'spent': view['spent_total']},
                            headers={'cache-control': 'no-store'})

    async def cloud_offers_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/cloud-apis/{name}/models`: the model IDs the service itself lists for this account, to choose from;
        `why` says why there is no list (no key, or the service did not answer with one). Needs `manage-hosted`."""
        if 'manage-hosted' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage cloud APIs.')
        answer = await ask('GET', f"/loadcoach/services/{quote(request.path_params['name'], safe='')}/models", person.key)
        if answer.status_code == 200:
            return JSONResponse({'models': answer.json()['models'], 'why': ''}, headers={'cache-control': 'no-store'})
        if answer.status_code in (403, 404):
            return suite_errors.error_response(answer.status_code, API_CODES[answer.status_code], answer.json()['error']['message'])
        return JSONResponse({'models': [], 'why': answer.json()['error']['message']}, headers={'cache-control': 'no-store'})

    async def cloud_change(person: Person, body: dict[str, Any]) -> str:
        """Make one Cloud APIs change and say what was done; a refusal raises `ValueError` with the reason."""
        def text(field: str) -> str:
            """A field as trimmed text."""
            value = body.get(field, '')
            return str(value).strip() if isinstance(value, str | int | float) and not isinstance(value, bool) else ''
        name, do = text('name'), body['do']
        where = f"/loadcoach/services/{quote(name, safe='')}"
        if do == 'key':
            answer, done = await ask('POST', where + '/key', person.key, json={'key': text('api_key')}), f'API key saved for {name}.'
        elif do == 'remove':
            answer, done = await ask('DELETE', where, person.key), f'Removed {name}. Its models cannot be asked for any more.'
        else:
            # LoadCoach is given a service whole. What this change does not carry is taken from the service as it is.
            known = await ask('GET', '/loadcoach/services', person.key)
            now = next((service for service in known.json().get('services', []) if service['name'] == name), {})
            models, url, ceiling = dict(now.get('models', {})), now.get('url', ''), now.get('ceiling')
            if do in ('add', 'save'):
                if 'url' in body:
                    url = text('url')
                if 'ceiling' in body:
                    ceiling = read(text('ceiling')) if text('ceiling') else None
            if do == 'models':  # the table of its models, as it was sent: a row with a name emptied is a model taken away
                rows = body.get('models')
                if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
                    raise ValueError('Send the models as a list of rows.')
                models = {}
                for row in rows:
                    ours, theirs = str(row.get('ours') or '').strip(), str(row.get('theirs') or '').strip()
                    if not (ours and theirs):
                        continue
                    prices = {way: str(row.get(way) if row.get(way) is not None else '').strip() for way in ('in', 'out')}
                    for field, typed in (('Price in', prices['in']), ('Price out', prices['out'])):
                        price = read(typed) if typed else 0
                        if type(price) not in (int, float) or not (0 <= price < math.inf):
                            raise ValueError(f'{ours}: {field} must be a number of dollars per million tokens, 0 or more, or left empty. You entered {typed}.')
                    models[ours] = {'theirs': theirs} | {way: read(typed) for way, typed in prices.items() if typed}
                    capability = row.get('capability', 'text')
                    if capability == 'classifier':
                        models[ours]['systemone'] = True
                    if capability in ('vision', 'schema'):
                        models[ours]['vision'] = True
                    if capability == 'schema':
                        models[ours]['json_schema'] = True
            if do == 'offer':  # ticked in the service's own list: each is offered under the service's name for it, to be renamed afterwards
                offered = body.get('offer')
                if not isinstance(offered, list):
                    raise ValueError('Send the models to offer as a list.')
                have = [model['theirs'] for model in models.values()]
                models |= {theirs: {'theirs': theirs} for theirs in map(str, offered) if theirs not in have}
            numbers = [ceiling, *(one.get(way) for one in models.values() for way in ('in', 'out'))]
            if any(isinstance(number, float) and not math.isfinite(number) for number in numbers):  # 1e309 reads as infinity
                raise ValueError('Prices and the daily spending limit must be ordinary numbers of dollars.')
            payload = {'url': url, 'models': models} | ({'ceiling': ceiling} if ceiling is not None else {})
            answer = await ask('POST', where, person.key, json=payload, params={'new': '1'} if do == 'add' else None)
            done = f'Added {name}. Install its API key below, then ask it what it has.' if do == 'add' else 'Saved.'
        if not answer.is_success:
            raise ValueError(answer.json()['error']['message'])
        return done

    async def outside_redirect(request: Request, person: Person) -> Response:
        """Keep old bookmarks working while making Cloud APIs the canonical page."""
        query = ("?" + request.url.query) if request.url.query else ""
        return go("/cloud-apis" + query)

    # ---- roles --------------------------------------------------------------------------------

    def asked_as(person: Person, of: list[str] | None = None) -> list[str]:
        """Every way this person can ask for a role: by its name, and by its name with each strength. `of` narrows it to some roles."""
        return [role + strength for role in (of if of is not None else person.me.get("roles", [])) for strength in ("", ":best", ":available", ":fast")]

    ROLE_PRESETS = {"coding": {"code_retrieval": 4, "json_schema": 2, "ifeval": 2, "extraction": 1, "arithmetic": 1},
                    "chat": {"ifeval": 4, "retrieval": 2, "speed": 2}}

    async def roles_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/roles?role=NAME`: Roles for the React studio: every role's name, the chosen one (the first when
        none is named) with its models' weights, loaded-model bonuses, benchmark preferences and their shares, missing
        and stale evidence policies and requirements; what it would pick now for each way of asking (`ROLE`, `:best`,
        `:available`, `:fast`) with every candidate's evidence; the caller's models; the benchmark definitions and
        presets. `publication_warning` says when the evidence snapshot could not be refreshed. Needs `manage-models`.

        `POST {"do": "add" | "save" | "remove", "name", "models": {model: weight}, …}` adds, saves or removes a role. A
        model left out of `models` (or given an empty weight) is taken out of the role; 0 keeps it, paused. `save` may
        carry `loaded_bonus`, `fast_loaded_bonus` and `evidence: {benchmarks, missing, stale, max_age_days, requires:
        {pictures, tools, stays, tokens}}`. A refusal is 422 with the reason."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage roles.')
        key = person.key or ''
        if request.method == 'POST':
            try:
                body = json.loads(await request.body() or b'{}')
            except ValueError:
                body = None
            if not isinstance(body, dict) or not isinstance(body.get('name'), str) or body.get('do') not in ('add', 'save', 'remove'):
                return suite_errors.error_response(400, 'bad_request', 'Send {"do", "name", …} with do one of add, save or remove.')
            try:
                said = await role_change(person, body)
            except ValueError as problem:
                return suite_errors.error_response(422, 'validation_failed', str(problem))
            except ServiceUnavailable:
                return suite_errors.error_response(503, 'dependency_unavailable', 'The control node is unavailable; nothing was changed.')
            return JSONResponse({'said': said})
        published = await ask('POST', '/benchmarks/publish', key)
        found = await api_fetch(person, '/loadcoach/roles')
        if isinstance(found, Response):
            return found
        chosen = request.query_params.get('role', '')
        role = next((one for one in found['roles'] if one['name'] == chosen), found['roles'][0] if found['roles'] else None)
        picks: dict[str, Any] = {}
        if role:
            role['benchmark_shares'] = benchmark_shares(role.get('benchmarks', {}))
            for asked in asked_as(person, [role['name']]):
                answer = await ask('GET', '/loadcoach/pick', key, params={'model': asked})
                picks[asked] = answer.json() if answer.status_code == 200 else {'picked': None, 'because': answer.json()['error']['message'], 'models': []}
        summaries = {definition['id']: definition['summary'] for definition in benchmarks.state.store.definitions()}
        return JSONResponse({
            'roles': [one['name'] for one in found['roles']], 'role': role, 'picks': picks, 'models': person.me.get('models', []),
            'benchmarks': [{**one, 'summary': summaries.get(one['id'], '')} for one in found.get('benchmarks', [])], 'presets': ROLE_PRESETS,
            'publication_warning': '' if published.is_success else 'Evidence could not be refreshed. LoadCoach keeps the last accepted snapshot.',
        }, headers={'cache-control': 'no-store'})

    async def role_change(person: Person, body: dict[str, Any]) -> str:
        """Add, save or remove one role and say what was done; a refusal raises `ValueError` with the reason."""
        name, key = body['name'].strip(), person.key or ''
        where = f"/loadcoach/roles/{quote(name, safe='')}"
        if body['do'] == 'remove':
            answer, done = await ask('DELETE', where, key), f'Removed the role {name}.'
        else:
            def number(value: Any) -> Any:
                """A typed number read as the form reads it; anything else is passed on for the check to refuse."""
                return read(str(value).strip()) if isinstance(value, str | int | float) and not isinstance(value, bool) else value  # type: ignore[no-untyped-call]
            weights = body.get('models')
            if not isinstance(weights, dict):
                raise ValueError('Send the role\'s models as {"model": weight}.')
            models = {str(model): number(weight) for model, weight in weights.items() if model and str(weight).strip()}
            check_weights(models)
            payload: dict[str, Any] = {'models': models}
            for bonus in ('loaded_bonus', 'fast_loaded_bonus'):
                if bonus in body:
                    payload[bonus] = number(body[bonus])
            check_loaded_bonuses(payload)
            evidence = body.get('evidence')
            if isinstance(evidence, dict):
                asked = evidence.get('benchmarks') or {}
                if not isinstance(asked, dict):
                    raise ValueError('Send benchmark preferences as {"benchmark": weight}.')
                chosen = {str(benchmark): number(weight) for benchmark, weight in asked.items() if benchmark and str(weight).strip()}
                chosen = {benchmark: weight for benchmark, weight in chosen.items() if weight != 0}
                check_weights(chosen)
                requires = evidence.get('requires') or {}
                payload.update(benchmarks=chosen, missing=evidence.get('missing', 'manual'), stale=evidence.get('stale', 'warn'),
                               max_age_days=number(evidence.get('max_age_days', 0)),
                               requires={'pictures': bool(requires.get('pictures')), 'tools': bool(requires.get('tools')), 'stays': bool(requires.get('stays')),
                                         'tokens': number(requires.get('tokens', 0))})
            answer, done = await ask('POST', where, key, json=payload, params={'new': '1'} if body['do'] == 'add' else None), 'Saved.'
        if not answer.is_success:
            raise ValueError(answer.json()['error']['message'])
        return done

    # ---- backup and recovery ---------------------------------------------------------------

    def front_recovery_stores() -> list[RecoveryStore]:
        """Enumerate the configured stores the control node keeps, for paired recovery sets."""
        stores = []
        for bound in database_registry.bound_stores():
            if not bound.bindings:
                continue
            archive = ""
            if bound.database.path is not None and bound.database.path.parent.resolve() == data.resolve():
                archive = f"data/{bound.database.path.name}"
            bindings = bound.bindings
            if 'weightroom.accounts' in bindings and settings.toollocker_runs_on_front:
                bindings = (*bindings, 'toollocker.identity')
            stores.append(RecoveryStore(f"weightroom.{bound.name}", bound.database, bindings, archive))
        return stores

    def front_backup_context() -> tuple[Path, list, list[dict], list[dict], list[RecoveryStore]]:
        """Assemble control node backup inputs, exclusions and service ownership."""
        stores = front_recovery_stores()
        paths = [store.database.path for store in stores if store.database.path is not None]
        files, excluded = front_plan(settings.data, settings.path, settings.plugins_dir, paths)
        rows = [*store_inventory(stores), *backup_inventory(files, excluded)]
        return backup_root(settings.data), files, excluded, rows, stores

    async def backup_nodes(person):
        """Read each node's backup inventory independently, without waking it."""
        root, _, excluded, inventory, _ = await asyncio.to_thread(front_backup_context)
        result = [{'name': 'front', 'label': 'Control node', 'inventory': inventory,
                   'archive_root': str(root), 'excluded': excluded,
                   'backups': backup_manifests(root),
                   'protection': await asyncio.to_thread(encryption_status, root), 'error': ''}]
        async def read(name):
            """Read one node's backup inventory while preserving its unavailable state."""
            try:
                answer = await ask('GET', '/turnstile/machines/' + quote(name, safe='') + '/databases/backups', person.key)
                if answer.is_success:
                    return {'name': name, 'label': name, **answer.json(), 'error': ''}
                why = answer.json().get('error', {}).get('message', 'Backup inventory unavailable.')
            except (MachineOff, httpx.HTTPError, ValueError):
                why = 'Node ' + name + ' is not answering. Its backups remain on that node.'
            return {'name': name, 'label': name, 'inventory': [], 'backups': [], 'archive_root': '',
                    'protection': {'ready': False, 'reason': why}, 'error': why}
        result.extend(await asyncio.gather(*(read(name) for name in person.me.get('machines', []))))
        return result

    # Manual backups run after the request returns: a large store takes minutes, longer than a proxy
    # waits. Jobs live in this process; a restart while one runs leaves no archive (the writer stops).
    backup_jobs: dict[str, dict] = {}
    backup_tasks: set = set()

    def backup_job_list() -> list[dict]:
        """Newest first: running jobs, then the last ten finished in this process."""
        return sorted(backup_jobs.values(), key=lambda job: job['started'], reverse=True)

    async def backups_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/backups`: Backup and restore for the React page: each node's recovery inventory, archive folder,
        encryption readiness and backups (read without waking it; an unreachable node carries `error`), every backup
        newest first, the retention limit and the manual backup jobs since the console started. Needs `manage-settings`.

        `POST {"nodes": [...]}` starts a background backup of those configured nodes (`front` is the control node) and
        answers its `id`; the jobs list reports each node's result (400 for no or unknown nodes, 409 while one runs)."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage backups.')
        if request.method == 'POST':
            try:
                body = json.loads(await request.body() or b'{}')
            except ValueError:
                body = None
            asked = body.get('nodes') if isinstance(body, dict) else None
            if not isinstance(asked, list) or not all(isinstance(name, str) for name in asked):
                return suite_errors.error_response(400, 'bad_request', 'Send the nodes to back up as a list.')
            configured = ['front', *person.me.get('machines', [])]
            selected = list(dict.fromkeys(asked))
            if not selected:
                return suite_errors.error_response(400, 'bad_request', 'Choose at least one node to back up.')
            if any(name not in configured for name in selected):
                return suite_errors.error_response(400, 'bad_request', 'Choose configured nodes for backup.')
            busy = sorted({node['name'] for job in backup_jobs.values() if job['finished'] is None
                           for node in job['nodes']} & set(selected))
            if busy:
                return suite_errors.error_response(409, 'conflict', 'A backup is already running on ' + ', '.join(busy) + '.')
            identifier = new_backup_id()
            job = {'id': identifier, 'by': person.name, 'started': time.time(), 'finished': None, 'failed': False,
                   'message': '', 'nodes': [{'name': name, 'state': 'running', 'why': ''} for name in selected]}
            for old in [one for one in backup_job_list() if one['finished'] is not None][9:]:
                backup_jobs.pop(old['id'], None)
            backup_jobs[identifier] = job
            task = asyncio.create_task(run_backup_job(job, person.key))
            backup_tasks.add(task)
            task.add_done_callback(backup_tasks.discard)
            return JSONResponse({'id': identifier, 'said': 'Backup started. This page updates when it finishes, and you get a notice.'})
        nodes = await backup_nodes(person)
        backups = [{key: row.get(key) for key in ('id', 'created_at', 'verification', 'archive_size', 'payload_size')} | {'node': node['name'], 'node_label': node['label']}
                   for node in nodes for row in node.get('backups', [])]
        backups.sort(key=lambda row: (row.get('created_at') or 0, row['id']), reverse=True)

        def last_verified(node: dict[str, Any]) -> dict[str, Any] | None:
            """The node's newest verified backup."""
            verified = [row for row in node.get('backups', []) if (row.get('verification') or {}).get('state') == 'verified']
            newest = max(verified, key=lambda row: row.get('created_at') or 0, default=None)
            return {'id': newest['id'], 'created_at': newest.get('created_at')} if newest else None
        return JSONResponse({
            'nodes': [{key: node.get(key) for key in ('name', 'label', 'inventory', 'archive_root', 'protection', 'error')} | {'last_verified': last_verified(node)}
                      for node in nodes],
            'backups': backups, 'retention': settings.backup_retention, 'jobs': backup_job_list(),
        }, headers={'cache-control': 'no-store'})

    async def run_backup_job(job: dict, key: str) -> None:
        """Back up each selected node independently, then record the outcome for notices and the page."""
        identifier = job['id']
        async def create(node):
            """Create the selected node's backup through its existing owning-node operation."""
            name = node['name']
            try:
                if name == 'front':
                    await scheduled_front_backup(identifier, settings.backup_retention)
                else:
                    answer = await ask('POST', '/turnstile/machines/' + quote(name, safe='') + '/databases/backups',
                                       key, json={'id': identifier, 'retention': settings.backup_retention})
                    if not answer.is_success:
                        raise RuntimeError(answer.json().get('error', {}).get('message', 'Backup failed.'))
                node['state'] = 'verified'
            except (OSError, ValueError, RuntimeError, sqlite3.Error, subprocess.SubprocessError, MachineOff, httpx.HTTPError) as problem:
                node['state'], node['why'] = 'failed', str(problem)
            except Exception as problem:  # never leave the page polling a job that cannot finish
                node['state'], node['why'] = 'failed', 'Backup stopped unexpectedly (' + type(problem).__name__ + ').'
        await asyncio.gather(*(create(node) for node in job['nodes']))
        completed = [node['name'] for node in job['nodes'] if node['state'] == 'verified']
        errors = [node['name'] + ': ' + node['why'] for node in job['nodes'] if node['state'] == 'failed']
        job['message'] = ('Verified backups: ' + ', '.join(completed) + '. ' if completed else '') + '; '.join(errors)
        job['failed'], job['finished'] = bool(errors), time.time()
        try:
            observation_log.add('backup', 'failed' if errors else 'completed', job['by'], backup=identifier,
                                nodes=[node['name'] for node in job['nodes']],
                                failed=[node['name'] for node in job['nodes'] if node['state'] == 'failed'])
        except Exception as problem:
            from loadcoach.observability import diagnostic
            diagnostic('backup_notice_not_recorded', type(problem).__name__)

    async def backup_retention_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/backups/retention` `{"retention": 0…100}`: backups to keep per node (0 keeps every one),
        applied after each successful backup. Needs `manage-settings`; a value out of range is 422."""
        nonlocal settings
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage backups.')
        try:
            body = json.loads(await request.body() or b'{}')
            retention = int(str(body.get('retention', '')).strip())
            if not 0 <= retention <= 100:
                raise ValueError
        except (ValueError, AttributeError):
            return suite_errors.error_response(422, 'validation_failed', 'Retention must be a whole number from 0 through 100.',
                                               {'fields': {'retention': 'Retention must be a whole number from 0 through 100.'}})
        answer = await ask('POST', '/loadcoach/settings/weightroom', person.key, json={'backup_retention': retention})
        if answer.status_code != 200:
            return suite_errors.error_response(422, 'validation_failed', answer.json()['error']['message'])
        settings = replace(settings, backup_retention=retention)
        return JSONResponse({'said': 'Retention saved. It is applied after each successful backup.'})

    async def prune_event_log(request: Request, person: Person) -> Response:
        """Remove event-log entries older than the given number of days, once, through the control node's Turnstile."""
        if "manage-settings" not in person.can:
            return page(request, "refused.html", person, status=403, why="You may not manage retention.")
        raw = (await typed(request)).get("days", "").strip()
        try:
            days = int(raw)
            if not 1 <= days <= 36500:
                raise ValueError
        except ValueError:
            return go("/settings/retention?failed=1&said=" + quote("Days must be a whole number from 1 through 36500."))
        answer = await ask("POST", "/turnstile/log/prune", person.key or "", json={"days": days})
        if answer.status_code != 200:
            return go("/settings/retention?failed=1&said=" + quote("The event log was not pruned: " + answer.json().get("error", {}).get("message", "refused.")))
        return go("/settings/retention?said=" + quote(f"Pruned the event log to the last {days} days: {answer.json()['removed']} entries removed."))

    async def backup_preview_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/backups/{backup_id}?node=` (`front` when omitted): the backup's manifest as its owning node
        recorded it, for the restore preview: protection, verification and its counts, services to stop, files with
        their SHA-256, verified stores and the model weights to recover separately. Needs `manage-settings`."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage backups.')
        identifier = request.path_params['backup_id']
        target = request.query_params.get('node', 'front')
        if target not in ['front', *person.me.get('machines', [])]:
            return suite_errors.error_response(404, 'not_found', 'No such backup node.')
        if target == 'front':
            part = backup_manifest(backup_root(settings.data), identifier)
        else:
            try:
                answer = await ask('GET', '/turnstile/machines/' + quote(target, safe='') + '/databases/backups/' + quote(identifier, safe=''), person.key)
            except (MachineOff, ServiceUnavailable):
                return suite_errors.error_response(503, 'dependency_unavailable', 'Node ' + target + ' is not answering. Its backups remain on that node.')
            if answer.status_code != 200:
                status = answer.status_code if answer.status_code in API_CODES else 503
                return suite_errors.error_response(status, API_CODES.get(status, 'dependency_unavailable'),
                                                   answer.json().get('error', {}).get('message', 'The owning node cannot provide this backup.'))
            part = answer.json()
        if not part:
            return suite_errors.error_response(404, 'not_found', 'No such backup on node ' + target + '.')
        return JSONResponse(part, headers={'cache-control': 'no-store'})

    # ---- database inventory and exports -----------------------------------------------------

    def front_database_sources():
        """Bound control node database IDs to configured stores and discovered SQLite files."""
        return configured_sources(
            database_registry,
            data,
            {
                "accounts.db": "Users, keys, groups and the log of what was done to them",
                "benchmarks.db": "Benchmark definitions, plans, runs, samples and evidence",
                "chat.db": "WeightRoom private chats, collections, prompt versions and workflows",
                "plugins.db": "Plugin usage records",
                "alerts.db": "Operational alert episodes and source freshness",
                "schedules.db": "Recurring schedules and durable occurrence history",
            },
        )

    def migration_locations():
        """List the configured migration profiles available to the operator."""
        return (Path(settings.path).parent / "migrations" if settings.path else data / "migration-profiles",
                data / "migrations")

    def migration_view(preview: dict[str, Any]) -> dict[str, Any]:
        """What Databases shows of a migration preview: the move, its preflight, each host's configuration changes and
        services, and the approval the Start form sends back."""
        preflight = preview.get("preflight", {})
        space = preflight.get("server_space")
        return {
            "binding": preview.get("source", {}).get("binding", ""),
            "source_engine": preflight.get("source_engine", ""), "target_engine": preflight.get("target_engine", ""),
            "source_version": str(preflight.get("source_version", "")), "target_version": str(preflight.get("target_version", "")),
            "free_bytes": preflight.get("free_bytes"), "required_bytes": preflight.get("required_bytes"),
            "server_space": {"path": space.get("path", ""), "free_bytes": space.get("free_bytes")} if space else None,
            "tables": len(preflight.get("counts", {})), "chain_checked": preflight.get("chain", {}).get("checked", 0),
            "artifacts": len(preflight.get("artifacts", [])),
            "views": [{"host": host, "configurations": [{"path": config.get("path", ""), "bindings": list(config.get("bindings", [])),
                                                         "toml": config.get("toml", "")} for config in view.get("configurations", [])]}
                      for host, view in preview.get("views", {}).items()],
            "hosts": [{"host": host, "active": list(info.get("active", []))} for host, info in preview.get("hosts", {}).items()],
            "approval": preview.get("approval", ""),
        }

    async def database_migration_preview_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/databases/migrations/PROFILE/preview` (manage-settings): check the profile and answer the proposed
        store-binding change (`preview`), or 400 with why the preflight failed."""
        if "manage-settings" not in person.can:
            return suite_errors.error_response(403, "forbidden", "You may not migrate databases.")
        folder, _ = migration_locations()
        try:
            profile = migration_profile(folder, request.path_params["profile"])
            preview = await asyncio.to_thread(migration_preview, profile)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as problem:
            # Do not return arbitrary driver/configuration errors containing secret values.
            why = str(problem) if isinstance(problem, MigrationError) else "Preflight failed. Check the profile, SSH, database connectivity and native tools."
            return suite_errors.error_response(400, "bad_request", why)
        return JSONResponse({"preview": migration_view(preview)}, headers={"cache-control": "private, no-store"})

    async def database_migration_start(request: Request, person: Person) -> Response:
        """Start the reviewed migration using the existing migration coordinator; back to Databases with what happened."""
        if "manage-settings" not in person.can:
            return Response("You may not migrate databases.", status_code=403)
        folder, reports = migration_locations()
        name = request.path_params["profile"]
        approval = (await typed(request)).get("approval", "")
        try:
            job = await asyncio.to_thread(migration_launch, folder, name, approval, reports)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as problem:
            why = str(problem) if isinstance(problem, MigrationError) else "Migration could not start. Another job may hold the lease; inspect the migration report and user service journal."
            return go("/databases?failed=1&said=" + quote(why))
        return go("/databases?said=" + quote(f"Migration {job} started. The console will close during maintenance; return here after services restart."))

    async def front_store_health():
        """Probe control node stores independently of compute and reuse recorded recovery evidence."""
        return await async_stores_health(front_recovery_stores(), 'front', backup_manifests(backup_root(settings.data)))

    database_operations = DatabaseOperations(front_database_sources, data / 'database-maintenance', machine='front', recovery_prefix='weightroom.')
    database_console = DatabaseConsole(front_database_sources, front_store_health, database_operations, ask, loadcoach, data / 'database-jobs')

    async def databases_api(request: Request, person: Person) -> Response:
        """`/api/v1/databases/OPERATION`: the Databases desk's JSON (manage-settings).

        `GET snapshot` is the fleet inventory, store health and dump tools; `GET migrations` names the
        offline migration profiles and the retained reports' outcomes; `GET jobs` lists this account's
        recent operations, and `jobs/ID`, `jobs/ID/download` and `POST jobs/ID/cancel` follow one;
        `POST export`, `POST preview` and `POST execute` start an export or review and apply maintenance."""
        from weightroom import request_views

        if request.path_params['operation'] == 'migrations' and request.method == 'GET':
            if 'manage-settings' not in person.can:
                return suite_errors.error_response(403, 'forbidden', 'Database operations require manage-settings.')
            folder, kept = migration_locations()
            reports = [{'id': report.get('id'), 'state': report.get('state'), 'failure': report.get('failure'),
                        'operator_action': report.get('operator_action'), 'recovery': sorted(report.get('recovery') or {}),
                        'acceptance': report.get('acceptance'),
                        'steps': [{'state': step.get('state'), 'at': request_views.instant(step.get('at'))}
                                  for step in report.get('steps') or []]} for report in migration_reports(kept)]
            return JSONResponse({'profiles': migration_profiles(folder), 'reports': reports}, headers={'cache-control': 'no-store'})
        return await database_console.api(request, person)

    async def database_node_operation(request: Request, person: Person) -> Response:
        """Require settings permission and forward maintenance to the owning node."""
        if 'manage-settings' not in person.can:
            return JSONResponse({'error': {'message': 'Database operations require manage-settings.'}}, status_code=403)
        machine = request.path_params['machine']
        if machine == 'front':
            return await database_operations.handle(request, owner_of(person))
        operation = request.path_params['operation']
        if request.method == 'GET' and operation.endswith('/recovery'):
            try:
                return await database_console.stream(person, machine, operation)
            except NodeRefused as refused:
                return Response(str(refused), status_code=refused.status)
            except (httpx.HTTPError, ValueError):
                return Response('The owning node cannot provide this recovery copy.', status_code=503)
        try:
            answer = await ask(request.method, database_console.remote_path(machine, operation), person.key,
                               **({'json': await request.json()} if request.method == 'POST' else {}))
            return Response(answer.content, status_code=answer.status_code, media_type=answer.headers.get('content-type'), headers={'cache-control': 'no-store'})
        except (ServiceUnavailable, httpx.HTTPError):
            return JSONResponse({'error': {'message': 'The owning node is unavailable.'}}, status_code=503)

    async def database_details(request: Request, person: Person) -> Response:
        """Read database details only for an authorized settings manager."""
        if 'manage-settings' not in person.can:
            return Response('Database details require manage-settings.', status_code=403)
        machine, identifier = request.path_params['machine'], request.path_params['database']
        if machine == 'front':
            delegated = Request({**request.scope, 'path_params': {'operation': 'details/' + identifier}}, request.receive)
            return await database_operations.handle(delegated, owner_of(person))
        try:
            answer = await ask('GET', database_console.remote_path(machine, 'stores/' + quote(identifier, safe='') + '/details'), person.key, timeout=60)
            return Response(answer.content, status_code=answer.status_code, media_type='application/json', headers={'cache-control': 'no-store'})
        except ServiceUnavailable:
            return Response('The owning node is unavailable.', status_code=503)

    async def database_dump(request: Request, person: Person) -> Response:
        """Export a selected database or table under current settings permission."""
        if 'manage-settings' not in person.can:
            return Response('Database exports require manage-settings.', status_code=403)
        machine, identifier = request.path_params['machine'], request.path_params['database']
        table = request.query_params.get('table') or None
        if machine == 'front':
            source = front_database_sources().get(identifier)
            if source is None:
                return Response('There is no such control node database.', status_code=404)
            try:
                path, method = await asyncio.to_thread(make_sql_dump, source, table)
            except KeyError:
                return Response('There is no such table in that database.', status_code=404)
            except Exception:
                return Response('Database export failed. Check permissions, connectivity, disk space and native tools.', status_code=500)
            return FileResponse(path, media_type='application/sql', filename=safe_filename(source, table),
                headers={'x-suite-dump-method': method, 'cache-control': 'no-store'}, background=BackgroundTask(path.unlink, missing_ok=True))
        operation = 'stores/' + quote(identifier, safe='') + '/dump'
        if table:
            operation += '?' + urlencode({'table': table})
        try:
            return await database_console.stream(person, machine, operation, 'application/sql')
        except NodeRefused as refused:
            return Response(str(refused), status_code=refused.status)
        except (ValueError, httpx.HTTPError):
            return Response('The owning node cannot export this database.', status_code=503)

    async def fingerprints_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/fingerprints`: every archived fingerprint the caller may see, as LoadCoach keeps them, for the React
        Fingerprints page, which filters, sorts and pages them itself. A record is a fingerprint on one node: `fingerprint`,
        `node`, `model` (as first recorded), `first`, `files` (by role: `path`, `size`, `sha256`, `says`)
        and `settings` (with `flags`). `first` is a UTC instant (the archive keeps it as the recording
        server's local time, without a zone). `may_see_log` says whether the record may link to the Event log.
        """
        found = await api_fetch(person, "/loadcoach/fingerprints")
        if isinstance(found, Response):
            return found
        def instant(recorded: object) -> str | None:
            """A recorded time as an ISO instant in UTC; a time without a zone is read in this server's."""
            seen = display.moment(recorded)
            return seen.isoformat() if seen else None

        records = [{**one, "first": instant(one.get("first"))} for one in found["fingerprints"]]
        return JSONResponse({"fingerprints": records, "may_see_log": "see-log" in person.can}, headers={"cache-control": "no-store"})

    # ---- settings ---------------------------------------------------------------------------
    #
    # Every program's settings, as LoadCoach has them from the programs themselves. A value is
    # shown and typed the way its file would hold it. See loadcoach/settings.py.

    # ---- voice ------------------------------------------------------------------------------
    #
    # The gateway's own browser page, served here for the signed-in person: the gateway reserves
    # each call with their key, and its audio socket is carried through, so the browser never
    # reaches the gateway. Its cookie stays here, kept for the one person who asked for it.

    voice_calls: dict[str, tuple[str, str]] = {}  # session id -> (gateway cookie, person's name)

    def may_talk(person: Person) -> bool:
        """True for someone who may hold voice calls."""
        return bool(set(person.can) & {'front-voice', 'superuser'})

    async def voice_config(request: Request, person: Person) -> Response:
        """The gateway's modes and voices, which name no credential."""
        if not may_talk(person):
            return JSONResponse({'error': 'Your account may not use voice.'}, status_code=403)
        try:
            reply = await voice_http.get('/browser/config', headers={'authorization': 'Bearer ' + person.key}, timeout=10)
        except httpx.HTTPError:
            return JSONResponse({'error': 'Voice gateway is not answering'}, status_code=503)
        return Response(reply.content, status_code=reply.status_code, media_type='application/json')

    async def voice_start(request: Request, person: Person) -> Response:
        """Reserve one call at the gateway, as this person."""
        from voice.options import MAX_CALL_BYTES
        if not may_talk(person):
            return JSONResponse({'error': 'Your account may not use voice.'}, status_code=403)
        body = await request.body()
        if len(body) > MAX_CALL_BYTES:
            return JSONResponse({'error': 'Voice settings are too large.'}, status_code=413)
        try:
            reply = await voice_http.post('/browser/sessions', content=body, timeout=10,
                                          headers={'authorization': 'Bearer ' + person.key, 'content-type': 'application/json'})
        except httpx.HTTPError:
            return JSONResponse({'error': 'Voice gateway is not answering'}, status_code=503)
        if not reply.is_success:
            return Response(reply.content, status_code=reply.status_code, media_type='application/json')
        reserved = reply.json()
        voice_calls[reserved['session_id']] = (reserved['cookie'], person.name)
        return JSONResponse({'session_id': reserved['session_id']}, headers={'cache-control': 'no-store'})

    async def voice_stream(socket: WebSocket) -> None:
        """Carry one reserved call's audio and events between the browser and the gateway."""
        import websockets  # installed with voice-gateway, which control node always has

        sid = socket.path_params['sid']
        try:
            person = await who(socket)
        except ServiceUnavailable:
            person = None
        call = voice_calls.pop(sid, None)
        if not platform().speech or person is None or not may_talk(person) or not ours(socket) or call is None or call[1] != person.name:
            await socket.close(code=1008)
            return
        address = urlsplit(settings.voice_gateway)
        try:
            gateway = await websockets.connect(f'ws://{address.netloc}/browser/sessions/{sid}/stream',
                                               additional_headers={'cookie': f'voice_{sid}={call[0]}'}, max_size=None)
        except (OSError, websockets.WebSocketException):
            await socket.close(code=1011)
            return
        await socket.accept()

        async def to_gateway():
            """The browser's microphone and controls, until it hangs up."""
            while True:
                said = await socket.receive()
                if said['type'] == 'websocket.disconnect':
                    return
                await gateway.send(said['bytes'] if said.get('bytes') is not None else said['text'])

        async def to_browser():
            """The gateway's speech and events, until it ends the call."""
            async for message in gateway:
                await (socket.send_bytes(message) if isinstance(message, bytes) else socket.send_text(message))

        async with gateway:
            ways = [asyncio.create_task(to_gateway()), asyncio.create_task(to_browser())]
            await asyncio.wait(ways, return_when=asyncio.FIRST_COMPLETED)
            for way in ways:
                way.cancel()
            await asyncio.gather(*ways, return_exceptions=True)
        with suppress(RuntimeError):
            await socket.close()

    async def voice_admin_request(person: Person, action: str, method: str = 'GET', **more: Any) -> httpx.Response:
        """One private gateway, using the operator's existing session and fresh authorization."""
        return await voice_http.request(method, '/admin/' + action,
            headers={'authorization': 'Bearer ' + person.key}, **more)

    TELEPHONE_ACTIONS = ('save_credentials', 'remove_credential', 'create_account', 'rotate_account', 'save_setup', 'add_number',
                         'save_number', 'remove_number', 'check_credentials', 'find_numbers', 'connect_number', 'simulate', 'save_access',
                         'add_caller', 'remove_caller', 'set_pin', 'remove_pin', 'revoke_user_number', 'check_route', 'import_legacy')
    TELEPHONE_FIELDS = ('token', 'api_sid', 'api_secret', 'kind', 'label', 'account_sid', 'public_url', 'public_port', 'number',
                        'account', 'mode', 'profile', 'voice', 'greeting', 'max_calls_per_hour', 'sid', 'caller', 'access_mode',
                        'caller_number', 'caller_note', 'caller_account', 'pin', 'refusal_greeting', 'owner', 'id')

    async def voice_telephone_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/system/voice/telephone`: Telephone setup for the React page, read from the voice gateway without
        waking compute: whether calls can be received (`verdict`), the Voice URL and media URL Twilio uses (`urls`),
        saved-credential state only (never a value), the site's telephone settings and numbers with their caller
        access, the phone accounts, each account's voice choices, discovered Twilio numbers, route instructions,
        recent activity and the registered user numbers (masked). `problem` says what did not answer.

        `POST` with `{"action": …}` and that action's fields runs one setup operation (`save_setup`, `save_number`,
        `save_access`, `set_pin`, `check_credentials`, `simulate` …; the booleans `enabled`, `accept_user_numbers` and
        `require_attested_caller_id` as true or false). It answers `{"said", "result"}`: `result` is what a check found,
        or `url`, the phone account's Users page, for `create_account` and `rotate_account`. A refusal is 422 with the
        gateway's message. Needs `manage-settings`."""
        from voice.telephone_admin import verdict
        from voice.telephone_settings import urls
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage telephone.")
        if request.method == 'POST':
            try:
                body = json.loads(await request.body() or b'{}')
            except ValueError:
                body = None
            if not isinstance(body, dict) or body.get('action') not in TELEPHONE_ACTIONS:
                return suite_errors.error_response(400, "bad_request", "Choose a telephone operation.")
            action = body['action']
            payload: dict[str, Any] = {name: str(body[name]) for name in TELEPHONE_FIELDS
                                       if isinstance(body.get(name), str | int) and not isinstance(body.get(name), bool)}
            if action in ('save_setup', 'save_number'):
                payload['enabled'] = body.get('enabled') is True
            if action == 'save_access':
                payload.update({name: body.get(name) is True for name in ('accept_user_numbers', 'require_attested_caller_id')})
            try:
                reply = await voice_admin_request(person, 'telephone', 'POST', json={'action': action, **payload},
                                                  timeout=60 if action == 'simulate' else 20)
                answer = reply.json()
            except (httpx.HTTPError, ValueError):
                return suite_errors.error_response(503, "dependency_unavailable", 'Telephone settings could not be saved. Check the gateway.')
            if not reply.is_success:
                message = (answer.get('error') or {}).get('message') if isinstance(answer, dict) else None
                status = reply.status_code if reply.status_code in (403, 409) else 422 if reply.status_code < 500 else 503
                return suite_errors.error_response(status, API_CODES.get(status, 'dependency_unavailable'),
                                                   message or 'Telephone settings could not be saved. Check the submitted fields and gateway.')
            if action in ('create_account', 'rotate_account'):
                return JSONResponse({'said': 'Saved.', 'url': answer.get('url', '')})
            if action in ('check_credentials', 'find_numbers', 'connect_number', 'simulate', 'check_route'):
                return JSONResponse({'said': 'Check completed.', 'result': answer}, headers={'cache-control': 'no-store'})
            return JSONResponse({'said': 'Saved. Empty credential fields keep their saved values.'})
        data: dict[str, Any] = {}
        problem = ''
        try:
            reply = await voice_admin_request(person, 'telephone', timeout=20, params={'number': request.query_params.get('number', '')})
            if reply.is_success:
                data = reply.json()
            else:
                problem = 'Telephone administration is unavailable. Check the gateway and your permissions.'
        except (httpx.HTTPError, ValueError):
            problem = 'Voice gateway is not answering. Check voice-gateway.service on the control node.'
        credentials = data.get('credentials') or {'token': {}, 'api': {}}
        telephone = data.get('telephone') or {}
        legacy = bool(data.get('legacy'))
        planned = (data.get('webhook_url', ''), data.get('stream_url', '')) if legacy else \
            (tuple(data.get('planned_urls') or urls(telephone.get('public_url', ''))) if telephone.get('public_url') else ('', ''))
        port = next((row for row in data.get('settings', []) if row.get('name') == 'public_port'), None)
        return JSONResponse({
            'problem': problem, 'legacy': legacy,
            'verdict': {'state': 'Set in the machine file', 'reason': 'Import when ready to manage this number in the panel.'} if legacy
                else verdict(telephone, credentials, data.get('active', 0), data.get('entry')),
            'urls': list(planned)[:2],
            'credentials': {kind: {'saved': bool((credentials.get(kind) or {}).get('saved')), 'changed': (credentials.get(kind) or {}).get('changed')}
                            for kind in ('token', 'api')},
            'telephone': {'enabled': bool(telephone.get('enabled')), 'account_sid': telephone.get('account_sid', ''),
                          'public_url': telephone.get('public_url', ''), 'numbers': telephone.get('numbers', [])},
            'public_port': data.get('public_port', 8081),
            'port_pending': port['changed']['value'] if port and port.get('changed') and port['changed'].get('value') != port.get('value') else None,
            'accounts': data.get('accounts', []), 'caller_accounts': data.get('caller_accounts', []),
            'choices_by_account': data.get('choices_by_account', {}), 'discovered': data.get('discovered', []),
            'routes': data.get('routes', {}), 'activity': data.get('activity', []),
            'registered_numbers': data.get('registered_numbers', []),
        }, headers={'cache-control': 'no-store'})

    async def voice_settings_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/system/voice`: Voice settings for the React page: how many ways in are ready and the active
        calls, each voice profile's settings sections (Conversation, Voice and greetings …) and the gateway's
        (Recognition, Synthesis, Hermes, Capacity), the installed bundle's speakers and the recorded greetings.

        `machine` names the node whose Voice settings are read (the first node when empty). Voice's settings save through
        `POST /api/v1/settings/voice` with that `node`, the gateway's through `POST /api/v1/settings/voice-gateway`.
        `problem` says what did not answer. Needs `manage-settings`."""
        from voice.prompt_recordings import TEXTS as GREETING_TEXTS
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage voice.")
        status: dict[str, Any] = {}
        problems: list[str] = []
        programs: list[dict[str, Any]] = []
        machine = request.query_params.get('machine') or first_node(person)
        try:
            reply = await voice_admin_request(person, 'status', timeout=10)
            if reply.is_success:
                status = reply.json()
            else:
                problems.append(f'Voice gateway administration is unavailable (HTTP {reply.status_code}).')
        except (httpx.HTTPError, ValueError):
            problems.append('Voice gateway is not answering. Check voice-gateway.service on the control node and its private address in Settings.')
        try:
            found = await ask('GET', '/loadcoach/settings', person.key or '')
            reported = found.json().get('programs', []) if found.is_success else []
            if not found.is_success:
                problems.append(f'Voice configuration is unavailable (HTTP {found.status_code}).')
            if machine:
                node_settings = await ask('GET', '/turnstile/machines/' + quote(machine, safe='') + '/settings', person.key or '')
                if node_settings.is_success and not node_settings.json().get('unavailable'):
                    reported = [*reported, *(program for program in node_settings.json()['programs'] if program['program'] == 'voice')]
                else:
                    problems.append('Node unavailable: ' + machine)
            catalog = await ask('GET', '/v1/models', person.key or '')
            models = [row['id'] for row in catalog.json().get('data', [])] if catalog.is_success else []
            for program in reported:
                if program['program'] in ('voice', 'voice-gateway'):
                    shape = voice_settings.fields if program['program'] == 'voice' else voice_settings.gateway_fields
                    programs.append({**program, 'settings': shape(program['settings'], models)})
        except ServiceUnavailable:
            problems.append('Compute is unavailable; settings cannot be read or changed.')
        synthesis: list[dict[str, Any]] = next((program['settings'] for program in programs if program['program'] == 'voice'), [])
        editor = voice_settings.workspace(programs)

        def sections(groups: list[dict[str, Any]], scope: str) -> list[dict[str, Any]]:
            """The workspace's task cards as the console's settings sections."""
            return [{'key': scope + '-' + group['title'].lower().replace(' ', '-'), 'title': group['title'], 'open': True,
                     'needs_restart': any(row['when'] == 'restart' for program in group['programs'] for row in program['settings']),
                     'programs': [{'program': program['program'], 'restart_control': program['program'] in settings_views.CONTROL_RESTARTS,
                                   'pending_since': min((when for row in program['settings'] if (when := settings_views.instant(row.get('pending_since')))), default=None),
                                   'settings': [settings_views.row_view(row, program['program']) for row in program['settings']]}
                                  for program in group['programs']]} for group in groups]
        entries = status.get('entries') or {}
        recordings = status.get('recordings') or {}
        return JSONResponse({
            'problem': ' '.join(problems), 'machine': machine,
            'ready': sum(1 for entry in entries.values() if isinstance(entry, dict) and entry.get('can_start')),
            'calls': len(status.get('calls') or []),
            'profiles': [{'id': profile['id'], 'sections': sections(profile['groups'], profile['id'])} for profile in editor['profiles']],
            'gateway': sections(editor['shared'], 'gateway'),
            'speakers': [{'value': str(value), 'label': str(label)} for value, label in voice_settings.speaker_choices(synthesis)],
            'greetings': {'source': recordings.get('source', ''), 'speaker': recordings.get('speaker'),
                          'texts': {name: (recordings.get('texts') or {}).get(name, '') for name in GREETING_TEXTS}} if recordings else None,
            'greeting_names': list(GREETING_TEXTS),
            'may_restart': 'restart-services' in person.can,
        }, headers={'cache-control': 'no-store'})

    async def voice_status_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/voice/status`: each voice way in and whether a call can start there, the active calls, profile
        readiness, latency percentiles against their references, recent turns, telephone activity and gateway facts.

        Read-only: the gateway is asked for status, which never wakes compute. When it does not answer, `problem`
        says so and the rest is empty. Needs `manage-settings`.
        """
        from weightroom.voice_status_views import api_view

        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage voice.")
        status, problem = {}, ''
        try:
            reply = await voice_admin_request(person, 'status', timeout=10)
            if reply.is_success:
                status = reply.json()
            else:
                problem = f'Voice gateway administration is unavailable (HTTP {reply.status_code}).'
        except (httpx.HTTPError, ValueError):
            problem = 'Voice gateway is not answering. Check voice-gateway.service on the control node and its private address in Settings.'
        return JSONResponse(api_view(status, problem), headers={'cache-control': 'no-store'})

    async def voice_end_call_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/voice/calls/{call_id}/end`: end one active voice call and release its compute session.

        Answers `{"message": …}`: "Call ended.", "Call is ending." (202 from the gateway) or "That call has already ended."
        (404). A gateway that refuses or does not answer is a 503 `dependency_unavailable`. Needs `manage-settings`.
        """
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not end voice calls.")
        try:
            result = await voice_admin_request(person, 'calls/' + quote(request.path_params['call_id'], safe='') + '/end', 'POST', timeout=10)
        except httpx.HTTPError:
            return suite_errors.error_response(503, "dependency_unavailable", "The gateway is not answering. Refresh status before retrying.")
        if result.status_code == 404:
            return JSONResponse({"message": "That call has already ended."})
        if result.status_code in (200, 202):
            return JSONResponse({"message": "Call ended." if result.status_code == 200 else "Call is ending."})
        return suite_errors.error_response(503, "dependency_unavailable", "The call could not be ended. Check the gateway and your permissions.")

    def voice_refusal(result: httpx.Response) -> Response:
        """What Voice said when it refused an administration action, as the suite's error."""
        message = 'Voice could not complete that action (HTTP ' + str(result.status_code) + ').'
        try:
            code = result.json().get('error', {}).get('code', '')
            if code:
                message += ' ' + code.replace('_', ' ') + '.'
        except (ValueError, AttributeError):
            pass
        status = 422 if result.status_code == 400 else result.status_code if 400 < result.status_code < 500 else 503
        return suite_errors.error_response(status, API_CODES.get(status, 'dependency_unavailable'), message)

    async def voice_recordings(request: Request, person: Person) -> Response:
        """`GET /system/voice/recordings?name=…`: one recorded greeting as the control node holds it (audio/wav), for
        Voice settings' players; it plays while compute is off."""
        if 'manage-settings' not in person.can:
            return Response('Your account may not manage voice.', status_code=403)
        try:
            result = await voice_admin_request(person, 'recordings', params={'name': request.query_params.get('name', '')})
        except httpx.HTTPError:
            return Response('Voice service is unavailable. Try again when compute is ready.', status_code=503)
        if result.is_success:
            return Response(result.content, media_type='audio/wav', headers={'cache-control': 'no-store'})
        return Response('Voice could not complete that action (HTTP ' + str(result.status_code) + ').', status_code=result.status_code)

    async def voice_preview_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/system/voice/preview` with `{"speaker": number, "text": …}`: one spoken preview from Voice's CPU
        synthesis on compute, as `{"audio": base64 WAV}`. The chosen voice is not changed. Needs `manage-settings`."""
        import base64
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage voice.")
        try:
            body = json.loads(await request.body() or b'{}')
        except ValueError:
            body = None
        speaker = body.get('speaker') if isinstance(body, dict) else None
        if isinstance(speaker, str) and speaker.strip().isdigit():
            speaker = int(speaker)
        if not isinstance(speaker, int) or isinstance(speaker, bool) or not isinstance(body.get('text', ''), str):
            return suite_errors.error_response(422, "validation_failed", "Choose a voice.", {"fields": {"speaker": "Choose a voice."}})
        try:
            result = await voice_admin_request(person, 'preview', 'POST', json={'speaker': speaker, 'text': body.get('text', '')})
        except httpx.HTTPError:
            return suite_errors.error_response(503, "dependency_unavailable", "Voice service is unavailable. Try again when compute is ready.")
        if not result.is_success:
            return voice_refusal(result)
        return JSONResponse({'audio': base64.b64encode(result.content).decode()}, headers={'cache-control': 'no-store'})

    async def voice_regenerate_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/system/voice/regenerate` (`{"machine"}` optional, the first node by default): regenerate every
        greeting and save the complete set on the control node. Refused (409) until Voice has reported the saved speaker
        and greeting changes; the previous recordings stay when it fails. Needs `manage-settings`."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage voice.")
        try:
            body = json.loads(await request.body() or b'{}')
        except ValueError:
            body = {}
        machine = (body.get('machine') if isinstance(body, dict) else '') or first_node(person)
        try:
            configured = await ask('GET', '/turnstile/machines/' + quote(str(machine), safe='') + '/settings', person.key or '')
            if not configured.is_success:
                return suite_errors.error_response(503, "dependency_unavailable", 'Voice configuration cannot be checked. Try again when compute is ready.')
            pending = [setting for program in configured.json()['programs'] if program['program'] == 'voice'
                       for setting in program['settings'] if setting['name'] in ('profiles', 'greetings')
                       and setting.get('changed') and setting['changed']['value'] != setting['value']]
            if pending:
                return suite_errors.error_response(409, "conflict", 'Voice has not reported the saved speaker or greeting changes yet. Wait, refresh status, then regenerate.')
        except ServiceUnavailable:
            return suite_errors.error_response(503, "dependency_unavailable", 'Compute is unavailable. Previous recordings remain on the control node.')
        try:
            result = await voice_admin_request(person, 'regenerate', 'POST')
        except httpx.HTTPError:
            return suite_errors.error_response(503, "dependency_unavailable", 'Greeting regeneration did not finish. The previous recordings remain available; refresh status before retrying.')
        if not result.is_success:
            return voice_refusal(result)
        return JSONResponse({'said': 'Regenerated all greetings and saved the complete set on the control node.'})

    async def settings_inventory(person):
        """Read override evidence from every configured authority without waking nodes."""
        control, nodes = await asyncio.gather(ask('GET', '/loadcoach/settings', person.key, params={'include_retired':'1'}), ask('GET', '/turnstile/machines', person.key))
        if not control.is_success or not nodes.is_success:
            raise ValueError('Settings inventory is unavailable. Retry after the control node answers.')
        names = [one['name'] for one in nodes.json().get('machines', [])]
        answers = await asyncio.gather(*(ask('GET', '/turnstile/machines/' + quote(name, safe='') + '/settings', person.key, params={'include_retired':'1'}) for name in names))
        result, unavailable = {'front': control.json().get('programs', [])}, []
        for name, answer in zip(names, answers):
            if not answer.is_success or answer.json().get('unavailable'):
                unavailable.append(name)
            else:
                result[name] = answer.json().get('programs', [])
        return result, unavailable

    def settings_api(node, program):
        """Choose the existing control-node or node-scoped settings API path."""
        return '/loadcoach/settings/' + program if node == 'front' else '/turnstile/machines/' + quote(node, safe='') + '/settings/' + program

    async def settings_transfer(person: Person, action: str, text: str, entry: str = '', name: str = '') -> dict[str, Any]:
        """Preview, confirm or revert a settings transfer: `said`, `failed`, the validated `preview` rows, the retired
        settings `ignored` and the `document` to confirm. Each change is checked by its own service first."""
        from loadcoach.settings_transfer import parse
        preview: list[dict[str, Any]] = []
        ignored: list[Any] = []
        try:
            if action == 'revert':
                response = await ask('GET', '/turnstile/settings/history', person.key or '', params={'entry': int(entry or '0')})
                rows = response.json().get('changes', []) if response.is_success else []
                row = next((row for row in rows if row['name'] == name and row['can_revert']), None)
                if row is None:
                    raise ValueError('This change has no transferable prior value. Older events may not record one.')
                text = json.dumps({'version':1, 'overrides':[{key:row[key] for key in ('node','program','name')} | {'value':row['old']}]})
            elif action not in ('preview', 'confirm'):
                raise ValueError('Choose Preview import or confirm the preview.')
            inventory, unavailable = await settings_inventory(person)
            retired = {(node,program['program'],row['name']) for node,programs in inventory.items()
                       for program in programs for row in program['settings'] if row.get('retired') or row.get('derived')}
            groups, ignored = parse(text, set(inventory) | set(unavailable), retired=retired)
            text = json.dumps({'version':1, 'overrides':[{'node':node, 'program':program, 'name':name, 'value':value}
                for (node,program), patch in groups.items() for name,value in patch.items()]}, ensure_ascii=False)
            for (node, program), patch in groups.items():
                if node in unavailable:
                    raise ValueError(f'{node} must answer before its settings can be imported.')
                response = await ask('POST', settings_api(node, program), person.key or '', params={'validate_only':'1'}, json=patch)
                if not response.is_success:
                    raise ValueError(response.json().get('error', {}).get('message', 'A service refused the import.'))
                known = next((one for one in inventory[node] if one['program'] == program), {'settings':[]})
                current = {row['name']:row for row in known['settings']}
                for setting, value in patch.items():
                    old = (current.get(setting, {}).get('changed') or {}).get('value')
                    preview.append({'node':node, 'program':program, 'name':setting, 'old':old, 'new':value})
            if action in ('confirm','revert'):
                applied = 0
                for (node, program), patch in groups.items():
                    try:
                        response = await ask('POST', settings_api(node, program), person.key or '', json=patch)
                    except ServiceUnavailable:
                        raise ValueError(f'{applied} settings applied before a service stopped answering. Retry after checking the current overrides.') from None
                    if not response.is_success:
                        raise ValueError(f'{applied} settings applied before a service refused the remaining changes: ' + response.json().get('error', {}).get('message', 'Service unavailable.'))
                    applied += len(patch)
                said = 'Reverted one change.' if action == 'revert' else f'Imported {applied} settings. Unlisted overrides were preserved.'
                return {'said': said, 'failed': False, 'preview': [], 'ignored': ignored, 'document': ''}
            return {'said': 'Preview validated. Nothing has been written.', 'failed': False, 'preview': preview, 'ignored': ignored, 'document': text}
        except (ValueError, TypeError, KeyError, ServiceUnavailable) as problem:
            return {'said': str(problem) or 'Settings are unavailable. Retry after the service answers.', 'failed': True,
                    'preview': [], 'ignored': [], 'document': ''}

    async def settings_history_page(request: Request, person: Person) -> Response:
        """Settings history is the React console's page (phase 11); this keeps its Export JSON download."""
        if 'manage-settings' not in person.can:
            return page(request, 'refused.html', person, status=403, why='Settings history requires manage-settings.')
        if request.query_params.get('export') != 'json':
            return await web_page(request, person)
        from loadcoach.settings_transfer import export_rows
        inventory, unavailable = await settings_inventory(person)
        if unavailable:
            return go('/settings/history?failed=1&said=' + quote('Export needs current settings from every node. Unavailable: ' + ', '.join(unavailable)))
        document = {'version':1, 'overrides':[row for node, programs in inventory.items() for row in export_rows(node, programs)]}
        return JSONResponse(document, headers={'content-disposition':'attachment; filename="settings-overrides.json"', 'cache-control':'private, no-store'})

    def history_text(value: Any, known: bool = True) -> str:
        """An override as Settings history shows it: as written, `File value` when there is none, or `Not recorded`."""
        return written(value) if value is not None else 'File value' if known else 'Not recorded'

    async def settings_history_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/settings/history`: recorded settings changes, newest first (`before` pages back), each with its
        old and new override as written and whether it can be reverted. `POST` previews, confirms or reverts a transfer:
        `{"do": "preview"|"confirm", "document"}` or `{"do": "revert", "entry", "name"}`; a refusal is 422 with `said`."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Settings history requires manage-settings.")
        if request.method == 'POST':
            try:
                body = json.loads(await request.body() or b'{}')
            except ValueError:
                body = None
            if not isinstance(body, dict) or not all(isinstance(body.get(key, ''), str | int) for key in ('do', 'document', 'entry', 'name')):
                return suite_errors.error_response(400, "bad_request", "Send do, document, entry and name as text.")
            done = await settings_transfer(person, str(body.get('do', '')), str(body.get('document', '')), str(body.get('entry', '')), str(body.get('name', '')))
            done['preview'] = [{**row, 'old': history_text(row['old']), 'new': history_text(row['new'])} for row in done['preview']]
            if done['failed']:
                return suite_errors.error_response(422, "validation_failed", done['said'])
            return JSONResponse(done)
        before = request.query_params.get('before', '0')
        answer = await ask('GET', '/turnstile/settings/history', person.key or '', params={'before': before if before.isdigit() else '0'})
        if not answer.is_success:
            return suite_errors.error_response(503, "dependency_unavailable", "Settings history is unavailable. Refresh to retry.")
        found = answer.json()
        return JSONResponse({'before': found.get('before', 0), 'changes': [
            {'id': row['id'], 'at': settings_views.instant(row.get('at')), 'user': row.get('user', ''), 'node': row['node'], 'program': row['program'],
             'name': row['name'], 'old': history_text(row.get('old'), row.get('old_known', True)), 'new': history_text(row.get('new')),
             'can_revert': bool(row.get('can_revert'))} for row in found.get('changes', [])]}, headers={'Cache-Control': 'no-store'})

    async def machine_settings_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/settings/machine`: one node's redacted file values (`machine`, the control node by default),
        retired compatibility keys included, as Machine configuration shows them: each value's source, site override
        and default. `problem` says when the node is not answering or has not reported."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage settings.")
        nodes = await ask('GET', '/turnstile/machines', person.key or '')
        choices = ['front', *(one['name'] for one in nodes.json().get('machines', []))] if nodes.is_success else ['front']
        selected = request.query_params.get('machine') or 'front'
        if selected not in choices:
            return suite_errors.error_response(404, "not_found", "That machine is not configured.")
        path = '/loadcoach/settings' if selected == 'front' else '/turnstile/machines/' + quote(selected, safe='') + '/settings'
        answer = await ask('GET', path, person.key or '', params={'include_retired': '1'})
        reported: dict[str, Any] = answer.json() if answer.is_success else {}
        problem = ('Machine settings are unavailable. Refresh after the service reports its configuration.' if not answer.is_success
                   else 'This node is not answering. Retained configuration may be out of date.' if reported.get('unavailable') else '')
        return JSONResponse({'nodes': choices, 'machine': selected, 'problem': problem,
                             'programs': settings_views.machine_values_view(reported.get('programs', []))},
                            headers={'Cache-Control': 'no-store'})

    def control_node_programs(programs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """The control node's programs as the settings pages show them: no node or voice programs (their own pages
        edit those), no image consent (Image settings), no stored model folders (Model file locations) and no audio
        defaults (Audio settings)."""
        kept = [program for program in programs if program["program"] not in ("loadcoach", "spotter", "voice", "voice-gateway")]
        return [{**program, 'settings': [row for row in program['settings'] if row['name'] != 'image_adult_previews'
                 and not (program['program'] == 'turnstile' and row['name'] in ('models_folder', 'models_storage_folder'))
                 and not (program['program'] == 'weightroom' and row['name'].startswith('audio_') and row['name'].endswith('_model'))]}
                for program in kept]

    async def model_file_locations(person: Person, node: str) -> dict[str, Any]:
        """General's Model file locations: the nodes to choose from and the chosen one's model storage paths."""
        machines_answer = await ask("GET", "/turnstile/machines", person.key)
        report = machines_answer.json() if machines_answer.status_code == 200 else {}
        nodes = [{'name': 'front', 'state': 'ready'}, *report.get("machines", [])]
        names = {row.get("name") for row in nodes}
        node = node or 'front'
        found: dict[str, Any] = {'nodes': [{'name': row['name'], 'label': 'Control node' if row['name'] == 'front' else row['name'],
                                            'state': settings_views.node_state(row.get('state') or 'unknown')} for row in nodes],
                                 'node': node, 'locations': {}, 'error': '', 'pending': False, 'offline': False, 'delivery_error': ''}
        if node not in names:
            found['error'] = "That model-file machine is not configured."
        elif node == 'front':
            answer = await ask('GET', '/turnstile/artifacts/settings', person.key)
            if answer.is_success:
                found['locations'] = answer.json()['locations']
            else:
                found['error'] = 'Control node file locations could not be read. Refresh this page to try again.'
        else:
            answer = await ask("GET", "/turnstile/machines/" + quote(node, safe="") + "/settings", person.key)
            if answer.status_code == 200:
                body = answer.json()
                found.update(pending=body.get('pending', False), delivery_error=body.get('pending_error', ''), offline=body.get('unavailable', False))
                rows: list[dict[str, Any]] = next((row["settings"] for row in body["programs"] if row["program"] == "loadcoach"), [])
                for name in ("models_folder", "models_storage_folder"):
                    setting = next((row for row in rows if row["name"] == name), {})
                    found['locations'][name] = setting.get("changed", {}).get("value") if setting.get("changed") else setting.get("value", "")
            else:
                found['error'] = f"LoadCoach {node} is not answering; its file paths cannot be changed now."
        found['locations'] = {name: found['locations'].get(name) or '' for name in ("models_folder", "models_storage_folder")}
        return found

    async def general_settings_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/settings`: one settings group for the React console (`page`: general, requests, retention,
        alerts, security, limits or video; General by default), in purpose sections.

        General adds Model file locations (`file_machine` chooses the node whose model storage is shown, the control
        node by default). The other groups add what each node reports for that group (`nodes`), and their own cards:
        Retention the event-log prune days, Alerts the notification credentials (whether saved, never the value) and
        deliveries, Security the read-only connection values. Secret fields are never reported; each row carries what
        the page needs to draw and check its control."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage settings.")
        section = request.query_params.get('page') or 'general'
        if section not in settings_views.GROUPS:
            return suite_errors.error_response(404, "not_found", "That settings page does not exist.")
        found = await api_fetch(person, "/loadcoach/settings")
        if isinstance(found, Response):
            return found
        programs = settings_views.filtered(control_node_programs(found['programs']), section)
        body: dict[str, Any] = {'page': section, 'title': settings_views.PAGES[section][0], 'groups': settings_views.GENERAL_LINKS,
                                'references': settings_views.REFERENCE_LINKS,
                                'sections': settings_views.sections_view(programs, THIRD_PARTY_SERVICES),
                                'may_restart': 'restart-services' in person.can, 'model_files': None,
                                'nodes': {'settings': [], 'unavailable': []}}
        if section == 'general':
            body['model_files'] = await model_file_locations(person, request.query_params.get('file_machine', ''))
            return JSONResponse(body, headers={'Cache-Control': 'no-store'})
        machines_answer = await ask('GET', '/turnstile/machines', person.key or '')
        choices = machines_answer.json().get('machines', []) if machines_answer.is_success else []
        answers = await asyncio.gather(*(ask('GET', '/turnstile/machines/' + quote(machine['name'], safe='') + '/settings', person.key or '') for machine in choices))
        for machine, answer in zip(choices, answers):
            reported: dict[str, Any] = answer.json() if answer.is_success else {'unavailable': True}
            body['nodes']['settings'].extend({'node': row['node'], 'program': row['program'], 'name': row['setting']['name'], 'label': row['label'],
                                              'value': row['value_text'], 'changed': bool(row['setting'].get('changed')),
                                              'restart': row['setting'].get('when') == 'restart'}
                                             for row in settings_views.node_rows(machine['name'], reported.get('programs', []), section))
            if reported.get('unavailable'):
                body['nodes']['unavailable'].append(machine['name'])
        if section == 'downloads':
            from weightroom.download_views import context as download_context_for
            nodes = [*choices, {'name': 'front', 'state': 'ready'}]
            machine = request.query_params.get('machine') or nodes[0]['name']
            found_downloads = await download_context_for(ask, person, nodes, machine)
            chosen = next((answer.json().get('programs', []) for one, answer in zip(choices, answers) if one['name'] == machine and answer.is_success), [])
            body['sections'] = settings_views.sections_view(settings_views.filtered(chosen, 'downloads'), THIRD_PARTY_SERVICES)
            body['downloads'] = {'nodes': [{'name': one['name'], 'label': display.node_label(one['name'])} for one in nodes], 'machine': machine,
                                 'problem': found_downloads['download_problem'], 'available': found_downloads['download_available'],
                                 'credentials': settings_views.credentials_view(found_downloads['download_credentials'], found_downloads['download_status'])}
        if section == 'retention':
            days = next((row['value'] for program in programs if program['program'] == 'turnstile'
                         for row in program['settings'] if row['name'] == 'keep_days'), None)
            body['prune_days'] = int(days) if isinstance(days, int | float) and days else 365
        if section == 'alerts':
            found_notifications = notification_context(notifications)
            body['notifications'] = {'credentials': settings_views.credentials_view(found_notifications['notification_credentials'], found_notifications['notification_key_status']),
                                     'deliveries': settings_views.deliveries_view(found_notifications['notification_deliveries'])}
        if section == 'security':
            body['proxy_warning'] = bool(not settings.trusted_proxies and found.get('security_status', {}).get('proxy_warning', False))
            body['machine_values'] = settings_views.machine_values_view(
                [{**program, 'settings': [row for row in program['settings'] if row['name'] in settings_views.SECURITY_NAMES]}
                 for program in found['programs'] if any(row['name'] in settings_views.SECURITY_NAMES for row in program['settings'])])
        return JSONResponse(body, headers={'Cache-Control': 'no-store'})

    async def settings_save_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/settings/{program}`: save one program's typed values, or take one change away.

        The body is `{"values": {name: text or true/false}, "services": [names], "reset": name}`; only values that
        differ from what holds now are sent on, as the settings forms do. The voice gateway's (`voice-gateway`) are its
        Hermes choices and capacity, as Voice settings shows them. LoadCoach, Spotter, Voice and Wake
        (`machines`) are saved on one node, named by `"node"` (Compute nodes, Downloads and credentials). A value the setting cannot take is 422 `validation_failed`
        with `details.fields`."""
        program = request.path_params["program"]
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage settings.")
        try:
            body = json.loads(await request.body() or b'{}')
        except ValueError:
            body = None
        node = body.get('node', '') if isinstance(body, dict) else ''
        on_node = ('loadcoach', 'spotter', 'voice', 'machines')
        if not isinstance(node, str) or bool(node) != (program in on_node):
            return suite_errors.error_response(400, "bad_request", "Name the node these settings are saved on." if not node
                                               else "Only LoadCoach, Spotter, Voice and Wake are saved on a node.")
        settings_path = "/turnstile/machines/" + quote(node, safe="") + "/settings" if node else "/loadcoach/settings"
        values, services, reset = (body.get('values', {}), body.get('services'), body.get('reset', '')) if isinstance(body, dict) else (None, None, None)
        if not isinstance(values, dict) or not isinstance(reset, str) or services is not None and not isinstance(services, list) \
                or not all(isinstance(value, str | bool) for value in values.values()):
            return suite_errors.error_response(400, "bad_request", "Send values as an object of text or true/false, services as a list and reset as a name.")
        form = {f"value-{name}": ('true' if value else 'false') if isinstance(value, bool) else value for name, value in values.items()}
        if services is not None:
            form['third-party-services-present'] = '1'
            form.update({f"third-party-{name}": 'on' for name in services if isinstance(name, str)})
        if reset:
            form['reset'] = reset
        found = await api_fetch(person, settings_path)
        if isinstance(found, Response):
            return found
        settings = next((one["settings"] for one in found["programs"] if one["program"] == program), None)
        if settings is None:
            return suite_errors.error_response(404, "not_found", "No service by that name reports settings here.")
        models: list[str] = []
        if program in ('voice', 'voice-gateway'):
            catalog = await api_fetch(person, "/v1/models")
            if isinstance(catalog, Response):
                return catalog
            models = [model["id"] for model in catalog["data"]]
        try:
            asked = settings_asked(program, settings, form, models)
        except settings_views.BadSetting as why:
            return suite_errors.error_response(422, "validation_failed", str(why), {"fields": {why.field: why.why}})
        except ValueError as why:
            return suite_errors.error_response(422, "validation_failed", str(why))
        if not asked:
            return JSONResponse({'said': 'Nothing was changed.', 'changed': []})
        if program == 'voice-gateway' and asked.get('telephone') is not None:
            try:
                voice_settings.validate_telephone(asked['telephone'])
            except ValueError as why:
                return suite_errors.error_response(422, "validation_failed", str(why))
        answer = await ask("POST", settings_path + "/" + quote(program, safe=""), person.key, json=asked)
        if answer.status_code not in (200, 202):
            try:
                message = answer.json()["error"]["message"]
            except (ValueError, KeyError, TypeError):
                message = "The service did not answer as expected; try again."
            if answer.status_code >= 500:
                return suite_errors.error_response(503, "dependency_unavailable", message, {"dependency": "loadcoach"})
            code = 422 if answer.status_code == 400 else answer.status_code
            return suite_errors.error_response(code, API_CODES.get(code, "bad_request"), message)
        if program == 'weightroom':
            await in_step()
        said = 'Saved on the control node. The node will receive these locations when it reconnects.' if answer.status_code == 202 else 'Saved.'
        return JSONResponse({'said': said, 'changed': sorted(asked)})

    async def model_files_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/settings/model-files`: save one node's model storage path, `{"node", "models_folder"}`, and
        `models_storage_folder` only to change or clear the retired second folder."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage settings.")
        try:
            body = json.loads(await request.body() or b'{}')
        except ValueError:
            body = None
        if not isinstance(body, dict) or not isinstance(body.get('node'), str) or not all(
                isinstance(body.get(name, ''), str) for name in ('models_folder', 'models_storage_folder')):
            return suite_errors.error_response(400, "bad_request", "Send node and models_folder as text.")
        saved = await save_file_locations(person, body['node'], {name: body[name] for name in ('models_folder', 'models_storage_folder') if name in body})
        if saved[0] != 200:
            return suite_errors.error_response(422, "validation_failed", saved[1], {"fields": {"models_folder": saved[1]}}) if saved[0] == 422 \
                else suite_errors.error_response(saved[0], API_CODES.get(saved[0], "bad_request"), saved[1])
        return JSONResponse({'said': saved[1]})

    async def save_file_locations(person: Person, machine: str, typed: dict[str, str]) -> tuple[int, str]:
        """Check and send one node's model storage paths: `(200, what to say)`, or a status and why not."""
        locations = {name: typed[name].strip() for name in ("models_folder", "models_storage_folder") if name in typed}
        locations.setdefault("models_folder", "")
        if any(path and not path.startswith("/") for path in locations.values()):
            return 422, "The model storage path must be a full path, or empty."
        endpoint = '/turnstile/artifacts/settings' if machine == 'front' else "/turnstile/machines/" + quote(machine, safe="") + "/settings/loadcoach"
        answer = await ask("POST", endpoint, person.key, json=locations)
        if answer.status_code not in (200, 202):
            try:
                return (422 if answer.status_code == 400 else answer.status_code), answer.json()["error"]["message"]
            except (ValueError, KeyError, TypeError):
                return 503, "The service did not answer as expected; try again."
        return 200, ('Saved. Control node file locations are available now.' if machine == 'front' else
                     'Saved on the control node. The node will receive these paths when it reconnects; restart its compute service to apply them.' if answer.status_code == 202 else
                     'Saved. Restart LoadCoach on that machine to apply the file paths.')

    async def settings_page(request: Request, person: Person, said: str = "", failed: bool = False, typed_in: dict | None = None, opened: str = "", settings_section: str = "", **unused) -> Response:
        """Every settings group is a React console page now (phase 11): a Jinja form that lands here, or an old
        address, is sent there with its message and node."""
        if 'manage-settings' not in person.can:
            return page(request, 'refused.html', person, status=403, why='Your account may not manage settings.')
        section = settings_section or request.path_params.get('section', 'general')
        if section not in settings_views.PAGES:
            return page(request, 'refused.html', person, status=404, why='That settings page does not exist.')
        if section == 'machine':
            return go('/settings/machine?' + urlencode({'said': said} if said else {}))
        if section == 'history':
            return await settings_history_page(request, person)
        typed = typed_in or {}
        query = {'said': said or request.query_params.get('said', ''), 'failed': '1' if failed else '',
                 'file_machine': typed.get('file_machine', '') or request.query_params.get('file_machine', ''),
                 'machine': typed.get('machine', '') or request.query_params.get('machine', '') if section == 'downloads' else ''}
        return go(settings_views.PAGES[section][1] + '?' + urlencode({name: value for name, value in query.items() if value}))

    async def image_settings_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/settings/image`: the platform preview policy — whether people may opt in to adult Civitai previews
        (`allowed`), whether that differs from the file (`changed`) and whether downloads are on (`downloads`; without
        them there is no policy to set). `POST {"adult_previews": true|false}` saves it at once."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "You may not manage image settings.")
        if request.method == 'POST':
            try:
                body = json.loads(await request.body() or b'{}')
            except ValueError:
                body = None
            if not isinstance(body, dict) or not isinstance(body.get('adult_previews'), bool):
                return suite_errors.error_response(400, "bad_request", "Send adult_previews as true or false.")
            answer = await ask('POST', '/loadcoach/settings/turnstile', person.key or '', json={'image_adult_previews': body['adult_previews']})
            if not answer.is_success:
                return suite_errors.error_response(answer.status_code if answer.status_code < 500 else 503,
                                                   API_CODES.get(answer.status_code, 'dependency_unavailable'), answer.json()['error']['message'])
            return JSONResponse({'said': 'Image settings saved.'})
        preferences = await api_fetch(person, '/mirrorwall/preferences')
        if isinstance(preferences, Response):
            return preferences
        report = await ask('GET', '/loadcoach/settings', person.key or '')
        changed = any(row.get('changed') for program in (report.json().get('programs', []) if report.is_success else [])
                      if program['program'] == 'turnstile' for row in program['settings'] if row['name'] == 'image_adult_previews')
        return JSONResponse({'downloads': platform().downloads, 'allowed': bool(preferences.get('adult_previews_allowed')), 'changed': changed},
                            headers={'Cache-Control': 'no-store'})

    async def change_file_locations(request: Request, person: Person) -> Response:
        """Validate and save the selected node's model storage root, from a form (scripts and tests; the page uses the API).

        The retired second folder is sent only when the form shows it, so that it can be cleared."""
        if 'manage-settings' not in person.can:
            return page(request, 'refused.html', person, status=403, why='Your account may not manage settings.')
        form = await typed(request)
        machine = form.get("file_machine", "")
        status, message = await save_file_locations(person, machine, form)
        return go("/settings?file_machine=" + quote(machine, safe="") + ("&failed=1" if status != 200 else "") + "&said=" + quote(message))

    def node_choice_view(row: dict[str, Any]) -> dict[str, Any]:
        """One node in the Compute nodes navigator: its state as a person reads it, and its lifecycle."""
        state = 'monitoring stopped' if row.get('lifecycle') == 'retired' else \
            'not answering' if row.get('state') == 'ready' and row.get('status_live') is False else row.get('state', '')
        changed = row.get('lifecycle_changed') or None
        return {'name': row['name'], 'hostname': row.get('hostname') or '', 'state': state, 'lifecycle': row.get('lifecycle') or 'active',
                'configured': row.get('configured', True) is not False, 'gpus': len(row['cards']) if isinstance(row.get('cards'), list) else None,
                'lifecycle_changed': {'by': changed.get('changed_by', ''), 'at': settings_views.instant(changed.get('changed_at'))} if changed else None}

    async def compute_nodes_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/compute-nodes?machine=`: every registered node (`nodes`) and the chosen one's controls (`node`):
        GPUs and host RAM, inference runtimes, its own settings in purpose sections, the machine key and lifecycle.
        A retired or unconfigured node has lifecycle only (`editable` false). Secret fields are never reported."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Compute node settings require manage-settings.")
        machines_answer = await ask("GET", "/turnstile/machines?include_retired=1", person.key or '')
        if machines_answer.status_code == 403:
            return suite_errors.error_response(403, "forbidden", "Compute node settings require manage-settings.")
        if not machines_answer.is_success:
            return suite_errors.error_response(503, "dependency_unavailable", "Compute node inventory is unavailable. Try again.", {"dependency": "turnstile"})
        choices = machines_answer.json().get("machines", [])
        selected = request.query_params.get("machine") or (choices[0]['name'] if choices else '')
        body: dict[str, Any] = {'nodes': [node_choice_view(row) for row in choices], 'machine': selected,
                                'may_pair': 'superuser' in person.can, 'may_restart': 'restart-services' in person.can, 'node': None}
        if not choices:
            return JSONResponse(body, headers={'Cache-Control': 'no-store'})
        chosen = next((row for row in body['nodes'] if row['name'] == selected), None)
        if chosen is None:
            return suite_errors.error_response(404, "not_found", "That compute node is not configured.")
        editable = chosen['lifecycle'] != 'retired' and chosen['configured']
        body['node'] = {'editable': editable}
        if not editable:
            return JSONResponse(body, headers={'Cache-Control': 'no-store'})
        base = "/turnstile/machines/" + quote(selected, safe="")
        settings_answer, engine_answer, cards, known = await asyncio.gather(
            ask("GET", base + "/settings", person.key or ''), ask("GET", base + "/engines", person.key or ''),
            ask("GET", base + "/cards", person.key or ''), ask("GET", base + "/machine-key", person.key or ''))
        if settings_answer.status_code not in (200, 503):
            return suite_errors.error_response(settings_answer.status_code, API_CODES.get(settings_answer.status_code, 'bad_request'),
                                               settings_answer.json()["error"]["message"])
        found = settings_answer.json() if settings_answer.is_success else {"programs": []}
        hidden = {"engines", "llama_server", "disabled_gpus", "engine_gpus", "gpus", "models", "hub_token_file", "toollocker_runs_on_front",
                  "front_tasks", "front_toollocker"}  # the last two: names before the rename, still in older node reports
        resource_names = ("card_margin", "host_ram_headroom_mib", "gpu_host_ram_mib", "host_ram_limit_mib", "disable_ram_offload")
        resources: dict[str, Any] = {}
        llama: list[dict[str, Any]] = []
        engine_setting = next((setting for program in found["programs"] if program["program"] == "loadcoach"
                               for setting in program["settings"] if setting["name"] == "engines"), None)
        pending_engines = engine_setting["changed"]["value"] if engine_setting and engine_setting.get("changed") else None
        engines = []
        for entry in engine_answer.json().get("engines", []) if engine_answer.is_success else []:
            pending = (pending_engines or {}).get(entry["id"], {})
            active = entry.get("settings", {"enabled": entry["enabled"], "executable": entry["executable"]})
            configured = {field["name"]: pending.get(field["name"], active.get(field["name"], field.get("default"))) for field in entry["schema"]["node"]}
            engines.append({'id': entry['id'], 'label': entry['label'], 'available': bool(entry.get('available')), 'enabled': bool(entry.get('enabled')),
                            'why': entry.get('why') or '', 'pending': bool(pending_engines is not None and configured != active),
                            'fields': [{key: field[key] for key in ('name', 'label', 'type', 'minimum', 'maximum') if key in field} for field in entry["schema"]["node"]],
                            'configured': configured})
        for program in found["programs"]:
            if program["program"] == "loadcoach":
                for setting in program["settings"]:
                    if setting["name"] in resource_names:
                        resources[setting["name"]] = setting
                    elif setting['name'] == 'model_defaults':
                        llama.append(setting)
                program["settings"] = [setting for setting in program["settings"] if setting["name"] not in hidden | set(resources) | {'model_defaults'}]
        gpu: dict[str, Any] = {'error': '', 'cards': [], 'engines': [], 'engine_gpus': {}, 'missing_disabled': []}
        if cards.is_success:
            from loadcoach.gpu_type import is_integrated
            inventory = cards.json()
            gpu.update({'engines': [{'id': one['id'], 'label': one['label']} for one in inventory.get('engines', [])],
                        'engine_gpus': inventory.get('engine_gpus', {}), 'missing_disabled': inventory.get('missing_disabled', []),
                        'cards': [{'id': device['id'], 'key': device.get('key', device['id']), 'description': device.get('description') or '',
                                   'vendor': device.get('vendor') or '', 'pci': device.get('pci') or '', 'models': device.get('models', []),
                                   'disabled': bool(device.get('disabled')), 'compatible_engines': device.get('compatible_engines', [])}
                                  for device in inventory.get('cards', []) if not is_integrated(device)]})  # older workers list integrated graphics
        else:
            gpu['error'] = f"GPU controls are unavailable (HTTP {cards.status_code}). Check LoadCoach on {selected}."
        key = known.json() if known.status_code == 200 else None
        body['node'].update({
            'pending': bool(found.get('pending', False)), 'pending_error': found.get('pending_error', '') or '', 'gpu': gpu,
            'resources': [settings_views.row_view(resources[name], 'loadcoach') for name in resource_names if name in resources],
            'llama': [settings_views.row_view(setting, 'loadcoach') for setting in llama],
            'engines': engines, 'engine_error': '' if engine_answer.is_success else 'Engine controls require a matching LoadCoach update.',
            # Model files comes first and open, as the fixed card it was on the Jinja page.
            'sections': sorted(({**section, 'open': True} if section['title'] == 'Model files' else section
                                for section in settings_views.sections_view(found['programs'], compute_node=True)),
                               key=lambda section: section['title'] != 'Model files'),
            'machine_key': {'changed': settings_views.instant(key.get('changed')), 'rotation_days': key.get('rotation_days', 0),
                            'next_rotation': settings_views.instant(key.get('next_rotation')), 'last_error': key.get('last_error') or ''} if key else None})
        return JSONResponse(body, headers={'Cache-Control': 'no-store'})

    async def compute_body(request: Request, person: Person) -> dict[str, Any] | Response:
        """A Compute nodes JSON body naming its node, or the refusal to send back."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Compute node settings require manage-settings.")
        try:
            body = json.loads(await request.body() or b'{}')
        except ValueError:
            body = None
        if not isinstance(body, dict) or not isinstance(body.get('machine'), str) or not body['machine']:
            return suite_errors.error_response(400, "bad_request", "Send the node as machine.")
        return body

    def refused_by(answer: Any) -> Response:
        """A node or Turnstile refusal in the suite's shape."""
        try:
            message = answer.json()["error"]["message"]
        except (ValueError, KeyError, TypeError):
            message = "The service did not answer as expected; try again."
        if answer.status_code >= 500:
            return suite_errors.error_response(503, "dependency_unavailable", message)
        code = 422 if answer.status_code == 400 else answer.status_code
        return suite_errors.error_response(code, API_CODES.get(code, 'bad_request'), message)

    async def compute_lifecycle_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/compute-nodes/lifecycle {"machine", "state": active|disabled|retired}`: saved on the control
        node, so the node itself need not answer."""
        body = await compute_body(request, person)
        if isinstance(body, Response):
            return body
        messages = {"active": "Node enabled for new work.",
                    "disabled": "Node disabled for new work. Telemetry remains visible; existing work can finish.",
                    "retired": "Node retired and hidden from telemetry. Historical logs are preserved."}
        if body.get('state') not in messages:
            return suite_errors.error_response(400, "bad_request", "Choose active, disabled or retired.")
        answer = await ask("POST", "/turnstile/machines/" + quote(body['machine'], safe="") + "/lifecycle", person.key or '', json={"state": body['state']})
        return JSONResponse({'said': messages[body['state']]}) if answer.is_success else refused_by(answer)

    async def compute_gpus_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/compute-nodes/gpus {"machine", "disabled": [card keys], "engines": {engine: [card keys]}}`:
        exclusions and per-runtime assignments. Exclusions and assignments of cards missing now are kept."""
        body = await compute_body(request, person)
        if isinstance(body, Response):
            return body
        disabled, wanted = body.get('disabled', []), body.get('engines', {})
        if not isinstance(disabled, list) or not isinstance(wanted, dict) or not all(isinstance(one, list) for one in wanted.values()):
            return suite_errors.error_response(400, "bad_request", "Send disabled as a list and engines as lists of cards.")
        base = "/turnstile/machines/" + quote(body['machine'], safe="")
        found = await api_fetch(person, base + "/cards")
        if isinstance(found, Response):
            return found
        policy = dict(found.get('engine_gpus', {}))
        detected = {key for card in found['cards'] for key in (card['id'], card.get('key', card['id']))}
        for engine in found.get('engines', []):
            if engine['id'] in wanted:
                policy[engine['id']] = list(dict.fromkeys([*wanted[engine['id']], *(card for card in policy.get(engine['id'], []) if card not in detected)]))
        payload: dict[str, Any] = {'disabled_gpus': list(dict.fromkeys([*disabled, *found["missing_disabled"]]))}
        if wanted:
            payload['engine_gpus'] = policy
        answer = await ask("POST", base + "/cards", person.key or '', json=payload)
        return JSONResponse({'said': 'Saved. GPU assignments apply to all models and benchmarks on this node.'}) if answer.status_code == 200 else refused_by(answer)

    async def compute_engine_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/compute-nodes/engines {"machine", "engine", "options": {field: value}}` saves one runtime's
        paths and limits, checked before they are sent; `{"machine", "engine", "do": "reset"}` puts back the file's."""
        body = await compute_body(request, person)
        if isinstance(body, Response):
            return body
        engine_id, options_typed = body.get('engine'), body.get('options', {})
        if not isinstance(engine_id, str) or not isinstance(options_typed, dict):
            return suite_errors.error_response(400, "bad_request", "Send the engine and its options.")
        try:
            selected_engine = engine_for(engine_id)
        except ValueError as problem:
            return suite_errors.error_response(404, "not_found", str(problem))
        base = "/turnstile/machines/" + quote(body['machine'], safe="")
        reported = await api_fetch(person, base + "/settings")
        if isinstance(reported, Response):
            return reported
        entries = next((row["settings"] for row in reported["programs"] if row["program"] == "loadcoach"), [])
        current = next((row for row in entries if row["name"] == "engines"), None)
        configured = dict((current["changed"]["value"] if current.get("changed") else current["value"]) or {}) if current else {}
        if body.get('do') == 'reset':
            configured.pop(engine_id, None)
            file_engine = (current.get("file") or {}).get(engine_id) if current else None
            if file_engine is not None:
                configured[engine_id] = file_engine
            asked: dict[str, Any] = {"engines": configured or None}
            if engine_id == "llama_cpp":
                asked["llama_server"] = None
        else:
            try:
                options: dict[str, Any] = {}
                for field in selected_engine.schema()["node"]:
                    name, typed_value = field["name"], options_typed.get(field["name"])
                    if field["type"] == "boolean":
                        options[name] = typed_value is True
                    elif field["type"] == "integer":
                        options[name] = int(typed_value if typed_value not in (None, '') else 0)
                    else:
                        options[name] = str(typed_value or '').strip()
                from engines import checked_installations
                checked_installations({engine_id: options}, "llama-server")
            except (TypeError, ValueError) as problem:
                return suite_errors.error_response(422, "validation_failed", str(problem))
            configured[engine_id] = options
            asked = {"engines": configured}
            if engine_id == "llama_cpp":
                asked["llama_server"] = options["executable"]
        answer = await ask("POST", base + "/settings/loadcoach", person.key or '', json=asked)
        return JSONResponse({'said': 'Saved. Engine settings apply after LoadCoach restarts.' if body.get('do') != 'reset'
                             else 'The file value is back. It applies after LoadCoach restarts.'}) if answer.is_success else refused_by(answer)

    async def compute_machine_key_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/compute-nodes/machine-key {"machine"}` replaces the node's key once the node accepts it;
        with `"rotation_days"` (0–3650, 0 for never) it saves the rotation schedule instead."""
        body = await compute_body(request, person)
        if isinstance(body, Response):
            return body
        machine = body['machine']
        path = "/turnstile/machines/" + quote(machine, safe="") + "/machine-key"
        if 'rotation_days' in body:
            days = body['rotation_days']
            if not isinstance(days, int) or isinstance(days, bool) or not 0 <= days <= 3650:
                return suite_errors.error_response(422, "validation_failed", "Rotation days must be a whole number from 0 through 3650.",
                                                   {"fields": {"rotation_days": "Use a whole number from 0 through 3650."}})
            answer = await ask("POST", path, person.key or '', json={"rotation_days": days})
            return JSONResponse({'said': "Scheduled key rotation disabled." if days == 0 else f"Machine key will rotate every {days} days."}) \
                if answer.is_success else refused_by(answer)
        answer = await ask("POST", path, person.key or '')
        return JSONResponse({'said': f"A new machine key is in use on the control node and {machine}. The old one counts for ten more minutes."}) \
            if answer.status_code == 200 else refused_by(answer)

    async def compute_pair_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/compute-nodes/pair`: a one-time code that lets a GPU node join, and the command to run there."""
        if "superuser" not in person.can:
            return suite_errors.error_response(403, "forbidden", "Adding a GPU node requires the superuser ability.")
        code, expires = pairing.make_code(Path(settings.data), person.name)
        console = (pairing.proxied_console_url(settings.host, request.url.hostname or "", request.url.port)
                   or pairing.console_url(request.url.hostname or "", settings.port))
        return JSONResponse({"code": code, "expires": settings_views.instant(expires), "command": pairing.command(console, code)},
                            headers={'Cache-Control': 'no-store'})

    pairing_failures: dict[str, list[float]] = {}

    async def pair_node(request: Request) -> Response:
        """Let a GPU node join with a one-time code: it is given its name, its machine key and turnstile's address.

        Optional wake_mac and wake_address save validated Wake-on-LAN settings for this node.
        No sign-in: the code is the permission. Ten wrong codes from one address in ten minutes
        and that address waits. The node is recorded at the address its request came from.
        """
        client = request.client.host if request.client else ""
        now = time.time()
        recent = [moment for moment in pairing_failures.get(client, []) if now - moment < 600]
        if len(recent) >= 10:
            return JSONResponse({"error": {"message": "Too many wrong codes from here. Wait ten minutes, then make a new code."}}, status_code=429)
        try:
            body = await request.json()
            code, wanted, offered = str(body.get("code", "")), str(body.get("name", "")), str(body.get("address", ""))
        except (ValueError, AttributeError):
            return JSONResponse({"error": {"message": "Send JSON with the pairing code."}}, status_code=400)
        if not pairing.take_code(Path(settings.data), code):
            pairing_failures[client] = recent + [now]
            return JSONResponse({"error": {"message": "That code is wrong, used or out of date. Make a new one on the console."}}, status_code=403)
        try:
            wake = pairing.wake_values(body.get('wake_mac'), body.get('wake_address'))
        except ValueError as problem:
            return JSONResponse({'error': {'message': str(problem)}}, status_code=400)
        # Seen from here is what turnstile can reach; the node's own word counts only from this machine itself.
        address = offered if client in pairing.LOOPBACK and offered else client
        if not pairing.valid_address(address):
            return JSONResponse({"error": {"message": "The node's address could not be told."}}, status_code=400)
        joined = pairing.join(Path(settings.path), address, wanted, voice=body.get("voice") is True, **wake)
        extra = {}
        if body.get("voice") is True:
            from weightroom.bootstrap import voice_service_identity
            extra["voice_key"] = voice_service_identity(Path(settings.path), joined["name"])
        if joined["changed"] and (Path(settings.path).parent / "voice-gateway.toml").is_file():
            restarting = pairing.restart_later(("turnstile.service", "voice-gateway.service", "weightroom.service"))
        else:
            restarting = pairing.restart_later() if joined["changed"] else False
        suite_log.emit("nodes.paired", f"GPU node {joined['name']} paired from {address}", node=joined["name"], stderr=True)
        return JSONResponse({"name": joined["name"], "machine_key": joined["machine_key"], "restarting": restarting,
                             "front": f"http://{pairing.url_host(pairing.lan_address() if settings.host in pairing.LOOPBACK else request.url.hostname or pairing.lan_address())}:8442", **extra})

    def tool_sets_tried(config: dict[str, Any], remotes: dict[str, Any]) -> list[str]:
        """The tool sets Try a tool offers: each remote server's own set, Docs and Web when they are on, and the named sets."""
        return list({**{row['toolset']: {} for row in remotes.get('remote_status', {}).get('servers', []) if row.get('toolset') and not row.get('shadowed')},
                     **({'docs': {}} if config.get('docs_url') else {}), **config.get('toolsets', {}),
                     **({'web': {}} if config.get('web_search_provider') in ('searxng', 'hosted') else {})})

    async def tools_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/tools`: the tool service for the React Tools page: when it last reported and its call timeout,
        its servers, the tools' levels (`tools`, each with its server's level and the level chosen for it), the tool sets,
        the sets Try a tool offers, the recorded tool descriptions, the tool settings in purpose sections, and for a
        superuser the site-managed remote MCP servers (`remote`) and the web search credential (`web_credentials`).
        Saved keys are never reported, only whether one is saved and when.

        `POST /api/v1/tools` saves the levels (`{"do": "levels", "levels": {tool: level}}`, a blank level is the
        server's) or the tool sets (`{"do": "toolsets", "sets": {name: [tools]}}`, the whole list), as one ToolLocker
        setting each. A set without tools, or a name that is not lowercase letters, digits and dashes, is 422."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage tools.")
        if request.method == 'POST':
            try:
                body = json.loads(await request.body() or b'{}')
            except ValueError:
                body = None
            if not isinstance(body, dict) or body.get('do') not in ('levels', 'toolsets'):
                return suite_errors.error_response(400, "bad_request", "Send do as levels or toolsets.")
            if body['do'] == 'levels':
                levels = body.get('levels')
                if not isinstance(levels, dict) or not all(isinstance(name, str) and value in ('', 'normal', 'sensitive', 'restricted') for name, value in levels.items()):
                    return suite_errors.error_response(422, "validation_failed", "A tool's level is normal, sensitive or restricted, or blank for its server's.")
                asked: dict[str, Any] = {"tool_levels": {name: value for name, value in levels.items() if value}}
            else:
                sets = body.get('sets')
                if not isinstance(sets, dict) or not all(isinstance(tools, list) and all(isinstance(one, str) for one in tools) for tools in sets.values()):
                    return suite_errors.error_response(400, "bad_request", "Send sets as an object of tool lists.")
                for name, tools in sets.items():
                    if not NAME.fullmatch(name):
                        return suite_errors.error_response(422, "validation_failed", f"{name}: a tool set's name is lowercase letters, digits and dashes.",
                                                           {"fields": {name: "Lowercase letters, digits and dashes."}})
                    if not [one for one in tools if one.strip()]:
                        return suite_errors.error_response(422, "validation_failed", f"{name}: a tool set needs at least one tool. Remove it to take it away.",
                                                           {"fields": {name: "List at least one tool."}})
                asked = {"toolsets": {name: {"tools": [one.strip() for one in tools if one.strip()]} for name, tools in sets.items()}}
            answer = await ask("POST", "/loadcoach/settings/toollocker", person.key or '', json=asked)
            if answer.status_code != 200:
                return service_refusal(answer, 'toollocker')
            return JSONResponse({'said': 'Saved. The ToolLocker takes it on within a few seconds.'})
        try:
            found = await api_fetch(person, '/loadcoach/tools')
        except ServiceUnavailable:
            found = {'program': None, 'tools': []}
        if isinstance(found, Response):
            return found
        program = found['program'] or {}
        rows = program.get('settings', [])
        config = {entry['name']: entry['value'] for entry in rows}
        reported = await ask('GET', '/loadcoach/settings', person.key or '')
        programs = settings_views.filtered(reported.json().get('programs', []), 'tools') if reported.is_success else []
        for one in programs:
            one['settings'] = [row for row in one['settings'] if row['name'] not in ('toolsets', 'tool_levels', 'remote_servers')]
        from weightroom.remote_views import context as remote_context
        remotes = await remote_context(tool_http, person)
        servers = config.get('servers', {})
        levels = config.get('tool_levels', {})
        changed = {row['name']: bool(row.get('changed')) for row in rows}
        remote = None
        if remotes.get('remote_admin'):
            status = remotes['remote_status']
            remote = {'available': bool(status.get('available')), 'label': remotes['remote_contract'].label,
                      'credential_label': remotes['remote_credential'].label,
                      'fields': [{'name': field.name, 'label': field.label, 'kind': field.kind, 'choices': list(field.choices or ()), 'default': field.default}
                                 for field in remotes['remote_fields']],
                      'servers': [{**row, 'credential': {'saved': bool(row.get('credential', {}).get('saved')),
                                                         'changed': settings_views.instant(row.get('credential', {}).get('changed'))}}
                                  for row in status.get('servers', [])]}
        return JSONResponse({
            'seen': settings_views.instant(program.get('seen')) if program else None,
            'call_timeout': config.get('call_timeout', 120),
            'servers': [{'name': name, 'description': server.get('description') or '', 'level': server.get('level', 'normal'),
                         'target': server.get('url') or ' '.join(server.get('command', []))} for name, server in servers.items()],
            'server_source': next((row.get('source', 'settings/toollocker.toml') for row in rows if row['name'] == 'servers'), 'settings/toollocker.toml'),
            'tools': [{'name': tool['name'], 'server_level': servers.get(tool['name'].split('__')[0], {}).get('level', 'normal'),
                       'level': levels.get(tool['name'], ''), 'schema': tool['schema']} for tool in found['tools']],
            'toolsets': {name: toolset.get('tools', []) for name, toolset in config.get('toolsets', {}).items()},
            'changed': {'tool_levels': changed.get('tool_levels', False), 'toolsets': changed.get('toolsets', False)},
            'try_sets': tool_sets_tried(config, remotes),
            'sections': settings_views.sections_view(programs, THIRD_PARTY_SERVICES),
            'may_restart': 'restart-services' in person.can,
            'remote': remote,
            'web_credentials': settings_views.credentials_view(remotes['web_credentials'], remotes['web_key_status']) if remote is not None else None,
        }, headers={'Cache-Control': 'no-store'})

    async def tools_message_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/tools/message`: one MCP message of Try a tool (`initialize`, `tools/list` or `tools/call`),
        sent as the signed-in person to all their tools or one tool set (`toolset`), with an optional
        `mcp-session-id`, `x-loadcoach-trace` and `x-loadcoach-sensitivity`. ToolLocker's JSON-RPC answer comes back
        whole as `answer`, with its MCP session as `session`; a refusal is ToolLocker's status and message. The
        person's key is never exposed."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, "forbidden", "You may not manage tools.")
        try:
            body = json.loads(await request.body() or b'{}')
            message, toolset = body['message'], body.get('toolset', '')
            if (not isinstance(message, dict) or message.get('method') not in ('initialize', 'tools/list', 'tools/call')
                    or not isinstance(toolset, str) or (toolset and not NAME.fullmatch(toolset))):
                raise ValueError
            headers = {'authorization': f'Bearer {person.key}'}
            for name in ('mcp-session-id', 'x-loadcoach-trace', 'x-loadcoach-sensitivity'):
                if value := body.get(name):
                    if not isinstance(value, str):
                        raise ValueError
                    headers[name] = value
        except (ValueError, KeyError, TypeError, AttributeError):
            return suite_errors.error_response(400, "bad_request", "Send a valid tool message and tool set.")
        try:
            answer = await tool_http.post('/mcp' + ('/' + toolset if toolset else ''), json=message, headers=headers)
            found = answer.json()
        except (httpx.HTTPError, ValueError):
            return suite_errors.error_response(503, "dependency_unavailable", "ToolLocker is not answering.", {"dependency": "toollocker"})
        if not answer.is_success:
            said = found.get('error') if isinstance(found, dict) else None
            message_text = said if isinstance(said, str) else said.get('message') if isinstance(said, dict) else None
            status = 503 if answer.status_code >= 500 else answer.status_code
            return suite_errors.error_response(status, API_CODES.get(status, "bad_request"), message_text or f"ToolLocker said {answer.status_code}.")
        return JSONResponse({'answer': found, 'session': answer.headers.get('mcp-session-id', '')}, headers={'cache-control': 'no-store'})

    async def cards_page(request: Request, person: Person) -> Response:
        """Keep existing GPU bookmarks pointing to their controls in Settings."""
        if 'manage-settings' not in person.can:
            return Response('You may not manage GPUs.', status_code=403)
        said = request.query_params.get('said', '')
        return go('/compute-nodes' + ('?said=' + quote(said) if said else '') + '#manage-gpus')

    def settings_asked(program: str, settings: list[dict[str, Any]], form: dict[str, str], models: list[str]) -> dict[str, Any]:
        """What one program's typed form changes: only what differs from what holds now, or the one setting `reset` takes away.

        Raises ValueError saying why; a `settings_views.BadSetting` also names the setting."""
        profile_reset = program == "voice" and form.get("reset", "").startswith(("profiles.", voice_settings.GREETING_PREFIX))
        asked = voice_settings.profile_change(settings, form, models) if program == "voice" else {}
        if program == 'voice':
            asked.update(voice_settings.greeting_change(settings, form))
        if program == "voice-gateway":
            asked = voice_settings.gateway_change(settings, form, models)
        if form.get("reset") and not profile_reset:
            asked = {form["reset"]: None}
        elif program == "weightroom" and "third-party-services-present" in form:
            selected = [name for name, _ in THIRD_PARTY_SERVICES if f"third-party-{name}" in form]
            current = next((setting for setting in settings if setting["name"] == "third_party_services"), None)
            holds = current and (current["changed"]["value"] if current["changed"] else current["value"])
            if current and selected != list(holds):
                asked["third_party_services"] = selected
        for setting in settings if not form.get("reset") else []:
            if program == "voice" and setting["name"] == "profiles":
                continue
            if program == "voice-gateway" and setting["name"] in voice_settings.HERMES_FIELDS:
                continue
            if program == "weightroom" and setting["name"] == "third_party_services":
                continue
            holds = setting["changed"]["value"] if setting["changed"] else setting["value"]
            typed_value = form.get("value-" + setting["name"])
            plain_text = setting_labels.describe(setting, program)["editor"] == "text"
            unchanged = typed_value == holds if plain_text else typed_value is not None and typed_value.strip() == written(holds).strip()
            if setting["when"] == "file" or typed_value is None or unchanged:
                continue
            try:
                asked[setting["name"]] = typed_value if plain_text else read_value(typed_value, isinstance(holds, dict))
            except ValueError as why:
                raise settings_views.BadSetting(setting["name"], str(why)) from why
        return asked

    async def change_settings(request: Request, person: Person) -> Response:
        """Save what was typed for one program's settings, or take one change away. Only what differs from what holds now is sent."""
        program, submitted = request.path_params["program"], await typed_lists(request)
        form = {name: values[-1] for name, values in submitted.items()}
        voice_return = program in ('voice', 'voice-gateway')
        selected_machine = form.get("machine", "") or (first_node(person) if program == 'voice' else '')
        node_return = bool(selected_machine) or program in ("loadcoach", "spotter")
        async def compute_nodes_back(request: Request, person: Person, said: str = "", failed: bool = False, **unused: Any) -> Response:
            """Compute nodes is a React page now (phase 11): a refused node form goes back there with its message."""
            return go('/compute-nodes?' + urlencode({'machine': selected_machine or first_node(person), 'said': said, **({'failed': '1'} if failed else {})}))
        async def voice_back(request: Request, person: Person, said: str = "", failed: bool = False, **unused: Any) -> Response:
            """Voice settings is a React page now (phase 11): a refused Voice form goes back there with its message."""
            return go('/system/voice?' + urlencode({'said': said, **({'failed': '1'} if failed else {})}))
        render_settings = voice_back if voice_return else compute_nodes_back if node_return else settings_page
        destination = '/system/voice' if voice_return else '/compute-nodes' if node_return else '/settings'
        if selected_machine and program not in ("loadcoach", "spotter", 'voice', 'machines'):
            return Response("Only LoadCoach and Spotter use a host selection.", status_code=400)
        settings_path = ("/turnstile/machines/" + quote(selected_machine, safe="") + "/settings"
                         if selected_machine else "/loadcoach/settings")
        settings_return = form.get('return_to', '')
        if not node_return and not voice_return and settings_return in settings_views.RETURNS:
            destination = settings_return
            if settings_return.startswith('/settings/'):
                async def render_settings(request, person, *args, **kwargs):
                    """Render operation feedback on the selected settings surface."""
                    return await settings_page(request, person, *args, settings_section=settings_return.rsplit('/', 1)[-1], **kwargs)
        if settings_return == '/settings/downloads' and program == 'loadcoach' and selected_machine:
            destination = '/settings/downloads'
            async def render_settings(request, person, *args, **kwargs):
                """Render operation feedback on the selected settings surface."""
                return await settings_page(request, person, *args, settings_section='downloads', **kwargs)
        destination_query = "machine=" + quote(selected_machine or first_node(person), safe="") + "&" if node_return else ""
        found = await fetch(request, person, settings_path)
        if isinstance(found, Response):
            return found
        settings = next((one["settings"] for one in found["programs"] if one["program"] == program), [])
        models = []
        if program in ("voice", "voice-gateway"):
            catalog = await fetch(request, person, "/v1/models")
            if isinstance(catalog, Response):
                return catalog
            models = [model["id"] for model in catalog["data"]]
        try:
            asked = settings_asked(program, settings, form, models)
        except ValueError as why:
            return await render_settings(request, person, str(why), failed=True, typed_in=form, opened=program)
        if not asked:
            return go(f"{destination}?{destination_query}open={quote(program)}&said=" + quote("Nothing was changed."))
        if program == 'voice-gateway' and asked.get('telephone') is not None:
            try:
                voice_settings.validate_telephone(asked['telephone'])
            except ValueError as why:
                return await render_settings(request, person, str(why), failed=True, typed_in=form, opened=program)
        target = settings_path + "/" + quote(program, safe="")
        answer = await ask("POST", target, person.key, json=asked)
        if answer.status_code not in (200, 202):
            return await render_settings(request, person, answer.json()["error"]["message"], failed=True, typed_in=form, opened=program)
        if program == 'weightroom':
            await in_step()
        message = 'Saved on the control node. The node will receive these locations when it reconnects.' if answer.status_code == 202 else 'Saved.'
        return go(f"{destination}?{destination_query}open={quote(program)}&said=" + quote(message))

    # ---- chat -------------------------------------------------------------------------------
    #
    # Conversations and their tasks are hosted here, with their own chat-only database.
    # Compute is reached only for authorization, model requests, and request-log details.

    async def tool_chat_web_page(request: Request, person: Person) -> Response:
        """`/chat/tools` and `/chat/tools/NUMBER`: the React page (phase 11), once the account may use Tool chat (`use-tools` and
        a visible ToolLocker tool) and the conversation is its own; otherwise the refusal page, 503 when ToolLocker is not answering."""
        if person.me.get('tool_chat_error'):
            return page(request, 'refused.html', person, status=503, why=person.me['tool_chat_error'])
        if not person.me.get('tool_chat'):
            return page(request, 'refused.html', person, status=403, why='Tool chat needs use-tools and at least one visible ToolLocker tool.')
        ref = request.path_params.get('ref')
        if ref:
            talk = await ask('GET', '/loadcoach/tool-conversations/' + quote(ref, safe=''), person.key or '', params={'peek': '1'})
            if not talk.is_success:
                return page(request, 'refused.html', person, status=talk.status_code, why=talk.json()['error']['message'])
        return web_console.index(request)

    async def tool_chat_index_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/chat/tools`: the caller's tool conversations (`id`, `title`, `updated` in UTC) and the models that may
        propose tool calls. 403 without `use-tools` or a visible ToolLocker tool, 503 when ToolLocker is not answering."""
        from turnstile.extractions import PRIVATE
        if person.me.get('tool_chat_error'):
            return suite_errors.error_response(503, 'dependency_unavailable', person.me['tool_chat_error'], {'dependency': 'toollocker'})
        if not person.me.get('tool_chat'):
            return suite_errors.error_response(403, 'forbidden', 'Tool chat needs use-tools and at least one visible ToolLocker tool.')
        listed = await api_fetch(person, '/loadcoach/tool-conversations')
        if isinstance(listed, Response):
            return listed
        return JSONResponse({
            'conversations': [{'id': str(one['id']), 'title': one['title'], 'updated': utc_text(one.get('updated', ''))} for one in listed['conversations']],
            'models': [name for name, options in person.me.get('chat', {}).get('models', {}).items() if options.get('tools')],
        }, headers=PRIVATE)

    async def tool_chat_api(request: Request, person: Person) -> Response:
        """Tool chat's operations, passed to LoadCoach's tool conversations with the caller's session key:
        `POST /api/v1/chat/tools` starts a conversation (`id`); `GET /api/v1/chat/tools/tools?toolset=` lists the caller's
        tools and narrowing sets; `GET /api/v1/chat/tools/{ref}` reads one (`messages`, `pending`, `tool_state`); `POST` to it
        renames (`title`) or deletes (`delete: true`) it; `POST /api/v1/chat/tools/{ref}/actions` runs a tool (`direct`), asks a
        model (`say`), decides a proposed call (`decision`) or stops the task (`stop`). Answers are private and not stored."""
        from turnstile.extractions import PRIVATE
        if request.method == 'POST' and request.headers.get('x-loadcoach-log', '').lower() == 'off':
            return JSONResponse({'error': {'message': 'Tool chat requires logging; omit X-LoadCoach-Log: off.', 'type': 'tool_chat_error', 'code': 'unsupported_parameter'}}, 400, headers=PRIVATE)
        operation=request.path_params.get('operation','').strip('/')
        if operation and not re.fullmatch(r'(tools|[0-9]+(?:/actions)?)', operation):
            return JSONResponse({'error':{'message':'No such tool chat operation.', 'type':'tool_chat_error', 'code':'not_found'}},404,headers=PRIVATE)
        target='/loadcoach/tool-conversations'+('/'+operation if operation else '')
        answer=await ask(request.method,target,person.key,content=await request.body(),params=[*request.query_params.multi_items(), *([("peek", "1")] if request.method == "GET" else [])],
                         headers={'content-type':'application/json'})
        return JSONResponse(answer.json(),answer.status_code,headers=PRIVATE)

    async def collection_models(person: Person) -> tuple[list[str], list[str], str]:
        """The caller's local embedders and answer models for Collections, and why there are none when compute is not answering."""
        try:
            catalogue = await ask('GET', '/v1/models', person.key or '')
        except ServiceUnavailable:
            return [], [], 'Compute is unavailable. Saved sources remain on the control node; indexing and queries need compute.'
        if not catalogue.is_success:
            return [], [], 'The model catalogue is unavailable. Saved sources remain on the control node.'
        models = [m for m in catalogue.json()['data'] if m.get('owned_by') == 'loadcoach']
        answering = [m['id'] for m in models if not m.get('embedding') and not m.get('rerank') and not any(
            m.get('capabilities', {}).get(skill) for skill in ('video_generation', 'image_generation', 'audio', 'classifier', 'rerank'))]
        return [m['id'] for m in models if m.get('embedding')], answering, ''

    async def collection_web_page(request: Request, person: Person) -> Response:
        """`/collections/ID` and `/collections/ID/sources/CHUNK`: the React pages (phase 11), once the collection (and the excerpt)
        is known to be the caller's; anyone else's keeps its 404 page."""
        path = '/loadcoach/collections/' + quote(request.path_params['collection'], safe='')
        if 'chunk' in request.path_params:
            path += '/sources/' + quote(request.path_params['chunk'], safe='')
        answer = await ask('GET', path, person.key or '')
        if answer.status_code != 200:
            return page(request, 'refused.html', person, status=answer.status_code, why=answer.json()['error']['message'])
        return web_console.index(request)

    async def collections_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/collections`: the caller's collections (at most `limit`, their content limit), each with its readiness, source and chunk counts,
        the inventory totals, the local embedders and the sensitivity levels a new collection may take.
        `GET /api/v1/collections/{collection}`: one collection with its sources and embedding space, the embedders and answer
        models it can use and the caller's content limits. Collections are owner-private, even from administrators."""
        number = request.path_params.get('collection')
        embedders, answer_models, unavailable = await collection_models(person)
        if number:
            found = await api_fetch(person, '/loadcoach/collections/' + quote(number, safe=''))
            if isinstance(found, Response):
                return found
            return JSONResponse({'collection': found, 'embedders': embedders, 'answer_models': answer_models, 'unavailable': unavailable,
                                 'content_limits': content_limits.for_user(person)}, headers={'cache-control': 'no-store'})
        listing = await api_fetch(person, '/loadcoach/collections')
        if isinstance(listing, Response):
            return listing
        rows = []
        for item in listing['collections']:
            detail = await api_fetch(person, '/loadcoach/collections/' + quote(item['id'], safe=''))
            if isinstance(detail, Response):
                return detail
            rows.append(detail)
        inventory = evaluation_views.collection_workspace(rows)
        maximum = person.me.get('max_sensitivity', 'normal')
        levels = ['normal', 'sensitive', 'restricted']
        keys = ('id', 'title', 'level', 'model_label', 'state', 'state_label', 'tone', 'document_count', 'ready_count', 'chunk_count')
        limit = content_limits.for_user(person)['collections_per_account']
        return JSONResponse({'collections': [{key: row.get(key) for key in keys} for row in inventory['rows']], 'limit': limit,
                             'sources': inventory['sources'], 'ready': inventory['ready'], 'attention': inventory['attention'],
                             'embedders': embedders, 'levels': levels[:levels.index(maximum) + 1] if maximum in levels else [],
                             'unavailable': unavailable}, headers={'cache-control': 'no-store'})

    async def collections_change_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/collections` `{"do": "create", "title", "level", "model"}` creates a collection (`id` in the answer).
        `POST /api/v1/collections/{collection}` with `do` one of `upload` (`name`, base64 `data`), `index`, `cancel` or
        `delete_document` (`document`), `rebuild` (`model`, `confirmed: "yes"`), `delete_collection` or `query` (`question`,
        `minimum` 0 to 1, optional answer `model`; the answer's `result` holds the answer, excerpts and request numbers).
        A refusal keeps LoadCoach's message, with its request `diagnostics` in `details`."""
        try:
            form = json.loads(await request.body() or b'{}')
            action = str(form.get('do', ''))
        except (ValueError, AttributeError):
            return suite_errors.error_response(400, 'bad_request', 'Send a JSON object with "do".')
        number = request.path_params.get('collection')
        root = '/loadcoach/collections' + ('/' + quote(number, safe='') if number else '')
        method, suffix = 'POST', ''
        body: dict[str, Any] = {}
        if action == 'create' and not number:
            body = {key: str(form.get(key, '')) for key in ('title', 'level', 'model')}
        elif action == 'upload' and number:
            suffix, body = '/documents', {key: str(form.get(key, '')) for key in ('name', 'data')}
        elif action in ('index', 'cancel', 'delete_document') and number:
            suffix = '/documents/' + quote(str(form.get('document', '')), safe='')
            if action == 'delete_document':
                method = 'DELETE'
            else:
                suffix += '/' + action
        elif action == 'delete_collection' and number:
            method = 'DELETE'
        elif action == 'rebuild' and number:
            if form.get('confirmed') != 'yes':
                return suite_errors.error_response(400, 'bad_request', 'Confirm clearing the vectors before rebuilding.')
            body = {'model': str(form.get('model', ''))}
        elif action == 'query' and number:
            try:
                minimum = float(form.get('minimum', .65))
                if not 0 <= minimum <= 1:
                    raise ValueError()
            except (ValueError, TypeError):
                return suite_errors.error_response(400, 'bad_request', 'Enter a numeric minimum similarity.')
            suffix, body = '/query', {'question': str(form.get('question', '')), 'minimum': minimum, 'model': str(form.get('model', ''))}
        else:
            return suite_errors.error_response(400, 'bad_request', 'Unknown collection action.')
        try:
            answer = await ask(method, root + suffix, person.key or '', json=body)
        except ServiceUnavailable:
            return suite_errors.error_response(503, 'dependency_unavailable', 'The collection service is not answering; nothing was changed.')
        if not answer.is_success:
            try:
                problem = answer.json()['error']
            except (ValueError, KeyError, TypeError):
                problem = {'message': 'The collection service did not answer as expected; try again.'}
            status = answer.status_code if answer.status_code < 500 else 503
            return suite_errors.error_response(status, API_CODES.get(status, 'bad_request'), problem['message'],
                                               {'diagnostics': problem['diagnostics']} if problem.get('diagnostics') else None)
        if action == 'query':
            return JSONResponse({'result': answer.json()}, headers={'cache-control': 'no-store'})
        said = {'create': 'Collection created.', 'upload': 'Source uploaded. Select Index / retry to index it.', 'index': 'Indexing started.',
                'cancel': 'Indexing cancelled.', 'delete_document': 'Source deleted.', 'delete_collection': 'Collection deleted.',
                'rebuild': 'Embedding space reset. Index each source again.'}[action]
        return JSONResponse({'said': said, **({'id': answer.json()['id']} if action == 'create' else {})})

    async def collection_source_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/collections/{collection}/sources/{chunk}`: one retained excerpt (`source`: its text, page or line, chunk,
        digest and generation) with its collection, only to the collection's owner."""
        found = await api_fetch(person, '/loadcoach/collections/' + quote(request.path_params['collection'], safe='') + '/sources/'
                                + quote(request.path_params['chunk'], safe=''))
        return found if isinstance(found, Response) else JSONResponse(found, headers={'cache-control': 'no-store'})

    async def collection_download(request: Request, person: Person) -> Response:
        """Download an original source only through its owner-scoped API."""
        path='/loadcoach/collections/'+quote(request.path_params['collection'],safe='')+'/documents/'+quote(request.path_params['document'],safe='')
        answer=await ask('GET',path,person.key)
        return Response(answer.content,status_code=answer.status_code,headers={key:value for key,value in answer.headers.items()
            if key in ('content-type','content-disposition','cache-control','x-content-type-options')})

    async def workflow_web_page(request: Request, person: Person) -> Response:
        """`/workflows/ID`: the React page (phase 11), once the run is known to be the caller's; anyone else's keeps its 404 page."""
        answer = await ask('GET', '/loadcoach/workflows/' + quote(request.path_params['workflow'], safe=''), person.key or '')
        if answer.status_code != 200:
            return page(request, 'refused.html', person, status=answer.status_code, why=answer.json()['error']['message'])
        return web_console.index(request)

    async def workflows_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/workflows`: the caller's research-to-draft runs (each with its stage `group`, label, next action and
        collection), the counts, the built-in and saved prompt versions, the collections and the local text models a new run
        may use. `GET /api/v1/workflows/{workflow}`: one run with its outputs, sources, frozen configuration and attempts.
        Runs and prompts are owner-private, even from administrators."""
        number = request.path_params.get('workflow')
        collections = await api_fetch(person, '/loadcoach/collections')
        if isinstance(collections, Response):
            return collections
        if number:
            run = await api_fetch(person, '/loadcoach/workflows/' + quote(number, safe=''))
            if isinstance(run, Response):
                return run
            return JSONResponse({'workflow': evaluation_views.workflow_summary(run, collections['collections'])}, headers={'cache-control': 'no-store'})
        listed = await api_fetch(person, '/loadcoach/workflows')
        if isinstance(listed, Response):
            return listed
        workspace = evaluation_views.workflow_workspace(listed['workflows'], collections['collections'])
        models: list[str] = []
        unavailable = ''
        try:
            catalog = await ask('GET', '/v1/models', person.key or '')
            if catalog.is_success:
                models = [m['id'] for m in catalog.json()['data'] if m.get('owned_by') == 'loadcoach' and m.get('local_model_guard')
                          and not m.get('embedding') and not m.get('rerank') and not any(m.get('capabilities', {}).get(skill) for skill in (
                              'video_generation', 'image_generation', 'audio', 'classifier', 'rerank'))]
            else:
                unavailable = 'The model catalogue is unavailable. Saved prompts and outputs remain on the control node.'
        except ServiceUnavailable:
            unavailable = 'Compute is unavailable. Saved prompts and outputs remain on the control node; generation needs compute.'
        keys = ('id', 'title', 'question', 'collection', 'collection_title', 'group', 'state', 'state_label', 'tone', 'next_action', 'search')
        return JSONResponse({
            'workflows': [{key: row.get(key) for key in keys} for row in workspace['rows']],
            'counts': {key: workspace[key] for key in ('count', 'review', 'attention', 'completed')},
            'prompts': [*listed['builtins'], *listed['prompts']],
            'collections': [{key: item.get(key) for key in ('id', 'title', 'level')} for item in collections['collections']],
            'models': models, 'unavailable': unavailable,
        }, headers={'cache-control': 'no-store'})

    async def workflows_change_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/workflows` `{"do": "create", "title", "question", "collection", "research_model", "draft_model",
        "research_prompt", "draft_prompt", "minimum"}` creates a run (`id` in the answer); `{"do": "prompt", "name", "kind",
        "body"}` saves the next version of a prompt. `POST /api/v1/workflows/{workflow}` with `do` one of `start`, `cancel`,
        `usage`, `accept` (with `step`) or `delete` acts on one run. A refusal keeps LoadCoach's message."""
        try:
            form = json.loads(await request.body() or b'{}')
            action = str(form.get('do', ''))
        except (ValueError, AttributeError):
            return suite_errors.error_response(400, 'bad_request', 'Send a JSON object with "do".')
        number = request.path_params.get('workflow')
        root, method = '/loadcoach/workflows', 'POST'
        body: dict[str, Any] = {}
        if action == 'create' and not number:
            body = {key: str(form.get(key, '')) for key in ('title', 'question', 'collection', 'research_model', 'draft_model', 'research_prompt', 'draft_prompt')}
            try:
                body['minimum'] = float(form.get('minimum', .65))
                if not 0 <= body['minimum'] <= 1:
                    raise ValueError()
            except (ValueError, TypeError):
                return suite_errors.error_response(400, 'bad_request', 'Enter a similarity from 0 to 1.')
        elif action == 'prompt' and not number:
            root += '/prompts'
            body = {key: str(form.get(key, '')) for key in ('name', 'kind', 'body')}
        elif number and action in ('start', 'cancel', 'usage', 'accept', 'delete'):
            root += '/' + quote(number, safe='')
            if action == 'delete':
                method = 'DELETE'
            else:
                body = {'action': action, **({'step': str(form.get('step', ''))} if action == 'accept' else {})}
        else:
            return suite_errors.error_response(400, 'bad_request', 'Unknown workflow action.')
        try:
            answer = await ask(method, root, person.key or '', json=body)
        except ServiceUnavailable:
            return suite_errors.error_response(503, 'dependency_unavailable', 'The workflow service is not answering; nothing was changed.')
        if not answer.is_success:
            return service_refusal(answer, 'workflows', 'The workflow service did not answer as expected; try again.')
        said = {'create': 'Workflow created. Review its configuration, then select Start research.', 'prompt': 'Prompt version saved.',
                'start': 'Step started.', 'cancel': 'Current step cancelled.', 'usage': 'Usage refreshed.', 'delete': 'Workflow deleted.',
                'accept': f"{str(form.get('step', '')).capitalize()} accepted."}[action]
        return JSONResponse({'said': said, **({'id': answer.json()['id']} if action == 'create' else {})})

    CHAT_REF = web_console.CONVERSATION_REF  # a kept conversation's number, or a temporary one's after "t"

    def service_refusal(answer: httpx.Response, dependency: str, unclear: str = "The service did not answer as expected; try again.") -> JSONResponse:
        """A service's refusal in the suite's error shape, for the console's JSON: its 400 is 422 `validation_failed`,
        and 5xx is 503 `dependency_unavailable` naming `dependency`."""
        try:
            message = answer.json()["error"]["message"]
        except (ValueError, KeyError, TypeError):
            message = unclear
        if answer.status_code >= 500:
            return suite_errors.error_response(503, "dependency_unavailable", message, {"dependency": dependency})
        status = 422 if answer.status_code == 400 else answer.status_code
        return suite_errors.error_response(status, API_CODES.get(status, "bad_request"), message)

    def chat_refusal(answer: httpx.Response) -> JSONResponse:
        """A conversation service refusal in the suite's error shape."""
        return service_refusal(answer, "chat", "The conversation service did not answer as expected; try again.")

    def utc_text(instant: str) -> str:
        """A conversation's `updated`, kept as the control node's local time without a zone, as UTC with its offset."""
        try:
            return datetime.fromisoformat(instant).astimezone(timezone.utc).isoformat(timespec="seconds")
        except (TypeError, ValueError):
            return instant

    async def chat_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/chat`: Text chat's conversation rail, newest first, and what its composer offers.

        `models` are the text models and roles this account may chat with (`plugin` marks a plugin agent),
        `preferred_model` the account's or the site's default chat model, `temporary` whether a conversation
        that is not kept may be started, and `limits` the account's attachment limits."""
        listed = await ask("GET", "/loadcoach/conversations", person.key)
        if not listed.is_success:
            return chat_refusal(listed)
        allowed = chat_models(person)
        plugin_ids = {row["id"] for row in plugins.models(person.me)}
        preferred = next((name for name in (person.me.get("choices", {}).get("chat_model"), settings.default_chat_model) if name in allowed), "")
        limits = content_limits.for_user(person)
        return JSONResponse({
            "conversations": [{"id": one["id"], "title": one["title"], "updated": utc_text(one["updated"]), "temporary": bool(one.get("temporary"))}
                              for one in listed.json()["conversations"]],
            "models": [{"id": name, "plugin": name in plugin_ids} for name in allowed],
            "preferred_model": preferred,
            "temporary": "unlogged" in person.can and bool(person.me.get("chat", {}).get("unlogged", False)),
            "limits": {name: limits[name] for name in ("chat_max_files", "chat_max_file_mib", "chat_max_total_mib", "chat_max_text_kib")},
        }, headers={"cache-control": "no-store"})

    async def chat_start_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/chat`: start a conversation with its first message and set the answer going; 201 `{id}`.

        The body is the conversation service's: `content`, `model`, and optionally `compare_model`, `system`,
        `thinking`, `sampling`, `session_mode`, `temporary` and `attachments` (`[{name, data}]`, base64)."""
        answer = await ask("POST", "/loadcoach/conversations", person.key, content=await request.body(), headers={"content-type": "application/json"})
        if not answer.is_success:
            return chat_refusal(answer)
        return JSONResponse(answer.json(), status_code=201, headers={"cache-control": "no-store"})

    async def chat_conversation_api(request: Request, person: Person) -> Response:
        """One conversation of one's own: `GET` it (`peek=1` leaves it where it is in the rail), `POST` a new
        title or how it is answered, `DELETE` it; `POST …/messages` says more, asks again, edits the last
        message or continues (`do`), and `POST …/stop` stops the answer on its way, keeping what has come."""
        ref = request.path_params["ref"]
        if not CHAT_REF.fullmatch(ref):
            return suite_errors.error_response(404, "not_found", "You have no such conversation.")
        action = request.url.path.rsplit("/", 1)[-1] if request.url.path.endswith(("/messages", "/stop")) else ""
        target = "/loadcoach/conversations/" + ref + ("/" + action if action else "")
        sending = request.method == "POST"
        answer = await ask(request.method, target, person.key,
                           params={"peek": "1"} if request.method == "GET" and request.query_params.get("peek") == "1" else {},
                           **({"content": await request.body(), "headers": {"content-type": "application/json"}} if sending else {}))
        if not answer.is_success:
            return chat_refusal(answer)
        return JSONResponse(answer.json(), status_code=answer.status_code, headers={"cache-control": "no-store"})

    async def chat_stream_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/chat/{ref}/stream`: the answer on its way, as server-sent events, each with all of it so far.

        Each event holds `state`, `content`, `reasoning` (and `plugin_events` from a plugin agent), or for a
        comparison `answers`, one per model with its `model` and `done`. An event named `done` says the answer
        is kept and the conversation can be read again; with no answer on its way it comes at once."""
        ref = request.path_params["ref"]
        if not CHAT_REF.fullmatch(ref):
            return suite_errors.error_response(404, "not_found", "You have no such conversation.")
        # ASGITransport buffers a StreamingResponse, so the hosted stream is read directly.
        scope = {**request.scope, "path_params": {"ref": ref}, "headers": [(b"authorization", f"Bearer {person.key}".encode())]}
        coming = await conversations.state.follow(Request(scope))
        if not isinstance(coming, StreamingResponse):
            return chat_refusal(httpx.Response(coming.status_code, content=bytes(coming.body)))

        async def events() -> AsyncIterator[str]:
            """Pass each step on as it is written; if the stream breaks, say done so the page reads the conversation again."""
            ended = False
            try:
                async for frame in coming.body_iterator:
                    text = frame.decode() if isinstance(frame, bytes) else str(frame)
                    ended = ended or text.startswith("event: done")
                    yield text
            except (httpx.HTTPError, ValueError):
                pass
            if not ended:
                yield "event: done\ndata: {}\n\n"

        return StreamingResponse(events(), media_type="text/event-stream", headers={"cache-control": "no-cache, no-store", "x-accel-buffering": "no"})

    async def chat_web_page(request: Request, person: Person) -> Response:
        """A conversation's own address, `/chat/NUMBER` (or `tNUMBER`), answered by the console's Text chat."""
        if not CHAT_REF.fullmatch(request.path_params["ref"]):
            return page(request, "refused.html", person, status=404, why="There is no such page.")
        return web_console.index(request)

    # ---- the event log ----------------------------------------------------------------------

    USAGE_FILTERS = ("start", "end", "user", "group", "model", "node", "level", "source", "outcome", "group_by", "timezone",
                     "input_rate", "output_rate")

    async def usage_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/usage`: the caller's scoped usage report for the React Usage page.

        It passes the page's own address (`start`, `end`, `user`, `group`, `model`, `node`, `level`,
        `source`, `outcome`, `group_by`, `timezone`, `input_rate`, `output_rate`) to `/loadcoach/usage`;
        calendar days default to the server's zone and the mock rates to the shipped settings. The
        page itself prices the report with the rates in its address, so changing a rate asks nothing.
        """
        params = {key: request.query_params[key] for key in USAGE_FILTERS if request.query_params.get(key)}
        params.setdefault("timezone", settings.timezone or "UTC")
        params.setdefault("input_rate", settings.mock_input_rate)
        params.setdefault("output_rate", settings.mock_output_rate)
        found = await api_fetch(person, '/loadcoach/usage', params=params)
        return found if isinstance(found, Response) else JSONResponse(found)

    async def allowances_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/allowances`: the spending allowances one may see, as LoadCoach's report gives them (`mode`,
        `window_label`, `rows`, `compute_synchronized`, `legacy_records`, `unattributed_keys`), and, for one who may
        manage settings, the allowance settings in purpose sections (`sections`, saved through `POST /api/v1/settings/{program}`).

        `POST /api/v1/allowances` with `{"scope", "subject", "amount"}` replaces one target's allowance (0 disables
        it); an amount that is not a finite number from 0 to 1,000,000,000 is 422, a target one may not manage 403."""
        if request.method == 'POST':
            try:
                body = json.loads(await request.body() or b'{}')
            except ValueError:
                body = None
            if not isinstance(body, dict) or not isinstance(body.get('scope'), str) or not isinstance(body.get('subject'), str):
                return suite_errors.error_response(400, "bad_request", "Send the target's scope and subject, and an amount.")
            amount = body.get('amount')
            if isinstance(amount, bool) or not isinstance(amount, int | float) or not math.isfinite(amount):
                return suite_errors.error_response(422, "validation_failed", "Allowance must be a number of USD; zero disables it.",
                                                   {"fields": {"amount": "Enter a number of USD."}})
            answer = await ask('POST', '/loadcoach/allowances', person.key or '',
                               json={'scope': body['scope'], 'subject': body['subject'], 'amount': amount})
            if not answer.is_success:
                return service_refusal(answer, 'turnstile')
            return JSONResponse({'said': 'Saved.' if amount else 'Allowance disabled.'}, headers={'Cache-Control': 'no-store'})
        report = await api_fetch(person, '/loadcoach/allowances')
        if isinstance(report, Response):
            return report
        sections: list[dict[str, Any]] = []
        if 'manage-settings' in person.can:
            inventory = await api_fetch(person, '/loadcoach/settings')
            if isinstance(inventory, Response):
                return inventory
            programs = []
            for program in control_node_programs(inventory['programs']):
                rows = [row for row in program['settings'] if (definition := catalog_entry(program['program'], row['name'])) and
                        (definition.page == 'allowances' or row['name'] == 'alert_allowance_percent')]
                if rows:
                    programs.append({**program, 'settings': rows})
            sections = settings_views.sections_view(programs, THIRD_PARTY_SERVICES)
        return JSONResponse({**report, 'sections': sections, 'may_restart': 'restart-services' in person.can},
                            headers={'Cache-Control': 'no-store'})

    async def log_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/log`: authorized events and the selected event's exact trace context, for the
        React Event log; with `export=csv` the result window, with `export=json` the selected event.

        It reads the page's own address (`q`, `q_field`, `kind`, `what`, `user`, `group`, `model`,
        `trace`, `start`, `end`, `node`, `limit`, `period`, `before`, `selected`, `view`), so a bookmarked
        `/log?…` opens the same view it did before the page moved.
        """
        from weightroom import log_views

        asked = request.query_params
        exporting = asked.get('export') in ('csv', 'json')
        wanted = {key: asked[key].strip() for key in log_views.FILTERS if asked.get(key, '').strip()}
        limit, _ = controls(asked, 100)
        going_back = {'before': asked['before']} if asked.get('before') else {}
        params = {**wanted, **going_back, 'timezone': settings.timezone or 'UTC', 'limit': limit, 'order': 'time'}
        layout = 'table' if asked.get('view') == 'table' else 'traces'
        period = asked.get('period', '') if asked.get('period') in ('15', '60', '1440') else ''
        if period and not wanted.get('start') and not wanted.get('end'):
            params['start'] = datetime.fromtimestamp(time.time() - int(period) * 60).astimezone().isoformat()
        found = await api_fetch(person, '/loadcoach/events', params=params)
        if isinstance(found, Response):
            return found
        events = found['events'][::-1]
        query = {**wanted, 'limit': limit, **going_back}
        if layout == 'table':
            query['view'] = layout
        if period:
            query['period'] = period
        selected = next((event for event in events if str(event['id']) == asked.get('selected')), None)
        if asked.get('selected') and selected is None:
            try:
                number = int(asked['selected'])
            except ValueError:
                return suite_errors.error_response(400, 'bad_request', 'Choose a valid event number.', {'field': 'selected'})
            record = await api_fetch(person, f'/loadcoach/events/{number}')
            if isinstance(record, Response):
                return record
            selected = record['entry']
        selected = selected or next((event for event in events if event.get('what') == 'failed'), events[0] if events else None)
        if exporting:
            if asked['export'] == 'csv':
                content, media, filename = log_views.export_csv(events), 'text/csv', 'ai-logs.csv'
            else:
                content = json.dumps(log_views.metadata(selected), ensure_ascii=False, indent=2) if selected else '{}'
                media, filename = 'application/json', 'ai-event.json'
            return Response(content, media_type=media,
                            headers={'Content-Disposition': f'attachment; filename="{filename}"', 'Cache-Control': 'no-store'})
        context, context_error = None, False
        if layout == 'traces' and selected and log_views.context_trace(selected):
            trace = await api_fetch(person, '/loadcoach/events', params={'trace': log_views.context_trace(selected), 'limit': 1000})
            if isinstance(trace, Response):
                context_error = True
            else:
                context = trace['events']
                if not any(event['id'] == selected['id'] for event in context):
                    context = [selected, *context[-999:]]
        batch = None
        if (not events and not selected and set(wanted) == {'trace'} and not period and not going_back
                and wanted['trace'].startswith(('batch_', 'task_'))):
            retained = await api_fetch(person, '/loadcoach/batches')
            if not isinstance(retained, Response):
                batch = next((item for item in retained['batches'] if item['id'] == wanted['trace']), None)
        zone = settings.timezone or 'UTC'
        answer = JSONResponse(log_views.payload(
            events, query, selected, context, context_error, layout=layout, period=period, wanted=wanted, limit=limit,
            going_back=bool(going_back), batch=log_views.batch_summary(batch, person.name, 'stop' in person.can) if batch else None,
            instants={key: display.input_utc(wanted.get(key, ''), zone) for key in ('start', 'end')}))
        answer.headers['Cache-Control'] = 'no-store'
        return answer

    async def log_choices_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/log/choices`: the values the Event log's filters offer, within the caller's scope."""
        from weightroom import log_views

        found = await api_fetch(person, '/loadcoach/event-choices')
        if isinstance(found, Response):
            return found
        choices = found.get('choices', {})
        return JSONResponse({'nodes': choices.get('node', []), 'models': choices.get('model', []),
                             'kinds': choices.get('kind', []), 'whats': choices.get('what', []),
                             'groups': found.get('groups', []), 'user_groups': found.get('user_groups', {}),
                             'may_choose_user': 'see-log' in person.can,
                             'search_fields': [[group, [list(field) for field in fields]] for group, fields in log_views.SEARCH_FIELDS]},
                            headers={'Cache-Control': 'no-store'})

    async def reliability_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/reliability`: the Reliability report, the last seven days of scored outcomes by model fingerprint and role.

        `q`, `model`, `role`, `fingerprints` (current, all, historical), `issues=1` (only candidates with a fault) and
        `sort` (attention, rate, faults, model) filter the candidates; with a `model`, `issue_candidate`,
        `issue_outcome` (error, timeout, empty) and `issue_page` page the requests behind its faults, 50 at a time.
        Counts follow the caller's log permissions; every recorded instant is an ISO instant in UTC.
        `export=csv` downloads the shown candidates instead.
        """
        from weightroom import reliability_views

        asked = request.query_params
        csv_wanted = asked.get('export') == 'csv'
        report = await api_fetch(person, '/loadcoach/reliability',
                                 params={**{key: asked[key] for key in ('model', 'role') if asked.get(key)},
                                         **({'include_issues': '1'} if asked.get('model') and not csv_wanted else {})})
        if isinstance(report, Response):
            return report
        quality = await api_fetch(person, '/loadcoach/quality')
        if isinstance(quality, Response):
            return quality
        view = reliability_views.workspace(report, quality['rows'], asked)
        offline = bool(report.get('compute_unavailable', False))
        if csv_wanted:
            return Response(reliability_views.export_csv(view['rows'], offline), media_type='text/csv',
                            headers={'Content-Disposition': 'attachment; filename="reliability.csv"', 'Cache-Control': 'no-store'})
        choices = await api_fetch(person, '/loadcoach/event-choices')
        models = [] if isinstance(choices, Response) else choices.get('choices', {}).get('model', [])

        def instant(at: object) -> str | None:
            """A recorded epoch as an ISO instant in UTC."""
            return datetime.fromtimestamp(at, timezone.utc).isoformat() if isinstance(at, (int, float)) and not isinstance(at, bool) else None

        rows = [{**{key: value for key, value in row.items() if key not in ('issue_requests', 'epoch')}, 'last_at': instant(row.get('last_at'))}
                for row in view['rows']]
        issues = view['issue_view']
        if issues is not None:
            issues = {**issues, 'rows': [{**one, 'at': instant(one.get('at'))} for one in issues['rows']]}
        return JSONResponse({'scope': report.get('scope', ''), 'window_days': report.get('window_days', 7),
                             'sample_limit': report.get('sample_limit', 50), 'compute_unavailable': offline,
                             'filters': view['filters'], 'summary': view['summary'], 'rows': rows,
                             'attention': view['attention'], 'quality': view['quality'], 'issues': issues, 'models': models},
                            headers={'Cache-Control': 'no-store'})

    async def reliability_do(request: Request, person: Person) -> Response:
        """Validate and submit a reliability reset or controlled recovery request."""
        form = await typed(request)
        result = await ask('POST', '/loadcoach/reliability', person.key,
                           json={key: form.get(key, '') for key in ('model', 'role', 'fingerprint', 'action')})
        message = ('Reliability reset.' if form.get('action') == 'reset' else 'Recovery check finished: ' + result.json()['reliability']['state'] + '.') if result.status_code == 200 else result.json()['error']['message']
        from weightroom.reliability_views import FILTERS, ISSUE_FILTERS
        query = {key: form.get('filter_' + key, '') for key in (*FILTERS, *ISSUE_FILTERS) if form.get('filter_' + key)}
        query['said'] = message
        if result.status_code != 200:
            query['failed'] = '1'
        return go('/reliability?' + urlencode(query))

    async def entry_web_page(request: Request, person: Person) -> Response:
        """One entry of the log, `/log/NUMBER`: the React page. A request has a page of its own already, so an entry about one leads there."""
        found = await fetch(request, person, f"/loadcoach/events/{request.path_params['number']}")
        if isinstance(found, Response):
            return found
        entry = found["entry"]
        if entry["kind"] == "request":
            return go(f"/requests/{entry.get('of') or entry.get('source') or entry['id']}")  # a request is known by compute's number
        return web_console.index(request)

    async def entry_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/log/NUMBER`: one entry of the log, whole, with the entries that point at it.

        `rest` is whatever else the entry holds, as it is kept; `models` are the local chat models the caller may
        ask about its output (`POST /api/v1/ask`). Every recorded instant is an ISO instant in UTC."""
        from weightroom import request_views

        found = await api_fetch(person, f"/loadcoach/events/{request.path_params['number']}")
        if isinstance(found, Response):
            return found
        entry = found["entry"]
        instant = display.moment(entry.get('at'))
        output = (entry.get('text') or {}).get('output') if isinstance(entry.get('text'), dict) else None
        return JSONResponse({
            'entry': {**{key: entry.get(key) for key in ('id', 'kind', 'what', 'user', 'caller', 'model', 'machine', 'machine_fingerprint')},
                      'at': request_views.instant(entry.get('at'))},
            'record_url': f"/requests/{entry.get('of') or entry.get('source') or entry['id']}" if entry['kind'] == 'request' else '',
            'rest': request_views.entry_rest(entry),
            'output': output.splitlines() if isinstance(output, str) else [],
            'after': [{'id': later['id'], 'at': request_views.instant(later.get('at')), 'kind': later.get('kind', ''), 'what': later.get('what', '')}
                      for later in found.get('after') or []],
            'telemetry_until': instant.isoformat() if instant else '',
            'models': await local_models(person) if output else [],
            'links': {'model': 'manage-models' in person.can, 'output': 'restart-services' in person.can and bool(spotter), 'telemetry': bool(spotter)},
        }, headers={'Cache-Control': 'no-store'})

    async def ask_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/ask`: send a log (or the lines chosen from it, `selection`) and a question (`words`) to a local
        `model`, as this person (the log's end, `most` or 40,000 characters, from where a line begins), and give back its whole answer: `content`, `reasoning`, the request's `number`."""
        try:
            body = await request.json()
        except ValueError:
            return suite_errors.error_response(400, 'bad_request', 'Send the log and the model as JSON.')
        if not isinstance(body, dict):
            return suite_errors.error_response(400, 'bad_request', 'Send the log and the model as JSON.')
        words = str(body.get('words') or '').strip() or "What went wrong here, and what should I try?"
        most = body.get('most')
        log_text = tail(str(body.get('selection') or body.get('log') or ''), most if isinstance(most, int) and most > 0 else ASK_AT_MOST)
        sent = {"model": str(body.get("model") or ""), "messages": [{"role": "system", "content": ASKING}, {"role": "user", "content": f"{words}\n\nThe log:\n{log_text}"}]}
        try:
            # It waits in line like any request, and a model may have to be loaded first, so it is given a long time.
            answer = await loadcoach.post("/v1/chat/completions", json=sent, headers={"authorization": f"Bearer {person.key}"}, timeout=900)
        except httpx.TimeoutException:
            return suite_errors.error_response(504, 'timeout', "No answer after fifteen minutes. The request may still be under way: Status shows it if it is.")
        except httpx.HTTPError:
            raise ServiceUnavailable from None
        if answer.status_code != 200:
            try:
                message = answer.json()["error"]["message"]
            except (ValueError, KeyError, TypeError):
                message = "The model did not answer."
            return suite_errors.error_response(answer.status_code if 400 <= answer.status_code < 500 else 503,
                                               API_CODES.get(answer.status_code, 'dependency_unavailable'), message)
        message = (answer.json().get("choices") or [{}])[0].get("message") or {}  # an answer in another shape is no answer
        return JSONResponse({'content': message.get("content") or "", 'reasoning': message.get("reasoning_content") or "",
                             'number': answer.headers.get("x-loadcoach-request-id"), 'model': sent["model"]}, headers={'Cache-Control': 'no-store'})

    # ---- what the programs on compute printed, and asking a model about it --------------------

    async def local_models(person: Person) -> list[str]:
        """Only permitted local chat LLMs may explain logs; exclude embedders and non-chat models."""
        answer = await ask("GET", "/v1/models", person.key)
        return [model["id"] for model in answer.json()["data"]
                if model.get("owned_by") == "loadcoach" and model.get("capabilities", {}).get("chat")
                and not model.get("embedding")] if answer.status_code == 200 else []

    journal_cache: dict[tuple, dict] = {}  # Bounded, account-scoped snapshots for offline viewing.

    async def output_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/output`: what a program on a node printed (`node`, `source`, the last `lines`, or `before`/`after`
        seconds around `at`), parsed into entries with inferred levels, and the local models that may be asked about it.

        `at` is an ISO instant; one without an offset is read in the server's zone, as older links give it. When the node
        does not answer, the last lines fetched for exactly these filters are given (`offline`, `fetched`); a moment
        that cannot be read, or a source not selected under WeightRoom settings, is `problem`. Instants are UTC."""
        from weightroom.request_views import instant
        from weightroom.system_log_views import workspace as journal_workspace

        if 'restart-services' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Your account needs the restart-services ability to read system logs.')
        asked = request.query_params
        nodes = person.me.get('machines', [])
        selected_node = asked.get('node') or first_node(person)
        if selected_node not in nodes:
            return suite_errors.error_response(404, 'not_found', 'Choose a configured node for system logs.')
        owner = person.me.get('identity') or person.name
        previous = next((value for key, value in reversed(journal_cache.items()) if key[0] == owner), {})
        sources = [name for name in previous.get('sources', ['loadcoach', 'kernel'])
                   if name not in THIRD_PARTY_NAMES or name in settings.third_party_services]
        requested = asked.get('source')
        disabled = requested in THIRD_PARTY_NAMES and requested not in settings.third_party_services
        wanted: dict[str, Any] = {"lines": asked.get("lines") or "200"}
        why = ""
        before, after, moment = 60.0, 15.0, None
        try:
            before, after = float(asked.get("before") or 60), float(asked.get("after") or 15)
            if not all(math.isfinite(value) and value >= 0 for value in (before, after)):
                raise ValueError()
            if asked.get("at"):
                stated = datetime.fromisoformat(asked["at"])
                moment = (stated if stated.tzinfo else stated.replace(tzinfo=zone)).timestamp()  # an offset is kept; a bare time is the server's
                wanted |= {"since": moment - before, "until": moment + after}
        except ValueError:
            before, after, moment, why = 60, 15, None, "The moment is a date and a time, and the seconds before and after are nonnegative numbers."
        if disabled:
            why = f"{requested} is not selected under WeightRoom settings."

        def selected_source() -> str:
            """Choose the requested enabled journal or the available default."""
            return (None if disabled else requested) or ('loadcoach' if 'loadcoach' in sources else sources[0])

        def cache_key() -> tuple[Any, ...]:
            """Keep snapshots private and specific to the source, filters and service policy."""
            return owner, selected_node, source, tuple(sorted(wanted.items())), tuple(settings.third_party_services)

        source, offline = selected_source(), False
        saved: dict[str, Any] = {}
        try:
            now = await ask_spotter("GET", "/spotter/now", person.key,
                                    params={"node": selected_node, "system_services": ",".join(settings.third_party_services)})
            if now.status_code >= 500:
                raise MachineOff
            if now.status_code != 200:
                return suite_errors.error_response(now.status_code, API_CODES.get(now.status_code, 'refused'), now.json()["error"]["message"])
            sources = [service["name"] for service in now.json()["services"]] + ["kernel"]
            source = selected_source()
            if not why:
                printed = await ask_spotter("GET", f"/spotter/services/{quote(source, safe='')}/journal", person.key, params={**wanted, "node": selected_node})
                if printed.status_code >= 500:
                    raise MachineOff
                if printed.status_code == 200:
                    saved = {**printed.json(), 'sources': sources, 'fetched': time.time()}
                    key = cache_key()
                    journal_cache.pop(key, None)
                    journal_cache[key] = saved
                    while len(journal_cache) > 32:
                        journal_cache.pop(next(iter(journal_cache)))
                else:
                    why = printed.json()["error"]["message"]
        except MachineOff:
            offline = True
            if source not in sources:
                sources = [source, *sources]
            if not why:
                saved = journal_cache.get(cache_key(), {})
        models: list[str] = []
        if not offline:
            with suppress(ServiceUnavailable):
                models = await local_models(person)
        lines = saved.get('lines', [])
        return JSONResponse({
            'nodes': nodes, 'node': selected_node, 'sources': sources, 'source': source,
            'lines': str(wanted['lines']), 'at': instant(moment) if moment is not None else '', 'before': before, 'after': after,
            'offline': offline, 'fetched': instant(saved.get('fetched')), 'problem': why, 'command': saved.get('command', ''),
            'journal': journal_workspace(lines, selected_node, source, settings.timezone or display.server_zone()),
            'log': '\n'.join(lines), 'models': models,
        }, headers={'Cache-Control': 'no-store'})

    # ---- users ------------------------------------------------------------------------------

    def account_facts(user: dict) -> dict:
        """What the Users directory says of an account beside its name: a person (it has a password) or a program (keys only),
        whether it is active, invited (a temporary password not yet changed) or disabled, and why it may need looking at."""
        person_like = bool(user["password"])
        admin = any(ability == "superuser" or ability.startswith("manage-") for ability in user.get("can", []))
        attention = [words for when, words in (
            (user["password"] == "temporary", "It has not signed in yet to choose its own password."),
            (person_like and admin and not user["second_step"] and not user.get("passkeys"), "It may manage others but signs in without a second step."),
            (not person_like and not user["keys"], "It has no password and no API key, so nothing can use it."),
        ) if when and user["enabled"]]
        return {"kind": "person" if person_like else "program", "state": "disabled" if not user["enabled"] else "invited" if user["password"] == "temporary" else "active",
                "attention": attention, "custom": bool(user.get("own")), "initials": re.sub(r"[^a-z0-9]", "", user["name"])[:2].upper() or "?"}  # fmt: skip

    def json_form(body: dict[str, Any]) -> dict[str, list[str]]:
        """A console JSON body as the form the account and group pages sent: each field a list of strings.
        True is a ticked box and false or null one left unticked, so the same rules read both."""
        form: dict[str, list[str]] = {}
        for key, value in body.items():
            if value is None or value is False:
                continue
            form[key] = [str(item) for item in value] if isinstance(value, list) else ["on" if value is True else str(value)]
        return form

    async def json_of(request: Request) -> dict[str, Any] | Response:
        """A console JSON body that is an object, or the refusal to send back."""
        try:
            body = json.loads(await request.body() or b"{}")
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return suite_errors.error_response(400, "bad_request", "Send a JSON object.")
        return body

    def secrets_of(made: dict[str, Any]) -> list[dict[str, str]]:
        """The secrets in an answer of LoadCoach's, each with what to call it. They can be seen this one time."""
        return [{"what": what, "secret": made[field]} for what, field in (("Temporary password", "temporary_password"), ("API key", "key"),
                                                                         ("Client secret", "client_secret")) if field in made]

    async def activity_of(person: Person, scope: str, name: str) -> dict[str, Any] | None:
        """An account's or a group's requests per day over the last 30 days and its 24-hour spending against its allowance,
        and for a group its busiest members. Only for someone who may read the log: for anyone else the Usage report would
        answer with their own requests."""
        if "see-log" not in person.can:
            return None
        params = {"period": "30", scope: name, "group_by": "user", "timezone": settings.timezone or "UTC"}
        usage, allowances = await asyncio.gather(ask("GET", "/loadcoach/usage", person.key or "", params=params),
                                                 ask("GET", "/loadcoach/allowances", person.key or ""))
        if not usage.is_success:
            return {"error": "The last 30 days could not be read. Try again."}
        found = usage.json()
        busiest = sorted(({"name": row["name"], "requests": row["requests"]} for row in found["breakdown"] if row["requests"]),
                         key=lambda row: (-row["requests"], row["name"]))[:5]
        return {"days": [day["requests"] for day in found["daily"]], "spend": spend_of(allowances, scope, name),
                **({"busiest": busiest} if scope == "group" else {})}

    def spend_of(allowances: httpx.Response, scope: str, name: str) -> dict[str, Any] | None:
        """What an account or a group spent in the last 24 hours against its allowance, from LoadCoach's /loadcoach/allowances."""
        row = next((one for one in (allowances.json()["rows"] if allowances.is_success else []) if one["scope"] == scope and one["name"] == name), None)
        if not row:
            return None
        share = 100 * row["recorded"] / row["allowance"] if row["allowance"] else 0
        return {"recorded": row["recorded"], "allowance": row["allowance"], "share": min(100.0, share), "near": share >= 90, "manage": bool(row.get("manage"))}

    async def user_web_page(request: Request, person: Person) -> Response:
        """An account's own address, `/users/NAME`: the React Users page, once the account is known to be there."""
        found = await fetch(request, person, f"/loadcoach/users/{quote(request.path_params['name'], safe='')}")
        return found if isinstance(found, Response) else web_console.index(request)

    async def group_web_page(request: Request, person: Person) -> Response:
        """A group's own address, `/groups/NAME`: the React Groups page, once the group is known to be there."""
        found = await fetch(request, person, "/loadcoach/groups")
        if isinstance(found, Response):
            return found
        if not any(one["name"] == request.path_params["name"] for one in found["groups"]):
            return page(request, "refused.html", person, status=404, why=f"There is no group named {request.path_params['name']}.")
        return web_console.index(request)

    async def users_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/users?name=&days=`: every account the one asking may manage (`accounts`), and the chosen one
        (`user`, the first without `name`) with its group, every ability as a tick (`ticks`), the models to choose from,
        its single sign-on and what the one asking may do here (`may`). `days` is the span of the last usage figure."""
        asked = request.query_params
        listing = await api_fetch(person, "/loadcoach/users")
        if isinstance(listing, Response):
            return listing
        accounts = [{**one, **account_facts(one), "keys": [{**key, "created": settings_views.instant(key.get("created"))} for key in one["keys"]]}
                    for one in listing["users"]]
        name = asked.get("name") or (accounts[0]["name"] if accounts else person.name)
        user, known = await asyncio.gather(api_fetch(person, f"/loadcoach/users/{quote(name, safe='')}", params={"days": asked.get("days", "28")}),
                                           api_fetch(person, "/loadcoach/groups"))  # fmt: skip
        for answer in (user, known):
            if isinstance(answer, Response):
                return answer
        assert isinstance(user, dict) and isinstance(known, dict)
        group = next((one for one in known["groups"] if one["name"] == user["group"]), {"can": []})  # its group may have been removed
        # The models to choose from are those the one looking may use, since nobody hands out more. One already chosen stays in the list.
        models = list(dict.fromkeys([*person.me.get("models", []), *user["own"].get("models", [])]))
        sso = await single_sign_on_of(person, name)
        for listed in ("sessions", "offline_grants"):
            sso[listed] = [{**one, "created": settings_views.instant(one.get("created")), "expires": settings_views.instant(one.get("expires"))}
                           for one in sso.get(listed, [])]
        shown = {**user, **account_facts(user), "keys": [{**key, "created": settings_views.instant(key.get("created"))} for key in user["keys"]]}
        return JSONResponse({
            "accounts": accounts, "group_names": listing["groups"], "user": shown,
            "group": {key: group.get(key) for key in ("name", "can", "priority", "max_requests", "max_sensitivity", "tools")},
            "levels": known["levels"], "ticks": tick_list(person, known, user["can"], group["can"]), "models": models, "sso": sso,
            "activity": await activity_of(person, "user", name), "me": person.name,
            "may": {"groups": "manage-groups" in person.can, "log": "see-log" in person.can},
        }, headers={"cache-control": "no-store"})

    async def add_user_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/users {"name", "group", "password": bool, "key": bool, "label"}`: a new account. Its secrets
        come back in `once`, this one time."""
        body = await json_of(request)
        if isinstance(body, Response):
            return body
        name = str(body.get("name") or "").strip()
        asked = {"name": name, "group": str(body.get("group") or ""), "temporary_password": bool(body.get("password")), "key": bool(body.get("key")),
                 "label": str(body.get("label") or "").strip()[:60] or "first"}
        answer = await ask("POST", "/loadcoach/users", person.key or "", json=asked)
        if answer.status_code != 201:
            return service_refusal(answer, "loadcoach")
        return JSONResponse({"said": f"Added {name}.", "name": name, "once": secrets_of(answer.json())}, status_code=201)

    async def single_sign_on_of(person: Person, name: str) -> dict[str, Any]:
        """An account's single sign-on: whether it is on, its registration as an app, and its shared sign-ins."""
        if "manage-users" not in person.can:
            return {}
        told = await issuer.config()
        app, sessions, access = await asyncio.gather(ask("GET", f"/owg/sso/apps/{quote(name, safe='')}", person.key or ""),
                                                     ask("GET", "/owg/sso/sessions", person.key or "", params={"name": name}),
                                                     ask("GET", f"/owg/sso/access/accounts/{quote(name, safe='')}", person.key or ""))
        listed = sessions.json() if sessions.is_success else {}
        return {"on": bool(told.get("issuer")), "issuer": told.get("issuer", ""),
                "app": app.json() if app.status_code == 200 else None,
                "access": access.json()["apps"] if access.status_code == 200 else None,
                "sessions": listed.get("sessions", []), "offline_grants": listed.get("offline_grants", [])}

    def lines_of(value: str) -> list[str]:
        """The non-empty lines of a text area, trimmed."""
        return [line.strip() for line in value.splitlines() if line.strip()]

    async def change_user_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/users/NAME {"do", …}`: one change to an account, as its page's controls send it. `do` is one of
        remove, rename (`name`), keys-add (`label`), keys-remove (`key`), group (`group`), password-new, password-code,
        enabled-yes, enabled-no, email (`email`), sso-save, sso-secret, sso-remove, sso-end (`session`), or save: its
        permissions (`can`), limits (`fewer`, `model`, `max_requests`, `max_sensitivity`, `priority`), tools (`add_tools`,
        `remove_tools`) and, with `apps_listed`, its single sign-on apps (`app`). Answers `said`, the account's `name`
        (new after a rename, null once removed) and any secret made, in `once`."""
        body = await json_of(request)
        if isinstance(body, Response):
            return body
        name, form = request.path_params["name"], json_form(body)
        one = lambda field: form.get(field, [""])[-1].strip()  # noqa: E731
        do, where, key = one("do"), f"/loadcoach/users/{quote(name, safe='')}", person.key or ""
        simple = {"group": {"group": one("group")}, "password-new": {"temporary_password": True}, "password-code": {"second_step": False},
                  "enabled-yes": {"enabled": True}, "enabled-no": {"enabled": False}}  # fmt: skip
        said, now_named = "Saved.", name
        if do == "remove":
            answer = await ask("DELETE", where, key)
            said, now_named = f"Removed {name}.", None
        elif do == "rename":
            answer = await ask("POST", where + "/rename", key, json={"name": one("name")})
            if answer.status_code == 200:
                said, now_named = f"Renamed {name}.", answer.json()["name"]
        elif do == "keys-add":
            answer = await ask("POST", where + "/keys", key, json={"label": one("label")[:60]})
        elif do == "keys-remove":
            answer = await ask("DELETE", f"{where}/keys/{quote(one('key'), safe='')}", key)
        elif do in simple:
            answer = await ask("POST", where, key, json=simple[do])
        elif do == "email":
            answer = await ask("POST", where, key, json={"email": one("email")})
        elif do == "sso-save":  # register the account as an app for single sign-on, or change its registration
            answer = await ask("POST", f"/owg/sso/apps/{quote(name, safe='')}", key, json={
                "title": one("sso_title") or name, "kind": one("sso_kind") or "confidential",
                "redirects": lines_of(one("sso_redirects")), "logout_redirects": lines_of(one("sso_logout")),
                "groups": form.get("sso_group", []), **{field: field in form for field in ("trusted", "sign_in_page", "models", "offline")},
                "home": one("sso_home"), "icon": one("sso_icon"), "description": one("sso_description"),
                "enabled": "sso_off" not in form})
        elif do == "sso-secret":
            answer = await ask("POST", f"/owg/sso/apps/{quote(name, safe='')}/secret", key)
        elif do == "sso-remove":
            answer = await ask("DELETE", f"/owg/sso/apps/{quote(name, safe='')}", key)
        elif do == "sso-end":
            answer = await ask("DELETE", f"/owg/sso/sessions/{quote(one('session'), safe='')}", key)
        elif do == "save":
            # What the account has of its own is kept as one thing, so it is read, changed in part, and sent back whole.
            now, known = await ask("GET", where, key), await ask("GET", "/loadcoach/groups", key)
            answer = known if now.status_code == 200 else now
            if answer.status_code == 200:
                own = {field: value for field, value in now.json()["own"].items() if field in ("add", "remove", "add_tools", "remove_tools")}
                own |= {"models": form.get("model", [])} if "fewer" in form else {}  # fewer models, fewer requests at once, a lower level, a priority of its own
                own |= {field: read(one(field)) for field in ("max_requests", "max_sensitivity", "priority") if one(field)}
                group_can = next((group["can"] for group in known.json()["groups"] if group["name"] == now.json()["group"]), [])
                own |= of_its_own(form.get("can", []), group_can, known.json())
                own |= {field: names_in(one(field)) for field in ("add_tools", "remove_tools")}  # tools shown to it as well as its group's, and hidden
                # A list left empty is left out, so that an account with nothing of its own is its group again. No models at all is something of its own.
                answer = await ask("POST", where, key, json={"own": {field: value for field, value in own.items() if value != [] or field == "models"}})
                if answer.status_code < 300 and "apps_listed" in form:  # the single sign-on apps ticked with its permissions
                    answer = await ask("POST", f"/owg/sso/access/accounts/{quote(name, safe='')}", key, json={"apps": form.get("app", [])})
        else:
            return suite_errors.error_response(400, "bad_request", "Say what to change in do.")
        if answer.status_code >= 300:
            return service_refusal(answer, "loadcoach")
        once = secrets_of(answer.json()) if answer.content else []
        return JSONResponse({"said": "Done." if once else said, "name": now_named, "once": once})

    # ---- groups -----------------------------------------------------------------------------

    def group_facts(group: dict[str, Any]) -> dict[str, Any]:
        """What the Groups directory says of a group beside its name: whether the one looking may change it, and the words its filter matches."""
        state = "read-only" if group.get("why_not") else "editable"
        superuser = "superuser" in group["can"]
        filters = [state, "members" if group["members"] else "empty", *(["superuser"] if superuser else []), *(["second-step"] if group.get("second_step") else [])]
        return {"kind": "group", "state": state, "superuser": superuser, "filters": filters}

    def group_revision(group: dict[str, Any]) -> str:
        """A short fingerprint of a group as kept, so a save from a page opened before another change can be refused (QA-045)."""
        import hashlib
        return hashlib.sha256(json.dumps(group, sort_keys=True, default=str).encode()).hexdigest()[:16]

    async def groups_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/groups?name=`: every group (`groups`) and the chosen one (`group`, the first without `name`) with its
        abilities as ticks, its members' kinds and states, the models to choose from, its content limits as settings rows
        (`limits`), its single sign-on apps (`apps`, null when single sign-on is off or not the asker's to choose), and its
        `revision`, which a save sends back so that one made over a later change is refused."""
        name = request.query_params.get("name", "")
        wanted = [api_fetch(person, "/loadcoach/groups")]
        if "manage-users" in person.can:  # each member's kind and state, beside their name
            wanted.append(ask("GET", "/loadcoach/users", person.key or ""))
        known, *listing = await asyncio.gather(*wanted)
        if isinstance(known, Response):
            return known
        assert isinstance(known, dict)
        groups = [{**one, **group_facts(one)} for one in known["groups"]]
        group = next((one for one in groups if one["name"] == name), None) if name else (groups[0] if groups else None)
        if name and group is None:
            return suite_errors.error_response(404, "not_found", f"There is no group named {name}.")
        chosen: dict[str, Any] | None = None
        if group:
            kept = next(one for one in known["groups"] if one["name"] == group["name"])
            answer = listing[0] if listing else None
            accounts = {one["name"]: {**one, **account_facts(one)} for one in answer.json()["users"]} if isinstance(answer, httpx.Response) and answer.is_success else {}
            models = list(dict.fromkeys([*person.me.get("models", []), *(group["models"] if isinstance(group.get("models"), list) else [])]))
            apps = None  # the single sign-on apps its members may use, when single sign-on is on and the one looking may choose them
            if "manage-groups" in person.can and (await issuer.config()).get("issuer"):
                listed = await ask("GET", f"/owg/sso/access/groups/{quote(group['name'], safe='')}", person.key or "")
                apps = listed.json()["apps"] if listed.status_code == 200 else None
            global_limits = content_limits.for_user()
            limits = [settings_views.row_view({"name": entry.name, "value": (group.get("limits") or {}).get(entry.name, ""), "when": "now", "inherit": True,
                                               "placeholder": f"Inherit: {global_limits[entry.name]}", "ceiling_exempt": "superuser" in group["can"]}, "weightroom")
                      for entry in content_contracts()]  # fmt: skip
            members = [{key: one.get(key) for key in ("name", "kind", "state", "custom", "initials")} for one in
                       (accounts.get(member, {"name": member}) for member in group["members"])]
            chosen = {**group, "ticks": tick_list(person, known, group["can"]), "models_offered": models, "apps": apps, "limits_rows": limits,
                      "members": members, "revision": group_revision(kept), "activity": await activity_of(person, "group", group["name"])}
        return JSONResponse({"groups": groups, "group": chosen, "levels": known["levels"],
                             "may": {"users": "manage-users" in person.can, "add": "manage-groups" in person.can, "log": "see-log" in person.can}},
                            headers={"cache-control": "no-store"})

    async def add_group_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/groups {"name"}`: a new group, which allows nothing until its page is saved."""
        body = await json_of(request)
        if isinstance(body, Response):
            return body
        name = str(body.get("name") or "").strip()
        if not NAME.fullmatch(name):  # it goes into an address, so it is checked before it is sent
            return suite_errors.error_response(422, "validation_failed", "A group name is lowercase letters, digits, dot, dash or underscore, at most 64.",
                                               {"fields": {"name": "Lowercase letters, digits, dot, dash or underscore, at most 64."}})
        # `new`: add only. Without it LoadCoach would replace a group that has this name already.
        answer = await ask("POST", f"/loadcoach/groups/{name}", person.key or "", json={}, params={"new": "1"})
        if answer.status_code != 201:
            return service_refusal(answer, "loadcoach")
        return JSONResponse({"said": f"Added {name}. It allows nothing yet: tick what its members may do, and save.", "name": name}, status_code=201)

    async def change_group_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/groups/NAME {"do", …}`: move-members (`group`), remove, or save the whole group as its page shows
        it: `can`, `every` or `model`, `priority`, `max_sensitivity`, `second_step`, the numbers, `every_tool` or `tools`,
        `limits` ({name: whole number or ""}), `revision` and, with `apps_listed`, `app`. A save over a change made since
        `revision` is refused with 409 and changes nothing."""
        body = await json_of(request)
        if isinstance(body, Response):
            return body
        name, form = request.path_params["name"], json_form({key: value for key, value in body.items() if key != "limits"})
        one = lambda field: form.get(field, [""])[-1].strip()  # noqa: E731
        where, key = f"/loadcoach/groups/{quote(name, safe='')}", person.key or ""
        if one("do") == "move-members":
            answer = await ask("POST", where + "/members", key, json={"group": one("group")})
            if answer.status_code != 200:
                return service_refusal(answer, "loadcoach")
            moved = len(answer.json()["moved"])
            return JSONResponse({"said": f"Moved {moved} member{'' if moved == 1 else 's'} to {answer.json()['group']}.", "name": name})
        if one("do") == "remove":
            answer = await ask("DELETE", where, key)
            if answer.status_code != 200:
                return service_refusal(answer, "loadcoach")
            return JSONResponse({"said": f"Removed {name}.", "name": None})
        if one("do") != "save":
            return suite_errors.error_response(400, "bad_request", "Say what to change in do.")
        answer = await ask("GET", "/loadcoach/groups", key)  # asked for what "superuser" stands for
        if answer.status_code == 200:
            known = answer.json()
            can = set(form.get("can", []))
            made = {
                "can": sorted(can - covered(known) if "superuser" in can else can),  # the one word says them all
                "models": "*" if "every" in form else form.get("model", []),
                "priority": one("priority"),
                "max_sensitivity": one("max_sensitivity"),
                "second_step": "second_step" in form,
                **{number: read(one(number)) for number in ("max_hold", "max_lock", "max_requests", "max_hosted_spend", "session_hours", "offline_days") if one(number)},
                # A body without the tools leaves them out.
                **({"tools": "*" if "every_tool" in form else names_in(one("tools"))} if "tools" in form or "every_tool" in form else {}),
            }
            current = next((group for group in known["groups"] if group["name"] == name), None)
            if one("revision") and current and one("revision") != group_revision(current):
                return suite_errors.error_response(409, "conflict", f"{name} was changed elsewhere after this page opened, so nothing was saved. "
                                                   "Your changes are still here over the latest settings; review them and save again.")
            if isinstance(body.get("limits"), dict):
                try:
                    made["limits"] = {entry.name: int(str(body["limits"][entry.name]).strip()) for entry in content_contracts()
                                      if str(body["limits"].get(entry.name, "")).strip()}
                except ValueError:
                    return suite_errors.error_response(422, "validation_failed", "Content limits must be whole numbers; leave blank to inherit.")
            answer = await ask("POST", where, key, json=made, params={"replace": "1"})  # QA-046
        if answer.status_code == 404:
            return suite_errors.error_response(404, "not_found", f"There is no group named {name}: it was removed, so nothing was saved.")
        if answer.status_code == 200 and "apps_listed" in form:  # the single sign-on apps ticked with its permissions
            answer = await ask("POST", f"/owg/sso/access/groups/{quote(name, safe='')}", key, json={"apps": form.get("app", [])})
        if answer.status_code != 200:
            return service_refusal(answer, "loadcoach")
        return JSONResponse({"said": "Saved.", "name": name})

    # ---- files ------------------------------------------------------------------------------

    file_types = (("", "All files"), ("model", "Models"), ("image", "Images"), ("video", "Video"), ("audio", "Audio"), ("classifier", "Classifier"),
                  ("adapter", "Adapters"), ("projector", "Projectors"))

    def file_address(path: str) -> str:
        """Build the selected node's model-file management address."""
        return "/file?path=" + quote(path, safe="/")

    async def all_files(request: Request, person: Person) -> dict | Response:
        """Files in model storage and on every node."""
        return await fetch(request, person, "/turnstile/artifacts/files")

    def files_view(found: dict) -> dict:
        """Add display roots and combine each file's model use across answering nodes."""
        def group(node: dict) -> dict | None:
            """Group a node's model folders under their common root for the operator's file listing."""
            places = node.get("places", [])
            if not places:
                return None
            folders = [os.path.abspath(place["folder"]) for place in places]
            root = os.path.commonpath(folders)
            if len(folders) == 1:
                name = places[0]["name"].removeprefix("storage_")
                root = str(Path(folders[0]).parent) if Path(folders[0]).name == name else folders[0]
            for place, folder in zip(places, folders):
                relative = os.path.relpath(folder, root)
                place["relative"] = place["name"].removeprefix("storage_") if relative == "." else relative
            return {"root": root, "places": places}

        def identity(file: dict) -> tuple:
            """Extract a stable identity for catalogue and retained-evidence matching."""
            facts = file.get("facts") or {}
            return (Path(file["path"]).name, file.get("size"), facts.get("what", "model"),
                    facts.get("name"), facts.get("architecture"), facts.get("size_label"))

        uses: dict[tuple, dict[str, set[str]]] = {}
        for node in found.get("nodes", []):
            node["place_groups"] = [one] if (one := group(node)) else []
            for file in node.get("files", []):
                if file.get("used_by"):
                    uses.setdefault(identity(file), {}).setdefault(node["name"], set()).update(file["used_by"])

        source = next((node for node in found.get("nodes", []) if node["name"] == found.get("artifact_machine")), {})
        root = next(iter(source.get("place_groups", [])), {}).get("root")
        for file in found.get("files", []):
            file["relative"] = os.path.relpath(file["path"], root) if root else Path(file["path"]).name
            by_node = uses.get(identity(file), {})
            file["used_by_all"] = sorted({model for models in by_node.values() for model in models})
            file["used_nodes"] = sorted(by_node)
        # The Storage view: a row for each file and a box for each place it can be, as turnstile will check them.
        relatives = {file["path"]: file["relative"] for file in found.get("files", [])}
        steps = {(step["row"], step["at"]): step for job in found.get("distributions", []) if job.get("kind") == "arrange"
                 and job["state"] == "running" for step in job["steps"] if step["state"] not in ("done", "failed")}
        found["library_columns"] = library.columns(found)
        found["cleanable"] = len(library.cleanup_changes(found))
        found["arranging"] = any(job.get("kind") == "arrange" and job["state"] == "running" for job in found.get("distributions", []))
        found["library"] = []
        for row in library.rows(found):
            row["relative"] = relatives.get(row["path"], row["name"]) if row["machine"] == found.get("artifact_machine") else row["name"]
            row["cells"] = {}
            for column in found["library_columns"]:
                box = library.cell(row, column, found)
                if step := steps.get((row["id"], column["name"])):
                    box.update(step=step, why="Waiting for the bulk change running now.")
                row["cells"][column["name"]] = box
            found["library"].append(row)
        return found

    def files_refused(person: Person) -> Response | None:
        """Model files are for an account that manages models: a 403 for the rest."""
        if "manage-models" not in person.can:
            return suite_errors.refusal(403, "Your account may not manage model files.")
        return None

    async def inventory(person: Person) -> dict[str, Any] | Response:
        """Turnstile's files on every node as `files_view` arranges them, or its refusal in the suite's shape."""
        answer = await ask("GET", "/turnstile/artifacts/files", person.key)
        if answer.status_code != 200:
            return suite_errors.relayed(answer, "The model files could not be read. Try again.")
        return files_view(answer.json())

    async def files_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/files?type=&machine=`: the Files page. `found` is the inventory as `files_view` arranges it (each
        node's `place_groups`, the Storage view's `library` rows and `library_columns`, `distributions`, `cleanable`,
        `arranging`, `store_available`), keeping what Platform services allow and, with `type`, files of that kind; a
        `machine` must name a compute node. `file_types` are the type pills, `downloads` whether downloads are offered.
        Needs `manage-models`."""
        if refused := files_refused(person):
            return refused
        asked = request.query_params
        file_type = asked.get("type", "") if asked.get("type", "") in dict(file_types) else ""
        machine = asked.get("machine", "")
        found = await inventory(person)
        if isinstance(found, Response):
            return found
        allowed = platform().file_enabled
        kept = (lambda one: allowed(one) and file_kind(one) == file_type) if file_type else allowed
        found = {**found, "files": [one for one in found.get("files", []) if kept(one)],
                 "library": [row for row in found.get("library", []) if kept(row)],
                 "nodes": [{**node, "label": display.node_label(node["name"]), "files": [one for one in node.get("files", []) if kept(one)]}
                           for node in found.get("nodes", [])]}
        if machine and not any(node["name"] == machine and node["name"] != "front" for node in found["nodes"]):
            return suite_errors.refusal(404, f"There is no compute node named {machine}.")
        return JSONResponse({"found": found, "type": file_type, "machine": machine, "downloads": platform().downloads,
                             "file_types": [{"value": value, "label": label} for value, label in file_types if not value or platform().kind_enabled(value)]},
                            headers={"cache-control": "no-store"})

    async def files_change_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/files`: `{"do": "refresh"}` looks through every model folder again now; `"clear-finished"` clears
        finished tasks; `"clean-unused"` removes unused node copies; `"transfer"` copies or moves `rows` from `source` to
        `destination` (`mode` copy or move); `"arrange"` sends the Storage view's `changes` (`[{row, at, keep}]`, a copy
        for each box ticked and a removal for each cleared). It answers `{said}`; a refusal is 422 with turnstile's reason."""
        if refused := files_refused(person):
            return refused
        body = await json_body(request)
        if body is None:
            return suite_errors.refusal(400, "Send a JSON object.")
        action = body.get("do", "")
        long = httpx.Timeout(75, connect=2)
        if action == "refresh":
            # Each node has thirty seconds to look through its folders; the page waits for the slowest.
            answer = await ask("GET", "/turnstile/artifacts/files", person.key, params={"refresh": "1"}, timeout=long)
            if answer.status_code != 200:
                return suite_errors.error_response(422, "validation_failed", answer.json()["error"]["message"])
            silent = [node["name"] for node in answer.json().get("nodes", []) if not node.get("answering")]
            return JSONResponse({"said": "Looked through every model folder again." + (" Not answering, so not looked at: " + ", ".join(silent) + "." if silent else "")})
        if action == "clear-finished":
            answer = await ask("POST", "/turnstile/artifacts/distributions/clear", person.key)
            if answer.status_code != 200:
                return suite_errors.error_response(422, "validation_failed", answer.json()["error"]["message"])
            return JSONResponse({"said": "Finished tasks cleared."})
        if action in ("transfer", "clean-unused", "arrange"):
            if action == "arrange":
                changes = [{"row": str(one.get("row", "")), "at": str(one.get("at", "")), "keep": bool(one.get("keep"))}
                           for one in body.get("changes", []) if isinstance(one, dict)] if isinstance(body.get("changes"), list) else []
                if not changes:
                    return JSONResponse({"said": "Nothing was changed: no box was ticked or cleared."})
                sent: dict[str, Any] = {"changes": changes}
            elif action == "clean-unused":
                sent = {"cleanup": True}
            else:
                rows = body.get("rows") if isinstance(body.get("rows"), list) else []
                sent = {"transfer": {"rows": [str(one) for one in rows], "source": str(body.get("source", "")),
                                     "destination": str(body.get("destination", "")), "mode": "move" if body.get("mode") == "move" else "copy"}}
            answer = await ask("POST", "/turnstile/artifacts/arrange", person.key, json=sent, timeout=long)
            if answer.status_code not in (200, 202):
                return suite_errors.error_response(422, "validation_failed", answer.json()["error"]["message"])
            steps = answer.json().get("steps", [])
            if action == "arrange":
                if not steps:
                    return JSONResponse({"said": "Nothing to change: the files are already where the boxes say."})
                made, removed = sum(step["action"] == "copy" for step in steps), sum(step["action"] == "remove" for step in steps)
                return JSONResponse({"said": "Started " + " and ".join(part for part in (
                    f"{made} {'copy' if made == 1 else 'copies'}" if made else "",
                    f"{removed} {'removal' if removed == 1 else 'removals'}" if removed else "") if part) + ". Progress is shown here."})
            if not steps:
                return JSONResponse({"said": "Nothing to change. Files are already in place or protected."})
            return JSONResponse({"said": "Unused-copy cleanup started. Storage originals and in-use copies stay." if action == "clean-unused"
                                 else "Transfer started. Source copies stay until destination copies succeed."})
        return suite_errors.refusal(400, "That file maintenance action is not available.")

    async def base_models(person: Person) -> list[dict[str, Any]]:
        """The language models an adapter or projector can go onto, on every node, each with its per-node settings.

        Files may be on the control node's storage while models are on compute nodes, so the choices come from
        the combined catalogue, not from whichever node holds the file (QA-103)."""
        answer = await ask("GET", "/turnstile/models", person.key)
        if answer.status_code != 200:
            return []
        return [one for one in answer.json().get("models", []) if one.get("engine", "llama_cpp") == "llama_cpp"
                and not one.get("embedding") and not one.get("reranking") and one.get("locations")]

    async def make_with_part(person: Person, path: str, form: dict[str, Any], adapter: bool) -> Response:
        """A new model on each node that has the chosen base: its settings plus this adapter or projector.

        The ordinary installation places the file on each node first, from storage if need be."""
        def refused(message: str) -> Response:
            """The reason, as the page shows it by the form."""
            return suite_errors.error_response(422, "validation_failed", message)

        new, chosen = str(form.get("name", "")).strip(), form.get("model", "")
        base = next((one for one in await base_models(person) if one["name"] == chosen), None)
        if base is None:
            return refused(f"Choose the model this {'adapter' if adapter else 'projector'} is for.")
        if not new:
            return refused("Give the new model a name.")
        short = str(form.get("short", "")).strip()
        if adapter and not short:
            return refused("Give the adapter a word to be known by.")
        found = await ask("GET", "/turnstile/artifacts/files", person.key)
        held = {(node["name"], file["path"]) for node in (found.json().get("nodes", []) if found.status_code == 200 else [])
                for file in node.get("files", [])}
        made_now: list[str] = []
        installing: list[str] = []
        problems: list[str] = []
        for place in base["locations"]:
            machine = place["machine"]
            made = {key: place[key] for key in ("flags", "gpus", "alone", "allow_split", "adapters", "min_context", "host_ram_mib") if key in place}
            if adapter:
                made["adapters"] = {**made.get("adapters", {}), short: {"file": path}}
            else:
                made["flags"] = {**made.get("flags", {}), "mmproj": path}
            if (machine, path) in held:  # the node has the file where it is named: the model is made at once
                answer = await ask("POST", f"/turnstile/machines/{quote(machine, safe='')}/model-api/models/{quote(new, safe='/:')}",
                                   person.key, json=made, params={"new": "1"})
                done, into = answer.status_code == 201, made_now
            else:  # elsewhere, such as control-node storage: the ordinary installation copies it to the node first
                answer = await ask("POST", "/turnstile/models/install", person.key, timeout=None,
                                   json={"name": new, "machine": machine, "settings": made})
                done, into = answer.status_code == 202, installing
            if done:
                into.append(machine)
            else:
                problems.append(f"{machine}: {answer.json()['error']['message']}")
        if not made_now and not installing:
            return refused(" ".join(problems))
        part = f"the adapter {short}" if adapter else f"the projector {Path(path).name}, so that it can be sent pictures"
        kept = "It can be asked for from now on." if adapter else f"{base['name']} stays as it was."
        if made_now and not installing and not problems:
            return JSONResponse({"said": f"Made {new}: {base['name']} with {part}. {kept}", "href": model_address(new)})
        said = " ".join(part for part in (
            f"Made {new} on {', '.join(made_now)}." if made_now else "",
            f"Making {new} on {', '.join(installing)}: the file is copied there first; progress is shown on Models." if installing else "",
            f"{base['name']} with {part}. {base['name']} stays as it was.",
            "Not made on " + "; ".join(problems) if problems else "") if part)
        return JSONResponse({"said": said, "href": "/models?kind=llm"})

    async def file_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/file?path=`: one model file's page. `file` is its inventory row (with `used_by_all` and
        `used_nodes` across nodes), `told` what it says about itself (`facts`, and `metadata` as `[name, value]` text
        pairs) or `unread` why it could not be read; `places` the control node's places; `destinations` each other
        node, as `weightroom.file_views.destinations` describes them; `nodes` the answering compute nodes;
        `models` and `fits` the base models an adapter or projector can go onto; `video` whether a video component may
        be converted. Needs `manage-models`; a path in no place is 404."""
        if refused := files_refused(person):
            return refused
        found = await inventory(person)
        if isinstance(found, Response):
            return found
        path = request.query_params.get("path", "")
        file = next((one for one in found["files"] if one["path"] == path), None)
        if file is None:
            return suite_errors.refusal(404, f"There is no model file at {path} in any of the places.")
        read_it = await ask("GET", "/turnstile/artifacts/file", person.key, params={"path": path})
        told, unread = (read_it.json(), "") if read_it.status_code == 200 else (None, read_it.json()["error"]["message"])
        if told:
            told = {**told, "metadata": [[name, shown(value)] for name, value in (told.get("metadata") or {}).items()]}
        # An adapter or a projector goes onto a model: first those the file says it was made for, then the rest.
        part = (file.get("facts") or {}).get("what") in ("adapter", "projector")
        names = [one["name"] for one in await base_models(person)] if part else []
        fits = sorted({name for one in file.get("goes_with", []) for name in one["models"]})
        names = [name for name in names if name in fits] + [name for name in names if name not in fits]
        identity = (file.get("facts") or {}).get("image_identity") or {}
        video = (path.lower().endswith(".safetensors") and (identity.get("family") == "hunyuan-video-1.5" or identity.get("variant") == "ltx-gemma4-12b")
                 and platform().images and platform().videos)
        from weightroom.file_views import destinations
        return JSONResponse({"file": file, "told": told, "unread": unread, "places": found.get("places", []), "models": names, "fits": fits,
                             "artifact_machine": found.get("artifact_machine", "front"), "destinations": destinations(file, found), "video": bool(video),
                             "nodes": [{"name": node["name"], "label": display.node_label(node["name"])} for node in found.get("nodes", [])
                                       if node["name"] != "front" and node.get("answering")]}, headers={"cache-control": "no-store"})

    async def file_change_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/file`: `{"do", "path", …}` for one model file. `copy` or `move` to the place `to`; `delete` with
        the file's `name` typed to confirm (LoadCoach checks it); `distribute` to the compute nodes `machines`;
        `adapt` or `project` makes a model from base `model` named `name` (an adapter also needs `short`);
        `convert-classifier` or `convert-video` (with `ram_mib` and `disk_mib`) on the node `machine`. It answers
        `{said, href}`, where the page goes next; a refusal is 422 with the reason. Needs `manage-models`."""
        if refused := files_refused(person):
            return refused
        form = await json_body(request)
        if form is None:
            return suite_errors.refusal(400, "Send a JSON object.")

        def refused_with(message: str) -> Response:
            """The reason, as the page shows it by the form."""
            return suite_errors.error_response(422, "validation_failed", message)

        path, action = str(form.get("path", "")), form.get("do", "")
        name = Path(path).name
        if action in ("convert-video", "convert-classifier"):
            found = await ask("GET", "/turnstile/artifacts/files", person.key)
            if found.status_code != 200:
                return suite_errors.relayed(found, "The model files could not be read. Try again.")
            machine = str(form.get("machine", ""))
            held = [file for node in found.json().get("nodes", []) if node["name"] == machine for file in node.get("files", [])]
            if action == "convert-video":
                if not any(file["path"] == path for file in held):
                    return refused_with("Copy the source to the chosen node using Files first.")
                try:
                    body = {"path": path, "ram_mib": int(form.get("ram_mib", 16384)), "disk_mib": int(form.get("disk_mib", 65536))}
                except (TypeError, ValueError):
                    return refused_with("Use whole MiB budgets.")
                answer = await ask("POST", f"/turnstile/machines/{quote(machine, safe='')}/model-api/video-conversions", person.key, json=body, timeout=30)
                if answer.status_code != 202:
                    return refused_with(answer.json()["error"]["message"])
                return JSONResponse({"said": "Video conversion started. Progress appears on Files.", "href": "/files?type=image"})
            local = next((file for file in held if Path(file["path"]).name == name and Path(file["path"]).parent.name == Path(path).parent.name), None)
            if local is None:
                return refused_with("Copy the complete source bundle to that compute node using Files first.")
            answer = await ask("POST", f"/turnstile/machines/{quote(machine, safe='')}/model-api/classifier-conversions",
                               person.key, json={"path": local["path"]}, timeout=30)
            if answer.status_code != 202:
                return refused_with(answer.json()["error"]["message"])
            return JSONResponse({"said": "Classifier conversion started. Progress and parity appear on Files.", "href": "/files?type=classifier"})
        if action in ("adapt", "project"):
            return await make_with_part(person, path, form, adapter=action == "adapt")
        if action == "distribute":
            machines = [str(one) for one in form.get("machines", [])] if isinstance(form.get("machines"), list) else []
            if not machines:  # turnstile takes an empty list as every node
                return refused_with("Choose at least one destination node.")
            answer = await ask("POST", "/turnstile/artifacts/distribute", person.key, json={"path": path, "machines": machines})
            if answer.status_code != 202:
                return refused_with(answer.json()["error"]["message"])
            return JSONResponse({"said": f"Distributing {name}. Progress is shown on Files.", "href": "/files"})
        to = str(form.get("to", ""))
        if action == "copy":
            answer = await ask("POST", "/turnstile/artifacts/files/copy", person.key, json={"path": path, "to": to})
            done = f"Copying {name} to {to}. The library copy is retained."
        elif action == "move":
            answer = await ask("POST", "/turnstile/artifacts/files/move", person.key, json={"path": path, "to": to})
            done = f"Moving {name} to {to}. The list shows how far it has got. Nobody using it is cut off."
        elif action == "delete":
            # LoadCoach checks the typed name itself, so the proof cannot be skipped by going round this page.
            answer = await ask("POST", "/turnstile/artifacts/files/delete", person.key, json={"path": path, "name": str(form.get("name", "")).strip()})
            done = f"Deleted {name}. {size(answer.json().get('freed'))} freed." if answer.status_code == 200 else ""
        else:
            return suite_errors.refusal(400, "That file action is not available.")
        if answer.status_code not in (200, 202):
            return refused_with(answer.json()["error"]["message"])
        file_type = form.get("file_type") if form.get("file_type") in dict(file_types) else ""
        return JSONResponse({"said": done, "href": "/files" + (f"?type={file_type}" if file_type else "")})

    # ---- Hugging Face: finding a model file and bringing it down ------------------------------

    async def coming(person: Person) -> list[dict[str, Any]]:
        """The downloads LoadCoach has: coming, failed, or left half done. None, for someone who may not see them."""
        answer = await ask("GET", "/turnstile/artifacts/downloads", person.key)
        return answer.json()["downloads"] if answer.status_code == 200 else []

    def model_sources() -> dict[str, bool]:
        """Which model sources Platform services offer now: Hugging Face with downloads, Civitai with images too."""
        return {'hub': platform().downloads, 'civitai': platform().downloads and platform().images}

    async def hub_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/hub?q=&kind=&sort=&direction=&cursor=…` or `?repository=OWNER/NAME&kind=`: a Hugging Face search,
        twenty repositories a page (`found`, with the provider's `next_cursor`; earlier cursors stay in the caller's
        address), or one repository's `files` with the model-storage `places` to bring them into. Words written as
        `OWNER/NAME` open that repository; with both `q` and `repository` both are answered, so a repository opened from
        the results keeps them beside it. `sort` is `downloads`, `likes` or `createdAt`; only `createdAt` goes either
        way (`direction` 1 or -1). `kind` is empty, `rerank` or `classifier`. A refusal keeps LoadCoach's status and
        reason. Needs `manage-models`."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Model management is required.')
        asked = request.query_params
        words, kind = asked.get("q", "").strip(), asked.get("kind", "")
        repository = asked.get("repository", "").strip()
        cursors = asked.getlist('cursor')
        sort, direction = hub_search_order(asked)
        description = {'downloads': 'Most downloaded first', 'likes': 'Most liked first',
                       'createdAt': 'Oldest first' if direction == '1' else 'Newest first'}[sort]
        shown: dict[str, Any] = {'words': words, 'kind': kind, 'repository': repository, 'sources': model_sources(), 'files': None, 'found': None,
                                 'next_cursor': '', 'sort': {'key': sort, 'direction': direction, 'description': description}}
        typed = not repository and "/" in words and " " not in words
        if typed:  # a repository typed out goes straight to its files, with no search
            repository = shown['repository'] = words

        def refusal(answer: httpx.Response) -> Response:
            """LoadCoach's own words: not allowed, no such repository, or Hugging Face not answering."""
            message = (answer.json().get('error') or {}).get('message', 'Hugging Face could not be searched. Try again.')
            return suite_errors.error_response(answer.status_code if answer.status_code in API_CODES else 502,
                                               API_CODES.get(answer.status_code, 'dependency_unavailable'), message)
        if repository:
            answer = await ask("GET", "/turnstile/artifacts/hub", person.key or '', params={"repository": repository, "kind": kind})
            if answer.status_code != 200:
                return refusal(answer)
            listed = answer.json()
            shown['files'] = {'repository': listed.get('repository', repository), 'files': listed.get('files', []), 'places': listed.get('places', [])}
        if words and not typed:  # a repository opened from the results keeps them beside it
            answer = await ask("GET", "/turnstile/artifacts/hub", person.key or '',
                               params={"kind": kind, "search": words, "paged": "1", "cursor": cursors[-1] if cursors else "", "sort": sort, "direction": direction})
            if answer.status_code != 200:
                return refusal(answer)
            found = answer.json()
            if found.get('paging') != {'limit': 20, 'sort': sort, 'direction': direction} or len(found.get('found', [])) > 20:
                return suite_errors.error_response(502, 'dependency_unavailable',
                    'The model search service did not apply the requested ordering or page size. Update the model-file service and retry.')
            shown.update(found=found.get('found', []), next_cursor=found.get('next_cursor', ''))
        return JSONResponse(shown)

    async def hub_start_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/hub {repository, files: [FILE, …], place}`: bring the files down into the model-storage `place`.
        Split weights come down together. Answers `{said}` with how many, how much and where; a refusal is LoadCoach's
        reason. Needs `manage-models` and Platform services' downloads."""
        if 'manage-models' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Model management is required.')
        body = await json_body(request)
        files = body.get('files') if body else None
        if body is None or not isinstance(files, list) or not files or not all(isinstance(one, str) for one in files):
            return suite_errors.error_response(422, 'validation_failed', 'Tick the files you want.')
        answer = await ask("POST", "/turnstile/artifacts/downloads", person.key or '',
                           json={"repository": str(body.get('repository', '')), "files": files, "place": str(body.get('place', ''))})
        if answer.status_code != 202:
            return suite_errors.error_response(answer.status_code if answer.status_code in API_CODES else 422,
                                               API_CODES.get(answer.status_code, 'validation_failed'), answer.json()["error"]["message"])
        started = answer.json()
        count = len(started['downloading'])
        return JSONResponse({'said': f"{count} file{'s' * (count != 1)}, {size(started['size'])}, coming down to {started['to']}. How far each has got is shown here and on Files."})

    async def downloads_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/downloads`: the downloads from Hugging Face (`downloads`: coming, queued, being checked, failed
        or stopped). `POST` with `{"do": "stop" | "continue" | "discard", "path", "repository", "file", "place"}` acts
        on one and answers the list again; a refusal is 422 with LoadCoach's reason. Needs Platform services' downloads."""
        if not platform().downloads:
            return suite_errors.refusal(403, "Model downloads are turned off.")
        if request.method == "POST":
            form = await json_body(request)
            if form is None:
                return suite_errors.refusal(400, "Send a JSON object.")
            if form.get("do") == "continue":  # asked for again, by its name: LoadCoach goes on from what is there
                body = {"repository": str(form.get("repository", "")), "files": [str(form.get("file", ""))], "place": str(form.get("place", ""))}
                answer = await ask("POST", "/turnstile/artifacts/downloads", person.key, json=body)
            elif form.get("do") in ("stop", "discard"):
                answer = await ask("POST", "/turnstile/artifacts/downloads/" + form["do"], person.key, json={"path": str(form.get("path", ""))})
            else:
                return suite_errors.refusal(400, "Stop, continue or discard a download.")
            if not answer.is_success:
                return suite_errors.error_response(422, "validation_failed", answer.json()["error"]["message"])
        return JSONResponse({"downloads": await coming(person)}, headers={"cache-control": "no-store"})

    # ---- the machine ------------------------------------------------------------------------

    def web_frame(person: Person) -> web_console.Frame:
        """What the Jinja frame shows besides the page, for the React shell."""
        return web_console.Frame(
            site_name=settings.site_name, banner=display.site_banner(settings.site_banner),
            theme_defaults={'palette': settings.default_palette, 'mode': settings.default_appearance},
            strip=bool(person.key and person.me.get("choices", {}).get("show_telemetry", True)))

    async def shell_api(request: Request, person: Person) -> Response:
        """The React console's frame for one page: navigation, account, banner, node notices and the strip switch.

        `path` is the page being shown; the navigation is worked out for it as the Jinja frame does.
        """
        path = request.query_params.get("path") or "/status"
        if not path.startswith("/") or path.startswith("//") or len(path) > 512:
            return suite_errors.error_response(422, "validation_failed", "path must be one of the console's own addresses.", {"fields": {"path": "not one of the console's addresses"}})
        nav = navigation(path, person.can, bool(spotter), platform(), tool_chat=person.me.get('tool_chat', False))
        return JSONResponse(web_console.shell(nav, person.name, person.me.get('identity') or person.name, person.can, person.me, web_frame(person)),
                            headers={"cache-control": "no-store"})

    async def strip_api(request: Request, person: Person) -> Response:
        """The telemetry strip for the React shell: each host's two bars as JSON, sent again whenever they change.

        `once=1` sends the current bars and ends, for a check from a script.
        """
        once = request.query_params.get("once") == "1"

        async def events() -> AsyncIterator[str]:
            """Forward changed meters as server-sent events, and keep the stream open between changes."""
            previous = None
            while not await request.is_disconnected():
                found = await fetch(request, person, "/turnstile/machines")
                if isinstance(found, Response):
                    break
                shown = json.dumps(web_console.meters(found.get("hosts", [])))
                yield f"data: {shown}\n\n" if shown != previous else ": keep-alive\n\n"
                previous = shown
                if once:
                    break
                await asyncio.sleep(5)

        return StreamingResponse(events(), media_type="text/event-stream", headers={"cache-control": "no-cache, no-store", "x-accel-buffering": "no"})

    async def web_page(request: Request, person: Person) -> Response:
        """A page that has moved to the React console: its app, which draws the shell and the page."""
        if not web_console.allowed(request.url.path, person.can):
            return page(request, 'refused.html', person, status=403, why=web_console.requirement(request.url.path)[1])
        return web_console.index(request)

    async def wake_node(request: Request, person: Person) -> Response:
        """Request an authorized wake packet for exactly the chosen telemetry node."""
        name = request.path_params["name"]
        form = await typed(request)
        destination = form.get("return_to", "/telemetry")
        # Back to the page the Wake button was on, with its query (a host's history range): telemetry, or any page's
        # node notice. Only a local path; an earlier outcome in the query is replaced.
        if not re.fullmatch(r"/(?:[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.%-]+)*)?(?:\?[^\r\n#]*)?", destination):
            destination = "/telemetry"
        path, _, query = destination.partition("?")
        kept = [(key, value) for key, value in parse_qsl(query, keep_blank_values=True) if key not in ("said", "failed")]
        answer = await ask("POST", "/turnstile/machines/" + quote(name, safe="") + "/wake", person.key)
        said = (f"Asked {name} to wake." if answer.is_success else answer.json()["error"]["message"])
        return go(path + "?" + urlencode([*kept, *([] if answer.is_success else [("failed", "1")]), ("said", said)], quote_via=quote))

    async def physical_host_controls(person: Person, fingerprint: str, node: str = '') -> tuple[dict | None, str]:
        """Read a node's service/power controls only for its verified physical host."""
        if not node:
            return None, 'Choose an available compute node.'
        try:
            answer = await ask_spotter('GET', '/spotter/now', person.key, timeout=5,
                                       params={'system_services': ','.join(settings.third_party_services), 'node': node})
        except MachineOff:
            return None, 'Host controls are unavailable while Spotter is not answering.'
        if answer.status_code != 200:
            return None, 'Host controls are unavailable for this account.'
        now = answer.json()
        if now.get('machine_fingerprint') != fingerprint:
            return None, 'Host controls could not verify this physical host. Refresh its inventory.'
        return now, ''

    def machine_action_destination(form):
        """Keep control outcomes on an allowlisted local destination."""
        destination = form.get('return_to', '')
        base = destination.partition('?')[0]
        if base in settings_views.RETURNS | {'/system/components', '/compute-nodes', '/system/voice', '/system/audio'} and not any(char in destination for char in '\r\n#'):
            return destination, ''
        match = re.fullmatch(r'/telemetry/([0-9a-f]{64})(?:\?[^\r\n#]*)?', destination)
        return (destination, match[1]) if match else ('/telemetry', '')

    def machine_action_result(destination, message, *, failed=False):
        """Append an action result without discarding the selected host or graph range."""
        return go(destination + ('&' if '?' in destination else '?') +
                  ('failed=1&' if failed else '') + 'said=' + quote(message))

    async def telemetry_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/telemetry`: the physical hosts, the fleet's totals and, for a chosen host, its readings and history.

        `identity` chooses a host: its fingerprint, or `unidentified:NODES` for a host that has not told one.
        A fingerprint outside the current inventory shows its retained history only (`retained_only`).
        `hours` (1/60 to 672, default 1) and `until` (an ISO instant; without a zone it is read in this
        server's; empty means now) bound the history, drawn as 240 steps from `begin` to `end`.
        `poll` is how often the page asks again, in seconds. `may_wake` says whether Wake buttons are offered.
        """
        from weightroom.telemetry_workspace import hosts_view, fleet_summary, history_groups, number, component_pills
        found = await api_fetch(person, "/turnstile/machines")
        if isinstance(found, Response):
            return found
        source_poll = float(found.get("poll_seconds", 10))
        source_poll = source_poll if math.isfinite(source_poll) and source_poll > 0 else 10
        hosts = hosts_view(found.get("hosts", []), source_poll)
        asked = request.query_params
        identity = asked.get("identity", "")
        host = next((one for one in hosts if one["identity"] == identity), None) if identity else None
        summary = fleet_summary(hosts)
        try:
            hours = float(asked.get("hours") or 1)
            if not math.isfinite(hours):
                raise ValueError("Hours must be finite")
            hours = min(max(hours, 1 / 60), 672)
            end = datetime.fromisoformat(asked["until"].replace("Z", "+00:00")) if asked.get("until") else None
            until = (end if end.tzinfo else end.replace(tzinfo=zone)).timestamp() if end else time.time()
        except (ValueError, OverflowError, OSError):
            hours, until = 1, time.time()
        past = {"begin": until - hours * 3600, "end": until, "step": hours * 3600 / 240, "series": {}}
        history_error = None
        unknown = "That machine fingerprint is not known to the control node."
        if identity and host is None:
            if not re.fullmatch(r"[0-9a-f]{64}", identity):
                return suite_errors.error_response(404, "not_found", unknown)
            retained = await api_fetch(person, f"/turnstile/telemetry/{identity}/history",
                                       params={"end": until, "seconds": hours * 3600, "points": 240})
            if isinstance(retained, Response):
                return retained
            reference = retained.get("host")
            if not reference or reference.get("fingerprint") != identity:
                return suite_errors.error_response(404, "not_found", unknown)
            host = hosts_view([reference], source_poll)[0]
            hosts.append(host)
            past = retained
        if host and host.get("fingerprint"):
            if not host.get("retained_only"):
                answer = await api_fetch(person, f"/turnstile/telemetry/{host['fingerprint']}/history",
                                         params={"end": until, "seconds": hours * 3600, "points": 240})
                if isinstance(answer, Response):
                    history_error = "History is temporarily unavailable. Current host readings are still shown."
                else:
                    past = answer
            elif not any(value is not None for values in past.get("series", {}).values() for value in values):
                history_error = "No telemetry samples were retained for this physical host in the selected time range."
        groups = history_groups(host, past, chart) if host else []
        if host and host.get("fingerprint") and not host.get("retained_only"):  # the uptime of exactly this physical host
            snapshot, _ = await physical_host_controls(person, host["fingerprint"], next(iter(host.get("machines") or []), ""))
            if snapshot:
                uptime = number(snapshot.get("up_for"))
                host["uptime"] = uptime if uptime is not None and uptime >= 0 else None
        if host:
            host["components"] = None
            if "manage-settings" in person.can and not host.get("retained_only"):
                try:
                    components, _ = await component_inventory(person)
                except ServiceUnavailable:
                    components = None
                if components is not None:
                    host["components"] = component_pills(host, components)

        def shown(one: dict[str, Any]) -> dict[str, Any]:
            """A host without its raw snapshot, with its nodes as people read them."""
            view = {key: value for key, value in one.items() if key not in ("telemetry", "services")}
            view["machine_labels"] = [display.node_label(name) for name in one.get("machines", [])]
            return view

        return JSONResponse({
            "hosts": [shown(one) for one in hosts], "summary": summary, "host": shown(host) if host else None,
            "history": {"begin": past["begin"], "end": past["end"], "step": past["step"], "groups": groups} if host else None,
            "history_error": history_error, "hours": hours,
            "until": datetime.fromtimestamp(until, timezone.utc).isoformat().replace("+00:00", "Z") if asked.get("until") else "",
            "poll": max(5, min(source_poll, 60)), "snapshot_at": datetime.now(timezone.utc).isoformat(),
            "may_wake": "front-wake" in person.can,
        }, headers={"cache-control": "no-store"})

    async def machines_page(request: Request, person: Person) -> Response:
        """The old Machines address: on to Telemetry, keeping what was asked."""
        return go("/telemetry" + ("?" + request.url.query if request.url.query else ""))

    async def telemetry_host(request: Request, person: Person) -> Response:
        """A host's bookmarkable address: the React Telemetry page for a fingerprint, otherwise not found."""
        if not web_console.TELEMETRY_HOST.fullmatch(request.url.path):
            return page(request, "refused.html", person, status=404, why="That machine fingerprint is not known to the control node.")
        return await web_page(request, person)

    docs_search_cache: dict[Any, Any] = {}

    async def docs_page(request: Request, person: Person) -> Response:
        """A documentation page (moved to the React console): its redirect, refusal or not found as before, else the app."""
        return await documentation_page(request, person, page, web_console.index)

    async def docs_api_page(request: Request, person: Person) -> Response:
        """`GET /api/v1/docs…`: one documentation page and the library around it (`documentation_api`)."""
        return await documentation_api(request, person, pages.env, source_reference, api_reference, docs_search_cache)

    async def guide_moved(request: Request) -> Response:
        """The user guide is now the Web app section of the docs; old links and bookmarks arrive there."""
        return RedirectResponse("/docs/web-app", status_code=308)

    async def component_inventory(person: Person):
        """Read and normalize the same caller-authorized inventory for Components and Telemetry."""
        answer = await ask('GET', '/turnstile/components', person.key)
        if answer.status_code != 200:
            return None, answer
        found = answer.json()
        from loadcoach.components import SERVICES
        service_order = {name: index for index, (name, _, _) in enumerate(SERVICES)}
        for node in found["nodes"]:
            # Keep reports from older nodes in the console's current service order.
            node.get("services", []).sort(key=lambda row: service_order.get(row["id"], len(service_order)))
            # The console showing this page is running, on the control node's machine when it is the one that answered, unit or not.
            if node["name"] == "front" and node.get("hostname") == socket.gethostname():
                for row in node["services"]:
                    if row["id"] == "weightroom" and not row["installed"]:
                        row.update(installed=True, state="running", detail="running without a systemd unit")
        return found, None

    async def components_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/components`: every service and engine on the control node and on each compute node, installed or not.

        Each node has `name`, `state` and `state_words` (as the Jinja `node_state` said it), `hostname`, `with_front`,
        `answering`, `why`, the install `receipt` and its `services`, `engines` and `tools` rows; `services` and `engines` at the
        top are the full lists, shown as unknown for a node that did not answer. `may_restart` is whether the caller holds
        `restart-services`, and `control_restarts` names the control-node services Weight Room may restart. Changes nothing
        and wakes nothing. Needs `manage-settings`.
        """
        from weightroom.settings_views import node_state

        if "manage-settings" not in person.can:
            return suite_errors.error_response(403, "forbidden", "Seeing what each machine has installed requires manage-settings.")
        found, answer = await component_inventory(person)
        if answer is not None:
            return service_refusal(answer, "turnstile")
        for node in found.get("nodes") or []:
            node["state_words"] = node_state(str(node.get("state") or "unknown"))
        return JSONResponse({**found, "may_restart": "restart-services" in person.can,
                             "control_restarts": ["weightroom", "turnstile", "toollocker", "voice-gateway"]},
                            headers={"cache-control": "no-store"})

    async def act_on_service(request: Request, person: Person) -> Response:
        """Authorize control-node restarts or delegate node actions to Spotter's allowlist."""
        name, action = request.path_params["name"], request.path_params["action"]
        form = await typed(request)
        destination, fingerprint = machine_action_destination(form)
        if 'restart-services' not in person.can:
            return page(request, 'refused.html', person, status=403, why='Service actions require restart-services.')
        if form.get('control_node') == '1':
            if action != 'restart' or name not in {'weightroom', 'turnstile', 'toollocker', 'voice-gateway'}:
                return machine_action_result(destination, 'This control node service action is unavailable.', failed=True)
            restarted = pairing.restart_program_later(name)
            return machine_action_result(destination, f'Asked {name} to restart.' if restarted else 'OWG could not schedule the restart. Use owg restart on the control node.', failed=not restarted)
        node = form.get('node') or form.get('machine')
        if node:
            node = node_named(person, node)
            if not node:
                return machine_action_result(destination, 'Choose an available compute node.', failed=True)
        if fingerprint:
            _, why = await physical_host_controls(person, fingerprint, node)
            if why:
                return machine_action_result(destination, why, failed=True)
        if name in THIRD_PARTY_NAMES and name not in settings.third_party_services:
            return machine_action_result(destination, f"{name} is not selected under WeightRoom settings.", failed=True)
        try:
            answer = await ask_spotter("POST", f"/spotter/services/{quote(name, safe='')}/{quote(action, safe='')}", person.key, params={'node': node} if node else None)
        except MachineOff:
            return machine_action_result(destination, 'spotter is not answering.', failed=True)
        if answer.status_code != 200:
            return machine_action_result(destination, answer.json()['error']['message'], failed=True)
        return machine_action_result(destination, f"Asked {name} to {action}. It is now {answer.json()['state']}.")

    async def power_action(request: Request, person: Person) -> Response:
        """Put compute to sleep, restart it, switch it off, or call that off. spotter decides whether this person may, and does it."""
        action, form = request.path_params["action"], await typed(request)
        destination, fingerprint = machine_action_destination(form)
        node = node_named(person, form.get('node') or form.get('machine') or '')
        if not node:
            return machine_action_result(destination, 'Choose an available compute node.', failed=True)
        if fingerprint:
            _, why = await physical_host_controls(person, fingerprint, node)
            if why:
                return machine_action_result(destination, why, failed=True)
        try:
            answer = await ask_spotter("POST", f"/spotter/power/{quote(action, safe='')}", person.key, json={"force": "force" in form},
                                       params={'node': node})
        except MachineOff:
            return machine_action_result(destination, 'spotter is not answering.', failed=True)
        if answer.status_code not in (200, 202):
            return machine_action_result(destination, answer.json()['error']['message'], failed=True)
        doing = {"sleep": "go to sleep", "reboot": "restart", "off": "switch off"}.get(action)
        if not doing:
            return machine_action_result(destination, 'Called off. LoadCoach takes requests again.')
        how = "now, whatever LoadCoach is doing" if "force" in form else "once LoadCoach has finished what it has. Until then it takes no new requests"
        return machine_action_result(destination, f"Compute will {doing} {how}.")

    async def scheduled_front_backup(identifier, retention):
        """Create the control node's independent scheduled backup."""
        root, files, excluded, rows, stores = front_backup_context()
        existing = backup_manifest(root, identifier)
        if existing and existing.get('verification', {}).get('state') == 'verified':
            return existing
        work = asyncio.create_task(asyncio.to_thread(create_backup, root, identifier, 'front', files, rows, excluded,
            ['weightroom.service', 'turnstile.service', 'voice-gateway.service'], retention, stores=stores))
        try:
            return await asyncio.shield(work)
        except asyncio.CancelledError:
            await work  # keep the maintenance drain active until this writer stops
            raise

    schedule_worker = ScheduleWorker(schedules, loadcoach, benchmarks.state.store, scheduled_front_backup, gate, benchmarks.state.worker.wake,
        backup_policy=lambda: (settings.backup_every, settings.backup_time, display.configured_timezone(settings.timezone), settings.backup_retention))

    def schedule_rows(person: Person, catalogue: list[dict[str, Any]], now: float) -> list[dict[str, Any]]:
        """Every schedule as the studio shows it, without its grant: who may edit it, its work, next run and last outcome."""
        rows = schedules.rows()
        for row in rows:
            row.pop('grant_token')
            row['can_edit'] = bool(not row['builtin'] and person.key and row['owner_id'] == person.me.get('identity'))
            row['model_name'] = next((model['id'] for model in catalogue if model['model_id'] == row['spec']['model_id']), row['model_name'])
            latest = schedules.db.execute('SELECT state,message FROM schedule_occurrences WHERE schedule_id=? ORDER BY due_at DESC LIMIT 1', (row['id'],)).fetchone()
            row['last'] = dict(zip(('state', 'message'), latest)) if latest else None
            schedule_views.decorate(row, now)
        return rows

    async def schedules_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/schedules`: Schedules for the React studio: every schedule (never its grant) with who may edit it,
        its work, next run and last outcome; the overview counts and the next run; 25 recent occurrences on `page`, each
        with its work's link and, for backups, each node's result; and the choices a schedule can take (local models
        and where they are, enabled benchmarks, nodes) with a new schedule's defaults. Needs `manage-settings`.

        `POST` creates the caller's schedule from `{"name", "kind", "time", "timezone", "weekdays", "missed", "retention",
        "nodes" | "machine", "model", "benchmark", "model_ids", "benchmarks"}` and answers its `id`; a refusal is 422."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage schedules.')
        if request.method == 'POST':
            identifier, token = uuid.uuid4().hex, secrets.token_urlsafe(32)
            try:
                if sum(not row['builtin'] for row in schedules.rows()) >= 100:
                    raise ValueError('At most 100 schedules are supported.')
                if not person.key or not person.me.get('identity'):
                    raise ValueError('Create schedules with an online sign-in.')
                name, spec = schedule_form_values(await schedule_body(request))
                answer = await ask('POST', '/loadcoach/schedules', person.key, json={'id': identifier, 'token': token, 'spec': spec})
                if not answer.is_success:
                    raise ValueError(answer.json()['error']['message'])
                schedules.create(identifier, name, person.me['identity'], person.name, spec, token, model_name=answer.json().get('model_name', ''))
            except ServiceUnavailable:
                return suite_errors.error_response(503, 'dependency_unavailable', 'The control node is unavailable.')
            except (ValueError, TypeError, KeyError) as problem:
                return suite_errors.error_response(422, 'validation_failed', str(problem))
            return JSONResponse({'id': identifier, 'said': 'Schedule created.'})
        try:
            number = max(1, min(1_000_000, int(request.query_params.get('page', 1))))
        except ValueError:
            return suite_errors.error_response(400, 'bad_request', 'Page must be a whole number.')
        now = time.time()
        catalogue: list[dict[str, Any]] = []
        if person.key:
            try:
                answer = await ask('GET', '/v1/models', person.key)
                if answer.is_success:
                    catalogue = [row for row in answer.json()['data'] if row['owned_by'] == 'loadcoach' and row.get('model_id')]
            except ServiceUnavailable:
                pass
        rows = schedule_rows(person, catalogue, now)
        upcoming = min((row for row in rows if row['enabled']), key=lambda row: row['next_at'], default=None)
        names = {row['id']: row['name'] for row in schedules.rows(include_deleted=True)}
        history = schedules.occurrences(limit=26, offset=(number-1)*25)
        shown = []
        for row in history[:25]:
            due_moment = datetime.fromtimestamp(row['due_at'], ZoneInfo(row['spec']['timezone']))
            href = ('/benchmarks/run/' + row['id'] if benchmarks.state.store.get(row['id']) else '') if row['spec']['kind'] in ('benchmark', 'outstanding') \
                else '/backups' if row.get('backup_nodes') else ''
            shown.append({'id': row['id'], 'name': names.get(row['schedule_id'], row['schedule_id']), 'state': row['state'], 'message': row['message'],
                          'due': f'{due_moment:%Y-%m-%d %H:%M} {utc_offset(due_moment)}', 'href': href,
                          'backup_nodes': [{key: node.get(key, '') for key in ('id', 'node', 'state', 'message')} for node in row.get('backup_nodes') or []]})
        keep = ('id', 'name', 'owner_name', 'builtin', 'can_edit', 'enabled', 'spec', 'work', 'next_time', 'next_day', 'attention', 'last', 'model_name')
        return JSONResponse({
            'schedules': [{key: row[key] for key in keep} for row in rows],
            'counts': {'active': sum(bool(row['enabled']) for row in rows), 'paused': sum(not row['enabled'] for row in rows),
                       'attention': sum(row['attention'] for row in rows)},
            'upcoming': {key: upcoming[key] for key in ('name', 'next_time', 'next_day')} | {'timezone': upcoming['spec']['timezone']} if upcoming else None,
            'history': shown, 'page': number, 'more_history': len(history) > 25,
            'catalogue': [{'model_id': model['model_id'], 'id': model['id'], 'machines': [one['machine'] for one in model.get('locations', [])]} for model in catalogue],
            'nodes': sorted({*person.me.get('machines', []), *(one['machine'] for model in catalogue for one in model.get('locations', []))}),
            'definitions': [{'id': row['id'], 'name': row['name']} for row in benchmarks.state.store.definitions() if row['enabled']],
            'defaults': {'kind': 'backup', 'model_id': '', 'benchmark': '', 'time': '03:00', 'timezone': display.configured_timezone(settings.timezone),
                         'retention': settings.backup_retention, 'weekdays': list(range(7)), 'missed': 'skip'},
            'can_create': bool(person.key), 'me': person.name,
        }, headers={'cache-control': 'no-store'})

    async def schedule_timing_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/schedules/timing?time=HH:MM&timezone=…&weekdays=0…6` (repeated; `enabled=no` for a paused one):
        a draft's next three runs from the dispatcher's own calendar, or why its timing is refused (`timing_error`).
        Changes nothing and works with every node off. Needs `manage-settings`."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage schedules.')
        try:
            weekdays = [int(day) for day in request.query_params.getlist('weekdays')]
        except ValueError:
            weekdays = []
        found = schedule_views.timing(dict(time=request.query_params.get('time', ''), timezone=request.query_params.get('timezone', ''), weekdays=weekdays),
                                      request.query_params.get('enabled') != 'no', time.time())
        return JSONResponse({'next_runs': found['next_runs'], 'timing_error': found['timing_error']}, headers={'cache-control': 'no-store'})

    async def schedule_body(request: Request) -> dict[str, list[str]]:
        """A schedule sent as JSON, in the shape `schedule_form_values` reads (each field a list of text)."""
        body = json.loads(await request.body() or b'{}')
        if not isinstance(body, dict):
            raise ValueError('Send the schedule as a JSON object.')
        return {name: [str(one) for one in value] if isinstance(value, list) else [str(value)] for name, value in body.items()
                if name != 'do' and isinstance(value, str | int | list) and not isinstance(value, bool)}

    async def schedule_api(request: Request, person: Person) -> Response:
        """`POST /api/v1/schedules/{identifier}` with `{"do": "save", …fields}` (the same fields as creating one; the owner
        only, with an online sign-in, and not while an occurrence is claimed; rotates its grant and keeps it paused or
        active), `"pause"`, `"resume"` or `"delete"` (stops future runs, keeps history and submitted work). The built-in
        control node backup is changed in Retention and privacy (409). Needs `manage-settings`."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not manage schedules.')
        identifier = request.path_params['identifier']
        try:
            body = json.loads(await request.body() or b'{}')
        except ValueError:
            body = None
        action = body.get('do') if isinstance(body, dict) else None
        if action not in ('save', 'pause', 'resume', 'delete'):
            return suite_errors.error_response(400, 'bad_request', 'Choose save, pause, resume or delete.')
        if identifier == BUILTIN_BACKUP:
            return suite_errors.error_response(409, 'conflict', 'Change the control node backup policy in Retention and privacy.')
        try:
            async with schedule_worker.lock:
                row = next((row for row in schedules.rows() if row['id'] == identifier), None)
                if not row:
                    return suite_errors.error_response(404, 'not_found', 'No such schedule.')
                if action == 'save':
                    if not person.key or row['owner_id'] != person.me.get('identity'):
                        return suite_errors.error_response(403, 'forbidden', 'Only the schedule owner may edit it with an online sign-in.')
                    if schedules.has_active(identifier):
                        raise ValueError('Wait for the claimed occurrence to finish before editing this schedule. Submitted benchmarks can be cancelled from Runs.')
                    name, spec = schedule_form_values(await schedule_body(request))
                    token = secrets.token_urlsafe(32)
                    answer = await ask('POST', '/loadcoach/schedules/'+identifier+'/edit', person.key, json={'spec': spec, 'token': token, 'enabled': bool(row['enabled'])})
                    if answer.status_code == 404:
                        raise ValueError('Update LoadCoach on compute before editing schedules.')
                    if not answer.is_success:
                        raise ValueError(answer.json()['error']['message'])
                    schedules.update(identifier, name, spec, token, model_name=answer.json().get('model_name', ''))
                    return JSONResponse({'said': 'Schedule saved.'})
                if action in ('delete', 'resume'):
                    if not person.key:
                        raise ValueError('Delete requires an online sign-in to revoke the schedule authorization.' if action == 'delete' else 'Resume requires an online sign-in.')
                    answer = await ask('POST', '/loadcoach/schedules/'+identifier, person.key, json={'enabled': action == 'resume'})
                    if not answer.is_success:
                        if answer.status_code == 403:
                            return suite_errors.error_response(403, 'forbidden', answer.json()['error']['message'])
                        raise ValueError(answer.json()['error']['message'])
                if action == 'delete':
                    schedules.delete(identifier)
                    return JSONResponse({'said': 'Schedule deleted. History and submitted work are kept.'})
                schedules.enable(identifier, action == 'resume')
        except ServiceUnavailable:
            return suite_errors.error_response(503, 'dependency_unavailable', 'The control node is unavailable; nothing was changed.')
        except (ValueError, TypeError, KeyError) as problem:
            return suite_errors.error_response(422, 'validation_failed', str(problem))
        return JSONResponse({'said': 'Schedule paused.' if action == 'pause' else 'Schedule resumed.'})

    def schedule_form_values(form):
        """Parse schedule form fields into the validated schedule contract."""
        one = lambda key, default='': form.get(key, [default])[-1]
        name, kind = one('name').strip(), one('kind')
        if not 1 <= len(name) <= 80:
            raise ValueError('Give the schedule a name from 1 to 80 characters.')
        spec = validate_schedule({'kind': kind, 'model_id': one('model') if kind == 'benchmark' else '',
            'benchmark': one('benchmark') if kind == 'benchmark' else '', 'timezone': one('timezone'),
            'time': one('time'), 'weekdays': [int(day) for day in form.get('weekdays', [])],
            'missed': one('missed'), 'retention': int(one('retention', '10')),
            **({'machine':one('machine')} if kind in ('benchmark','outstanding') else {'nodes':form.get('nodes', [])}),
            **({'model_ids':form.get('model_ids',[]), 'benchmarks':form.get('benchmarks',[])} if kind=='outstanding' else {})})
        if kind == 'benchmark' and not any(row['id'] == spec['benchmark'] and row['enabled'] for row in benchmarks.state.store.definitions()):
            raise ValueError('Choose an enabled benchmark.')
        return name, spec

    async def alerts_api(request: Request, person: Person) -> Response:
        """`GET /api/v1/alerts`: the Alert desk's episodes, after collecting fresh evidence. Needs `manage-settings`.

        `scope` (open, history, all, unseen, review, unknown), `source`, `q` and `page` filter the 25-row page;
        `selected` names the episode to inspect (the first row otherwise). Every recorded instant is an ISO
        instant in UTC. A step of an episode's investigation carries `allowed`: whether the caller has its
        ability. `format=json` streams every matching episode as a download instead.
        """
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'You may not read operational alerts.')
        await collect_alerts(person.key)
        from weightroom.alert_views import PAGE_SIZE, workspace, export_json
        try:
            view = workspace(alerts, request.query_params, account_owner(person.me["identity"]) if person.me.get("identity") else "system")
        except ValueError as problem:
            return suite_errors.error_response(400, 'bad_request', str(problem))
        if request.query_params.get('format') == 'json':
            return StreamingResponse(export_json(alerts, view), media_type='application/json',
                                     headers={'content-disposition': 'attachment; filename="alerts.json"',
                                              'cache-control': 'no-store', 'x-content-type-options': 'nosniff'})

        def instant(at: object) -> str | None:
            """A recorded epoch as an ISO instant in UTC."""
            return datetime.fromtimestamp(at, timezone.utc).isoformat() if isinstance(at, (int, float)) and not isinstance(at, bool) else None

        def episode(row: dict[str, Any]) -> dict[str, Any]:
            """One episode with its instants, deliveries and investigation, as the page shows them."""
            shown = {key: value for key, value in row.items() if key != 'href'}
            for key in ('first_at', 'last_at', 'checked_at', 'resolved_at', 'acknowledged_at'):
                shown[key] = instant(row.get(key))
            shown['manual'] = bool(row.get('manual'))
            shown['notifications'] = [{**one, 'at': instant(one.get('at'))} for one in row.get('notifications', [])]
            guide = row.get('guide')
            if guide:
                shown['guide'] = {**guide, 'steps': [{**step, 'allowed': not step.get('ability') or step['ability'] in person.can}
                                                     for step in guide.get('steps', [])]}
            return shown

        selected = view['selected']
        return JSONResponse({
            'filters': view['filters'], 'scopes': [{'value': value, 'label': label} for value, label in view['scopes']],
            'rows': [episode(row) for row in view['rows']], 'selected': episode(selected) if selected else None,
            'timeline': [{'title': title, 'at': instant(at)} for title, at in view['timeline']],
            'summary': view['summary'], 'total': view['total'], 'start': view['start'], 'end': view['end'], 'page': view['page'],
            'pages': max(1, -(-view['total'] // PAGE_SIZE)), 'source_names': view['source_names'],
            'sources': [{**source, 'available': bool(source['available']), 'checked_at': instant(source['checked_at'])} for source in view['sources']],
            'available': view['available'], 'checked_at': instant(view['checked_at']), 'threshold': settings.alert_gpu_temperature,
        }, headers={'cache-control': 'no-store'})

    async def alert_action(request: Request, person: Person) -> Response:
        """Record an authorized alert acknowledgement or incident review."""
        if 'manage-settings' not in person.can:
            return Response('You may not change operational alerts.', status_code=403)
        form = await typed(request)
        identifier = request.path_params['identifier']
        if form.get('do') == 'acknowledge':
            alerts.acknowledge(identifier, person.name)
        elif form.get('do') == 'review':
            if not alerts.review(identifier, person.name):
                return Response('Only an open memory-kill incident can be reviewed.', status_code=409)
        else:
            return Response('Choose acknowledge or review.', status_code=400)
        from weightroom.alert_views import return_url
        destination = return_url(form.get('return_to'))
        message = ('Acknowledgement recorded. The condition remains open until recovery.'
                   if form.get('do') == 'acknowledge' else
                   'Incident reviewed and retained in Closed history. Review does not prove memory recovery.')
        return go(destination + ('&' if '?' in destination else '?') + urlencode({'said': message}))

    @asynccontextmanager
    async def lifespan(_: Starlette):
        """Start background workers and release service resources on shutdown."""
        async with benchmarks.router.lifespan_context(benchmarks), conversations.router.lifespan_context(conversations):
            watching = asyncio.create_task(watch())
            alert_watching = asyncio.create_task(watch_alerts())
            scheduling = asyncio.create_task(schedule_worker.run())
            try:
                yield
            finally:
                watching.cancel()
                alert_watching.cancel()
                scheduling.cancel()
                await asyncio.gather(watching, alert_watching, scheduling, return_exceptions=True)
        await database_console.jobs.close()
        await database_operations.jobs.close()
        await chat_client.aclose()
        await plugin_http.aclose()
        response_store.db.close()
        response_settings.db.close()
        plugins.db.close()
        alerts.db.close()
        schedules.db.close()
        if chat_inference is not loadcoach:
            await chat_inference.aclose()
        await benchmark_client.aclose()
        await loadcoach.aclose()
        tool_log.db.close()
        await tool_http.aclose()
        await voice_http.aclose()
        if spotter is not None:
            await spotter.aclose()
        await observation.shutdown(app)

    def route(path: str, handler, method: str = "GET") -> Route:
        """Register the handler behind the service authentication wrapper."""
        return Route(path, for_people(handler), methods=[method])

    from mirrorwall.ui import routes as image_routes
    from soundroom.ui import routes as audio_routes
    from weightroom.response_views import routes as response_routes
    from weightroom.extraction_views import routes as extraction_routes
    from weightroom.download_views import routes as download_routes
    from weightroom.classifier_views import routes as classifier_routes

    from weightroom.remote_views import routes as remote_routes
    from weightroom.docs_views import DocsAPI
    docs_key_file = str(notification_folder / 'machine.key')
    if settings.path:
        docs_key_file = str((Path(settings.path).parent / read_settings(Path(settings.path)).get('turnstile', {}).get('machine_key_file', '../keys/machine.key')).resolve())
    docs_api = DocsAPI(pages.env, ask, source_reference, api_reference, docs_search_cache, docs_key_file, browser_key)
    from weightroom.docs_help import routes as docs_help_routes
    from weightroom import sso_views

    app = suite_app.create(
        lifespan=lifespan,
        exception_handlers={HTTPException: http_error, 500: server_error},
        routes=suite_app.api_routes([
            *docs_api.routes(),
            *docs_help_routes(for_api, ask, loadcoach, ServiceUnavailable),
            route('/docs/ask', web_page),  # moved to the React console; before `/docs/{section}`
            route('/docs/gaps', web_page),
            *image_routes(for_people, page, ask, model_api, platform, for_api=for_api, web_page=web_page),
            *audio_routes(for_people, page, ask, model_api, lambda: settings, platform, content_limits=content_limits,
                          for_api=for_api, web_page=web_page),
            *extraction_routes(for_people, web_page, ask, content_limits),
            *download_routes(for_people, typed, go, ask),
            *response_routes(for_people, for_api, web_page, page, response_store),
            *classifier_routes(for_api, ask, platform, api_base),
            Route('/api/v1/account', for_api(account_api)),
            Route('/api/v1/account', for_api(account_change_api), methods=['POST']),
            Route('/api/v1/account/logs', for_api(account_logs_api)),  # before account_routes' /api/v1/account/{page}
            *account_routes(for_people, for_api, ask, go, platform, conversations.state.workflows,
                            notifications=notifications, notification_note=notification_note, typed=typed),
            *(route(path, web_page) for path in ('/account', '/account/keys', '/account/appearance', '/account/workspace',
                                                '/account/privacy', '/account/logs')),  # moved to the React console (phase 11)
            *notification_routes('/settings/alerts',for_people,typed,go,notifications,notification_render,notification_note),
            route('/plugins/activity', web_page),  # moved to the React console; before `/plugins/{plugin}`, which would take it
            route('/plugins', web_page),
            route('/plugins/{plugin}', web_page),
            route('/plugins/{plugin}/instances/{instance}', web_page),
            *plugin_routes(plugins, plugin_controller, for_people, page, go, typed, for_api),
            *conversations.routes,
            route('/chat/classifier', web_page),  # before Text chat's /chat/{ref}
            route('/chat/tools', tool_chat_web_page),
            route('/chat/tools/{ref}', tool_chat_web_page),
            *sso_views.routes(issuer, issuer_view, ours, typed, browser_address),
            Route("/sign-in", sign_in_page),
            Route("/sign-in", sign_in, methods=["POST"]),
            Mount(console_auth_module.PREFIX, app=console_auth.endpoint(own_session)),  # suite-auth: login, callback, session, logout
            Route("/sign-out", sign_out, methods=["POST"]),
            Route("/pair", pair_node, methods=["POST"]),
            Route("/", for_people(landing)),
            route("/control", control, "POST"),
            route("/requests/{number:int}", request_web_page),
            route("/requests", web_page),
            route("/requests/{number:int}/stop", stop_request, "POST"),
            route('/requests/unlogged/stop', stop_unlogged_request, 'POST'),
            route('/requests/{number:int}/feedback', feedback_do, 'POST'),
            route('/voice/browser/config', voice_config),
            route('/voice/browser/sessions', voice_start, 'POST'),
            WebSocketRoute('/voice/browser/sessions/{sid}/stream', voice_stream),
            route('/system/voice', web_page),
            route('/system/voice/telephone', web_page),
            route('/system/voice/status', web_page),  # moved to the React console; before `{action}`, which would take it
            route('/system/voice/recordings', voice_recordings),
            route("/compute-nodes", web_page),  # moved to the React console (phase 11)
            route('/settings/image', web_page),  # moved to the React console; before `{section}`
            route('/settings/retention/prune-log', prune_event_log, 'POST'),
            # The settings groups drawn by the React console (phase 11); before `{section}`, which would take them.
            *(route(settings_views.PAGES[name][1], web_page) for name in settings_views.GROUPS if name != 'general'),
            route('/settings/machine', web_page),
            route('/settings/{section}', settings_page),
            Route("/guide", guide_moved),
            route("/docs", docs_page),
            route("/docs/{section}", docs_page),
            route("/docs/{section}/{topic}", docs_page),
            route("/backups", web_page),
            route("/backups/{backup_id}", web_page),
            Route("/api/v1/backups", for_api(backups_api), methods=["GET", "POST"]),
            Route("/api/v1/backups/retention", for_api(backup_retention_api), methods=["POST"]),
            Route("/api/v1/backups/{backup_id}", for_api(backup_preview_api)),
            route("/databases", web_page),
            Route("/api/v1/databases/migrations/{profile}/preview", for_api(database_migration_preview_api), methods=["POST"]),  # before the desk's catch-all
            Route("/api/v1/databases/{operation:path}", for_api(databases_api), methods=["GET", "POST"]),
            Route("/databases/{machine}/operation/{operation:path}", for_people(database_node_operation), methods=["GET", "POST"]),
            route("/databases/{machine}/{database}/details", database_details),
            route("/databases/migrations/{profile}/start", database_migration_start, "POST"),
            route("/databases/{machine}/{database}/dump", database_dump),
            *remote_routes(for_people, for_api, tool_http, typed, go),
            route("/tools", web_page),
            Route("/api/v1/tools", for_api(tools_api), methods=["GET", "POST"]),
            Route("/api/v1/tools/message", for_api(tools_message_api), methods=["POST"]),
            route("/cards", cards_page),
            route("/settings/model-files", change_file_locations, "POST"),
            route("/settings/{program}", change_settings, "POST"),
            route('/workflows',web_page),
            route('/workflows/{workflow}',workflow_web_page),
            route('/collections',web_page),
            route('/collections/{collection}',collection_web_page),
            route('/collections/{collection}/sources/{chunk}',collection_web_page),
            route('/collections/{collection}/documents/{document}/download',collection_download),
            route("/chat/{ref}", chat_web_page),
            route("/benchmarks", benchmark_page),
            route("/benchmarks/run/{number}", benchmark_web_page),
            route("/benchmarks/results", benchmark_web_page),
            route("/benchmarks/node-measurements", benchmark_web_page),
            route("/benchmarks/compare", benchmark_web_page),
            route("/benchmarks/runs", benchmark_web_page),
            route("/benchmarks/manage", benchmark_web_page),
            route("/benchmarks/{section}", benchmark_page),
            route("/benchmarks/{section}", benchmark_do, "POST"),
            route('/reliability', reliability_do, 'POST'),
            route('/log/reliability', reliability_do, 'POST'),
            route("/allowances", web_page),
            route("/log/{number:int}", entry_web_page),
            route("/output", web_page),
            route("/users", web_page),  # moved to the React console (phase 11)
            route("/users/{name}", user_web_page),
            route("/groups", web_page),
            route("/groups/{name}", group_web_page),
            route("/models", web_page),  # moved to the React console (phase 11)
            route("/model-files", model_files_picker),
            route("/dry-fit", web_page),  # moved to the React console (phase 11); not under /models/, where everything after is a model's name
            Route("/api/v1/dry-fit", for_api(fit_api)),
            Route("/api/v1/dry-fit", for_api(fit_change_api), methods=["POST"]),
            Route("/api/v1/dry-fit/roles", for_api(fit_roles_api)),
            route("/models/{name:path}", model_web_page),  # moved to the React console (phase 11)
            route("/machines", machines_page),
            route("/telemetry/{fingerprint}", telemetry_host),
            Route("/telemetry/nodes/{name}/wake", for_people(wake_node), methods=["POST"]),
            Route('/alerts/{identifier}', for_people(alert_action), methods=['POST']),
            route('/schedules', web_page),
            Route('/api/v1/schedules', for_api(schedules_api), methods=['GET', 'POST']),
            Route('/api/v1/schedules/timing', for_api(schedule_timing_api)),
            Route('/api/v1/schedules/{identifier}', for_api(schedule_api), methods=['POST']),
            route("/machine/services/{name}/{action}", act_on_service, "POST"),
            route("/machine/power/{action}", power_action, "POST"),
            Route("/wake", for_people(wake_compute), methods=["POST"]),
            route("/files", web_page),  # moved to the React console (phase 11)
            route("/file", web_page),
            Route("/api/v1/files", for_api(files_api)),
            Route("/api/v1/files", for_api(files_change_api), methods=["POST"]),
            Route("/api/v1/file", for_api(file_api)),
            Route("/api/v1/file", for_api(file_change_api), methods=["POST"]),
            Route("/api/v1/downloads", for_api(downloads_api), methods=["GET", "POST"]),
            route("/roles", web_page),
            Route("/api/v1/roles", for_api(roles_api), methods=["GET", "POST"]),
            Route("/api/v1/models", for_api(models_api)),
            Route("/api/v1/models", for_api(add_model_api), methods=["POST"]),
            Route("/api/v1/models/editor", for_api(models_editor_api)),
            Route("/api/v1/models/measure", for_api(measure_models_api), methods=["POST"]),
            Route("/api/v1/model-installations/{number}/retry", for_api(retry_model_install_api), methods=["POST"]),
            Route("/api/v1/models/{name:path}", for_api(model_api_view)),
            Route("/api/v1/models/{name:path}", for_api(model_change_api), methods=["POST"]),
            route("/cloud-apis", web_page),
            Route("/api/v1/cloud-apis", for_api(cloud_apis_api), methods=["GET", "POST"]),
            Route("/api/v1/cloud-apis/{name}/models", for_api(cloud_offers_api)),
            route("/outside", outside_redirect),
            route("/batches", web_page),
            route("/batches", batch_do, "POST"),
            route("/batches/{number}", batch_file),
            route("/hub", web_page),  # moved to the React console (phase 11)
            Route("/api/v1/hub", for_api(hub_api)),
            Route("/api/v1/hub", for_api(hub_start_api), methods=["POST"]),
            Route("/api/v1/shell", for_api(shell_api)),
            Route("/api/v1/strip/stream", for_api(strip_api)),
            Route("/api/v1/apps", for_api(apps_api)),
            Route("/api/v1/apps/logs", for_api(app_logs_api)),
            Route("/api/v1/users", for_api(users_api)),
            Route("/api/v1/users", for_api(add_user_api), methods=["POST"]),
            Route("/api/v1/users/{name}", for_api(change_user_api), methods=["POST"]),
            Route("/api/v1/groups", for_api(groups_api)),
            Route("/api/v1/groups", for_api(add_group_api), methods=["POST"]),
            Route("/api/v1/groups/{name}", for_api(change_group_api), methods=["POST"]),
            Route("/api/v1/components", for_api(components_api)),
            Route("/api/v1/fingerprints", for_api(fingerprints_api)),
            Route("/api/v1/telemetry", for_api(telemetry_api)),
            Route("/api/v1/alerts", for_api(alerts_api)),
            Route("/api/v1/usage", for_api(usage_api)),
            Route("/api/v1/reliability", for_api(reliability_api)),
            Route("/api/v1/requests", for_api(requests_api)),
            Route("/api/v1/batches", for_api(batches_api)),
            Route("/api/v1/benchmarks/run/{number}", for_api(benchmark_run_api)),
            Route("/api/v1/benchmarks/manage", for_api(benchmark_manage_api), methods=["POST"]),
            Route("/api/v1/collections", for_api(collections_api)),
            Route("/api/v1/collections", for_api(collections_change_api), methods=["POST"]),
            Route("/api/v1/collections/{collection}", for_api(collections_api)),
            Route("/api/v1/collections/{collection}", for_api(collections_change_api), methods=["POST"]),
            Route("/api/v1/collections/{collection}/sources/{chunk}", for_api(collection_source_api)),
            Route("/api/v1/docs", for_api(docs_api_page)),
            Route("/api/v1/docs/{section}", for_api(docs_api_page)),
            Route("/api/v1/docs/{section}/{topic}", for_api(docs_api_page)),
            Route("/api/v1/workflows", for_api(workflows_api)),
            Route("/api/v1/workflows", for_api(workflows_change_api), methods=["POST"]),
            Route("/api/v1/workflows/{workflow}", for_api(workflows_api)),
            Route("/api/v1/workflows/{workflow}", for_api(workflows_change_api), methods=["POST"]),
            Route("/api/v1/benchmarks/{section}", for_api(benchmarks_api)),
            Route("/api/v1/requests/{number:int}", for_api(request_api)),
            Route("/api/v1/log/{number:int}", for_api(entry_api)),
            Route("/api/v1/ask", for_api(ask_api), methods=["POST"]),
            Route("/api/v1/output", for_api(output_api)),
            Route("/api/v1/status", for_api(status_api)),
            Route("/api/v1/voice/status", for_api(voice_status_api)),
            Route("/api/v1/voice/calls/{call_id}/end", for_api(voice_end_call_api), methods=["POST"]),
            Route("/api/v1/system/voice", for_api(voice_settings_api)),
            Route("/api/v1/system/voice/telephone", for_api(voice_telephone_api), methods=["GET", "POST"]),
            Route("/api/v1/system/voice/preview", for_api(voice_preview_api), methods=["POST"]),
            Route("/api/v1/system/voice/regenerate", for_api(voice_regenerate_api), methods=["POST"]),
            Route("/api/v1/log", for_api(log_api)),
            Route("/api/v1/log/choices", for_api(log_choices_api)),
            Route("/api/v1/chat/tools", for_api(tool_chat_index_api)),
            Route("/api/v1/chat/tools", for_api(tool_chat_api), methods=["POST"]),
            Route("/api/v1/chat/tools/{operation:path}", for_api(tool_chat_api), methods=["GET", "POST"]),
            Route("/api/v1/chat", for_api(chat_api)),
            Route("/api/v1/chat", for_api(chat_start_api), methods=["POST"]),
            Route("/api/v1/chat/{ref}", for_api(chat_conversation_api), methods=["GET", "POST", "DELETE"]),
            Route("/api/v1/chat/{ref}/messages", for_api(chat_conversation_api), methods=["POST"]),
            Route("/api/v1/chat/{ref}/stop", for_api(chat_conversation_api), methods=["POST"]),
            Route("/api/v1/chat/{ref}/stream", for_api(chat_stream_api)),
            Route("/api/v1/allowances", for_api(allowances_api), methods=["GET", "POST"]),
            Route("/api/v1/settings", for_api(general_settings_api)),
            Route("/api/v1/settings/machine", for_api(machine_settings_api)),
            Route("/api/v1/settings/image", for_api(image_settings_api), methods=["GET", "POST"]),
            Route("/api/v1/compute-nodes", for_api(compute_nodes_api)),
            Route("/api/v1/compute-nodes/lifecycle", for_api(compute_lifecycle_api), methods=["POST"]),
            Route("/api/v1/compute-nodes/gpus", for_api(compute_gpus_api), methods=["POST"]),
            Route("/api/v1/compute-nodes/engines", for_api(compute_engine_api), methods=["POST"]),
            Route("/api/v1/compute-nodes/machine-key", for_api(compute_machine_key_api), methods=["POST"]),
            Route("/api/v1/compute-nodes/pair", for_api(compute_pair_api), methods=["POST"]),
            Route("/api/v1/settings/history", for_api(settings_history_api), methods=["GET", "POST"]),
            Route("/api/v1/settings/model-files", for_api(model_files_api), methods=["POST"]),
            Route("/api/v1/settings/{program}", for_api(settings_save_api), methods=["POST"]),
            *(Route(path, for_people(web_page)) for path in web_console.MIGRATED),
            Mount("/web/assets", StaticFiles(directory=web_console.assets_dir(), check_dir=False)),
            Mount("/voice/static", StaticFiles(directory=HERE.parent / "voice" / "static")),
            Mount("/static", StaticFiles(directory=HERE / "static")),
        ]),
    )

    app.state.conversations = conversations
    app.state.plugins = plugins
    app.state.plugin_controller = plugin_controller
    app.state.benchmarks = benchmarks
    app.state.databases = database_registry
    app.state.notifications = notifications
    app.state.collect_alerts = collect_alerts
    app.state.alerts = alerts
    app.state.schedules, app.state.schedule_worker = schedules, schedule_worker
    app.state.issuer = issuer
    app.state.console_auth = console_auth
    app.add_middleware(sso_views.IssuerHost, issuer=issuer)  # on the issuer's host name, only signing in answers
    app.add_middleware(ClientOrigin)
    from loadcoach.client_address import ProxyAddress
    app.add_middleware(ProxyAddress, trusted=settings.trusted_proxies)
    app.add_middleware(Barrier, gate=gate)
    from loadcoach.log import Log
    app.state.responses = response_store
    app.state.docs_api = docs_api
    app.state.docs_help_http = loadcoach
    app.state.tool_http = tool_http
    observation_log = Log(database_registry.database("weightroom.accounts"))
    database_operations.audit = lambda event, owner, **detail: observation_log.add('database', event, owner, machine='front', **detail)
    applied_observation_policy = apply_observation_policy(observation_log.db, settings)
    # Handle console failures before observation's generic JSON fallback, retaining its request ID.
    app.add_middleware(ExceptionMiddleware, handlers={Exception: server_error})
    # Every answer carries the suite's strict Content-Security-Policy (SECURITY-006); a page that sets its own
    # (the React console's, with its style nonce; the issuer's, without form-action) keeps it.
    # Voice chat, Transcribe and voice recording use the microphone. Uploads are bounded by each route.
    suite_app.finish(app, "weightroom", log=observation_log, max_body_bytes=None,
                     permissions={"microphone": "(self)"})
    # Liveness and readiness in the suite's shape, ahead of every other route. No key: they name nothing.
    app.router.routes[:0] = suite_health.routes("weightroom", {"database": (lambda: observation_log.db.execute("SELECT 1").fetchone(), True)})
    return app


cli = typer.Typer(**CLI)
cli.add_typer(users_cli, name="user", help="Users, their keys and their passwords, kept on this machine.")
cli.add_typer(groups_cli, name="group", help="Groups, and what their members may do. Alone, it lists them.")
cli.add_typer(log_cli, name="log", help="Read what was done to the accounts. `log verify` checks that it has not been altered.")


@cli.callback(invoke_without_command=True)
def root(ctx: typer.Context, config: Annotated[Path, typer.Option(metavar="FILE", help="The settings file.")] = Path("settings/weightroom.toml")) -> None:
    # Each paragraph is one line here, because Typer keeps the line breaks it is given.
    """weightroom: the pages people use, on the control node, and the accounts behind them.

    With no command it runs the site, which is what its service does: signing in, the first page with what compute is doing, Models, Files, Machine and My account. It keeps web chat, benchmark evidence and plugin settings on the control node. Pages ask compute through turnstile, with the key of whoever is signed in.

    The users, their keys and the groups are kept on this machine, in the store weightroom shares with turnstile. The `user` and `group` commands read and write it themselves. They need no key and work whether or not anything is running, which makes them the way back in if every key is lost. Unlike the site, they are held to no rules about who may raise whom: whoever can run them owns the file.

    Every setting is explained in settings/examples/weightroom.toml and settings/defaults/weightroom.toml. Its own key is in the file that key_file names, never in the settings.
    """
    if ctx.invoked_subcommand is None:
        suite_log.configure("weightroom")
        settings = load_settings(config)
        # Long-lived browser streams must never make a routine service restart wait
        # indefinitely. Uvicorn cancels any connection that misses this drain window. Its own access
        # log is off: the one `http.request` line per request is written from the route template.
        return uvicorn.run(build_app(settings), host=settings.host, port=settings.port,
                           timeout_graceful_shutdown=5, proxy_headers=False, access_log=False, log_config=None)

    @cache
    def accounts() -> tuple[None, Users, Log]:
        """The accounts on this machine, and the log of what was done to them, for the user, group and log commands."""
        told = read_settings(config)
        store = front_stores(told.get("databases", {}), config.parent, config.parent / told.get("data", ".")).database("weightroom.accounts")
        groups = {name: read_group(name, section) for name, section in told.get("groups", {}).items()}
        from loadcoach.setting_catalog import default_for
        from loadcoach.settings import Changes, live
        changes = Changes(store)
        users = Users(store,groups)
        users.policy_getter = lambda name: live('turnstile',name,told.get('turnstile',{}).get(name,default_for('turnstile',name)),changes=changes)
        return None, users, Log(store, keep_days=0)

    ctx.obj = accounts
    told = read_settings(config) if config.is_file() else {}
    ctx.meta["stores"] = lambda: DatabaseRegistry.from_config(  # the control node's stores, for roles-from
        told.get("databases", {}), config.parent,
        {"weightroom.roles": config.parent / told.get("data", ".") / "roles.db", "weightroom.benchmarks": config.parent / told.get("data", ".") / "benchmarks.db",
         "weightroom.accounts": config.parent / told.get("data", ".") / "accounts.db"})
    ctx.meta["keys"] = str((config.parent / told.get("turnstile", {}).get("hosted_keys", "") if told.get("turnstile", {}).get("hosted_keys")
                            else (config.parent / told.get("turnstile", {}).get("machine_key_file", "../keys/machine.key")).parent).resolve())


@cli.command("pair")
def pair(ctx: typer.Context, minutes: Annotated[int, typer.Option(help="How long the code works.")] = pairing.MINUTES,
         url: Annotated[str, typer.Option(help="The console's address as the GPU node reaches it, such as https://console.example (behind a proxy).")] = "") -> None:
    """Make a one-time code that lets a GPU node join this console, and print what to run on it.

    The code works once, for the minutes given. The node is recorded in this settings file when it
    joins, and turnstile and weightroom restart to use it. A console that listens only on 127.0.0.1
    behind its proxy needs --url, the HTTPS address that proxy serves.
    """
    config = Path(ctx.find_root().params["config"])
    told = read_settings(config)
    code, expires = pairing.make_code(config.parent / told.get("data", "."), "command-line", minutes)
    if url and not re.fullmatch(r"https?://[^/\s]+/?", url):
        raise typer.BadParameter("give the console's address, such as https://console.example", param_hint="--url")
    if not url and told.get("host", "0.0.0.0") in pairing.LOOPBACK:
        raise typer.BadParameter("this console listens only on 127.0.0.1 behind its proxy: give the HTTPS address it serves, such as https://console.example",
                                 param_hint="--url")
    console = url.rstrip("/") or pairing.console_url("", told.get("port", 8440))
    until = datetime.fromtimestamp(expires).strftime("%H:%M")
    print(f"Pairing code {code}, good once until {until}. On the GPU machine, run:\n\n  {pairing.command(console, code)}\n")  # command output


@cli.command("accounts-from")
def accounts_from(ctx: typer.Context, file: Annotated[Path, typer.Argument(metavar="FILE", help="A copy of compute's LoadCoach database, such as data/loadcoach.db.")]) -> None:
    """Take the users, their keys and passwords, and the groups from compute's database, once.

    For the move to the control node in milestone 76. Only hashes are kept, so every key and password goes on working. It refuses if there are users here already. The file is only read: compute's own copy stays as it was, which is the way back.
    """
    _, users, log = ctx.obj()
    if users.any():
        raise SystemExit("There are users here already. This is for the first move only.")
    taken = sqlite3.connect(f"file:{file}?mode=ro", uri=True)
    if taken.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='spending_allowances'").fetchone() and taken.execute('SELECT 1 FROM spending_allowances LIMIT 1').fetchone():
        taken.close()
        raise SystemExit('The legacy accounts-only move cannot copy spending policies. Use the verified full-store transfer workflow.')
    with users.db:
        users.db.execute("DELETE FROM groups")  # the first groups from the settings, which the move replaces
        for table in ("groups", "users", "keys"):
            rows = taken.execute(f"SELECT * FROM {table}")
            columns = [one[0] for one in rows.description]
            users.db.executemany(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))})", rows.fetchall())
    count, groups = len(users.memberships()), len(list(users.groups))
    log.add("user", "moved-here", "command-line", users=count, groups=groups, source=str(file))
    print(f"Took {count} users and {groups} groups from {file}.")  # command output


@cli.command("roles-from")
def roles_from(ctx: typer.Context, file: Annotated[Path, typer.Argument(metavar="FILE", help="A copy of compute's LoadCoach database, such as data/loadcoach.db.")]) -> None:
    """Take the roles and the last seven days of reliability from compute's database, once, and publish the benchmark evidence kept here.

    For the move to the control node in milestone 83. It refuses if there are roles here already. The file is only read: compute's own copy stays as it was, which is the way back. Run it with turnstile stopped.
    """
    stores, (_, _, log) = ctx.meta["stores"](), ctx.obj()
    roles = Roles(stores.database("weightroom.roles"))
    if roles.names():
        raise SystemExit("There are roles here already. This is for the first move only.")
    taken = sqlite3.connect(f"file:{file}?mode=ro", uri=True)
    with roles.db:
        RoleEvidence(roles.db), Reliability(roles.db)  # their tables, made before they are filled
        for table, recent in (("roles", ""), ("reliability_state", ""), ("reliability_outcomes", " WHERE at >= ?")):
            rows = taken.execute(f"SELECT * FROM {table}{recent}", (time.time() - WINDOW,) if recent else ())
            columns = [one[0] for one in rows.description]
            roles.db.executemany(f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))})", rows.fetchall())
    # The evidence is made from the benchmark runs kept here, so it is published again from them rather than copied.
    snapshot = Benchmarks(stores.database("weightroom.benchmarks")).role_snapshot()
    RoleEvidence(roles.db).accept(snapshot)
    count, outcomes = len(roles.names()), roles.db.execute("SELECT COUNT(*) FROM reliability_outcomes").fetchone()[0]
    log.add("role", "moved-here", "command-line", roles=count, outcomes=outcomes, evidence=len(snapshot["results"]), source=str(file))
    print(f"Took {count} roles and {outcomes} reliability outcomes from {file}, and published {len(snapshot['results'])} benchmark results.")  # command output


@cli.command("outside-from")
def outside_from(ctx: typer.Context, file: Annotated[Path, typer.Argument(metavar="FILE", help="A copy of compute's LoadCoach database, such as data/loadcoach.db.")]) -> None:
    """Take the outside services and the models they offer from compute's database, once.

    For the move of hosted models to the control node (milestone 114). It refuses if there are services here already. The file is only read: compute's own copy stays as it was, which is the way back. The keys are not in a database: copy each NAME.key file by hand into the folder beside this machine's machine key, readable by you alone.
    """
    stores, (_, _, log) = ctx.meta["stores"](), ctx.obj()
    kept = Services(stores.database("weightroom.accounts"), ctx.meta["keys"])
    if kept.names():
        raise SystemExit("There are outside services here already. This is for the first move only.")
    taken = sqlite3.connect(f"file:{file}?mode=ro", uri=True)
    rows = taken.execute("SELECT name, settings FROM services ORDER BY position, name").fetchall()
    for name, settings in rows:
        kept.put(name, json.loads(settings))
    log.add("service", "moved-here", "command-line", services=len(rows), source=str(file))
    print(f"Took {len(rows)} outside services from {file}. Copy their NAME.key files into the keys folder by hand: " + ", ".join(f"{name}.key" for name, _ in rows) + ".")  # command output


@cli.command("batches-from")
def batches_from(ctx: typer.Context, file: Annotated[Path, typer.Argument(metavar="FILE", help="A copy of compute's LoadCoach database, such as data/loadcoach.db.")]) -> None:
    """Take the uploaded files, the batches and their requests from compute's database, once. Batches still under way go on here.

    For the move of batches to the control node (milestone 115). External tasks (benchmarks) stay where they are. It refuses if there are batches here already. The file is only read: compute's own copy stays as it was, which is the way back. Run it with turnstile stopped.
    """
    stores, (_, _, log) = ctx.meta["stores"](), ctx.obj()
    kept = Batches(stores.database("weightroom.accounts"))
    if kept.db.execute("SELECT 1 FROM batches LIMIT 1").fetchone():
        raise SystemExit("There are batches here already. This is for the first move only.")
    taken = sqlite3.connect(f"file:{file}?mode=ro", uri=True)
    ours = ", ".join("?" for _ in ENDPOINTS)
    moved = {}
    with kept.db:
        batch_rows = taken.execute(f"SELECT * FROM batches WHERE endpoint IN ({ours})", ENDPOINTS)
        columns = [one[0] for one in batch_rows.description]
        wanted = batch_rows.fetchall()
        numbers = [row[columns.index("id")] for row in wanted]
        kept.db.executemany(f"INSERT INTO batches ({', '.join(columns)}) VALUES ({', '.join('?' * len(columns))})", wanted)
        moved["batches"] = len(wanted)
        files = {row[columns.index(name)] for row in wanted for name in ("input_file", "output_file", "error_file") if row[columns.index(name)]}
        for table, where, values in (("batch_lines", "batch IN ({})", numbers), ("files", "id IN ({})", sorted(files))):
            if not values:
                continue
            rows = taken.execute(f"SELECT * FROM {table} WHERE {where.format(', '.join('?' * len(values)))}", values)
            names = [one[0] for one in rows.description]
            found = rows.fetchall()
            kept.db.executemany(f"INSERT INTO {table} ({', '.join(names)}) VALUES ({', '.join('?' * len(names))})", found)
            moved[table] = len(found)
    log.add("batch", "moved-here", "command-line", source=str(file), **moved)
    print(f"Took {moved.get('batches', 0)} batches, {moved.get('batch_lines', 0)} requests and {moved.get('files', 0)} files from {file}.")  # command output


@cli.command("log-from")
def log_from(ctx: typer.Context, file: Annotated[Path, typer.Argument(metavar="FILE", help="A copy of compute's LoadCoach database, such as data/loadcoach.db.")]) -> None:
    """Take compute's event log and the requests it keeps in full, once, into the log kept here, chained here as they come.

    For the move to the control node in milestone 91. Each entry keeps its time and compute's number for it. It refuses if entries from compute are here already. The file is only read: compute's own copy stays as it was, which is the way back. Run it with turnstile stopped, before compute's LoadCoach starts sending its entries.
    """
    _, _, log = ctx.obj()
    if log.db.execute("SELECT 1 FROM events WHERE kind = 'log' AND what = 'moved-here' LIMIT 1").fetchone():
        raise SystemExit("Compute's log was moved here already. This is for the first move only.")
    # A move cut short goes on where it stopped: an entry that is here already is not taken again.
    taken = sqlite3.connect(f"file:{file}?mode=ro", uri=True)
    texts = [{"entry": entry, "asked": asked, "said": said} for entry, asked, said in taken.execute("SELECT entry, asked, said FROM texts")]
    rows = taken.execute(f"SELECT {COLUMNS} FROM events ORDER BY id")
    count = 0
    while batch := rows.fetchmany(1000):
        log.take(LEGACY, [dict(zip(COLUMNS.split(", "), row)) for row in batch], [], 0)
        count += len(batch)
    log.take(LEGACY, [], texts, len(texts))
    log.add("log", "moved-here", "command-line", entries=count, texts=len(texts), source=str(file))
    print(f"Took {count} entries and {len(texts)} requests kept in full from {file}.")  # command output


def main() -> None:
    """Run the configured WeightRoom console and its existing background workers."""
    try:
        cli()
    except ValueError as problem:  # a mistake in what was asked for: said in one line, not as a traceback
        raise SystemExit(str(problem)) from None
