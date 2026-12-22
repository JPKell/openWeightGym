# Security: openWeightGym

Last reviewed: 2026-12-21 · Standards 0.1.9 · See `suite-standards/docs/security.md`

## Levels

- Sensitivity: **S3 Restricted** (Weight Room, the issuer, Turnstile and ToolLocker; LoadCoach and Spotter are S2)
- Verification: **OWASP ASVS Level 2**

## Data held

| Data | Level | Where | Encrypted at rest |
|---|---|---|---|
| Accounts, groups, password hashes, API keys (hashed), sessions | S3 | control node, accounts store (`data/`) | host disk; backups age-encrypted where encryption is switched on |
| Machine keys, node keys, issuer and service keys | S3 | `keys/` on each machine, owner-only files | host disk; never in backups' plain text, never in settings |
| Cloud API credentials, notification credentials, phone and mail credentials | S3 | write-only fields, owner-only key files beside the settings | host disk |
| Conversations, collections, workflows, stored responses, extractions | S2 | control node stores | host disk |
| Model request records (no prompt or answer text) and the hash-chained event log | S2 | control node | host disk; event log kept 1 year by the standard (see below) |
| Generated media and uploaded files | S2 | control node and compute nodes | host disk |
| Model files and engine builds | S0 | compute nodes | none needed |

## Threat model

Assets: people's conversations, documents and generated media; the keys that let a caller use models and tools;
the machine keys that make compute believe Turnstile.
Who might attack: someone on the internet reaching `api.jpk.sh` or the console; a signed-in person reading another
person's data or using a model, tool or node their group does not allow; a compromised suite app or neighbouring
machine on the LAN; a caller trying to make a tool or model do more than its owner allowed.

| Threat | Mitigation |
|---|---|
| Using a model, tool or node without permission | every request is checked against the caller's account and group by Turnstile; compute answers only requests carrying a statement signed with the machine key, and Turnstile checks the answer's proof |
| Replay or alteration of a request to compute | the statement covers method, path, body and a nonce, expires within a minute and is refused when seen twice |
| Guessing keys | wrong keys are throttled per address (`429` with `Retry-After`); published paths have per-key rate limits |
| Reading another person's data | owner checks on every record; objects of others return not found; tests per page |
| Stolen session | `HttpOnly`, `SameSite` cookie, server-side session records, revocation in My account |
| Cross-site request forgery | same-site cookie and the console's request checks on every unsafe form |
| Secrets in logs | one redaction filter (`loadcoach/suite_log.py`) on every line; test `tests/test_suite_observability.py::test_no_secret_reaches_a_log_line` |
| Prompts and answers in logs | never written to the service logs; the event log keeps content only when a retention setting says so |
| Eavesdropping between machines | mutual TLS between the control node and compute nodes and from suite apps to Turnstile (phases 1–3); plain HTTP stays on loopback |
| A tool or plugin doing harm | tools run as separate programs; calls are gated by level, audited, and each tool's description is watched for changes |
| Tampering with the audit log | hash-chained event log; `weightroom log verify` checks it |

## Exposure

| Port or route | Reachable from |
|---|---|
| `owg.jpk.sh`, `auth.jpk.sh` → nginx → `127.0.0.1:8440` (Weight Room and the issuer) | internet via VPS, behind sign-in; `/health`, `/health/ready` need no key and show no data |
| `api.jpk.sh` → nginx → Turnstile TLS listener; only `/v1/` and `/owg/` pass | LAN, and the internet once published; API key on every request |
| Turnstile `:8442` (model API), `:8443` (`/mcp`), `:8444` (Spotter) | `127.0.0.1` plain; TLS on the host-only suite address and the LAN address, client certificate required for suite apps |
| ToolLocker, Weight Room plain listeners | loopback only |
| LoadCoach `:8442`, Spotter `:8444`, voice `:8445` on each compute node | plain on loopback; TLS on the node's LAN address for the control node only |
| Voice gateway `:8446` (browser), desktop port, public telephone port | browser and desktop behind the console's sign-in; the telephone port passes only signed provider webhooks |
| `/health`, `/health/ready` on every program | whoever reaches the listener; no key, no data |

Do not trust this table over `owg status` and `ss -ltn`: the listeners are settings (`plain_hosts`, `tls_host`, `ports`).

## Secrets

| Secret | File | Rotation |
|---|---|---|
| Weight Room's own key | `keys/weightroom.key` | on leak |
| Machine key (control node ↔ node) | `keys/machine.key`, and each node's | the Compute nodes page (or `loadcoach --replace-key`); the old key counts for 10 minutes |
| Node certificates | issued by step-ca, pushed by the control node, 24 h | automatic, hourly and at every wake |
| Issuer signing keys | `keys/` | on leak |
| Cloud API, notification, telephone and mail credentials | write-only fields; owner-only key files | on leak, or as the provider requires |
| Database connection string (optional PostgreSQL) | `*_dsn_file` | yearly, or on leak |

Secrets are never printed, put in settings or logs, or committed. Phase 6 of the migration moves them to `*_FILE` and sops.

## Service credentials

| Caller | Credential | Used for |
|---|---|---|
| Suite apps → Turnstile | client certificate and the person's token or a service key | model and tool calls |
| Control node → compute node | machine key (signed statement) and mutual TLS | every request to LoadCoach, Spotter, voice |
| Compute node → control node | the node's machine key and certificate | event entries, certificate renewal, account lookups |
| Voice gateway → Turnstile | its own key file | turns of a call |

## Not backed up

`keys/` (restored from the owner's own copy, not from a backup), model files (downloaded again), engine builds,
`/tmp` and `.venv`.

## Retention

The standard keeps security audit events (`auth.*`, `access.*`, `admin.*`) for 1 year. Turnstile's **Event log
retention** (`keep_days`) defaults to 365 days, the standard's year (LoadCoach's standalone log, retired on a
control-node installation, keeps 90). Settings → Platform → Logs and retention changes it, and **Prune the event log**
there removes everything older than a number of days once. Application logs go to journald and are kept
by the machine's journal limits (the standard says 30 days).

## Accepted scan findings

| Finding | Why | Expires |
|---|---|---|
| `nltk` 3.10.3, 31 advisories (fixed in 3.10.4) | The IFEval benchmark checks `nltk==3.10.3` exactly so that its scores stay comparable with the saved ones. nltk only splits sentences in benchmark prompts, with the vendored punkt data, on the compute and benchmark workers; it handles no outside input. Re-pin it together with IFEval's baselines. | 2027-01-31 (`scripts/audit.sh` fails after it) |
| `pillow` 13.0.0, GHSA-rr9w-vmjp-9cg9 (no fixed release yet) | ImageMath integer division or modulo can raise a hardware exception. OWG's only ImageMath use, edge finding in `mirrorwall/control_image.py`, adds, subtracts and multiplies float images and never divides. Upgrade Pillow when a fixed release ships. | 2027-01-31 (`scripts/audit.sh` fails after it) |
