# Phase 9 runbook: the control node in Docker

Status: **switched over 2026-12-23** (the owner said go): k-srv's Weight Room, Turnstile and ToolLocker
run in Docker from `openweightgym:0.3.2-6bc5eef`; the record is at the end. Phase 8 follows it instead of preceding it
(owner, 2026-12-23): the suite database admits apps only from their container networks, so the stores
move to PostgreSQL, one database each, once the front runs here. The containers keep the SQLite stores
until then.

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
3. **No git in the runtime image.** Corrected 2026-12-23: ToolLocker's code tool did run git (status, log,
   diff, grep) on the checkout; the rehearsal found it, and the owner removed the code tool from the
   repository rather than add git (CHANGELOG). git only labelled the version (the Components page and the voice
   gateway's status); the build records the commit and tag in `OWG_COMMIT`/`OWG_TAG` and both labels read
   them when there is no repository.
4. **The suite's paths.** The code is at `/app`; `/srv/suite/openweightgym/{data,settings,keys}` are
   mounted at `/app/data`, `/app/settings` and `/app/keys`. Relative paths in the settings files hold;
   absolute ones are rewritten at the switchover (below).
5. **`owg update` and `owg restart` drive compose** after the switchover (plan step 4): update fetches the
   configured branch, verifies, builds `openweightgym:<version>-<sha>`, keeps `:previous`, runs the backup
   and migrations; restart is `docker compose up -d` and waits for `/health/ready`; `owg rollback` returns to
   `:previous`. Written with the switchover, not before, as it changes the deployment route (AGENTS.md).

6. **One network namespace for the four programs** (2026-12-23, found while preparing the window). Weight
   Room, ToolLocker and the voice gateway join Turnstile's (`network_mode: service:turnstile`) on the
   bridge network. They reach one another at `127.0.0.1` exactly as on one host (Weight Room's door to
   Turnstile, Turnstile's `toollocker_url`, ToolLocker's extraction and docs addresses), and Turnstile's
   trust in its own machine's address (`/loadcoach/sign-in`) means the same programs it meant before.
   Separate namespaces would have needed each of those addresses changed and that trust reworked. So
   Turnstile's service publishes every port, and restarting Turnstile restarts the others.

## Waking compute nodes

Settled for k-srv (2026-12-23): its one node's `wake_address` is that node's own address
(`10.77.10.84`), not a broadcast. A unicast packet leaves the bridge through the host's NAT exactly as it
left the host before, using the host's neighbour entry for that address (the same dependence as before).
The options below are for a broadcast `wake_address`.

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

A rehearsal runs the three containers on copies (`VACUUM INTO` snapshots of the stores, the settings
rewritten by `scripts/compose-settings.py`) on an `internal` network, so they cannot reach the compute
nodes or send anything, and checks each one's `/health/ready` from inside.

## Switchover (model requests and sign-in pause for its length)

1. Check that no benchmark run, generation or call is in progress (Status, `nvidia-smi` on each node, the
   journals' `POST /v1`).
2. `owg data-fingerprint --output ~/fingerprint-before.json`.
3. `systemctl --user stop weightroom turnstile toollocker`, then `systemctl --user disable` them (not deleted).
4. Final backup, verified (the built-in control node backup, `data/backups`).
5. Remove `[servers.code]` from the checkout's `settings/toollocker.toml` (backed up beside it): the code
   tool is gone. Then `sudo install -d -o jpk -g jpk -m 0750 /srv/suite/openweightgym`, and copy `data`, `settings` and `keys`
   there with `cp -a` (owner and modes kept). The checkout's own folders stay as they are, for going back.
6. `.venv/bin/python scripts/compose-settings.py --settings /srv/suite/openweightgym/settings
   --from-root ~/openWeightGym`, read what it prints, then again with `--apply`. Only the copy changes.
7. The suite's nightly backup hook reads the new data: `OWG_DATA=/srv/suite/openweightgym/data` in
   `/etc/suite/backup.d/openweightgym.conf`. The suite firewall already admits `10.89.0.0/16` to
   `10.88.0.1`; the `[apps.openweightgym]` entry in galaxy-standards `ops/apps.toml` (Postgres) comes with
   phase 8.
8. The receipt: `container=compose`, `suite_dir=/srv/suite/openweightgym`, `lan_address=10.77.10.42`.
9. `owg update; owg restart`: the image for the checkout's commit, then the containers, healthy.
10. `curl -s http://127.0.0.1:8440/health/ready`, `:8442`, `:8443`, and `:9443` from inside the namespace:
    each `ok`; `https://turnstile.suite.internal:8442/health` from a suite app's container.
11. A compute node reconnects over TLS on the LAN address (Status shows it online).
12. Sign in through the console and from one suite app; the event log shows the real client address.
13. One model call of each kind through Turnstile: chat, image, audio, embeddings.
14. `owg data-fingerprint --compare ~/fingerprint-before.json AFTER`: nothing shrank or disappeared.
15. Watch the logs for ten minutes: `owg logs -f`.

## Going back

`docker compose down`, remove `container=compose` from the receipt, then
`systemctl --user enable --now weightroom turnstile toollocker`, and put `OWG_DATA` back in the backup hook. The units read
the checkout's own `data`, `settings` and `keys`, which the switchover copied and did not change, so they
pick up where they stopped (changes made while in Docker stay in `/srv/suite/openweightgym`). Keep the
units for one release after the switchover.

*Closed 2026-12-26 (1.0.2):* the units were kept through 1.0.0 and 1.0.1 and are now removed from k-srv
(`weightroom`, `turnstile` and `toollocker` user units; a copy is in `~/owg-retired-units-2026-12-26`).
Going back is `owg rollback`, one image.

## Switchover record (2026-12-23)

- 09:40 rehearsal on copies, on an `internal` network: found ToolLocker's code tool needing git (the
  owner removed the tool, `d3ddf1e`), Weight Room racing Turnstile for the accounts store (the joined
  services now wait for Turnstile's health) and ToolLocker unable to start without `/etc/machine-id`
  (the host's is mounted, `beeb24d`). The second rehearsal: all three healthy, no restarts, no errors.
- 10:09 idle checked (no benchmark run, no model call for ten minutes, both GPUs empty); units stopped and
  disabled; `~/fingerprint-before.json`; every store snapshotted with `VACUUM INTO` and
  `integrity_check` ok in `~/owg-switchover-snapshots-20261223T100910/`, beside the verified 01:00 backup.
- 10:10 `[servers.code]` removed from the checkout's ToolLocker settings (backup beside it); `data`,
  `settings` and `keys` copied to `/srv/suite/openweightgym` (`diff -r` identical, modes kept); settings
  rewritten; the suite backup hook's `OWG_DATA` repointed; the receipt marked `container=compose`.
- 10:13 `owg update; owg restart`: `openweightgym:0.3.2-beeb24d`, all healthy in 21 s.
- Checks: `/health/ready` ok on 8440, 8442–8444 and ToolLocker's 9443; TLS on `10.88.0.1` and the LAN
  with the suite CA; the compute node online (Turnstile ready, models ok); `owg.jpk.sh` sign-in page
  200 and the OIDC discovery document at `auth.jpk.sh`; two suite apps reach Turnstile from their own
  containers; the event log keeps real client addresses (10.77.10.42 and 10.77.10.84 through nginx);
  no error and no restart in any container. The fingerprint compare lost nothing: three expired SSO
  rows (a challenge 13 minutes past, a session three hours past and its refresh token) were pruned at
  start.
- The Apps page could not reach the apps on the host's `127.0.0.1`; all 18 answer at their public
  `URL/health/ready`, which the settings rewrite now sets (`6bc5eef`, deployed 10:19).
- 10:55, after the owner gave the acceptance account its own password: sign-in through Turnstile
  (201), and one call of each kind with its session key: chat (qwen3.5-9b-q8, exact answer), embeddings
  (qwen3-embedding-0.6b-q8, 1024 dimensions), an SDXL image (512×512 PNG, 7.7 s), speech
  (kokoro-82m-bf16, WAV) and its transcription back (Whisper-med: "The front now runs in Docker.").
  The owner's own console sign-ins after the switchover are in the event log from their real address
  (10.77.10.84, with `at_front_from`). Containers still healthy, no restarts, no errors.

After this the checkout's own `data`, `settings` and `keys` are no longer live: the containers use
`/srv/suite/openweightgym`. They stay for going back while the units are kept (one release).
