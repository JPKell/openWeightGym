"""Spotter's request and answer shapes as Pydantic models (migration plan phase 7, step 2).

Each model describes what the handler accepts today, no more strictly: numbers in a query are read with
Python's own `int()` and `float()` (Pydantic alone would refuse full-width digits and accept "1.0" as a whole
number), and a failure keeps Spotter's own 400 message, so callers see the same answers as before.
Answers allow extra fields: telemetry grows without a change here.
"""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import BaseModel, BeforeValidator, ConfigDict, StrictInt, ValidationError


def _python(kind: type) -> BeforeValidator:
    """Convert text the way the handlers always have, with the built-in `int` or `float`."""
    return BeforeValidator(lambda value: kind(value) if isinstance(value, str) else value)


Whole = Annotated[int, _python(int)]
Number = Annotated[float, _python(float)]


class Query(BaseModel):
    """A query string: unknown parameters are ignored, as Starlette's handlers did."""

    model_config = ConfigDict(extra="ignore")


class HistoryQuery(Query):
    """GET /spotter/history. `end` is now when absent or empty; the handler bounds all three."""

    end: Number | None = None
    seconds: Number = 3600
    points: Whole = 240


class JournalQuery(Query):
    """GET /spotter/services/{name}/journal: how many lines, and an optional stretch of time."""

    lines: Whole = 100
    since: Number | None = None
    until: Number | None = None


class PowerBody(BaseModel):
    """POST /spotter/power/{action}: a JSON object; only `force: true` changes anything."""

    model_config = ConfigDict(extra="allow")
    force: Any = None


class PrepareFile(BaseModel):
    """POST /spotter/files/prepare: one model file to receive into a configured place."""

    model_config = ConfigDict(extra="allow")
    place: str
    relative: str
    size: StrictInt
    sha256: str


class Answer(BaseModel):
    """Every answer may carry fields a newer Spotter adds."""

    model_config = ConfigDict(extra="allow")


class Upload(Answer):
    """Where to PUT the prepared file (201)."""

    upload: str


class Received(Answer):
    """The installed file (201)."""

    path: str
    size: int
    sha256: str


class Lines(Answer):
    """A service's or the kernel's journal lines, and the command that read them."""

    name: str
    lines: list[str]
    command: str


class Power(Answer):
    """What is on its way to the machine, or null."""

    pending: dict[str, Any] | None


def parsed(model: type[BaseModel], values: Any) -> BaseModel | None:
    """The values as `model`, or None when they do not fit (the handler then answers 400 as before)."""
    try:
        return model.model_validate(values)
    except ValidationError:
        return None


def missing(model: type[BaseModel], values: Any) -> bool:
    """Whether a required field is absent, or the body is not an object at all."""
    try:
        model.model_validate(values)
    except ValidationError as problem:
        return any(error["type"] in ("missing", "model_type") for error in problem.errors())
    return False


def invalid(model: type[BaseModel], values: Any) -> set[str]:
    """The fields of `values` that do not fit `model` (empty when it fits)."""
    try:
        model.model_validate(values)
    except ValidationError as problem:
        return {str(error["loc"][0]) if error["loc"] else "" for error in problem.errors()}
    return set()
