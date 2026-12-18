"""Requests that reach Turnstile through the public reverse proxy (api.jpk.sh).

nginx connects to Turnstile's TLS listener with a suite certificate of its own, named in
`tls_proxy_names`. Only such a connection may say where its client really is (`X-Real-IP`, which
nginx sets itself). Everything else keeps its socket address, so the header can never be forged
from elsewhere, and nginx never looks like this machine itself (which may sign in with a password).

Proxied requests are also held to what is published (galaxy-standards decision 43): only `/v1/`
and `/owg/`, repeated bad keys from one address locked out for a while, and a ceiling on unsafe
requests per key each minute. Requests from the suite's apps, the LAN and this machine are untouched.
"""

from __future__ import annotations

import hashlib
import json
import math
import time
from collections import deque
from ipaddress import ip_address

from turnstile import listeners

PUBLISHED = ("/v1/", "/owg/")
UNSAFE = frozenset({"POST", "PUT", "PATCH", "DELETE"})
REAL_IP = b"x-real-ip"
VIA_PROXY = "turnstile.via_proxy"  # set in the scope of a proxied request


def proxied(scope) -> bool:
    """Whether this request came through the public reverse proxy."""
    return bool(scope.get(VIA_PROXY))


def _answer(status: int, message: str, code: str, retry_after: float | None = None):
    """An ASGI response in Turnstile's error shape."""
    body = json.dumps({"error": {"message": message, "type": "turnstile_error", "code": code}}).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
    if retry_after is not None:
        headers.append((b"retry-after", str(max(1, math.ceil(retry_after))).encode()))

    async def send_it(send) -> None:
        """Send the whole answer."""
        await send({"type": "http.response.start", "status": status, "headers": headers})
        await send({"type": "http.response.body", "body": body})

    return send_it


class TrustedProxy:
    """Take the client's address from a trusted proxy's connection, and keep proxied requests to what is published."""

    def __init__(self, app, names) -> None:
        """`names`: the certificate names of trusted proxies, such as api-proxy.suite.internal."""
        self.app, self.names = app, frozenset(name.lower() for name in names)

    async def __call__(self, scope, receive, send):
        """Rewrite the client of a proxied request to the address nginx gives, then pass it on."""
        if scope["type"] not in ("http", "websocket") or not self.names:
            return await self.app(scope, receive, send)
        key = listeners.connection_key(scope.get("client"), scope.get("server"))
        if not (listeners.PEERS.get(key, frozenset()) & self.names):
            return await self.app(scope, receive, send)
        given = dict(scope.get("headers", [])).get(REAL_IP, b"").decode("latin-1").strip()
        try:
            address = str(ip_address(given))
        except ValueError:
            address = ""
        headers = [(k, v) for k, v in scope["headers"] if k != REAL_IP]
        scope = {**scope, "headers": headers, VIA_PROXY: True, "client": (address, 0) if address else None}
        if not scope["path"].startswith(PUBLISHED):
            if scope["type"] == "websocket":
                return await send({"type": "websocket.close", "code": 4404})
            return await _answer(404, "Not found.", "not_found")(send)
        return await self.app(scope, receive, send)


class ProxyLimits:
    """Lock out an address after repeated bad keys, and limit unsafe requests per key, for proxied requests only.

    `failures()`, `window_minutes()` and `lockout_minutes()` are the sign-in limits, read live; an
    address may fail four times as often as one account may (the shared-address rule of sign-in).
    `per_minute()` is the unsafe-request ceiling per key; 0 turns it off.
    """

    def __init__(self, app, failures, window_minutes, lockout_minutes, per_minute, clock=time.monotonic) -> None:
        """Keep counts in memory; a restart forgets them, which only ever lets someone in sooner."""
        self.app, self.clock = app, clock
        self.failures, self.window_minutes, self.lockout_minutes, self.per_minute = failures, window_minutes, lockout_minutes, per_minute
        self.failed: dict[str, deque] = {}
        self.locked: dict[str, float] = {}
        self.unsafe: dict[str, deque] = {}

    def _prune(self, now: float) -> None:
        """Drop counts that no longer matter, so memory stays bounded by recent callers."""
        window = self.window_minutes() * 60
        for address in [a for a, until in self.locked.items() if until <= now]:
            del self.locked[address]
        for table, keep in ((self.failed, window), (self.unsafe, 60)):
            for name in [n for n, times in table.items() if not times or now - times[-1] > keep]:
                del table[name]

    async def __call__(self, scope, receive, send):
        """Refuse a locked-out address or a key over its ceiling; count the bad keys the app turns away."""
        if scope["type"] != "http" or not proxied(scope):
            return await self.app(scope, receive, send)
        now = self.clock()
        if len(self.failed) + len(self.unsafe) + len(self.locked) > 10_000:
            self._prune(now)
        address = (scope.get("client") or ("",))[0] or "unknown"
        if self.locked.get(address, 0) > now:
            return await _answer(429, "Too many requests with a wrong key from this address. Try again later.",
                                 "rate_limited", self.locked[address] - now)(send)
        authorization = dict(scope.get("headers", [])).get(b"authorization", b"")
        limit = self.per_minute()
        if limit and authorization and scope.get("method") in UNSAFE:
            name = hashlib.sha256(authorization).hexdigest()
            times = self.unsafe.setdefault(name, deque())
            while times and now - times[0] >= 60:
                times.popleft()
            if len(times) >= limit:
                return await _answer(429, f"More than {limit} changes a minute with this key. Slow down and try again.",
                                     "rate_limited", 60 - (now - times[0]))(send)
            times.append(now)

        async def counted(message):
            """Count a refused key against the address; lock it out at the limit."""
            if message["type"] == "http.response.start" and message["status"] == 401:
                window = self.window_minutes() * 60
                times = self.failed.setdefault(address, deque())
                while times and now - times[0] >= window:
                    times.popleft()
                times.append(now)
                if len(times) >= 4 * self.failures():
                    self.locked[address] = now + self.lockout_minutes() * 60
                    times.clear()
            await send(message)

        return await self.app(scope, receive, counted)
