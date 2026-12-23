# Migration safety net

Phase 0 of the move to the suite standards (`~/repos/galaxy-standards/audit/migrate-openweightgym.md`).
Every later phase checks its work against these files.

| File | What it is | Made by |
|---|---|---|
| `routes.json` | Every route of every program: method, path, handler, source, abilities, what it returns | `scripts/inventory-routes.py` |
| `parity.md` | One row per page, route, setting, ability, command and background job, with the tests that cover it | `scripts/parity-ledger.py` |
| `../../tests/baseline/pages/` | Screenshots of every console page, light and dark, at 1440 and 390 px (fixture data) | `OWG_CAPTURE_BASELINE=1 pytest --browser tests/test_baseline_capture.py` |
| `../../tests/baseline/api-shapes.json` | Keys and value types (never values) of each `/v1` and `/owg` response the tests see | `OWG_CAPTURE_SHAPES=1 pytest -n 8 tests` |

Regenerate `routes.json` and `parity.md` after adding or moving a route, page, setting, ability, command or job:
`tests/test_migration_inventory.py` fails until they match the code. The ledger keeps its hand-kept columns
(Ported, Verified live, Notes) by row id. A feature whose Tests column says **none** gets a characterisation
test (`tests/test_parity_characterisation.py`, `tests/test_parity_jobs.py`) before it is ported.

`phase8-rehearsal.md` records the verified copy of k-srv's stores to PostgreSQL (timings and the bugs it found);
`phase8-runbook.md` records the live move of the front's stores to the suite's PostgreSQL (2026-12-23);
`phase9-runbook.md` is the container switchover plan; `phase11-palette-mapping.md` is the proposed palette move (Q4).

Data on a live installation is checked with `owg data-fingerprint` (see the Backups guide).
