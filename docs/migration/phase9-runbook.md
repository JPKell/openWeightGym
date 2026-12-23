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

## The owner's decisions (2026-12-22)

1. **The suite's bridge network**, not host networking (docs/docker.md forbids it): `10.89.21.0/24`,
   gateway `10.89.21.1`, reserved as port 42021 in galaxy-standards `docs/ports.md`. Callers keep today's
   addresses and ports; Docker publishes them (plain on `127.0.0.1`, TLS on `10.88.0.1` and the LAN
   address). LAN callers keep their real address; the host's own (nginx) arrive from the gateway.
   Inside the container plain and TLS share one address, so Turnstile's TLS takes 18442-18444
   (`tls_ports`, which tells each request the service port it stands for, so routing and client
   certificate names are unchanged).
2. **The services run as the installation account** (`OWG_UID:OWG_GID`, jpk 1000:1000), not the
   template's 10001: the stores and keys are its own (0600) and no file changes owner.
3. **No git in the runtime image.** The runbook said ToolLocker's code tool reads repository history; it
   does not (ToolLocker never calls git). git only labelled the version (the Components page and the voice
   gateway's status); the build records the commit and tag in `OWG_COMMIT`/`OWG_TAG` and both labels read
   them when there is no repository.
4. **The suite's paths.** The code is at `/app`; `/srv/suite/openweightgym/{data,settings,keys}` are
   mounted at `/app/data`, `/app/settings` and `/app/keys`. Relative paths in the settings files hold;
   absolute ones are rewritten at the switchover (below).
5. **`owg update` and `owg restart` drive compose** after the switchover (plan step 4): update fetches the
   configured branch, verifies, builds `openweightgym:<version>-<sha>`, keeps `:previous`, runs the backup
   and migrations; restart is `docker compose up -d` and waits for `/health/ready`; `owg rollback` returns to
   `:previous`. Written with the switchover, not before, as it changes the deployment route (AGENTS.md).

## Open before the window: waking compute nodes

Turnstile wakes a sleeping compute node with a Wake-on-LAN packet broadcast to `255.255.255.255` (or
`wake_address`). From the bridge network that broadcast stays on the Docker bridge and never reaches the
LAN, and Linux does not forward a directed broadcast (`10.77.10.255`) from a container by default. So with
decision 1, waking nodes stops working unless something on the host sends the packet. Options for the owner:

- a small wake relay on the host (a systemd unit on `10.88.0.1` that sends the packet for Turnstile's
  signed request), the same answer `docs/kubernetes-plan.md` gives;
- Turnstile alone on host networking, as a recorded exception for this one reason;
- unicast Wake-on-LAN to each node's address with a permanent ARP entry on k-srv (fragile).

## Check before the window

```bash
cd ~/openWeightGym
export OWG_UID=$(id -u) OWG_GID=$(id -g) OWG_LAN_ADDRESS=10.77.10.42 APP_VERSION=$(git rev-parse --short HEAD) \
       OWG_COMMIT=$(git rev-parse HEAD) OWG_TAG=$(git describe --tags --abbrev=0)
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
6. Copy `data`, `settings` and `keys` to `/srv/suite/openweightgym/` keeping owner and modes (`cp -a`);
   the checkout's own folders stay as they are for going back.
7. In the copied settings (and only there):
   - `[turnstile]`: `host = "0.0.0.0"`, `plain_hosts = []`, `tls_hosts = ["0.0.0.0"]`,
     `tls_ports = [18442, 18443, 18444]`;
   - `[weightroom]`: `host = "0.0.0.0"`, `trusted_proxies = ["10.89.21.1"]`;
   - `toollocker_url` and any other `127.0.0.1` URL between control-node programs: the service name
     (`http://toollocker:9443`, `http://turnstile:8442`);
   - every absolute path under `/home/jpk/openWeightGym` (stores, key files, tool folders, a tool
     server's `.venv/bin/python`): the same path under `/app`.
   `scripts/` will carry the rewrite as a checked script with the switchover; until then do it by hand and
   diff the result.
8. galaxy-standards: add `[apps.openweightgym]` (port 42021) to `ops/apps.toml`, so the suite firewall and
   Postgres admit `10.89.21.0/24`; nginx keeps its upstreams `127.0.0.1:8440` and `:8442`.
9. `docker compose up -d`; wait for every service's health to read `healthy` (`docker compose ps`).
10. `curl -s http://127.0.0.1:8440/health/ready`, `:8442`, `:8443` and ToolLocker's `:9443`: each `ok`;
    `curl --cacert … https://turnstile.suite.internal:8442/health` from a suite app's container.
11. A compute node reconnects over TLS on the LAN address (Status shows it online).
12. Sign in at `auth.jpk.sh` from jpk.sh and from one suite app; the event log shows the real client address.
13. One model call of each kind through Turnstile: chat, image, audio, embeddings.
14. `owg data-fingerprint --compare ~/fingerprint-before.json`: nothing shrank or disappeared.
15. Watch the logs for ten minutes: `docker compose logs -f --since 10m`.

## Going back

`docker compose down`, then `systemctl --user enable --now weightroom turnstile toollocker`. The units read
the checkout's own `data`, `settings` and `keys`, which the switchover copied and did not change, so they
pick up where they stopped (changes made while in Docker stay in `/srv/suite/openweightgym`). Keep the
units for one release after the switchover.
