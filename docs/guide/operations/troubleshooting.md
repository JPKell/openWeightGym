<!--docs
title = "Troubleshooting"
summary = "Narrow failures using request evidence, permissions, models and services."
order = 80
covers = []
-->
# Troubleshooting

Start from the failed operation's evidence before changing configuration.

## Do it

1. Open [Model requests](/docs/monitoring/requests). Keep its request ID and inspect admission, selected model/node and errors.
2. Follow its [Event log](/docs/monitoring/event-log) trace and [System logs](/docs/monitoring/system-logs) context. A historical failure can remain after the current issue clears.
3. Check [Status](/docs/monitoring/status) for queue/residency, [Telemetry](/docs/monitoring/telemetry) for resources and [Alerts](/docs/monitoring/alerts) for episodes. Missing observations are not recovery evidence.

## Options

| Symptom | Check next |
| --- | --- |
| Page, model or tool absent | Account/group access, application-session restrictions and [Components](/docs/administration/components). |
| Model will not answer | Node availability, wake configuration, installed runtime, files and [Reliability](/docs/monitoring/reliability). |
| Request waits | Admission evidence, active work, holds/locks and memory. [Dry fit](/docs/model-guides/dry-fit) loads nothing. |
| Settings save rejected | Validation and owning-node availability. Keep the draft and read the message. |
| Setting appears unchanged | Inheritance, node scope and restart notices in [Settings](/docs/administration/settings). |
| Tools fail | The caller-scoped test in [Tools](/docs/administration/tools), then [ToolLocker setup](/docs/modules/toollocker). |
| Voice/media fails | Its [Web app guide](/docs/web-app) and runtime/model prerequisites. |

## Logs, request ids and health

Every program writes one JSON object per line (`journalctl --user -u turnstile`, and likewise `weightroom`, `toollocker`, `loadcoach`, `spotter`, `voice`, `voice-gateway`). Each line has `time`, `level`, `service`, `version`, `env`, `msg`, `event`, `request_id`, `trace_id`, `user_sub`, `route`, `method`, `status` and `duration_ms`; anything else sits under `data`. A request writes one `http.request` line, naming the route template and never the address, so a key in a query string is not kept. Passwords, keys, tokens, cookies, prompts and answers are removed before a line is written, and an e-mail address is cut to its domain. A request made without a log (`x-loadcoach-log: off`) writes none. [System logs](/docs/monitoring/system-logs) reads the level a line states.

The `x-request-id` on a response is this request's id. Search for it in the logs of every program: Turnstile passes it, and the trace, to compute inside its signed statement and as headers. A caller's own `x-request-id` is kept as `data.caller_request_id` and is never taken as ours. The event log (the security audit) is separate and keeps its own retention (**Event log retention**).

`GET /health` (the process can serve) and `GET /health/ready` (its stores answer; for LoadCoach, whether requests are being let in, its `dispatcher` check; and for Turnstile, whether compute was last seen awake) need no key on Turnstile, Weight Room, ToolLocker, LoadCoach, Spotter, Voice and the voice gateway. Readiness never wakes compute, and reports `ok`, `degraded` or `down` with `503` only for `down`. Existing checks (`/turnstile/ready`, `/voice/ready`, `/loadcoach/status`, `/spotter/now`) are unchanged.

## Recovery

Preserve keys, settings, databases and model files. [Installation](/docs/operations/installation) owns update, repair and uninstall instructions. Authorized updates use `owg update; owg restart`; verify the effective running source and live behavior afterward. Restarts can interrupt requests and calls; inspect scope first.

## Related

[Errors and limits](/docs/api/errors), [Backups](/docs/data/backups), [Where things run](/docs/operations/topology).
