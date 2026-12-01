"""Long transcriptions as background jobs on the control node: chunked with overlap, merged, optionally with speakers.

A recording of any length up to `MOST_SECONDS` is decoded once to 16 kHz mono PCM, cut into
chunks that overlap by `OVERLAP` seconds, and each chunk is sent through the model API as an
ordinary transcription (and diarization) request with the caller's own key, so permissions,
allowances, scheduling and logging apply to every chunk. Words from the overlap are taken from
whichever chunk saw them furthest from its edge. Speaker labels are per chunk in the native
models; they are linked across chunks by how their turns agree inside each overlap.

Jobs are held in memory: a restart of the control node ends unfinished ones.
"""
import asyncio
import base64
import io
import json
import re
import secrets
import time
import wave

RATE = 16000
MOST_SECONDS = 4 * 3600
OVERLAP = 4.0
CHUNK_SECONDS = 120
KEEP_SECONDS = 24 * 3600
UNFINISHED_PER_OWNER = 4
KEPT_PER_OWNER = 50
RUNNING_AT_ONCE = 2
FORMATS = ("json", "text", "srt", "vtt", "verbose_json")
JOB_FIELDS = {"model", "file", "language", "prompt", "response_format", "temperature", "user",
              "async", "diarization_model", "chunk_seconds"}


async def decoded(content):
    """Any ffmpeg-readable recording as 16 kHz mono 16-bit PCM."""
    process = await asyncio.create_subprocess_exec(
        "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-i", "pipe:0", "-map_metadata", "-1",
        "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-t", str(MOST_SECONDS + 1), "pipe:1",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    pcm, log = await process.communicate(content)
    if process.returncode or not pcm:
        raise ValueError("The recording could not be decoded: " + (log.decode(errors="replace").strip().splitlines() or ["no audio"])[-1][:300])
    if len(pcm) / 2 / RATE > MOST_SECONDS:
        raise ValueError(f"A recording is up to {MOST_SECONDS // 3600} hours long.")
    return pcm


def wav_of(pcm):
    """16 kHz mono PCM as a WAV file."""
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(RATE)
        file.writeframes(pcm)
    return out.getvalue()


def chunks(seconds, length=CHUNK_SECONDS, overlap=OVERLAP):
    """(start, end) of each chunk: `length` long, each starting `overlap` before the last ended."""
    if seconds <= length:
        return [(0.0, seconds)]
    found, start = [], 0.0
    while True:
        end = min(seconds, start + length)
        found.append((round(start, 3), round(end, 3)))
        if end >= seconds:
            return found
        start = end - overlap


def cuts(spans):
    """Where each chunk's words begin to count: the middle of its overlap with the one before."""
    return [0.0] + [round((spans[index - 1][1] + spans[index][0]) / 2, 3) for index in range(1, len(spans))] + [float("inf")]


def parsed_srt(text):
    """Segments from SRT, for engines that give segment timings only as subtitles."""
    found = []
    for block in re.split(r"\n\s*\n", text.strip()):
        lines = block.strip().splitlines()
        stamp = next((line for line in lines if "-->" in line), None)
        if not stamp:
            continue
        start, end = (seconds_of(part.strip()) for part in stamp.split("-->"))
        words = " ".join(line for line in lines[lines.index(stamp) + 1:]).strip()
        if words:
            found.append({"start": start, "end": end, "text": words})
    return found


def seconds_of(stamp):
    """Seconds in an SRT or VTT time stamp."""
    parts = stamp.replace(",", ".").split(":")
    return round(sum(float(part) * 60 ** index for index, part in enumerate(reversed(parts))), 3)


def link_speakers(previous_turns, turns, overlap, names, history=()):
    """Map one chunk's speaker labels to the recording's, by how much they speak together in the overlap.

    `previous_turns` are already in the recording's labels. Each chunk label takes the recording
    label it overlaps most (at least half a second), one-to-one. A label that does not speak in
    the overlap takes, by elimination, a known speaker this chunk has not matched, the most
    recently heard first (`history` holds the recording's turns so far); only when none is left
    does it become a new speaker.
    """
    start, end = overlap
    together = {}
    for mine in turns:
        for theirs in previous_turns:
            shared = min(mine["end"], theirs["end"], end) - max(mine["start"], theirs["start"], start)
            if shared > 0:
                key = (mine["speaker"], theirs["speaker"])
                together[key] = together.get(key, 0) + shared
    mapping, taken = {}, set()
    for (mine, theirs), shared in sorted(together.items(), key=lambda item: -item[1]):
        if shared >= 0.5 and mine not in mapping and theirs not in taken:
            mapping[mine] = theirs
            taken.add(theirs)
    last = {}
    for turn in history:
        last[turn["speaker"]] = max(last.get(turn["speaker"], 0), turn["end"])
    free = sorted((name for name in names if name not in taken), key=lambda name: -last.get(name, 0))
    for turn in turns:
        if turn["speaker"] not in mapping:
            if free:
                mapping[turn["speaker"]] = free.pop(0)
            else:
                mapping[turn["speaker"]] = f"SPEAKER_{len(names):02d}"
                names.append(mapping[turn["speaker"]])
    return mapping


def speaker_at(turns, start, end):
    """The speaker who talks most between start and end, or the nearest one for a point."""
    best, most = None, 0.0
    for turn in turns:
        shared = min(end, turn["end"]) - max(start, turn["start"])
        if shared > most:
            best, most = turn["speaker"], shared
    if best is None:
        middle = (start + end) / 2
        near = min(turns, key=lambda turn: min(abs(turn["start"] - middle), abs(turn["end"] - middle)), default=None)
        best = near["speaker"] if near and min(abs(near["start"] - middle), abs(near["end"] - middle)) < 1 else None
    return best


def segments_of(words):
    """Caption segments from timed words: at sentence ends, pauses, speaker changes or every 15 seconds."""
    found, current = [], []
    for word in words:
        if current and (word["start"] - current[-1]["end"] > .8 or word["end"] - current[0]["start"] > 15
                        or word.get("speaker") != current[-1].get("speaker")):
            found.append(current)
            current = []
        current.append(word)
        if word["word"].rstrip().endswith((".", "?", "!")):
            found.append(current)
            current = []
    if current:
        found.append(current)
    return [{"start": part[0]["start"], "end": part[-1]["end"], "text": " ".join(one["word"].strip() for one in part),
             **({"speaker": part[0]["speaker"]} if part[0].get("speaker") else {})} for part in found]


def merged(pieces, spans, turns=None):
    """One recording's transcript from its chunks' (already offset) words and segments."""
    edges = cuts(spans)
    words, parts = [], []
    for index, piece in enumerate(pieces):
        low, high = edges[index], edges[index + 1]
        words += [one for one in piece.get("words", []) if low <= (one["start"] + one["end"]) / 2 < high]
        parts += [one for one in piece.get("segments", []) if low <= (one["start"] + one["end"]) / 2 < high]
    if turns:
        for one in words + parts:
            if speaker := speaker_at(turns, one["start"], one["end"]):
                one["speaker"] = speaker
    if words:
        parts = segments_of(words)
    parts = [{"id": index, **part} for index, part in enumerate(parts)]
    text = " ".join(part["text"].strip() for part in parts if part["text"].strip())
    return {"text": text, "words": words, "segments": parts}


def stamp(seconds, separator):
    """A subtitle time stamp."""
    hours, rest = divmod(seconds, 3600)
    minutes, rest = divmod(rest, 60)
    milliseconds = int(round(rest % 1 * 1000))
    whole = int(rest)
    if milliseconds == 1000:
        whole, milliseconds = whole + 1, 0
    return f"{int(hours):02d}:{int(minutes):02d}:{whole:02d}{separator}{milliseconds:03d}"


def exported(result, form):
    """(body, media type) of a finished transcript in one of the OpenAI response formats."""
    if form == "text":
        return result["text"], "text/plain; charset=utf-8"
    if form == "json":
        return json.dumps({"text": result["text"]}), "application/json"
    if form == "verbose_json":
        return json.dumps(result), "application/json"
    separator = "," if form == "srt" else "."
    blocks = []
    for number, part in enumerate(result["segments"], 1):
        words = part["text"]
        if part.get("speaker"):
            words = f"{part['speaker']}: {words}" if form == "srt" else f"<v {part['speaker']}>{words}"
        blocks.append((f"{number}\n" if form == "srt" else "") + f"{stamp(part['start'], separator)} --> {stamp(part['end'], separator)}\n{words}")
    body = ("WEBVTT\n\n" if form == "vtt" else "") + "\n\n".join(blocks) + "\n"
    return body, "text/vtt; charset=utf-8" if form == "vtt" else "application/x-subrip"


class Jobs:
    """The control node's transcription jobs. `ask(user, path, body)` sends one request through the model API as that user."""

    def __init__(self, ask, catalogue, log=None):
        """Hold no jobs yet; `catalogue(user)` lists the audio models that caller may use."""
        self.ask, self.catalogue, self.log = ask, catalogue, log
        self.jobs: dict[str, dict] = {}
        self.running = asyncio.Semaphore(RUNNING_AT_ONCE)

    def expire(self):
        """Forget finished jobs older than a day."""
        now = time.time()
        for identity, job in list(self.jobs.items()):
            if job["finished_at"] and now - job["finished_at"] > KEEP_SECONDS:
                del self.jobs[identity]

    def mine(self, user):
        """This caller's jobs, newest first."""
        self.expire()
        return sorted((job for job in self.jobs.values() if job["owner"] == user.identity), key=lambda job: -job["created_at"])

    def view(self, job, result=False):
        """A job as its owner sees it; the transcript only on request."""
        shown = {key: job[key] for key in ("id", "object", "status", "model", "diarization_model", "response_format",
                                            "created_at", "started_at", "finished_at", "duration", "error")}
        shown["progress"] = {"chunks": job["chunks"], "chunks_done": job["chunks_done"], "seconds_done": round(job["seconds_done"], 1),
                             "fraction": round(job["chunks_done"] / job["chunks"], 3) if job["chunks"] else 0.0}
        if result and job["result"] is not None:
            shown["result"] = job["result"]
        return shown

    async def create(self, user, asked, quiet=False):
        """Check a job request, decode its recording and start it; returns the job's view."""
        if unknown := asked.keys() - JOB_FIELDS:
            raise ValueError("Unknown transcription job field(s): " + ", ".join(sorted(unknown)) + ".")
        form = asked.get("response_format", "verbose_json")
        if form not in FORMATS:
            raise ValueError("response_format is one of " + ", ".join(FORMATS) + ".")
        length = asked.get("chunk_seconds", CHUNK_SECONDS)
        if type(length) not in (int, float) or not 30 <= length <= 600:
            raise ValueError("chunk_seconds is 30–600.")
        for key in ("language", "prompt"):
            if not isinstance(asked.get(key, ""), str) or len(asked.get(key, "")) > 1000:
                raise ValueError(f"{key} must be text.")
        listed = {one["id"]: one for one in await self.catalogue(user)}
        chosen = listed.get(asked.get("model"))
        if not chosen or chosen.get("capabilities", {}).get("audio") != "transcription":
            raise LookupError("There is no transcription model of that name you may use.")
        speakers = asked.get("diarization_model")
        if speakers is not None and (not isinstance(speakers, str) or listed.get(speakers, {}).get("capabilities", {}).get("audio") != "diarization"):
            raise LookupError("There is no diarization model of that name you may use.")
        if sum(1 for job in self.mine(user) if not job["finished_at"]) >= UNFINISHED_PER_OWNER:
            raise PermissionError(f"You already have {UNFINISHED_PER_OWNER} unfinished transcription jobs; wait for one or cancel it.")
        if len(self.mine(user)) >= KEPT_PER_OWNER:
            raise PermissionError(f"You already keep {KEPT_PER_OWNER} transcription jobs; delete some first.")
        if not isinstance(asked.get("file"), str) or not asked["file"]:
            raise ValueError("Send the recording as file.")
        try:
            content = base64.b64decode(asked["file"].partition(",")[2] if asked["file"].startswith("data:") else asked["file"], validate=True)
        except ValueError:
            raise ValueError("file must be base64 audio.") from None
        pcm = await decoded(content)
        seconds = len(pcm) / 2 / RATE
        identity = "trjob_" + secrets.token_hex(12)
        spans = chunks(seconds, length)
        job = {"id": identity, "object": "transcription.job", "status": "queued", "owner": user.identity, "user": user.name,
               "model": chosen["id"], "diarization_model": speakers, "response_format": form, "created_at": int(time.time()),
               "started_at": None, "finished_at": None, "duration": round(seconds, 3), "error": None, "chunks": len(spans),
               "chunks_done": 0, "seconds_done": 0.0, "result": None, "quiet": quiet,
               "native_format": "srt" if chosen.get("engine_id") == "whispercpp" else "verbose_json",
               "language": asked.get("language", ""), "prompt": asked.get("prompt", ""), "temperature": asked.get("temperature")}
        self.jobs[identity] = job
        job["task"] = asyncio.create_task(self.run(job, user, pcm, spans))
        if self.log and not quiet:
            self.log.add("soundroom", "transcription-job", user.name, model=chosen["id"], job=identity, seconds=round(seconds))
        return self.view(job)

    async def run(self, job, user, pcm, spans):
        """Transcribe (and diarize) each chunk in order, then merge."""
        try:
            async with self.running:
                if job["status"] == "cancelled":
                    return
                job["status"], job["started_at"] = "in_progress", int(time.time())
                pieces, turns, names, previous = [], [], [], []
                for index, (start, end) in enumerate(spans):
                    audio = base64.b64encode(wav_of(pcm[int(start * RATE) * 2:int(end * RATE) * 2])).decode()
                    sent = {"model": job["model"], "file": audio, "response_format": job["native_format"]}
                    for key in ("language", "prompt", "temperature"):
                        if job[key] not in ("", None):
                            sent[key] = job[key]
                    pieces.append(self.offset(await self.ask(user, "/v1/audio/transcriptions", sent, job["quiet"]), job["native_format"], start))
                    if job["diarization_model"]:
                        told = await self.ask(user, "/v1/audio/diarizations", {"model": job["diarization_model"], "file": audio}, job["quiet"])
                        local = [{"speaker": str(turn.get("speaker")), "start": round(turn["start"] + start, 3), "end": round(turn["end"] + start, 3)}
                                 for turn in told.get("speaker_turns", []) if "start" in turn and "end" in turn]
                        overlap = (start, spans[index - 1][1]) if index else (0.0, 0.0)
                        mapping = link_speakers(previous, local, overlap, names, turns)
                        local = [{**turn, "speaker": mapping[turn["speaker"]]} for turn in local]
                        cut = cuts(spans)[index]
                        turns = ([{**turn, "end": min(turn["end"], cut)} for turn in turns if turn["start"] < cut] +
                                 [{**turn, "start": max(turn["start"], cut)} for turn in local if turn["end"] > cut])
                        previous = local
                    job["chunks_done"], job["seconds_done"] = index + 1, end
                result = merged(pieces, spans, turns if job["diarization_model"] else None)
                result = {"task": "transcribe", "language": job["language"] or next((one.get("language") for one in pieces if one.get("language")), ""),
                          "duration": job["duration"], **result}
                if job["diarization_model"]:
                    result["speaker_turns"] = sorted(turns, key=lambda turn: turn["start"])
                    talk = {}
                    for turn in result["speaker_turns"]:
                        talk[turn["speaker"]] = talk.get(turn["speaker"], 0) + turn["end"] - turn["start"]
                    result["speakers"] = [{"speaker": name, "seconds": round(talk.get(name, 0), 1)} for name in names]
                job["result"], job["status"] = result, "completed"
        except asyncio.CancelledError:
            job["status"] = "cancelled"
        except Exception as problem:  # one chunk failing ends the job with its reason
            job["status"], job["error"] = "failed", {"message": str(problem)[:500]}
        finally:
            job["finished_at"] = int(time.time())
            job.pop("task", None)

    @staticmethod
    def offset(answer, form, start):
        """A chunk's answer with its times moved to the recording's clock."""
        if form == "srt":
            parts = parsed_srt(answer.get("text", "") if isinstance(answer, dict) else answer)
            return {"segments": [{**part, "start": round(part["start"] + start, 3), "end": round(part["end"] + start, 3)} for part in parts]}
        words = [{"word": one["word"], "start": round(one["start"] + start, 3), "end": round(one["end"] + start, 3)}
                 for one in answer.get("words", []) or [] if "start" in one and "end" in one]
        parts = [{"start": round(one["start"] + start, 3), "end": round(one["end"] + start, 3), "text": one.get("text", "").strip()}
                 for one in answer.get("segments", []) or [] if "start" in one and "end" in one]
        if not words and not parts and answer.get("text"):
            parts = [{"start": start, "end": start, "text": answer["text"].strip()}]
        return {"words": words, "segments": parts, "language": answer.get("language", "")}

    def cancel(self, user, identity):
        """Stop one of the caller's unfinished jobs."""
        job = self.jobs.get(identity)
        if not job or job["owner"] != user.identity:
            return None
        if not job["finished_at"]:
            job["status"] = "cancelled"
            if job.get("task"):
                job["task"].cancel()
        return job

    def delete(self, user, identity):
        """Forget one of the caller's jobs, stopping it first."""
        job = self.cancel(user, identity)
        if job:
            self.jobs.pop(identity, None)
        return job
