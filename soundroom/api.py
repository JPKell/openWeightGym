"""Audio JSON request bodies on the app API as Pydantic models (migration plan phase 7, step 2).

Each model names the fields one validator accepts. The validators still check their own bodies and refuse any
other field with their own message, so every answer is unchanged. Every field is `Any`, because each validator
checks its own values; a typed field here would refuse what is accepted today. Compute nodes check requests with
the same validators, so this module imports nothing but Pydantic. `turnstile/api_contract.py` reads these
field lists for the app-builder brief and the public OpenAPI document.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class Body(BaseModel):
    """A JSON object with only the fields its model names."""

    model_config = ConfigDict(extra="forbid")


def names(shape: type[Body]) -> set[str]:
    """The field names a body may set, as a client spells them (a field's alias where it has one)."""
    return {field.alias or name for name, field in shape.model_fields.items()}


class Generation(Body):
    """POST /v1/audio/generations: music or a sound."""

    model: Any = None
    prompt: Any = None
    lyrics: Any = None
    instrumental: Any = None
    duration: Any = None
    seed: Any = None
    n: Any = None
    mode: Any = None
    audio: Any = None
    repaint_start: Any = None
    repaint_end: Any = None
    options: Any = None
    loop: Any = None
    stream: Any = None
    user: Any = None


class Script(Body):
    """POST /v1/audio/generations with a `script`: several voiced lines."""

    model: Any = None
    script: Any = None
    seed: Any = None
    gap: Any = None
    options: Any = None
    stream: Any = None
    user: Any = None


class Speech(Body):
    """POST /v1/audio/speech: speech from text."""

    model: Any = None
    input: Any = None
    voice: Any = None
    voice_id: Any = None
    voice_audio: Any = None
    voice_text: Any = None
    instructions: Any = None
    response_format: Any = None
    speed: Any = None
    seed: Any = None
    options: Any = None
    stream_format: Any = None
    user: Any = None


class Transcription(Body):
    """POST /v1/audio/transcriptions, /translations and /diarizations: a recording to text (a multipart form or JSON)."""

    model: Any = None
    file: Any = None
    language: Any = None
    prompt: Any = None
    response_format: Any = None
    timestamp_granularities: Any = None
    temperature: Any = None
    user: Any = None


class TranscriptionJob(Body):
    """POST /v1/audio/transcriptions/jobs: a long recording transcribed in the background."""

    model: Any = None
    file: Any = None
    language: Any = None
    prompt: Any = None
    response_format: Any = None
    temperature: Any = None
    user: Any = None
    async_: Any = Field(None, alias="async")  # `async` is a Python keyword
    diarization_model: Any = None
    chunk_seconds: Any = None


class Voice(Body):
    """POST /v1/voices: save a voice from a reference recording."""

    name: Any = None
    description: Any = None
    reference_audio: Any = None
    asset: Any = None
    reference_text: Any = None
    transcription_model: Any = None
    model: Any = None
    consent: Any = None
    metadata: Any = None
