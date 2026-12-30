"""The dispatcher outlives servers that are stopped on purpose, and its end is seen in LoadCoach's health."""

import asyncio
import logging
from types import SimpleNamespace

import httpx
import pytest

from loadcoach import runner as runner_module
from loadcoach.config import Config
from loadcoach.probes import Probes
from loadcoach.runner import Lock, Refusal, Runner, Server, Ticket
from test_app import CARDS, fake_llama_server, gateway, in_an_empty_folder, model  # noqa: F401


class SlowGroup:
    """A process group whose wrapper has exited while the rest of its tree is still being ended."""

    closed = False

    def __init__(self, process, fails=False):
        self.process, self.fails = process, fails
        self.exited, self.finish = asyncio.Event(), asyncio.Event()

    def members(self):
        return {}

    async def stop(self, seconds):
        self.process.returncode = -15
        self.exited.set()
        await self.finish.wait()
        if self.fails:
            raise RuntimeError("fixture cleanup failed")
        self.closed = True


class Node:
    """A runner with its dispatcher going, and one loaded server that is slow to clean up."""

    def __init__(self, program, state="probing", fails=False):
        config = Config(
            models={"small": model("s.gguf"), "big": model("b.gguf")},
            gpus=CARDS,
            llama_server=program,
            nvidia_smi="no-such-program",
            model_idle_minutes=0,
        )
        self.events = []
        self.client = httpx.AsyncClient()
        self.runner = Runner(config, self.client, note=lambda kind, what, **facts: self.events.append((what, facts.get("model"))))
        self.process = SimpleNamespace(pid=-1, returncode=None)
        self.group = SlowGroup(self.process, fails)
        self.server = Server("small", CARDS, config.models["small"], process=self.process, owned_group=self.group, **{state: True})
        self.runner.servers["small"] = self.server

    async def __aenter__(self):
        self.dispatcher = asyncio.create_task(self.runner.dispatch())
        return self

    async def __aexit__(self, *_):
        self.group.fails = False
        self.group.finish.set()
        self.dispatcher.cancel()
        await asyncio.gather(self.dispatcher, return_exceptions=True)
        await self.runner.stop_all()
        await self.client.aclose()

    async def tick(self):
        """Let the dispatcher read the line, as its one-second timer would."""
        self.runner.wake.set()
        for _ in range(10):
            await asyncio.sleep(0.01)

    async def admits(self, name="big"):
        """The next request is loaded for and let in."""
        ticket = await asyncio.wait_for(self.runner.acquire(Ticket(name, "next", "here", "normal")), 10)
        assert ticket.server.model == name and ticket.server.ready
        self.runner.release(ticket)

    def keep(self):
        """The server as a probe's, kept with the lock on the GPUs for its task's next sample."""
        probes = Probes(self.runner, lambda: False, lambda _: True)
        lock = self.runner.lock = Lock("token", "owner", "probe", 86400, False, True, until=float("inf"))
        probes.kept = dict(
            task="run",
            key="",
            server=self.server,
            lock=lock,
            ticket=Ticket(None, "owner", "probe", "low", wants=lock),
            watch=asyncio.create_task(asyncio.sleep(60)),
            at=0,
        )
        return probes


@pytest.mark.parametrize("state", ["probing", "ready"])
@pytest.mark.parametrize("way", ["drop_kept", "listed"])
def test_dispatch_leaves_a_server_being_stopped_to_its_stopper(fake_llama_server, state, way):  # noqa: F811
    async def scenario():
        async with Node(fake_llama_server, state) as node:

            async def stop_while_listed():
                """A stopper that takes the name off only afterwards."""
                await node.runner.stop(node.server)
                del node.runner.servers["small"]

            stopping = asyncio.create_task(node.keep().drop_kept() if way == "drop_kept" else stop_while_listed())
            await asyncio.wait_for(node.group.exited.wait(), 5)
            assert node.server.dead() and not stopping.done()
            await node.tick()  # the window: exited, and still being cleaned up
            assert not stopping.done() and node.server in node.runner.reservations()
            node.group.finish.set()
            await asyncio.wait_for(stopping, 5)
            await node.tick()
            assert not node.dispatcher.done()
            assert not node.runner.reservations() and node.runner.lock is None
            assert "died" not in [what for what, _ in node.events]
            await node.admits()

    asyncio.run(scenario())


def test_failed_probe_cleanup_keeps_its_reservation_but_not_the_lock(fake_llama_server):  # noqa: F811
    async def scenario():
        async with Node(fake_llama_server, fails=True) as node:
            stopping = asyncio.create_task(node.keep().drop_kept())
            await asyncio.wait_for(node.group.exited.wait(), 5)
            await node.tick()
            node.group.finish.set()
            with pytest.raises(RuntimeError, match="cleanup failed"):
                await asyncio.wait_for(stopping, 5)
            await node.tick()
            assert not node.dispatcher.done() and node.runner.lock is None
            assert node.server in node.runner.retiring and "small" not in node.runner.servers
            assert node.runner.status()["stopping"][0]["cleanup_failed"]
            assert "died" not in [what for what, _ in node.events]

            # An unload that cannot finish is refused, and what is behind it still gets its turn.
            with pytest.raises(Refusal, match="could not be unloaded"):
                await asyncio.wait_for(node.runner.acquire(Ticket(None, "owner", "here", "normal")), 5)
            assert node.server in node.runner.retiring
            node.group.fails = False
            node.runner.release(await asyncio.wait_for(node.runner.acquire(Ticket(None, "owner", "here", "normal")), 5))
            assert not node.runner.retiring
            await node.admits()

    asyncio.run(scenario())


@pytest.mark.parametrize("fails", [False, True])
def test_a_server_that_dies_on_its_own_is_logged_once(fake_llama_server, fails):  # noqa: F811
    async def scenario():
        async with Node(fake_llama_server, "ready", fails) as node:
            node.process.returncode = -9
            node.group.finish.set()
            await node.tick()
            await node.tick()
            assert node.events.count(("died", "small")) == 1
            assert not node.dispatcher.done() and "small" not in node.runner.servers
            assert (node.server in node.runner.retiring) is fails
            if not fails:
                await node.admits("small")

    asyncio.run(scenario())


def test_dispatch_logs_an_unexpected_error_and_goes_on(fake_llama_server, monkeypatch, caplog):  # noqa: F811
    monkeypatch.setattr(runner_module, "DISPATCH_RETRY_SECONDS", 0.05)

    async def scenario():
        async with Node(fake_llama_server) as node:
            node.group.finish.set()
            await runner_module.retire(node.runner, node.server)
            works, passes = node.runner.evict_idle_cpu, []

            async def broken():
                passes.append(1)
                raise KeyError("fixture")

            node.runner.evict_idle_cpu = broken
            node.runner.wake.set()
            await asyncio.sleep(0.5)
            assert not node.dispatcher.done() and 3 <= len(passes) <= 11  # it retries, and pauses between
            assert not node.runner.dispatch_healthy()
            node.runner.evict_idle_cpu = works
            await node.admits()
            assert node.runner.dispatch_healthy()

    with caplog.at_level(logging.ERROR, logger="owg.runner"):
        asyncio.run(scenario())
    assert any("dispatch failed" in line.message and line.exc_info for line in caplog.records)


@pytest.mark.parametrize("how", ["exited", "failing"])
def test_health_is_down_when_requests_are_not_dispatched(fake_llama_server, how):  # noqa: F811
    with gateway(fake_llama_server) as caller:
        compute = caller.compute
        compute = getattr(compute, "app", compute)

        async def ready():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=compute), base_url="http://127.0.0.1") as client:
                return await client.get("/health/ready")

        async def end():
            compute.state.dispatcher.cancel()
            await asyncio.wait({compute.state.dispatcher})

        before = caller.portal.call(ready)
        assert before.status_code == 200 and before.json()["checks"]["dispatcher"]["status"] == "ok"
        if how == "exited":
            caller.portal.call(end)
        else:
            with pytest.MonkeyPatch.context() as patch:
                patch.setattr(Runner, "dispatch_healthy", lambda self: False)
                after = caller.portal.call(ready)
        if how == "exited":
            after = caller.portal.call(ready)
        assert after.status_code == 503 and after.json()["status"] == "down"
        assert after.json()["checks"]["dispatcher"]["detail"] == "dispatcher_unavailable"
