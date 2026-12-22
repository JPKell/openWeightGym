<!--docs
title = "Settings, data and privacy"
summary = "Understand file defaults, saved overrides and private retained data."
order = 40
covers = []
-->
# Settings, data and privacy

Settings combine deployment files with validated saved overrides.

## Where settings come from

Committed `settings/defaults/NAME.toml` is the base, host-local `settings/NAME.toml` overrides it, and saved Web changes override applicable site-editable fields. An environment variable named for the file overrides both: `OWG_WEIGHTROOM__PORT=8450` sets `port` in `weightroom.toml`, and `OWG_WEIGHTROOM__TURNSTILE__PORTS="[8442, 8443]"` sets `ports` in its `[turnstile]` table (`__` between levels; `voice-gateway.toml` is `OWG_VOICE_GATEWAY__`). A key the file holds as text takes the value as written; numbers, `true`/`false` and lists are written as in TOML. Tables such as `[machines]`, `[groups]` and `[databases]` stay in the file. A secret comes only from a file: set the `…_FILE` key to its path, never the secret itself. A variable that cannot be used stops the program with a line naming it. The variables come from `settings/NAME.env` beside each file, then from the process environment, which wins. `owg settings export-env` (`--dry-run` to see first) moves a machine's plain keys there, with their comments, and keeps a backup of the TOML; the tables stay in the TOML. Once a file has its `.env`, the installer, pairing and `owg nas` write such keys to it, and backups and identity bundles include it. Edit either file by hand and restart the program. Each program logs once at start which keys it still reads from the TOML file; after the export that list is empty. The suite-standards migration (phase 6) removes the TOML fallback later. `.env.example` at the top of the checkout lists every variable, commented out at its shipped default, with what it does (`scripts/env-example.py` writes it from `settings/defaults/`). The [settings reference](/docs/operations/settings-reference) shows keys, defaults and meanings without reading live deployment files.

Use [General settings](/docs/administration/settings) for search, changes, restart notices, history and override transfer. [Settings policies and restarts](/docs/operations/settings-policy) owns live/restart behavior, credential controls, sign-in and notification contracts. [Compute nodes](/docs/administration/compute-nodes) owns node administration.

## Secrets and keys

A setting never holds a secret; a `…_file` setting names the file that does. There are two kinds:

- **Deploy-time secrets** (Weight Room's own key, the node CA provisioner password, the key that encrypts authenticator seeds, `totp_key`): kept encrypted with sops in the suite's `suite-secrets` repository and written on the front by `sudo scripts/deploy.sh openweightgym` to `/srv/suite/secrets/openweightgym/` (owner root, group of the service account, mode 0440). Point the setting at the file there, for example `OWG_WEIGHTROOM__KEY_FILE=/srv/suite/secrets/openweightgym/weightroom_key` in `settings/weightroom.env`. To rotate one: `sudo scripts/set.sh openweightgym NAME`, commit and push, deploy, `owg restart`. Backups and identity bundles leave these files out: sops is their copy.
- **Credentials the app makes and keeps** (machine and node keys, node TLS, the SSO signing key, and the cloud, notification, telephone and download keys entered in the console): in the owner-only `keys/` folder, or the folder `OWG_KEYS_DIR` names. Backups encrypt them with the rest, except node TLS, which is issued again ([Backups](/docs/data/backups#protected-data)).

If the installer finds `key_file` pointing at a missing file outside `keys/`, it stops and says to deploy the secrets rather than minting a second key.

## Data and privacy

Host settings, `keys/` and runtime `data/` are private. Accounts/application history belong to the control node; model files/runtime state belong to their compute nodes. [Stores and ownership](/docs/data/stores) and [Backups](/docs/data/backups) describe recovery boundaries.

Collection/workflow sources are owner-scoped. Capture, conversation expiry and backup schedules follow saved policy. Permitted no-log work is excluded from request history; it does not erase earlier records. Hosted access and spending checks apply; sensitivity can prevent offload. A cost estimate differs from recorded cost, and an advisory allowance is not a reservation.

See [My account](/docs/web-app/my-account) for personal privacy controls and [Allowances](/docs/administration/allowances) for spending policy.
