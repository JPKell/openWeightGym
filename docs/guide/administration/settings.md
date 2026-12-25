<!--docs
title = "General settings"
summary = "Find, change, reset and transfer settings across the right owning nodes."
order = 10
covers = ["/settings", "/settings/requests", "/settings/retention", "/settings/alerts", "/settings/limits", "/settings/downloads", "/settings/machine", "/settings/history", "/settings/security"]
-->
# General settings

Find, change, reset and transfer settings across the right owning nodes.

## Before you start

Use [settings-management access](/docs/system/abilities#ability-manage-settings). Meanings and shipped defaults live in the [Settings reference](/docs/operations/settings-reference); current policy behavior is in [Settings policies and restarts](/docs/operations/settings-policy).

## Do it

1. Choose the settings page for the task, then use search or **Changed only** to find a field.
2. Review its owning program/node and change status, edit it and save. Reset an override to resume the file/default value.
3. Review **Settings history** for a single-change revert, or use **Transfer settings → Preview import** and **Confirm import** for a validated transfer.

## Options

| Page | Use |
|---|---|
| **General settings** | Platform service switches, presentation and site-wide defaults. |
| **Requests and queue** | Request admission and routing policies. |
| **Retention and privacy** | Retained data and built-in backup policy. The event log is kept 365 days by default (Event log retention); **Prune the event log** removes entries older than a number of days, once, and leaves the setting as it was. |
| **Alerts and notifications** | Operational thresholds, delivery configuration and status. |
| **Security and sign-in** | Password, key, session and sign-in failure policy. |
| **Uploads and limits** | Content bounds for new work. |
| **Downloads and credentials** | Node-owned provider credentials and transfer admission. |
| **Machine configuration** | Read-only connection/source evidence and compatibility information. |
| **Settings history** | Recorded changes, guarded revert and secret-free transfer. |

On **General settings**, what you type in **Find a setting** and the **Changed only** switch are kept in
the page's address, so a bookmark or a shared link opens the same filtered view. Each section saves its
own settings with its **Save** button; a field you have changed and not saved is marked **Not saved**,
and stays as you typed it while you work in other sections. **Changed only** shows those fields too. A
value outside a field's limits is pointed out before anything is sent, and a value a service refuses is
shown under its field. **Model file locations** sets each node's model storage path: choose the node,
then save. An empty time zone shows as **Not set · the default**. The page needs JavaScript.

**Requests and queue**, **Retention and privacy**, **Alerts and notifications**, **Security and sign-in**,
**Uploads and limits** and **Video settings** work the same way: the same search, **Changed only**, sections
and saves. Each also lists **Per-node settings**, what every compute node holds for that page's settings,
with a link to the node on Compute nodes. **Alerts and notifications** keeps each channel's credential
write-only: **Save credential** replaces it, a blank field keeps it, and **Remove…** asks a second time. A
credential the control node refuses is marked beside its field. **Prune the event log** also asks a second
time before it removes anything.

**Machine configuration** shows one node's file values read-only. Choose the node; the search and **Changed
only** narrow the values, and all three are kept in the address.

**Settings history** lists every recorded change and reads it again every 15 seconds; what you type into
**Import JSON** stays while it does. **Revert change** and **Confirm import** each ask a second time.

**Downloads and credentials → Download node** lists the control node and every configured compute node. Choosing a node shows its own download settings and credentials at once (the **Choose node** button is gone) and keeps it in the address; a section saves on that node. Save each provider credential on its own; a refused one is marked beside its field. To download onto the control node, first set its storage folder under **General settings → Model file locations**; download destinations come from configured storage.

**Security and sign-in → Connection security** shows how Turnstile listens. These settings are
file-only (`[turnstile]` in the control node's `settings/weightroom.toml`) and need a Turnstile
restart:

| Setting | Meaning |
|---|---|
| `plain_hosts` | Addresses plain HTTP listens on, at every port. Empty: `host` alone. |
| `tls_host` | Address the HTTPS listeners take, on the same ports (the suite's `10.88.0.1`). Plain HTTP must not also take it. |
| `tls_cert_dir` | Folder with `cert.pem`, `key.pem` and `ca.pem` from the suite certificate authority. A renewed certificate is loaded within a minute, without a restart; open connections and streams carry on. |
| `tls_client_names` | Client certificate names let in, such as `jot.suite.internal`. Empty: any certificate from the suite authority. |
| `tls_require_client_certificate` | Turn away HTTPS clients without a suite certificate. API keys are checked either way. |
| `tls_proxy_names` | Certificate names of reverse proxies (the suite's `api-proxy.suite.internal`) whose `X-Real-IP` is believed. Their requests reach `/v1` and `/owg` only; an address that sends four times **Sign-in failures before lockout** wrong keys within the sign-in window is refused for the sign-in lockout time. |
| `tls_hosts` | More than one TLS address (the suite address and the LAN address compute nodes use); replaces `tls_host`. |
| `node_ca_password_file`, `node_ca_provisioner`, `node_ca_url` | Let this control node issue compute-node certificates with the `owg-nodes` provisioner (see [Compute nodes](/docs/administration/compute-nodes)). |
| `proxy_unsafe_per_minute` | Changes (POST, PUT, PATCH, DELETE) one key may make each minute through such a proxy; 0 turns the ceiling off. |

Turnstile notes in its journal, once each, which certificate a new HTTPS client came with
(`TLS client jot.suite.internal from …`), so a move to client certificates can be checked before
they are required.

## Limits and troubleshooting

**Waiting for restart** records a pending setting; saving alone does not make it effective. Use the existing node-scoped restart control only after reviewing active work and its confirmation. Blank credential submissions retain saved values; use the explicit remove action to delete one. Saved credentials stay hidden. File-only settings remain read-only in the console.
