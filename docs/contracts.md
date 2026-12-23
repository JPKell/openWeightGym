# Contracts: openWeightGym

See `suite-standards/docs/events.md`.

## Events sent

None are sent yet. Phase 12 of the migration plan defines them; the code is ready but not wired
(`loadcoach/suite_events.py`, outbox stream `suite.outbox` in `db/schemas.py`).

| Event | NATS subject | When | `data` (a summary only) |
|---|---|---|---|
| `asset.created` | `suite.openweightgym.asset.created` | an image, audio or video result is saved for a person | `owg_id`, `kind`, `media_type` |
| `asset.deleted` | `suite.openweightgym.asset.deleted` | that result is deleted | `owg_id` |
| `response.created` | `suite.openweightgym.response.created` | a stored `/v1/responses` record is saved | `owg_id`, `model`, `status` |
| `response.deleted` | `suite.openweightgym.response.deleted` | it is deleted (by its owner or retention) | `owg_id` |

Each event is a `suite.event/1` envelope with `source` `openweightgym`, written to the outbox in the same transaction as
the change and published at least once with its id as the message id. `tests/test_suite_events.py` validates all four
against the suite's `event.v1.json` (copied in `tests/contracts/schemas/`). Readiness reports `events_delayed` after
5 minutes and `events_stuck` after an hour once the relay runs.

The owner's decisions (2026-12-22), which the wiring follows:

1. **Object ids.** Each response and asset gains a UUIDv7 beside its own id when it is created, the
   suite's `id`. Events and shared objects carry both; `owg_id` (`resp_` or `image_` and 32 hex characters)
   is the one OWG's API accepts, so the ids apps already hold keep working. The column comes with the phase 8
   tables (Alembic), which are rebuilt then anyway.
2. **The `response` object** is `objects/response.v1.json` in suite-schemas 0.1.2 (galaxy-standards tag
   `schemas-v0.1.2`): the record (model, status, timing, usage, the response it continues), never the prompt
   or answer, which stay behind the owner's API.
3. **Sensitivity.** Public, Secure and Restricted (`normal`, `sensitive`, `restricted`) are `s2`, `s2` and
   `s3` (`suite_events.sensitivity_of`). The suite rates prompts and conversations S2 at least, so an `s1`
   label would under-state a person's prompt.
4. **The outbox sits beside each producer**: in the store that holds the change (responses, then the media
   stores for assets), committed in the same transaction. It is migrated with the first producer, in the
   `openweightgym` PostgreSQL database after phase 8.

The accounts, groups and security events this page listed before are not in the plan; they stay unsent.

## Events read

None.

## Shared objects owned

| Object | Shape | Read through |
|---|---|---|
| Account and group | `docs/guide/administration/users.md`, `groups.md` | `/owg/sso/*` (issuer), signed statements to compute |
| Model request record (no text) | `docs/guide/monitoring/requests.md` | Weight Room's Requests |
| Security event | hash-chained, `docs/guide/monitoring/event-log.md` | Weight Room's Event log |
| Asset (image, audio, video it produces), planned | `asset.v1.json` | `/owg/assets/*` and the media jobs (`/owg/jobs/*`) |
| Stored response, planned | no suite schema yet | `GET /v1/responses/{id}` |

## Public API

`/v1/*` (OpenAI-compatible) and `/owg/*` on Turnstile: paths, fields, error codes and headers are frozen. The brief
handed to app builders is `docs/guide/api/app-builder.md`, and `tests/test_api_guide.py` fails when it drifts from
the code. The standard error body (`{"error": {"code", "message", "details", "request_id"}}`,
`loadcoach/suite_errors.py`) is for new console `/api/v1` routes and new `/owg/*` additions only.
