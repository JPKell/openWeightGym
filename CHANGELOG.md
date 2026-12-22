# Changelog

The app's own releases. Newest first. Deployment is `owg update; owg restart`.

## Unreleased: suite standards, phases 4 and 5

- `/v1/responses` streams again: thinking and answer text reach the app as the model writes them. Turnstile reads its own `/v1/chat/completions` in-process, and that in-process transport held every chunk until the generation finished, so a 24-minute answer sent nothing until the end, and cancelling one saved no output. Turnstile now streams it (`turnstile/asgi_stream.py`), lets a request read to its end finish (observation and other work after the last chunk still run), and stops a generation whose reader leaves early or gives up before it starts. Thinking that a hosted provider names `reasoning` (OpenRouter and others) is read like `reasoning_content`.
- Authenticator seeds are encrypted in the accounts store where a seed key is deployed (`totp_key` from sops; phase 6 step 4): AES-256-GCM with the key's id stored with each value, sealed at each start, a previous key accepted during rotation. `weightroom user seeds [--plain]` reports, seals, or opens them for a rollback. Without a key nothing changes.
- Deploy-time secrets can come from sops (phase 6 step 3): `key_file` and `node_ca_password_file` may name files in `/srv/suite/secrets/openweightgym/`. Notification credentials stay in `keys/` (or `OWG_KEYS_DIR`) instead of following Weight Room's key file; the installer uses the configured `key_file` and stops instead of minting a second key when a configured secret is missing; identity bundles leave deployed secrets out. See Settings, data and privacy → Secrets and keys.
- Context benchmark: a probe with an automatic GPU split that finds no room now waits for the cards when another layout could hold it (the previous probe's llama-server may still be releasing its memory), and counts as "does not fit" only when no layout could hold that context even on empty cards. It failed the run with "This model cannot fit on the enabled cards" (muse-glimmer-1.5-30b-q4 at 262,144 tokens).
- Settings in `.env` files: the peer-node migrations `owg update` and `owg restart` run now read a node's `machine_name` there too. On jpk-main they took the exported node for the legacy `compute` and added `former_machine_name = "compute"` (undone by hand). `front-https.sh` and the older deploy scripts read and write through the same path.
- Settings files can keep their plain keys in `settings/NAME.env` (phase 6 step 2). `owg settings export-env` moves them there, with their comments, after a backup of the TOML; tables stay in the TOML. Every program, `owg`, the installer, pairing, `owg nas`, backups and identity bundles read and write that file. Until a machine runs the export, nothing changes.
- Settings from the environment (phase 6 step 1): a variable named for a settings file and key, such as `OWG_WEIGHTROOM__PORT` or `OWG_WEIGHTROOM__TURNSTILE__PORTS`, overrides the file and its defaults. Tables stay in the files; secrets come only through `*_FILE` paths. Each program logs once which keys it still reads from TOML. Without variables nothing changes. See Settings, data and privacy.
- Start-up: a program migrating a store that another holds (Turnstile's start-up tidy keeps the shared store busy for about five seconds) now waits up to two minutes for it. ToolLocker and Weight Room failed their start-up with "database is locked" and came back only when systemd restarted them.
- `owg repair` knows every migration stream; it warned "unknown migration stream 'components.versions'" because it kept its own, incomplete list.
- Installer: Fedora/RHEL (dnf, yum), openSUSE (zypper) and WSL2 are no longer supported; apt (Debian, Ubuntu) and pacman (Arch) remain. Another system gets a warning and installs what it needs by hand. Every other installer path stays (phase 5 piece B, owner's choice).
- Context benchmark: a context too large to load (llama-server runs out of GPU memory allocating the KV cache, as Qwen4 and Muse Glimmer do at their trained 1,048,576 tokens) now counts as "does not fit" and the search steps down. It was retried three times as a crash and failed the run.
- `owg update` (and the installer, `owg repair` and `owg restart`, through the same helper) installs `uv.lock`'s version of every package the machine's services need, extras included, and only those that differ; without uv it uses pip. Until now updates added only missing core dependencies, so extras drifted: the front kept pypdf 6.20.1 after the lock moved to 6.21.4.
- `owg data-fingerprint`: row counts and SHA-256 per table, file counts per folder and settings hashes, read-only; `--compare` flags anything that shrank or disappeared. Documented under Backups and restore.
- Migration safety net (phase 0): `docs/migration/routes.json` (715 routes), `docs/migration/parity.md` (every page, route, setting, ability, command and job with its tests), characterisation tests for what had none, and page screenshots and API response shapes under `tests/baseline/`.
- Event log retention now defaults to 365 days (was 90); an existing saved value is kept. Settings → Retention and privacy has **Prune the event log**: keep only the last N days, once.
- Apps → Status: read-only readiness, address, machine and port of each suite app, from the `[apps.*]` tables in `settings/weightroom.toml`.
- Image workflow contract 2: the Flux reference and ControlNet payload changes were not recorded, so image models re-qualify (by themselves, when their node is idle).
- The conversation retention sweep ran into missing imports and stopped at its first line; fixed. It still does nothing while `chat_keep_days` is 0 (the default).

- Every program writes JSON log lines with the suite's fields and a redaction filter; one `http.request` line per
  request names the route template, not the address. Uvicorn's own loggers are JSON too.
- `/health` and `/health/ready` on Weight Room, ToolLocker, LoadCoach, Spotter, voice and the voice gateway, in the
  suite's shape. Turnstile's answers now come from the same code. Existing readiness paths are unchanged.
- Turnstile passes `x-request-id` and `traceparent` on to compute beside the signed statement; the System logs page
  reads the level a JSON line states.
- `loadcoach/suite_errors.py`: the standard error body for new console JSON and new `/owg/*` routes.
- Dependencies are pinned exactly and locked (`uv.lock`); `pypdf` 6.21.4 fixes known vulnerabilities; `nltk` stays at 3.10.3 for IFEval, an accepted finding in SECURITY.md until 2027-01-31.
- Ruff, a mypy baseline, `make ci`, GitHub Actions (tests, scans, conformance, nightly browser tests).
- `SECURITY.md`, `docs/adr/`, `docs/contracts.md`, `standards.lock`, and the README in the standard's order.
