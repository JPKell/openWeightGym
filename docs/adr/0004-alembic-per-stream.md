# 4. Alembic runs every migration, one linear branch per stream

Date: 2026-12-24

## Context

Suite DATA-002 asks for Alembic: one linear history, migration files committed. openWeightGym had its own runner
(`db/migrations.py`): each component owns a *stream* of numbered migrations for its tables, recorded in each store's
`suite_schema_migrations` ledger. Phase 8 added Alembic for the front's PostgreSQL stores, but only as a wrapper:
its one revision, 0001, ran the streams, and later changes (phase 12's `suite_id` columns) went into the streams.
The compute nodes' SQLite stores (`loadcoach.db`, `spotter.db`) had no Alembic at all.

Which tables share a store is configuration, not code: the same stream sits in different stores on different
machines. `loadcoach.log` is in the front's accounts store and in every node's `loadcoach.db`, and a single-host
installation or a test can bind streams together in yet other ways.

## Decision

Owner's decision, 2026-12-24 (phase 13): Alembic runs the schema migrations on the front and on the nodes.

- **One branch per stream.** The history is one Alembic branch per stream, labelled with the stream's name and
  linear: every revision follows exactly one other, with no splits and no merges. One history per *store* would
  have had to repeat each change to a shared stream in every store's history.
- **The old streams are frozen.** Each branch starts at `<stream>_0001`, whose upgrade applies the stream's
  migrations from before Alembic (`db.schemas.STREAMS`, which never change again). It brings an older store up
  to date and stamps it, and makes a new store the same way. It is irreversible: restore the store's backup instead.
- **Every later schema change is a revision** on its stream's branch, with an upgrade and a downgrade that work on
  SQLite and PostgreSQL.
- **Each store's `alembic_version` holds one row per stream it holds.** Components still call
  `db.migrations.run` when they open their store. It checks that row with a plain SELECT and runs Alembic only
  when the stream is behind, on the caller's own connection, under the stream's migration lock. Nodes migrate their
  SQLite as they start, as before; the front's data-only role gets a `PermissionError` and `python -m db.upgrade`
  (run by `owg restart`) applies the revisions as the migrate role. Phase 8's single `0001` row is replaced by the
  per-stream rows the first time a store is migrated.
- **CI checks the history** (`python -m db.alembic_history --check`): each stream is linear, each frozen stream
  has its base and froze exactly the migrations `db.schemas` holds, and each revision after a base has a
  documented downgrade. A CI job runs the migration tests against PostgreSQL 18.

## Consequences

`sqlalchemy` and `alembic` are base dependencies on every machine. On SQLite the frozen migrations commit as they
run, as they always did; each later revision is one transaction on both engines. `db.transfer` and `db.move` give a target store the source's revisions. A new component starts its
own branch with a base revision that carries its stream's name as its label.
