# 3. Credentials the app makes stay with the app

Date: 2026-12-22

## Context

The suite keeps secrets in sops (`suite-secrets`): written by hand, deployed by `deploy.sh` into a root-owned,
read-only folder, read through `*_FILE` variables (galaxy-standards `docs/secrets.md`). That fits secrets fixed at
deploy time. Most of openWeightGym's are not: the running app creates or replaces them. Pairing makes machine keys
and node certificates, the Compute nodes page rotates machine keys on a schedule, the issuer rotates its signing
keys, and people type cloud, notification, telephone, mail and download credentials into write-only console fields.
The app cannot write into sops, and moving those there would break each of these features.

## Decision

Owner's decision, 2026-12-21 (phase 6 of the migration):

- **Deploy-time secrets go into sops** (`apps/openweightgym.sops.yaml`): Weight Room's own key, the node CA
  provisioner password and the authenticator seed key, later the database URL (phase 8) and the OIDC client
  secret (phase 10). Settings name their files in `/srv/suite/secrets/openweightgym/`.
- **Credentials the app makes and keeps stay in one owner-only folder**, `keys/`, or the folder `OWG_KEYS_DIR`
  names. Compute nodes keep their machine key and TLS files there and get nothing from sops.
- **Console-entered credentials are encrypted at rest** when they move into PostgreSQL in phase 8. Until then
  they are owner-only files. Phase 6 encrypts only the authenticator seeds (in their column, with the
  deploy-time key).

## Consequences

Two places hold secrets, and `SECURITY.md` lists every one with where it lives and how it is rotated. sops is
the deploy-time secrets' copy. `keys/` goes into the age-encrypted backups (owner's decision, 2026-12-22), except
node TLS, which the control node issues again; each node's archive is copied to the control node and from there by
the suite's nightly job to the NAS, USB disk and VPS. Without that, a lost `keys/` folder would mean pairing the
nodes again and entering the console credentials again. Ignore rules
(`.gitignore`, `.dockerignore`) exclude both, with `.env` files, `*.key`, `*.pem` and databases. This departure is
reviewed at every standards release, and again when phase 8 encrypts the console credentials.
