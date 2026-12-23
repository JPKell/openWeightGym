# Phase 8 runbook: the front's stores on the suite's PostgreSQL

Status: **moved 2026-12-23** (the owner said go). k-srv's seven front stores live in their own databases on
the suite's PostgreSQL 18 (`postgres.suite.internal:5434`), one per store (owner, 2026-12-23; the reasons
are in `phase8-rehearsal.md`). Compute nodes keep SQLite. The layout and the two roles are described in
`docs/database-storage.md`, "The front's stores on the suite server".

## The procedure

1. **Code**, deployed first with `owg update; owg restart` (image `openweightgym:0.3.2-e0d1fd9`, later
   `6b14747`, `687558e`): the data-only runtime role, `db.upgrade`, the suite's DSN form, `postgresql-client-18`
   and `PGSSLMODE=verify-full` with the suite CA mounted.
2. **Provisioning**, as root on k-srv, with galaxy-standards `ops/postgres/new-app.sh openweightgym --databases
   accounts,roles,chat,benchmarks,plugins,alerts,schedules,verify --owner 1000:1000`. This makes the eight
   databases owned by `openweightgym_migrate`, the `openweightgym` runtime role, one `hostssl` line for
   `10.89.21.0/24`, and the address files in `/srv/suite/secrets/openweightgym/` (0400 jpk). Both roles were
   checked from a container over verified TLS before the move.
3. **The move** (a one-off script run as jpk, stopping at the first error):
   - `owg stop`; copy the seven SQLite files (with their WAL) and `weightroom.toml` to
     `~/owg-phase8-snapshots-<UTC>/`; checkpoint each WAL and run `integrity_check`.
   - For each store, smallest first: `docker compose run --rm --no-deps -T turnstile python -m db.move --source
     data/<store>.db --target-dsn-file …/database_url_migrate_<store> --report data/phase8-move-<store>.json`,
     then require `state = verified` in the report.
   - Switch each `[databases.stores.<store>]` to `engine = "postgresql"` with `dsn_file` and `migrate_dsn_file`.
     Later, `verify_database = "openweightgym_verify"` was added to each.
   - `owg restart`, which runs `db.upgrade` first.
   - On any error, put the settings back if they were switched and `owg restart` on the untouched SQLite files.
4. **Acceptance**, the same calls as phase 9 through the acceptance account.

## Record (2026-12-23, times UTC)

- 22:41: the first attempt stopped at the first store. The suite's `template1` gives every new database
  `pg_stat_statements`, whose two views sit in `public`, and `db.move` refused the "non-empty" target. The
  script restarted the front on SQLite at once (down about 2 minutes). Fixed in `6b14747`: objects owned by an
  extension do not count.
- 22:47:02–22:56:04: the second attempt, **9 minutes down**. Every store was verified by count and SHA-256 per
  table, the event chain, identities and the ledger:

  | Store | Rows | Seconds |
  |---|---:|---:|
  | schedules | 7 | 0.4 |
  | plugins | 1 | 0.4 |
  | alerts | 28 | 0.5 |
  | benchmarks | 204 | 0.6 |
  | chat | 10 | 0.5 |
  | roles | 2,177 | 0.7 |
  | accounts | 2,966,897 | 463.8 |

- After the restart:
  - All three containers were healthy with no restarts, and every port answered `/health/ready`.
  - Every program connects as `openweightgym`, and the store health report shows all seven reachable.
  - There were no errors in the logs.
  - The SQLite files are unchanged since the stop.
- Acceptance at 22:57 passed:
  - sign-in 201;
  - chat (qwen3.5-9b-q8): exact answer;
  - embeddings: 1024 dimensions;
  - SDXL: 512×512 PNG;
  - kokoro: WAV;
  - Whisper: exact transcription.
  
  The 17 new events landed in Postgres, and the hash chain checks over all 292,094 links.
- Backups: OWG's trial restore needs a temporary database, which the data-only role may not create (found after the move).
  Commit `687558e` restores instead into `openweightgym_verify` as the migrate role and empties it after.
  - Rerunning `new-app.sh` with `verify` rotated both roles' passwords; the programs read the files at each
    connection.
  - The live trial dumped and restore-checked every store, accounts included: 2,971,375 rows, 169 MB, 117 s.
  - The scheduled 01:00 backup is the first real one.

## Going back

The SQLite files as they were at the stop and the settings before the switch are in
`~/owg-phase8-snapshots-20261223T224702Z/` on k-srv, and `data/*.db` is unchanged. Putting `weightroom.toml`
back and running `owg restart` returns to SQLite, but **loses everything written since 22:56 UTC**. Prefer a
fix forward, or copy the newer rows back first: `db/transfer.py` moves a PostgreSQL store to SQLite. Remove the
snapshots and the SQLite stores only with the owner's OK, after one release.
