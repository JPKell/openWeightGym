"""Whether the control node's model storage can be reached, without waiting for it.

Model storage is often a network share. While its server is down, one look at the folder can take half a
minute, and a burst of looks makes systemd give up on its automount for good. So everything that uses
model storage asks here first: one look at a time, on its own thread, and no look at all while the last
one says it is down and is recent. When the share comes back, the next look finds it.
"""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field

EVERY = 30.0  # seconds an answer is good for
PATIENCE = 2.0  # seconds a first look may hold up whoever asks
SLOW = 10.0  # seconds after which a look still running means the folder is not answering


class StorageDown(ValueError):
    """Model storage cannot be reached now; the text says so to the person who asked."""


def message(root: str) -> str:
    """What the app says while a model storage folder cannot be reached."""
    return (
        f"Model storage at {root} cannot be reached. Check that the NAS or drive is on and mounted on the control node. "
        "Everything else keeps working, and the files return by themselves when it is back."
    )


@dataclass
class Look:
    """The last answer for one folder, and the look now running."""

    up: bool | None = None
    at: float = 0.0
    began: float | None = None
    done: threading.Event = field(default_factory=threading.Event)


def reach(root: str) -> None:
    """Open the folder and read its first entry, which mounts an automount; raises OSError if it cannot."""
    with os.scandir(root) as entries:
        next(entries, None)


class StorageWatch:
    """Remembers for each model storage folder whether it answered, and looks again in the background."""

    def __init__(self, look: Callable[[str], None] = reach, clock: Callable[[], float] = time.monotonic) -> None:
        """`look` raises OSError for a folder that cannot be reached; tests pass their own."""
        self.look, self.clock = look, clock
        self.looks: dict[str, Look] = {}
        self.lock = threading.Lock()

    def available(self, root: str, patience: float = PATIENCE) -> bool:
        """Whether the folder answers. Waits at most `patience` for a look, and never while the last one said it is down."""
        with self.lock:
            state = self.looks.setdefault(root, Look())
            now = self.clock()
            if state.began is None and (state.up is None or now - state.at >= EVERY):
                state.began, state.done = now, threading.Event()
                threading.Thread(target=self._run, args=(root, state), name="model-storage", daemon=True).start()
            done, down = state.done, state.up is False
        if not down:
            done.wait(patience)
        with self.lock:
            if state.began is not None and (state.up is None or self.clock() - state.began >= SLOW):
                state.up = False  # still waiting for it: say it is down, and let the look finish
            return bool(state.up)

    def _run(self, root: str, state: Look) -> None:
        """One look, whose answer replaces the last."""
        up: bool | None = True
        try:
            self.look(root)
        except FileNotFoundError:
            up = None  # no such folder: cheap to ask, so the next caller asks again and sees one just made
        except OSError:
            up = False
        with self.lock:
            state.up, state.at, state.began = up, self.clock(), None
            state.done.set()

    def down(self, roots: dict[str, str], patience: float = PATIENCE) -> list[str]:
        """The configured folders that cannot be reached now."""
        return [root for root in dict.fromkeys(roots.values()) if root and not self.available(root, patience)]
