# syntax=docker/dockerfile:1.12
# The control node's image (galaxy-standards docs/docker.md; phase 9 of the migration plan).
# One image runs Weight Room, Turnstile, ToolLocker and the voice gateway (compose.yaml).
# Compute nodes do not use it: they run as systemd services next to the GPUs (ADR 0002).
#
# ROOT is where the code lives inside the image. compose.yaml mounts the installation's data,
# settings and keys at ROOT/data, ROOT/settings and ROOT/keys, so every path a settings file names
# (stores, keys, tool folders, ROOT/.venv/bin/python in a tool server's command) means the same
# inside the container as on the host, and going back to the systemd units needs no edit.
ARG ROOT=/srv/openweightgym

# ---- 1. Python dependencies, locked ----
FROM python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS deps
ARG ROOT
COPY --from=ghcr.io/astral-sh/uv:0.13.0@sha256:cdc6093146eb3ff6a40107b38f008b789e050e77ad87865e381d9917da55a168 /uv /bin/uv
# git: the suite's shared packages come from git tags (public; no token).
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=${ROOT}/.venv UV_PYTHON_DOWNLOADS=never
WORKDIR ${ROOT}
COPY pyproject.toml uv.lock ./
# The front's extras: what owg update installs for weightroom, turnstile and the voice gateway.
ENV EXTRAS="--extra benchmarks --extra knowledge --extra postgresql --extra voice-gateway"
RUN uv sync --frozen --no-dev --no-install-project ${EXTRAS}
COPY . .
# Editable, as in an installed checkout: the programs read docs/, settings/defaults/ and their
# pages beside the code.
RUN uv sync --frozen --no-dev ${EXTRAS} \
    && .venv/bin/python scripts/package-voice-desktop.py weightroom/static/LoadCoach-Voice.zip \
    && .venv/bin/python -m compileall -q engines mirrorwall soundroom db loadcoach toollocker spotter weightroom turnstile voice

# ---- 2. Runtime: no compilers, curl or package managers ----
FROM python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
ARG ROOT
ARG APP_VERSION=0.0.0
LABEL org.opencontainers.image.source="https://github.com/JPKell/openWeightGym" \
      org.opencontainers.image.version="${APP_VERSION}" \
      suite.standards="0.1.10"
# ffmpeg: video frames and long audio on the control node (mirrorwall/video_media.py, soundroom/longform.py).
# git: ToolLocker's code tool reads the history of the repositories it is given (an exception to
# the template's "no git", recorded in docs/migration/phase9-runbook.md).
# pip is removed: nothing installs at run time.
RUN apt-get update && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg git \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/python3.13/site-packages/pip /usr/local/lib/python3.13/site-packages/pip-*.dist-info \
              /usr/local/bin/pip /usr/local/bin/pip3 /usr/local/bin/pip3.13 \
    && groupadd -g 10001 app && useradd -u 10001 -g app -M -s /usr/sbin/nologin app
COPY --from=deps ${ROOT} ${ROOT}
ENV PATH=${ROOT}/.venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 APP_VERSION=${APP_VERSION} OWG_ROOT=${ROOT}
WORKDIR ${ROOT}
USER 10001:10001
# Weight Room's port; compose.yaml gives each service its own check.
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8440/health', timeout=2).status == 200 else 1)"]
CMD ["weightroom", "--config", "settings/weightroom.toml"]
