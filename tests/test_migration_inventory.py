"""The migration's route inventory and parity ledger stay current (docs/migration, phase 0).

Adding, moving or removing a route means running scripts/inventory-routes.py and scripts/parity-ledger.py;
a route or page without a test that names it gets one (tests/test_parity_characterisation.py at least).
"""

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def script(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_route_inventory_lists_every_route_the_code_declares():
    inventory = script("inventory-routes")
    current = {(row["program"], row["method"], row["path"]) for row in inventory.weightroom_routes() + inventory.declared_routes()}
    written = {
        (row["program"], row["method"], row["path"]) for row in json.loads((ROOT / "docs/migration/routes.json").read_text())["routes"]
    }
    assert (sorted(current - written), sorted(written - current)) == ([], []), "run scripts/inventory-routes.py"


def test_every_route_and_page_in_the_ledger_has_a_test():
    ledger = script("parity-ledger")
    rows = ledger.rows(ledger.test_corpus())
    routes = json.loads((ROOT / "docs/migration/routes.json").read_text())["routes"]
    assert sum(row["section"].startswith("Routes") for row in rows) == len(routes)
    missing = [row["id"] for row in rows if (row["section"] == "Pages" or row["section"].startswith("Routes")) and not row["tests"]]
    assert missing == [], "name these in a test (tests/test_parity_characterisation.py at least)"
    listed = {
        line.split("|")[1].strip().strip("`")
        for line in (ROOT / "docs/migration/parity.md").read_text().splitlines()
        if line.startswith("| `")
    }
    assert {row["id"] for row in rows} == listed, "run scripts/parity-ledger.py"
