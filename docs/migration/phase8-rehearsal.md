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
- Running the services against PostgreSQL. That is the phase 8 move, which needs the owner present.
