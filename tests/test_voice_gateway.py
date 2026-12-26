"""Gateway authorization, public/private routing, and signed telephone admission."""

import json

import httpx
import pytest
from starlette.websockets import WebSocketDisconnect
from starlette.testclient import TestClient

from voice.gateway import build_app
from voice.telephone import signature


@pytest.mark.parametrize("signed_stream_url", ["wss://public.test/voice/stream", "wss://public.test/voice/stream/",
                                               "https://public.test/voice/stream", "https://public.test/voice/stream/"])
def test_browser_key_stays_server_side_and_public_port_exposes_only_twilio(tmp_path, signed_stream_url):
    key = tmp_path / "gateway.key"; key.write_text("gateway-key")
    caller = tmp_path / "browser.key"; caller.write_text("private-browser-key")
    token = tmp_path / "twilio.key"; token.write_text("twilio-secret")
    passed = []

    async def upstream(request):
        passed.append(request)
        return httpx.Response(200, json={})

    settings = dict(key_file=str(key), browser_key_file=str(caller), turnstile="http://turnstile:8442", compute="http://compute:8442",
                    voice="http://compute:8445", origins=["https://private.test"], modes=["direct"], public_port=8081,
                    twilio=dict(token_file=str(token), webhook_url="https://public.test/voice/inbound",
                                stream_url="wss://public.test/voice/stream", account_sid="ACtest"))
    app = build_app(settings, httpx.AsyncClient(transport=httpx.MockTransport(upstream)))
    with TestClient(app, base_url="https://private.test:8446") as browser, TestClient(app, base_url="http://public.test:8081") as public:
        assert public.get("/").status_code == 404
        assert public.get("/browser/config").status_code == 404
        assert public.post("/voice/inbound", data={"CallSid": "CA123"}).status_code == 403
        assert browser.post("/browser/sessions", json={}).status_code == 403
        started = browser.post("/browser/sessions", json={}, headers={"origin": "https://private.test"})
        assert started.status_code == 200
        assert app.state.browser_sessions[started.json()["session_id"]]["key"] == "private-browser-key"
        assert "private-browser-key" not in started.text + started.headers.get("set-cookie", "")
        assert "HttpOnly" in started.headers["set-cookie"] and "Secure" in started.headers["set-cookie"]
        assert browser.post("/browser/sessions", json={"conversation_mode": "hermes"}, headers={"origin": "https://private.test"}).status_code == 403
        assert not passed  # starting asks nothing of compute, so it cannot wake it
        params = {"CallSid": "CA123", "AccountSid": "ACtest", "From": "+15555550123", "FutureField": "kept"}
        sig = signature("twilio-secret", "https://public.test/voice/inbound", {k: [v] for k, v in params.items()})
        call = public.post("/voice/inbound", data=params, headers={"x-twilio-signature": sig})
        assert call.status_code == 200 and '<Connect><Stream url="wss://public.test/voice/stream">' in call.text
        again = public.post("/voice/inbound", data=params, headers={"x-twilio-signature": sig})
        assert again.text == call.text  # webhook retries share one reservation
        upgrade = signature("twilio-secret", signed_stream_url, {})
        with public.websocket_connect("/voice/stream", headers={"x-twilio-signature": upgrade}) as ws:
            ws.send_json({"event": "start", "start": {"callSid": "CA123", "customParameters": {"session": "wrong", "nonce": "wrong"}}})
            with pytest.raises(WebSocketDisconnect):
                ws.receive_json()
        with pytest.raises(WebSocketDisconnect):
            with public.websocket_connect("/voice/stream", headers={"x-twilio-signature": "wrong"}):
                pass
        params["CallSid"] = "CAother"
        assert public.post("/voice/inbound", data=params, headers={"x-twilio-signature": sig}).status_code == 403


def test_weightroom_reserves_a_call_as_its_person_without_origin_or_browser_account(tmp_path):
    """WeightRoom sends its signed-in person's key; it holds the cookie and opens the socket itself."""
    key = tmp_path / "gateway.key"; key.write_text("gateway-key")
    settings = dict(key_file=str(key), turnstile="http://turnstile:8442", compute="http://compute:8442",
                    voice="http://compute:8445", origins=["https://private.test"], modes=["direct"])
    app = build_app(settings, httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={}))))
    with TestClient(app, base_url="http://127.0.0.1:8446") as console:
        started = console.post("/browser/sessions", json={}, headers={"authorization": "Bearer person-key"})
        assert started.status_code == 200 and "set-cookie" not in started.headers
        sid = started.json()["session_id"]
        assert app.state.browser_sessions[sid]["key"] == "person-key" and app.state.browser_sessions[sid]["console"]
        assert started.json()["cookie"] == app.state.browser_sessions[sid]["cookie"]
        with pytest.raises(WebSocketDisconnect):  # the cookie is still required
            with console.websocket_connect(f"/browser/sessions/{sid}/stream", headers={"cookie": f"voice_{sid}=wrong"}):
                pass


def test_browser_page_is_refused_until_its_account_is_set(tmp_path):
    """Without `browser_key_file` there is no account to be, so nobody is let in."""
    key = tmp_path / "gateway.key"; key.write_text("gateway-key")
    settings = dict(key_file=str(key), turnstile="http://turnstile:8442", compute="http://compute:8442",
                    voice="http://compute:8445", origins=["http://localhost:8446"])
    app = build_app(settings, httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={}))))
    with TestClient(app, base_url="http://localhost:8446") as browser:
        refused = browser.post("/browser/sessions", headers={"origin": "http://localhost:8446"}, json={})
        assert refused.status_code == 503 and not app.state.browser_sessions


HI = [{"choices": [{"delta": {"reasoning_content": "secret reasoning", "content": "Hi there."}}]}]
THOUGHT_ONLY = [{"choices": [{"delta": {"reasoning_content": "We need to answer briefly."}}]},
                {"choices": [{"delta": {}, "finish_reason": "length"}]}]
LONG = [{"choices": [{"delta": {"content": piece}}]} for piece in ("One.", " Two.", " Three.")]


@pytest.mark.parametrize("said,answer_tokens,expected", [
    (HI, None, [{"type": "agent.text.delta", "turn": 1, "count": 1, "text": "Hi there."}, {"type": "agent.text.done", "turn": 1, "count": 1}]),
    # QA-110: a model that reasons despite enable_thinking=false and never reaches its answer.
    (THOUGHT_ONLY, 128, [{"type": "agent.text.done", "turn": 1, "count": 0, "reason": "thinking"}]),
    # The model's limit includes the reasoning allowance; the spoken answer stops at its own.
    (LONG, 2, [{"type": "agent.text.delta", "turn": 1, "count": 1, "text": "One."}, {"type": "agent.text.delta", "turn": 1, "count": 2, "text": " Two."},
               {"type": "agent.text.done", "turn": 1, "count": 2}]),
])
def test_the_callers_key_goes_only_to_turnstile_which_answers_each_turn(tmp_path, said, answer_tokens, expected):
    """The browser account's key asks for the caller and the model; compute's voice is given only a session token."""
    import asyncio
    import time
    from contextlib import asynccontextmanager

    key = tmp_path / "gateway.key"; key.write_text("app-key")
    caller = tmp_path / "browser.key"; caller.write_text("caller-key")
    requests, frames = [], []

    async def upstream(request):
        requests.append(request)
        if request.method == "DELETE":  # straight to compute's voice, with the session's own token
            assert request.headers["authorization"] == "Bearer session-token"
            return httpx.Response(200, json={"closed": True})
        # Readiness is the gateway's own question; everything asked for the caller carries the caller's key.
        assert request.headers["authorization"] == ("Bearer app-key" if request.url.path == "/turnstile/ready" else "Bearer caller-key")
        if request.url.path == "/turnstile/ready":
            return httpx.Response(200, json={"state": "ready"})
        if request.url.path == "/loadcoach/me":
            return httpx.Response(200, json={"name": "caller", "can": ["front-voice"]})
        if request.url.path == "/voice/sessions":
            return httpx.Response(200, json={"session_id": "s", "conversation_mode": "direct", "model": "small", "token": "session-token"})
        if request.url.path == "/v1/chat/completions" and json.loads(request.content).get("stream"):
            stream = "".join("data: " + json.dumps(one) + "\n\n" for one in said) + "data: [DONE]\n\n"
            return httpx.Response(200, content=stream, headers={"content-type": "text/event-stream"})
        return httpx.Response(200, json={})

    class Compute:
        def __init__(self):
            self.events = asyncio.Queue()
        async def recv(self):
            return json.dumps({"type": "session.ready"})
        async def send(self, value):
            frames.append(value)
            if isinstance(value, bytes):
                await self.events.put(json.dumps({"type": "transcript.final", "turn": 1, "text": "Hello"}))
                body = {"model": "small", "stream": True, "messages": [{"role": "user", "content": "Hello"}]}
                await self.events.put(json.dumps({"type": "model.request", "turn": 1, "body": body, **({"answer_tokens": answer_tokens} if answer_tokens else {})}))
        async def __aiter__(self):
            while True:
                yield await self.events.get()

    @asynccontextmanager
    async def connector(uri, **options):
        assert options["additional_headers"] == {"authorization": "Bearer session-token"}  # never the caller's key
        yield Compute()

    settings = dict(key_file=str(key), browser_key_file=str(caller), turnstile="http://turnstile:8442", compute="http://compute:8442",
                    voice="http://compute:8445", origins=["https://private.test"], modes=["direct"], prompts=str(tmp_path / "no-prompts"))
    app = build_app(settings, httpx.AsyncClient(transport=httpx.MockTransport(upstream)), connector)
    with TestClient(app, base_url="https://private.test:8446") as client:
        with browser_call(client) as socket:
            assert socket.receive_json()["type"] == "session.ready"
            socket.send_bytes(bytes(640))
            assert socket.receive_json()["text"] == "Hello"
            deadline = time.monotonic() + 5
            while not any('"agent.text.done"' in frame for frame in frames if isinstance(frame, str)) and time.monotonic() < deadline:
                time.sleep(0.02)
            socket.send_json({"type": "session.cancel"})
            with pytest.raises(WebSocketDisconnect):
                socket.receive_json()
    assert bytes(640) in frames
    words = [json.loads(frame) for frame in frames if isinstance(frame, str) and "agent.text" in frame]
    assert words == expected
    asked = [r for r in requests if r.url.path == "/v1/chat/completions" and json.loads(r.content).get("stream")]
    assert len(asked) == 1 and str(asked[0].url).startswith("http://turnstile:8442/") and asked[0].headers["x-loadcoach-trace"]
    assert any(r.method == "DELETE" and r.url.path.startswith("/voice/sessions/") for r in requests)
    assert not any(r.url.path.endswith("sign-out") or r.url.path.endswith("sign-in") for r in requests)


def browser_call(client, origin="https://private.test"):
    """Reserve a browser call the way the page does and open its stream with the session's cookie."""
    started = client.post("/browser/sessions", json={}, headers={"origin": origin})
    assert started.status_code == 200, started.text
    cookie = started.headers["set-cookie"].split(";", 1)[0]
    return client.websocket_connect(f"/browser/sessions/{started.json()['session_id']}/stream",
                                    headers={"origin": origin, "cookie": cookie})


def test_a_refused_key_never_prepares_a_session(tmp_path):
    key = tmp_path / "gateway.key"; key.write_text("app-key")
    caller = tmp_path / "browser.key"; caller.write_text("wrong")
    paths = []

    async def upstream(request):
        paths.append((request.method, request.url.path))
        return httpx.Response(401, json={})

    settings = dict(key_file=str(key), browser_key_file=str(caller), turnstile="http://turnstile:8442", compute="http://compute:8442",
                    voice="http://compute:8445", origins=["https://private.test"], modes=["direct"], prompts=str(tmp_path / "no-prompts"))
    app = build_app(settings, httpx.AsyncClient(transport=httpx.MockTransport(upstream)))
    with TestClient(app, base_url="https://private.test:8446") as client:
        seen = []
        with browser_call(client) as socket, pytest.raises(WebSocketDisconnect):
            while True:
                seen.append(socket.receive_json())
        assert {"type": "session.error", "code": "unauthorized"} in seen, seen
    assert not any(method == "POST" for method, _ in paths)


def test_browser_revoked_key_ends_active_direct_session(tmp_path, monkeypatch):
    """The server-held browser key is checked again during a live call without a real voice backend."""
    monkeypatch.setattr("voice.gateway.KEY_CHECK_SECONDS", .05)
    import asyncio
    from contextlib import asynccontextmanager

    app_key = tmp_path / "gateway.key"; app_key.write_text("app-key")
    browser_key = tmp_path / "browser.key"; browser_key.write_text("browser-key")
    revoked, paths = [False], []

    async def upstream(request):
        paths.append((request.method, request.url.path, request.headers.get("authorization")))
        if request.url.path == "/turnstile/ready":
            assert request.headers["authorization"] == "Bearer app-key"
            return httpx.Response(200, json={"state": "ready"})
        if request.url.path.startswith("/voice/sessions/") and request.method == "DELETE":
            assert request.headers["authorization"] == "Bearer session-token"
            return httpx.Response(200, json={})
        assert request.headers["authorization"] == "Bearer browser-key"
        if request.url.path == "/voice/sessions" and request.method == "POST":
            return httpx.Response(200, json={"model": "allowed-model", "token": "session-token"})
        if request.url.path == "/v1/chat/completions":
            return httpx.Response(200, json={"choices": []})
        if request.url.path == "/loadcoach/me":
            return httpx.Response(401 if revoked[0] else 200,
                                  json={} if revoked[0] else {"name": "voice-browser", "can": ["front-voice"]})
        raise AssertionError(f"unexpected upstream request: {request.method} {request.url.path}")

    class Compute:
        async def recv(self):
            return json.dumps({"type": "session.ready"})

        async def send(self, value):
            pass

        async def __aiter__(self):
            while True:
                await asyncio.sleep(1)
                yield json.dumps({"type": "session.state", "state": "listening"})

    @asynccontextmanager
    async def connector(uri, **options):
        assert options["additional_headers"] == {"authorization": "Bearer session-token"}
        yield Compute()

    settings = dict(key_file=str(app_key), browser_key_file=str(browser_key),
                    turnstile="http://turnstile:8442", voice="http://compute:8445",
                    origins=["https://private.test"], modes=["direct"],
                    prompts=str(tmp_path / "no-prompts"))
    app = build_app(settings, httpx.AsyncClient(transport=httpx.MockTransport(upstream)), connector)
    with TestClient(app, base_url="https://private.test:8446") as client:
        started = client.post("/browser/sessions", json={}, headers={"origin": "https://private.test"})
        assert started.status_code == 200
        sid = started.json()["session_id"]
        assert "browser-key" not in started.text + started.headers.get("set-cookie", "")
        cookie = started.headers["set-cookie"].split(";", 1)[0]
        with client.websocket_connect(f"/browser/sessions/{sid}/stream",
                                      headers={"origin": "https://private.test", "cookie": cookie}) as socket:
            assert socket.receive_json()["type"] == "session.ready"
            revoked[0] = True
            seen = []
            with pytest.raises(WebSocketDisconnect):
                while True:
                    seen.append(socket.receive_json())
            assert {"type": "session.error", "code": "unauthorized"} in seen, seen[-5:]
        assert sid not in app.state.browser_sessions
    assert any(path == "/loadcoach/me" and auth == "Bearer browser-key" for _, path, auth in paths)
    assert sum(path == "/v1/chat/completions" for _, path, _ in paths) == 1  # startup probe only


def test_greeting_pacing_has_bounded_lead_without_accumulated_send_delays(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from voice.gateway import prompt_audio

    now, packets = [10.0], []
    async def sleep(delay):
        now[0] += delay
    async def output(pcm):
        packets.append((now[0], pcm))
        now[0] += .002  # socket/CPU overhead must not lengthen each 20 ms packet
    monkeypatch.setattr("voice.gateway.time", SimpleNamespace(monotonic=lambda: now[0]))
    monkeypatch.setattr("voice.gateway.asyncio", SimpleNamespace(sleep=sleep))
    pcm = b"\x10\x27" * 120000  # five seconds at 24 kHz
    asyncio.run(prompt_audio(pcm, output))
    assert b"".join(packet for _, packet in packets) == pcm
    assert now[0] == pytest.approx(15.0)  # old relative sleeps took 5.5 seconds
    assert packets[5][0] < 10.02  # initial burst gives clients time to buffer
    for index, (at, packet) in enumerate(packets):
        assert 0 <= 10 + index * .02 - at + .002 <= .122001
        assert len(packet) <= 960


def test_a_browser_call_in_a_soundroom_voice_uses_the_audio_profile_and_the_voice_reference(tmp_path):
    """The chosen voice is fetched with the caller's key and handed to the voice service with the audio profile."""
    import asyncio
    from contextlib import asynccontextmanager

    app_key = tmp_path / "gateway.key"; app_key.write_text("app-key")
    browser_key = tmp_path / "browser.key"; browser_key.write_text("browser-key")
    sessions, ready = [], []

    async def upstream(request):
        if request.url.path == "/turnstile/ready":
            ready.append(request.url.params["profile"])
            return httpx.Response(200, json={"state": "ready"})
        if request.url.path.startswith("/voice/sessions/") and request.method == "DELETE":
            return httpx.Response(200, json={})
        assert request.headers["authorization"] == "Bearer browser-key"
        if request.url.path == '/voice/options':
            return httpx.Response(200, json={'models': ['allowed-model'], 'profiles': []})
        if request.url.path == "/soundroom/voices":
            return httpx.Response(200, json={"voices": [{"id": "voice_abc", "name": "Narrator", "mine": True, "description": ""}]})
        if request.url.path == "/soundroom/voices/voice_abc/reference":
            return httpx.Response(200, json={"audio": "UklGRg==", "text": "Hello there."})
        if request.url.path == "/voice/sessions" and request.method == "POST":
            sessions.append(json.loads(request.content))
            return httpx.Response(200, json={"model": "allowed-model", "token": "session-token"})
        if request.url.path == "/v1/chat/completions":
            if not json.loads(request.content).get("stream"):
                return httpx.Response(200, json={"choices": []})
            return httpx.Response(200, content=b'data: {"choices":[{"delta":{"content":"Hi there."}}]}\n\ndata: [DONE]\n\n',
                                  headers={"content-type": "text/event-stream"})
        if request.url.path == "/loadcoach/conversations/spoken":
            kept.append(json.loads(request.content))
            return httpx.Response(201, json={"id": "7"})
        if request.url.path == "/loadcoach/me":
            return httpx.Response(200, json={"name": "voice-browser", "can": ["front-voice"]})
        raise AssertionError(f"unexpected upstream request: {request.method} {request.url.path}")

    kept, answered = [], asyncio.Event()

    class Compute:
        async def recv(self):
            return json.dumps({"type": "session.ready"})

        async def send(self, value):
            if isinstance(value, str) and json.loads(value).get("type") == "agent.text.done":
                answered.set()

        async def __aiter__(self):
            if voice_chosen:
                yield json.dumps({"type": "model.request", "turn": 1, "body": {"model": "allowed-model", "stream": True,
                                                                               "messages": [{"role": "user", "content": "Hello?"}]}})
                await asyncio.wait_for(answered.wait(), 5)
                await asyncio.sleep(.2)

    @asynccontextmanager
    async def connector(uri, **options):
        yield Compute()

    base = dict(key_file=str(app_key), browser_key_file=str(browser_key), turnstile="http://turnstile:8442", voice="http://compute:8445",
                origins=["https://private.test"], modes=["direct"], prompts=str(tmp_path / "no-prompts"))
    origin = {"origin": "https://private.test"}
    voice_chosen = False
    plain = build_app(base, httpx.AsyncClient(transport=httpx.MockTransport(upstream)), connector)
    with TestClient(plain, base_url="https://private.test:8446") as client:
        assert client.get("/browser/config").json()["voices"] == []
        assert client.post("/browser/sessions", json={"voice": "voice_abc"}, headers=origin).status_code == 403
    voice_chosen = True
    app = build_app({**base, "soundroom_profile": "soundroom"}, httpx.AsyncClient(transport=httpx.MockTransport(upstream)), connector)
    with TestClient(app, base_url="https://private.test:8446") as client:
        assert client.get("/browser/config").json()["voices"] == [{"id": "voice_abc", "name": "Narrator"}]
        assert client.post("/browser/sessions", json={"voice": "../etc"}, headers=origin).status_code == 403
        started = client.post("/browser/sessions", json={"voice": "voice_abc"}, headers=origin)
        sid, cookie = started.json()["session_id"], started.headers["set-cookie"].split(";", 1)[0]
        with client.websocket_connect(f"/browser/sessions/{sid}/stream", headers={**origin, "cookie": cookie}) as socket:
            assert socket.receive_json()["type"] == "session.ready"
            with pytest.raises(WebSocketDisconnect):
                while True:
                    socket.receive_json()
    assert ready == ["soundroom"]
    assert sessions[0]["profile"] == "soundroom" and sessions[0]["voice"] == {"audio": "UklGRg==", "text": "Hello there."}
    assert kept == [{"conversation": None, "said": "Hello?", "answered": "Hi there.", "model": "allowed-model", "voice": "voice_abc"}]


def test_the_browser_client_runs_under_the_gateways_security_headers(tmp_path):
    """Phase 7: the gateway sends the suite's policy; its page, styles and scripts still load and the microphone stays allowed."""
    from test_console_browser import playwright

    key = tmp_path / "gateway.key"; key.write_text("gateway-key")
    account = tmp_path / "browser.key"; account.write_text("browser-key")
    settings = dict(key_file=str(key), browser_key_file=str(account), turnstile="http://turnstile:8442", compute="http://compute:8442",
                    voice="http://compute:8445", origins=["http://localhost:8446"], modes=["direct"])
    app = build_app(settings, httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={}))))
    with TestClient(app, base_url="http://localhost:8446") as gateway:
        page_answer = gateway.get("/")
        assert "microphone=(self)" in page_answer.headers["permissions-policy"]
        assert "script-src 'self'" in page_answer.headers["content-security-policy"]

        def answer(route):
            """Hand the browser exactly what the gateway answers, headers included."""
            path = route.request.url.removeprefix("http://localhost:8446")
            got = gateway.request(route.request.method, path, headers={"origin": "http://localhost:8446"}, content=route.request.post_data_buffer)
            route.fulfill(status=got.status_code, headers={k: v for k, v in got.headers.items() if k != "content-length"}, body=got.content)

        with playwright.sync_playwright() as engine:
            browser = engine.chromium.launch(headless=True, args=["--disable-gpu"])
            page = browser.new_page()
            problems = []
            page.on("pageerror", lambda error: problems.append(str(error)))
            page.on("console", lambda message: "Content Security Policy" in message.text and problems.append(message.text))
            page.route("http://localhost:8446/**", answer)
            page.goto("http://localhost:8446/")
            page.wait_for_load_state("networkidle")
            assert page.evaluate("getComputedStyle(document.getElementById('call-settings')).display") == "grid"  # voice.css applied
            assert page.evaluate("document.querySelector('#mode').options.length") >= 1
            assert page.evaluate("typeof navigator.mediaDevices.getUserMedia") == "function"
            assert not problems
            browser.close()
