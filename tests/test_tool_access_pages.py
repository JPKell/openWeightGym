"""The site's side of milestone 73: tool levels and tool sets on System → Tools, and the tools a group and an account are shown."""

import json

from loadcoach.log import Log
from loadcoach.settings import Changes, said
from test_weightroom import desk, sign_in  # noqa: F401  the fixture, used by name


def test_tool_levels_and_tool_sets_are_changed_on_the_tools_page(desk, tmp_path):  # noqa: F811
    browser, switch, _ = desk
    changes = switch.front.state.console_settings.changes
    database = changes.db.database
    config = {"call_timeout": 30, "servers": {"nas": {"url": "http://nas:9100/mcp", "key_file": "k", "level": "sensitive", "description": "the NAS"}},
              "toolsets": {"reading": {"tools": ["nas__*"]}}, "tool_levels": {}}  # fmt: skip
    changes.seen("toollocker", said(config, {}, {}))
    log = Log(database)
    log.db.execute("CREATE TABLE tool_schemas (tool TEXT PRIMARY KEY, schema TEXT NOT NULL)")
    for name in ("nas__read_file", "nas__list_folder"):
        log.db.execute("INSERT INTO tool_schemas VALUES (?, ?)", (name, json.dumps({"name": name})))
    sign_in(browser, "jordan")

    found = browser.get("/api/v1/tools").json()
    server = next(row for row in found["servers"] if row["name"] == "nas")
    assert server["description"] == "the NAS" and server["level"] == "sensitive"
    assert server["target"] == "http://nas:9100/mcp" and found["toolsets"] == {"reading": ["nas__*"]}
    assert {tool["name"]: (tool["server_level"], tool["level"]) for tool in found["tools"]} == {"nas__list_folder": ("sensitive", ""), "nas__read_file": ("sensitive", "")}

    saved = browser.post("/api/v1/tools", json={"do": "levels", "levels": {"nas__read_file": "normal", "nas__list_folder": ""}})
    assert saved.json()["said"].startswith("Saved.") and Changes(database).of("toollocker")["tool_levels"] == {"nas__read_file": "normal"}

    browser.post("/api/v1/tools", json={"do": "toolsets", "sets": {"reading": ["nas__read_file", "nas__list_folder"], "code": ["code__*", "files__read_file"]}})
    assert Changes(database).of("toollocker")["toolsets"] == {"reading": {"tools": ["nas__read_file", "nas__list_folder"]}, "code": {"tools": ["code__*", "files__read_file"]}}
    browser.post("/api/v1/tools", json={"do": "toolsets", "sets": {"reading": ["nas__*"]}})
    assert Changes(database).of("toollocker")["toolsets"] == {"reading": {"tools": ["nas__*"]}}

    bad_name = browser.post("/api/v1/tools", json={"do": "toolsets", "sets": {"reading": ["nas__*"], "Bad Name": ["x"]}})
    empty = browser.post("/api/v1/tools", json={"do": "toolsets", "sets": {"reading": []}})
    assert bad_name.status_code == empty.status_code == 422 and "needs at least one tool" in empty.json()["error"]["message"]
    assert browser.post("/api/v1/tools", json={"do": "levels", "levels": {"nas__read_file": "secret"}}).status_code == 422
    assert browser.post("/api/v1/tools", json={"do": "other"}).status_code == 400
    sign_in(browser, "pat")
    assert browser.post("/api/v1/tools", json={"do": "levels", "levels": {"nas__read_file": "normal"}}).status_code == 403


def test_a_group_and_an_account_are_shown_the_tools_typed_on_their_pages(desk):  # noqa: F811
    browser, _, users = desk
    sign_in(browser, "jordan")
    browser.post("/api/v1/groups", json={"name": "readers"})
    group = browser.get("/api/v1/groups?name=readers").json()["group"]
    assert group.get("tools", "*") == "*"  # so its page starts with Every tool on

    saved = {"do": "save", "priority": "normal", "max_sensitivity": "normal", "every": True}
    browser.post("/api/v1/groups/readers", json={**saved, "tools": "nas__*\ncode__search, files__read_file"})
    assert users.groups.stored("readers")["tools"] == ["nas__*", "code__search", "files__read_file"]
    browser.post("/api/v1/groups/readers", json={**saved, "tools": "nas__*", "every_tool": True})
    assert users.groups.stored("readers")["tools"] == "*"

    pat = browser.get("/api/v1/users?name=pat").json()
    assert pat["group"].get("tools", "*") == "*"  # so its page says its group is shown every tool
    can = [row["name"] for row in pat["ticks"] if row["ticked"]]
    browser.post("/api/v1/users/pat", json={"do": "save", "can": can, "add_tools": "", "remove_tools": "code__diff\nnas__secret"})
    assert users.own("pat") == {"remove_tools": ["code__diff", "nas__secret"]}
    browser.post("/api/v1/users/pat", json={"do": "save", "can": can, "priority": "high", "remove_tools": "code__diff\nnas__secret"})  # the page sends its tools with its limits
    assert users.own("pat") == {"remove_tools": ["code__diff", "nas__secret"], "priority": "high"}
