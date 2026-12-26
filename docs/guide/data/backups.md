<!--docs
title = "Backups and restore"
summary = "Create node-owned recovery sets, understand exclusions and find restore procedures."
order = 20
covers = ["/backups"]
-->
# Backups and restore

Create encrypted recovery sets and inspect each owning node's readiness.

## Set up recovery encryption {#setup}

Follow [Set up recovery encryption](/docs/data/backup-encryption#setup) for the complete procedure.

## Where recipients.txt goes {#recipient-location}

Follow [Where recipients.txt goes](/docs/data/backup-encryption#recipient-location) for the complete procedure.

## Create and retain backups {#recovery-sets}

[System → Backups](/backups) creates a shared set ID for the control node and compute. A manual backup runs in the background: the page shows it under **Backup jobs**, checks every three seconds while one runs, and shows the result when every selected node has finished, so a store that takes minutes no longer ends in a proxy timeout. The node pills (**All nodes** or one node) keep their choice in the address, and **Restore preview** opens a backup's recorded files, services to stop, verified stores and model weights on its owning node. Whoever started it also gets a **Backup completed** or **Backup failed** notice under Work, whether or not their long-running-work alerts are on, and through any personal notification channel they have set up. One node can run one manual backup at a time. Jobs are held by the console process: restarting WeightRoom during a backup stops it without an archive, and the job list starts empty. Scheduled backups use the same encrypted path. Each host snapshots every configured store: SQLite uses its online backup API; PostgreSQL uses `pg_dump`, a disposable restore into a temporary `suite_verify_*` database (one left by a backup stopped part-way is removed by the next backup, or by the uninstaller), and content/schema comparisons, so the store login needs `CREATEDB`: the installer grants it, and `owg repair` adds it to logins made by earlier installers. Without it the backup fails and names the login. Missing or unreachable required stores fail that host's backup.

Compressed archive bytes stream directly into age. Before publication, the host decrypts the actual ciphertext with a disposable verification key, safely extracts it, and checks the embedded inventory, file hashes, SQLite integrity and counts. The temporary private key stays in memory and is discarded; only the encrypted archive and an owner-only sidecar manifest are published under `data/backups/ID/`. Creation and rotation are serialized locally.

**Verified means the local creation-time check passed.** It does not prove your saved private key works, that an offsite copy exists, or that the application has passed a recovery drill. Both halves must pass for a verified pair. Separate stores and hosts are not one distributed transaction; drain work and stop all writers before an offline backup if you need a coordinated snapshot.

Retention keeps 0–100 encrypted sets per host; zero keeps all. Rotation follows successful local publication. A partial pair does not stop retention advancing on the successful host, so allow enough sets for outages. External copies and legacy plaintext archives are managed separately.

Keep three copies across two independent storage systems, with one offline or immutable offsite copy. Copy both encrypted halves and their manifests to storage the application account cannot modify or delete, and save ciphertext hashes independently. Schedule backups for the data loss you can tolerate; test full recovery monthly and after key/storage changes. See [CISA's encrypted, offline backup guidance](https://www.cisa.gov/sites/default/files/publications/CISA_MS-ISAC_Ransomware%20Guide_S508C.pdf).

**Temporary plaintext and metadata**

Snapshots and verification files exist briefly inside private temporary directories. Use encrypted host/recovery disks and encrypted swap. Normal completion and handled errors remove temporary files; interruption may require administrator cleanup. Deletion does not guarantee secure erasure on SSDs or snapshots. The sidecar contains paths, hashes and counts, not raw credentials; it is operational metadata, not independent proof of provenance. The full manifest is also encrypted inside the archive.

## Protected data and exclusions {#protected-data}

| Data | Recovery handling |
| --- | --- |
| Configured account/application stores | Encrypted, including password verifiers, authenticator seeds, permissions, conversations, requests and durable job grants. Treat archives as credential-bearing private data. |
| Settings and saved image/audio assets | Included. Recognized inline secret fields in ordinary settings are refused. Secrets pasted into histories or other retained data remain part of those stores. |
| Credentials the app keeps (`keys/`, or the folder `OWG_KEYS_DIR` names): machine, SSO signing and provider keys | Encrypted with the rest (ADR 0003), so a lost disk does not mean pairing nodes and entering credentials again. Node TLS (`keys/tls/`) is left out: the control node issues a new certificate within hours. So is a key reached through a link. |
| Deploy-time secrets (`/srv/suite/secrets/openweightgym/`), environment files, runtime CLI tokens and cookie-signing secret | Excluded. Deploy-time secrets are restored from sops (`sudo scripts/deploy.sh openweightgym` in `suite-secrets`). Services regenerate runtime tokens; users sign in again. |
| Model weights | Excluded. Compute records stable identities, paths, sizes, known hashes and inferred Hugging Face sources. Recover and verify weights separately. |

Archives have no browser download endpoint. Manifest viewing and backup creation require `manage-settings`. Files are mode 0600 beneath mode 0700 directories; permissions do not isolate processes using the same service account or protect against root.

## Copies off the machine {#offsite}

A recovery set on the disk it protects is lost with that disk. Two things take each set further:

- **Node archives come to the control node.** Right after a compute node's backup verifies (a scheduled backup, or **Back up selected nodes**), the control node fetches its encrypted archive over the signed node connection and keeps it under `data/backups/nodes/NODE/ID/`, with the same number of sets as the backup keeps. Only ciphertext moves, and its bytes must match the manifest's `archive_sha256`; a copy that cannot be made is noted in the schedule's history and the event log (`backup` `copy-failed`), and the node's own set is unaffected.
- **The suite's nightly job copies the control node's newest sets** to the NAS, the USB disk and the VPS (galaxy-standards `ops/backup/suite-backup.sh`, 02:30). It runs `scripts/suite-backup-hook.sh`, installed under two names, so that a node that missed its backup is a failure of its own in the job's status (Weight Room → Apps) without costing that night's copy of the control node. A set older than 26 hours counts as missed.

Install the hook on the control node, as root, once (and again when `scripts/suite-backup-hook.sh` changes):

```sh
sudo install -d -m 0755 /etc/suite/backup.d
sudo install -m 0755 scripts/suite-backup-hook.sh /etc/suite/backup.d/openweightgym.sh
sudo install -m 0755 scripts/suite-backup-hook.sh /etc/suite/backup.d/openweightgym-nodes.sh
echo "OWG_DATA=$PWD/data" | sudo tee /etc/suite/backup.d/openweightgym.conf
```

For the archives to be readable with the suite's offline backup key, use the suite's public recipient as each machine's `recipients.txt` (`/etc/suite/backup-recipients.txt` on the control node; it holds only the public key). Schedule a daily backup of the control node and every compute node (Schedules → Backup) early enough to finish before 02:30; it wakes a sleeping node.

## Data fingerprints {#fingerprints}

`owg data-fingerprint` prints what one installation holds, without changing it: for every SQLite store under `data/`, each table's row count and a SHA-256 of its rows; for each folder under `data/`, plus `models/` and `keys/`, the number of files, their total size and a SHA-256 of their names and sizes; and a hash of each `settings/*.toml` file. Stores open read-only, so a running service is not disturbed and no journal file is created. Key files are counted, never read.

```sh
owg data-fingerprint --output before.json   # on the control node, and again on each compute node
owg data-fingerprint --compare before.json after.json
```

`--content` also hashes the contents of the files under `data/` and `models/` (slow on model folders; key folders are still only counted). `--compare` lists each table or folder that changed and marks one that shrank or disappeared `LOST?`; it exits 1 when anything did. Take a fingerprint before and after a deploy that moves data, and check every `LOST?` line before going on. A fingerprint is not a backup: take a [backup](#recovery-sets) first.

## Verify and restore {#restore}

Follow [Verify and restore](/docs/data/restore#restore) for the complete procedure.

## Planned reinstall {#identities}

Follow [Planned reinstall](/docs/data/restore#identities) for the complete procedure.

## Older archives and key rotation {#legacy}

Existing `archive.tar.gz` files remain plaintext. They are labeled `legacy-unencrypted`, excluded from protected recovery points and preserved outside automatic encrypted retention. New encryption does not protect old copies or filesystem snapshots.

Create and test an encrypted replacement before retiring an old recovery point. If historical data must remain, encrypt its old archive with age on a trusted machine, test decryption, and retain its original manifest. The offline tool accepts its embedded legacy schema, but manually wrapping an archive does not upgrade its server verification record. Remove plaintext copies and address snapshots under your storage policy after proving recovery.

For key rotation, generate a new private key off-server, replace public recipients on each host and test a new pair. Keep previous private keys separately while archives addressed to them exist. If a key is compromised, restrict access and re-encrypt retained data for a new key; rotation cannot protect ciphertext already stolen.
