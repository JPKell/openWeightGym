# Contracts: openWeightGym

See `suite-standards/docs/events.md`.

## Events sent

None yet. Phase 12 of the migration adds events for the objects openWeightGym owns (accounts, groups, the event log's
security entries) through a NATS outbox.

## Events read

None.

## Shared objects owned

| Object | Shape | Read through |
|---|---|---|
| Account and group | `docs/guide/administration/users.md`, `groups.md` | `/owg/sso/*` (issuer), signed statements to compute |
| Model request record (no text) | `docs/guide/monitoring/requests.md` | Weight Room's Requests |
| Security event | hash-chained, `docs/guide/monitoring/event-log.md` | Weight Room's Event log |

## Public API

`/v1/*` (OpenAI-compatible) and `/owg/*` on Turnstile: paths, fields, error codes and headers are frozen. The brief
handed to app builders is `docs/guide/api/app-builder.md`, and `tests/test_api_guide.py` fails when it drifts from
the code. The standard error body (`{"error": {"code", "message", "details", "request_id"}}`,
`loadcoach/suite_errors.py`) is for new console `/api/v1` routes and new `/owg/*` additions only.
