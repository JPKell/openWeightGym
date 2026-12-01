"""The public saved-voices API, /v1/voices: consent on record, owner scoping, deletion and use in speech."""
import base64
import json
from types import SimpleNamespace

import httpx
import pytest
from starlette.applications import Starlette
from starlette.routing import Route
from starlette.testclient import TestClient

from loadcoach.batches import Batches
from soundroom.front import Front
from soundroom.store import Store
from test_soundroom import wav_bytes
from test_app import fake_llama_server, gateway, add_user  # noqa: F401

CONSENT = {"speaker_name": "Ada Example", "statement": "I agree that my voice may be cloned for the household app.",
           "recorded_at": "2026-12-01T09:30:00Z", "method": "spoken statement recorded in the app"}
CATALOGUE = [{"id": "qwen-clone", "capabilities": {"audio": "clone"}},
             {"id": "parakeet", "capabilities": {"audio": "transcription"}}]


@pytest.fixture
def voices(tmp_path):
    """A Front with a stand-in door that lists two audio models and transcribes anything as one sentence."""
    batches = Batches(str(tmp_path / "accounts.db"))
    store = Store(batches.db, tmp_path / "data")
    heard = []

    def wire(request):
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": CATALOGUE})
        heard.append(json.loads(request.content))
        return httpx.Response(200, json={"text": "The quick brown fox."})
    door = httpx.AsyncClient(transport=httpx.MockTransport(wire), base_url="http://front")
    front = Front(store, SimpleNamespace(door=door, internal_key=lambda name: "own-key"), SimpleNamespace(groups={"family"}))
    people = {"owner": SimpleNamespace(identity="owner", name="owner", group_name="family"),
              "other": SimpleNamespace(identity="other", name="other", group_name="family"),
              "stranger": SimpleNamespace(identity="stranger", name="stranger", group_name="elsewhere")}

    def as_user(handler):
        async def call(request):
            return await handler(request, people[request.headers["x-who"]])
        return call
    app = Starlette(routes=[Route("/v1/voices", as_user(front.public_voices), methods=["GET", "POST"]),
                            Route("/v1/voices/{identifier}", as_user(front.public_voice_one), methods=["GET", "DELETE"])])
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, store=store, front=front, heard=heard, people=people)
        client.portal.call(door.aclose)
    store.db.close()


def who(name):
    return {"x-who": name}


def test_a_voice_is_saved_with_consent_and_metadata_and_its_words_are_filled_by_transcription(voices):
    sent = {"name": "Ada", "reference_audio": base64.b64encode(wav_bytes(3)).decode(), "model": "qwen-clone",
            "consent": {**CONSENT, "evidence_audio": base64.b64encode(wav_bytes(2)).decode()},
            "metadata": {"household_member": 7, "tags": ["reader"]}}
    made = voices.client.post("/v1/voices", json=sent, headers=who("owner"))
    assert made.status_code == 201, made.text
    voice = made.json()
    assert voice["id"].startswith("voice_") and voice["object"] == "voice" and voice["model"] == "qwen-clone"
    assert voice["reference_text"] == "The quick brown fox." and voices.heard[0]["model"] == "parakeet"
    assert voice["metadata"] == {"household_member": 7, "tags": ["reader"]} and voice["reference_seconds"] == 3
    assert voice["consent"]["speaker_name"] == "Ada Example" and voice["consent"]["evidence_audio_id"]
    assert "evidence_audio" not in voice["consent"] and "reference_audio" not in voice
    assert voices.client.get(f"/v1/voices/{voice['id']}", headers=who("owner")).json() == voice
    assert [one["id"] for one in voices.client.get("/v1/voices", headers=who("owner")).json()["data"]] == [voice["id"]]


def test_given_reference_text_is_kept_and_multipart_forms_work(voices):
    form = {"name": "Ada", "reference_text": "Hello from Ada.", "consent": json.dumps(CONSENT), "metadata": '{"room": "kitchen"}'}
    made = voices.client.post("/v1/voices", data=form, files={"reference_audio": ("ada.wav", wav_bytes(2), "audio/wav")}, headers=who("owner"))
    assert made.status_code == 201, made.text
    assert made.json()["reference_text"] == "Hello from Ada." and made.json()["metadata"] == {"room": "kitchen"}
    assert voices.heard == []
    split = {"name": "Bo", "reference_text": "Hi.", **{f"consent[{key}]": value for key, value in CONSENT.items()}}
    made = voices.client.post("/v1/voices", data=split, files={"reference_audio": ("bo.wav", wav_bytes(1), "audio/wav"),
                                                                "evidence_audio": ("ok.wav", wav_bytes(1), "audio/wav")}, headers=who("owner"))
    assert made.status_code == 201, made.text
    assert made.json()["consent"]["evidence_audio_id"]


@pytest.mark.parametrize("change, why", [
    ({"consent": None}, "consent needs"),
    ({"consent": {**CONSENT, "speaker_name": ""}}, "speaker_name"),
    ({"consent": {k: v for k, v in CONSENT.items() if k != "method"}}, "consent needs"),
    ({"consent": {**CONSENT, "recorded_at": "yesterday"}}, "ISO 8601"),
    ({"metadata": {"blob": "x" * 20000}}, "16 KiB"),
    ({"metadata": ["not", "an", "object"]}, "metadata"),
    ({"surprise": 1}, "Unknown voice field"),
    ({"reference_audio": None}, "reference_audio"),
    ({"reference_audio": base64.b64encode(wav_bytes(61, rate=8000, channels=1)).decode()}, "60 seconds"),
])
def test_voices_need_consent_bounded_metadata_and_one_reference(voices, change, why):
    sent = {"name": "Ada", "reference_audio": base64.b64encode(wav_bytes(1)).decode(), "reference_text": "Hi.", "consent": CONSENT, **change}
    sent = {key: value for key, value in sent.items() if value is not None}
    refused = voices.client.post("/v1/voices", json=sent, headers=who("owner"))
    assert refused.status_code == 400 and why in refused.json()["error"]["message"]
    assert voices.store.listing("owner") == [] and voices.store.voices("owner") == []  # nothing half-kept


def test_a_model_that_cannot_clone_is_unknown(voices):
    sent = {"name": "Ada", "reference_audio": base64.b64encode(wav_bytes(1)).decode(), "reference_text": "Hi.", "consent": CONSENT, "model": "parakeet"}
    assert voices.client.post("/v1/voices", json=sent, headers=who("owner")).status_code == 404


def test_voices_are_owner_scoped_shared_by_group_and_deleted_with_their_audio(voices):
    sent = {"name": "Ada", "reference_audio": base64.b64encode(wav_bytes(1)).decode(), "reference_text": "Hi.",
            "consent": {**CONSENT, "evidence_audio": base64.b64encode(wav_bytes(1)).decode()}, "metadata": {"secret": 1}}
    voice = voices.client.post("/v1/voices", json=sent, headers=who("owner")).json()
    assert voices.client.get(f"/v1/voices/{voice['id']}", headers=who("other")).status_code == 404
    assert voices.client.get("/v1/voices", headers=who("other")).json()["data"] == []
    voices.store.share("owner", voice["id"], ["family"], {"family"})
    seen = voices.client.get(f"/v1/voices/{voice['id']}", headers=who("other")).json()
    assert seen["mine"] is False and "consent" not in seen and "metadata" not in seen
    assert voices.client.get(f"/v1/voices/{voice['id']}", headers=who("stranger")).status_code == 404
    assert voices.client.delete(f"/v1/voices/{voice['id']}", headers=who("other")).status_code == 403
    reference, evidence = voice_assets = (voices.store.voice("owner", voice["id"])["asset"], voice["consent"]["evidence_audio_id"])
    gone = voices.client.delete(f"/v1/voices/{voice['id']}", headers=who("owner"))
    assert gone.json() == {"id": voice["id"], "object": "voice", "deleted": True}
    assert all(voices.store.asset("owner", one) is None for one in voice_assets)
    assert not (voices.store.path(reference).exists() or voices.store.path(evidence).exists())
    assert voices.client.get(f"/v1/voices/{voice['id']}", headers=who("owner")).status_code == 404


def test_a_saved_voice_becomes_its_reference_in_speech_and_scripts(voices):
    sent = {"name": "Ada", "reference_audio": base64.b64encode(wav_bytes(1)).decode(), "reference_text": "Hello from Ada.",
            "consent": CONSENT, "model": "qwen-clone"}
    voice = voices.client.post("/v1/voices", json=sent, headers=who("owner")).json()
    owner, other = voices.people["owner"], voices.people["other"]
    resolved = voices.front.with_saved_voices(owner, {"input": "Hi.", "voice": {"id": voice["id"]}})
    assert resolved["model"] == "qwen-clone" and resolved["voice_text"] == "Hello from Ada." and "voice" not in resolved
    assert base64.b64decode(resolved["voice_audio"]) == voices.store.content("owner", voices.store.voice("owner", voice["id"])["asset"])
    assert voices.front.with_saved_voices(owner, {"model": "other", "input": "Hi.", "voice_id": voice["id"]})["model"] == "other"
    script = voices.front.with_saved_voices(owner, {"model": "qwen-clone", "script": [{"text": "One.", "voice": {"id": voice["id"]}}, {"text": "Two.", "voice": "vivian"}]})
    assert script["script"][0]["voice_text"] == "Hello from Ada." and script["script"][1] == {"text": "Two.", "voice": "vivian"}
    plain = {"model": "kokoro", "input": "Hi.", "voice": "af_heart"}
    assert voices.front.with_saved_voices(owner, plain) is plain
    with pytest.raises(LookupError):
        voices.front.with_saved_voices(other, {"input": "Hi.", "voice": {"id": voice["id"]}})
    with pytest.raises(ValueError, match="not both"):
        voices.front.with_saved_voices(owner, {"input": "Hi.", "voice": {"id": voice["id"]}, "voice_audio": "AAAA"})


def test_the_public_door_serves_voices_to_keys_and_refuses_unknown_saved_voices(fake_llama_server):
    with gateway(fake_llama_server) as client:
        headers = add_user(client, "owner", "admin")
        assert client.get("/v1/voices").status_code == 401
        assert client.get("/v1/voices", headers=headers).json() == {"object": "list", "data": []}
        missing = client.post("/v1/audio/speech", headers=headers, json={"model": "x", "input": "Hi.", "voice": {"id": "voice_nope"}})
        assert missing.status_code == 404 and "no such voice" in missing.json()["error"]["message"]


def test_cloning_models_keep_prepared_conditioning_for_several_voices():
    from soundroom.runtime import native_config

    def config(family, kind="clone", **options):
        job = {"settings": {"audiocpp": {"family": family, "kind": kind, "path": "/m", **options}}, "cards": [0]}
        return native_config(job, 9000)["models"][0].get("session_options", {})
    assert config("qwen3_tts") == {"qwen3_tts.voice_prompt_cache_slots": "8"}
    assert config("chatterbox") == {"chatterbox.conditionals_cache_slots": "8"}
    assert config("index_tts2", session_options={"index_tts2.speaker_cache_slots": "2"}) == {"index_tts2.speaker_cache_slots": "2"}
    assert config("qwen3_tts", kind="speech") == {} and config("kokoro", kind="speech") == {}
