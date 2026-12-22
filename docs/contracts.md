# Contracts: openWeightGym

See `suite-standards/docs/events.md`.

## Events sent

None are sent yet. Phase 12 of the migration plan defines them; the code is ready but not wired
(`loadcoach/suite_events.py`, outbox stream `suite.outbox` in `db/schemas.py`).

| Event | NATS subject | When | `data` (a summary only) |
|---|---|---|---|
| `asset.created` | `suite.openweightgym.asset.created` | an image, audio or video result is saved for a person | `kind`, `media_type` |
| `asset.deleted` | `suite.openweightgym.asset.deleted` | that result is deleted | none |
| `response.created` | `suite.openweightgym.response.created` | a stored `/v1/responses` record is saved | `model`, `status` |
| `response.deleted` | `suite.openweightgym.response.deleted` | it is deleted (by its owner or retention) | none |

Each event is a `suite.event/1` envelope with `source` `openweightgym`, written to the outbox in the same transaction as
the change and published at least once with its id as the message id. `tests/test_suite_events.py` validates all four
against the suite's `event.v1.json` (copied in `tests/contracts/schemas/`). Readiness reports `events_delayed` after
5 minutes and `events_stuck` after an hour once the relay runs.

Open before they are wired (owner's decisions):

1. **Object ids.** The suite's object references need a UUIDv7; OWG's records use their own ids (`image_` and 32
   hex characters for assets, `resp_` and 32 hex characters for responses), which apps already hold. Either each
   record gains a UUIDv7 beside its id at creation (the event carries both, `data.owg_id` being the one OWG's API
   accepts), or events wait for the phase 8 move, when the tables change anyway.
2. **No `response` schema.** galaxy-standards has `asset.v1.json` but no schema for a stored response; one is
   needed there (EVT-001) before `response.*` events are published.
3. **Sensitivity.** OWG's request levels (Public, Secure, Restricted: `normal`, `sensitive`, `restricted`) would map
   to `s1`, `s2` and `s3`; the suite's definitions decide whether that is right.
4. **Where the outbox lives.** It belongs in the store that holds the change (the accounts store for responses, the
   media stores for assets), so it is migrated with the first producer.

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
