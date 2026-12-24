# 2. Compute nodes stay native

Date: 2026-12-21

## Context

Compute nodes run LoadCoach, Spotter, the voice service and the media runtimes next to the graphics cards. They sleep
and wake with Wake-on-LAN, and engines need the host's drivers and devices. The front (Weight Room, Turnstile,
ToolLocker, the voice gateway) is where the suite's shared services live (suite decisions 29, 42).

## Decision

The front moves into Docker on the suite PostgreSQL server (phases 8 and 9). Compute nodes stay systemd services with
node-local SQLite. Both are recorded as exceptions in `standards.lock`: `DOCKER-*` and `DATA-001` for nodes. Nodes
still get TLS, FastAPI, the standard health routes, JSON logs and the same lock file.

## Consequences

Two runtimes are supported: compose on the front, systemd on nodes. `owg update; owg restart` drives both and is the
only deployment route. Backups and restore are per node (`docs/guide/data/backups.md`). The exceptions are reviewed
at every standards release.

## Hardening on nodes (phase 13, 2026-12-22)

Nodes use user units, not the system units the plan expected, so the plan's `ProtectSystem=strict` changes little:
it makes `/` read-only but not `/home`, where the checkout, data, keys and models live. Units set
`NoNewPrivileges=yes` and `ProtectSystem=full` instead. Tested on jpk-main with both directives: GPU access, the
journal, `systemctl --user` and system-bus queries, `/tmp`, data writes and cgroup creation under `Delegate=memory`
all still work, and nothing in the services uses sudo, pkexec or setuid helpers.

## Migrations on nodes (phase 13, 2026-12-24)

The nodes' SQLite stores are migrated by Alembic like the front's, as each service starts (ADR 0004).
