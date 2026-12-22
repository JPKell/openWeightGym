"""The in-process streaming transport: live chunks, a complete app run, and cancellation only when abandoned."""

import asyncio

import httpx
import pytest
from starlette.applications import Starlette
from starlette.background import BackgroundTask
from starlette.requests import Request
from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route

from turnstile.asgi_stream import StreamingASGITransport


def watched(app, seen):
    """Record how each app call ended."""

    async def call(scope, receive, send):
        try:
            await app(scope, receive, send)
        except asyncio.CancelledError:
            seen.append("cancelled")
            raise
        seen.append("completed")

    return call


def run(coroutine):
    """Run with a deadline, so a transport that buffers fails rather than hangs."""
    return asyncio.run(asyncio.wait_for(coroutine, 10))


def test_each_chunk_arrives_while_the_app_is_still_sending():
    """A chunk reaches the reader before the app is allowed to send the next."""

    async def go():
        release = asyncio.Event()

        async def endpoint(_):
            async def body():
                yield b"first"
                await release.wait()
                yield b"second"

            return StreamingResponse(body())

        app = Starlette(routes=[Route("/", endpoint)])
        async with httpx.AsyncClient(transport=StreamingASGITransport(app), base_url="http://x") as client:
            async with client.stream("GET", "/") as answer:
                parts = []
                async for chunk in answer.aiter_bytes():
                    parts.append(chunk)
                    release.set()
        assert b"".join(parts) == b"firstsecond"

    run(go())


def test_a_response_read_to_the_end_lets_the_app_finish():
    """Work after the last chunk (background tasks, observation) runs, and the call completes."""

    async def go():
        seen, after = [], []

        async def later():
            await asyncio.sleep(0.01)
            after.append("ran")

        async def endpoint(_):
            return StreamingResponse(iter([b"a", b"b"]), background=BackgroundTask(later))

        app = watched(Starlette(routes=[Route("/", endpoint)]), seen)
        async with httpx.AsyncClient(transport=StreamingASGITransport(app), base_url="http://x") as client:
            for _ in range(5):
                assert (await client.get("/")).text == "ab"
        assert seen == ["completed"] * 5 and after == ["ran"] * 5

    run(go())


def test_a_request_body_status_and_headers_reach_the_app_and_back():
    """Method, path, query, headers and body travel as with httpx.ASGITransport."""

    async def go():
        async def endpoint(request: Request):
            return JSONResponse(
                {
                    "body": (await request.body()).decode(),
                    "q": request.query_params["q"],
                    "who": request.headers["x-who"],
                    "client": request.client.host,
                },
                status_code=201,
                headers={"x-back": "yes"},
            )

        app = Starlette(routes=[Route("/p", endpoint, methods=["POST"])])
        async with httpx.AsyncClient(transport=StreamingASGITransport(app, client=("10.0.0.1", 1)), base_url="http://x") as client:
            answer = await client.post("/p?q=1", content=b"hello", headers={"x-who": "me"})
        assert answer.status_code == 201 and answer.headers["x-back"] == "yes"
        assert answer.json() == {"body": "hello", "q": "1", "who": "me", "client": "10.0.0.1"}

    run(go())


def test_a_reader_that_stops_early_cancels_the_app():
    """Leaving a stream part-way stops generation instead of leaving it to run for nobody."""

    async def go():
        seen = []

        async def endpoint(_):
            async def body():
                yield b"one"
                await asyncio.sleep(30)
                yield b"never"

            return StreamingResponse(body())

        app = watched(Starlette(routes=[Route("/", endpoint)]), seen)
        async with httpx.AsyncClient(transport=StreamingASGITransport(app), base_url="http://x") as client:
            async with client.stream("GET", "/") as answer:
                async for chunk in answer.aiter_bytes():
                    assert chunk == b"one"
                    break
        assert seen == ["cancelled"]

    run(go())


def test_a_caller_that_gives_up_before_the_headers_cancels_the_app():
    """A request still waiting (for a model, say) when its caller is cancelled does not run on."""

    async def go():
        seen = []

        async def endpoint(_):
            await asyncio.sleep(30)
            return StreamingResponse(iter([b"late"]))

        app = watched(Starlette(routes=[Route("/", endpoint)]), seen)
        async with httpx.AsyncClient(transport=StreamingASGITransport(app), base_url="http://x") as client:
            with pytest.raises(asyncio.TimeoutError):
                await asyncio.wait_for(client.get("/"), 0.05)
        assert seen == ["cancelled"]

    run(go())


def test_app_failures_are_raised_to_the_caller():
    """Before the headers the request raises; after them, reading the body does."""

    async def early(_):
        raise ValueError("before")

    async def late(_):
        async def body():
            yield b"part"
            raise ValueError("during")

        return StreamingResponse(body())

    async def go():
        app = Starlette(routes=[Route("/early", early), Route("/late", late)])
        async with httpx.AsyncClient(transport=StreamingASGITransport(app), base_url="http://x") as client:
            with pytest.raises(ValueError, match="before"):
                await client.get("/early")
            with pytest.raises(ValueError, match="during"):
                await client.get("/late")
        async with httpx.AsyncClient(transport=StreamingASGITransport(app, raise_app_exceptions=False), base_url="http://x") as client:
            assert (await client.get("/early")).status_code == 500

    run(go())
