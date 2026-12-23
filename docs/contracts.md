# Contracts: openWeightGym

See `suite-standards/docs/events.md`.

## Events sent

Four events (phase 12), recorded only where the suite's NATS is configured: `SUITE_EVENTS_URL` is set and the
file `SUITE_EVENTS_CREDS_FILE` names exists (`compose.yaml` sets both; the credentials come from the suite's
`ops/nats/new-app.sh openweightgym`). Elsewhere, such as a systemd installation, nothing is recorded or sent.

| Event | NATS subject | When | `data` (a summary only) |
|---|---|---|---|
| `asset.created` | `suite.openweightgym.asset.created` | an image, audio or video result is saved for a person | `owg_id`, `kind`, `media_type` |
| `asset.deleted` | `suite.openweightgym.asset.deleted` | that result is deleted | `owg_id` |
| `response.created` | `suite.openweightgym.response.created` | a stored `/v1/responses` record is saved | `owg_id`, `model`, `status` |
| `response.deleted` | `suite.openweightgym.response.deleted` | it is deleted (by its owner or retention) | `owg_id` |

Each event is a `suite.event/1` envelope with `source` `openweightgym`, written to the outbox in the same transaction as
the change and published at least once with its id as the message id. `tests/test_suite_events.py` validates all four
against the suite's `event.v1.json` (copied in `tests/contracts/schemas/`).

- **Which results count.** `asset.created` is sent for a person's generated images and videos (Mirrorwall kinds
  `output` and `video`) and audio (Soundroom `take`, `sound` and `speech`); uploads, references, masks, recordings
  and temporary files are not. `media_type` is the file's type, guessed from its name. `asset.deleted` follows only
  an asset that had a `suite_id`.
- **Who.** `actor_sub` is the owner's identity; a deletion by retention or an administrator's purge carries none.
- **The outbox** is the `suite.outbox` stream in the accounts store, which holds all three producers (stored
  responses and both media libraries), so each event commits with its change. `python -m db.upgrade` creates it.
- **The relay** runs inside Turnstile: every few seconds it publishes unsent rows oldest first to the `SUITE`
  JetStream stream (TLS against the suite CA, `SUITE_CA_FILE`), with the event id as `Nats-Msg-Id`, and marks
  them sent. Sent rows are pruned after 7 days. A failed publish is retried on the next pass and logged as a warning
  by `turnstile.events`.
- **Readiness.** Turnstile's `/health/ready` gains an `events` check, not required for readiness, when the relay is
  configured: `events_delayed` once the oldest unsent event is 5 minutes old and `events_stuck` after an hour (EVT-008).

The owner's decisions (2026-12-22), which the wiring follows:

1. **Object ids.** Each response and asset gains a UUIDv7 beside its own id when it is created, the
   suite's `id`. Events and shared objects carry both; `owg_id` (`resp_` or `image_` and 32 hex characters)
   is the one OWG's API accepts, so the ids apps already hold keep working. The `suite_id` column (unique) was added
   by migrations (responses 5, `mirrorwall.front` 8, `soundroom.front` 6), which gave existing rows a UUIDv7 dated
   from their creation time.
2. **The `response` object** is `objects/response.v1.json` in suite-schemas 0.1.2 (galaxy-standards tag
   `schemas-v0.1.2`): the record (model, status, timing, usage, the response it continues), never the prompt
   or answer, which stay behind the owner's API.
3. **Sensitivity.** Public, Secure and Restricted (`normal`, `sensitive`, `restricted`) are `s2`, `s2` and
   `s3` (`suite_events.sensitivity_of`). The suite rates prompts and conversations S2 at least, so an `s1`
   label would under-state a person's prompt.
4. **The outbox sits beside each producer**: in the store that holds the change, committed in the same
   transaction. All three producers live in the accounts store, so it has the one outbox.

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
