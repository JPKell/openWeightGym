<!--docs
title = "Apps"
summary = "See which suite apps are up, where they run and what each reports."
order = 105
covers = ["/apps"]
-->
# Apps

See which of the suite's apps are up, where each one runs and what it reports about itself.

## Do it

1. Open **Apps → Status**. It needs the **manage-settings** ability.
2. Read the counts at the top: apps in the catalogue, healthy, degraded, down and not answering.
3. Find an app in the table. Its name opens the app. Under the state you see how long it has been in that state and what is wrong, such as `models compute_asleep`.
4. The page refreshes every ten seconds, and pauses while its tab is hidden. Several people looking share one look: each app is asked at most once every five seconds.

The same list is `GET /api/v1/apps` for the console's own page (the React console since phase 11): the rows, the counts by state and the tables that cannot be used.

## What a row shows

| Column | Meaning |
|---|---|
| App | Its name, public address and note. |
| State | **Healthy**, **Degraded** (working with reduced function), **Down**, or **Not answering** (nothing answered within two seconds). |
| Where it runs | The machine, its LAN address, and the address and port Weight Room asks. |
| Version | The app's version and the suite-standards version it reports. |
| Up for | How long the process has been running, as the app says. |
| Latency | How long its readiness answer took. |
| Level | Its sensitivity level, S0 to S3, from its `SECURITY.md`. |

Weight Room asks each app's `GET /health/ready`. That never wakes the compute machine, and an app that has not yet adopted the suite's health shape shows as **Down** with the status it answered.

## The catalogue

The page is read-only. The catalogue is the `[apps.NAME]` tables in `settings/weightroom.toml`; change it there and restart Weight Room (`owg restart weightroom`). `settings/examples/weightroom.toml` has a table for each app of the suite.

| Setting | Meaning |
|---|---|
| `title` | The name shown. Defaults to the table name. |
| `url` | Where people open it. |
| `machine`, `lan_ip` | The machine it runs on and that machine's LAN address. |
| `address`, `port` | Where Weight Room reaches it. `address` defaults to `127.0.0.1`. |
| `health_url` | Readiness elsewhere than `http://ADDRESS:PORT/health/ready`. Needed when there is no `port`. When Weight Room runs in Docker it cannot reach the host's `127.0.0.1`, so the switchover sets it to the app's public `URL/health/ready` (through nginx) wherever it was unset. |
| `sensitivity` | `S0`, `S1`, `S2` or `S3`. |
| `note` | A short note shown under the name. |

A table that cannot be used (a bad port, an unknown setting) is reported above the table and skipped; the rest still show.

## Limits and troubleshooting

An app that shows **Not answering** may be stopped, on another address than the table says, or not listening on the machine Weight Room runs on. Check its port with `ss -ltn` and its journal. Managing each app's account and key from this tab is not built yet.

## Related

[Status](/docs/monitoring/status), [Components](/docs/administration/components), [Where things run](/docs/operations/topology).
