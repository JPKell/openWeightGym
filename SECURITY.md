# Security: openWeightGym

Last reviewed: 2026-12-22 · Standards 0.1.9 · See `suite-standards/docs/security.md`

## Levels

- Sensitivity: **S3 Restricted** (Weight Room, the issuer, Turnstile and ToolLocker; LoadCoach and Spotter are S2)
- Verification: **OWASP ASVS Level 2**

## Data held

| Data | Level | Where | Encrypted at rest |
|---|---|---|---|
| Accounts, groups, password hashes, API keys (hashed), sessions | S3 | control node, accounts store (`data/`) | host disk; backups age-encrypted where encryption is switched on |
| Authenticator (TOTP) seeds | S3 | accounts store, `users.totp` | AES-256-GCM per value under the deployed `totp_key` (DATA-004, `loadcoach/suite_crypto.py`); plain where no key is deployed |
| Deploy-time secrets (see Secrets) | S3 | sops in `suite-secrets`; deployed to `/srv/suite/secrets/openweightgym/` on the front (root, group of the service account, 0440) | age (sops); host disk once deployed |
| Machine keys, node keys, issuer and service keys | S3 | `keys/` (or `OWG_KEYS_DIR`) on each machine, owner-only files | host disk; age-encrypted in backups (not node TLS); never in settings |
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
| Eavesdropping between machines | mutual TLS between the control node and compute nodes and from suite apps to Turnstile (phases 1–3); plain HTTP stays on loopback (in Docker, inside the containers' network: none is published on the host) |
| A tool or plugin doing harm | tools run as separate programs; calls are gated by level, audited, and each tool's description is watched for changes |
| Tampering with the audit log | hash-chained event log; `weightroom log verify` checks it |

## Exposure

| Port or route | Reachable from |
|---|---|
| `owg.jpk.sh`, `auth.jpk.sh` → nginx → `127.0.0.1:8440` (Weight Room and the issuer) | internet via VPS, behind sign-in; `/health`, `/health/ready` need no key and show no data |
| `api.jpk.sh` → nginx → Turnstile TLS listener; only `/v1/` and `/owg/` pass | LAN, and the internet once published; API key on every request |
| Turnstile `:8442` (model API), `:8443` (`/mcp`), `:8444` (Spotter) | TLS on the host-only suite address and the LAN address, client certificate required for suite apps; in Docker these publish container ports 18442-18444 (`tls_ports`). Plain HTTP: `127.0.0.1` on a systemd installation; in Docker only inside the containers, not published. Programs on the control host use `https://api.jpk.sh/v1` |
| ToolLocker, Weight Room plain listeners | loopback only |
| LoadCoach `:8442`, Spotter `:8444`, voice `:8445` on each compute node | plain on loopback; TLS on the node's LAN address for the control node only |
| Voice gateway `:8446` (browser), desktop port, public telephone port | browser and desktop behind the console's sign-in; the telephone port passes only signed provider webhooks |
| `/health`, `/health/ready` on every program | whoever reaches the listener; no key, no data |

Do not trust this table over `owg status` and `ss -ltn`: the listeners are settings (`plain_hosts`, `tls_host`, `ports`).

Every program is a FastAPI app and sends the suite's security headers on every answer (a `default-src 'self'` Content-Security-Policy, `nosniff`, a closed Permissions-Policy, same-origin opener and resource policies; no HSTS, which the public proxy sends) and refuse a body over 1 MiB with 413 (`loadcoach/suite_app.py`). Exceptions: Turnstile has no limit across all routes, since each one bounds what it reads (images 60 MiB, audio 96 MiB, batch files `batch_max_mib`); Spotter's model-file uploads and LoadCoach's `/v1/` check their own sizes (Turnstile limits each kind of model request before relaying it); ToolLocker's `/mcp` takes 8 MiB, since a tool call's arguments are written by a model with a context of up to a million tokens; the voice gateway's browser page may use the microphone. Weight Room sends every header but Content-Security-Policy until its pages carry a nonce (phase 11), allows the microphone, and keeps per-route upload limits. The LoadCoach and ToolLocker test pages run their one script and style sheet under a per-answer nonce.

Every service unit sets `NoNewPrivileges=yes` and `ProtectSystem=full`: nothing a program starts (engines, tools, the code tool's git) can gain privileges through setuid or file capabilities, and `/usr`, `/boot` and `/etc` are read-only to it. `ProtectSystem=strict` would leave the installation writable anyway, since it lives under `/home`, so `full` is the honest setting. Weight Room's restart of other services goes through `systemd-run`, which these settings do not reach. `owg update` adds both to installed units that lack them and keeps a value a unit sets itself.

## Secrets

Two kinds (owner's decision 2026-12-21, [ADR 0003](docs/adr/0003-app-managed-secrets.md)). Settings name a secret's
file (`*_FILE`, CFG-003); `.env.example` lists every variable and holds none.

**Deploy-time secrets**, in `suite-secrets` (`apps/openweightgym.sops.yaml`), written by `sudo scripts/deploy.sh openweightgym`.
To rotate one: `sudo scripts/set.sh openweightgym NAME` in `suite-secrets`, commit and push, `sudo scripts/deploy.sh openweightgym`,
then `owg restart`. Yearly, and at once on suspected exposure or when someone with access leaves.

| Secret (sops name) | Setting that names it | Rotation |
|---|---|---|
| Weight Room's own key (`weightroom_key`) | `key_file` in `weightroom.toml` (Turnstile reads the same file as `auth_key_file`) | as above; Weight Room and Turnstile take the new one at the same restart |
| Node CA provisioner password (`node_ca_password`) | `[turnstile] node_ca_password_file` | change the `owg-nodes` provisioner's password in step-ca first, then as above |
| Authenticator seed key (`totp_key`, `totp_key_previous`) | `OWG_TOTP_KEY_FILE` (default: `totp_key` in the folder above) | set the current value as `totp_key_previous` and a new `totp_key`, deploy, restart (each seed is sealed again; `weightroom user seeds` shows it), then remove `totp_key_previous`. A lost key costs only the seeds: people set up their authenticator again |

**Credentials the app makes and keeps**, in the owner-only `keys/` folder (or `OWG_KEYS_DIR`), a standards exception
(ADR 0003): the app creates and rotates them while it runs, which sops cannot do.

| Secret | File | Rotation |
|---|---|---|
| Machine key (control node ↔ node) | `keys/machine.key`, and each node's | the Compute nodes page (or `loadcoach --replace-key`); the old key counts for 10 minutes |
| Node certificates | issued by step-ca, pushed by the control node, 24 h | automatic, hourly and at every wake |
| Issuer signing keys | `keys/` | on leak |
| Cloud API, notification, telephone, mail and download credentials | write-only console fields; owner-only key files | on leak, or as the provider requires; encrypted at rest when they move to PostgreSQL (phase 8) |
| Database connection string (optional PostgreSQL) | `*_dsn_file` | yearly, or on leak; moves to sops with the suite database (phase 8) |

A cloud account may still name an environment variable holding its key (`key_env`, an older form, unused on the front
and jpk-main); new accounts keep the key in a write-only field instead.

Secrets are never printed, put in settings, `.env` files or logs, or committed (`.gitignore` and `.dockerignore`
exclude `.env`, `settings/*.env`, `keys/`, `secrets/`, `*.key`, `*.pem` and `*.db`).

## Service credentials

| Caller | Credential | Used for |
|---|---|---|
| Suite apps → Turnstile | client certificate and the person's token or a service key | model and tool calls |
| Control node → compute node | machine key (signed statement) and mutual TLS | every request to LoadCoach, Spotter, voice |
| Compute node → control node | the node's machine key and certificate | event entries, certificate renewal, account lookups |
| Voice gateway → Turnstile | its own key file | turns of a call |

## Not backed up

Deploy-time secrets in `/srv/suite/secrets/openweightgym/` (their copy is sops in `suite-secrets`: deploy them again),
node TLS in `keys/tls/` (issued again), model files (downloaded again), engine builds, `/tmp` and `.venv`. The rest of
`keys/` is in the encrypted backups (ADR 0003). Each compute node's archive is also copied to the control node, and the
suite's nightly job copies the control node's newest sets to the NAS, USB disk and VPS (`scripts/suite-backup-hook.sh`).

## Retention

The standard keeps security audit events (`auth.*`, `access.*`, `admin.*`) for 1 year. Turnstile's **Event log
retention** (`keep_days`) defaults to 365 days, the standard's year (LoadCoach's standalone log, retired on a
control-node installation, keeps 90). Settings → Platform → Logs and retention changes it, and **Prune the event log**
there removes everything older than a number of days once. Application logs go to journald and are kept
by the machine's journal limits (the standard says 30 days).

## Accepted scan findings

| Finding | Why | Expires |
|---|---|---|
| `nltk` 3.10.3, 31 advisories (fixed in 3.10.4) | The IFEval benchmark checks `nltk==3.10.3` exactly so that its scores stay comparable with the saved ones. nltk only splits sentences in benchmark prompts, with the vendored punkt data, on the compute and benchmark workers; it handles no outside input. Re-pin it together with IFEval's baselines. | 2027-01-31 (`scripts/audit.sh` and the image scan, `.trivyignore.yaml`, fail after it) |
| `pillow` 13.0.0, GHSA-rr9w-vmjp-9cg9 (no fixed release yet) | ImageMath integer division or modulo can raise a hardware exception. OWG's only ImageMath use, edge finding in `mirrorwall/control_image.py`, adds, subtracts and multiplies float images and never divides. Upgrade Pillow when a fixed release ships. | 2027-01-31 (`scripts/audit.sh` fails after it) |
