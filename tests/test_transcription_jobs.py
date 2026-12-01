"""Long transcriptions as background jobs: chunks with overlap, merged words, linked speakers, exports and cancel."""
import asyncio
import base64
import io
import json
import shutil
import time
import wave
from types import SimpleNamespace

import httpx
import numpy
import pytest
from starlette.applications import Starlette
from starlette.routing import Route
from starlette.testclient import TestClient

from soundroom import longform
from soundroom.front import Front
from test_app import fake_llama_server, gateway, add_user  # noqa: F401

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="jobs decode with ffmpeg")
RATE = longform.RATE
CATALOGUE = [{"id": "hear", "capabilities": {"audio": "transcription"}},
             {"id": "who", "capabilities": {"audio": "diarization"}},
             {"id": "say", "capabilities": {"audio": "speech"}}]


def recording(seconds):
    """Second t of the recording holds the constant sample value t + 100: the fake models read it back as a word."""
    samples = numpy.repeat(numpy.arange(seconds, dtype=numpy.int16) + 100, RATE)
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(RATE)
        file.writeframes(samples.tobytes())
    return out.getvalue()


def heard_seconds(audio):
    """Which whole seconds of the recording a chunk holds, as (second in chunk, second in recording)."""
    with wave.open(io.BytesIO(base64.b64decode(audio))) as file:
        samples = numpy.frombuffer(file.readframes(file.getnframes()), dtype=numpy.int16)
    found = []
    for start in range(0, len(samples), RATE // 4):  # chunk edges fall on whole seconds or on overlap middles
        window = samples[start:start + RATE // 2]
        if len(window) == RATE // 2 and window.min() == window.max() and start % RATE == RATE // 4:
            found.append((start // RATE, int(window[0]) - 100))
    return found


def speaker(second):
    """Who speaks at a second of the recording: 50-second turns of two people."""
    return "first" if second // 50 % 2 == 0 else "second"


@pytest.fixture
def jobs(tmp_path):
    calls = []

    def wire(request):
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": CATALOGUE})
        asked = json.loads(request.content)
        seconds = heard_seconds(asked["file"])
        calls.append((request.url.path, asked["model"], request.headers.get("x-loadcoach-log")))
        if request.url.path.endswith("/diarizations"):
            flipped = len(calls) % 4 == 0  # each chunk names its own speakers; every other chunk the other way round
            turns = []
            for local, second in seconds:
                label = ("spk1" if speaker(second) == "first" else "spk0") if flipped else ("spk0" if speaker(second) == "first" else "spk1")
                if turns and turns[-1]["speaker"] == label and turns[-1]["end"] == local:
                    turns[-1]["end"] = local + 1
                else:
                    turns.append({"speaker": label, "start": local, "end": local + 1})
            return httpx.Response(200, json={"speaker_turns": turns})
        words = [{"word": f"w{second}" + ("." if second % 10 == 9 else ""), "start": local + .25, "end": local + .75} for local, second in seconds]
        return httpx.Response(200, json={"text": " ".join(one["word"] for one in words), "words": words, "language": "en",
                                         "segments": [{"start": 0, "end": 1, "text": "ignored when words exist"}]})
    door = httpx.AsyncClient(transport=httpx.MockTransport(wire), base_url="http://front")
    front = Front(None, SimpleNamespace(door=door, internal_key=lambda name: "own-key"), None)
    people = {"owner": SimpleNamespace(identity="owner", name="owner", group_name="family", can=lambda ability: True),
              "other": SimpleNamespace(identity="other", name="other", group_name="family", can=lambda ability: False)}

    def as_user(handler):
        async def call(request):
            return await handler(request, people[request.headers.get("x-who", "owner")])
        return call
    app = Starlette(routes=[Route("/jobs", as_user(front.transcription_jobs), methods=["GET", "POST"]),
                            Route("/jobs/{identifier}", as_user(front.transcription_job_one), methods=["GET", "DELETE"]),
                            Route("/jobs/{identifier}/content", as_user(front.transcription_job_one)),
                            Route("/jobs/{identifier}/cancel", as_user(front.transcription_job_one), methods=["POST"])])
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, calls=calls, front=front)
        client.portal.call(door.aclose)


def finished(client, identity, **headers):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        job = client.get(f"/jobs/{identity}", headers=headers).json()
        if job["finished_at"]:
            return job
        time.sleep(.05)
    raise AssertionError("the job did not finish")


def test_a_thirty_minute_recording_is_chunked_merged_and_its_speakers_are_linked_across_chunks(jobs):
    minutes = 30
    started = jobs.client.post("/jobs", json={"model": "hear", "diarization_model": "who", "file": base64.b64encode(recording(minutes * 60)).decode()})
    assert started.status_code == 202, started.text
    assert started.json()["status"] in ("queued", "in_progress") and started.headers["location"].endswith(started.json()["id"])
    job = finished(jobs.client, started.json()["id"])
    assert job["status"] == "completed", job["error"]
    assert job["duration"] == minutes * 60 and job["progress"]["chunks"] == job["progress"]["chunks_done"] == 16
    result = job["result"]
    assert [one["word"].rstrip(".") for one in result["words"]] == [f"w{second}" for second in range(minutes * 60)]  # each word once, in order
    assert all(abs(one["start"] - (int(one["word"].rstrip(".")[1:]) + .25)) < 1e-6 for one in result["words"])
    assert len(result["speakers"]) == 2 and {turn["speaker"] for turn in result["speaker_turns"]} == {"SPEAKER_00", "SPEAKER_01"}
    for one in result["words"]:
        second = int(one["word"].rstrip(".")[1:])
        assert one["speaker"] == ("SPEAKER_00" if speaker(second) == "first" else "SPEAKER_01"), one
    assert all(part["speaker"] in ("SPEAKER_00", "SPEAKER_01") for part in result["segments"])
    assert result["text"].startswith("w0 w1 w2") and result["language"] == "en"
    srt = jobs.client.get(f"/jobs/{job['id']}/content", params={"response_format": "srt"})
    assert srt.headers["content-type"].startswith("application/x-subrip")
    assert srt.text.startswith("1\n00:00:00,250 --> 00:00:09,750\nSPEAKER_00: w0 w1")
    vtt = jobs.client.get(f"/jobs/{job['id']}/content", params={"response_format": "vtt"}).text
    assert vtt.startswith("WEBVTT\n\n00:00:00.250 --> 00:00:09.750\n<v SPEAKER_00>w0 w1") and "00:29:59.750" in vtt
    assert jobs.client.get(f"/jobs/{job['id']}/content", params={"response_format": "text"}).text == result["text"]
    assert jobs.client.get(f"/jobs/{job['id']}/content", params={"response_format": "json"}).json() == {"text": result["text"]}
    assert jobs.client.get(f"/jobs/{job['id']}/content").json()["segments"] == result["segments"]  # verbose_json by default
    assert {path for path, _, _ in jobs.calls} == {"/v1/audio/transcriptions", "/v1/audio/diarizations"}


def test_jobs_are_the_owners_and_can_be_cancelled_and_deleted(jobs):
    async def slow(user, path, body, quiet=False):
        await asyncio.sleep(30)
    jobs.front.long_jobs.ask = slow
    started = jobs.client.post("/jobs", json={"model": "hear", "file": base64.b64encode(recording(300)).decode()}).json()
    assert jobs.client.get(f"/jobs/{started['id']}", headers={"x-who": "other"}).status_code == 404
    assert jobs.client.get("/jobs", headers={"x-who": "other"}).json()["data"] == []
    assert jobs.client.get(f"/jobs/{started['id']}/content").status_code == 409
    cancelled = jobs.client.post(f"/jobs/{started['id']}/cancel").json()
    assert cancelled["status"] == "cancelled"
    assert finished(jobs.client, started["id"])["status"] == "cancelled"
    assert jobs.client.delete(f"/jobs/{started['id']}").json()["deleted"] is True
    assert jobs.client.get(f"/jobs/{started['id']}").status_code == 404


@pytest.mark.parametrize("change, status, why", [
    ({"model": "say"}, 404, "transcription model"),
    ({"diarization_model": "hear"}, 404, "diarization model"),
    ({"chunk_seconds": 5}, 400, "chunk_seconds"),
    ({"response_format": "doc"}, 400, "response_format"),
    ({"timestamp_granularities": ["word"]}, 400, "Unknown"),
    ({"file": "bm90IGF1ZGlv"}, 400, "could not be decoded"),
])
def test_job_requests_are_checked_before_they_start(jobs, change, status, why):
    asked = {"model": "hear", "file": base64.b64encode(recording(2)).decode(), **change}
    refused = jobs.client.post("/jobs", json=asked)
    assert refused.status_code == status and why in refused.json()["error"]["message"]


def test_a_failing_chunk_fails_the_job_with_its_reason_and_no_log_requests_stay_unlogged(jobs):
    async def failing(user, path, body, quiet=False):
        assert quiet
        raise ValueError("/v1/audio/transcriptions answered 503: Not admitted")
    jobs.front.long_jobs.ask = failing
    started = jobs.client.post("/jobs", json={"model": "hear", "file": base64.b64encode(recording(5)).decode()},
                               headers={"x-loadcoach-log": "off"}).json()
    job = finished(jobs.client, started["id"])
    assert job["status"] == "failed" and "Not admitted" in job["error"]["message"]
    assert jobs.client.post("/jobs", json={"model": "hear", "file": "AAAA"}, headers={"x-loadcoach-log": "off", "x-who": "other"}).status_code == 403


def test_whisper_subtitles_become_segments_and_speakers_link_by_overlap():
    assert longform.chunks(250, 120, 4) == [(0.0, 120.0), (116.0, 236.0), (232.0, 250.0)]
    assert longform.cuts([(0, 120), (116, 236)]) == [0.0, 118.0, float("inf")]
    assert longform.parsed_srt("1\n00:00:01,500 --> 00:01:02,000\nHello\nthere\n\n2\n00:01:03,000 --> 00:01:04,000\nBye\n") == [
        {"start": 1.5, "end": 62.0, "text": "Hello there"}, {"start": 63.0, "end": 64.0, "text": "Bye"}]
    names = ["SPEAKER_00", "SPEAKER_01"]
    previous = [{"speaker": "SPEAKER_00", "start": 100, "end": 118}, {"speaker": "SPEAKER_01", "start": 118, "end": 120}]
    mapping = longform.link_speakers(previous, [{"speaker": "x", "start": 116, "end": 118}, {"speaker": "y", "start": 118, "end": 130},
                                                {"speaker": "z", "start": 130, "end": 140}], (116, 120), names)
    assert mapping == {"x": "SPEAKER_00", "y": "SPEAKER_01", "z": "SPEAKER_02"} and names[-1] == "SPEAKER_02"


def test_the_public_door_starts_a_job_from_async_true(fake_llama_server):
    with gateway(fake_llama_server) as client:
        headers = add_user(client, "owner", "admin")
        assert client.get("/v1/audio/transcriptions/jobs").status_code == 401
        assert client.get("/v1/audio/transcriptions/jobs", headers=headers).json() == {"object": "list", "data": []}
        refused = client.post("/v1/audio/transcriptions", headers=headers, json={"model": "small", "file": "AAAA", "async": True})
        assert refused.status_code == 404 and "transcription model" in refused.json()["error"]["message"]
        refused = client.post("/v1/audio/transcriptions/jobs", headers=headers, files={"file": ("a.wav", b"RIFF")}, data={"model": "small"})
        assert refused.status_code == 404
