"""File-independent conversation thread store persisted under `data/threads/`."""

from __future__ import annotations

import logging
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from ai_learning.learning_harness import (
    TeachPhase,
    ThreadMode,
    format_plan_summary,
    normalize_teach_phase,
    normalize_thread_mode,
    update_plan_node_progress,
)

logger = logging.getLogger(__name__)

DEFAULT_THREAD_TITLE = "新对话"
_GENERAL_SUBJECT_KEY = "__general__"
_VALID_THREAD_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
_MD_LINE_PREFIX_RE = re.compile(r"^(?:[#>*+\-`~]+|\d+[.)])\s*")


class ThreadMeta(BaseModel):
    """Lightweight thread metadata for conversation switcher & list views."""

    id: str
    title: str = DEFAULT_THREAD_TITLE
    subject: str = ""
    mode: ThreadMode = "chat"
    teach_phase: TeachPhase = "probing"
    plan_summary: dict[str, int] | None = None
    message_count: int = 0
    last_cli: str = ""
    last_model_label: str = ""
    created_at: str
    updated_at: str


class ThreadRecord(ThreadMeta):
    """Full persisted conversation thread with messages and per-CLI resume sessions."""

    messages: list[dict[str, Any]] = Field(default_factory=list)
    cli_sessions: dict[str, str] = Field(default_factory=dict)
    learning_plan: dict[str, Any] | None = None
    probe_summary: dict[str, Any] | None = None
    question_answers: dict[str, dict[str, Any]] = Field(default_factory=dict)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_subject(subject: str) -> str:
    clean = (subject or "").strip()
    return "" if clean == _GENERAL_SUBJECT_KEY else clean


def _validate_thread_id(thread_id: str) -> str:
    clean = (thread_id or "").strip()
    if not clean or not _VALID_THREAD_ID_RE.fullmatch(clean):
        raise ValueError(f"Invalid thread_id: {thread_id!r}")
    return clean


def _thread_file_path(threads_dir: Path, thread_id: str) -> Path:
    safe_id = _validate_thread_id(thread_id)
    base = threads_dir.resolve()
    target = (base / f"{safe_id}.json").resolve()
    if not target.is_relative_to(base):
        raise ValueError(f"Invalid thread_id: {thread_id!r}")
    return target


def _write_json_atomic(path: Path, payload: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        tmp_path.write_text(payload, encoding="utf-8")
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def thread_meta_from_record(record: ThreadRecord) -> ThreadMeta:
    """Convert a `ThreadRecord` into its compact `ThreadMeta` projection."""
    effective_phase: TeachPhase = (
        "teaching"
        if record.learning_plan or record.probe_summary
        else normalize_teach_phase(record.teach_phase)
    )
    return ThreadMeta(
        id=record.id,
        title=record.title,
        subject=record.subject,
        mode=normalize_thread_mode(record.mode),
        teach_phase=effective_phase,
        plan_summary=format_plan_summary(record.learning_plan),
        message_count=len(record.messages),
        last_cli=record.last_cli,
        last_model_label=record.last_model_label,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def auto_title_from_message(message: str, max_len: int = 24) -> str:
    """Build a clean single-line thread title from the user's first message."""
    if not message or not message.strip():
        return DEFAULT_THREAD_TITLE

    cleaned_lines: list[str] = []
    for raw_line in message.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("```") or line.startswith("~~~"):
            continue
        line = _MD_LINE_PREFIX_RE.sub("", line).strip()
        line = line.replace("`", "")
        if line:
            cleaned_lines.append(line)

    collapsed = " ".join(" ".join(cleaned_lines).split()).strip(" \t\r\n\"'“”‘’")
    if not collapsed:
        return DEFAULT_THREAD_TITLE

    limit = max(1, max_len)
    if len(collapsed) <= limit:
        return collapsed
    if limit == 1:
        return collapsed[:1]
    return collapsed[: limit - 1].rstrip() + "…"


def list_threads(threads_dir: Path) -> list[ThreadMeta]:
    """List all persisted conversation threads sorted newest `updated_at` first."""
    if not threads_dir.exists() or not threads_dir.is_dir():
        return []

    metas: list[ThreadMeta] = []
    for path in threads_dir.glob("*.json"):
        if not path.is_file() or path.name.startswith("."):
            continue
        try:
            raw = path.read_text(encoding="utf-8")
            record = ThreadRecord.model_validate_json(raw)
            meta = thread_meta_from_record(record)
            metas.append(meta)
        except Exception:
            logger.warning("Skipping unreadable thread file %s", path, exc_info=True)
            continue

    metas.sort(key=lambda m: (m.updated_at, m.created_at, m.id), reverse=True)
    return metas


def create_thread(
    threads_dir: Path,
    title: str = DEFAULT_THREAD_TITLE,
    subject: str = "",
    mode: str = "chat",
) -> ThreadRecord:
    """Create and persist a brand-new file-independent conversation thread."""
    clean_title = " ".join((title or "").strip().split())[:120] or DEFAULT_THREAD_TITLE
    clean_subject = _normalize_subject(subject)
    clean_mode = normalize_thread_mode(mode)
    now = _utc_now_iso()
    thread_id = f"thr_{uuid.uuid4().hex[:12]}"

    record = ThreadRecord(
        id=thread_id,
        title=clean_title,
        subject=clean_subject,
        mode=clean_mode,
        plan_summary=None,
        message_count=0,
        last_cli="",
        last_model_label="",
        created_at=now,
        updated_at=now,
        messages=[],
        cli_sessions={},
        learning_plan=None,
        question_answers={},
    )
    target = _thread_file_path(threads_dir, thread_id)
    _write_json_atomic(target, record.model_dump_json(indent=2) + "\n")
    return record


def get_thread(threads_dir: Path, thread_id: str) -> ThreadRecord:
    """Load a full conversation thread by `thread_id` (raises `FileNotFoundError` if missing)."""
    target = _thread_file_path(threads_dir, thread_id)
    if not target.exists() or not target.is_file():
        raise FileNotFoundError(f"Thread '{thread_id}' not found")
    record = ThreadRecord.model_validate_json(target.read_text(encoding="utf-8"))
    record.message_count = len(record.messages)
    record.plan_summary = format_plan_summary(record.learning_plan)
    return record


def save_thread(threads_dir: Path, record: ThreadRecord) -> ThreadRecord:
    """Persist updates to an existing (or new) `ThreadRecord`, refreshing `message_count` and `updated_at`."""
    target = _thread_file_path(threads_dir, record.id)
    record.title = " ".join((record.title or "").strip().split())[:120] or DEFAULT_THREAD_TITLE
    record.subject = _normalize_subject(record.subject)
    record.mode = normalize_thread_mode(record.mode)
    record.plan_summary = format_plan_summary(record.learning_plan)
    record.message_count = len(record.messages)
    record.cli_sessions = {
        str(k).strip(): str(v).strip()
        for k, v in (record.cli_sessions or {}).items()
        if str(k).strip() and str(v).strip()
    }

    now_dt = datetime.now(timezone.utc)
    if record.updated_at:
        try:
            prev_dt = datetime.fromisoformat(record.updated_at)
            if prev_dt.tzinfo is None:
                prev_dt = prev_dt.replace(tzinfo=timezone.utc)
            if now_dt <= prev_dt:
                now_dt = prev_dt + timedelta(microseconds=1)
        except ValueError:
            pass
    record.updated_at = now_dt.isoformat()
    if not record.created_at:
        record.created_at = record.updated_at

    _write_json_atomic(target, record.model_dump_json(indent=2) + "\n")
    return record


def update_thread_settings(
    threads_dir: Path,
    thread_id: str,
    *,
    title: str | None = None,
    mode: str | None = None,
    teach_phase: str | None = None,
) -> ThreadMeta:
    """Update thread title, learning mode, and/or teaching state-machine phase.

    Switching `mode` or `teach_phase` clears `cli_sessions` so resumed local CLI
    sessions re-anchor on the new phase/mode prompt on the next turn.
    """
    record = get_thread(threads_dir, thread_id)
    if title is None and mode is None and teach_phase is None:
        raise ValueError("至少需要提供 title、mode 或 teach_phase")
    if title is not None:
        clean_title = " ".join((title or "").strip().split())[:120]
        if not clean_title:
            raise ValueError("对话标题不能为空")
        record.title = clean_title
    if mode is not None:
        next_mode = normalize_thread_mode(mode)
        if next_mode != record.mode:
            record.mode = next_mode
            record.cli_sessions.clear()
    if teach_phase is not None:
        next_phase = normalize_teach_phase(teach_phase)
        if next_phase != record.teach_phase:
            record.teach_phase = next_phase
            if next_phase == "probing":
                record.probe_summary = None
            record.cli_sessions.clear()
    saved = save_thread(threads_dir, record)
    return thread_meta_from_record(saved)


def save_thread_answer(
    threads_dir: Path,
    thread_id: str,
    question_key: str,
    answer_payload: dict[str, Any],
) -> ThreadRecord:
    """Persist an interactive question/problem answer and advance linked plan node progress."""
    clean_key = (question_key or "").strip()
    if not clean_key:
        raise ValueError("question_key 不能为空")
    record = get_thread(threads_dir, thread_id)
    if record.question_answers is None:
        record.question_answers = {}
    record.question_answers[clean_key] = dict(answer_payload)

    node_id = str(answer_payload.get("node_id") or answer_payload.get("nodeId") or "").strip()
    if node_id and record.learning_plan:
        raw_correct = answer_payload.get("correct")
        correct_val = raw_correct if isinstance(raw_correct, bool) else None
        dont_know = bool(answer_payload.get("dont_know") or answer_payload.get("dontKnow"))
        if not answer_payload.get("dismissed"):
            record.learning_plan = update_plan_node_progress(
                record.learning_plan,
                node_id,
                correct=correct_val,
                dont_know=dont_know,
            )

    return save_thread(threads_dir, record)


def rename_thread(threads_dir: Path, thread_id: str, title: str) -> ThreadMeta:
    """Rename an existing conversation thread and return its updated `ThreadMeta`."""
    return update_thread_settings(threads_dir, thread_id, title=title)


def delete_thread(threads_dir: Path, thread_id: str) -> bool:
    """Delete a conversation thread JSON file if present; returns True if deleted."""
    target = _thread_file_path(threads_dir, thread_id)
    if not target.exists() or not target.is_file():
        return False
    target.unlink(missing_ok=True)
    return True


def recall_turn(record: ThreadRecord, message_id: str, last_user_id: str) -> None:
    """Cut a thread at a user turn, rejecting stale views of subsequent turns."""
    def matches(msg: dict[str, Any], key: str) -> bool:
        return bool(key) and key in (msg.get("id"), msg.get("client_message_id"))

    users = [(i, msg) for i, msg in enumerate(record.messages) if msg.get("role") == "user"]
    if not users or not matches(users[-1][1], last_user_id):
        raise ValueError("对话已变化，请重新打开后再撤回")
    positions = [i for i, msg in users if matches(msg, message_id)]
    if len(positions) != 1:
        raise ValueError("找不到唯一的用户消息，请重新打开对话")
    if positions[0] == 0 and record.title == auto_title_from_message(users[0][1]["content"]):
        record.title = DEFAULT_THREAD_TITLE
    removed_ids = {
        str(m.get("id") or m.get("client_message_id") or "").strip()
        for m in record.messages[positions[0]:]
    }
    removed_ids.discard("")
    if removed_ids and record.question_answers:
        record.question_answers = {
            k: v
            for k, v in record.question_answers.items()
            if not any(k == mid or k.startswith(f"{mid}:") for mid in removed_ids)
        }
    del record.messages[positions[0]:]
    # Native sessions contain the discarded branch even after our JSON is truncated.
    record.cli_sessions.clear()
    last = next((m for m in reversed(record.messages) if m.get("role") == "assistant"), {})
    record.last_cli = last.get("cli_agent") or ""
    record.last_model_label = last.get("cli_model_label") or last.get("cli_model") or ""


def pending_thread(threads_dir: Path, thread_id: str, user_id: str) -> ThreadRecord | None:
    """Never resurrect a deleted thread or commit a late answer to a recalled turn."""
    try:
        record = get_thread(threads_dir, thread_id)
    except FileNotFoundError:
        return None
    if not record.messages or record.messages[-1].get("id") != user_id:
        return None
    return record
