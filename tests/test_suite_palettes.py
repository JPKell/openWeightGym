"""The console's palettes move to the suite's 16 themes (phase 11, owner's decision 2026-12-22)."""

import json
import re
from pathlib import Path

from db import migrate
from db.database import Database
from db.schemas import SETTINGS
from loadcoach.setting_catalog import LEGACY_PALETTES, PALETTES, get
from db.migrations import apply_frozen

ROOT = Path(__file__).resolve().parents[1]


def test_a_saved_site_default_moves_once_to_the_theme_it_became(tmp_path):
    """Migration 3 maps old values by the approved table, including old IDs that are also suite IDs."""
    database = Database.sqlite(tmp_path / "accounts.db", "accounts")
    connection = database.connect()
    apply_frozen(database, connection, "loadcoach.settings", SETTINGS[:2])
    for program, value in (("weightroom", "slate"), ("frontdesk", "carbon-cyan")):
        connection.execute("INSERT INTO settings_changed VALUES (?,?,?,?,?)", (program, "default_palette", json.dumps(value), "admin", 1.0))
    connection.execute("INSERT INTO settings_changed VALUES (?,?,?,?,?)", ("weightroom", "site_name", json.dumps("W"), "admin", 1.0))
    connection.commit()
    migrate(database, connection, "loadcoach.settings", SETTINGS)
    saved = {
        (program, name): json.loads(value) for program, name, value in connection.execute("SELECT program,name,value FROM settings_changed")
    }
    assert saved == {
        ("weightroom", "default_palette"): "harbour",
        ("frontdesk", "default_palette"): "slate",
        ("weightroom", "site_name"): "W",
    }


def test_the_picker_and_the_setting_list_the_same_sixteen_suite_themes():
    """The catalogue and the browser's table of old palettes (web/src/shell/theme.ts) agree; every old palette has a
    destination among the 16 (the picker is @jpkell/ui's ThemePicker)."""
    script = (ROOT / "web/src/shell/theme.ts").read_text()
    assert len(PALETTES) == 16 and get("weightroom", "default_palette").default == "harbour"
    assert set(LEGACY_PALETTES.values()) <= set(PALETTES) and len(LEGACY_PALETTES) == 17
    legacy = dict(
        re.findall(r"'?([a-z-]+)'?: '([a-z]+)'", script.split("export const LEGACY: Record<string, string> = {", 1)[1].split("};", 1)[0])
    )
    assert legacy == LEGACY_PALETTES


def test_the_shipped_defaults_start_on_the_catalogue_theme():
    import tomllib

    root = Path(__file__).resolve().parents[1]
    shipped = tomllib.loads((root / "settings/defaults/weightroom.toml").read_text())
    assert shipped["default_palette"] == get("weightroom", "default_palette").default == "harbour"
    example = (root / "settings/examples/weightroom.toml").read_text()
    assert '# default_palette = "harbour"' in example
