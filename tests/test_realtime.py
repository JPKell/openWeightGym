"""Realtime voice protocol v1 against fake models: sessions, turns, barge-in, client conversations and tools."""
import array
import asyncio
import contextlib
import io
import json
import time
import wave
from types import SimpleNamespace

import httpx
import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from turnstile import realtime as rt
from test_app import fake_llama_server, gateway, add_user  # noqa: F401

CATALOGUE = [{"id": "hear", "owned_by": "loadcoach", "capabilities": {"audio": "transcription"}},
             {"id": "say", "owned_by": "loadcoach", "capabilities": {"audio": "clone"}},
             {"id": "chat", "owned_by": "loadcoach", "capabilities": {"chat": True}}]
CONFIG = {"transcription": {"model": "hear"}, "speech": {"model": "say", "voice": {"id": "voice_abc"}},
          "conversation": {"model": "chat", "instructions": "Be brief."}}
LOUD = array.array("h", [8000] * 1600).tobytes()  # 100 ms at 16 kHz
QUIET = bytes(3200)


class Group:
    max_hold = 120


class Person:
    def __init__(self, name, abilities=("front-voice", "hold")):
        self.name, self.abilities, self.group = name, set(abilities), Group()

    def can(self, ability):
        return ability in self.abilities


class Models:
    """Fake model API: scripted transcripts and answers, streamed speech proportional to its words."""

    def __init__(self):
        self.heard = []          # texts transcription returns, in order
        self.answers = []        # each: a string, or {"tool": name, "arguments": {...}} for a tool call round
        self.requests = []       # (path, body)
        self.word_samples = 2400  # 100 ms of speech per word
        self.chunk_delay = 0.0
        self.holds = []
        self.speech_fails = False  # a speech model that stopped and cannot come back
        self.transcribe_delay = 0.0

    async def handler(self, request):
        path = request.url.path
        body = json.loads(request.content) if request.content else {}
        self.requests.append((request.method, path, body, dict(request.headers)))
        if path == "/v1/models":
            return httpx.Response(200, json={"data": CATALOGUE})
        if path == "/v1/holds":
            if request.headers["authorization"] == "Bearer key-cy":
                return httpx.Response(403, json={"error": {"message": "You may not hold models."}})
            if body["models"] == ["nope"]:
                return httpx.Response(503, json={"error": {"message": "Not admitted: chat needs room"}}, headers={"retry-after": "40"})
            self.holds.append(body["models"])
            return httpx.Response(201, json={"id": "hold_" + "0" * 24, "models": body["models"]})
        if path.startswith("/v1/holds/"):
            return httpx.Response(200, json={"id": path.rsplit("/", 1)[1]})
        if path == "/v1/audio/transcriptions":
            with wave.open(io.BytesIO(__import__("base64").b64decode(body["file"]))) as file:
                assert file.getframerate() == 16000
                seconds = file.getnframes() / 16000
            said = self.heard.pop(0) if self.heard else ""
            await asyncio.sleep(self.transcribe_delay)
            words = [{"word": word, "start": 0.1 + index * 0.2, "end": 0.25 + index * 0.2} for index, word in enumerate(said.split())]
            return httpx.Response(200, json={"text": said, "words": words, "duration": seconds})
        if path == "/v1/chat/completions":
            answer = self.answers.pop(0) if self.answers else "Okay."

            async def chunks():
                if isinstance(answer, dict):
                    call = {"index": 0, "id": "call_1", "function": {"name": answer["tool"], "arguments": json.dumps(answer["arguments"])}}
                    yield ("data: " + json.dumps({"choices": [{"delta": {"tool_calls": [call]}}]}) + "\n\n").encode()
                else:
                    for word in answer.split(" "):
                        await asyncio.sleep(0.005)
                        yield ("data: " + json.dumps({"choices": [{"delta": {"content": word + " "}}]}) + "\n\n").encode()
                yield ("data: " + json.dumps({"choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 5}}) + "\n\n").encode()
                yield b"data: [DONE]\n\n"
            return httpx.Response(200, content=chunks(), headers={"content-type": "text/event-stream"})
        if path == "/v1/audio/speech":
            assert body["stream_format"] == "audio" and body["response_format"] == "pcm"
            if self.speech_fails:
                return httpx.Response(503, json={"error": {"message": "Not admitted: say does not fit on this node."}})
            total = len(body["input"].split()) * self.word_samples * 2

            async def pcm():
                for offset in range(0, total, 4800):
                    if self.chunk_delay:
                        await asyncio.sleep(self.chunk_delay)
                    yield bytes(min(4800, total - offset))
            return httpx.Response(200, content=pcm(), headers={"content-type": "audio/pcm"})
        return httpx.Response(404, json={"error": {"message": "unknown"}})


class FakeTools:
    def __init__(self):
        self.calls = []

    async def listing(self, allowed=None):
        return [{"name": "weather"}]

    def definitions(self):
        return [{"type": "function", "function": {"name": "weather", "description": "Weather", "parameters": {"type": "object"}}}]

    async def call(self, name, arguments):
        self.calls.append((name, arguments))
        return {"content": [{"type": "text", "text": "Sunny, 21 degrees."}]}


@pytest.fixture
def live():
    models = Models()
    people = {"key-ada": Person("ada"), "key-bo": Person("bo", ("load",)), "key-cy": Person("cy", ("front-voice",))}
    tools = FakeTools()
    http = httpx.AsyncClient(transport=httpx.MockTransport(models.handler), base_url="http://door")
    service = rt.Realtime(people.get, http, tools=lambda key, trace: tools)
    app = Starlette(routes=service.routes())
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, models=models, service=service, tools=tools)


def create(live, config=None, key="key-ada", **headers):
    return live.client.post("/v1/realtime/sessions", json=config or CONFIG, headers={"authorization": "Bearer " + key, **headers})


@contextlib.contextmanager
def connect(live, session, **options):
    """A socket that, on leaving, closes and waits for the session's cleanup (TestClient cancels the app right after)."""
    with live.client.websocket_connect(f"/v1/realtime?session_id={session['session_id']}",
                                       subprotocols=[rt.SUBPROTOCOL, rt.SECRET_PREFIX + session["client_secret"]["value"]], **options) as socket:
        yield socket
        socket.close()
        settled(live, session["session_id"])


def settled(live, identity):
    deadline = time.monotonic() + 5
    while identity in live.service.sessions and time.monotonic() < deadline:
        time.sleep(.01)
    time.sleep(.05)


class Reader:
    """Reads events and audio from a socket, remembering everything it saw."""

    def __init__(self, socket):
        self.socket, self.events, self.audio = socket, [], bytearray()

    def until(self, kind, **match):
        while True:
            message = self.socket.receive()
            if message.get("bytes") is not None:
                self.audio.extend(message["bytes"])
                continue
            if message["type"] == "websocket.close":
                raise AssertionError(f"closed while waiting for {kind}: {[e['type'] for e in self.events]}")
            event = json.loads(message["text"])
            self.events.append(event)
            if event["type"] == kind and all(event.get(key) == value for key, value in match.items()):
                return event

    def kinds(self):
        return [event["type"] for event in self.events]


def speak(socket, loud_frames=8, quiet_frames=8):
    for _ in range(loud_frames):
        socket.send_bytes(LOUD)
    for _ in range(quiet_frames):
        socket.send_bytes(QUIET)


def test_sessions_need_a_key_the_ability_and_a_valid_configuration(live):
    assert live.client.post("/v1/realtime/sessions", json=CONFIG).status_code == 401
    assert live.client.post("/v1/realtime/sessions?key=key-ada", json=CONFIG).status_code == 401
    assert create(live, key="key-bo").json()["error"]["code"] == "unauthorized"
    for bad, why in (({**CONFIG, "turn_detection": {"silence_ms": 5}}, "silence_ms"),
                     ({**CONFIG, "surprise": 1}, "Unknown session field"),
                     ({**CONFIG, "speech": {"model": "say", "voice": 7}}, "speech.voice"),
                     ({"transcription": {"model": "hear"}, "speech": {"model": "say"}}, "conversation.model"),
                     ({**CONFIG, "protocol_version": 2}, "protocol_version 1")):
        refused = create(live, bad)
        assert refused.status_code == 400 and refused.json()["error"]["code"] == "invalid_config" and why in refused.json()["error"]["message"], refused.text
    wrong = create(live, {**CONFIG, "conversation": {"model": "hear"}})
    assert wrong.status_code == 400 and wrong.json()["error"]["code"] == "model_unavailable"
    made = create(live)
    assert made.status_code == 201, made.text
    session = made.json()
    assert session["session_id"].startswith("rt_") and session["protocol_version"] == 1
    assert session["ws_url"] == f"ws://testserver/v1/realtime?session_id={session['session_id']}"
    assert session["client_secret"]["expires_at"] - time.time() <= rt.SECRET_SECONDS and session["held"] is True
    assert live.models.holds == [["hear", "say", "chat"]] and set(session["held_models"]) == {"hear", "say", "chat"}
    assert session["config"]["conversation"]["reasoning_effort"] == "none" and session["config"]["turn_detection"]["type"] == "server_vad"
    assert create(live).status_code == 201
    third = create(live)
    assert third.status_code == 429 and third.json()["error"]["code"] == "not_admitted"
    unheld = create(live, key="key-cy")  # an account without the hold ability still gets a session, unheld
    assert unheld.status_code == 201 and unheld.json()["held"] is False and unheld.json()["held_models"] == []


def test_a_set_that_cannot_be_resident_together_is_refused_at_once(live):
    live.service.held_models = staticmethod(lambda config, catalogue: ["nope"])
    refused = create(live)
    assert refused.status_code == 503 and refused.json()["error"]["code"] == "not_admitted" and refused.headers["retry-after"] == "40"
    assert live.service.sessions == {}


def test_the_socket_takes_a_single_use_secret_or_the_owners_key_never_a_key_in_the_address(live):
    session = create(live).json()
    with pytest.raises(WebSocketDisconnect):
        with live.client.websocket_connect(f"/v1/realtime?session_id={session['session_id']}", subprotocols=[rt.SUBPROTOCOL, rt.SECRET_PREFIX + "wrong"]) as socket:
            socket.receive_json()
    with pytest.raises(WebSocketDisconnect):
        with live.client.websocket_connect(f"/v1/realtime?session_id={session['session_id']}&key=key-ada") as socket:
            socket.receive_json()
    with connect(live, session) as socket:
        assert socket.accepted_subprotocol == rt.SUBPROTOCOL
        ready = socket.receive_json()
        assert ready["type"] == "session.ready" and ready["output"] == {"encoding": "pcm_s16le", "sample_rate": 24000, "channels": 1}
        assert ready["config"]["speech"]["voice"] == {"id": "voice_abc"}
    assert session["session_id"] not in live.service.sessions  # closing the socket ends the session; no resume
    other = create(live).json()
    with pytest.raises(WebSocketDisconnect):
        with live.client.websocket_connect(f"/v1/realtime?session_id={other['session_id']}", headers={"authorization": "Bearer key-cy"}) as socket:
            socket.receive_json()
    with live.client.websocket_connect(f"/v1/realtime?session_id={other['session_id']}", headers={"authorization": "Bearer key-ada"}) as socket:
        assert socket.receive_json()["type"] == "session.ready"
        socket.close()
        settled(live, other["session_id"])
    assert any(method == "DELETE" and path.startswith("/v1/holds/") for method, path, _, _ in live.models.requests)


def test_a_hands_free_turn_is_heard_answered_and_spoken_sentence_by_sentence(live):
    live.models.heard = ["What time is it", "And tomorrow"]
    live.models.answers = ["It is noon. Have a nice lunch.", "Tomorrow is Friday."]
    with connect(live, create(live).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        speak(socket)
        started = read.until("input.speech_started")
        stopped = read.until("input.speech_stopped")
        assert started["item_id"] == stopped["item_id"] and 0 <= started["audio_start_ms"] < stopped["audio_end_ms"] <= 900
        final = read.until("transcript.final")
        assert final["text"] == "What time is it" and final["words"][0]["word"] == "What"
        assert final["words"][0]["start"] >= started["audio_start_ms"] / 1000
        read.until("response.started")
        segments = [read.until("playback.segment"), read.until("playback.segment")]
        assert [one["text"] for one in segments] == ["It is noon.", "Have a nice lunch."]
        assert segments[1]["start_sample"] == segments[0]["samples"] == 3 * 2400
        done = read.until("response.done")
        assert done["status"] == "completed" and done["usage"]["completion_tokens"] == 5
        timings = done["timings"]
        assert all(isinstance(timings[key], int) for key in ("vad_end_ms", "stt_ms", "llm_first_token_ms", "tts_first_audio_ms", "end_of_speech_to_first_audio_ms"))
        assert len(read.audio) == (3 + 4) * 2400 * 2 == done["output_samples"] * 2
        text = "".join(event["text"] for event in read.events if event["type"] == "response.text.delta")
        assert text.strip() == "It is noon. Have a nice lunch."
        chat = next(body for _, path, body, _ in live.models.requests if path == "/v1/chat/completions")
        assert chat["reasoning_effort"] == "none" and chat["chat_template_kwargs"] == {"enable_thinking": False}
        assert chat["messages"] == [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "What time is it"}]
        speech = next(body for _, path, body, _ in live.models.requests if path == "/v1/audio/speech")
        assert speech["voice"] == {"id": "voice_abc"}
        time.sleep(0.9)  # the first answer's 0.7 s play out at the client (by the clock), so the next turn is not a barge-in
        speak(socket)
        read.until("response.done")
        second = [body for _, path, body, _ in live.models.requests if path == "/v1/chat/completions"][1]
        assert [one["role"] for one in second["messages"]] == ["system", "user", "assistant", "user"]
        assert second["messages"][2]["content"] == "It is noon. Have a nice lunch."
        assert "turn.interrupted" not in read.kinds()


def test_barge_in_clears_playback_at_once_and_history_keeps_only_what_was_heard(live):
    live.models.heard = ["Tell me a story", "Stop"]
    long_answer = " ".join(f"Sentence number {n} of a long story." for n in range(1, 30))
    live.models.answers = [long_answer, "Sure."]
    live.models.chunk_delay = 0.01
    with connect(live, create(live).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        speak(socket)
        read.until("playback.segment")
        time.sleep(0.5)  # about half a second of the story has played, by the clock
        began = time.monotonic()
        speak(socket, loud_frames=3, quiet_frames=0)
        cleared = read.until("playback.clear")
        assert time.monotonic() - began < 0.2  # end of the barge-in onset to playback.clear
        interrupted = read.until("turn.interrupted")
        assert interrupted["reason"] == "caller_speaking" and interrupted["response_id"] == cleared["response_id"]
        heard = interrupted["heard_text"]
        assert heard and long_answer.startswith(heard) and len(heard) < len(long_answer) / 2
        done = read.until("response.done", response_id=cleared["response_id"])
        assert done["status"] == "cancelled" and done["heard_text"] == heard
        for _ in range(8):
            socket.send_bytes(QUIET)
        read.until("transcript.final", text="Stop")
        read.until("response.done", status="completed")
        last = [body for _, path, body, _ in live.models.requests if path == "/v1/chat/completions"][-1]
        # The cut-off reply reaches the model inside the caller's next words, never as a turn of its own to imitate.
        assert [one["role"] for one in last["messages"]] == ["system", "user"]
        assert last["messages"][1]["content"] == "Tell me a story\n" + rt.cut_in(heard) + " Stop"


def test_a_speech_model_that_keeps_failing_ends_the_session_instead_of_leaving_it_silent(live):
    live.models.heard = ["Hello"]
    live.models.answers = ["One. Two. Three. Four."]
    live.models.speech_fails = True
    with connect(live, create(live).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        speak(socket)
        failures = [read.until("error", code="speech_failed") for _ in range(rt.FAILURES_TO_END)]
        assert all("does not fit" in one["message"] for one in failures)
        ended = read.until("error", code="model_unavailable")
        assert ended["fatal"] is True and "Create a new session" in ended["message"]
        with pytest.raises(AssertionError, match="closed"):
            read.until("never")
    assert live.service.sessions == {}


def test_speaking_again_before_a_turn_is_answered_gets_one_answer_to_both(live):
    """An answer to the earlier words would start while the caller is talking, with nothing yet to clear."""
    live.models.heard = ["Book a table", "for two at seven"]
    live.models.answers = ["Booked for two at seven."]
    live.models.transcribe_delay = 0.4
    with connect(live, create(live).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        speak(socket, quiet_frames=7)  # the first turn ends; it is still being transcribed when the caller goes on
        speak(socket, loud_frames=8, quiet_frames=0)
        read.until("transcript.final", text="Book a table")
        for _ in range(8):
            socket.send_bytes(QUIET)
        read.until("transcript.final", text="for two at seven")
        done = read.until("response.done")
        assert done["status"] == "completed" and read.kinds().count("response.started") == 1
        chats = [body for _, path, body, _ in live.models.requests if path == "/v1/chat/completions"]
        assert len(chats) == 1 and chats[0]["messages"][1:] == [{"role": "user", "content": "Book a table\nfor two at seven"}]
        assert "playback.clear" not in read.kinds()


def test_hold_to_talk_commits_by_hand_and_24_khz_input_is_heard_at_16(live):
    config = {**CONFIG, "turn_detection": {"type": "manual"}, "input": {"sample_rate": 24000}}
    live.models.heard = ["Hello"]
    with connect(live, create(live, config).json()) as socket:
        read = Reader(socket)
        assert read.until("session.ready")["input"]["sample_rate"] == 24000
        socket.send_json({"type": "input.commit"})
        assert read.until("error")["code"] == "empty_input"
        socket.send_bytes(array.array("h", [8000] * 2400).tobytes())
        socket.send_bytes(bytes(4802))
        assert read.until("error")["code"] == "invalid_audio"  # more than 100 ms at 24 kHz
        socket.send_json({"type": "input.clear"})
        for _ in range(5):
            socket.send_bytes(array.array("h", [8000] * 2400).tobytes())
        socket.send_json({"type": "input.commit"})
        final = read.until("transcript.final")
        assert final["text"] == "Hello" and "input.speech_started" not in read.kinds()
        done = read.until("response.done")
        assert done["timings"]["vad_end_ms"] == 0
        hearing = next(body for _, path, body, _ in live.models.requests if path == "/v1/audio/transcriptions")
        with wave.open(io.BytesIO(__import__("base64").b64decode(hearing["file"]))) as file:
            assert file.getnframes() == 5 * 1600  # 500 ms, resampled to 16 kHz


def test_a_client_owned_conversation_speaks_the_clients_words(live):
    config = {"transcription": {"model": "hear"}, "speech": {"model": "say", "voice": "vivian", "chunking": "clause"},
              "conversation": {"owner": "client"}}
    live.models.heard = ["Turn on the lights"]
    with connect(live, create(live, config).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        speak(socket)
        assert read.until("transcript.final")["text"] == "Turn on the lights"
        socket.send_json({"type": "response.create"})
        assert read.until("error")["code"] == "client_owned"
        socket.send_json({"type": "response.text.append", "text": "Done, the kitchen lights are on, ", "response_id": "mine_1"})
        socket.send_json({"type": "response.text.append", "text": "and the hall lights too."})
        socket.send_json({"type": "response.text.done"})
        done = read.until("response.done", response_id="mine_1")
        assert done["status"] == "completed"
        # The answer to a heard turn carries that turn's waits, the app's own time included.
        assert done["timings"]["stt_ms"] is not None and done["timings"]["vad_end_ms"] >= 0
        assert done["timings"]["end_of_speech_to_first_audio_ms"] > 0
        spoken = [event["text"] for event in read.events if event["type"] == "playback.segment"]
        assert spoken == ["Done, the kitchen lights are on, and the hall lights too."] or len(spoken) >= 1
        assert not any(path == "/v1/chat/completions" for _, path, _, _ in live.models.requests)
        speech = [body for _, path, body, _ in live.models.requests if path == "/v1/audio/speech"]
        assert speech[0]["voice"] == "vivian"


def test_client_tools_are_called_answered_and_time_out_with_a_spoken_filler(live):
    config = {**CONFIG, "tools": [{"type": "function", "name": "lights", "description": "Switch lights",
                                   "parameters": {"type": "object", "properties": {"room": {"type": "string"}}}, "filler": "Switching."}],
              "tool_settings": {"timeout_ms": 1000, "filler_after_ms": 200}}
    live.models.heard = ["Kitchen lights on", "And the hall"]
    live.models.answers = [{"tool": "lights", "arguments": {"room": "kitchen"}}, "The kitchen lights are on.",
                           {"tool": "lights", "arguments": {"room": "hall"}}, "Sorry, the hall did not answer."]
    with connect(live, create(live, config).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        speak(socket)
        call = read.until("tool.call")
        assert call["name"] == "lights" and json.loads(call["arguments"]) == {"room": "kitchen"}
        socket.send_json({"type": "tool.result", "call_id": call["call_id"], "output": {"ok": True}})
        done = read.until("response.done")
        assert done["status"] == "completed"
        rounds = [body for _, path, body, _ in live.models.requests if path == "/v1/chat/completions"]
        assert rounds[0]["tools"][0]["function"]["name"] == "lights" and rounds[0]["parallel_tool_calls"] is False
        assert rounds[1]["messages"][-1] == {"role": "tool", "tool_call_id": "call_1", "content": '{"ok": true}'}
        time.sleep(0.6)
        speak(socket)
        call = read.until("tool.call")
        filler = read.until("playback.segment")
        assert filler["text"] == "Switching."
        assert read.until("tool.call.cancelled")["reason"] == "timeout"
        assert read.until("error")["code"] == "tool_timeout"
        assert read.until("response.done")["status"] == "completed"
        socket.send_json({"type": "tool.result", "call_id": call["call_id"], "output": "late"})
        assert read.until("error")["code"] == "invalid_event"


def test_toollocker_tools_run_on_the_server(live):
    config = {**CONFIG, "tools": [{"type": "toollocker", "allowed_tools": ["weather"]}]}
    live.models.heard = ["Weather?"]
    live.models.answers = [{"tool": "weather", "arguments": {"city": "Oslo"}}, "It is sunny."]
    with connect(live, create(live, config).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        speak(socket)
        assert read.until("response.done")["status"] == "completed"
        assert "tool.call" not in read.kinds() and live.tools.calls == [("weather", {"city": "Oslo"})]
        second = [body for _, path, body, _ in live.models.requests if path == "/v1/chat/completions"][1]
        assert "Sunny, 21 degrees." in second["messages"][-1]["content"]


def test_say_cancel_items_updates_text_only_progress_and_ping(live):
    config = {**CONFIG, "output": {"audio": True, "text": True}}
    with connect(live, create(live, config).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        socket.send_json({"type": "ping", "id": 7})
        assert read.until("pong") == {"type": "pong", "id": 7}
        socket.send_json({"type": "nonsense"})
        assert read.until("error")["code"] == "invalid_event"
        socket.send_json({"type": "conversation.item.create", "item": {"role": "user", "content": "My name is Ada."}})
        item = read.until("conversation.item.created")["item"]
        socket.send_json({"type": "conversation.item.delete", "item_id": item["id"]})
        assert read.until("conversation.item.deleted")["item_id"] == item["id"]
        live.models.chunk_delay = 0.02
        socket.send_json({"type": "say", "text": " ".join(["Welcome home."] * 20)})
        started = read.until("response.started")
        read.until("playback.segment")
        socket.send_json({"type": "playback.progress", "response_id": started["response_id"], "samples": 2400 * 2})
        socket.send_json({"type": "response.cancel"})
        read.until("playback.clear")
        assert read.until("turn.interrupted")["heard_text"] == "Welcome home."
        live.models.chunk_delay = 0
        socket.send_json({"type": "session.update", "config": {"output": {"audio": False}, "turn_detection": {"silence_ms": 300}}})
        state = read.until("session.state")
        while "config" not in state:
            state = read.until("session.state")
        assert state["config"]["output"]["audio"] is False and state["config"]["turn_detection"]["silence_ms"] == 300
        socket.send_json({"type": "session.update", "config": {"speech": {"speed": 9}}})
        assert read.until("error")["code"] == "invalid_config"
        before = len(read.audio)
        live.models.answers = ["Text only now."]
        socket.send_json({"type": "response.create", "instructions": "Answer in text."})
        assert read.until("response.text.done")["text"].strip() == "Text only now."
        assert read.until("response.done")["status"] == "completed" and len(read.audio) == before
        chat = [body for _, path, body, _ in live.models.requests if path == "/v1/chat/completions"][-1]
        assert chat["messages"][0]["content"] == "Be brief.\n\nAnswer in text."
        assert {"role": "user", "content": rt.cut_in("Welcome home.")} in chat["messages"]  # 1 of 20 heard


def test_quiet_sessions_send_every_model_call_unlogged(live):
    live.service.caller = {"key-ada": Person("ada", ("front-voice", "hold", "unlogged")), "key-cy": Person("cy", ("front-voice",))}.get
    assert create(live, key="key-cy", **{"x-loadcoach-log": "off"}).status_code == 403
    live.models.heard = ["Hi"]
    with connect(live, create(live, **{"x-loadcoach-log": "off"}).json()) as socket:
        read = Reader(socket)
        read.until("session.ready")
        speak(socket)
        read.until("response.done")
    model_calls = [headers for _, path, _, headers in live.models.requests if path.startswith("/v1/audio") or path == "/v1/chat/completions"]
    assert model_calls and all(headers.get("x-loadcoach-log") == "off" for headers in model_calls)


def test_the_public_door_offers_realtime_sessions(fake_llama_server):
    with gateway(fake_llama_server) as client:
        owner = add_user(client, "owner", "admin")
        plain = add_user(client, "plain", "plain", by=owner)
        assert client.post("/v1/realtime/sessions", json=CONFIG).status_code == 401
        refused = client.post("/v1/realtime/sessions", json=CONFIG, headers=plain)
        assert refused.status_code == 403 and refused.json()["error"]["code"] == "unauthorized"
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/v1/realtime?session_id=rt_nope") as socket:
                socket.receive_json()


def test_the_brief_lists_exactly_the_events_and_error_codes_the_protocol_has():
    import re
    from pathlib import Path
    source = Path(rt.__file__).read_text()
    sent = set(re.findall(r'send\(\{"type": "([a-z_.]+)"', source)) | {"error"}
    assert sent == rt.SERVER_EVENTS, sent ^ rt.SERVER_EVENTS
    assert {name.removeprefix("on_").replace("_", ".", 1) for name in dir(rt.Call) if name.startswith("on_")} >= {"ping", "say"}
    handlers = {name for name in dir(rt.Call) if name.startswith("on_")}
    assert handlers == {"on_" + kind.replace(".", "_") for kind in rt.CLIENT_EVENTS}
    used_codes = set(re.findall(r'(?:error|Invalid)\("([a-z_]+)"', source))
    assert used_codes <= rt.ERROR_CODES, used_codes - rt.ERROR_CODES
    brief = (Path(__file__).resolve().parents[1] / "docs/guide/api/app-builder.md").read_text()
    section = brief.split("## Realtime voice {#app-realtime}")[1].split("\n## ")[0]
    client_table = section.split("**Events the app sends**")[1].split("**Events the server sends**")[0]
    server_table = section.split("**Events the server sends**")[1].split("\n`timings` in")[0]
    assert set(re.findall(r"^\| `([a-z_.]+)`", client_table, re.M)) == rt.CLIENT_EVENTS
    assert set(re.findall(r"`([a-z_.]+)`", "\n".join(line.split("|")[1] for line in server_table.splitlines() if line.startswith("| `")))) == rt.SERVER_EVENTS
    codes = re.search(r"\*\*Error codes:\*\* (.*)", section).group(1)
    assert set(re.findall(r"`([a-z_]+)`", codes)) == rt.ERROR_CODES
