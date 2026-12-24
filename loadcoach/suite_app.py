"""Each service's FastAPI app, wired with the suite's shared foundation (galaxy-standards phase 7).

`create` gives a FastAPI app that carries today's Starlette routes unchanged, and the suite's error
handlers (`suite_common.errors`: one error shape for a refusal FastAPI or Starlette raises, an unknown
path or an unhandled failure). `finish` adds the outer layers once the service has added its own:
the suite's security headers and body limit (`suite_common.middleware`), then OWG's observation
middleware, outermost, which gives every request its id, `x-request-id` and one `http.request` line.

Logging, health and request ids stay OWG's own (`suite_log`, `suite_health`, `observability`): they
already answer in the suite's shapes, and `suite_common.create_app` would configure logging from
`SuiteSettings`, whose fixed variable names OWG's settings files do not use. The handlers' and the
body limit's `request_id` comes from OWG's observation, through `RequestIds`.
"""

from __future__ import annotations

import inspect
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Any, cast

from fastapi import FastAPI
from pydantic import BaseModel
from starlette.requests import Request
from starlette.responses import Response
from starlette.concurrency import run_in_threadpool
from starlette.routing import BaseRoute, Route
from starlette.types import ASGIApp, Receive, Scope, Send
from suite_common import context
from suite_common.errors import install_error_handlers
from suite_common.middleware import BodyLimitMiddleware, SecurityHeadersMiddleware, build_csp

from loadcoach import observability

BODY_LIMIT = 1_048_576  # bytes: the suite's default (SECURITY-005); a route that takes files is listed in `unlimited`


def create(
    routes: Sequence[BaseRoute],
    lifespan: Callable[[Any], Any] | None = None,
    exception_handlers: dict[Any, Callable[..., Any]] | None = None,
) -> FastAPI:
    """A FastAPI app with these routes, as they are, and the suite's error handlers.

    `exception_handlers` replaces the suite's with the service's own: Weight Room answers a missing
    page or a refusal with a console page, not JSON. No OpenAPI document or docs page: these routes
    describe no models yet, and Turnstile's public document is generated separately
    (`docs/api/openapi.json`)."""
    app = FastAPI(
        routes=list(routes),
        lifespan=lifespan,
        exception_handlers=exception_handlers,
        openapi_url=None,
        docs_url=None,
        redoc_url=None,
    )
    if exception_handlers is None:
        install_error_handlers(app)
    return app


def headers_without_policy(app: ASGIApp, permissions: dict[str, str] | None = None) -> ASGIApp:
    """The suite's security headers except Content-Security-Policy, for pages not yet ready for it.

    A policy the app sets itself (the sign-in pages' `frame-ancestors`) still goes out."""
    layer = SecurityHeadersMiddleware(app, permissions=permissions, hsts=False)
    layer.headers = [header for header in layer.headers if header[0] != b"content-security-policy"]
    wrapped: ASGIApp = layer
    return wrapped


class RequestIds:
    """Hands OWG's request and trace ids to `suite_common.context`, so the suite's error bodies name them."""

    def __init__(self, app: ASGIApp) -> None:
        """Wrap `app`."""
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Run the request with the suite's context variables set from OWG's observation."""
        current = observability.CURRENT.get()
        if scope["type"] != "http" or current is None:
            await self.app(scope, receive, send)
            return
        tokens = (context.request_id.set(current.root.request_id), context.trace_id.set(current.root.trace_id))
        try:
            await self.app(scope, receive, send)
        finally:
            context.request_id.reset(tokens[0])
            context.trace_id.reset(tokens[1])


class BodyLimit:
    """The suite's body limit, except under the path prefixes in `unlimited`, which take whole files
    and check their own sizes."""

    def __init__(self, app: ASGIApp, max_bytes: int = BODY_LIMIT, unlimited: tuple[str, ...] = ()) -> None:
        """Wrap `app`; `max_bytes` is the limit, `unlimited` the path prefixes it skips."""
        self.app = app
        self.limited = BodyLimitMiddleware(app, max_bytes=max_bytes)
        self.unlimited = unlimited

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Pass a request under an unlimited prefix straight through; limit the rest."""
        if scope["type"] == "http" and self.unlimited and str(scope.get("path", "")).startswith(self.unlimited):
            await self.app(scope, receive, send)
            return
        await self.limited(scope, receive, send)


def finish(
    app: FastAPI,
    service: str,
    *,
    log: Any = None,
    machine: str = "front",
    max_body_bytes: int | None = BODY_LIMIT,
    unlimited: tuple[str, ...] = (),
    csp_extra: dict[str, str] | None = None,
    policy: bool = True,
    permissions: dict[str, str] | None = None,
    observation_settings: dict[str, Any] | None = None,
) -> Any:
    """Add the outer layers after the service's own middleware; returns `observability.instrument`'s sink.

    Order, outermost first: observation (ids and the request line), `RequestIds`, security headers,
    the body limit, then the service's own middleware and routes. HSTS stays off: these listeners
    are reached by address on the suite's own networks, and the public name's proxy sends it.
    `policy=False` leaves out Content-Security-Policy and keeps the other headers.
    `permissions` opens browser features a page uses, such as {"microphone": "(self)"}.
    `observation_settings` makes the service's own optional observation store, as voice does
    (`observability.configured`), in place of `log`."""
    if max_body_bytes is not None:  # None: every route bounds its own body (Turnstile)
        app.add_middleware(BodyLimit, max_bytes=max_body_bytes, unlimited=unlimited)
    if policy:
        app.add_middleware(SecurityHeadersMiddleware, csp=build_csp(csp_extra), permissions=permissions, hsts=False)
    else:  # Weight Room until its pages carry a nonce (phase 11): every other header still applies
        app.add_middleware(headers_without_policy, permissions=permissions)
    app.add_middleware(RequestIds)
    if observation_settings is not None:
        return observability.configured(app, service, observation_settings)
    return observability.instrument(app, service, log, machine)


def plain(handler: Callable[[Request], Any]) -> Callable[[Request], Awaitable[Response]]:
    """`handler` as a FastAPI endpoint that is handed only the `Request`, whatever its parameters are called.

    FastAPI reads an endpoint's parameters from the request: an unannotated `request` would become a required
    query field (every call refused with 422), and a `user=None` an optional one.
    """

    if inspect.iscoroutinefunction(handler):

        async def endpoint(request: Request) -> Response:
            """Call the handler with the request alone."""
            return cast(Response, await handler(request))

    else:  # a plain function runs in the thread pool, as Starlette ran it

        async def endpoint(request: Request) -> Response:
            """Call the handler with the request alone, off the event loop."""
            return cast(Response, await run_in_threadpool(handler, request))

    endpoint.__doc__ = handler.__doc__ or endpoint.__doc__
    return endpoint


def api_routes(routes: Sequence[BaseRoute], bodies: Mapping[tuple[str, str], type[BaseModel]] | None = None) -> list[BaseRoute]:
    """Starlette routes as FastAPI routes, in the same order, each handed only the `Request` (phase 7 step 2).

    A `Route` to a function or method becomes an `APIRoute` with the same path, methods (HEAD included where
    Starlette added it) and name. Anything else, such as a mount, a websocket or an ASGI endpoint, is kept as it
    is. Handlers still read their own requests and return their own responses, so every answer is unchanged.
    `bodies` maps `(METHOD, path)` to the Pydantic model that describes that route's JSON body in the OpenAPI
    document; the handler still reads the body itself.
    """
    from fastapi.routing import APIRoute

    converted: list[BaseRoute] = []
    for route in routes:
        endpoint = getattr(route, "endpoint", None)
        if type(route) is Route and (inspect.isfunction(endpoint) or inspect.ismethod(endpoint)):
            methods = sorted(route.methods or ())
            body = next((model for (method, path), model in (bodies or {}).items() if path == route.path and method in methods), None)
            schema = body.model_json_schema(by_alias=True) if body else None
            converted.append(
                APIRoute(
                    route.path,
                    plain(route.endpoint),
                    methods=methods,
                    name=route.name,
                    include_in_schema=route.include_in_schema,
                    openapi_extra={"requestBody": {"content": {"application/json": {"schema": schema}}}} if schema else None,
                )
            )
        else:
            converted.append(route)
    return converted


def inferred_inputs(app: FastAPI) -> list[str]:
    """Routes where FastAPI would read a parameter from the request by itself, as `METHOD path: name`.

    Handlers here take the `Request` and read it themselves, through their Pydantic models. An unannotated
    `request` parameter becomes a required query field instead, and every call is refused with 422; tests
    assert this list is empty for each program on FastAPI.
    """
    from fastapi.routing import APIRoute

    found = []
    for route in app.routes:
        if isinstance(route, APIRoute):
            dependant = route.dependant
            for field in [*dependant.query_params, *dependant.header_params, *dependant.cookie_params, *dependant.body_params]:
                found.append(f"{','.join(sorted(route.methods or ()))} {route.path}: {field.name}")
    return found
