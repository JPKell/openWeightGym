<!--docs
title = "Compute nodes"
summary = "Inspect and configure the exact node that owns a model or service."
order = 20
covers = ["/compute-nodes"]
-->
# Compute nodes

Inspect and configure the exact node that owns a model or service.

## Do it

1. Open **Compute nodes** and use **Find a node…** or the status filter.
2. Select the intended node and review its current settings, GPU/engine assignments and Wake policy.
3. Save only the fields intended for that node. Inspect pending/restart evidence separately from the configured value.

Choosing another node in the list shows it at once and keeps it in the address. What you have typed for a node stays
with that node while you look at another, until you save it or leave the page; a dot beside a node marks unsent
changes. Each card saves on its own, and an edit made while a save is on its way stays unsent. **Disable node**,
**Retire node** and **Rotate now** each ask a second time. While a node is not answering, the saves that must reach it
(GPUs, runtimes, its LoadCoach and Spotter settings, the machine key) are held; Wake and lifecycle still save on the
control node. Escape closes **Add a compute node**.

## Options

A permitted superuser can use **+ Add compute node → Make a pairing code**. Follow the command shown by the existing installation workflow; [Installation](/docs/operations/installation) is its maintained operating guide. When the console listens only on 127.0.0.1 behind its HTTPS proxy, the command joins at the HTTPS address you opened this page at, and the node is told to reach the gateway at the console's network address on port 8442.

### GPU & RAM policy

Each node keeps its own memory rules, under **GPU & RAM policy**:

- **GPU memory headroom** is kept free on every card, on top of what the models there were measured to use.
- **Host RAM headroom** is kept free in system memory.
- **Host RAM per GPU model** (512 MiB unless changed) is charged in system memory for each model running on cards. A model process keeps its CUDA context, buffers and runtime in system memory beside its weights; on this suite's node that is about 0.2 to 0.6 GiB per process. A model with its own **Host RAM budget** (hybrid language models, image and audio engines) is charged that budget instead. Set 0 to charge nothing.
- **Host RAM limit** caps what models may hold in system memory together: CPU models, host RAM budgets and the per-GPU-model charge.

A GPU model is not loaded unless its host charge fits. Idle CPU models are unloaded to make room for it.

### TLS between the control node and its nodes

The control node and each node can talk over TLS with certificates from the suite's own authority.

| Where | Setting | Meaning |
|---|---|---|
| Control node, `[turnstile]` | `node_ca_password_file` | The `owg-nodes` provisioner's password: this control node issues node certificates. |
| Control node, `[turnstile]` | `tls_hosts` | Add the LAN address, so nodes reach Turnstile over TLS. |
| Control node, `[machines.NAME]` | `compute`, `spotter` | `https://` URLs: Turnstile shows its own certificate and checks that the node's carries `NAME.node.suite.internal`. |
| Node, `loadcoach.toml` | `tls_cert_dir` | This node's key (made here, never sent), its certificate and `ca.pem`, the suite root, put here once. |
| Node, `loadcoach.toml`, `spotter.toml` | `tls_host`, `plain_hosts` | TLS on the LAN address for the control node; plain HTTP on `127.0.0.1` for programs on the node. |
| Node, `loadcoach.toml` | `front` | `https://` URL of Turnstile; its certificate must carry `front_tls_name` (`turnstile.suite.internal`). |

LoadCoach asks the control node for a certificate on start, when under 16 hours remain and right
after the machine wakes, signing the request with the machine key; Spotter shows the same
certificate. Until the first one arrives the node's TLS listener shows a throwaway certificate
that the control node does not trust, so the node cannot be reached: check LoadCoach's journal for
`new certificate for NAME.node.suite.internal`, and Turnstile's Event log for `node certificate-issued`
or `certificate-refused`.

## Limits and troubleshooting

A node being listed does not establish that it is answering or accepting work. Wake overrides are owned on the control node; connection listeners and key paths are read-only evidence. Retired nodes remain distinguishable from configured active nodes.

A retired node is never looked for: model saves, file inventories, node pickers, polling and scheduled work skip it, so its absence cannot block changes on the remaining nodes, and any copies it held are no longer shown or edited. Recorded history (Event log, Requests, Usage and other logs) keeps its entries and filter choices; System logs lists only nodes it can read live. A node retired while still configured can be enabled again from this page. Do not treat a successful settings save as proof of a running service change.
