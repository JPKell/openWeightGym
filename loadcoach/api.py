"""LoadCoach's JSON request bodies as Pydantic models (migration plan phase 7, step 2).

Each model names the fields a handler accepts and refuses any other, exactly as `read_json` did with its
set of names: `{"may set [...], nothing else"}` with a 400. Every field is `Any`, because each handler checks
its own values and answers with its own 400 message; a typed field here would refuse what is accepted today.
The models describe the bodies in LoadCoach's OpenAPI document and keep the field lists in one place.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict


class Body(BaseModel):
    """A JSON object with only the fields its model names."""

    model_config = ConfigDict(extra="forbid")


def names(shape: set[str] | type[Body]) -> set[str]:
    """The field names a body may set: a model's fields, or a set given as it is (a program's own settings)."""
    return set(shape) if isinstance(shape, set) else set(shape.model_fields)


class Hold(Body):
    """POST /loadcoach/hold: keep one model loaded for `seconds`."""

    model: Any = None
    seconds: Any = None


class HoldSet(Body):
    """POST /loadcoach/holds: keep several models loaded together."""

    models: Any = None
    seconds: Any = None


class HoldRenew(Body):
    """POST /loadcoach/holds/{identifier}: renew a hold for `seconds`."""

    seconds: Any = None


class ModelLock(Body):
    """POST /loadcoach/model-lock: lock or unlock a model by name."""

    name: Any = None
    on: Any = None


class Drain(Body):
    """POST /loadcoach/drain: stop taking new requests, and why."""

    on: Any = None
    why: Any = None


class Lock(Body):
    """POST /loadcoach/lock: hold the machine for `seconds`, unloading and refusing as asked."""

    seconds: Any = None
    unload: Any = None
    refuse: Any = None


class StopUnlogged(Body):
    """POST /loadcoach/stop-unlogged: stop a request that has no log entry, by its handle."""

    handle: Any = None


class FileMove(Body):
    """POST /loadcoach/files/move: move a model file to another place."""

    path: Any = None
    to: Any = None


class FileCopy(Body):
    """POST /loadcoach/files/copy: copy a model file, optionally under another relative name."""

    path: Any = None
    to: Any = None
    relative: Any = None


class FileCopyMounted(Body):
    """POST /loadcoach/files/copy-mounted: copy a file from a mounted share."""

    relative: Any = None
    size: Any = None
    to: Any = None
    target: Any = None


class FileDelete(Body):
    """POST /loadcoach/files/delete: delete a model file the library tracks."""

    path: Any = None
    name: Any = None


class DownloadCredential(Body):
    """POST /loadcoach/download-credentials: save or remove a provider credential."""

    kind: Any = None
    operation: Any = None
    credential: Any = None


class ImageCheck(Body):
    """POST /loadcoach/images/check: check an image model's settings."""

    settings: Any = None


class DownloadStart(Body):
    """POST /loadcoach/downloads: download files of a repository into a place."""

    repository: Any = None
    files: Any = None
    place: Any = None


class DownloadPath(Body):
    """POST /loadcoach/downloads/stop and /discard: the download's path."""

    path: Any = None


class ClassifierTools(Body):
    """POST /loadcoach/classifier-tools: no fields."""


class ClassifierConversion(Body):
    """POST /loadcoach/classifier-conversions: the model file to convert."""

    path: Any = None


class VideoConversion(Body):
    """POST /loadcoach/video-conversions: the file to convert and the room it may use."""

    path: Any = None
    ram_mib: Any = None
    disk_mib: Any = None


class ModelSettings(Body):
    """POST /loadcoach/models/{name}: a model's whole configuration."""

    engine: Any = None
    flags: Any = None
    strata: Any = None
    sdcpp: Any = None
    audiocpp: Any = None
    whispercpp: Any = None
    gpus: Any = None
    alone: Any = None
    allow_split: Any = None
    adapters: Any = None
    min_context: Any = None
    host_ram_mib: Any = None
    order: Any = None


class ModelSetup(Body):
    """POST /loadcoach/model-setup: one step of the model setup page."""

    name: Any = None
    action: Any = None
    configuration: Any = None
    preset: Any = None
    undo: Any = None
    token: Any = None
    acknowledge: Any = None
    replace: Any = None


class Loadout(Body):
    """POST /loadcoach/loadouts: save, apply or undo a named set of models."""

    action: Any = None
    name: Any = None
    models: Any = None
    version: Any = None
    token: Any = None
    acknowledge: Any = None
    undo: Any = None
    lease: Any = None


class MeasureAll(Body):
    """POST /loadcoach/model-measure-all: turn measuring on or off, for some models or all."""

    on: Any = None
    names: Any = None


class ModelName(Body):
    """POST /loadcoach/model-forget-measure: the model whose measurements are forgotten."""

    name: Any = None


class ModelRename(Body):
    """POST /loadcoach/model-rename: a model's name and its new one."""

    name: Any = None
    to: Any = None


class UserRename(Body):
    """POST /loadcoach/users/{name}/rename: the account's new name."""

    name: Any = None


class MachineKey(Body):
    """POST /loadcoach/machine-key: the sealed machine key and its salt."""

    sealed: Any = None
    salt: Any = None


class SettingsSeen(Body):
    """POST /loadcoach/settings/{program}/seen: what the program was told, refused and started with."""

    told: Any = None
    refused: Any = None
    started: Any = None


class BackupCreate(Body):
    """POST /loadcoach/backups: a backup's id and how long it is kept."""

    id: Any = None
    retention: Any = None


class ScheduleRegister(Body):
    """POST /loadcoach/schedules: a schedule's id, token and specification."""

    id: Any = None
    token: Any = None
    spec: Any = None


class ScheduleEdit(Body):
    """POST /loadcoach/schedules/{identifier}/edit: a changed token, specification or state."""

    token: Any = None
    spec: Any = None
    enabled: Any = None


class ScheduleControl(Body):
    """POST /loadcoach/schedules/{identifier}: turn a schedule on or off."""

    enabled: Any = None


class ScheduleDispatch(Body):
    """POST /loadcoach/schedules/{identifier}/dispatch: when it was due, and the task's token."""

    due_at: Any = None
    task_token: Any = None


class AudioPackage(Body):
    """POST /loadcoach/audio/packages: install or remove one package."""

    action: Any = None
    family: Any = None
    package: Any = None


# ---- /v1 bodies read inside the `/v1/{path:path}` route, on compute nodes and the control node alike ----------


class Rerank(Body):
    """POST /v1/rerank: rank documents against a query (`loadcoach/rerank.py`)."""

    model: Any = None
    query: Any = None
    documents: Any = None
    top_n: Any = None
    return_documents: Any = None


class Classifier(Body):
    """POST /v1/classifier and /v1/systemone: typed questions about a conversation (`loadcoach/classifier.py`)."""

    model: Any = None
    state: Any = None
    messages: Any = None
    questions: Any = None
    files: Any = None
    images: Any = None
    node: Any = None


# The models above that describe no route of their own: they are read inside `/v1/{path:path}`.
V1 = (Rerank, Classifier)
