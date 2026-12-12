# Kubernetes deployment plan

Status: **proposed, 2026-12-11. Nothing here is implemented.** Native installations, the
installer and the established `owg update; owg restart` route are unchanged. Kubernetes becomes
an optional way to run parts of the suite, adopted one phase at a time. This plan records the
owner's direction from a design conversation and the code facts that shape it; it is not a guide.

## Decisions so far

| Topic | Direction |
|---|---|
| Distribution | kubeadm, not k3s. |
| Public entry | The existing VPS reverse proxy routes to the cluster instead of the native control node. |
| Order | Control node programs ("front": console, Turnstile, ToolLocker, voice gateway) first; compute nodes later. |
| Main GPU node | Stays a native systemd installation outside the cluster, reachable on the LAN, keeping Wake-on-LAN, power control, service restarts, logs and every engine. |
| Pod compute nodes | Optional lightweight extra machines: live voice and small CPU text or embedding models first. API speech and transcription follow the cgroup work in Phase 4. |
| Installer | Kubernetes is an optional integration beside the existing three machine choices, not a replacement. |
| Front copies | Recommended: one front pod that fails over between two or three workers (active/standby). Active/active is optional and last. Not yet decided by the owner. |

## Where the suite stands

What already helps:

- The [Docker qualification harness](../tests/docker/qualification/compose.yaml) runs every front
  program and three compute nodes from one image, with per-node volumes, an optional NVIDIA
  overlay and an optional PostgreSQL profile. The programs already run in containers.
- Every service speaks HTTP or WebSockets. Browser and desktop voice use WebSockets; Twilio uses
  webhooks and a WebSocket media stream. Only Wake-on-LAN uses UDP.
- A compute node is a `[machines.NAME]` entry: an address and a per-machine key. The console does
  not care how a node runs. CPU-only nodes already run this way ([CPU workers](cpu-embedding-hosts.md)).
- Settings changed in the app live in the database, over each program's TOML file.
- All seven front stores (accounts, roles, chat, benchmarks, plugins, alerts, schedules) go
  through the database registry and can be bound to PostgreSQL ([database storage](database-storage.md)).
- Sign-in sessions and lockout counters are stored in the accounts store. Schedules claim each
  occurrence atomically. Batches resume after a restart. Model installs keep checkpoints.

What blocks or degrades a Kubernetes deployment:

| Gap | Where | Effect in a pod |
|---|---|---|
| No production image or entrypoint | [qualification service](../tests/docker/qualification/service.py) | The harness seeds throwaway credentials on start. |
| systemd restarts | `restart_later` in [pairing.py](../weightroom/pairing.py) | Pairing writes settings, then calls `systemctl --user restart`; nothing restarts. |
| systemd and journal views | `systemctl`/`journalctl` in [spotter](../spotter/app.py), [components.py](../loadcoach/components.py) | Components, System logs, Power and restart buttons fail or show nothing. |
| Delegated memory cgroup | `delegated_parent` in [engine_memory.py](../loadcoach/engine_memory.py) | Image (`mirrorwall`), audio.cpp (speech, cloning, music, ASR), whisper.cpp and Strata refuse to start. llama.cpp works without it. |
| Pairing addresses | pairing handler in [weightroom/app.py](../weightroom/app.py) | A node is recorded at its request's source address (NAT under Kubernetes). The node is told the front is at `lan_address()` or the request host: the pod's address or the public domain. |
| Derived ports | `base` in [turnstile/nodes.py](../turnstile/nodes.py) | A node's voice port is its API port plus a fixed offset, so NodePorts must keep that offset. |
| Port-based routing | `pass_on` in Turnstile, listeners in [voice/gateway.py](../voice/gateway.py) | Behaviour depends on the local port a request arrives on; every listener needs its own port end to end. |
| Wake-on-LAN | `wake` in [turnstile/app.py](../turnstile/app.py) | A UDP broadcast from a pod normally never reaches the LAN. |
| Host telemetry | Spotter, [host_memory.py](../loadcoach/host_memory.py) | `/proc/meminfo` and hwmon show the host, not the pod's limit. |
| Files written at runtime | settings and `keys/` | Pairing rewrites `weightroom.toml` and creates keys: a writable volume, not a ConfigMap. |
| Single-copy background work | Turnstile and console lifespans | Node polling, key rotation, component checks, install checkpoints and alert watching run in every copy. Matters only for active/active. |

## Target architecture

```mermaid
flowchart TD
    Internet["Browsers, API clients, Twilio"] -->|HTTPS| VPS["VPS reverse proxy"]
    VPS -->|"tunnel, per-host ports"| LB["MetalLB LAN address"]
    subgraph Cluster["kubeadm cluster: 2-3 workers"]
        LB --> Front
        subgraph Front["Front pod (1 replica)"]
            WR["weightroom :8440"]
            TS["turnstile :8442-8445"]
            TL["toollocker 127.0.0.1:9443"]
            VG["voice-gateway :8446 :8447 :8081"]
        end
        Front --> PG["PostgreSQL (CloudNativePG)"]
        Front --> NFS["Shared volume: settings, keys, assets, backups"]
        PodNode["Optional pod node: loadcoach + voice + spotter"]
    end
    Front -->|"LAN :8442/:8444/:8445"| GPU["Native GPU node (systemd)"]
    Front --> PodNode
    GPU -->|"accounts, events"| LB
    PodNode -->|"accounts, events"| LB
```

| Listener | Port | Reached by |
|---|---|---|
| Console | 8440 | VPS |
| API (OpenAI-compatible) | 8442 | VPS, compute nodes |
| MCP tools | 8443 | VPS |
| Monitor passthrough | 8444 | Console |
| Voice passthrough | 8445 | Voice gateway |
| Voice gateway, browser | 8446 | VPS |
| Voice gateway, desktop app | 8447 | LAN |
| Voice gateway, Twilio public listener | 8081 | VPS |

## Phase 0: cluster foundation

- [ ] kubeadm with containerd, cgroup v2 and the systemd cgroup driver; swap off on every node.
- [ ] One control-plane machine is acceptable for Phase 1. Failover (Phase 2) needs three
  control-plane machines behind a shared address, for example kube-vip. With one, running pods
  survive its loss but nothing can be rescheduled.
- [ ] A network plugin (Calico, Cilium or Flannel) whose pod and service ranges overlap neither the
  LAN nor the Tailscale range. Calico's example range is a common 192.168 block.
- [ ] MetalLB in layer-2 mode with a reserved address pool; the front gets a fixed address.
- [ ] Storage: the NFS CSI driver against the NAS for the shared volume. The NAS currently exports
  SMB; confirm it can export NFS. SMB locking suits neither SQLite nor PostgreSQL.
- [ ] PostgreSQL through CloudNativePG on local disks, with replicas on separate workers.
- [ ] An image registry the nodes can pull from (in the cluster, on the NAS or hosted).
- [ ] An uptime check from the VPS against the console and the API. The front is the alerting
  system, so its own outage raises no alert.
- [ ] A test cluster on spare machines or VMs. Never kind, k3d or other privileged containers on
  the owner's desktop: privileged containers crashed that session on 2026-11-03.

## Phase 1: the front in one pod

Code:

- [ ] Production image and entrypoint: one program per container, reading its settings folder
  from the volume, with no seeding. The image records its commit so Components and `owg version`
  report what is running.
- [ ] An advertised gateway address setting that pairing gives new nodes, instead of
  `lan_address()` or the request host.
- [ ] Restarts without systemd: outside systemd, pairing and restart-tier settings ask the program
  to exit cleanly so the kubelet restarts it.
- [ ] Components and System logs say the front is managed by Kubernetes instead of showing
  systemctl or journal errors.
- [ ] `owg update` and `owg restart` gain a Kubernetes branch for the front (set the image, roll the
  Deployment, wait for readiness); `owg status`, `logs` and `doctor` follow. **Needs the owner's
  explicit approval**, because it changes the established deployment route (see AGENTS.md).

Manifests:

- [ ] Namespace; a Deployment with one replica and the `Recreate` strategy, so two pods never open
  the same stores during a rollout.
- [ ] Four containers sharing the pod network and one volume (settings, keys, data), as the harness
  shares its `front` volume. ToolLocker listens only on loopback, so it must share Turnstile's pod.
- [ ] An init container that copies settings onto the volume on first start only.
- [ ] Memory limits matching the native units (ToolLocker 2 GiB, voice gateway 2 GiB) and readiness
  probes, including `/turnstile/ready`.
- [ ] A LoadBalancer Service on the fixed MetalLB address with every listener above and
  `externalTrafficPolicy: Local`, so the VPS's address reaches the app.

Settings and proxy:

- [ ] `trusted_proxies` lists only the VPS tunnel address; `secure = true`. A wrong list makes every
  visitor share one address, so ten failed sign-ins lock out everyone.
- [ ] The VPS proxy passes `Host`, `X-Forwarded-For`, `X-Forwarded-Proto` and WebSocket upgrades,
  sets no short read timeout (models can think for minutes before the first token) and allows
  large uploads. If an Ingress is added later, ingress-nginx defaults to 1 MB bodies and 60-second
  reads and replaces forwarded headers unless told otherwise.
- [ ] If the VPS reaches the homelab over Tailscale, put the MetalLB address on the tailnet with the
  Tailscale Kubernetes operator or a subnet route.
- [ ] Wake-on-LAN: give Turnstile host networking, or add a small sender outside the cluster.
  Owner decision.

Migration from the native front:

1. Take and verify a fresh encrypted backup of the native front.
2. Optionally move the front stores to PostgreSQL on the native install first, with the
   [migration procedure](database-storage.md#configure-a-migration), so that step is proven alone.
3. Stop the native front services with `owg stop`; leave them installed.
4. Copy settings, keys and data onto the pod's volume. Keep the keys so nodes still trust the front.
5. Start the pod and run the acceptance checks below.
6. Point each compute node's `front` setting at the MetalLB address and restart its LoadCoach with
   `owg restart`.
7. Switch the VPS upstream to the MetalLB address.

Rollback: stop the pod, start the native services, restore the VPS upstream and each node's
`front` setting. Any writes made while the pod ran are lost unless the stores are copied back.

Acceptance:

- [ ] Sign in through the public address; the event log shows each visitor's own address.
- [ ] A streamed chat completion longer than 60 seconds and a large image upload complete.
- [ ] An MCP tool call on 8443, a browser voice call and, if configured, a Twilio call succeed.
- [ ] A batch run in someone's name completes on the native GPU node; its events reach the front.
- [ ] Pairing a test node hands out the advertised address.
- [ ] Killing each container restarts it; deleting the pod restores service within a minute.
- [ ] The running image's commit matches the intended one (a successful rollout alone is not proof).

## Phase 2: front failover across workers

- [ ] Bind all seven front stores to PostgreSQL. Production has run only SQLite so far; PostgreSQL
  was verified in isolated qualification, so qualify it on this install first.
- [ ] Settings, keys, asset folders and backups on the shared NFS volume.
- [ ] Keep a Deployment, never a StatefulSet: Kubernetes does not replace a StatefulSet pod on an
  unreachable worker until that worker is confirmed gone.
- [ ] Tolerations of about 30 seconds for `node.kubernetes.io/not-ready` and `unreachable`.
- [ ] Three control-plane machines.
- [ ] Acceptance: power off the worker running the front, time the recovery, and confirm batches
  resume, installs recover and no committed data is lost.

Expected failure behaviour:

| Failure | Kubernetes response | Gap |
|---|---|---|
| A program crashes | Container restarted by the kubelet | Seconds |
| Pod replaced (update) | New pod after the old one stops | Under a minute plus image pull and migrations |
| Worker dies, default settings | Node unreachable after about 40-50 s, eviction after 300 s | About six minutes |
| Worker dies, Phase 2 settings | Eviction after about 30 s; NFS mounts at once | About a minute and a half |

While the front is down: in-flight requests and voice calls fail; compute keeps its account list
for 60 seconds, then work in someone's name waits or is refused; compute spools event log
entries and sends them later; unanswered batch requests resume; only the latest missed schedule
occurrence runs; backups and file distributions in progress stop and must be started again;
sign-in sessions survive; no Wake packets are sent.

## Phase 3: optional pod compute nodes

- [ ] One StatefulSet with one replica per pod node. Each copy is its own machine with its own
  identity, key, models and settings, so nodes are added by name, never by scaling a replica count.
- [ ] Containers: LoadCoach, voice and Spotter sharing the pod network, as the harness pairs them.
  The voice service needs a local LoadCoach for its conversation model.
- [ ] A volume for state and models; Spotter's file port or the NAS `storage_mount` for model copies.
- [ ] A LoadBalancer address per node with the standard ports, avoiding the NodePort offset problem.
- [ ] Console-side registration: write `[machines.NAME]` with the node's address and keep its key
  in a Secret mounted into the pod. Join codes are not used through the cluster's NAT.
- [ ] No Wake settings; a host RAM limit set in the console, because telemetry shows host memory.
- [ ] Installer: a fourth machine choice, "Kubernetes node", run on the console or wherever
  kubectl reaches the cluster. `owg update` and `owg restart` also roll pod nodes, so the owner's
  commands stay the same (subject to the same approval as Phase 1).
- [ ] Scope: live voice (sherpa-onnx recognition and Kokoro synthesis run in-process) and CPU text
  or embedding models. Components, System logs and Power stay degraded for these nodes.
- [ ] Acceptance: a voice session falls through to the pod node when the preferred node is full;
  embeddings route to it; a model installs onto it.

## Phase 4: speech, transcription and image engines in pods

- [ ] A container mode for engine memory: inside a container with a finite memory limit and no
  delegated cgroup, treat the pod limit as the engine budget instead of refusing to start.
- [ ] Until then, the stopgap is the harness's approach: `SYS_ADMIN` (not privileged) plus a cgroup
  remount, which needs a relaxed Pod Security level for that namespace.
- [ ] GPU pod nodes through the NVIDIA GPU Operator, requesting whole GPUs.
- [ ] Optional: kubelet-backed Components and logs for pod nodes.

## Phase 5: pod nodes started on demand

- [ ] Extend the wake path: a node whose wake target is a Kubernetes StatefulSet is scaled to one
  replica instead of being sent a magic packet. The existing wait bounds, timeouts and retries apply.
- [ ] An idle timeout scales it back to zero; alerts treat a scaled-down node as asleep, not failed.
- [ ] RBAC limited to scaling the named StatefulSets.

## Phase 6 (optional): active/active front

Only after Phases 1-2 have run well, and only for the console and API:

- [ ] Leader election (a Kubernetes Lease or a database lease) for Turnstile's node polling, key
  rotation, component checks, install checkpoints and plugin controller, and the console's alert
  watcher. Two copies rotating one node's key could leave node and front disagreeing.
- [ ] Job state for backups, file distributions and extractions in the database, or sticky routing.
- [ ] Cookie affinity at the VPS proxy for the console, MCP and voice. Kubernetes' client-address
  affinity would pin everyone to one copy, because every request arrives from the VPS.
- [ ] The voice gateway stays a separate single-replica Deployment.
- [ ] Restart-tier settings and pairing restart every copy; backup restores stop every copy.
- [ ] One Wake sender. Turnstile's in-flight limit becomes per copy.

## Risks

- Sleeping machines and Kubernetes workers do not mix: a sleeping worker goes NotReady and its pods
  are evicted. Machines that sleep stay native and outside the cluster.
- kubeadm upkeep: certificates expire after a year unless an upgrade renews them; upgrades are
  manual, one minor version at a time.
- PostgreSQL has not yet run the production stores.
- Every phase that moves a running service must verify the effective image and live behaviour,
  per the deployment rules in AGENTS.md.

## Open decisions

1. Approve `owg update` / `owg restart` driving Kubernetes rollouts for the front, and later for pod
   nodes. Required before Phase 1 ships.
2. Active/standby only, or active/active later.
3. Whether the NAS can export NFS.
4. Where images are kept, and whether they are published.
5. Wake sender: Turnstile with host networking, or a native relay.
6. One or three control-plane machines from the start.
7. How long the stopped native front is kept as a rollback after migration.

## Documentation to update as phases land

[Installation](installation.md) (machine choice, ports, pairing, `owg`), [operations](operations.md),
[database storage](database-storage.md) for PostgreSQL in production, the operations guides under
`docs/guide/operations/`, and the deployment workflow in AGENTS.md once the owner approves the route.
The [app-builder API brief](guide/api/app-builder.md) changes only if a client-facing route or header does.
