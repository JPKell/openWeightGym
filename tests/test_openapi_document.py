"""API-002: Turnstile's public OpenAPI document is committed and matches the code (scripts/openapi.py)."""

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def script():
    """scripts/openapi.py, loaded as a module."""
    spec = importlib.util.spec_from_file_location("openapi_script", ROOT / "scripts/openapi.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_committed_document_is_what_the_code_serves():
    assert (ROOT / "docs/api/openapi.json").read_text() == script().text(), "run scripts/openapi.py"


def test_it_covers_the_app_routes_and_only_those():
    document = json.loads((ROOT / "docs/api/openapi.json").read_text())
    paths = set(document["paths"]) | set(document["x-websocket-paths"])
    assert {"/v1/chat/completions", "/v1/models", "/v1/responses"} <= paths
    assert all(path.startswith(("/v1/", "/owg/")) for path in paths)
