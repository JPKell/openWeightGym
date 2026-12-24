"""Images and video JSON request bodies on the app API as Pydantic models (migration plan phase 7, step 2).

Each model names the fields one validator accepts. The validators still check their own bodies and refuse any
other field with their own message, so every answer is unchanged. Every field is `Any`, because each validator
checks its own values; a typed field here would refuse what is accepted today. Compute nodes check requests with
the same validators, so this module imports nothing but Pydantic. `turnstile/api_contract.py` reads these
field lists for the app-builder brief and the public OpenAPI document.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict


class Body(BaseModel):
    """A JSON object with only the fields its model names."""

    model_config = ConfigDict(extra="forbid")


def names(shape: type[Body]) -> set[str]:
    """The field names a body may set, as a client spells them (a field's alias where it has one)."""
    return {field.alias or name for name, field in shape.model_fields.items()}


class Image(Body):
    """POST /v1/images/generations and /v1/images/edits: an image request (`checked_request`)."""

    model: Any = None
    prompt: Any = None
    negative_prompt: Any = None
    n: Any = None
    size: Any = None
    width: Any = None
    height: Any = None
    steps: Any = None
    seed: Any = None
    guidance: Any = None
    cfg_scale: Any = None
    sampler: Any = None
    scheduler: Any = None
    references: Any = None
    image: Any = None
    mask: Any = None
    strength: Any = None
    loras: Any = None
    upscale: Any = None
    stream: Any = None
    partial_images: Any = None
    response_format: Any = None
    output_format: Any = None
    user: Any = None
    quality: Any = None
    background: Any = None
    moderation: Any = None
    metadata: Any = None
    live_previews: Any = None
    reference_megapixels: Any = None
    detail_resize: Any = None
    advanced: Any = None
    upscale_with: Any = None
    control: Any = None


class WorkflowCall(Body):
    """POST /v1/images/generations with `model: workflow:<name>`: a saved workflow's caller fields."""

    model: Any = None
    prompt: Any = None
    negative_prompt: Any = None
    size: Any = None
    seed: Any = None
    n: Any = None
    image: Any = None
    workflow_inputs: Any = None
    stream: Any = None
    user: Any = None
    response_format: Any = None
    output_format: Any = None
    quality: Any = None
    background: Any = None
    moderation: Any = None


class Video(Body):
    """POST /v1/videos and /v1/videos/generations: a video request (`video.checked_request`)."""

    model: Any = None
    prompt: Any = None
    negative_prompt: Any = None
    size: Any = None
    width: Any = None
    height: Any = None
    seconds: Any = None
    fps: Any = None
    frames: Any = None
    seed: Any = None
    steps: Any = None
    guidance: Any = None
    sampler: Any = None
    scheduler: Any = None
    flow_shift: Any = None
    high_noise_steps: Any = None
    high_noise_guidance: Any = None
    moe_boundary: Any = None
    input_reference: Any = None
    init_image: Any = None
    end_image: Any = None
    reference_images: Any = None
    control_video: Any = None
    vace_strength: Any = None
    loras: Any = None
    soundtrack: Any = None
    vae_tiling: Any = None
    temporal_tiling: Any = None
    hires: Any = None
    output_format: Any = None
    metadata: Any = None
    stream: Any = None
    live_previews: Any = None


class VideoPoster(Body):
    """POST /v1/videos/{id}/poster: a poster image for a finished video; the one field is required."""

    b64_json: Any = None
