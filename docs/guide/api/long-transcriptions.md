<!--docs
title = "Long transcriptions"
summary = "Transcribe meetings and other long recordings in the background, with speakers and subtitles."
order = 34
covers = []
-->
# Long transcriptions

A single `POST /v1/audio/transcriptions` suits a few minutes of audio. For a meeting, an
interview or a lecture, start a background job: the server cuts the recording into overlapping
chunks, transcribes them in turn as ordinary requests from your account, and joins the
results into one transcript with times on the whole recording's clock. The exact fields and
answers are in [Build an app on the API](/docs/api/app-builder#app-audio).

## Start, wait, download {#long-transcriptions-run}

```python
import base64, time, httpx

API, KEY = "http://CONTROL_NODE:8442", "API_KEY"
auth = {"Authorization": f"Bearer {KEY}"}
audio = base64.b64encode(open("meeting.mp3", "rb").read()).decode()

job = httpx.post(f"{API}/v1/audio/transcriptions", headers=auth, timeout=300, json={
    "model": "parakeet-tdt", "file": audio, "async": True,
    "diarization_model": "sortformer",          # optional: who spoke when
}).raise_for_status().json()

while job["status"] in ("queued", "in_progress"):
    time.sleep(5)
    job = httpx.get(f"{API}/v1/audio/transcriptions/jobs/{job['id']}", headers=auth).json()
    print(f"{job['progress']['fraction']:.0%}")

if job["status"] != "completed":
    raise SystemExit(job["error"])
srt = httpx.get(f"{API}/v1/audio/transcriptions/jobs/{job['id']}/content",
                params={"response_format": "srt"}, headers=auth).text
open("meeting.srt", "w").write(srt)
```

Send compressed audio (MP3, Opus, FLAC) for long recordings: a request is at most 96 MiB, which
is about 50 minutes of 16 kHz WAV but hours of MP3. A recording may be up to four hours long. The
same request works as the multipart form the OpenAI SDK sends, with `async` set to `true`, or
posted to `/v1/audio/transcriptions/jobs`.

## Speakers {#long-transcriptions-speakers}

With `diarization_model`, every word and segment carries a `speaker` (`SPEAKER_00`, …), and the
result lists `speaker_turns` and how long each speaker talked. Diarization models label speakers
per chunk; the server links the labels across chunks by who speaks in the 4-second overlaps, and
matches someone silent in an overlap to a speaker already heard. Check the speaker list of an
important transcript: two similar voices may be joined, and someone who joins late may be given
the label of someone who left.

## Limits {#long-transcriptions-limits}

- At most four unfinished jobs per account, and 50 kept; finished jobs are forgotten after a day.
- Jobs run in the control node's memory: restarting it ends unfinished jobs. Start them again.
- `chunk_seconds` (30–600, default 120) sets the chunk length. Longer chunks give the model more
  context but each takes longer and needs more memory.
- Whisper models report segment times only, so their transcripts have no word list.
- Each chunk counts against your allowances like any transcription request, and
  `X-LoadCoach-Log: off` applies to every chunk.
