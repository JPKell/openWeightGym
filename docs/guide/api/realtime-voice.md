<!--docs
title = "Realtime voice"
summary = "Build a hands-free or hold-to-talk voice assistant on one WebSocket: microphone in, speech out, barge-in."
order = 30
covers = []
-->
# Realtime voice

A realtime session is a voice assistant on one WebSocket. Your app sends microphone audio and
plays the audio it gets back; the server finds the turns, transcribes them, asks the
conversation model, calls tools, speaks the answer while it is still being written, and stops
the moment the user talks over it. The protocol, every field, event and error code are in
[Build an app on the API](/docs/api/app-builder#app-realtime). This page shows complete clients.

You need an API key whose account has `front-voice` (and `hold`, so the models stay loaded), and
three models the account may use: a transcription model, a speech model and a chat model. Pick
them from `GET /v1/models` (`capabilities.audio` is `transcription`, `speech`/`clone`/`design`,
and `capabilities.chat`). A [saved voice](/docs/api/voices) gives the assistant a cloned voice.

## How a turn goes {#realtime-turn}

1. The user speaks: `input.speech_started`. They stop for `silence_ms`: `input.speech_stopped`.
2. `transcript.final` carries their words; `response.started` follows.
3. `response.text.delta` events carry the answer as it is written. Binary frames carry its audio,
   one sentence at a time, each followed by `playback.segment`.
4. `response.done` closes it, with `timings` for each stage.

If the user speaks during step 3 or while the audio is still playing, the server sends
`playback.clear` (stop and discard queued audio now) and `turn.interrupted` with the
`heard_text` the conversation keeps, then listens to the new turn. If the user starts again
before an answer has begun (while their last words are still being transcribed), nothing is
cleared: both turns' words join the conversation and one answer follows. With
`"turn_detection": {"type": "manual"}` there is no automatic turn-taking: send `input.commit`
when the user releases the talk button.

## Python {#realtime-python}

A complete hands-free client for a computer with a microphone and speakers. It needs
`pip install httpx websockets sounddevice`. Use headphones, or the assistant hears itself.

```python
import asyncio, json, threading
import httpx, sounddevice, websockets

API, KEY = "http://CONTROL_NODE:8442", "API_KEY"
CONFIG = {"transcription": {"model": "parakeet-tdt"},
          "speech": {"model": "Qwen3-tts-1.7B-Base-q8", "voice": {"id": "voice_3f…"}},
          "conversation": {"model": "qwen3-8b", "instructions": "You are a friendly kitchen assistant."}}

async def main():
    session = httpx.post(f"{API}/v1/realtime/sessions", json=CONFIG, timeout=900,
                         headers={"Authorization": f"Bearer {KEY}"}).raise_for_status().json()
    playing, lock = bytearray(), threading.Lock()   # 24 kHz PCM waiting for the speaker
    def speaker(out, frames, when, status):
        with lock:
            data = bytes(playing[:frames * 2])
            del playing[:frames * 2]
        out[:] = data.ljust(frames * 2, b"\0")
    loop, microphone = asyncio.get_running_loop(), asyncio.Queue()
    def heard(data, frames, when, status):
        loop.call_soon_threadsafe(microphone.put_nowait, bytes(data))

    async with websockets.connect(session["ws_url"], max_size=None,
                                  additional_headers={"Authorization": f"Bearer {KEY}"}) as socket:
        async def send_microphone():
            while True:
                await socket.send(await microphone.get())   # binary: 20 ms of 16 kHz PCM
        with sounddevice.RawInputStream(samplerate=16000, channels=1, dtype="int16", blocksize=320, callback=heard), \
             sounddevice.RawOutputStream(samplerate=24000, channels=1, dtype="int16", callback=speaker):
            sending = asyncio.create_task(send_microphone())
            async for message in socket:
                if isinstance(message, bytes):
                    with lock:
                        playing.extend(message)            # the answer's audio
                    continue
                event = json.loads(message)
                if event["type"] == "playback.clear":      # barge-in: drop what is queued, now
                    with lock:
                        playing.clear()
                elif event["type"] == "transcript.final":
                    print("You:", event["text"])
                elif event["type"] == "response.text.done":
                    print("Assistant:", event["text"])
                elif event["type"] == "turn.interrupted":
                    print("(interrupted; heard:", repr(event["heard_text"]) + ")")
                elif event["type"] == "response.done":
                    print("timings:", event["timings"])
                elif event["type"] == "error":
                    print("error:", event["code"], event["message"])
            sending.cancel()

asyncio.run(main())
```

## Browser (TypeScript) {#realtime-browser}

The key stays on your server. Your server creates the session and hands the browser only
`ws_url` and the one-use `client_secret`, which expires in 60 seconds:

```python
# Your app's server, e.g. a route at POST /api/voice-session
session = httpx.post(f"{API}/v1/realtime/sessions", json=CONFIG, timeout=900,
                     headers={"Authorization": f"Bearer {KEY}"}).raise_for_status().json()
return {"ws_url": session["ws_url"], "secret": session["client_secret"]["value"]}
```

The browser captures the microphone with an AudioWorklet, converts it to 24 kHz 16-bit PCM in
20 ms frames, schedules the answer's audio on a 24 kHz context, stops it on `playback.clear`, and
reports what has played so the conversation keeps exactly what the user heard.

```typescript
// capture-worklet.js: served as a separate file
const WORKLET = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.step = sampleRate / 24000; this.at = 0; this.out = []; }
  process(inputs) {
    const input = inputs[0][0];
    if (!input) return true;
    for (; this.at < input.length; this.at += this.step) {      // linear resampling to 24 kHz
      const i = Math.floor(this.at), f = this.at - i;
      const value = input[i] * (1 - f) + (input[i + 1] ?? input[i]) * f;
      this.out.push(Math.max(-32768, Math.min(32767, Math.round(value * 32767))));
      if (this.out.length === 480) {                              // 20 ms at 24 kHz
        this.port.postMessage(new Int16Array(this.out).buffer, []);
        this.out = [];
      }
    }
    this.at -= input.length;
    return true;
  }
}
registerProcessor("capture", Capture);`;

type ServerEvent = { type: string; [key: string]: any };

export async function startVoice(onEvent: (event: ServerEvent) => void): Promise<() => void> {
  const { ws_url, secret } = await (await fetch("/api/voice-session", { method: "POST" })).json();
  const socket = new WebSocket(ws_url, ["openweightgym.realtime.v1", "openweightgym.secret." + secret]);
  socket.binaryType = "arraybuffer";

  // Playback: one 24 kHz context; each frame is scheduled right after the previous one.
  const output = new AudioContext({ sampleRate: 24000 });
  let playAt = 0, responseId = "", scheduled: AudioBufferSourceNode[] = [];
  let responseStart = 0, responseSamples = 0;
  const play = (data: ArrayBuffer) => {
    const pcm = new Int16Array(data), buffer = output.createBuffer(1, pcm.length, 24000);
    buffer.getChannelData(0).set(Float32Array.from(pcm, (s) => s / 32768));
    const source = output.createBufferSource();
    source.buffer = buffer;
    source.connect(output.destination);
    if (responseSamples === 0) responseStart = playAt = Math.max(playAt, output.currentTime + 0.05);
    source.start(playAt);
    playAt += buffer.duration;
    responseSamples += pcm.length;
    scheduled.push(source);
    source.onended = () => (scheduled = scheduled.filter((one) => one !== source));
  };
  const stopPlayback = () => {
    scheduled.forEach((source) => source.stop());
    scheduled = [];
    playAt = output.currentTime;
  };
  const progress = setInterval(() => {                  // what the user has heard of this response
    if (!responseId || responseSamples === 0) return;
    const played = Math.min(responseSamples, Math.max(0, Math.round((output.currentTime - responseStart) * 24000)));
    socket.send(JSON.stringify({ type: "playback.progress", response_id: responseId, samples: played }));
  }, 200);

  socket.onmessage = (message) => {
    if (message.data instanceof ArrayBuffer) return play(message.data);
    const event: ServerEvent = JSON.parse(message.data);
    if (event.type === "response.started") { responseId = event.response_id; responseSamples = 0; }
    if (event.type === "playback.clear") stopPlayback();     // barge-in: silence at once
    onEvent(event);
  };
  await new Promise((ready) => (socket.onopen = ready));

  // Capture: echo cancellation keeps the assistant from hearing itself.
  const microphone = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const input = new AudioContext();
  await input.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" })));
  const capture = new AudioWorkletNode(input, "capture");
  capture.port.onmessage = (frame) => socket.readyState === WebSocket.OPEN && socket.send(frame.data);
  input.createMediaStreamSource(microphone).connect(capture);
  // Tell the server the input is 24 kHz (it may also be set when the session is created).
  socket.send(JSON.stringify({ type: "session.update", config: { input: { sample_rate: 24000 } } }));

  return () => {
    clearInterval(progress);
    microphone.getTracks().forEach((track) => track.stop());
    input.close();
    output.close();
    socket.close();
  };
}
```

Call `startVoice` from a click handler (browsers start audio only after a user gesture), and show
`transcript.final`, `response.text.delta` and `turn.interrupted` in your page. For hold-to-talk,
create the session with `"turn_detection": {"type": "manual"}`, send frames only while the button
is held, and send `{"type": "input.commit"}` on release.

## Your own conversation and tools {#realtime-client}

To keep the conversation in your app (your own model, memory or agent), create the session with
`"conversation": {"owner": "client"}` and no conversation model. On each `transcript.final`,
produce the answer and stream it back:

```json
{"type": "response.text.append", "text": "The kitchen lights are on, "}
{"type": "response.text.append", "text": "and the oven is preheating."}
{"type": "response.text.done"}
```

To let the server's model act in your app, declare function tools. On `tool.call`, run it and
answer with `{"type": "tool.result", "call_id": "...", "output": {"ok": true}}` within
`tool_settings.timeout_ms`; if the tool is slow the assistant says its `filler` meanwhile.
`{"type": "toollocker"}` adds the account's ToolLocker tools, which run on the server.

## Latency {#realtime-latency}

Every `response.done` has `timings`: `vad_end_ms` is the silence the server waited for
(`silence_ms`; lower it for snappier turns, raise it for people who pause mid-sentence),
`stt_ms` the transcription, `llm_first_token_ms` the model's first word, `tts_first_audio_ms`
the first sound of the first sentence, and `end_of_speech_to_first_audio_ms` the whole wait the
user felt (excluding network and your playback buffer). Keep the default
`reasoning_effort: "none"`: thinking models otherwise think silently before every answer.
`speech.chunking: "clause"` starts speaking at the first comma. Qwen3-TTS models stream audio
while they generate; other speech models finish each sentence first.

The first turn after the models load is slower; the session holds its models loaded for its
whole life, so later turns are not.

## When a session is not admitted {#realtime-admission}

A session's transcription, speech and chat models must fit on one node together, or creating it
answers 503 `not_admitted` with what each member needs. Every audio model reserves its whole
**System RAM budget** (Models → Audio models, 8192 MiB unless changed) beside its card memory, so
two audio models and a large chat model can exceed a node's memory even when the cards have room.
An administrator can lower each audio model's budget toward its measured peak, or choose a
smaller chat model. With `"conversation": {"owner": "client"}` only the two audio models are held.

A chat model with a context range (a minimum context below its maximum) is loaded below its
largest measured context when that is what leaves card memory for the audio models, whatever
order they were loaded in before.

## When the models fail {#realtime-failures}

A failing stage sends an `error` (`transcription_failed`, `response_failed` or `speech_failed`)
and the session listens on. After three failures in a row with no success between, it sends a
fatal `model_unavailable` and closes, rather than stay silent until it expires: create a new
session. A barge-in does not unload the speech model; the sentence it was making finishes unheard,
and the next answer waits for it.
