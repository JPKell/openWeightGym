# syntax=docker/dockerfile:1.12
# The control node's image (galaxy-standards docs/docker.md; phase 9 of the migration plan).
# One image runs Weight Room, Turnstile, ToolLocker and the voice gateway (compose.yaml).
# Compute nodes do not use it: they run as systemd services next to the GPUs (ADR 0002).
#
# ROOT is where the code lives inside the image (owner's decision 2026-12-22: the suite's paths, not
# the checkout's). compose.yaml mounts /srv/suite/openweightgym/{data,settings,keys} at ROOT/data,
# ROOT/settings and ROOT/keys, so the relative paths in the settings files hold; the switchover
# rewrites the absolute ones (docs/migration/phase9-runbook.md).
ARG ROOT=/app

# ---- 1. The console's React app (phase 11): Node is build-only (decision 25) ----
FROM node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS web
WORKDIR /web
COPY web/package.json web/package-lock.json web/.npmrc ./
# The @jpkell packages come from GitHub's npm registry; the token is a build secret, never in a layer.
RUN --mount=type=secret,id=npm_token,env=NODE_AUTH_TOKEN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- 2. Python dependencies, locked ----
FROM python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS deps
ARG ROOT
COPY --from=ghcr.io/astral-sh/uv:0.13.0@sha256:cdc6093146eb3ff6a40107b38f008b789e050e77ad87865e381d9917da55a168 /uv /bin/uv
# git: the suite's shared packages come from git tags (public; no token).
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=${ROOT}/.venv UV_PYTHON_DOWNLOADS=never
WORKDIR ${ROOT}
COPY pyproject.toml uv.lock ./
# The front's extras: what owg update installs for weightroom, turnstile and the voice gateway.
ENV EXTRAS="--extra benchmarks --extra console --extra events --extra knowledge --extra postgresql --extra voice-gateway"
RUN uv sync --frozen --no-dev --no-install-project ${EXTRAS}
COPY . .
# The built console, where weightroom/web_console.py looks for it (web/dist is never sent from a checkout).
COPY --from=web /web/dist web/dist
# Editable, as in an installed checkout: the programs read docs/, settings/defaults/ and their
# pages beside the code.
RUN uv sync --frozen --no-dev ${EXTRAS} \
    && .venv/bin/python -m compileall -q engines mirrorwall soundroom db loadcoach toollocker spotter weightroom turnstile voice

# ---- 3. Runtime: no compilers, curl or package managers ----
FROM python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
ARG ROOT
ARG APP_VERSION=0.0.0
# The commit and nearest tag this image is built from. The runtime has no git, so the Components page
# and the voice gateway's status read these instead (loadcoach/component_versions.py).
ARG OWG_COMMIT=""
ARG OWG_TAG=""
LABEL org.opencontainers.image.source="https://github.com/JPKell/openWeightGym" \
      org.opencontainers.image.version="${APP_VERSION}" \
      suite.standards="0.1.17"
# ffmpeg: video frames and long audio on the control node (mirrorwall/video_media.py, soundroom/longform.py).
# postgresql-client-18: pg_dump and pg_restore for the stores on the suite's Postgres (OWG's own
# verified backups, db/recovery.py). They must match the server's major version, 18; Debian ships 17,
# so they come from apt.postgresql.org (suite DOCKER-008, as templates/app/Dockerfile).
# age: encrypts and trial-decrypts those backups (loadcoach/backup_crypto.py); without it none is made.
# No git: only the build stage fetches with it. pip is removed: nothing installs at run time.
RUN apt-get update && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends age ca-certificates ffmpeg postgresql-common \
    && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && apt-get purge -y --auto-remove postgresql-common ssl-cert \
    && rm -rf /var/lib/apt/lists/* /etc/ssl/private/ssl-cert-snakeoil.key /etc/ssl/certs/ssl-cert-snakeoil.pem \
    && rm -rf /usr/local/lib/python3.13/site-packages/pip /usr/local/lib/python3.13/site-packages/pip-*.dist-info \
              /usr/local/bin/pip /usr/local/bin/pip3 /usr/local/bin/pip3.13 \
    && groupadd -g 10001 app && useradd -u 10001 -g app -M -s /usr/sbin/nologin app
COPY --from=deps ${ROOT} ${ROOT}
COPY standards.lock /srv/standards.lock
# step: Turnstile signs each compute node's TLS certificate with the suite CA's owg-nodes provisioner
# (turnstile/node_certificates.py runs `step ca sign`). A static binary, the host's release line.
COPY --from=smallstep/step-cli:0.31.1@sha256:e79867a9ea9053d70db0bd96bea9d652b2f02131b36ff08b4d14ec670ed8075a /usr/local/bin/step /usr/local/bin/step
ENV PATH=${ROOT}/.venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 APP_VERSION=${APP_VERSION} OWG_ROOT=${ROOT} \
    OWG_COMMIT=${OWG_COMMIT} OWG_TAG=${OWG_TAG}
WORKDIR ${ROOT}
# compose.yaml runs the services as the installation account (OWG_UID:OWG_GID), which owns the 0600 stores and keys.
USER 10001:10001
# Weight Room's port; compose.yaml gives each service its own check.
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8440/health', timeout=2).status == 200 else 1)"]
CMD ["weightroom", "--config", "settings/weightroom.toml"]
