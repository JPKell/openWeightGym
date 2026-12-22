"""The voice service's request and answer shapes as Pydantic models (migration plan phase 7, step 2).

The models fix which fields exist and which are required; the handlers keep checking values as they always
have (session ids, modes, call options, voice samples), and a body that does not fit gets the same error
code as before. Answers allow extra fields.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError


class SessionRequest(BaseModel):
    """POST /voice/sessions: a session id and conversation mode, and optional choices."""

    model_config = ConfigDict(extra="allow")
    session_id: Any
    conversation_mode: Any
    profile: Any = "default"
    options: Any = None
    agent_model: Any = None
    voice: Any = None
    source: Any = "browser"
    max_wait: Any = 60


class PreviewRequest(BaseModel):
    """POST /voice/preview: up to 300 characters spoken by one configured speaker."""

    model_config = ConfigDict(extra="allow")
    text: Any = ""
    speaker: Any = None


class Answer(BaseModel):
    """Every answer may carry fields a newer service adds."""

    model_config = ConfigDict(extra="allow")


class Session(Answer):
    """A prepared session: what the gateway needs to open the stream."""

    session_id: str
    conversation_mode: str
    model: str
    token: str
    profile: str | None = None
    revision: Any = None


class Closed(Answer):
    """DELETE /voice/sessions/{sid}: always closed, whether or not the session existed."""

    closed: bool


def fits(model: type[BaseModel], values: Any) -> bool:
    """Whether the values have the model's shape (the handler answers as before when they do not)."""
    try:
        model.model_validate(values)
    except ValidationError:
        return False
    return True
