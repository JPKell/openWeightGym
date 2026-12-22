"""Shared layout for the standalone API and MCP diagnostic pages."""

import secrets
from pathlib import Path

from jinja2 import Environment, FileSystemLoader, select_autoescape
from starlette.responses import HTMLResponse
from suite_common.middleware import build_csp


def diagnostic_page(template: Path) -> HTMLResponse:
    """Render a standalone diagnostic page with the shared layout beside it in `loadcoach/pages`.

    Its one `<style>` and one `<script>` carry a nonce made for this answer, and the page's
    Content-Security-Policy (the suite's, SECURITY-006) allows only those: no inline attribute,
    handler or injected element runs."""
    environment = Environment(
        loader=FileSystemLoader([template.parent, Path(__file__).with_name("pages")]),
        autoescape=select_autoescape(["html"]),
    )
    nonce = secrets.token_urlsafe(18)
    policy = build_csp({"script-src": f"'self' 'nonce-{nonce}'", "style-src": f"'self' 'nonce-{nonce}'"})
    return HTMLResponse(environment.get_template(template.name).render(csp_nonce=nonce), headers={"content-security-policy": policy})
