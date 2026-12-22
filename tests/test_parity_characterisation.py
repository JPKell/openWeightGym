"""Characterisation of the routes and pages no other test names (migration phase 0, docs/migration/parity.md).

Each route is pinned to what it answers today to a caller who is not signed in: that it exists, and that it
is guarded. It is the least a later phase must keep; a phase that moves one of these routes writes a test
of what it does, then removes its line here. Regenerate the ledger (scripts/parity-ledger.py) afterwards.
"""

import re

import pytest
from starlette.testclient import TestClient

from plugin_helpers import setup as plugin_setup
from test_weightroom import desk, sign_in  # noqa: F401

# What each route answers today without a key or sign-in (2026-12-21). 303: Weight Room sends the browser to
# sign in; 503: single sign-on is not set up in the test instance; 404 or 400: refused before any account check.
UNSIGNED = {
    ("loadcoach", "GET", "/loadcoach/audio/families"): 401,
    ("loadcoach", "GET", "/loadcoach/audio/packages"): 401,
    ("loadcoach", "GET", "/loadcoach/classifier-conversions"): 401,
    ("loadcoach", "GET", "/loadcoach/classifier-tools"): 401,
    ("loadcoach", "GET", "/loadcoach/database-operations/{operation:path}"): 401,
    ("loadcoach", "GET", "/loadcoach/download-credentials"): 401,
    ("loadcoach", "GET", "/loadcoach/retired-models"): 401,
    ("loadcoach", "GET", "/loadcoach/video-conversions"): 401,
    ("loadcoach", "POST", "/loadcoach/audio/packages"): 401,
    ("loadcoach", "POST", "/loadcoach/classifier-conversions"): 401,
    ("loadcoach", "POST", "/loadcoach/classifier-tools"): 401,
    ("loadcoach", "POST", "/loadcoach/database-operations/{operation:path}"): 401,
    ("loadcoach", "POST", "/loadcoach/download-credentials"): 401,
    ("loadcoach", "POST", "/loadcoach/downloads/discard"): 401,
    ("loadcoach", "POST", "/loadcoach/front-probes/{number}/interrupt"): 403,
    ("loadcoach", "POST", "/loadcoach/schedules/{identifier}"): 401,
    ("loadcoach", "POST", "/loadcoach/schedules/{identifier}/dispatch"): 403,
    ("loadcoach", "POST", "/loadcoach/schedules/{identifier}/edit"): 401,
    ("loadcoach", "POST", "/loadcoach/send-log"): 401,
    ("loadcoach", "POST", "/loadcoach/tasks/{number}/finish"): 404,
    ("loadcoach", "POST", "/loadcoach/tasks/{number}/interrupt"): 404,
    ("loadcoach", "POST", "/loadcoach/video-conversions"): 401,
    ("loadcoach", "POST", "/v1/batches/{number}/cancel"): 401,
    ("turnstile", "DELETE", "/loadcoach/sessions/{identifier}"): 401,
    ("turnstile", "DELETE", "/loadcoach/users/{name}/keys/{key_id}"): 401,
    ("turnstile", "DELETE", "/mirrorwall/assets/{identifier}"): 401,
    ("turnstile", "DELETE", "/mirrorwall/comparisons"): 401,
    ("turnstile", "DELETE", "/mirrorwall/graphs/{identifier}"): 401,
    ("turnstile", "DELETE", "/mirrorwall/jobs/{identifier}"): 401,
    ("turnstile", "DELETE", "/mirrorwall/presets/{identifier}"): 401,
    ("turnstile", "DELETE", "/owg/assets/{identifier}"): 401,
    ("turnstile", "DELETE", "/owg/extraction-assets/{asset}"): 401,
    ("turnstile", "DELETE", "/owg/extraction-presets/{preset}"): 401,
    ("turnstile", "DELETE", "/owg/jobs/{identifier}"): 401,
    ("turnstile", "DELETE", "/owg/sso/sessions/{sid}"): 401,
    ("turnstile", "DELETE", "/soundroom/assets/{identifier}"): 401,
    ("turnstile", "DELETE", "/v1/audio/transcriptions/jobs/{identifier}"): 401,
    ("turnstile", "DELETE", "/v1/responses/{identifier}"): 401,
    ("turnstile", "GET", "/loadcoach/account-notices"): 401,
    ("turnstile", "GET", "/mirrorwall/assets"): 401,
    ("turnstile", "GET", "/mirrorwall/assets/{identifier}/content"): 401,
    ("turnstile", "GET", "/mirrorwall/assets/{identifier}/thumbnail"): 401,
    ("turnstile", "GET", "/mirrorwall/graph-runs/{identifier}"): 401,
    ("turnstile", "GET", "/mirrorwall/graphs"): 401,
    ("turnstile", "GET", "/mirrorwall/graphs/{identifier}"): 401,
    ("turnstile", "GET", "/mirrorwall/jobs/{identifier}/lines"): 401,
    ("turnstile", "GET", "/mirrorwall/presets/{identifier}"): 401,
    ("turnstile", "GET", "/mirrorwall/workflows"): 401,
    ("turnstile", "GET", "/owg/assets/{identifier}"): 401,
    ("turnstile", "GET", "/owg/assets/{identifier}/content"): 401,
    ("turnstile", "GET", "/owg/extraction-assets/{asset}"): 401,
    ("turnstile", "GET", "/owg/extraction-models"): 401,
    ("turnstile", "GET", "/owg/jobs/{identifier}"): 401,
    ("turnstile", "GET", "/owg/jobs/{identifier}/events"): 401,
    ("turnstile", "GET", "/owg/sso/config"): 403,
    ("turnstile", "GET", "/soundroom/assets/{identifier}/content"): 401,
    ("turnstile", "GET", "/soundroom/preferences"): 401,
    ("turnstile", "GET", "/turnstile/artifacts/settings"): 401,
    ("turnstile", "GET", "/turnstile/docs/gaps"): 401,
    ("turnstile", "GET", "/turnstile/docs/status"): 401,
    ("turnstile", "GET", "/turnstile/machines/{name}/cards"): 401,
    ("turnstile", "GET", "/turnstile/machines/{name}/databases/{operation:path}"): 401,
    ("turnstile", "GET", "/turnstile/models/upscalers"): 401,
    ("turnstile", "GET", "/turnstile/pick"): 403,
    ("turnstile", "GET", "/turnstile/settings/history"): 401,
    ("turnstile", "GET", "/turnstile/telemetry/{fingerprint}/history"): 401,
    ("turnstile", "GET", "/v1/audio/transcriptions/jobs/{identifier}"): 401,
    ("turnstile", "GET", "/v1/audio/transcriptions/jobs/{identifier}/content"): 401,
    ("turnstile", "GET", "/v1/responses/{identifier}"): 401,
    ("turnstile", "GET", "/v1/responses/{identifier}/input_items"): 401,
    ("turnstile", "GET", "/v1/videos/{identifier}/content"): 401,
    ("turnstile", "PATCH", "/owg/extractions/{job}/review"): 401,
    ("turnstile", "POST", "/loadcoach/sessions/end-others"): 401,
    ("turnstile", "POST", "/mirrorwall/assets"): 401,
    ("turnstile", "POST", "/mirrorwall/graph-runs/{identifier}/stop"): 401,
    ("turnstile", "POST", "/mirrorwall/graphs"): 401,
    ("turnstile", "POST", "/mirrorwall/graphs/{identifier}/publish"): 401,
    ("turnstile", "POST", "/mirrorwall/graphs/{identifier}/run"): 401,
    ("turnstile", "POST", "/mirrorwall/jobs/{identifier}"): 401,
    ("turnstile", "POST", "/mirrorwall/presets"): 401,
    ("turnstile", "POST", "/owg/account/password"): 403,
    ("turnstile", "POST", "/owg/account/second-step"): 403,
    ("turnstile", "POST", "/owg/classifier-tools/classify"): 400,
    ("turnstile", "POST", "/owg/extractions/{job}/cancel"): 401,
    ("turnstile", "POST", "/owg/jobs/{identifier}/cancel"): 401,
    ("turnstile", "POST", "/soundroom/assets"): 401,
    ("turnstile", "POST", "/soundroom/assets/{identifier}"): 401,
    ("turnstile", "POST", "/soundroom/jobs/{identifier}"): 401,
    ("turnstile", "POST", "/soundroom/lyrics"): 401,
    ("turnstile", "POST", "/soundroom/preferences"): 401,
    ("turnstile", "POST", "/soundroom/voices/{identifier}/share"): 401,
    ("turnstile", "POST", "/turnstile/artifacts/distribute"): 401,
    ("turnstile", "POST", "/turnstile/artifacts/distributions/clear"): 401,
    ("turnstile", "POST", "/turnstile/artifacts/settings"): 401,
    ("turnstile", "POST", "/turnstile/docs/gaps"): 401,
    ("turnstile", "POST", "/turnstile/log/prune"): 403,
    ("turnstile", "POST", "/turnstile/machines/{name}/cards"): 401,
    ("turnstile", "POST", "/turnstile/machines/{name}/databases/{operation:path}"): 401,
    ("turnstile", "POST", "/turnstile/models/install/{number}/retry"): 401,
    ("turnstile", "POST", "/turnstile/tool-app-assertion"): 403,
    ("turnstile", "POST", "/v1/audio/transcriptions/jobs/{identifier}/cancel"): 401,
    ("turnstile", "POST", "/v1/batches/{number}/cancel"): 401,
    ("turnstile", "POST", "/v1/responses/{identifier}/cancel"): 401,
    ("turnstile", "POST", "/v1/videos/{identifier}/cancel"): 401,
    ("turnstile", "POST", "/v1/videos/{identifier}/poster"): 401,
    ("weightroom", "DELETE", "/loadcoach/collections/{collection}"): 401,
    ("weightroom", "DELETE", "/loadcoach/collections/{collection}/documents/{document}"): 401,
    ("weightroom", "GET", "/chat/tools/api/{operation:path}"): 303,
    ("weightroom", "GET", "/collections/{collection}/documents/{document}/download"): 303,
    ("weightroom", "GET", "/databases/{machine}/{database}/details"): 303,
    ("weightroom", "GET", "/loadcoach/collections/{collection}"): 401,
    ("weightroom", "GET", "/loadcoach/collections/{collection}/documents/{document}"): 401,
    ("weightroom", "GET", "/loadcoach/collections/{collection}/sources/{chunk}"): 401,
    ("weightroom", "GET", "/oauth/cancel"): 503,
    ("weightroom", "GET", "/oauth/end-session"): 503,
    ("weightroom", "GET", "/owg/docs/abilities"): 401,
    ("weightroom", "GET", "/owg/docs/article"): 401,
    ("weightroom", "GET", "/owg/docs/catalogue"): 401,
    ("weightroom", "GET", "/owg/docs/endpoints"): 401,
    ("weightroom", "GET", "/owg/docs/settings"): 401,
    ("weightroom", "GET", "/owg/docs/source"): 401,
    ("weightroom", "GET", "/video-api"): 303,
    ("weightroom", "POST", "/account/phone-numbers/{action}"): 303,
    ("weightroom", "POST", "/account/sessions/{identifier}/remove"): 303,
    ("weightroom", "POST", "/backups/retention"): 303,
    ("weightroom", "POST", "/chat/tools/api/{operation:path}"): 303,
    ("weightroom", "POST", "/loadcoach/collections/{collection}"): 401,
    ("weightroom", "POST", "/loadcoach/collections/{collection}/documents"): 401,
    ("weightroom", "POST", "/loadcoach/collections/{collection}/documents/{document}/cancel"): 401,
    ("weightroom", "POST", "/loadcoach/collections/{collection}/documents/{document}/index"): 401,
    ("weightroom", "POST", "/loadcoach/collections/{collection}/query"): 401,
    ("weightroom", "POST", "/loadcoach/tool-conversations/{ref}/actions"): 401,
    ("weightroom", "POST", "/model-installations/{number}/retry"): 303,
    ("weightroom", "POST", "/oauth/consent"): 503,
    ("weightroom", "POST", "/oauth/end-session"): 503,
    ("weightroom", "POST", "/owg/account/{rest:path}"): 503,
    ("weightroom", "POST", "/schedules/{identifier}"): 303,
    ("weightroom", "POST", "/schedules/{identifier}/edit"): 303,
    ("weightroom", "POST", "/settings/machine-key"): 303,
    ("weightroom", "POST", "/tools/credentials/web_search_key"): 303,
    ("weightroom", "POST", "/tools/remotes/{server}"): 303,
}

# Docs library sections no other test opens by name.
DOCS_SECTIONS = ["/docs/administration", "/docs/benchmarks", "/docs/data", "/docs/model-guides", "/docs/monitoring", "/docs/operations"]


def concrete(path):
    """A route template with each parameter filled in."""
    return re.sub(r"\{[^}]+\}", "x", path)


def test_unsigned_callers_get_what_they_get_today(desk):
    browser, switch, _ = desk
    clients = {
        "weightroom": browser,
        "turnstile": TestClient(switch.front, base_url="http://front:8442"),
        "loadcoach": TestClient(switch.wire.app, base_url="http://compute:8442"),
    }
    got = {
        (program, method, path): clients[program].request(method, concrete(path), follow_redirects=False).status_code
        for program, method, path in UNSIGNED
    }
    assert {route: status for route, status in got.items() if status != UNSIGNED[route]} == {}


def test_docs_sections_open_for_a_signed_in_manager(desk):
    browser, _, _ = desk
    sign_in(browser, "jordan")
    for path in DOCS_SECTIONS:
        answer = browser.get(path)
        assert answer.status_code == 200 and "<html" in answer.text, path


def test_plugin_worker_adapter_routes_need_the_worker_key(tmp_path):
    _, _, app, headers = plugin_setup(tmp_path)
    with TestClient(app) as client:
        for path, signed in (("/adapter/v1/capabilities", 200), ("/adapter/v1/health", 200), ("/adapter/v1/runs/x", 404)):
            assert (client.get(path).status_code, client.get(path, headers=headers).status_code) == (401, signed), path


def test_toollocker_web_search_credential_refuses_strangers(tmp_path):
    from toollocker.door import Config, build_app

    config = Config(servers={}, database=str(tmp_path / "tools.db"), machine_key_file=str(tmp_path / "machine.key"))
    with TestClient(build_app(config)) as client:
        assert client.get("/web-search-credential").status_code == 403
        assert client.post("/web-search-credential").status_code == 403


# Settings no other test names (2026-12-21): each stays in the catalogue, and its shipped default, where
# settings/defaults/PROGRAM.toml has one, still passes the catalogue's own check.
SETTINGS = [
    "loadcoach.batch_keep_days",
    "loadcoach.civitai_token_file",
    "loadcoach.front_tls_name",
    "spotter.turnstile_notice",
    "turnstile.allow_classifiers",
    "turnstile.node_ca_provisioner",
    "turnstile.node_ca_url",
    "turnstile.voice_port",
    "voice.max_session_minutes",
    "voice.max_starting_sessions",
    "voice.observability_enabled",
    "voice.observability_export_url",
    "voice.profiles.default.max_context_tokens",
    "voice.profiles.default.max_output_tokens",
    "voice.profiles.default.model",
    "voice.profiles.default.system_prompt",
    "voice.speech_threshold",
    "voice.synthesis.threads",
    "voice-gateway.context_key_file",
    "voice-gateway.conversations_url",
    "voice-gateway.desktop_host",
    "voice-gateway.max_starting_sessions",
    "voice-gateway.observability_enabled",
    "voice-gateway.observability_export_url",
    "voice-gateway.startup_seconds",
    "weightroom.alert_media_free_percent",
    "weightroom.allow_classifiers",
    "weightroom.audio_music_model",
    "weightroom.audio_sound_model",
    "weightroom.audio_speech_model",
    "weightroom.audio_transcription_model",
    "weightroom.observation_alert_hold_seconds",
    "weightroom.observation_error_percent",
    "weightroom.observation_min_samples",
    "weightroom.observation_p95_seconds",
    "weightroom.observation_window_seconds",
    "weightroom.video_soundtrack_remux",
]


@pytest.mark.parametrize("setting", SETTINGS)
def test_settings_keep_their_catalogue_entry_and_a_valid_default(setting):
    import tomllib
    from pathlib import Path

    from loadcoach.setting_catalog import CATALOG, default_for, validate

    program, name = setting.split(".", 1)
    assert (program, name) in CATALOG
    shipped = Path(__file__).resolve().parents[1] / "settings/defaults" / f"{program}.toml"
    value = tomllib.loads(shipped.read_text()) if shipped.exists() else {}
    for part in name.split("."):
        value = value.get(part) if isinstance(value, dict) else None
    value = default_for(program, name) if value is None else value
    if value is not None:
        validate(program, name, value)
