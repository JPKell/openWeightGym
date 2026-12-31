"""Turnstile starts and answers while the NAS holding its model storage is down, says so, and recovers alone."""

import threading
import time

import pytest
from test_front_artifacts import files_of
from test_weightroom import desk, gguf, sign_in  # noqa: F401

from turnstile import storage_watch
from turnstile.artifacts import FrontFiles
from turnstile.storage_watch import StorageDown, StorageWatch


class Nas:
    """A share whose looks are counted, and that can be off or hang."""

    def __init__(self):
        self.up, self.looks, self.hold = True, 0, None

    def look(self, root):
        self.looks += 1
        if self.hold:
            self.hold.wait(10)
        if not self.up:
            raise OSError(19, "No such device")


def settle(watch, root="/nas"):
    """Wait for the look now running."""
    assert watch.looks[root].done.wait(5)


def test_a_dead_share_is_looked_at_once_however_often_it_is_asked_and_comes_back():
    nas, now = Nas(), [100.0]
    watch = StorageWatch(nas.look, lambda: now[0])
    nas.up = False
    assert [watch.available("/nas") for _ in range(50)] == [False] * 50
    assert nas.looks == 1  # a burst of looks would make systemd give up on the automount
    nas.up = True
    now[0] += storage_watch.EVERY
    watch.available("/nas")
    settle(watch)
    assert watch.available("/nas") and nas.looks == 2


def test_a_share_that_hangs_does_not_hold_up_whoever_asks():
    nas = Nas()
    nas.hold = threading.Event()
    watch = StorageWatch(nas.look)
    began = time.monotonic()
    assert watch.down({"models_folder": "/nas", "other": ""}, patience=0.1) == ["/nas"]
    assert not watch.available("/nas") and nas.looks == 1
    assert time.monotonic() - began < 2
    nas.hold.set()
    settle(watch)
    assert watch.available("/nas")


def test_a_working_share_that_stops_answering_is_noticed():
    nas, now = Nas(), [100.0]
    watch = StorageWatch(nas.look, lambda: now[0])
    assert watch.available("/nas")
    nas.hold = threading.Event()
    now[0] += storage_watch.EVERY
    assert watch.available("/nas", patience=0.05)  # one slow look is not yet an outage
    now[0] += storage_watch.SLOW
    assert not watch.available("/nas", patience=0.05)
    nas.hold.set()


def test_a_folder_made_after_it_was_missing_is_seen_at_once(tmp_path):
    watch, root = StorageWatch(), tmp_path / "models"
    assert not watch.available(str(root))
    root.mkdir()
    assert watch.available(str(root))


def test_turnstiles_files_start_with_the_share_down(monkeypatch):
    nas = Nas()
    nas.up = False
    monkeypatch.setattr(storage_watch.StorageWatch.__init__, "__defaults__", (nas.look, time.monotonic))
    files = FrontFiles(lambda: {"models_folder": "/nas", "models_storage_folder": ""}, None)
    told = files.inventory()
    assert told["files"] == [] and len(told["problems"]) == 1 and "/nas cannot be reached" in told["problems"][0]
    with pytest.raises(StorageDown, match="cannot be reached"):
        files.path("/nas/llm/a.gguf")
    assert nas.looks == 1


def test_the_console_and_readiness_say_so_until_it_is_back(desk, tmp_path):  # noqa: F811
    browser, compute, _ = desk
    compute.off = True
    sign_in(browser, "jordan")
    storage = tmp_path / "nas"
    browser.post("/settings/model-files", data={"file_machine": "front", "models_folder": str(storage)})
    gguf(storage / "llm" / "kept.gguf", general__name="Kept", general__architecture="qwen")
    shell = "/api/v1/shell?path=/status"
    assert [row["name"] for row in files_of(browser)["library"]] == ["kept.gguf"]
    assert browser.get(shell).json()["storage_down"] == []

    nas = Nas()
    nas.up = False
    files = compute.front.state.front_files
    files.storage = StorageWatch(nas.look)
    assert browser.get(shell).json()["storage_down"] == [str(storage)]
    found = files_of(browser)
    assert found["library"] == [] and "cannot be reached" in str(found)
    sign_in(browser, "pat")  # may not manage models, so is not shown the folder
    assert browser.get(shell).json()["storage_down"] == []

    files.storage = StorageWatch()
    sign_in(browser, "jordan")
    assert browser.get(shell).json()["storage_down"] == []
    assert [row["name"] for row in files_of(browser)["library"]] == ["kept.gguf"]


@pytest.mark.anyio
@pytest.mark.parametrize("down", [[], ["/nas"]])
async def test_readiness_is_degraded_not_down(down):
    import httpx
    from starlette.applications import Starlette

    from turnstile import health

    app = Starlette(routes=health.routes(lambda: 1, lambda: [], None, lambda patience: down))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        answer = await client.get("/health/ready")
    check = answer.json()["checks"]["model_storage"]
    assert answer.status_code == 200 and answer.json()["status"] == ("degraded" if down else "ok")
    assert check.get("detail") == ("storage_unavailable" if down else None) and "/nas" not in answer.text
