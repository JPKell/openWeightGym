# Phase 8 rehearsal: k-srv's stores on PostgreSQL

Run on 2026-12-22, unattended, on copies. The live installation was not touched and still runs on SQLite.

## How it ran

- A throwaway `postgres:18` container on k-srv at 127.0.0.1:55432, one database per store, a random password
  in a 0600 file; removed with its volume afterwards.
- Each store was snapshotted with `VACUUM INTO` from a read-only connection, at `nice 19` / `ionice` idle,
  while the services kept running.
- Each snapshot went through `db/transfer.py` `copy_store` (the same verified offline copy as `owg` uses):
  table counts, sorted row hashes, the schema ledger, the audit chain, sequences and artifacts.
- Snapshots, DSN files and the password were deleted at the end. No data left the machine.

## Results

| Store | SQLite size | Rows | Snapshot (s) | Transfer and verify (s) | Result |
|---|---|---|---|---|---|
| alerts | 84 KiB | 28 | 0.0 | 0.6 | verified |
| schedules | 44 KiB | 4 | 0.0 | 0.3 | verified |
| plugins | 20 KiB | 1 | 0.0 | 0.3 | verified |
| benchmarks | 152 KiB | 42 | 0.0 | 0.5 | verified |
| chat | 140 KiB | 7 | 0.0 | 0.6 | verified |
| roles | 816 KiB | 2,195 | 0.1 | 0.7 | verified |
| accounts | 1.9 GiB | 2,530,790 | 38.9 | 461.3 | verified |

Total transfer time: 464 s. On PostgreSQL the accounts database takes 2.2 GiB. A switchover window should allow
about 10 minutes for the copy itself, most of it the accounts store (the request log).

## What it found

The first three attempts failed; each was a real bug in the transfer, now fixed with tests:

1. `loadcoach.telephone` was missing from `db/schemas.py` `STREAMS`, so any store with phone tables was refused
   as having an unknown migration (`tests/test_schema_streams.py` now checks every `migrate()` stream is listed).
2. Tables were created in alphabetical stream order, so `telephone` came before the `users` table it references.
   `creation_order` now orders streams by their foreign keys.
3. Migrations seed rows (the `sso_console` client), so the copy collided with the target's own seed. The copy now
   clears each target table inside the deferred-constraint transaction before inserting. This also fixed
   `test_postgresql_offline_grant_survives_transfer_and_is_revoked_with_its_keys`, which failed before.

## Not covered

- Compute-node stores on jpk-main (much smaller than the front's accounts store).
- Running the services against PostgreSQL. That is the phase 8 move: see "Decided for the live move" below.

## Second rehearsal: the SQLAlchemy move (2026-12-23)

The owner chose an all-new move on SQLAlchemy and Alembic (`db/move.py`, `docs/database-storage.md` → "SQLAlchemy
models, Alembic and the phase 8 move"). Run unattended on k-srv against copies; the live stores were not touched.

- A scratch environment from `uv.lock` (`postgresql`, `benchmarks`, `knowledge` extras) and a socket-only
  PostgreSQL 18 in a 0700 directory under `~/.cache`, stopped and deleted at the end with the snapshots.
- Snapshots with `VACUUM INTO` from read-only connections at `nice 19` / `ionice` idle while the services ran.
- `python -m db.move --source SNAPSHOT --target-dsn-file FILE --report FILE` for each store, one database each.

| Store | Rows | Move and verify (s) | On PostgreSQL | Result |
|---|---|---|---|---|
| alerts | 28 | 0.5 | 8 MB | verified |
| schedules | 4 | 0.3 | 8 MB | verified |
| plugins | 1 | 0.4 | 8 MB | verified |
| benchmarks | 111 | 0.3 | 8 MB | verified |
| chat | 7 | 0.4 | 8 MB | verified |
| roles | 2,193 | 0.5 | 9 MB | verified |
| accounts | 2,771,489 | 550.9 | 2,563 MB | verified, event chain 291,815 entries anchored at 1 |

The accounts snapshot took 32.5 s. A window should allow about 12 minutes for the stores (stopping or
snapshotting, then the move), most of it the request log. Every table matched by count and SHA-256, identities
continue past SQLite's high-water marks, and the ledgers are equal.

## Decided for the live move (owner, 2026-12-23)

1. **After the switchover.** `ops/postgres/new-app.sh` admits an app only with TLS (`hostssl`) from its compose
   subnet, as `postgres.suite.internal`. The front runs natively until the phase 9 switchover, so the move
   follows the switchover and the server's access rules stay as they are.
2. **One database per store**, all on the same suite PostgreSQL instance. Each store gets its own database owned
   by `openweightgym_migrate`, with the `openweightgym` runtime role limited to reading and writing rows. Each
   store keeps its own `suite_schema_migrations` ledger, and `db/` (backups, health, transfers) works unchanged
   in the `public` schema, exactly as rehearsed above. The provisioning, access rules and suite backup list the
   seven databases; this goes beyond the single database `new-app.sh` makes today. Accepted costs: no
   transaction spans two stores, connections cannot be shared between stores, and the seven backups are taken
   moments apart, as the SQLite backups are today. The alternative, one database with a schema per store, would
   have needed `db/` to work in the current schema instead of `public`, and a new rehearsal.

## Open before the live move (closed: moved 2026-12-23, `phase8-runbook.md`)

- **Acceptance.** `db/migration.py`'s smoke checks need operator-made private files (a key and a sign-in for a
  temporary acceptance account). The switch itself, with its drain, verified backups and rollback, can call
  `db/move.py` in place of `copy_store`.
