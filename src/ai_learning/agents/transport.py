"""Golutra-inspired CLI transport primitives: normalized events, ANSI stripping,
deterministic file change tracking, active process registry, and async subprocess streaming.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import signal
from collections import deque
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

# 4 MiB line buffer so huge NDJSON payloads (e.g. full markdown note writes in tool_use)
# never trigger asyncio.LimitOverrunError.
SUBPROCESS_STREAM_LIMIT = 4 * 1024 * 1024

CliEventType = Literal[
    "cli_meta",
    "status",
    "tool_event",
    "token",
    "file_changed",
    "done",
    "error",
]

StatusPhase = Literal["starting", "thinking", "tool", "writing", "done"]
ToolStatus = Literal["running", "done"]

# Comprehensive ANSI escape sequence stripper (CSI, OSC, DCS/APC/PM, 2-char ESC, charset).
_ANSI_OSC_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
_ANSI_CSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_ANSI_DCS_RE = re.compile(r"\x1b[P^_][^\x1b]*(?:\x1b\\)")
_ANSI_CHARSET_RE = re.compile(r"\x1b[()#%*+\-./][0-9A-Za-z]")
_ANSI_SINGLE_RE = re.compile(r"\x1b[@-Z\\-_]")


def strip_ansi(text: str) -> str:
    """Strip CSI, OSC, DCS, charset, and single-char ANSI escape sequences cleanly."""
    if not text or "\x1b" not in text:
        return text
    cleaned = _ANSI_OSC_RE.sub("", text)
    cleaned = _ANSI_CSI_RE.sub("", cleaned)
    cleaned = _ANSI_DCS_RE.sub("", cleaned)
    cleaned = _ANSI_CHARSET_RE.sub("", cleaned)
    cleaned = _ANSI_SINGLE_RE.sub("", cleaned)
    return cleaned


class CliEvent(BaseModel):
    """Normalized streaming event emitted by every local CLI driver."""

    event: CliEventType
    data: dict[str, Any] = Field(default_factory=dict)

    def to_sse(self) -> str:
        return f"event: {self.event}\ndata: {json.dumps(self.data, ensure_ascii=False)}\n\n"


def make_cli_meta_event(
    cli: str,
    label: str,
    session_id: str | None = None,
    resumed: bool = False,
    model: str = "",
    model_label: str = "",
) -> CliEvent:
    clean_model = (model or "").strip()
    clean_label = (model_label or "").strip() or clean_model
    return CliEvent(
        event="cli_meta",
        data={
            "cli": cli,
            "label": label,
            "session_id": session_id,
            "resumed": resumed,
            "model": clean_model,
            "model_label": clean_label,
            "cli_model": clean_model,
            "cli_model_label": clean_label,
        },
    )


def make_status_event(phase: StatusPhase, label: str) -> CliEvent:
    return CliEvent(event="status", data={"phase": phase, "label": label})


def make_tool_event(tool: str, summary: str, status: ToolStatus = "running") -> CliEvent:
    return CliEvent(
        event="tool_event",
        data={"tool": tool, "summary": summary, "status": status},
    )


def make_token_event(delta: str) -> CliEvent:
    return CliEvent(event="token", data={"delta": strip_ansi(delta)})


def make_file_changed_event(
    path: str | Path,
    filename: str,
    content: str,
    *,
    subject: str | None = None,
) -> CliEvent:
    data: dict[str, Any] = {"path": str(path), "filename": filename, "content": content}
    if subject is not None:
        data["subject"] = subject
    return CliEvent(event="file_changed", data=data)


def make_done_event(
    text: str,
    session_id: str | None = None,
    note_updated_on_disk: bool = False,
    model: str = "",
    model_label: str = "",
) -> CliEvent:
    clean_model = (model or "").strip()
    clean_label = (model_label or "").strip() or clean_model
    return CliEvent(
        event="done",
        data={
            "text": text,
            "session_id": session_id,
            "note_updated_on_disk": note_updated_on_disk,
            "model": clean_model,
            "model_label": clean_label,
            "cli_model": clean_model,
            "cli_model_label": clean_label,
        },
    )


def make_error_event(detail: str, **extra: Any) -> CliEvent:
    data: dict[str, Any] = {"detail": strip_ansi(detail).strip() or "未知错误"}
    for key, value in extra.items():
        if value is not None:
            data[key] = value
    return CliEvent(event="error", data=data)


# ---------------------------------------------------------------------------
# Golutra-Style Deterministic File Change Tracker
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class FileSnapshot:
    exists: bool
    mtime_ns: int
    sha256: str


class ChangeTracker:
    """Deterministic file state tracker recording `(exists, mtime_ns, sha256)`.

    Snapshots the target Obsidian Markdown note before a CLI run and verifies
    whether the file actually changed on disk (mid-run or post-run) without
    ever guessing from CLI prose.
    """

    def __init__(self, target_path: Path | str) -> None:
        self.target_path = Path(target_path)
        self.initial_state: FileSnapshot = self.snapshot()
        self._last_state: FileSnapshot = self.initial_state

    def snapshot(self) -> FileSnapshot:
        """Capture `(exists, mtime_ns, sha256)` for `target_path`."""
        try:
            if not self.target_path.exists() or not self.target_path.is_file():
                return FileSnapshot(exists=False, mtime_ns=0, sha256="")
            stat = self.target_path.stat()
            raw = self.target_path.read_bytes()
            digest = hashlib.sha256(raw).hexdigest()
            return FileSnapshot(exists=True, mtime_ns=stat.st_mtime_ns, sha256=digest)
        except OSError:
            return FileSnapshot(exists=False, mtime_ns=0, sha256="")

    def check(self, *, update_baseline: bool = True) -> tuple[bool, str | None]:
        """Compare current disk state against the last recorded baseline.

        Returns `(changed, fresh_content)`:
        - `(False, None)` if the file content & existence are unchanged.
        - `(True, content)` if created or modified on disk.
        - `(True, None)` if an existing file was deleted.
        """
        current = self.snapshot()
        prev = self._last_state

        if current.exists == prev.exists and current.sha256 == prev.sha256:
            return False, None

        if update_baseline:
            self._last_state = current

        if not current.exists:
            return True, None

        try:
            content = self.target_path.read_text(encoding="utf-8")
        except OSError:
            return False, None
        return True, content

    def has_changed_since_start(self) -> bool:
        """Return True if current disk state differs from the pre-run snapshot."""
        current = self.snapshot()
        return (
            current.exists != self.initial_state.exists
            or current.sha256 != self.initial_state.sha256
        )


class DirectoryChangeTracker:
    """Deterministic directory-level tracker for `.md` notes inside a subject folder.

    Snapshots all non-MOC `.md` files directly inside `target_dir` before a CLI turn
    and detects any newly created or modified `.md` file mid-run or post-run.
    """

    def __init__(self, target_dir: Path | str | None) -> None:
        self.target_dir: Path | None = Path(target_dir) if target_dir is not None else None
        self.initial_state: dict[Path, FileSnapshot] = self.snapshot()
        self._last_state: dict[Path, FileSnapshot] = dict(self.initial_state)

    @staticmethod
    def _is_tracked_note(path: Path) -> bool:
        name = path.name
        if not name.endswith(".md") or name.startswith("."):
            return False
        if name.startswith("00-") and name.endswith("-MOC.md"):
            return False
        if name == "00-学习总览-Dashboard.md":
            return False
        return True

    def snapshot(self) -> dict[Path, FileSnapshot]:
        """Capture `{resolved_path: FileSnapshot}` for all tracked `.md` notes in `target_dir`."""
        if self.target_dir is None:
            return {}
        try:
            if not self.target_dir.exists() or not self.target_dir.is_dir():
                return {}
            result: dict[Path, FileSnapshot] = {}
            for item in sorted(self.target_dir.glob("*.md")):
                if not item.is_file() or not self._is_tracked_note(item):
                    continue
                try:
                    stat = item.stat()
                    digest = hashlib.sha256(item.read_bytes()).hexdigest()
                    result[item.resolve()] = FileSnapshot(
                        exists=True,
                        mtime_ns=stat.st_mtime_ns,
                        sha256=digest,
                    )
                except OSError:
                    continue
            return result
        except OSError:
            return {}

    def check(self, *, update_baseline: bool = True) -> list[tuple[Path, str]]:
        """Compare current disk state against the last recorded baseline.

        Returns a list of `(resolved_path, fresh_content)` pairs for every newly
        created or modified non-MOC `.md` file inside `target_dir`.
        """
        if self.target_dir is None:
            return []
        current = self.snapshot()
        prev = self._last_state

        changed: list[tuple[Path, str]] = []
        for path, snap in current.items():
            prev_snap = prev.get(path)
            if prev_snap is None or prev_snap.sha256 != snap.sha256:
                try:
                    content = path.read_text(encoding="utf-8")
                except OSError:
                    continue
                changed.append((path, content))

        if update_baseline:
            self._last_state = current

        changed.sort(key=lambda pair: (current[pair[0]].mtime_ns, pair[0].name))
        return changed

    def has_changed_since_start(self) -> bool:
        """Return True if any tracked `.md` file was created or modified since init."""
        current = self.snapshot()
        for path, snap in current.items():
            init_snap = self.initial_state.get(path)
            if init_snap is None or init_snap.sha256 != snap.sha256:
                return True
        return False


# ---------------------------------------------------------------------------
# Active Process Registry (Zero-Zombie Subprocess Lifecycle)
# ---------------------------------------------------------------------------


async def terminate_process_group(
    proc: asyncio.subprocess.Process,
    grace_seconds: float = 2.0,
) -> None:
    """Gracefully terminate a subprocess and its process group (SIGTERM -> SIGKILL)."""
    if proc.returncode is not None:
        return

    pid = proc.pid
    sent_pg = False
    if pid and os.name != "nt":
        try:
            pgid = os.getpgid(pid)
            os.killpg(pgid, signal.SIGTERM)
            sent_pg = True
        except (ProcessLookupError, PermissionError, OSError):
            sent_pg = False

    if not sent_pg:
        try:
            proc.terminate()
        except ProcessLookupError:
            return

    try:
        await asyncio.wait_for(proc.wait(), timeout=grace_seconds)
        return
    except asyncio.TimeoutError:
        pass

    if pid and os.name != "nt":
        try:
            pgid = os.getpgid(pid)
            os.killpg(pgid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError, OSError):
            try:
                proc.kill()
            except ProcessLookupError:
                return
    else:
        try:
            proc.kill()
        except ProcessLookupError:
            return

    try:
        await asyncio.wait_for(proc.wait(), timeout=2.0)
    except asyncio.TimeoutError:
        logger.warning("Timed out waiting for killed CLI subprocess pid=%s", pid)


class ActiveProcessRegistry:
    """Tracks running CLI subprocesses keyed by `(book_slug, chapter_id)`."""

    def __init__(self) -> None:
        self._procs: dict[tuple[str, str], asyncio.subprocess.Process] = {}
        self._cancelled_keys: set[tuple[str, str]] = set()

    def register(
        self,
        book_slug: str,
        chapter_id: str,
        proc: asyncio.subprocess.Process,
    ) -> None:
        key = (book_slug, chapter_id)
        self._cancelled_keys.discard(key)
        self._procs[key] = proc

    def unregister(
        self,
        book_slug: str,
        chapter_id: str,
        proc: asyncio.subprocess.Process | None = None,
    ) -> None:
        key = (book_slug, chapter_id)
        existing = self._procs.get(key)
        if existing is None:
            return
        if proc is None or existing is proc:
            self._procs.pop(key, None)

    def was_cancelled(self, book_slug: str, chapter_id: str) -> bool:
        return (book_slug, chapter_id) in self._cancelled_keys

    def is_running(self, book_slug: str, chapter_id: str) -> bool:
        proc = self._procs.get((book_slug, chapter_id))
        return proc is not None and proc.returncode is None

    def active_count(self) -> int:
        return sum(1 for p in self._procs.values() if p.returncode is None)

    async def cancel(
        self,
        book_slug: str,
        chapter_id: str,
        grace_seconds: float = 2.0,
    ) -> bool:
        """Cancel the running CLI subprocess for `(book_slug, chapter_id)`."""
        key = (book_slug, chapter_id)
        proc = self._procs.pop(key, None)
        if proc is None or proc.returncode is not None:
            return False
        self._cancelled_keys.add(key)
        await terminate_process_group(proc, grace_seconds=grace_seconds)
        return True

    async def cleanup(self) -> None:
        """Terminate every active subprocess (called on server shutdown)."""
        items = list(self._procs.items())
        self._procs.clear()
        for key, proc in items:
            self._cancelled_keys.add(key)
            await terminate_process_group(proc, grace_seconds=1.5)


active_processes = ActiveProcessRegistry()


# ---------------------------------------------------------------------------
# Golutra-Inspired Per-Session Dispatch Gate & Message Deduplication
# ---------------------------------------------------------------------------

# Bounded per-session dedup window matching Golutra's `DISPATCH_RECENT_LIMIT = 128`.
DISPATCH_RECENT_LIMIT = 128

DispatchKey = tuple[str, str]


@dataclass
class DispatchTicket:
    """Reservation returned by `SessionDispatchGate.reserve` prior to awaiting the turn lock."""

    key: DispatchKey
    client_message_id: str
    duplicate: bool = False
    queued: bool = False
    acquired: bool = False
    cancelled: bool = False


@dataclass
class DispatchLease:
    """Active turn lease returned by `SessionDispatchGate.acquire` / `acquire_ticket`."""

    key: DispatchKey
    client_message_id: str
    duplicate: bool = False
    waited: bool = False
    released: bool = False
    _lock: asyncio.Lock | None = field(default=None, repr=False, compare=False)


@dataclass
class _SessionGateState:
    recent_limit: int = DISPATCH_RECENT_LIMIT
    lock: asyncio.Lock | None = None
    lock_loop: asyncio.AbstractEventLoop | None = None
    inflight_count: int = 0
    waiting_count: int = 0
    inflight_message_ids: set[str] = field(default_factory=set)
    recent_message_ids: deque[str] = field(init=False)

    def __post_init__(self) -> None:
        self.recent_message_ids = deque(maxlen=max(1, int(self.recent_limit)))


class SessionDispatchGate:
    """Per-session FIFO dispatch serializer and message-ID deduplicator.

    Inspired by Golutra's `terminal_engine/session/mod.rs` and `semantic_worker.rs`:
    - Serializes concurrent turns per `(scope_id, channel)` key in FIFO order via an
      `asyncio.Lock`, letting callers detect contention up front (`ticket.queued`) so
      UI streams can emit a queued status before waiting.
    - Deduplicates non-empty `client_message_id` values against both currently in-flight
      (active + queued) IDs and a bounded `deque(maxlen=DISPATCH_RECENT_LIMIT)` of
      recently completed IDs.
    - Guarantees lock & in-flight cleanup on normal exit, error, or cancellation so one
      failed turn can never deadlock subsequent turns on the same session.
    """

    def __init__(self, recent_limit: int = DISPATCH_RECENT_LIMIT) -> None:
        self.recent_limit = max(1, int(recent_limit))
        self._states: dict[DispatchKey, _SessionGateState] = {}

    def _get_state(self, key: DispatchKey) -> _SessionGateState:
        state = self._states.get(key)
        if state is None:
            state = _SessionGateState(recent_limit=self.recent_limit)
            self._states[key] = state
        return state

    @staticmethod
    def _reset_if_loop_closed(state: _SessionGateState) -> None:
        if state.lock_loop is not None and state.lock_loop.is_closed():
            state.lock = None
            state.lock_loop = None
            state.inflight_count = 0
            state.waiting_count = 0
            state.inflight_message_ids.clear()

    @staticmethod
    def _ensure_lock(state: _SessionGateState) -> asyncio.Lock:
        try:
            current_loop: asyncio.AbstractEventLoop | None = asyncio.get_running_loop()
        except RuntimeError:
            current_loop = None

        if state.lock is None or (
            state.lock_loop is not None
            and state.lock_loop is not current_loop
            and not state.lock.locked()
        ):
            state.lock = asyncio.Lock()
            state.lock_loop = current_loop
        return state.lock

    def is_busy(self, key: DispatchKey) -> bool:
        """Return True if a turn is currently active or reserved on `key`."""
        state = self._states.get(key)
        if state is None:
            return False
        self._reset_if_loop_closed(state)
        return bool(
            (state.lock is not None and state.lock.locked()) or state.inflight_count > 0
        )

    def queued_count(self, key: DispatchKey) -> int:
        """Return the number of callers currently queued waiting for `key`."""
        state = self._states.get(key)
        if state is None:
            return 0
        self._reset_if_loop_closed(state)
        return state.waiting_count

    def is_duplicate(self, key: DispatchKey, client_message_id: str) -> bool:
        """Return True if `client_message_id` is non-empty and in-flight or recently completed."""
        clean_id = (client_message_id or "").strip()
        if not clean_id:
            return False
        state = self._states.get(key)
        if state is None:
            return False
        self._reset_if_loop_closed(state)
        return clean_id in state.inflight_message_ids or clean_id in state.recent_message_ids

    def inflight_ids(self, key: DispatchKey) -> frozenset[str]:
        """Return a snapshot of currently in-flight/queued message IDs for `key`."""
        state = self._states.get(key)
        if state is None:
            return frozenset()
        self._reset_if_loop_closed(state)
        return frozenset(state.inflight_message_ids)

    def recent_ids(self, key: DispatchKey) -> tuple[str, ...]:
        """Return the bounded recent message IDs recorded for `key` (oldest first)."""
        state = self._states.get(key)
        if state is None:
            return ()
        return tuple(state.recent_message_ids)

    def reserve(self, key: DispatchKey, client_message_id: str = "") -> DispatchTicket:
        """Atomically check deduplication and reserve a FIFO slot for `key`.

        Callers that want to emit a queued status event before waiting should call
        `reserve()` first, inspect `ticket.duplicate` / `ticket.queued`, then call
        `await acquire_ticket(ticket)` inside a `try ... finally` that releases the
        resulting lease (or cancels the ticket if acquisition never completed).
        """
        state = self._get_state(key)
        self._reset_if_loop_closed(state)
        clean_id = (client_message_id or "").strip()

        if clean_id and (
            clean_id in state.inflight_message_ids or clean_id in state.recent_message_ids
        ):
            return DispatchTicket(
                key=key,
                client_message_id=clean_id,
                duplicate=True,
                queued=False,
            )

        is_busy = bool(
            (state.lock is not None and state.lock.locked()) or state.inflight_count > 0
        )
        state.inflight_count += 1
        if clean_id:
            state.inflight_message_ids.add(clean_id)
        return DispatchTicket(
            key=key,
            client_message_id=clean_id,
            duplicate=False,
            queued=is_busy,
        )

    def cancel_ticket(self, ticket: DispatchTicket) -> None:
        """Undo an unacquired reservation (e.g. caller cancelled while queued)."""
        if ticket.duplicate or ticket.acquired or ticket.cancelled:
            return
        ticket.cancelled = True
        state = self._states.get(ticket.key)
        if state is None:
            return
        state.inflight_count = max(0, state.inflight_count - 1)
        if ticket.client_message_id:
            state.inflight_message_ids.discard(ticket.client_message_id)

    async def acquire_ticket(self, ticket: DispatchTicket) -> DispatchLease:
        """Wait in FIFO order for a reserved `DispatchTicket` to become the active turn."""
        if ticket.duplicate:
            return DispatchLease(
                key=ticket.key,
                client_message_id=ticket.client_message_id,
                duplicate=True,
                waited=False,
                released=True,
            )
        if ticket.cancelled:
            raise RuntimeError("Cannot acquire a cancelled dispatch ticket")
        if ticket.acquired:
            raise RuntimeError("Dispatch ticket has already been acquired")

        state = self._get_state(ticket.key)
        lock = self._ensure_lock(state)
        counted_wait = lock.locked()
        waited = ticket.queued or counted_wait
        if counted_wait:
            state.waiting_count += 1
        try:
            await lock.acquire()
        except BaseException:
            if counted_wait:
                state.waiting_count = max(0, state.waiting_count - 1)
            self.cancel_ticket(ticket)
            raise
        else:
            if counted_wait:
                state.waiting_count = max(0, state.waiting_count - 1)
            ticket.acquired = True
            return DispatchLease(
                key=ticket.key,
                client_message_id=ticket.client_message_id,
                duplicate=False,
                waited=waited,
                released=False,
                _lock=lock,
            )

    async def acquire(self, key: DispatchKey, client_message_id: str = "") -> DispatchLease:
        """Convenience one-step reserve + acquire for callers that do not emit a pre-wait status."""
        ticket = self.reserve(key, client_message_id)
        if ticket.duplicate:
            return DispatchLease(
                key=key,
                client_message_id=ticket.client_message_id,
                duplicate=True,
                waited=False,
                released=True,
            )
        return await self.acquire_ticket(ticket)

    def release(
        self,
        lease: DispatchLease,
        *,
        record_recent: bool = True,
    ) -> None:
        """Release an acquired turn lease and optionally record its ID in the recent dedup window."""
        if lease.duplicate or lease.released:
            return
        lease.released = True
        state = self._states.get(lease.key)
        if state is not None:
            state.inflight_count = max(0, state.inflight_count - 1)
            if lease.client_message_id:
                state.inflight_message_ids.discard(lease.client_message_id)
                if (
                    record_recent
                    and lease.client_message_id not in state.recent_message_ids
                ):
                    state.recent_message_ids.append(lease.client_message_id)
        if lease._lock is not None and lease._lock.locked():
            lease._lock.release()

    @asynccontextmanager
    async def turn(
        self,
        key: DispatchKey,
        client_message_id: str = "",
        *,
        record_recent: bool = True,
    ) -> AsyncIterator[DispatchLease]:
        """Async context manager guaranteeing release even on exception or cancellation."""
        lease = await self.acquire(key, client_message_id)
        try:
            yield lease
        finally:
            self.release(lease, record_recent=record_recent)

    def clear(self, key: DispatchKey | None = None) -> None:
        """Reset tracked state for one key or all keys (intended for tests/shutdown)."""
        if key is None:
            self._states.clear()
        else:
            self._states.pop(key, None)


session_dispatch_gate = SessionDispatchGate()


# ---------------------------------------------------------------------------
# Async Line-Buffered Subprocess Runner
# ---------------------------------------------------------------------------


async def _read_stream_lines(
    stream: asyncio.StreamReader | None,
    stream_name: Literal["stdout", "stderr"],
    queue: asyncio.Queue[tuple[str, Any]],
) -> None:
    """Read lines from an asyncio StreamReader without failing on oversized lines."""
    if stream is None:
        await queue.put(("eof", stream_name))
        return
    try:
        while True:
            try:
                raw = await stream.readline()
            except ValueError:
                # Line exceeded buffer limit; drain chunk until next newline.
                chunks: list[bytes] = []
                while True:
                    try:
                        part = await stream.readuntil(b"\n")
                        chunks.append(part)
                        break
                    except asyncio.LimitOverrunError as exc:
                        chunks.append(await stream.readexactly(exc.consumed))
                    except asyncio.IncompleteReadError as exc:
                        if exc.partial:
                            chunks.append(exc.partial)
                        break
                raw = b"".join(chunks)

            if not raw:
                break
            text = raw.decode("utf-8", errors="replace")
            await queue.put((stream_name, text))
    except asyncio.CancelledError:
        raise
    finally:
        await queue.put(("eof", stream_name))


async def run_cli_subprocess(
    cmd: list[str],
    *,
    prompt_stdin: str | None = None,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    registry: ActiveProcessRegistry | None = None,
    registry_key: tuple[str, str] | None = None,
    stream_limit: int = SUBPROCESS_STREAM_LIMIT,
) -> AsyncIterator[tuple[Literal["stdout", "stderr", "exit"], Any]]:
    """Launch a CLI subprocess with 4 MiB line buffers, stdin prompt delivery,
    separate stdout/stderr reader tasks, and guaranteed process-group cleanup.

    Yields:
        - `("stdout", line_str)` for each stdout line
        - `("stderr", line_str)` for each stderr line
        - `("exit", returncode)` once both streams drain and the process exits
    """
    proc_env = os.environ.copy()
    # Encourage unbuffered / clean non-TTY output from child CLIs.
    proc_env.setdefault("NO_COLOR", "1")
    proc_env.setdefault("FORCE_COLOR", "0")
    proc_env.setdefault("PYTHONUNBUFFERED", "1")
    if env:
        proc_env.update(env)

    # If a previous run is still active for this chapter, cancel it first.
    if registry is not None and registry_key is not None:
        await registry.cancel(registry_key[0], registry_key[1], grace_seconds=1.0)

    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdin=asyncio.subprocess.PIPE if prompt_stdin is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        cwd=str(cwd) if cwd is not None else None,
        env=proc_env,
        limit=stream_limit,
        start_new_session=(os.name != "nt"),
    )

    if registry is not None and registry_key is not None:
        registry.register(registry_key[0], registry_key[1], proc)

    queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()
    stdout_task = asyncio.create_task(_read_stream_lines(proc.stdout, "stdout", queue))
    stderr_task = asyncio.create_task(_read_stream_lines(proc.stderr, "stderr", queue))

    async def _feed_stdin() -> None:
        if prompt_stdin is None or proc.stdin is None:
            return
        try:
            proc.stdin.write(prompt_stdin.encode("utf-8"))
            await proc.stdin.drain()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            try:
                proc.stdin.close()
            except OSError:
                pass

    stdin_task = asyncio.create_task(_feed_stdin())

    try:
        eof_count = 0
        while eof_count < 2:
            kind, payload = await queue.get()
            if kind == "eof":
                eof_count += 1
                continue
            yield kind, payload  # type: ignore[misc]

        await stdin_task
        returncode = await proc.wait()
        yield "exit", returncode
    finally:
        for task in (stdin_task, stdout_task, stderr_task):
            if not task.done():
                task.cancel()
        await asyncio.gather(stdin_task, stdout_task, stderr_task, return_exceptions=True)

        if proc.returncode is None:
            await terminate_process_group(proc, grace_seconds=1.5)

        if registry is not None and registry_key is not None:
            registry.unregister(registry_key[0], registry_key[1], proc)
