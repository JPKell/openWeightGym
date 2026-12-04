"""Built-in llama.cpp settings for model architectures that need them to load at all.

A family is recognised by the GGUF's own `general.architecture`, never by a catalogue name, so
every quant and fine-tune of it is covered from the moment it is added. Its launch flags apply
beneath the model's own flags: a model that sets one itself keeps its value. Its presets are
offered beside the shared presets and fill in flags the owner can still review before saving.

Qwen4 (`qwen4exp`, also Qwen3.8-Flash-Next) carries a per-layer n-gram embedding table of
roughly 11–100 GB. Left to llama.cpp's defaults with `--gpu-layers all`, it is allocated on the
first card and every load fails out of memory. Kept on the processor and read lazily from the
memory-mapped file, it needs neither VRAM nor resident RAM. Qwen4-35B-A3B needs llama.cpp
v1.1.1 (build 12977) or newer; Flash-Next loads on builds from 2026-08-27 onwards.
"""

from __future__ import annotations

import os
from functools import lru_cache

PLE_TENSOR = "per_layer_token_embd"
PLE_ON_PROCESSOR = f"{PLE_TENSOR}=CPU"

QWEN_THINKING = {"reasoning": "on", "temp": 1.0, "top-p": 0.95, "top-k": 20, "min-p": 0.0, "presence-penalty": 0.0}
QWEN_INSTANT = {"reasoning": "off", "temp": 0.7, "top-p": 0.8, "top-k": 20, "min-p": 0.0, "presence-penalty": 1.5}

FAMILIES = {
    "qwen4exp": {
        "label": "Qwen4 architecture",
        "flags": {"lazy-mode": "on"},
        "override-tensor": PLE_ON_PROCESSOR,
        "why": ("Keeps the per-layer n-gram embedding table on the processor and reads its rows from the "
                "file on demand, so it uses neither graphics memory nor resident RAM. Without it the "
                "table is placed on the first card and the model cannot load."),
        "presets": [
            {"name": "Qwen · Thinking", "flags": QWEN_THINKING,
             "why": "Qwen's recommended sampling with reasoning on (temperature 1.0, top-p 0.95, top-k 20)."},
            {"name": "Qwen · Instant", "flags": QWEN_INSTANT,
             "why": "Reasoning off, with Qwen's non-thinking sampling (temperature 0.7, top-p 0.8, presence penalty 1.5)."},
            {"name": "Qwen · Faster decoding (MTP)", "flags": {"spec-type": "draft-mtp", "spec-draft-n-max": 2},
             "needs": "nextn_predict_layers",
             "why": "Drafts two tokens with the file's built-in multi-token prediction head: about 1.3× faster replies."},
        ],
    },
}


@lru_cache(maxsize=256)
def _architecture(path: str, stamp: tuple) -> tuple[str, int]:
    """The file's architecture and MTP layer count; a changed file expires the entry."""
    from loadcoach.gguf import read_metadata
    try:
        metadata = read_metadata(path)
    except (OSError, ValueError):
        return "", 0
    build = metadata.get("general.architecture") or ""
    layers = metadata.get(f"{build}.nextn_predict_layers")
    return build, layers if type(layers) is int else 0


def described(settings: dict | None) -> tuple[str, int]:
    """Architecture of a llama.cpp model's file, or empty where the file is not on this node."""
    if not settings or settings.get("engine", "llama_cpp") != "llama_cpp":
        return "", 0
    path = settings.get("flags", {}).get("model")
    if not isinstance(path, str):
        return "", 0
    try:
        stat = os.stat(path)
    except OSError:
        return "", 0
    return _architecture(path, (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns))


def family_of(settings: dict | None) -> tuple[str, dict | None]:
    """The architecture id and built-in family profile of a model, if it has one."""
    build, _ = described(settings)
    return build, FAMILIES.get(build)


def with_override(value, entry: str, tensor: str):
    """Put a tensor placement first unless the owner's override already places that tensor."""
    values = value if isinstance(value, list) else [] if value in (None, "", False) else [value]
    if any(tensor in str(item) for item in values):
        return value
    return [entry, *values] if values else entry


def launch_flags(settings: dict, flags: dict) -> dict:
    """Add a family's required flags under the model's own; an explicit null still removes one."""
    _, family = family_of(settings)
    if not family:
        return flags
    stored = settings.get("flags", {})
    result = dict(flags)
    for key, value in family["flags"].items():
        if key not in stored:
            result[key] = value
    if "override-tensor" not in stored or stored["override-tensor"] is not None:
        result["override-tensor"] = with_override(result.get("override-tensor"), family["override-tensor"], PLE_TENSOR)
    return result


def summary(settings: dict | None) -> dict | None:
    """What the model page shows: the family, the flags it adds, and why."""
    build, family = family_of(settings)
    if not family:
        return None
    applied = launch_flags(settings, {k: v for k, v in settings.get("flags", {}).items() if v is not None})
    added = {key: value for key, value in applied.items() if settings["flags"].get(key) != value}
    return {"architecture": build, "label": family["label"], "flags": added, "why": family["why"]}


def presets(settings: dict | None) -> list[dict]:
    """The family's built-in presets this file can use, each as flags to lay over the model's."""
    build, layers = described(settings)
    family = FAMILIES.get(build)
    if not family:
        return []
    return [preset for preset in family["presets"] if preset.get("needs") != "nextn_predict_layers" or layers > 0]
