"""An in-process ASGI transport for httpx that hands on each response chunk as it is sent.

``httpx.ASGITransport`` runs the app to the end and keeps every body chunk before it returns,
so a stream read through it (``/v1/responses`` reading Turnstile's own ``/v1/chat/completions``)
arrives in one piece when generation ends. This transport returns the response as soon as its
headers are sent and passes on each chunk as it comes.

A response read to its end lets the app finish as ``httpx.ASGITransport`` does, so work after
the last chunk (observation, background tasks) still runs. Only a reader that stops early, or a
caller that gives up before the headers arrive, cancels the app.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncIterator, Awaitable, Callable, MutableMapping
from typing import Any

import httpx

Message = MutableMapping[str, Any]
App = Callable[
    [MutableMapping[str, Any], Callable[[], Awaitable[Message]], Callable[[Message], Awaitable[None]]],
    Awaitable[None],
]

# Chunks waiting for the reader; a full queue holds the app back until the reader catches up.
WAITING_CHUNKS = 32
_END = object()


class StreamingASGITransport(httpx.AsyncBaseTransport):
    """``httpx.ASGITransport``, with the same options, that streams the response body."""

    def __init__(
        self,
        app: App,
        raise_app_exceptions: bool = True,
        root_path: str = "",
        client: tuple[str, int] = ("127.0.0.1", 123),
    ) -> None:
        """Call this ASGI app for each request."""
        self.app = app
        self.raise_app_exceptions = raise_app_exceptions
        self.root_path = root_path
        self.client = client

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        """Start the app, and answer once it has sent its status and headers."""
        assert isinstance(request.stream, httpx.AsyncByteStream)
        scope: dict[str, Any] = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": request.method,
            "headers": [(name.lower(), value) for name, value in request.headers.raw],
            "scheme": request.url.scheme,
            "path": request.url.path,
            "raw_path": request.url.raw_path.split(b"?")[0],
            "query_string": request.url.query,
            "server": (request.url.host, request.url.port),
            "client": self.client,
            "root_path": self.root_path,
        }
        body = request.stream.__aiter__()
        queue: asyncio.Queue[object] = asyncio.Queue(maxsize=WAITING_CHUNKS)
        started, gone = asyncio.Event(), asyncio.Event()
        state: dict[str, Any] = {"start": None, "failure": None, "read": False, "closed": False}

        async def receive() -> Message:
            """The request body, then a disconnect once the response is sent or abandoned."""
            if gone.is_set() or state["read"]:
                await gone.wait()
                return {"type": "http.disconnect"}
            try:
                chunk = await body.__anext__()
            except StopAsyncIteration:
                state["read"] = True
                return {"type": "http.request", "body": b"", "more_body": False}
            return {"type": "http.request", "body": chunk, "more_body": True}

        async def end() -> None:
            """Tell the reader the body is complete, once."""
            if not state["closed"] and not gone.is_set():
                gone.set()
                await queue.put(_END)

        async def send(message: Message) -> None:
            """Hand the status on at once and each body chunk as it is sent."""
            if message["type"] == "http.response.start":
                state["start"] = message
                started.set()
            elif message["type"] == "http.response.body" and not state["closed"]:
                chunk = message.get("body", b"")
                if chunk and request.method != "HEAD":
                    await queue.put(bytes(chunk))
                if not message.get("more_body", False):
                    await end()

        async def run() -> None:
            """Run the app; a failure is kept for whoever reads the response."""
            try:
                await self.app(scope, receive, send)
            except Exception as problem:  # noqa: BLE001 - raised to the reader below
                state["failure"] = problem
            finally:
                started.set()
                await end()

        task = asyncio.create_task(run())
        try:
            await started.wait()
        except BaseException:
            # The caller gave up before the headers: the app must not run on for nobody.
            task.cancel()
            with contextlib.suppress(BaseException):
                await task
            raise
        start = state["start"]
        if start is None:
            with contextlib.suppress(BaseException):
                await task
            if state["failure"] is not None and self.raise_app_exceptions:
                raise state["failure"]
            return httpx.Response(500, headers=[], stream=_Body(queue, task, state, gone, self.raise_app_exceptions))
        return httpx.Response(
            start["status"],
            headers=start.get("headers", []),
            stream=_Body(queue, task, state, gone, self.raise_app_exceptions),
        )


class _Body(httpx.AsyncByteStream):
    """The response body, read from the running app."""

    def __init__(
        self,
        queue: asyncio.Queue[object],
        task: asyncio.Task[None],
        state: dict[str, Any],
        gone: asyncio.Event,
        raise_app_exceptions: bool,
    ) -> None:
        """Read from this app's queue."""
        self.queue, self.task, self.state, self.gone = queue, task, state, gone
        self.raise_app_exceptions = raise_app_exceptions

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """Each chunk as the app sends it; at the end, wait for the app to finish."""
        while (item := await self.queue.get()) is not _END:
            assert isinstance(item, bytes)
            yield item
        await asyncio.shield(self.task)
        if self.state["failure"] is not None and self.raise_app_exceptions:
            raise self.state["failure"]

    async def aclose(self) -> None:
        """Stop an app whose response was not read to the end."""
        if self.task.done():
            return
        self.state["closed"] = True
        self.gone.set()
        while not self.queue.empty():
            self.queue.get_nowait()
        self.task.cancel()
        with contextlib.suppress(BaseException):
            await self.task
