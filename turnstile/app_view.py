"""What an app is told about the system: enough to use a model, and nothing of how it is built.

The site and turnstile's own work read which exact model, settings, engine build and outside
service answered, to pin it, keep evidence and judge reliability. An app is not told: it gets the
model by the name it asked for. This middleware is the last thing an app's answer passes through,
so everything inside the system keeps reading what it always has.
"""

from __future__ import annotations

import json
from urllib.parse import parse_qs

from loadcoach import statement
from loadcoach.client_origin import SITE_HEADER, site_call
from turnstile.accounts import sees_internals

# Answer headers that say which exact model, settings, build or outside service answered.
HIDDEN_HEADERS = frozenset({
    b"x-loadcoach-model-id", b"x-loadcoach-fingerprint", b"x-loadcoach-configured-fingerprint", b"x-loadcoach-build",
    b"x-loadcoach-answered-id", b"x-loadcoach-answered-fingerprint", b"x-loadcoach-service",
})
# Members of a JSON answer that say the same, wherever they are in it: a model's ID and settings
# fingerprint, the engine build, the weights' hash, the names a model had before, an outside
# service's name, and image/video qualification evidence (which names builds and raw errors).
HIDDEN_FIELDS = frozenset({
    "model_id", "fingerprint", "configured_fingerprint", "build", "content_sha256", "logical_id",
    "name_history", "provider", "qualification", "envelope",
})
# The JSON answers that carry them. Inference answers carry them only in headers; image and video
# answers are handled where they are made (mirrorwall/front.py), as they may be very large.
SCRUBBED = ("/v1/models", "/loadcoach/me", "/owg/extraction-models", "/owg/extractions")
LARGEST = 32 * 2**20  # a catalogue or extraction record is far smaller; a larger answer is passed on as it is


def scrubbed(path: str) -> bool:
    """Whether the JSON answer at this path is cleaned of identity members for an app."""
    return any(path == one or path.startswith(one + "/") for one in SCRUBBED) and not path.endswith("/export")


def without_identity(value):
    """A JSON value with every identity member taken out, at any depth."""
    if isinstance(value, dict):
        return {key: without_identity(item) for key, item in value.items() if key not in HIDDEN_FIELDS}
    if isinstance(value, list):
        return [without_identity(item) for item in value]
    return value


class AppView:
    """Answer an app without the system's identity details; pass everything else through untouched."""

    def __init__(self, app, users, internal_prefix: str = "", key_file: str = "") -> None:
        """`users` resolves a key as turnstile does; keys starting with `internal_prefix` are turnstile's own.

        `key_file` holds weightroom's key: a request it signed as a site call (benchmarks, Collections,
        workflows acting for someone, whatever key that someone used) is the site's, not an app's.
        """
        self.app, self.users, self.internal_prefix, self.key_file = app, users, internal_prefix, key_file
        self.nonces = statement.Nonces()

    def is_app(self, scope) -> bool:
        """Whether this request's key is an app's: not the site's, a program's, a task's or turnstile's own."""
        headers = dict(scope.get("headers", []))
        scheme, _, key = headers.get(b"authorization", b"").decode("latin-1").partition(" ")
        if scheme.lower() != "bearer":
            key = (parse_qs(scope.get("query_string", b"").decode("latin-1")).get("key") or [""])[0]
        if not key or (self.internal_prefix and key.startswith(self.internal_prefix)):
            return False
        user = self.users.by_key(key)
        return user is not None and not sees_internals(user)

    async def __call__(self, scope, receive, send):
        """Strip identity headers from an app's answer, and identity members from its catalogue and records."""
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        site = site_call(scope, self.key_file, self.nonces)
        if SITE_HEADER.encode() in dict(scope.get("headers", [])):  # said once, here; never passed on
            scope = {**scope, "headers": [(name, value) for name, value in scope["headers"] if name != SITE_HEADER.encode()]}
        if site or not self.is_app(scope):
            return await self.app(scope, receive, send)
        clean = scrubbed(scope["path"])
        start, held = None, bytearray()

        async def told(message):
            """Pass the answer on, cleaned."""
            nonlocal start
            if message["type"] == "http.response.start":
                headers = [(name, value) for name, value in message.get("headers", []) if name.lower() not in HIDDEN_HEADERS]
                message = {**message, "headers": headers}
                kind = dict(headers).get(b"content-type", b"")
                if clean and b"json" in kind and b"content-encoding" not in dict(headers):
                    start = message  # sent once the whole body is in, with its new length
                    return
                return await send(message)
            if message["type"] != "http.response.body" or start is None:
                return await send(message)
            held.extend(message.get("body", b""))
            if message.get("more_body") and len(held) <= LARGEST:
                return
            body = bytes(held)
            if not message.get("more_body"):
                try:
                    body = json.dumps(without_identity(json.loads(body)), separators=(",", ":")).encode()
                except ValueError:
                    pass  # not JSON after all: as it came
            headers = [(name, value) for name, value in start["headers"] if name.lower() != b"content-length"]
            if not message.get("more_body"):
                headers.append((b"content-length", str(len(body)).encode()))
            await send({**start, "headers": headers})
            start = None
            await send({"type": "http.response.body", "body": body, "more_body": message.get("more_body", False)})

        return await self.app(scope, receive, told)
