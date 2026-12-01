<!--docs
title = "Saved voices"
summary = "Save a cloned voice once with the speaker's consent, then speak in it by ID."
order = 32
covers = []
-->
# Saved voices

A saved voice is a reference recording, its words and the speaker's consent, kept on the control
node under your account. Use it by ID anywhere a voice is accepted, instead of sending the
recording with every request. The exact fields are in
[Build an app on the API](/docs/api/app-builder#app-audio).

## Save a voice {#voices-create}

Record 5–20 seconds of one clear speaker (up to 60). Put on record how they agreed: who, what they
agreed to, when and how. A recording of them saying so can be kept as evidence.

```python
import base64, httpx

API, KEY = "http://CONTROL_NODE:8442", "API_KEY"
auth = {"Authorization": f"Bearer {KEY}"}
b64 = lambda path: base64.b64encode(open(path, "rb").read()).decode()

voice = httpx.post(f"{API}/v1/voices", headers=auth, timeout=300, json={
    "name": "Ada",
    "reference_audio": b64("ada.wav"),
    "model": "Qwen3-tts-1.7B-Base-q8",          # optional: the default model for this voice
    "consent": {"speaker_name": "Ada Example",
                "statement": "I agree that my voice may be cloned for our household assistant.",
                "recorded_at": "2026-12-01T09:30:00Z",
                "method": "spoken statement recorded in the app",
                "evidence_audio": b64("ada-consent.wav")},
    "metadata": {"member_id": 7},
}).raise_for_status().json()
print(voice["id"], voice["reference_text"])
```

Without `reference_text`, the server transcribes the recording with the first transcription model
your account may use (or `transcription_model`). Check the words it found: cloning quality depends
on them matching the recording exactly.

The same request works as a multipart form: a `reference_audio` file, an optional `evidence_audio`
file, and `name`, `model`, `reference_text`, `consent` and `metadata` fields, the last two as JSON
text.

## Speak in it {#voices-use}

```python
pcm = httpx.post(f"{API}/v1/audio/speech", headers=auth, timeout=120, json={
    "input": "Dinner is ready.", "voice": {"id": voice["id"]}, "response_format": "wav"}).content
```

`model` may be left out when the voice was saved with one. The same `"voice": {"id": …}` works in
each line of a spoken script (`/v1/audio/generations`), with `stream_format` for streamed speech,
and in realtime voice sessions. Each cloning model keeps the prepared conditioning of the eight
most recently used voices, so the first request in a voice after a model loads takes longer than
the ones after it.

## List, read and delete {#voices-manage}

`GET /v1/voices` lists your voices and those your group shares with you (shared ones show
`"mine": false` and leave out consent and metadata). `GET /v1/voices/{id}` reads one.
`DELETE /v1/voices/{id}` deletes one of yours, with its reference and consent recordings, unless
another of your voices uses the same recording. Voices saved in the web app's Speech studio are
the same voices; sharing with a group is done there.
