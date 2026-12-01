"""Realtime voice sessions, protocol v1: `POST /v1/realtime/sessions` and `WS /v1/realtime`.

An app streams microphone PCM in and plays 24 kHz PCM out; everything between happens here.
The session hears turns (server VAD or manual commits), transcribes each one, runs the
conversation (or lets the client own it), calls tools, and speaks the answer sentence by
sentence while it is still being written. It keeps the conversation as it was heard: an
interrupted answer is remembered only as far as it was played.

Every model call is an ordinary request through this door with the caller's own key, kept in
memory for the session only: permissions, allowances, saved voices, scheduling and logging all
apply as for any request. Calls go over loopback HTTP because the in-process door buffers
streamed answers. The session's models are kept loaded with a set hold (`/v1/holds`) for its
lifetime. A closed socket ends the session; there is no resume.
"""
from __future__ import annotations

import array
import asyncio
import base64
from collections import deque
from contextlib import suppress
from dataclasses import dataclass, field
import json
import math
import re
import secrets
import time

import httpx
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

from soundroom.voice import as_wav
from voice.protocol import Phrases, speakable

VERSION = 1
SUBPROTOCOL = "openweightgym.realtime.v1"
SECRET_PREFIX = "openweightgym.secret."
OUTPUT_RATE = 24000
INPUT_RATES = (16000, 24000)
HEARING_RATE = 16000
SECRET_SECONDS = 60
SESSION_MINUTES = 30
PER_ACCOUNT = 2
AT_ONCE = 8
HOLD_SECONDS = 120
HOLD_RENEW = 30
UTTERANCE_SECONDS = 60
EVENT_BYTES = 262144
AUDIO_AHEAD_SECONDS = 10  # input may arrive this far ahead of real time, for clients that send recorded audio
TOOL_ROUNDS = 8
FAILURES_TO_END = 3  # model failures in a row (no success between) that end a session rather than leave it silent
FRAME_BYTES = 4800  # 100 ms of output per binary frame
URGENT = {"playback.clear", "turn.interrupted", "input.speech_started", "input.speech_stopped", "transcript.partial", "pong"}

DEFAULT_INSTRUCTIONS = ("You are a helpful voice assistant. Your words are spoken aloud: answer in short, natural "
                        "sentences, without lists, Markdown, code or links. Ask a brief question when unsure.")
SESSION_FIELDS = {"input", "turn_detection", "transcription", "conversation", "tools", "tool_choice", "tool_settings", "speech", "output"}
CLIENT_EVENTS = {"input.commit", "input.clear", "response.create", "say", "response.cancel", "response.text.append",
                 "response.text.done", "conversation.item.create", "conversation.item.delete", "tool.result",
                 "playback.progress", "session.update", "ping"}
SERVER_EVENTS = {"session.ready", "session.state", "input.speech_started", "input.speech_stopped", "transcript.partial",
                 "transcript.final", "response.started", "response.text.delta", "response.text.done", "tool.call",
                 "tool.call.cancelled", "playback.segment", "playback.clear", "response.done", "turn.interrupted",
                 "conversation.item.created", "conversation.item.deleted", "error", "pong"}
ERROR_CODES = {"invalid_event", "invalid_config", "invalid_audio", "unauthorized", "model_unavailable", "not_admitted",
               "transcription_failed", "response_failed", "speech_failed", "tool_failed", "tool_timeout",
               "response_active", "client_owned", "suite_owned", "empty_input", "input_too_fast", "input_too_long",
               "session_expired", "internal_error"}
DEFAULTS = {
    "input": {"sample_rate": 16000},
    "turn_detection": {"type": "server_vad", "silence_ms": 600, "threshold": 0.02, "prefix_padding_ms": 300,
                       "min_speech_ms": 150, "interrupt_response": True, "create_response": True},
    "transcription": {"model": None, "language": "auto", "partials": False, "partial_every_ms": 1000},
    "conversation": {"owner": "suite", "model": None, "instructions": DEFAULT_INSTRUCTIONS, "reasoning_effort": "none",
                     "max_output_tokens": 400, "temperature": None, "history": []},
    "tools": [],
    "tool_choice": "auto",
    "tool_settings": {"timeout_ms": 15000, "filler": "One moment.", "filler_after_ms": 1500, "parallel": False},
    "speech": {"model": None, "voice": None, "speed": 1.0, "chunking": "sentence"},
    "output": {"audio": True, "text": True},
}
SECTION_FIELDS = {name: set(value) for name, value in DEFAULTS.items() if isinstance(value, dict)}
CLAUSE = re.compile(r'[,;:]["\')\]]*\s')


class Invalid(Exception):
    """A refusal with a stable protocol code."""

    def __init__(self, code, message, status=400):
        """Keep the code, the caller-safe message and an HTTP status for session creation."""
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def cut_in(heard):
    """How the model learns that the caller interrupted its reply, and how much of it they heard."""
    return f'(You had begun to answer "{heard}" when I cut in.)'



def number(value, low, high, name, integer=False):
    """A bounded number, or Invalid."""
    if type(value) not in ((int,) if integer else (int, float)) or isinstance(value, bool) or not low <= value <= high or value != value:
        raise Invalid("invalid_config", f"{name} must be {'a whole number' if integer else 'a number'} from {low:g} to {high:g}.")
    return value


def flag(value, name):
    """A true or false value, or Invalid."""
    if type(value) is not bool:
        raise Invalid("invalid_config", f"{name} must be true or false.")
    return value


def text(value, most, name, empty=True):
    """Bounded text, or Invalid."""
    if not isinstance(value, str) or len(value) > most or (not empty and not value.strip()):
        raise Invalid("invalid_config", f"{name} must be text of {'0' if empty else '1'}–{most} characters.")
    return value


def checked_tools(tools):
    """Client function tools and the ToolLocker set, in the shape the protocol takes."""
    if not isinstance(tools, list) or len(tools) > 64:
        raise Invalid("invalid_config", "tools is a list of up to 64 tools.")
    names, found = set(), []
    for tool in tools:
        if not isinstance(tool, dict):
            raise Invalid("invalid_config", "Each tool is an object.")
        if tool.get("type") == "toollocker":
            if tool.keys() - {"type", "allowed_tools"}:
                raise Invalid("invalid_config", "A toollocker tool takes type and allowed_tools.")
            allowed = tool.get("allowed_tools")
            if allowed is not None and (not isinstance(allowed, list) or len(allowed) > 128 or not all(isinstance(one, str) and one for one in allowed)):
                raise Invalid("invalid_config", "allowed_tools lists up to 128 tool names.")
            found.append({"type": "toollocker", **({"allowed_tools": allowed} if allowed is not None else {})})
            continue
        if tool.get("type") != "function" or tool.keys() - {"type", "name", "description", "parameters", "filler"}:
            raise Invalid("invalid_config", "A function tool takes type, name, description, parameters and filler.")
        name = tool.get("name")
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", name) or name in names:
            raise Invalid("invalid_config", "Each function tool needs a different name of 1–64 letters, digits, _ or -.")
        names.add(name)
        parameters = tool.get("parameters", {"type": "object", "properties": {}})
        if not isinstance(parameters, dict) or len(json.dumps(parameters)) > 16384:
            raise Invalid("invalid_config", "parameters is a JSON Schema object of up to 16 KiB.")
        found.append({"type": "function", "name": name, "description": text(tool.get("description", ""), 2000, "description"),
                      "parameters": parameters, **({"filler": text(tool["filler"], 200, "filler")} if "filler" in tool else {})})
    return found


def checked_history(history):
    """Seed history: user, assistant and system messages."""
    if not isinstance(history, list) or len(history) > 100:
        raise Invalid("invalid_config", "history lists up to 100 messages.")
    found = []
    for item in history:
        if not isinstance(item, dict) or item.keys() - {"role", "content"} or item.get("role") not in ("user", "assistant", "system"):
            raise Invalid("invalid_config", "Each history message has a role (user, assistant or system) and content.")
        found.append({"role": item["role"], "content": text(item.get("content", ""), 16000, "content")})
    return found


def checked_voice(voice):
    """A preset name, a saved voice, a reference recording or a designed voice."""
    if voice is None or isinstance(voice, str) and 0 < len(voice) <= 200:
        return voice
    if isinstance(voice, dict):
        if voice.keys() == {"id"} and isinstance(voice["id"], str) and voice["id"].startswith("voice_"):
            return {"id": voice["id"]}
        if "reference" in voice and voice.keys() <= {"reference", "text"} and isinstance(voice["reference"], str) and 0 < len(voice["reference"]) <= 12_000_000:
            return {"reference": voice["reference"], "text": text(voice.get("text", ""), 4000, "voice.text")}
        if voice.keys() == {"design"}:
            return {"design": text(voice["design"], 4000, "voice.design", empty=False)}
    raise Invalid("invalid_config", 'speech.voice is a preset name, {"id": "voice_..."}, {"reference": base64, "text": ...} or {"design": description}.')


def merged_config(asked, base=None):
    """A session configuration: `asked` (a partial update) over `base` (or the defaults), checked."""
    base = json.loads(json.dumps(base or DEFAULTS))
    if not isinstance(asked, dict):
        raise Invalid("invalid_config", "The configuration is an object.")
    if unknown := asked.keys() - SESSION_FIELDS:
        raise Invalid("invalid_config", "Unknown session field(s): " + ", ".join(sorted(unknown)) + ".")
    for section, fields in SECTION_FIELDS.items():
        if section not in asked:
            continue
        if not isinstance(asked[section], dict):
            raise Invalid("invalid_config", f"{section} is an object.")
        if unknown := asked[section].keys() - fields:
            raise Invalid("invalid_config", f"Unknown {section} field(s): " + ", ".join(sorted(unknown)) + ".")
        base[section].update(asked[section])
    if "tools" in asked:
        base["tools"] = checked_tools(asked["tools"])
    if "tool_choice" in asked:
        base["tool_choice"] = asked["tool_choice"]
    rate = base["input"]["sample_rate"]
    if rate not in INPUT_RATES:
        raise Invalid("invalid_config", "input.sample_rate is 16000 or 24000.")
    turns = base["turn_detection"]
    if turns["type"] not in ("server_vad", "manual"):
        raise Invalid("invalid_config", "turn_detection.type is server_vad or manual.")
    number(turns["silence_ms"], 100, 5000, "turn_detection.silence_ms", True)
    number(turns["threshold"], 0.0005, 1, "turn_detection.threshold")
    number(turns["prefix_padding_ms"], 0, 2000, "turn_detection.prefix_padding_ms", True)
    number(turns["min_speech_ms"], 0, 2000, "turn_detection.min_speech_ms", True)
    flag(turns["interrupt_response"], "turn_detection.interrupt_response")
    flag(turns["create_response"], "turn_detection.create_response")
    hearing = base["transcription"]
    if hearing["model"] is not None:
        text(hearing["model"], 200, "transcription.model", empty=False)
    text(hearing["language"], 16, "transcription.language", empty=False)
    flag(hearing["partials"], "transcription.partials")
    number(hearing["partial_every_ms"], 300, 5000, "transcription.partial_every_ms", True)
    talk = base["conversation"]
    if talk["owner"] not in ("suite", "client"):
        raise Invalid("invalid_config", "conversation.owner is suite or client.")
    if talk["model"] is not None:
        text(talk["model"], 200, "conversation.model", empty=False)
    text(talk["instructions"], 16000, "conversation.instructions")
    if talk["reasoning_effort"] not in (None, "none", "low", "medium", "high"):
        raise Invalid("invalid_config", "conversation.reasoning_effort is none, low, medium, high or null (the model's default).")
    number(talk["max_output_tokens"], 1, 8192, "conversation.max_output_tokens", True)
    if talk["temperature"] is not None:
        number(talk["temperature"], 0, 2, "conversation.temperature")
    talk["history"] = checked_history(talk["history"])
    choice = base["tool_choice"]
    if choice not in ("auto", "none", "required") and not (isinstance(choice, dict) and choice.keys() == {"type", "name"}
                                                           and choice["type"] == "function" and isinstance(choice["name"], str)):
        raise Invalid("invalid_config", 'tool_choice is auto, none, required or {"type": "function", "name": ...}.')
    settings = base["tool_settings"]
    number(settings["timeout_ms"], 1000, 300000, "tool_settings.timeout_ms", True)
    text(settings["filler"], 200, "tool_settings.filler")
    number(settings["filler_after_ms"], 0, 60000, "tool_settings.filler_after_ms", True)
    flag(settings["parallel"], "tool_settings.parallel")
    speech = base["speech"]
    if speech["model"] is not None:
        text(speech["model"], 200, "speech.model", empty=False)
    speech["voice"] = checked_voice(speech["voice"])
    number(speech["speed"], 0.5, 2, "speech.speed")
    if speech["chunking"] not in ("sentence", "clause"):
        raise Invalid("invalid_config", "speech.chunking is sentence or clause.")
    output = base["output"]
    flag(output["audio"], "output.audio")
    flag(output["text"], "output.text")
    if not (output["audio"] or output["text"]):
        raise Invalid("invalid_config", "output needs audio, text or both.")
    if not hearing["model"]:
        raise Invalid("invalid_config", "Choose a transcription.model.")
    if output["audio"] and not speech["model"]:
        raise Invalid("invalid_config", "Choose a speech.model, or set output.audio to false.")
    if talk["owner"] == "suite" and not talk["model"]:
        raise Invalid("invalid_config", "Choose a conversation.model, or set conversation.owner to client.")
    return base


def public_config(config):
    """The configuration as the client sees it: a reference recording is not echoed back."""
    shown = json.loads(json.dumps(config))
    voice = shown["speech"]["voice"]
    if isinstance(voice, dict) and "reference" in voice:
        shown["speech"]["voice"] = {"reference": f"<{len(voice['reference'])} base64 characters>", "text": voice.get("text", "")}
    return shown


def loudness(pcm):
    """Root-mean-square level of 16-bit PCM, 0–1 of full scale."""
    samples = array.array("h", pcm[:len(pcm) // 2 * 2])
    if not samples:
        return 0.0
    return math.sqrt(sum(one * one for one in samples) / len(samples)) / 32768


def to_hearing(pcm, rate):
    """16 kHz PCM for recognition: 24 kHz input is interpolated down."""
    if rate == HEARING_RATE:
        return pcm
    source = array.array("h", pcm[:len(pcm) // 2 * 2])
    count = len(source) * HEARING_RATE // rate
    step = rate / HEARING_RATE
    out = array.array("h", bytes(count * 2))
    for index in range(count):
        position = index * step
        low = int(position)
        high = min(low + 1, len(source) - 1)
        fraction = position - low
        out[index] = int(source[low] * (1 - fraction) + source[high] * fraction)
    return out.tobytes()


def clauses(phrase, most=80):
    """Split a sentence at commas, semicolons and colons once it is long enough to be worth it."""
    found, rest = [], phrase
    while len(rest) > most and (match := CLAUSE.search(rest, 20)):
        found.append(rest[:match.end()].strip())
        rest = rest[match.end():]
    return found + ([rest.strip()] if rest.strip() else [])


async def sse(lines):
    """JSON data events from an SSE line stream."""
    async for line in lines:
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            return
        with suppress(ValueError):
            yield json.loads(data)


@dataclass
class Segment:
    """One spoken phrase of a response, as its samples go out."""
    number: int
    text: str
    start: int  # the response's output sample it starts at
    samples: int = 0


@dataclass
class Answer:
    """One response: its words, spoken segments and timing marks."""
    id: str
    trigger: str
    item_id: str
    began: float = field(default_factory=time.monotonic)
    text: str = ""
    segments: list = field(default_factory=list)
    sent_samples: int = 0
    first_audio: float | None = None
    played: int | None = None  # as the client reports it
    task: asyncio.Task | None = None
    phrases: asyncio.Queue | None = None
    speaker: asyncio.Task | None = None
    usage: dict = field(default_factory=dict)
    timings: dict = field(default_factory=dict)
    speech_end: float | None = None
    pending_tools: dict = field(default_factory=dict)
    done: bool = False
    status: str = "in_progress"


@dataclass
class Session:
    """A realtime session: who it is for, its configuration and its secret until it connects."""
    id: str
    user: object
    key: str
    config: dict
    secret: str
    secret_expires: float
    expires: float
    quiet: bool
    catalogue: dict
    hold: list = field(default_factory=list)
    held: bool = False
    connected: bool = False
    renewing: asyncio.Task | None = None
    created: float = field(default_factory=time.time)


class Realtime:
    """The sessions and their sockets. `http` reaches this door's model API with streaming answers."""

    def __init__(self, caller, http, log=None, tools=None, *, ability=("front-voice", "superuser")):
        """`caller(key)` is who a key belongs to; `tools(key, trace)` returns a ToolLocker client, or None."""
        self.caller, self.http, self.log, self.tools, self.ability = caller, http, log, tools, ability
        self.sessions: dict[str, Session] = {}

    # ---- creating a session -----------------------------------------------------------------

    def may(self, user):
        """Whether an account may hold realtime sessions."""
        return any(user.can(one) for one in self.ability)

    async def ask(self, session_or_key, method, path, quiet=False, **kwargs):
        """One model API request with the caller's key."""
        key = session_or_key.key if isinstance(session_or_key, Session) else session_or_key
        headers = {"authorization": "Bearer " + key}
        if quiet or isinstance(session_or_key, Session) and session_or_key.quiet:
            headers["x-loadcoach-log"] = "off"
        return await self.http.request(method, path, headers=headers, **kwargs)

    async def models(self, key):
        """The caller's catalogue by name."""
        answer = await self.ask(key, "GET", "/v1/models", timeout=30)
        if answer.status_code != 200:
            raise Invalid("model_unavailable", "The model list is unavailable.", 503)
        return {one["id"]: one for one in answer.json().get("data", [])}

    @staticmethod
    def check_models(config, catalogue):
        """Each chosen model is one the caller may use, of the right kind."""
        chosen = [("transcription.model", config["transcription"]["model"], lambda one: one.get("capabilities", {}).get("audio") == "transcription")]
        if config["output"]["audio"]:
            chosen.append(("speech.model", config["speech"]["model"], lambda one: one.get("capabilities", {}).get("audio") in ("speech", "clone", "design")))
        if config["conversation"]["owner"] == "suite":
            chosen.append(("conversation.model", config["conversation"]["model"], lambda one: one.get("capabilities", {}).get("chat")))
        for name, model, fits in chosen:
            if model not in catalogue or not fits(catalogue[model]):
                raise Invalid("model_unavailable", f"{name}: there is no suitable model called {model!r} you may use.")

    @staticmethod
    def held_models(config, catalogue):
        """The local models a session keeps loaded."""
        names = [config["transcription"]["model"]]
        if config["output"]["audio"]:
            names.append(config["speech"]["model"])
        if config["conversation"]["owner"] == "suite":
            names.append(config["conversation"]["model"])
        return [name for name in dict.fromkeys(names) if not catalogue.get(name, {}).get("hosted") and catalogue.get(name, {}).get("owned_by") != "hosted"]

    async def take_hold(self, session, names):
        """Hold the session's models together; a set that cannot co-reside is refused at once with why."""
        if not names:
            return []
        seconds = min(HOLD_SECONDS, getattr(session.user.group, "max_hold", HOLD_SECONDS))
        groups = [names]
        answer = await self.ask(session, "POST", "/v1/holds", json={"models": names, "seconds": seconds}, timeout=900)
        if answer.status_code == 409:  # no single node offers them all: hold the chat model apart from the audio models
            groups = [[one] for one in names]
        elif answer.status_code == 201:
            return [answer.json()["id"]]
        else:
            return self.hold_refused(answer)
        taken = []
        for group in groups:
            answer = await self.ask(session, "POST", "/v1/holds", json={"models": group, "seconds": seconds}, timeout=900)
            if answer.status_code != 201:
                await self.release(session, taken)
                return self.hold_refused(answer)
            taken.append(answer.json()["id"])
        return taken

    @staticmethod
    def hold_refused(answer):
        """An account without the hold ability goes unheld; anything else refuses the session."""
        if answer.status_code == 403:
            return None
        try:
            why = answer.json()["error"]["message"]
        except (ValueError, KeyError, TypeError):
            why = "The session's models could not be loaded."
        invalid = Invalid("not_admitted" if answer.status_code in (429, 503) else "model_unavailable", why,
                          503 if answer.status_code in (429, 503) else 400)
        invalid.retry_after = answer.headers.get("retry-after")
        raise invalid

    async def release(self, session, holds=None):
        """Let a session's holds go."""
        for identity in holds if holds is not None else session.hold:
            with suppress(httpx.HTTPError):
                await self.ask(session, "DELETE", f"/v1/holds/{identity}", timeout=10)

    async def renew(self, session):
        """Keep the session's holds while it lasts."""
        while True:
            await asyncio.sleep(HOLD_RENEW)
            for identity in list(session.hold):
                with suppress(httpx.HTTPError):
                    await self.ask(session, "POST", f"/v1/holds/{identity}", json={"seconds": min(HOLD_SECONDS, session.user.group.max_hold)}, timeout=30)

    async def create(self, request: Request):
        """POST /v1/realtime/sessions: check, hold the models and hand back a short-lived single-use secret."""
        from turnstile.accounts import key_of
        if request.query_params.get("key"):
            return self.refusal(Invalid("unauthorized", "Send the API key in the Authorization header.", 401))
        key = key_of(request)
        user = self.caller(key) if key else None
        if user is None:
            return self.refusal(Invalid("unauthorized", "Missing or wrong API key.", 401))
        if not self.may(user):
            return self.refusal(Invalid("unauthorized", "Realtime voice needs the front-voice ability.", 403))
        quiet = request.headers.get("x-loadcoach-log") == "off"
        if quiet and not user.can("unlogged"):
            return self.refusal(Invalid("unauthorized", "Your account may not send requests that leave nothing behind.", 403))
        try:
            body = await request.body()
            if len(body) > 16 * 2**20:
                raise Invalid("invalid_config", "The session request is at most 16 MiB.", 413)
            asked = json.loads(body or b"{}")
            if not isinstance(asked, dict):
                raise Invalid("invalid_config", "Send a JSON object.")
            if asked.pop("protocol_version", VERSION) != VERSION:
                raise Invalid("invalid_config", f"This server speaks protocol_version {VERSION}.")
            config = merged_config(asked)
            mine = [one for one in self.sessions.values() if one.user.name == user.name]
            if len(mine) >= PER_ACCOUNT:
                raise Invalid("not_admitted", f"An account may have {PER_ACCOUNT} realtime sessions at once; close one first.", 429)
            if len(self.sessions) >= AT_ONCE:
                raise Invalid("not_admitted", "The server is running as many realtime sessions as it allows; try again shortly.", 503)
            catalogue = await self.models(key)
            self.check_models(config, catalogue)
        except Invalid as problem:
            return self.refusal(problem)
        except ValueError:
            return self.refusal(Invalid("invalid_config", "Send a JSON object."))
        now = time.time()
        session = Session("rt_" + secrets.token_hex(12), user, key, config, secrets.token_urlsafe(32), now + SECRET_SECONDS,
                          now + SESSION_MINUTES * 60, quiet, catalogue)
        self.sessions[session.id] = session
        try:
            holds = await self.take_hold(session, self.held_models(config, catalogue))
        except Invalid as problem:
            self.sessions.pop(session.id, None)
            return self.refusal(problem, {"retry-after": problem.retry_after} if getattr(problem, "retry_after", None) else None)
        session.hold, session.held = holds or [], holds is not None
        session.renewing = asyncio.create_task(self.renew(session))
        asyncio.get_running_loop().call_later(SECRET_SECONDS, lambda: asyncio.ensure_future(self.unclaimed(session)))
        if self.log and not quiet:
            self.log.add("realtime", "created", user.name, request.client.host if request.client else "", session=session.id,
                         models=self.held_models(config, catalogue))
        scheme = "wss" if (request.headers.get("x-forwarded-proto") or request.url.scheme) in ("https", "wss") else "ws"
        host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
        return JSONResponse({
            "session_id": session.id, "object": "realtime.session", "protocol_version": VERSION,
            "client_secret": {"value": session.secret, "expires_at": int(session.secret_expires)},
            "ws_url": f"{scheme}://{host}/v1/realtime?session_id={session.id}", "expires_at": int(session.expires),
            "held": session.held, "held_models": self.held_models(config, catalogue) if session.held else [],
            "limits": self.limits(), "config": public_config(config)}, 201, headers={"cache-control": "no-store"})

    @staticmethod
    def limits():
        """What a session may do, as the client sees it."""
        return {"max_session_minutes": SESSION_MINUTES, "secret_seconds": SECRET_SECONDS, "sessions_per_account": PER_ACCOUNT,
                "input_sample_rates": list(INPUT_RATES), "output_sample_rate": OUTPUT_RATE, "max_frame_ms": 100,
                "max_utterance_seconds": UTTERANCE_SECONDS, "max_event_bytes": EVENT_BYTES}

    @staticmethod
    def refusal(problem, headers=None):
        """An HTTP refusal in the API's error shape, with the protocol code."""
        return JSONResponse({"error": {"message": problem.message, "type": "realtime_error", "code": problem.code}},
                            problem.status, headers={key: value for key, value in (headers or {}).items() if value})

    async def unclaimed(self, session):
        """A session nobody connected to before its secret expired ends."""
        if not session.connected and self.sessions.get(session.id) is session:
            await self.end(session)

    async def end(self, session):
        """Forget a session and let its models go."""
        if self.sessions.pop(session.id, None) is None:
            return
        if session.renewing:
            session.renewing.cancel()
        await self.release(session)

    # ---- the socket -------------------------------------------------------------------------

    async def socket(self, websocket: WebSocket):
        """WS /v1/realtime?session_id=…: authorized by the caller's key header or the session's client secret."""
        session = self.sessions.get(websocket.query_params.get("session_id", ""))
        offered = [one.strip() for one in websocket.scope.get("subprotocols", [])]
        secret = next((one[len(SECRET_PREFIX):] for one in offered if one.startswith(SECRET_PREFIX)), "")
        scheme, _, key = websocket.headers.get("authorization", "").partition(" ")
        allowed = False
        if session and not session.connected and "key" not in websocket.query_params:
            if secret:
                allowed = secrets.compare_digest(secret, session.secret) and time.time() < session.secret_expires
            elif scheme.lower() == "bearer" and key:
                user = self.caller(key)
                allowed = user is not None and user.name == session.user.name and self.may(user)
        if not allowed:
            await websocket.close(code=1008)
            return
        session.connected, session.secret = True, ""  # single use
        await websocket.accept(subprotocol=SUBPROTOCOL if SUBPROTOCOL in offered else None)
        call = Call(self, session, websocket)
        try:
            await call.run()
        finally:
            await self.end(session)

    def routes(self):
        """The session route and the socket."""
        return [Route("/v1/realtime/sessions", self.create, methods=["POST"]), WebSocketRoute("/v1/realtime", self.socket)]


class Call:
    """One connected session: hearing, turns, answers, speech and the outbound lanes."""

    def __init__(self, realtime, session, websocket):
        """Start listening with an empty utterance."""
        self.realtime, self.session, self.websocket = realtime, session, websocket
        self.config = session.config
        self.items: list[dict] = [{"id": self.item_id(), **one} for one in self.config["conversation"]["history"]]
        self.urgent: deque = deque()  # events that overtake queued audio
        self.out: deque = deque()  # events and audio frames, in order
        self.queued_audio = 0
        self.wakeup = asyncio.Event()
        self.room = asyncio.Event()
        self.room.set()
        self.closed = False
        self.started = time.monotonic()
        self.input_samples = 0  # at the input rate, since the socket opened
        self.prefix = deque()
        self.prefix_ms = 0.0
        self.utterance = bytearray()  # 16 kHz
        self.speaking_user = False
        self.loud_ms = 0.0
        self.silent_ms = 0.0
        self.utterance_start_ms = 0.0
        self.last_loud = None
        self.last_loud_ms = 0.0
        self.partial_task = None
        self.partial_mark = 0
        self.item_for_utterance = None
        self.turns: asyncio.Queue = asyncio.Queue(maxsize=8)
        self.owed = False  # a turn went unanswered because the caller kept talking
        self.heard_turn = None  # client-owned: the last heard turn's end and timings, for the client's answer to it
        self.answer: Answer | None = None
        self.answering = asyncio.Lock()
        self.client_reports_playback = False
        self.state = ""
        self.warned_fast = False
        self.toollocker = None
        self.tasks: list[asyncio.Task] = []
        self.failures = 0  # model failures since the last success
        self.ending = asyncio.Event()

    @staticmethod
    def item_id():
        """A fresh conversation item ID."""
        return "item_" + secrets.token_hex(8)

    # ---- outbound: control events overtake audio ---------------------------------------------

    def send(self, event):
        """Queue a JSON event: after the audio already queued, unless it is one that must overtake it."""
        if not self.closed:
            (self.urgent if event["type"] in URGENT else self.out).append(event)
            self.wakeup.set()

    async def send_audio(self, pcm):
        """Queue output audio, waiting while more than 30 seconds of it are queued."""
        for offset in range(0, len(pcm), FRAME_BYTES):
            while self.queued_audio > OUTPUT_RATE * 2 * 30 and not self.closed:
                self.room.clear()
                await self.room.wait()
            if self.closed:
                return
            frame = pcm[offset:offset + FRAME_BYTES]
            self.out.append(frame)
            self.queued_audio += len(frame)
            self.wakeup.set()

    def clear_audio(self):
        """Drop every queued audio frame; queued events stay."""
        self.out = deque(one for one in self.out if not isinstance(one, bytes))
        self.queued_audio = 0
        self.room.set()

    async def writer(self):
        """Send urgent events first, then events and audio in order."""
        while not self.closed:
            if self.urgent:
                await self.websocket.send_text(json.dumps(self.urgent.popleft()))
            elif self.out:
                item = self.out.popleft()
                if isinstance(item, bytes):
                    self.queued_audio -= len(item)
                    self.room.set()
                    await self.websocket.send_bytes(item)
                else:
                    await self.websocket.send_text(json.dumps(item))
            else:
                self.wakeup.clear()
                await self.wakeup.wait()

    def error(self, code, message, event_type=None, fatal=False, **more):
        """An error event with a stable code."""
        self.send({"type": "error", "code": code, "message": message, **({"event_type": event_type} if event_type else {}),
                   **({"fatal": True} if fatal else {}), **more})

    def failed(self, code, message, **more):
        """A model failed: say so, and end the session once failures repeat with no success between,
        rather than leave the caller with a session that can no longer hear or speak."""
        self.error(code, message, **more)
        self.failures += 1
        if self.failures >= FAILURES_TO_END and not self.ending.is_set():
            self.error("model_unavailable", f"The session's models failed {self.failures} times in a row, so it has ended. "
                       "Create a new session; if this repeats, the models may not fit together on their node.", fatal=True)
            self.ending.set()

    def succeeded(self):
        """A model answered: the run of failures is over."""
        self.failures = 0

    def set_state(self, state):
        """Say when the session starts listening, thinking or speaking."""
        if state != self.state:
            self.state = state
            self.send({"type": "session.state", "state": state})

    # ---- the session's life -----------------------------------------------------------------

    async def run(self):
        """Ready, then read events until the socket closes or the session runs out."""
        writing = asyncio.create_task(self.writer())
        turning = asyncio.create_task(self.take_turns())
        self.tasks += [writing, turning]
        self.send({"type": "session.ready", "session_id": self.session.id, "protocol_version": VERSION,
                   "input": {"encoding": "pcm_s16le", "sample_rate": self.config["input"]["sample_rate"], "channels": 1},
                   "output": {"encoding": "pcm_s16le", "sample_rate": OUTPUT_RATE, "channels": 1},
                   "config": public_config(self.config), "limits": self.realtime.limits(),
                   "held": self.session.held, "expires_at": int(self.session.expires)})
        self.set_state("listening")
        ending = asyncio.ensure_future(self.ending.wait())
        self.tasks.append(ending)
        try:
            async with asyncio.timeout(max(1, self.session.expires - time.time())):
                while True:
                    receiving = asyncio.ensure_future(self.websocket.receive())
                    done, _ = await asyncio.wait({receiving, writing, ending}, return_when=asyncio.FIRST_COMPLETED)
                    if writing in done:
                        receiving.cancel()
                        writing.result()
                    if ending in done:
                        receiving.cancel()
                        await self.flushed()
                        break
                    message = receiving.result()
                    if message["type"] == "websocket.disconnect":
                        break
                    if message.get("bytes") is not None:
                        await self.heard(message["bytes"])
                    elif message.get("text") is not None:
                        await self.event(message["text"])
        except TimeoutError:
            self.error("session_expired", f"Realtime sessions last at most {SESSION_MINUTES} minutes; create a new one.", fatal=True)
            await self.flushed()
        except (WebSocketDisconnect, RuntimeError):
            pass
        except Exception:  # noqa: BLE001 - a broken socket ends the session; nothing of the caller's is logged
            pass
        finally:
            self.closed = True
            self.wakeup.set()
            self.room.set()
            if self.answer and self.answer.task:
                self.answer.task.cancel()
            for task in self.tasks:
                task.cancel()
            await asyncio.gather(*self.tasks, *([self.answer.task] if self.answer and self.answer.task else []), return_exceptions=True)
            with suppress(Exception):
                await self.websocket.close()

    async def flushed(self):
        """Give queued events (a fatal error above all) up to two seconds to reach the caller."""
        with suppress(Exception):
            async with asyncio.timeout(2):
                while self.urgent or self.out:
                    await asyncio.sleep(.01)

    # ---- hearing ----------------------------------------------------------------------------

    async def heard(self, pcm):
        """One binary frame of caller audio."""
        rate = self.config["input"]["sample_rate"]
        if not pcm or len(pcm) % 2 or len(pcm) > rate // 10 * 2:
            self.error("invalid_audio", f"Send 16-bit mono PCM at {rate} Hz in frames of at most 100 ms.")
            return
        self.input_samples += len(pcm) // 2
        clock_ms = self.input_samples / rate * 1000
        if clock_ms - (time.monotonic() - self.started) * 1000 > AUDIO_AHEAD_SECONDS * 1000:
            if not self.warned_fast:
                self.error("input_too_fast", "Audio is arriving faster than real time; frames beyond the allowance are dropped.")
                self.warned_fast = True
            self.input_samples -= len(pcm) // 2
            return
        hearing = to_hearing(pcm, rate)
        frame_ms = len(pcm) / 2 / rate * 1000
        detection = self.config["turn_detection"]
        if detection["type"] == "manual":
            self.utterance.extend(hearing)
            if len(self.utterance) > HEARING_RATE * 2 * UTTERANCE_SECONDS:
                del self.utterance[:len(self.utterance) - HEARING_RATE * 2 * UTTERANCE_SECONDS]
                self.error("input_too_long", f"Only the last {UTTERANCE_SECONDS} seconds of uncommitted audio are kept.")
            return
        loud = loudness(hearing) > detection["threshold"]
        if not self.speaking_user:
            self.prefix.append(hearing)
            self.prefix_ms += frame_ms
            self.loud_ms = self.loud_ms + frame_ms if loud else 0.0
            # Keep the padding before the onset, and the onset itself (32 bytes are 1 ms at 16 kHz).
            while len(self.prefix) > 1 and self.prefix_ms - len(self.prefix[0]) / 32 >= detection["prefix_padding_ms"] + self.loud_ms:
                self.prefix_ms -= len(self.prefix.popleft()) / 32
            if loud and self.loud_ms >= max(detection["min_speech_ms"], frame_ms):
                self.speaking_user, self.silent_ms = True, 0.0
                self.utterance = bytearray(b"".join(self.prefix))
                self.utterance_start_ms = max(0.0, clock_ms - self.prefix_ms)
                self.prefix.clear()
                self.prefix_ms = 0.0
                self.item_for_utterance = self.item_id()
                self.partial_mark = len(self.utterance)
                self.last_loud, self.last_loud_ms = time.monotonic(), clock_ms
                self.send({"type": "input.speech_started", "item_id": self.item_for_utterance, "audio_start_ms": round(self.utterance_start_ms)})
                if detection["interrupt_response"] and self.assistant_audible():
                    await self.interrupt("caller_speaking")
            return
        self.utterance.extend(hearing)
        if loud:
            self.silent_ms, self.last_loud, self.last_loud_ms = 0.0, time.monotonic(), clock_ms
        else:
            self.silent_ms += frame_ms
        if self.config["transcription"]["partials"] and len(self.utterance) - self.partial_mark >= HEARING_RATE * 2 * self.config["transcription"]["partial_every_ms"] / 1000 \
                and not (self.partial_task and not self.partial_task.done()):
            self.partial_mark = len(self.utterance)
            self.partial_task = asyncio.create_task(self.partial(self.item_for_utterance, bytes(self.utterance)))
            self.tasks = [task for task in self.tasks if not task.done()] + [self.partial_task]
        if self.silent_ms >= detection["silence_ms"] or len(self.utterance) >= HEARING_RATE * 2 * UTTERANCE_SECONDS:
            self.commit(vad=True)

    def commit(self, vad=False):
        """End the current utterance and queue it for transcription."""
        pcm, item = bytes(self.utterance), self.item_for_utterance or self.item_id()
        decided = time.monotonic()
        speech_end = self.last_loud if vad and self.last_loud else decided
        if vad:
            self.send({"type": "input.speech_stopped", "item_id": item, "audio_end_ms": round(self.last_loud_ms)})
        start_ms = self.utterance_start_ms
        self.utterance, self.speaking_user, self.silent_ms, self.loud_ms = bytearray(), False, 0.0, 0.0
        self.item_for_utterance = None
        if len(pcm) < HEARING_RATE * 2 // 10:
            if not vad:
                self.error("empty_input", "There is no audio to commit.", "input.commit")
            return
        try:
            self.turns.put_nowait((item, pcm, start_ms, speech_end, decided))
        except asyncio.QueueFull:
            self.error("not_admitted", "Turns are arriving faster than they can be transcribed; this one was dropped.")

    async def transcribe(self, pcm, words=False):
        """The words of 16 kHz PCM, by the session's transcription model."""
        model = self.config["transcription"]["model"]
        asked = {"model": model, "file": base64.b64encode(as_wav(pcm)).decode()}
        if words and self.session.catalogue.get(model, {}).get("engine_id") != "whispercpp":
            asked["response_format"] = "verbose_json"
        language = self.config["transcription"]["language"]
        if language != "auto":
            asked["language"] = language
        answer = await self.realtime.ask(self.session, "POST", "/v1/audio/transcriptions", json=asked, timeout=120)
        if answer.status_code != 200:
            raise Invalid("transcription_failed", self.reason(answer))
        return answer.json()

    @staticmethod
    def reason(answer):
        """The error message of a model API answer."""
        try:
            return str(answer.json()["error"]["message"])[:500]
        except (ValueError, KeyError, TypeError):
            return f"The model API answered {answer.status_code}."

    async def partial(self, item, pcm):
        """An interim transcript of the utterance so far."""
        with suppress(Invalid, httpx.HTTPError):
            heard = await self.transcribe(pcm)
            if self.item_for_utterance == item and heard.get("text", "").strip():
                self.send({"type": "transcript.partial", "item_id": item, "text": heard["text"].strip()})

    async def take_turns(self):
        """Transcribe committed utterances in order, then answer them."""
        while True:
            item, pcm, start_ms, speech_end, decided = await self.turns.get()
            began = time.monotonic()
            try:
                heard = await self.transcribe(pcm, words=True)
            except (Invalid, httpx.HTTPError) as problem:
                self.failed("transcription_failed", getattr(problem, "message", "The transcription model is not answering."), item_id=item)
                continue
            self.succeeded()
            stt_ms = round((time.monotonic() - began) * 1000)
            words = [{"word": one["word"], "start": round(one["start"] + start_ms / 1000, 3), "end": round(one["end"] + start_ms / 1000, 3)}
                     for one in heard.get("words", []) or [] if "start" in one and "end" in one]
            said = (heard.get("text") or "").strip()
            self.send({"type": "transcript.final", "item_id": item, "text": said, "words": words, "language": heard.get("language")})
            if said:
                self.items.append({"id": item, "role": "user", "content": said})
            elif not self.owed:
                continue
            timings = {"vad_end_ms": round((decided - speech_end) * 1000), "stt_ms": stt_ms}
            if self.config["conversation"]["owner"] == "suite" and self.config["turn_detection"]["create_response"]:
                if await self.superseded():
                    self.owed = True  # the caller went on talking: their next turn is answered with this one
                    continue
                self.owed = False
                await self.start_answer("turn", speech_end=speech_end, timings=timings, wait=True)
            elif self.config["conversation"]["owner"] == "client":
                self.heard_turn = (speech_end, timings)

    async def superseded(self):
        """Whether the caller spoke again before this turn was answered. Answering it then would talk
        over them, with nothing to clear yet, so the next turn answers both."""
        while self.speaking_user and not self.closed:
            await asyncio.sleep(.02)
        return not self.turns.empty()

    # ---- answers ----------------------------------------------------------------------------

    def assistant_audible(self):
        """Whether an answer is being made or may still be playing at the client."""
        answer = self.answer
        if not answer:
            return False
        if not answer.done:
            return True
        return self.played(answer) < answer.sent_samples

    @staticmethod
    def played(answer):
        """Samples of an answer the client has played: as it reports, or by the clock since its first audio."""
        if answer.played is not None:
            return answer.played
        if answer.first_audio is None:
            return 0
        return min(answer.sent_samples, int((time.monotonic() - answer.first_audio) * OUTPUT_RATE))

    def heard_text(self, answer):
        """The words of an answer the client has heard so far."""
        if not self.config["output"]["audio"]:
            return answer.text.strip()
        played, heard = self.played(answer), []
        for segment in answer.segments:
            if played >= segment.start + segment.samples and segment.samples:
                heard.append(segment.text)
            elif played > segment.start and segment.samples:
                words = segment.text.split()
                heard.append(" ".join(words[:int(len(words) * (played - segment.start) / segment.samples)]))
                break
            else:
                break
        return " ".join(one for one in heard if one).strip()

    async def start_answer(self, trigger, *, speech_end=None, timings=None, instructions=None, extra=None, fixed=None,
                           wait=False, response_id=None, tool_choice=None):
        """Begin a response; with `wait`, after the one in progress, otherwise refused while one is."""
        if self.answer and not self.answer.done:
            if not wait:
                self.error("response_active", "A response is in progress; cancel it first.", "response.create")
                return None
            await self.answer_finished()
        answer = Answer(response_id or "resp_" + secrets.token_hex(8), trigger, self.item_id(), speech_end=speech_end, timings=dict(timings or {}))
        self.answer = answer
        answer.phrases = asyncio.Queue()
        answer.speaker = asyncio.create_task(self.speak(answer))
        self.send({"type": "response.started", "response_id": answer.id, "item_id": answer.item_id, "trigger": trigger})
        self.set_state("thinking")
        if trigger == "client":
            answer.task = None  # the client sends the words; response.text.done finishes it
        elif fixed is not None:
            answer.task = asyncio.create_task(self.fixed(answer, fixed))
        else:
            answer.task = asyncio.create_task(self.think(answer, instructions, extra, tool_choice))
        return answer

    async def answer_finished(self):
        """Wait for the current response to end."""
        answer = self.answer
        if answer and answer.task:
            with suppress(asyncio.CancelledError, Exception):
                await asyncio.shield(answer.task)

    def say_words(self, answer, words, chunking=None):
        """Hand new words to the speaker as phrases are completed."""
        if not hasattr(answer, "splitter"):
            answer.splitter = Phrases()
        for phrase in answer.splitter.add(words):
            self.queue_phrase(answer, phrase, chunking)

    def queue_phrase(self, answer, phrase, chunking=None):
        """One sentence (or its clauses) for the speaker."""
        for piece in clauses(phrase) if (chunking or self.config["speech"]["chunking"]) == "clause" else [phrase]:
            answer.phrases.put_nowait(piece)

    def flush_words(self, answer):
        """Speak whatever words remain, then let the speaker finish."""
        if hasattr(answer, "splitter"):
            for phrase in answer.splitter.add("", done=True):
                self.queue_phrase(answer, phrase)
        answer.phrases.put_nowait(None)

    async def fixed(self, answer, words):
        """A response whose words are given: `say`, or the client's own conversation."""
        try:
            if words is not None:
                answer.text = words
                if self.config["output"]["text"]:
                    self.send({"type": "response.text.delta", "response_id": answer.id, "text": words})
                self.say_words(answer, words)
                self.flush_words(answer)
            await self.finish(answer)
        except asyncio.CancelledError:
            raise

    def chat_body(self, messages, tools, tool_choice=None):
        """The chat request for one model round."""
        talk = self.config["conversation"]
        body = {"model": talk["model"], "messages": messages, "stream": True, "stream_options": {"include_usage": True},
                "max_tokens": talk["max_output_tokens"]}
        if talk["temperature"] is not None:
            body["temperature"] = talk["temperature"]
        if talk["reasoning_effort"] is not None:
            body["reasoning_effort"] = talk["reasoning_effort"]
            if talk["reasoning_effort"] == "none":
                body["chat_template_kwargs"] = {"enable_thinking": False}
        if tools:
            body["tools"] = tools
            choice = tool_choice or self.config["tool_choice"]
            body["tool_choice"] = choice if isinstance(choice, str) else {"type": "function", "function": {"name": choice["name"]}}
            body["parallel_tool_calls"] = self.config["tool_settings"]["parallel"]
        return body

    def history_messages(self, instructions=None, extra=None):
        """System instructions, the conversation as heard, and any input given for this response only."""
        system = self.config["conversation"]["instructions"]
        if instructions:
            system = (system + "\n\n" + instructions).strip()
        messages = [{"role": "system", "content": system}] if system else []
        # A reply cut off by the caller is shown to the model in the caller's next message, not as
        # its own turn: models copy the length of their earlier replies, so a history of cut-off
        # replies makes them answer in fragments, whatever marks them as interrupted.
        cut = None
        for item in self.items:
            if not item.get("content"):
                continue
            if item["role"] == "assistant" and item.get("interrupted"):
                cut = item["content"]
                continue
            content = item["content"]
            if cut is not None and item["role"] == "user":
                content, cut = cut_in(cut) + " " + content, None
            messages.append({"role": item["role"], "content": content})
        if cut is not None:
            messages.append({"role": "user", "content": cut_in(cut)})
        messages += extra or []
        joined = []
        for message in messages:  # some chat templates require user and assistant turns to alternate
            if joined and message["role"] == "user" == joined[-1]["role"] and isinstance(message["content"], str) and isinstance(joined[-1]["content"], str):
                joined[-1] = {"role": "user", "content": joined[-1]["content"] + "\n" + message["content"]}
            else:
                joined.append(message)
        messages = joined
        while len(messages) > 2 and len(json.dumps(messages)) > 200_000:
            messages.pop(1)
        return messages

    async def tool_definitions(self):
        """Function definitions for the model: the client's tools and the caller's ToolLocker tools."""
        definitions, servers = [], set()
        for tool in self.config["tools"]:
            if tool["type"] == "function":
                definitions.append({"type": "function", "function": {"name": tool["name"], "description": tool["description"], "parameters": tool["parameters"]}})
            elif self.realtime.tools:
                if self.toollocker is None:
                    self.toollocker = self.realtime.tools(self.session.key, "realtime-" + self.session.id)
                    await self.toollocker.listing(tool.get("allowed_tools"))
                for one in self.toollocker.definitions():
                    if one["function"]["name"] not in {d["function"]["name"] for d in definitions}:
                        definitions.append(one)
                        servers.add(one["function"]["name"])
        return definitions, servers

    async def think(self, answer, instructions, extra, tool_choice):
        """Ask the conversation model, streaming its words to the speaker; run tools between rounds."""
        try:
            try:
                definitions, server_tools = await self.tool_definitions() if self.config["tools"] and self.config["tool_choice"] != "none" else ([], set())
            except Exception as problem:  # noqa: BLE001 - ToolLocker refusals are reported, the answer goes on without them
                self.error("tool_failed", "ToolLocker tools are unavailable: " + str(problem)[:300], response_id=answer.id)
                server_tools = set()
                definitions = [{"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["parameters"]}}
                               for t in self.config["tools"] if t["type"] == "function"]
            messages = self.history_messages(instructions, extra)
            began = time.monotonic()
            for _ in range(TOOL_ROUNDS):
                calls = await self.model_round(answer, self.chat_body(messages, definitions, tool_choice), began)
                self.succeeded()
                if not calls:
                    break
                tool_choice = "auto" if tool_choice else None
                messages.append({"role": "assistant", "content": None, "tool_calls": [
                    {"id": call["id"], "type": "function", "function": {"name": call["name"], "arguments": call["arguments"]}} for call in calls]})
                results = await self.run_tools(answer, calls, server_tools)
                messages += [{"role": "tool", "tool_call_id": call["id"], "content": result} for call, result in zip(calls, results)]
            self.flush_words(answer)
            await self.finish(answer)
        except asyncio.CancelledError:
            raise
        except Exception as problem:  # noqa: BLE001 - the client hears why the answer failed
            message = problem.message if isinstance(problem, Invalid) else "The conversation model failed: " + str(problem)[:300]
            self.failed(problem.code if isinstance(problem, Invalid) else "response_failed", message, response_id=answer.id)
            answer.phrases.put_nowait(None)
            await self.finish(answer, "failed")

    async def model_round(self, answer, body, began):
        """One streamed chat request: words go out as they come; tool calls are gathered."""
        calls = {}
        async with self.realtime.http.stream("POST", "/v1/chat/completions", json=body, timeout=300,
                                             headers={"authorization": "Bearer " + self.session.key,
                                                      **({"x-loadcoach-log": "off"} if self.session.quiet else {})}) as reply:
            if reply.status_code != 200:
                await reply.aread()
                raise Invalid("response_failed", self.reason(reply))
            async for chunk in sse(reply.aiter_lines()):
                if chunk.get("usage"):
                    for key, value in chunk["usage"].items():
                        if isinstance(value, int):
                            answer.usage[key] = answer.usage.get(key, 0) + value
                for choice in chunk.get("choices") or []:
                    delta = choice.get("delta") or {}
                    if delta.get("content"):
                        answer.timings.setdefault("llm_first_token_ms", round((time.monotonic() - began) * 1000))
                        answer.text += delta["content"]
                        if self.config["output"]["text"]:
                            self.send({"type": "response.text.delta", "response_id": answer.id, "text": delta["content"]})
                        self.say_words(answer, delta["content"])
                    for call in delta.get("tool_calls") or []:
                        slot = calls.setdefault(call.get("index", 0), {"id": "", "name": "", "arguments": ""})
                        slot["id"] = call.get("id") or slot["id"]
                        function = call.get("function") or {}
                        slot["name"] += function.get("name") or ""
                        slot["arguments"] += function.get("arguments") or ""
        return [{**call, "id": call["id"] or "call_" + secrets.token_hex(6)} for _, call in sorted(calls.items())]

    async def run_tools(self, answer, calls, server_tools):
        """Run ToolLocker tools here and ask the client for its own, with a timeout and a spoken filler."""
        settings = self.config["tool_settings"]
        fillers = {tool["name"]: tool.get("filler") for tool in self.config["tools"] if tool["type"] == "function"}

        async def one(call):
            """One tool call's result: run here for ToolLocker, asked of the client otherwise."""
            if call["name"] in server_tools:
                try:
                    arguments = json.loads(call["arguments"] or "{}")
                except ValueError:
                    arguments = None
                from turnstile.tool_loop import model_result
                return model_result(await self.toollocker.call(call["name"], arguments))
            waiting = asyncio.get_running_loop().create_future()
            answer.pending_tools[call["id"]] = waiting
            self.send({"type": "tool.call", "response_id": answer.id, "call_id": call["id"], "name": call["name"], "arguments": call["arguments"]})
            try:
                async with asyncio.timeout(settings["timeout_ms"] / 1000):
                    return await waiting
            except TimeoutError:
                self.send({"type": "tool.call.cancelled", "response_id": answer.id, "call_id": call["id"], "reason": "timeout"})
                self.error("tool_timeout", f"The client did not answer tool call {call['name']} in time.", response_id=answer.id, call_id=call["id"])
                return json.dumps({"error": "The tool did not answer in time."})
            finally:
                answer.pending_tools.pop(call["id"], None)

        async def filler():
            """Say something while a slow tool is running, if nothing has been said yet."""
            await asyncio.sleep(settings["filler_after_ms"] / 1000)
            words = next((fillers.get(call["name"]) for call in calls if fillers.get(call["name"])), None) or settings["filler"]
            if words and not answer.segments and answer.phrases is not None:
                self.queue_phrase(answer, words)

        waiting = asyncio.create_task(filler()) if settings["filler_after_ms"] and self.config["output"]["audio"] else None
        try:
            if settings["parallel"]:
                return await asyncio.gather(*(one(call) for call in calls))
            return [await one(call) for call in calls]
        finally:
            if waiting:
                waiting.cancel()

    async def finish(self, answer, status="completed"):
        """Wait for the speech to be sent, then close the response."""
        if answer.speaker:
            with suppress(asyncio.CancelledError):
                await answer.speaker
        if answer.done:
            return
        answer.done, answer.status = True, status
        if self.config["conversation"]["owner"] == "suite" and answer.text.strip():
            self.items.append({"id": answer.item_id, "role": "assistant", "content": speakable(answer.text) or answer.text.strip()})
        if self.config["output"]["text"]:
            self.send({"type": "response.text.done", "response_id": answer.id, "text": answer.text})
        self.send({"type": "response.done", "response_id": answer.id, "item_id": answer.item_id, "status": status,
                   "usage": answer.usage, "timings": self.timings(answer), "output_samples": answer.sent_samples})
        if self.answer is answer:
            self.set_state("listening")

    @staticmethod
    def timings(answer):
        """The response's timings, in milliseconds."""
        shown = {key: answer.timings.get(key) for key in ("vad_end_ms", "stt_ms", "llm_first_token_ms", "tts_first_audio_ms")}
        shown["end_of_speech_to_first_audio_ms"] = (round((answer.first_audio - answer.speech_end) * 1000)
                                                    if answer.first_audio and answer.speech_end else None)
        shown["total_ms"] = round((time.monotonic() - answer.began) * 1000)
        return shown

    async def speak(self, answer):
        """Speak each phrase in turn while the model is still writing the next."""
        while True:
            phrase = await answer.phrases.get()
            if phrase is None:
                return
            phrase = speakable(phrase)
            if not phrase or not self.config["output"]["audio"]:
                continue
            segment = Segment(len(answer.segments) + 1, phrase, answer.sent_samples)
            answer.segments.append(segment)
            try:
                await self.synthesize(answer, segment)
            except (Invalid, httpx.HTTPError) as problem:
                self.failed("speech_failed", getattr(problem, "message", "The speech model is not answering."), response_id=answer.id)
                answer.segments.remove(segment)
                continue
            self.succeeded()
            self.send({"type": "playback.segment", "response_id": answer.id, "segment": segment.number, "text": segment.text,
                       "start_sample": segment.start, "samples": segment.samples})

    def speech_body(self, phrase):
        """A streamed speech request for one phrase in the session's voice."""
        speech = self.config["speech"]
        body = {"model": speech["model"], "input": phrase, "response_format": "pcm", "stream_format": "audio"}
        if speech["speed"] != 1:
            body["speed"] = speech["speed"]
        voice = speech["voice"]
        if isinstance(voice, str):
            body["voice"] = voice
        elif isinstance(voice, dict) and "id" in voice:
            body["voice"] = {"id": voice["id"]}
        elif isinstance(voice, dict) and "reference" in voice:
            body["voice_audio"] = voice["reference"]
            if voice.get("text"):
                body["voice_text"] = voice["text"]
        elif isinstance(voice, dict) and "design" in voice:
            body["instructions"] = voice["design"]
        return body

    async def synthesize(self, answer, segment):
        """Stream one phrase's speech out as it is made."""
        asked = time.monotonic()
        self.set_state("speaking")
        async with self.realtime.http.stream("POST", "/v1/audio/speech", json=self.speech_body(segment.text), timeout=120,
                                             headers={"authorization": "Bearer " + self.session.key,
                                                      **({"x-loadcoach-log": "off"} if self.session.quiet else {})}) as reply:
            if reply.status_code != 200:
                await reply.aread()
                raise Invalid("speech_failed", self.reason(reply))
            spare = b""
            async for chunk in reply.aiter_bytes():
                chunk = spare + chunk
                whole = len(chunk) // 2 * 2
                chunk, spare = chunk[:whole], chunk[whole:]
                if not chunk:
                    continue
                now = time.monotonic()
                answer.timings.setdefault("tts_first_audio_ms", round((now - asked) * 1000))
                if answer.first_audio is None:
                    answer.first_audio = now
                answer.sent_samples += len(chunk) // 2
                segment.samples += len(chunk) // 2
                await self.send_audio(chunk)

    async def interrupt(self, why, event_type=None):
        """Stop the current response, drop its queued audio and remember only what was heard."""
        answer = self.answer
        if not answer or (answer.done and self.played(answer) >= answer.sent_samples):
            return False
        heard = self.heard_text(answer)
        if answer.task and not answer.task.done():
            answer.task.cancel()
        if answer.speaker and not answer.speaker.done():
            answer.speaker.cancel()
        for call_id, waiting in list(answer.pending_tools.items()):
            waiting.cancel()
            self.send({"type": "tool.call.cancelled", "response_id": answer.id, "call_id": call_id, "reason": why})
        self.clear_audio()
        self.send({"type": "playback.clear", "response_id": answer.id})
        self.send({"type": "turn.interrupted", "response_id": answer.id, "item_id": answer.item_id, "reason": why,
                   "heard_text": heard, "played_samples": self.played(answer)})
        if self.config["conversation"]["owner"] == "suite":
            self.items = [item for item in self.items if item["id"] != answer.item_id]
            if heard:
                whole = (speakable(answer.text) or answer.text).split()
                self.items.append({"id": answer.item_id, "role": "assistant", "content": heard,
                                   **({"interrupted": True} if len(heard.split()) < len(whole) else {})})
        if not answer.done:
            answer.done, answer.status = True, "cancelled"
            self.send({"type": "response.done", "response_id": answer.id, "item_id": answer.item_id, "status": "cancelled",
                       "usage": answer.usage, "timings": self.timings(answer), "output_samples": answer.sent_samples,
                       "heard_text": heard})
        answer.sent_samples = self.played(answer)
        self.set_state("listening")
        return True

    # ---- client events ----------------------------------------------------------------------

    async def event(self, raw):
        """One JSON event from the client."""
        if len(raw) > EVENT_BYTES:
            self.error("invalid_event", f"Events are at most {EVENT_BYTES} bytes.")
            return
        try:
            event = json.loads(raw)
            if not isinstance(event, dict) or event.get("type") not in CLIENT_EVENTS:
                raise ValueError
        except ValueError:
            self.error("invalid_event", "Send a JSON object whose type is one of: " + ", ".join(sorted(CLIENT_EVENTS)) + ".")
            return
        kind = event["type"]
        try:
            await getattr(self, "on_" + kind.replace(".", "_"))(event)
        except Invalid as problem:
            self.error(problem.code, problem.message, kind)
        except (KeyError, TypeError, ValueError):
            self.error("invalid_event", f"That {kind} event is not well formed.", kind)

    async def on_ping(self, event):
        """Answer a ping with a pong carrying its id."""
        self.send({"type": "pong", **({"id": event["id"]} if "id" in event else {})})

    async def on_input_commit(self, event):
        """End a hold-to-talk utterance (or the current one) and answer it."""
        if not self.utterance:
            raise Invalid("empty_input", "There is no audio to commit.")
        self.commit()

    async def on_input_clear(self, event):
        """Drop uncommitted audio."""
        self.utterance, self.speaking_user, self.silent_ms, self.loud_ms = bytearray(), False, 0.0, 0.0
        self.item_for_utterance = None

    async def on_response_create(self, event):
        """Ask the conversation model for a response now, with optional extra instructions and input."""
        if self.config["conversation"]["owner"] != "suite":
            raise Invalid("client_owned", "This session's conversation is the client's: send response.text.append.")
        if event.keys() - {"type", "instructions", "input", "tool_choice"}:
            raise Invalid("invalid_event", "response.create takes instructions, input and tool_choice.")
        extra = checked_history(event.get("input", []))
        choice = event.get("tool_choice")
        if choice is not None:
            merged_config({"tool_choice": choice}, self.config)
        await self.start_answer("response.create", instructions=text(event.get("instructions", ""), 16000, "instructions"),
                                extra=extra, tool_choice=choice)

    async def on_say(self, event):
        """Speak given words as an assistant response, optionally over the current one."""
        words = text(event.get("text", ""), 4000, "text", empty=False)
        if event.get("interrupt", False) is True:
            await self.interrupt("say")
        elif self.answer and not self.answer.done:
            raise Invalid("response_active", 'A response is in progress; send "interrupt": true to speak over it.')
        await self.start_answer("say", fixed=words)

    async def on_response_cancel(self, event):
        """Stop the current response and its playback."""
        await self.interrupt("client_cancelled")

    async def on_response_text_append(self, event):
        """Speak the client's own words for a client-owned conversation, as they arrive."""
        if self.config["conversation"]["owner"] != "client":
            raise Invalid("suite_owned", "This session's conversation is the server's; set conversation.owner to client to send the words.")
        words = text(event["text"], 16000, "text")
        answer = self.answer
        if not answer or answer.done or answer.trigger != "client":
            identity = event.get("response_id")
            if identity is not None and (not isinstance(identity, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", identity)):
                raise Invalid("invalid_event", "response_id is 1–64 letters, digits, _ or -.")
            # The client's first words after a heard turn answer it: its timings include the app's own wait.
            speech_end, timings = self.heard_turn or (None, None)
            self.heard_turn = None
            answer = await self.start_answer("client", response_id=identity, speech_end=speech_end, timings=timings)
        answer.text += words
        if self.config["output"]["text"]:
            self.send({"type": "response.text.delta", "response_id": answer.id, "text": words})
        self.say_words(answer, words)

    async def on_response_text_done(self, event):
        """Finish the client's response once its words are spoken."""
        answer = self.answer
        if not answer or answer.done or answer.trigger != "client":
            raise Invalid("invalid_event", "There is no client response in progress.")
        self.flush_words(answer)
        answer.task = asyncio.create_task(self.finish(answer))

    async def on_conversation_item_create(self, event):
        """Add a message to the conversation."""
        item = checked_history([event["item"]])[0]
        created = {"id": self.item_id(), **item}
        self.items.append(created)
        self.send({"type": "conversation.item.created", "item": created})

    async def on_conversation_item_delete(self, event):
        """Remove a message from the conversation."""
        before = len(self.items)
        self.items = [item for item in self.items if item["id"] != event["item_id"]]
        if len(self.items) == before:
            raise Invalid("invalid_event", "There is no conversation item with that ID.")
        self.send({"type": "conversation.item.deleted", "item_id": event["item_id"]})

    async def on_tool_result(self, event):
        """Hand a client tool's output to the waiting model round."""
        answer = self.answer
        waiting = answer.pending_tools.get(event["call_id"]) if answer else None
        if waiting is None or waiting.done():
            raise Invalid("invalid_event", "There is no pending tool call with that call_id.")
        output = event.get("output", "")
        waiting.set_result(output if isinstance(output, str) else json.dumps(output))

    async def on_playback_progress(self, event):
        """Take the client's count of a response's samples played as what was heard."""
        answer = self.answer
        if answer and event.get("response_id") == answer.id:
            played = event["samples"]
            if type(played) is not int or played < 0:
                raise Invalid("invalid_event", "samples is the count of this response's output samples played.")
            answer.played = min(played, answer.sent_samples)
            self.client_reports_playback = True

    async def on_session_update(self, event):
        """Change the configuration; new models are checked and held first."""
        config = merged_config(event["config"], self.config)
        if config["input"]["sample_rate"] != self.config["input"]["sample_rate"] and (self.utterance or self.speaking_user):
            raise Invalid("invalid_config", "Change input.sample_rate between utterances.")
        before = Realtime.held_models(self.config, self.session.catalogue)
        changed = Realtime.held_models(config, self.session.catalogue) != before
        if changed or any(config[section] != self.config[section] for section in ("transcription", "speech", "conversation")):
            catalogue = await self.realtime.models(self.session.key)
            Realtime.check_models(config, catalogue)
            self.session.catalogue = catalogue
        if changed and self.session.held:
            holds = await self.realtime.take_hold(self.session, Realtime.held_models(config, self.session.catalogue))
            await self.realtime.release(self.session)
            self.session.hold = holds or []
        if config["conversation"]["history"] != self.config["conversation"]["history"]:
            self.items = [{"id": self.item_id(), **one} for one in config["conversation"]["history"]]
        if config["tools"] != self.config["tools"]:
            self.toollocker = None
        self.config = self.session.config = config
        self.send({"type": "session.state", "state": self.state, "config": public_config(config)})
