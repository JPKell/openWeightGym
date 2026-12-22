# Phase 9 runbook: the control node in Docker

Status: **prepared, not run.** The image and `compose.yaml` build and start locally; k-srv still runs the
systemd units. The switchover happens in a window with the owner present, after phase 8 (the stores on
suite PostgreSQL), because the plan's switchover step includes `owg move-v1`.

## What is ready

- `Dockerfile`: one image for Weight Room, Turnstile, ToolLocker and the voice gateway. Python 3.13 slim,
  dependencies from `uv.lock` with the front's extras (benchmarks, knowledge, postgresql, voice-gateway),
  the Voice desktop ZIP built in, no compilers, pip or curl at run time.
- `compose.yaml`: the four services with the suite's hardening block (read-only root, `/tmp` in memory, no
  capabilities, `no-new-privileges`, `init`, PID limit, memory limits, rotated JSON logs) and a health check
  each on `/health`.
- `.dockerignore`: settings, secrets, keys, data, models and runtimes never enter the image.
- Checked on jpk-main (2026-12-22): the image builds (1.4 GB, mostly ffmpeg), every program imports, and Weight
  Room started with a scratch installation folder under the hardening block (read-only root, no capabilities,
  uid 1000) answered `/health/ready` `ok` and served its sign-in page with the suite's headers.
- The `settings` mount covers the image's own `settings/defaults` and `settings/examples` with the host
  checkout's. They match while `owg update` builds the image from the checkout's commit, which it must.

## Decisions for the owner before the window

1. **Host networking** (a departure from the suite's `10.89.NN.0/24` per app). Turnstile picks plain or TLS
   by listening address (127.0.0.1 plain; 10.88.0.1 and the LAN address TLS), and its sign-in throttling,
   Weight Room's trusted-proxy check and the event log all read the real client address. On a bridge
   network every caller would appear as the Docker gateway, and the listeners would need new ports.
   Alternative: a bridge network with Turnstile's TLS listeners moved to new container ports and the
   proxy headers trusted from the gateway; more change, more to verify.
2. **The account the services run as.** The stores and keys are the installation account's (0600). The
   services run as `OWG_UID:OWG_GID` (jpk, 1000:1000), not the template's 10001, so no file changes owner
   and the systemd units can take over again unchanged.
3. **git in the runtime image**, an exception to the template: ToolLocker's code tool reads repository
   history. The checkout's `.git` is mounted read-only; the tree it compares against is the image's, built
   from that same commit.
4. **The image's path is the checkout's** (`ROOT=OWG_ROOT`, `/home/jpk/openWeightGym`), so every path in the
   settings files (stores, keys, tool folders, `.venv/bin/python` in tool server commands) is valid in the
   container and nothing is rewritten for the switchover or for going back.
5. **`owg update` and `owg restart` drive compose** after the switchover (plan step 4): update fetches the
   configured branch, verifies, builds `openweightgym:<version>-<sha>`, keeps `:previous`, runs the backup
   and migrations; restart is `docker compose up -d` and waits for `/health/ready`; `owg rollback` returns to
   `:previous`. Not written yet: it changes the deployment route, so it lands with the switchover, not
   before (AGENTS.md, Deployment workflow).

## Check before the window

```bash
cd ~/openWeightGym
export OWG_ROOT=$PWD OWG_UID=$(id -u) OWG_GID=$(id -g) APP_VERSION=$(git rev-parse --short HEAD)
docker compose build                     # about 3 minutes on k-srv
docker compose config -q                 # the file and its variables are complete
docker run --rm --entrypoint python openweightgym:$APP_VERSION -c "import weightroom.app, turnstile.app, toollocker.door"
```

## Switchover (owner present; model requests and sign-in pause for its length)

1. Announce the window in the console banner a day ahead.
2. Check that no benchmark run, generation or call is in progress (Status, `nvidia-smi` on each node).
3. `owg data-fingerprint > ~/fingerprint-before.json`.
4. `systemctl --user stop weightroom turnstile toollocker` and `systemctl --user disable` them (do not delete).
5. Final backup: `owg backup` (or the Backups page's Back up now), verified.
6. `owg move-v1` (phase 8): copies the stores to PostgreSQL and compares counts and SHA-256 per table.
7. `docker compose up -d`; wait for every service's health to read `healthy` (`docker compose ps`).
8. `curl -s http://127.0.0.1:8440/health/ready`, `:8442`, `:8443` and ToolLocker's `:9443`: each `ok`.
9. Sign in at `auth.jpk.sh` from jpk.sh and from one suite app.
10. One model call of each kind through Turnstile: chat, image, audio, embeddings.
11. `owg data-fingerprint --compare ~/fingerprint-before.json`: nothing shrank or disappeared.
12. Watch the logs for ten minutes: `docker compose logs -f --since 10m`.

## Going back

`docker compose down`, then `systemctl --user enable --now weightroom turnstile toollocker`. SQLite is
untouched by the move (phase 8 copies, never moves), so the units pick up where they stopped. Keep the
units for one release after the switchover.
