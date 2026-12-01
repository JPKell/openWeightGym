# Public realtime voice API and the audio fixes it depends on

Status: **planned 2026-12-01; R1–R7 implemented, deployed and qualified live through the front door 2026-12-01 (chat-model co-residence on jpk-main pending an owner decision; see Live qualification).** Milestone 165 in
[agent status](agent-status.md#milestones). This plan is frozen once each part ships; current
behaviour belongs in the guides under `docs/guide/api/`.

## Why

A household web app on the control node's machine calls the suite with an ordinary account
API key. All speech work (hearing, turn-taking, the language model turn, server tools and
speaking) happens in the suite; the app streams microphone audio in, plays audio out, runs its
own function tools and stores its own records. A client test on 2026-12-01 found four problems:
chat never returned after audio work, `/v1/audio/speech` refused streaming, qwen reasoned by
default, and audio stopped at 600 seconds.

## Findings that shape the plan

| Finding | Consequence |
|---|---|
| **Problem 1 is an accounting bug, not memory.** On jpk-main, nvidia-smi attributes 212 MiB to the idle parakeet `audiocpp_server` while CUDA0 shows 2004 MiB used; 290 MiB of 2876 on CUDA1. LoadCoach counts the unattributed ~1.8/2.6 GB as another program's memory, which evicting the idle audio model does not free. qwen's smallest measured context needs 13,592 MiB on CUDA0; the planner sees 13,495 free after eviction, so no plan ever exists and the request waits the whole 600 s. Earlier loads succeeded only while the stored measure was 13,492 MiB. | Attribute a server's whole card growth at load time to that server, so eviction credits it. Refuse at once, with a reason, when a quiet node still cannot place a request. |
| The native audio.cpp server already streams speech (`stream_format`, `speech.audio.delta`) for Qwen3-TTS (Base, VoiceDesign, CustomVoice) and VoxCPM2 in `mode: "streaming"`; Kokoro, Chatterbox and IndexTTS2 are offline only. Qwen3-TTS caches prepared voice prompts (`qwen3_tts.voice_prompt_cache_slots`). | Native streaming where the family supports it; sentence-by-sentence synthesis otherwise. Native prompt caches give per-voice conditioning reuse. |
| Neither `voice.service` nor `voice-gateway` is installed on this deployment. Turnstile has no WebSocket routes and its environment lacks `websockets`. | The realtime socket lives in turnstile (the public door on :8442) and bridges to the compute voice service. Turnstile gains the `websockets` dependency. Live qualification needs the voice service installed on jpk-main. |
| The voice service already has turns, barge-in, `playback.clear`, playback ledgers and capacity admission; its `hermes` mode waits for `agent.text.*` from the gateway. | A realtime session is the same agent-driven session: turnstile is its conversation owner, as the gateway is for Hermes. No second speech stack. |
| `/loadcoach/hold` pins one model at a time, so holding a chat model and then audio models can deadlock; load-out leases hold sets but need `manage-models`. | A caller-owned set hold with a TTL (`/v1/holds`), admitted jointly and refused at once when the set cannot be resident together. |

## Milestones

Each milestone ships with tests and its guide, endpoint inventory and settings reference in the
same change. The app-builder brief is updated with every client-facing route.

| Part | Scope | Tests |
|---|---|---|
| **R1** | Problem 1: card attribution at load, quiet-node refusal with reason and estimated wait (`Retry-After`). | Fake-model runner regression: transcription, clone, then chat on two cards with unattributed memory; quiet-node refusal; holds give an estimated wait. |
| **R2** | A5 reasoning docs; A2 streamed speech: `stream_format: "audio"` (chunked 24 kHz s16le) and `"sse"` (`speech.audio.delta` / `speech.audio.done` with timings) for preset, reference, saved and designed voices. | Runtime child with a fake native server, streamed and sentence-chunked paths, resampling, LoadCoach/turnstile pass-through. |
| **R3** | A3 `/v1/voices`: create (JSON or multipart), list, read, delete; consent and metadata; reference text filled by transcription; `voice: {"id": …}` anywhere a voice is accepted. Reuses SoundRoom's voice store and sharing. | Owner scoping, consent validation, delete removes audio, saved voice in speech. |
| **R4** | A1 public set holds `/v1/holds` within the caller's `hold` ability and `max_hold`; realtime sessions take one automatically. | Joint admission, renewal, release, refusal when a set cannot co-reside. |
| **R5** | A4 async transcription jobs (`"async": true`), chunking with overlap, merged words, optional `diarization_model` with speakers linked across chunks, progress, cancel, json/verbose_json/text/srt/vtt exports. | Fake models: 30-minute synthetic input, merge, speaker linking, exports, cancel. |
| **R6** | Realtime voice protocol v1: `POST /v1/realtime/sessions`, `WS /v1/realtime`, voice-service realtime sessions (VAD parameters, manual turns, `say`, `response.create`, text-only, 16/24 kHz input, partials, word timings), turnstile conversation owner (suite or client owned, client and ToolLocker tools, heard history, per-turn timings). | Protocol suite against fake models, following the existing voice tests. |
| **R7** | Guides: Realtime voice (Python and browser TypeScript), Voices, async transcription; live qualification recorded in the guide after deployment. | Docs checks, API brief checks. |

## Decisions and deviations

- **Where the socket lives:** turnstile, because it is the public door and already checks keys,
  signs statements and routes to voice nodes. It keeps the caller's key in memory for the
  session, as the voice gateway does, and asks models with it.
- **Who owns what in a realtime session (changed while building R6):** the plan had the compute
  voice service own audio, VAD and the playback ledger. As built, `turnstile/realtime.py` runs the
  whole session and makes every recognition, synthesis and chat call as an ordinary model API
  request with the caller's key, over loopback HTTP (the in-process door buffers streamed
  answers). Reasons: the voice service is not installed on this deployment; its audio calls use
  the service key, which would bypass the caller's model permissions, allowances and saved-voice
  ownership; and its socket protocol is per-utterance and agent-driven, so bridging it would
  have meant a second protocol translation on every event. No speech engine or model server was
  added: speech still runs in audio.cpp under LoadCoach, through the R2 streamed speech path, and
  the session reuses SoundRoom's WAV helper, the voice service's phrase splitter and
  `speakable` filter, R3 saved voices, R4 set holds and ToolLocker's `ToolClient`. The browser,
  Hermes and telephone voice paths are untouched.
- **Turn detection** is an RMS threshold with prefix padding, minimum speech and trailing
  silence, as the existing audio.cpp voice profile uses; recognition is whole-utterance (partials
  are periodic interim transcriptions, off by default).
- **Event order:** urgent events (`playback.clear`, `turn.interrupted`, VAD and partial events,
  `pong`) overtake queued audio; all others keep their order with it, so `response.done` follows
  the response's last frame.
- **Heard text** comes from the client's `playback.progress` when sent, otherwise from the clock
  since the response's first frame, assuming real-time playback.
- **Long transcription jobs and set holds live in memory**: a restart of the control node or a
  compute node ends them. Speaker linking across chunks uses overlap agreement, then elimination
  for a speaker silent in the overlap.
- **Reconnect:** v1 does not resume. A closed socket ends its session; reconnecting creates a
  new session.
- **Opus:** not in v1; PCM only.
- **Cached conditioning on delete:** native prompt caches are in-process, keyed by reference
  content, bounded and freed on unload. After deletion no ID reaches them and the reference
  audio is removed; no native call exists to purge them earlier.
- **Ability:** realtime sessions need `front-voice` (or `superuser`), as other voice sessions do;
  set holds need `hold`.

## Deployment

The owner asked for R1–R2 to be deployed and then handed over the remaining parts ("you own the
code"). Deployment uses the established `owg update; owg restart` route on the front and
jpk-main. The realtime socket needs the `websockets` package in turnstile's environment, now a
core dependency. The first update to `28d9047` left it out: the package-map refresh reinstalled
the project with `--no-deps`. `05ec3d0` fixed that step in place: `owg update` now installs any
core requirement that is missing or unsatisfied, and leaves satisfied packages alone. The next
ordinary update installed `websockets` 16.1.1 on the front. Both machines then ran `05ec3d0`. The
front answered 401 to unauthenticated `/v1/realtime/sessions`, `/v1/voices`, `/v1/holds` and
`/v1/audio/transcriptions/jobs` requests, and 403 to a WebSocket upgrade with a wrong secret.

## Live qualification (2026-12-01, jpk-main, 2 × RTX 5060 Ti 16 GB)

**Setup.**
- *Front door.* On 2026-12-01, with a short-lived key the owner issued, a client went through
  the deployed front door (`c073fcc`) at `http://10.77.10.42:8442`. It created a session with
  `POST /v1/realtime/sessions`, streamed real-time 20 ms PCM frames of synthesized speech
  (kokoro) over the session's WebSocket, and timed the frames it received.
- *Earlier local run.* Before the key existed, the same code ran in a local process against
  jpk-main's LoadCoach. Its hands-free figure, 828 / 857 ms, shows what the front-door hop adds.
- *Models.* parakeet-tdt-0.6b-q8 for transcription and Qwen3-tts-1.7B-Base-q8 for speech. The
  speech model cloned a saved voice, created with `POST /v1/voices` from a 6.8-second reference
  and used as `{"id": …}`. qwen3.6-35b-a3b-q4-img was the chat model. Only warm turns count; the
  first two of each run were left out.

| Measure | Target | p50 | p95 | n |
|---|---|---|---|---|
| Hands-free, saved cloned voice, end of speech → first audio (client-owned answer sent at once; includes the 600 ms `silence_ms`) | ≤ 1.2 s p50 | 907 ms | 929 ms | 10 |
| — server stages: `stt_ms` / `tts_first_audio_ms` | | 178 / 142 ms | 191 / 174 ms | 10 |
| Chat model alone, streamed, thinking off: first token / end of first sentence | | 147 / 189 ms | 202 / 367 ms | 10 |
| Hands-free with the chat model, composed (600 + STT + first sentence + TTS) | ≤ 1.2 s p50 | ≈ 1.1 s | ≈ 1.3 s | — |
| Barge-in: caller's speech onset → `playback.clear` (150 ms of it is `min_speech_ms`) | ≤ 200 ms | 202 ms | 202 ms | 5 |
| Hold-to-talk, `input.commit` → first audio (client-owned) | ≤ 900 ms p50 | 333 ms | 362 ms | 12 |
| Streamed speech first chunk through the front door | about 300 ms | 141 ms | 171 ms | 6 |
| 30.6-minute two-speaker MP3 as a background job with diarization | srt/vtt | 32 s for 16 chunks | | 1 |

**Saved voices.** Saved voices were created (201), listed and used for speech (200). After they
were deleted (200), speech that named them returned 404.

**Background transcription job.** `POST /v1/audio/transcriptions` with `"async": true` returned
202. The SRT, VTT and verbose JSON downloads each had 389 cues or segments and two speakers.
Against the known alternation of the two voices, labels agreed for about 87% of the speech time
across all 16 chunks. Deleting the job returned 200.

**Streaming fix found here.** The first front-door run measured hands-free at p50 1,561 ms and
hold-to-talk at p50 965 ms. Turnstile treated only `"stream": true` as streaming, so it buffered
`stream_format` speech until the whole sentence was synthesized. `c073fcc` relays it as it is
made, which gave the figures above.

**Full session with the chat model.** The owner then lowered both audio models' System RAM
budget to about 6144 MiB and added `qwen3.6-35b-a3b-tight` (131072-token maximum, 65000 minimum).
A server-owned session through the front door (`c073fcc` there, `8444a0e` on jpk-main), with the
saved cloned voice:

| Measure | p50 | p95 | n |
|---|---|---|---|
| Hands-free, end of speech → first audio (600 ms `silence_ms`; stt 190, first token 225, first audio 202 ms at the server) | 1,302 ms | 1,391 ms | 10 |
| Hold-to-talk, `input.commit` → first audio | 665 ms | 832 ms | 10 |
| Barge-in: onset → `playback.clear` | 202 ms | 203 ms | 2 |

A client function tool and a ToolLocker tool were each called and answered. Hands-free is about
0.1 s over the 1.2 s target; `silence_ms` 500 would bring it under, at the cost of cutting off
slower speakers sooner.

**Fixes found in that run.**
- *Barge-in unloaded the speech model.* LoadCoach and the audio child killed an audio engine
  whenever a streamed request did not finish, because audio.cpp cannot cancel a run. Every
  barge-in therefore reloaded Qwen3-TTS (3.5 s and a weight upload), and with the 262k chat model
  resident the reload sometimes found no room, so every later answer was `speech_failed` until the
  session expired. Now an abandoned speech line finishes unheard (killed only after 60 s or on
  failure) and the next request waits for it.
- *Set holds and load order.* With the audio models already loaded, one per card, a set hold with
  the 262k model was refused, while holding the chat model first worked. The joint plan gave the
  first, largest member its largest context, which left no card memory for the rest. The plan now
  steps such a member down to a smaller measured context, and the hold loads it no larger than
  planned. Idle members that would block a larger one are planned as reloaded after it.
- *A session that cannot recover* now ends with a fatal `model_unavailable` after three model
  failures in a row, instead of staying silent until it expires.
- *Speech during an unanswered turn.* If the caller spoke again while their last turn was still
  being transcribed, that turn's answer began over them, with nothing yet to clear. Both turns
  now get one answer.
- *Missed `playback.clear`.* After a few barge-ins the chat model answered in fragments ("The
  Moon", then "The"), copying the cut-off replies in its history; such an answer had finished
  playing before the caller spoke, so there was nothing to clear. Cut-off replies now reach the
  model inside the caller's next message instead of as its own turns (direct trials: replies of
  50–100 words instead of 1–5). A local run of the new code against jpk-main then cleared all
  eight barge-ins on the same question at 200–201 ms, with full answers between.

**After the fixes (front door, `c9f109b` on the front, `cd73d77` on jpk-main).** The same
server-owned session with `qwen3.6-35b-a3b-tight` and a saved cloned voice:

| Measure | p50 | p95 | n |
|---|---|---|---|
| Hands-free, end of speech → first audio (600 ms `silence_ms`; stt 180, first token 198, first audio 186 ms at the server) | 1,228 ms | 1,338 ms | 10 |
| Hold-to-talk, `input.commit` → first audio | 638 ms | 777 ms | 12 |
| Barge-in: onset → `playback.clear`, eight in a row on the same question | 202 ms | 204 ms | 8 |

The client tool and the ToolLocker tool were each answered, and the saved voice was created,
used and deleted (speech that named it then returned 404). No model was loaded, unloaded or lost
on jpk-main during the run: the speech engine survived all eight barge-ins.

**Timings fix found here.** Client-owned responses reported no `vad_end_ms`, `stt_ms` or
end-of-speech wait. The client's first response after a heard turn now carries them, including
the app's own time.

**Audio card memory in the measure.** audio.cpp allocates its CUDA pools through virtual-memory
calls the driver does not list against the process, and takes most of them on its first request.
The record kept only the listed part (parakeet 252 MiB of about 2.6 GB), so a plan made before
it loaded could leave a card with nothing free. Every measure now credits a server with its
cards' unlisted growth beyond what belongs to no model server and to other servers, and the
stored measure keeps that peak ([LoadCoach](loadcoach.md), Other programs).
