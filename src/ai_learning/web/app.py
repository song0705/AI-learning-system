"""FastAPI backend serving the ChatGPT + Canvas AI Review Notes & Obsidian Workbench."""

from __future__ import annotations

import asyncio
import base64
import io
import inspect
import json
import logging
import os
import re
import shutil
import signal
import sys
import tempfile
import threading
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal
from urllib.parse import unquote, urlparse

import anyio
from fastapi import Body, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response, StreamingResponse
from PIL import Image
from pydantic import BaseModel, Field, field_validator

from ai_learning import __version__
from ai_learning.agents import drivers as cli_drivers
from ai_learning.agents.context_router import ContextPack, build_precision_context_pack
from ai_learning.agents.drivers import (
    CLI_LABELS,
    LOCAL_CLI_IDS,
    build_subject_manual_prompt,
    build_thread_manual_prompt,
    detect_available_clis,
    resolve_effective_cli,
    stream_cli_agent,
    stream_subject_cli_agent,
    stream_subject_llm_chat,
    stream_thread_cli_agent,
    stream_thread_llm_chat,
)

_DEFAULT_STREAM_CLI_AGENT = stream_cli_agent
_DEFAULT_STREAM_SUBJECT_CLI_AGENT = stream_subject_cli_agent
_DEFAULT_STREAM_THREAD_CLI_AGENT = stream_thread_cli_agent
_DEFAULT_STREAM_THREAD_LLM_CHAT = stream_thread_llm_chat
from ai_learning.agents.transport import (
    active_processes,
    make_cli_meta_event,
    make_error_event,
    session_dispatch_gate,
)
from ai_learning.config import AppConfig, get_paths, load_config, public_config_view, save_config
from ai_learning.jobs.queue import AsyncJobManager
from ai_learning.learner_memory import (
    clear_subject_memory,
    delete_concept_record,
    format_memory_prompt_block,
    load_subject_memory,
    record_answer_to_memory,
    record_plan_to_memory,
    record_practice_conclude_to_memory,
    record_probe_summary_to_memory,
    resolve_review_item,
    serialize_subject_memory,
)
from ai_learning.learning_harness import (
    TeachPhase,
    ThreadMode,
    build_side_chat_prompt,
    extract_latest_learn_conclude,
    extract_latest_learn_plan,
    extract_latest_probe_summary,
    is_valid_teach_phase,
    is_valid_thread_mode,
    merge_plan_preserving_progress,
    normalize_teach_phase,
    normalize_thread_mode,
)
from ai_learning.llm.client import extract_canvas_markdown, stream_review_chat
from ai_learning.notes.manager import (
    GENERAL_SUBJECT_KEY,
    BookSummary,
    build_terminal_skill_prompt,
    clear_subject_chat_storage,
    create_source_folder,
    create_subject_folder,
    create_subject_note,
    delete_source_folder,
    delete_subject_folder,
    delete_subject_note,
    get_book_meta,
    get_chapter_content,
    get_chapter_markdown_dump,
    get_source_kind,
    get_supplement_pages,
    is_obsidian_direct_active,
    list_book_notes,
    list_books,
    list_subject_directories,
    load_chat_history,
    load_cli_sessions,
    load_subject_chat_history,
    load_subject_cli_sessions,
    move_book_source_folder,
    move_subject_note,
    read_note,
    read_subject_note,
    rename_source_folder,
    rename_subject_folder,
    resolve_book_notes_dir,
    resolve_book_notes_dir_from_meta,
    resolve_obsidian_relative_path,
    resolve_obsidian_target_dir_from_meta,
    save_chat_history,
    save_cli_sessions,
    save_note,
    save_subject_chat_history,
    save_subject_cli_sessions,
    save_subject_note,
    sync_book_assets_to_notes,
    update_book_taxonomy,
)
from ai_learning.notes.obsidian import (
    build_moc,
    create_subject_directory,
    ensure_obsidian_root_initialized,
    refresh_obsidian_mocs,
    refresh_subject_mocs,
    sync_to_obsidian,
)
from ai_learning.notes.obsidian_cli import (
    build_obsidian_open_uri,
    get_active_obsidian_vault,
    get_obsidian_status,
    open_in_obsidian,
)
from ai_learning.notes.snapshots import list_note_snapshots, rollback_note_snapshot
from ai_learning.notes.threads import (
    DEFAULT_THREAD_TITLE,
    auto_title_from_message,
    create_thread,
    delete_thread,
    get_thread,
    list_threads,
    pending_thread,
    recall_turn,
    rename_thread,
    save_thread,
    save_thread_answer,
    thread_meta_from_record,
    update_thread_settings,
)
from ai_learning.pdf_pipeline.append import append_material_to_book
from ai_learning.pdf_pipeline.formats import (
    MACOS_PICKER_EXTENSIONS,
    SUPPORTED_FORMATS_LABEL,
    SUPPORTED_SOURCE_EXTENSIONS,
    SUPPORTED_SOURCE_EXTENSIONS_TUPLE,
    validate_material_bytes,
)
from ai_learning.pdf_pipeline.extractor import (
    PRESET_SUBJECTS,
    TEMPLATE_PROFILES,
    BookMetadata,
    ChapterMeta,
    PageContent,
    TemplateProfile,
    extract_book,
    infer_template_profile,
    sanitize_filename,
)
from ai_learning.pdf_pipeline.inspector import SourceKindOption
from ai_learning.pdf_pipeline.merge_ops import (
    merge_books_into_target,
    split_supplement_to_book,
)

logger = logging.getLogger(__name__)

ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
]

STATIC_ASSET_EXTENSIONS = {
    ".js",
    ".mjs",
    ".css",
    ".map",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".svg",
    ".ico",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".json",
    ".txt",
}

KEEPALIVE_INTERVAL_SECONDS = 15.0
OBSIDIAN_REQUIRED_DETAIL = (
    "请先连接 Obsidian 仓库目录，再上传课件或教材（避免本地笔记杂乱无分层）"
)


async def _with_sse_keepalive(
    source: AsyncIterator[str],
    *,
    interval: float = KEEPALIVE_INTERVAL_SECONDS,
) -> AsyncIterator[str]:
    """Wrap an SSE stream with immediate flush + periodic `: keepalive` heartbeats.

    Uses a dedicated producer task + queue so idle timeouts never cancel the
    underlying CLI/LLM stream while it is thinking or running long tool calls.
    """
    yield ": connected\n\n"

    sentinel = object()
    queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue(maxsize=64)

    async def _pump() -> None:
        try:
            async for chunk in source:
                await queue.put(("item", chunk))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            await queue.put(("error", exc))
        finally:
            await queue.put(("done", sentinel))

    pump_task = asyncio.create_task(_pump())
    try:
        while True:
            try:
                kind, payload = await asyncio.wait_for(queue.get(), timeout=interval)
            except asyncio.TimeoutError:
                yield ": keepalive\n\n"
                continue
            if kind == "item":
                yield payload
            elif kind == "error":
                raise payload
            else:
                break
    finally:
        if not pump_task.done():
            pump_task.cancel()
        await asyncio.gather(pump_task, return_exceptions=True)
        aclose = getattr(source, "aclose", None)
        if callable(aclose):
            try:
                await aclose()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class ConfigUpdateRequest(BaseModel):
    obsidian_vault_path: str | None = None
    obsidian_vault_name: str | None = None
    obsidian_subdir: str | None = None
    storage_mode: Literal["obsidian_direct", "local_workspace"] | None = None
    auto_sync_obsidian: bool | None = None
    default_cli_agent: str | None = None
    cli_models: dict[str, str] | None = None
    llm_base_url: str | None = None
    llm_api_key: str | None = None
    clear_api_key: bool = False
    llm_model: str | None = None
    default_ocr_mode: Literal["auto", "always", "off"] | None = None
    render_dpi: int | None = Field(default=None, ge=72, le=300)


class ObsidianConnectRequest(BaseModel):
    vault_path: str | None = None
    vault_name: str | None = None
    subdir: str | None = None
    auto_detect: bool = False


class ObsidianOpenRequest(BaseModel):
    book_slug: str | None = None
    filename: str | None = None
    rel_path: str | None = None


class CreateSubjectRequest(BaseModel):
    name: str


class CreateFolderRequest(BaseModel):
    path: str


class RenameFolderRequest(BaseModel):
    old_path: str
    new_path: str


class CreateNoteRequest(BaseModel):
    path: str
    title: str | None = None
    content: str | None = None


class MoveNoteRequest(BaseModel):
    old_path: str
    new_path: str


class MoveBookFolderRequest(BaseModel):
    path: str = ""


class SubjectChatRequest(BaseModel):
    message: str
    selected_text: str | None = ""
    cli_agent: str = "auto"
    cli_model: str = ""
    active_note_filename: str | None = ""
    mode: str = "auto"
    client_message_id: str | None = ""


class CreateThreadRequest(BaseModel):
    title: str = DEFAULT_THREAD_TITLE
    subject: str = ""
    mode: ThreadMode = "chat"

    @field_validator("title", mode="before")
    @classmethod
    def _coerce_title(cls, value: Any) -> str:
        if value is None:
            return DEFAULT_THREAD_TITLE
        return str(value)

    @field_validator("subject", mode="before")
    @classmethod
    def _coerce_subject(cls, value: Any) -> str:
        if value is None:
            return ""
        return str(value)

    @field_validator("mode", mode="before")
    @classmethod
    def _coerce_mode(cls, value: Any) -> ThreadMode:
        return normalize_thread_mode(str(value) if value is not None else "chat")


class RecallTurnRequest(BaseModel):
    message_id: str = Field(min_length=1)
    last_user_id: str = Field(min_length=1)


class RenameThreadRequest(BaseModel):
    title: str | None = None
    mode: ThreadMode | None = None
    teach_phase: TeachPhase | None = None

    @field_validator("mode", mode="before")
    @classmethod
    def _coerce_optional_mode(cls, value: Any) -> ThreadMode | None:
        if value is None or str(value).strip() == "":
            return None
        if not is_valid_thread_mode(str(value)):
            raise ValueError(f"Unsupported thread mode: {value!r}")
        return normalize_thread_mode(str(value))

    @field_validator("teach_phase", mode="before")
    @classmethod
    def _coerce_optional_phase(cls, value: Any) -> TeachPhase | None:
        if value is None or str(value).strip() == "":
            return None
        if not is_valid_teach_phase(str(value)):
            raise ValueError(f"Unsupported teach phase: {value!r}")
        return normalize_teach_phase(str(value))


class SideChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=4000)
    cli_agent: str = "auto"
    cli_model: str = ""
    active_note_title: str = ""
    recent_exchanges: list[dict[str, str]] = Field(default_factory=list)


class SaveThreadAnswerRequest(BaseModel):
    question_key: str = Field(min_length=1, max_length=160)
    answer: dict[str, Any]


def _decode_screenshots(images: list[str]) -> list[tuple[str, bytes]]:
    """Accept image data only, never user-provided file paths or remote URLs."""
    decoded = []
    for data_url in images:
        header, _, encoded = data_url.partition(",")
        if header not in {"data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"}:
            raise HTTPException(400, "截图仅支持 PNG、JPEG 或 WebP")
        if len(encoded) > 7_000_000:
            raise HTTPException(413, "每张截图不能超过 5 MB")
        try:
            raw = base64.b64decode(encoded, validate=True)
            if len(raw) > 5 * 1024 * 1024:
                raise HTTPException(413, "每张截图不能超过 5 MB")
            with Image.open(io.BytesIO(raw), formats=["PNG", "JPEG", "WEBP"]) as img:
                if img.width * img.height > 16_000_000:
                    raise HTTPException(413, "截图不能超过 1600 万像素")
                if header != f"data:image/{img.format.lower()};base64" or getattr(img, "is_animated", False):
                    raise ValueError
                img.load()
                decoded.append((img.format.lower(), raw))
        except (ValueError, OSError, Image.DecompressionBombError, SyntaxError) as exc:
            raise HTTPException(400, "截图损坏或格式不正确") from exc
    return decoded


class ThreadChatRequest(BaseModel):
    screenshots: list[str] = Field(default_factory=list, max_length=4)
    message: str
    selected_text: str = ""
    cli_agent: str = "auto"
    cli_model: str = ""
    subject: str = ""
    book_slug: str = ""
    chapter_id: str = ""
    note_filename: str = ""
    attach_active_context: bool = False
    extra_refs: list[dict[str, str]] = Field(default_factory=list)
    client_message_id: str = ""
    mode: str = ""

    @field_validator(
        "selected_text",
        "cli_agent",
        "cli_model",
        "subject",
        "book_slug",
        "chapter_id",
        "note_filename",
        "client_message_id",
        mode="before",
    )
    @classmethod
    def _coerce_optional_str(cls, value: Any) -> str:
        if value is None:
            return ""
        return str(value)

    @field_validator("extra_refs", mode="before")
    @classmethod
    def _coerce_extra_refs(cls, value: Any) -> list[dict[str, str]]:
        if not isinstance(value, list):
            return []
        cleaned: list[dict[str, str]] = []
        for item in value:
            if isinstance(item, dict):
                cleaned.append(
                    {
                        str(k): str(v)
                        for k, v in item.items()
                        if v is not None and str(k).strip()
                    }
                )
        return cleaned


class UpdateBookRequest(BaseModel):
    title: str | None = None
    subject: str | None = None
    course: str | None = None
    template_profile: str | None = None


class SaveNoteRequest(BaseModel):
    content: str
    snapshot_reason: str | None = None


class RollbackNoteRequest(BaseModel):
    snapshot_id: str


class SyncObsidianRequest(BaseModel):
    vault_path: str | None = None
    subdir: str | None = None
    preserve_user_edits: bool = True


class ChatRequest(BaseModel):
    message: str
    selected_text: str | None = ""
    mode: str = "auto"
    cli_agent: str = ""
    cli_model: str = ""
    client_message_id: str | None = ""


class LinkBatchRequest(BaseModel):
    paths: list[str]
    subject: str = "未分类"
    course: str = ""
    source_kind: str = "auto"
    template_profile: str = ""
    ocr_mode: Literal["auto", "always", "off"] = "auto"
    render_pages: bool = True
    chunk_pages: int = 15
    auto_generate: bool = False
    cli_agent: str = "auto"
    cli_model: str = ""
    smart_merge: bool = False
    allow_local_fallback: bool = False


class MergeBooksRequest(BaseModel):
    target_slug: str
    source_slugs: list[str]
    merged_title: str | None = None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sse_event(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _validate_segment(value: str, label: str) -> str:
    if not value or value in {".", ".."}:
        raise HTTPException(status_code=400, detail=f"Invalid {label}")
    if "/" in value or "\\" in value or "\x00" in value:
        raise HTTPException(status_code=400, detail=f"Invalid {label}")
    if Path(value).name != value:
        raise HTTPException(status_code=400, detail=f"Invalid {label}")
    return value


def _safe_child_path(base_dir: Path, *parts: str) -> Path:
    base_resolved = base_dir.resolve()
    target = base_resolved.joinpath(*parts).resolve()
    if not target.is_relative_to(base_resolved):
        raise HTTPException(status_code=400, detail="Invalid path")
    return target


def _safe_asset_path(
    assets_dir: Path,
    filename: str,
    allowed_roots: tuple[Path, ...],
) -> Path | None:
    """Resolve an asset file inside `assets_dir`, safely allowing symlinks pointing within `allowed_roots`."""
    try:
        assets_resolved = assets_dir.resolve()
    except OSError:
        return None
    direct = assets_dir / filename
    try:
        if direct.parent.resolve() != assets_resolved:
            return None
        resolved = direct.resolve(strict=True)
    except OSError:
        return None
    if not resolved.is_file():
        return None
    for root in allowed_roots:
        try:
            if resolved.is_relative_to(root.resolve()):
                return resolved
        except OSError:
            continue
    return None


def _normalize_local_import_path(raw: str) -> str:
    """Normalize a user-provided local filesystem path (trimming whitespace, outer quotes, and `file://` URIs)."""
    cleaned = raw.strip()
    if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in ("'", '"'):
        cleaned = cleaned[1:-1].strip()
    if cleaned.lower().startswith("file://"):
        parsed = urlparse(cleaned)
        if parsed.scheme.lower() == "file":
            uri_path = unquote(parsed.path or "")
            if parsed.netloc and parsed.netloc not in ("", "localhost"):
                uri_path = f"//{parsed.netloc}{uri_path}"
            cleaned = uri_path
    return cleaned


def _materialize_symlinks_pointing_into(source_root: Path, candidate_dirs: list[Path]) -> int:
    """Replace symlinks inside `candidate_dirs` whose resolved target lies inside `source_root` with real copies."""
    resolved_root = source_root.resolve()
    materialized = 0
    seen_dirs: set[Path] = set()
    for assets_dir in candidate_dirs:
        resolved_dir = assets_dir.resolve()
        if resolved_dir in seen_dirs:
            continue
        seen_dirs.add(resolved_dir)
        try:
            entries = list(resolved_dir.iterdir())
        except FileNotFoundError:
            continue
        for entry in entries:
            if not entry.is_symlink():
                continue
            target = entry.resolve()
            if not target.is_relative_to(resolved_root) or not target.is_file():
                continue
            tmp_path = entry.with_name(f".{entry.name}.{uuid.uuid4().hex[:8]}.tmp")
            try:
                shutil.copy2(target, tmp_path)
                os.replace(tmp_path, entry)
                materialized += 1
            finally:
                tmp_path.unlink(missing_ok=True)
    return materialized


def _unlink_symlinks_pointing_into(source_root: Path, candidate_dirs: list[Path]) -> int:
    """Remove symlinks inside `candidate_dirs` whose resolved target lies inside `source_root`."""
    resolved_root = source_root.resolve()
    removed = 0
    seen_dirs: set[Path] = set()
    for assets_dir in candidate_dirs:
        try:
            resolved_dir = assets_dir.resolve()
        except OSError:
            continue
        if resolved_dir in seen_dirs or not resolved_dir.is_dir():
            continue
        seen_dirs.add(resolved_dir)
        for entry in assets_dir.iterdir():
            if not entry.is_symlink():
                continue
            try:
                target = entry.resolve(strict=True)
            except OSError:
                continue
            if target.is_relative_to(resolved_root):
                try:
                    entry.unlink()
                    removed += 1
                except OSError:
                    pass
    return removed


def _validate_subject_segment(subject: str, *, allow_general: bool = False) -> str:
    safe = _validate_segment(subject, "subject")
    if safe == GENERAL_SUBJECT_KEY:
        if allow_general:
            return GENERAL_SUBJECT_KEY
        raise HTTPException(status_code=400, detail="通用自由对话没有对应的 Obsidian 学科目录")
    if safe.startswith(".") or safe.lower() == "assets":
        raise HTTPException(status_code=400, detail="Invalid subject")
    return safe


def _serialize_subject_directory(entry: dict[str, Any]) -> dict[str, Any]:
    books_raw = entry.get("books", [])
    return {
        **entry,
        "books": [b.model_dump() if isinstance(b, BaseModel) else b for b in books_raw],
    }


def _invoke_open_in_obsidian(
    rel_path: str,
    vault_name: str,
    vault_path: str,
) -> tuple[bool, str]:
    """Call `open_in_obsidian` with `vault_path`, preserving compatibility with 2-arg stubs."""
    params = inspect.signature(open_in_obsidian).parameters
    vp_param = params.get("vault_path")
    if vp_param is not None:
        if vp_param.kind is inspect.Parameter.KEYWORD_ONLY:
            return open_in_obsidian(rel_path, vault_name, vault_path=vault_path)
        return open_in_obsidian(rel_path, vault_name, vault_path)
    if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return open_in_obsidian(rel_path, vault_name, vault_path=vault_path)
    if any(p.kind is inspect.Parameter.VAR_POSITIONAL for p in params.values()) or len(params) >= 3:
        return open_in_obsidian(rel_path, vault_name, vault_path)
    return open_in_obsidian(rel_path, vault_name)


def _resolve_safe_vault_rel_path(vault: Path, raw_rel_path: str) -> str:
    cleaned = raw_rel_path.strip().replace("\\", "/")
    if not cleaned or cleaned.startswith("/") or "\x00" in cleaned:
        raise HTTPException(status_code=400, detail="Invalid rel_path")
    parts = [part for part in cleaned.split("/") if part]
    if not parts or any(part in {".", ".."} for part in parts):
        raise HTTPException(status_code=400, detail="Invalid rel_path")
    vault_resolved = vault.resolve()
    target = vault_resolved.joinpath(*parts).resolve()
    if not target.is_relative_to(vault_resolved):
        raise HTTPException(status_code=400, detail="Invalid rel_path")
    return target.relative_to(vault_resolved).as_posix()


def _find_book_summary(
    books_dir: Path,
    notes_dir: Path,
    slug: str,
    cfg: AppConfig | None = None,
) -> BookSummary | None:
    for book in list_books(books_dir, notes_dir, cfg=cfg):
        if book.slug == slug:
            return book
    return None


def _ensure_book_exists(books_dir: Path, slug: str) -> BookMetadata:
    try:
        return get_book_meta(books_dir, slug)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Book '{slug}' not found") from exc


def _make_chat_message(
    role: Literal["user", "assistant"],
    content: str,
    selected_text: str = "",
    canvas_markdown: str | None = None,
    terminal_prompt: str | None = None,
    cli_agent: str | None = None,
    cli_model: str | None = None,
    cli_model_label: str | None = None,
    tool_events: list[dict[str, Any]] | None = None,
    note_updated_on_disk: bool = False,
    snapshot_id: str | None = None,
    context_pack: dict[str, Any] | None = None,
) -> dict[str, Any]:
    msg: dict[str, Any] = {
        "id": uuid.uuid4().hex,
        "role": role,
        "content": content,
        "selected_text": selected_text,
        "canvas_markdown": canvas_markdown,
        "terminal_prompt": terminal_prompt,
        "created_at": _utc_now_iso(),
    }
    if cli_agent is not None:
        msg["cli_agent"] = cli_agent
    if cli_model:
        msg["cli_model"] = cli_model
    if cli_model_label:
        msg["cli_model_label"] = cli_model_label
    if tool_events:
        msg["tool_events"] = tool_events
    if note_updated_on_disk:
        msg["note_updated_on_disk"] = True
    if snapshot_id:
        msg["snapshot_id"] = snapshot_id
    if context_pack is not None:
        msg["context_pack"] = context_pack
    return msg


def _persist_stopped_partial(
    threads_dir: Path,
    thread_id: str,
    user_msg_id: str,
    text: str,
    **meta: Any,
) -> dict[str, Any] | None:
    """Keep the half-finished answer when a chat turn is stopped / disconnected mid-stream.

    Only commits when the turn is still pending (never resurrects a recalled turn or
    deleted thread) and there is visible text to keep.
    """
    clean = (text or "").strip()
    if not clean:
        return None
    try:
        latest = pending_thread(threads_dir, thread_id, user_msg_id)
        if latest is None:
            return None
        msg = _make_chat_message(role="assistant", content=clean, **meta)
        msg["stopped"] = True
        latest.messages.append(msg)
        save_thread(threads_dir, latest)
        return msg
    except Exception:
        logger.warning("Failed to persist stopped partial answer for thread %s", thread_id, exc_info=True)
        return None


def _validate_material_upload(filename: str | None, content: bytes) -> tuple[str, str]:
    """Validate uploaded material filename, extension, and file signature across all supported formats."""
    try:
        return validate_material_bytes(filename, content)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _load_chapter_supplement_pages(
    books_dir: Path,
    book_meta: BookMetadata,
    chapter_id: str,
) -> dict[str, list[PageContent]]:
    """Load extracted pages for supplements targeting `chapter_id`."""
    result: dict[str, list[PageContent]] = {}
    for sup in getattr(book_meta, "supplements", []) or []:
        if sup.target_chapter_id and sup.target_chapter_id != chapter_id:
            continue
        try:
            pages = get_supplement_pages(books_dir, book_meta.slug, sup.supplement_id)
            if pages:
                result[sup.supplement_id] = pages
        except Exception:
            continue
    return result


def _get_threads_dir(paths: dict[str, Path]) -> Path:
    return paths["books_dir"].parent / "threads"


_NATURAL_NUM_RE = re.compile(r"(\d+)")


def _natural_sort_key(text: str) -> tuple[tuple[int, int | str], ...]:
    parts = _NATURAL_NUM_RE.split((text or "").strip().lower())
    return tuple((0, int(p)) if p.isdigit() else (1, p) for p in parts if p)


def _folder_materials(root: Path) -> list[str]:
    """Collect visible course files without following links out of the selected tree."""
    files = []
    for directory, dirs, names in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d != "__MACOSX"]
        for name in names:
            if name.startswith((".", "~$")) or not name.lower().endswith(SUPPORTED_SOURCE_EXTENSIONS_TUPLE):
                continue
            path = Path(directory) / name
            if not path.is_symlink() and path.is_file():
                files.append(str(path))
    return sorted(files, key=_natural_sort_key)


def _build_course_catalog(
    *,
    books_dir: Path,
    notes_dir: Path,
    cfg: AppConfig,
    subject: str,
    subject_dir: Path | None,
) -> dict[str, Any] | None:
    """Build a naturally-ordered Active Course Workspace Catalog for autonomous AI browsing."""
    clean_subject = (subject or "").strip()
    if not clean_subject or clean_subject == GENERAL_SUBJECT_KEY:
        return None

    target_norm = sanitize_filename(clean_subject, fallback="未分类")
    matched_metas: list[BookMetadata] = []
    if books_dir.exists():
        for book_dir in books_dir.iterdir():
            meta_path = book_dir / "meta.json"
            if not book_dir.is_dir() or not meta_path.is_file():
                continue
            try:
                meta = BookMetadata.model_validate_json(meta_path.read_text(encoding="utf-8"))
            except Exception:
                continue
            book_subj = (meta.subject or "").strip() or "未分类"
            if (
                book_subj == clean_subject
                or sanitize_filename(book_subj, fallback="未分类") == target_norm
            ):
                matched_metas.append(meta)

    matched_metas.sort(key=lambda m: (_natural_sort_key(m.title), _natural_sort_key(m.slug)))

    materials: list[dict[str, Any]] = []
    for meta in matched_metas:
        source_kind = get_source_kind(meta)
        book_notes_dir = resolve_book_notes_dir_from_meta(meta, notes_dir, cfg=cfg)
        chapters_entries: list[dict[str, Any]] = []
        for ch in meta.chapters:
            note_file = book_notes_dir / ch.note_filename
            has_note = False
            try:
                has_note = note_file.is_file() and note_file.stat().st_size > 0
            except OSError:
                has_note = False
            chapters_entries.append(
                {
                    "chapter_id": ch.chapter_id,
                    "title": ch.title,
                    "start_page": ch.start_page,
                    "end_page": ch.end_page,
                    "dump_path": f"data/books/{meta.slug}/chapters/{ch.chapter_id}.md",
                    "pages_dir": f"data/books/{meta.slug}/pages/",
                    "note_path": str(note_file),
                    "has_note": has_note,
                }
            )
        sup_entries: list[dict[str, Any]] = []
        for sup in getattr(meta, "supplements", []) or []:
            sup_rel = (sup.dump_rel or "").strip() or f"supplements/{sup.supplement_id}/content.md"
            sup_entries.append(
                {
                    "supplement_id": sup.supplement_id,
                    "title": sup.title,
                    "source_kind": sup.source_kind,
                    "dump_path": f"data/books/{meta.slug}/{sup_rel}",
                }
            )
        materials.append(
            {
                "title": meta.title,
                "slug": meta.slug,
                "source_kind": source_kind,
                "course": meta.course,
                "page_count": meta.page_count,
                "chapters": chapters_entries,
                "supplements": sup_entries,
            }
        )

    existing_note_entries: list[dict[str, str]] = []
    if subject_dir is not None and subject_dir.exists() and subject_dir.is_dir():
        note_files: list[Path] = []
        try:
            for item in subject_dir.rglob("*.md"):
                if not item.is_file():
                    continue
                rel = item.relative_to(subject_dir)
                if any(part.startswith(".") or part.lower() == "assets" for part in rel.parts):
                    continue
                fname = item.name
                if (
                    fname.startswith(".")
                    or (fname.startswith("00-") and fname.endswith("-MOC.md"))
                    or fname == "00-总览-MOC.md"
                    or fname == "00-学习总览-Dashboard.md"
                ):
                    continue
                note_files.append(item)
        except OSError:
            note_files = []
        note_files.sort(key=lambda p: _natural_sort_key(p.relative_to(subject_dir).as_posix()))
        for nf in note_files:
            rel_name = nf.relative_to(subject_dir).as_posix()
            existing_note_entries.append(
                {
                    "filename": rel_name,
                    "path": str(nf.resolve()),
                }
            )

    tpl_profile = infer_template_profile(clean_subject)
    if matched_metas and matched_metas[0].template_profile:
        tpl_profile = matched_metas[0].template_profile

    return {
        "subject": clean_subject,
        "template_profile": tpl_profile,
        "template_path": f".agents/skills/pdf-review-notes/references/templates/{tpl_profile}.md",
        "obsidian_subject_dir": str(subject_dir) if subject_dir is not None else "",
        "materials": materials,
        "existing_notes": existing_note_entries,
    }


def _resolve_subject_dir_and_notes(
    cfg: AppConfig,
    subject: str,
) -> tuple[Path | None, list[str]]:
    """Resolve optional Obsidian subject folder and list non-MOC `.md` filenames."""
    clean_subject = (subject or "").strip()
    if not clean_subject or clean_subject == GENERAL_SUBJECT_KEY or not is_obsidian_direct_active(cfg):
        return None, []
    try:
        vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
        clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
        shelf_root = vault / clean_subdir if clean_subdir else vault
        shelf_resolved = shelf_root.resolve()
        direct_cand = (shelf_resolved / clean_subject).resolve()
        if direct_cand.is_relative_to(shelf_resolved) and direct_cand.is_dir():
            subject_dir: Path | None = direct_cand
        else:
            folder_name = sanitize_filename(clean_subject, fallback="未分类")
            cand = (shelf_resolved / folder_name).resolve()
            subject_dir = cand if cand.is_relative_to(shelf_resolved) else None
        existing_notes: list[str] = []
        if subject_dir is not None and subject_dir.is_dir():
            subject_resolved = subject_dir.resolve()
            existing_notes = sorted(
                p.relative_to(subject_resolved).as_posix()
                for p in subject_resolved.rglob("*.md")
                if p.is_file()
                and not any(
                    part.startswith(".") or part.lower() == "assets"
                    for part in p.relative_to(subject_resolved).parts
                )
                and not (
                    len(p.relative_to(subject_resolved).parts) == 1
                    and (
                        (p.name.startswith("00-") and p.name.endswith("-MOC.md"))
                        or p.name == "00-学习总览-Dashboard.md"
                    )
                )
            )
        return subject_dir, existing_notes
    except Exception:
        return None, []


def _collect_chapter_page_images(
    books_dir: Path,
    slug: str,
    chapter: ChapterMeta,
) -> list[Path]:
    pages_dir = books_dir / slug / "pages"
    priority_nums = sorted(
        set(list(chapter.formula_heavy_pages) + list(chapter.scanned_pages))
    )
    page_image_paths: list[Path] = []
    seen_imgs: set[Path] = set()
    for pnum in priority_nums:
        cand = pages_dir / f"page_{pnum:04d}.png"
        if cand.is_file() and cand not in seen_imgs:
            seen_imgs.add(cand)
            page_image_paths.append(cand)
    for rel_img in chapter.page_images:
        cand = books_dir / slug / rel_img
        if cand.is_file() and cand not in seen_imgs:
            seen_imgs.add(cand)
            page_image_paths.append(cand)
    return page_image_paths


def _resolve_thread_extra_refs(
    extra_refs: list[dict[str, str]],
    books_dir: Path,
    notes_dir: Path,
    cfg: AppConfig,
) -> tuple[list[dict[str, str]], list[Path]]:
    """Resolve user-selected extra referenced slides/chapters/notes into structured context items."""
    items: list[dict[str, str]] = []
    extra_dirs: list[Path] = []
    seen_keys: set[tuple[str, str, str, str]] = set()

    for raw_ref in extra_refs:
        if not isinstance(raw_ref, dict):
            continue
        ref_slug = (raw_ref.get("book_slug") or "").strip()
        ref_ch_raw = (raw_ref.get("chapter_id") or "").strip()
        ref_subject = (raw_ref.get("subject") or "").strip()
        ref_filename = (raw_ref.get("filename") or "").strip()
        ref_label = (raw_ref.get("label") or raw_ref.get("title") or "").strip()

        if ref_slug:
            safe_slug = _validate_segment(ref_slug, "extra_ref book_slug")
            try:
                ref_meta = get_book_meta(books_dir, safe_slug)
            except FileNotFoundError:
                if raw_ref.get("kind"):
                    raise HTTPException(status_code=404, detail="资料已移除，请重新引用")
                continue
            kind = raw_ref.get("kind")
            if kind == "source":
                # Resolve only paths recorded by the parser. A whole textbook
                # expands to its chapters, never just the first chapter.
                root = books_dir / safe_slug
                supplement_id = raw_ref.get("supplement_id")
                if supplement_id:
                    sup = next((s for s in ref_meta.supplements if s.supplement_id == supplement_id), None)
                    if sup is None:
                        raise HTTPException(status_code=404, detail="补充资料已变更，请重新引用")
                    dump = _safe_child_path(root, sup.dump_rel)
                    sources = [(sup.file_name, sup.target_chapter_id, dump, dump.parent / "pages")]
                else:
                    sources = [
                        (
                            ref_meta.file_name if len(ref_meta.chapters) == 1 else f"{ref_meta.file_name} · {ch.title}",
                            ch.chapter_id,
                            root / "chapters" / f"{ch.chapter_id}.md",
                            root / "pages",
                        )
                        for ch in ref_meta.chapters if not ref_ch_raw or ch.chapter_id == ref_ch_raw
                    ]
                if not sources:
                    raise HTTPException(status_code=404, detail="资料章节已变更，请重新引用")
                for source_title, chapter_id, dump, pages in sources:
                    if not dump.is_file():
                        raise HTTPException(status_code=404, detail=f"找不到解析原文：{source_title}")
                    key = (safe_slug, chapter_id, "", str(dump))
                    if key in seen_keys:
                        continue
                    seen_keys.add(key)
                    items.append({
                        "title": source_title, "book_slug": safe_slug, "chapter_id": chapter_id,
                        "subject": ref_meta.subject, "dump_path": str(dump), "pages_dir": str(pages),
                    })
                continue

            ref_ch_id = ref_ch_raw or (
                ref_meta.chapters[0].chapter_id if ref_meta.chapters else "ch01"
            )
            safe_ch = _validate_segment(ref_ch_id, "extra_ref chapter_id")
            matched_ch = next(
                (ch for ch in ref_meta.chapters if ch.chapter_id == safe_ch),
                ref_meta.chapters[0] if ref_meta.chapters else None,
            )
            ref_notes_dir = resolve_book_notes_dir_from_meta(ref_meta, notes_dir, cfg=cfg)
            extra_dirs.append(ref_notes_dir)

            if kind == "note":
                if matched_ch is None or matched_ch.chapter_id != safe_ch:
                    raise HTTPException(status_code=404, detail="笔记章节已变更，请重新引用")
                note = ref_notes_dir / matched_ch.note_filename
                if not note.is_file():
                    raise HTTPException(status_code=404, detail=f"找不到引用的笔记：{note.name}")
                key = (safe_slug, safe_ch, str(note), "")
                if key not in seen_keys:
                    seen_keys.add(key)
                    items.append({
                        "title": note.name, "book_slug": safe_slug, "chapter_id": safe_ch,
                        "subject": ref_meta.subject, "note_path": str(note),
                    })
                continue

            note_name = ref_filename or (matched_ch.note_filename if matched_ch is not None else "")
            if note_name:
                safe_note = _validate_segment(note_name, "extra_ref filename")
                if not safe_note.endswith(".md"):
                    safe_note += ".md"
                note_path_str = str(ref_notes_dir / safe_note)
            else:
                note_path_str = ""

            dump_path_str = str(books_dir / safe_slug / "chapters" / f"{safe_ch}.md")
            pages_dir_str = str(books_dir / safe_slug / "pages")
            if ref_label:
                title = ref_label
            elif matched_ch is not None and matched_ch.title and matched_ch.title != ref_meta.title:
                title = f"{ref_meta.title} — {matched_ch.title}"
            else:
                title = ref_meta.title

            dedup_key = (safe_slug, safe_ch, note_path_str, dump_path_str)
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)
            items.append(
                {
                    "title": title,
                    "book_slug": safe_slug,
                    "chapter_id": safe_ch,
                    "subject": (ref_meta.subject or "").strip(),
                    "dump_path": dump_path_str,
                    "note_path": note_path_str,
                    "pages_dir": pages_dir_str,
                }
            )
            continue

        if ref_subject and ref_filename:
            safe_subj = _validate_subject_segment(ref_subject, allow_general=False)
            safe_fname = _validate_segment(ref_filename, "extra_ref filename")
            if not safe_fname.endswith(".md"):
                safe_fname += ".md"
            note_path_str = ""
            if is_obsidian_direct_active(cfg):
                try:
                    doc = read_subject_note(cfg, safe_subj, safe_fname)
                    note_path_str = doc.path
                    extra_dirs.append(Path(doc.path).parent)
                except Exception:
                    note_path_str = ""
            title = ref_label or f"{safe_subj}/{safe_fname}"
            dedup_key = ("", "", note_path_str or safe_fname, safe_subj)
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)
            entry: dict[str, str] = {
                "title": title,
                "subject": safe_subj,
                "filename": safe_fname,
            }
            if note_path_str:
                entry["note_path"] = note_path_str
            items.append(entry)
            continue

        # Fallback: pass through raw structured context dicts if already formatted.
        dump_p = (raw_ref.get("dump_path") or "").strip()
        note_p = (raw_ref.get("note_path") or "").strip()
        pages_d = (raw_ref.get("pages_dir") or "").strip()
        if any((ref_label, dump_p, note_p, pages_d)):
            dedup_key = ("", "", note_p, dump_p or ref_label)
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)
            entry = {}
            if ref_label:
                entry["title"] = ref_label
            if dump_p:
                entry["dump_path"] = dump_p
            if note_p:
                entry["note_path"] = note_p
                extra_dirs.append(Path(note_p).parent)
            if pages_d:
                entry["pages_dir"] = pages_d
            if ref_subject:
                entry["subject"] = ref_subject
            items.append(entry)

    return items, extra_dirs


def _resolve_web_dist_dir() -> Path | None:
    """Locate built frontend `web/dist`, falling back to package repo root."""
    candidate = get_paths()["web_dist_dir"]
    if (candidate / "index.html").is_file():
        return candidate
    pkg_dist = Path(__file__).resolve().parents[3] / "web" / "dist"
    if (pkg_dist / "index.html").is_file():
        return pkg_dist
    return None


def _get_obsidian_watch_root(cfg: AppConfig) -> Path | None:
    """Return the resolved Obsidian target directory to watch when connected."""
    if not is_obsidian_direct_active(cfg):
        return None
    try:
        vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
        clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
        target = vault / clean_subdir if clean_subdir else vault
        target.mkdir(parents=True, exist_ok=True)
        return target.resolve()
    except OSError:
        return None


def _discover_vault_subjects(books_dir: Path, cfg: AppConfig) -> list[str]:
    """Scan connected Obsidian Vault `<vault>/<subdir>/` for real subject folders + parsed books' subjects."""
    vault_dirs: list[str] = []
    seen: set[str] = set()

    vault_str = cfg.obsidian_vault_path.strip()
    if vault_str:
        try:
            vault = Path(vault_str).expanduser().resolve()
            if vault.exists() and vault.is_dir():
                clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
                shelf_root = vault / clean_subdir if clean_subdir else vault
                if shelf_root.exists() and shelf_root.is_dir():
                    for child in sorted(shelf_root.iterdir(), key=lambda p: p.name):
                        if not child.is_dir():
                            continue
                        name = child.name.strip()
                        if (
                            not name
                            or name.startswith(".")
                            or name.lower() == "assets"
                            or name == "未分类"
                        ):
                            continue
                        if name not in seen:
                            seen.add(name)
                            vault_dirs.append(name)
        except OSError:
            pass

    book_subjects: list[str] = []
    if books_dir.exists():
        for book_dir in sorted(books_dir.iterdir()):
            meta_path = book_dir / "meta.json"
            if not book_dir.is_dir() or not meta_path.is_file():
                continue
            try:
                meta = BookMetadata.model_validate_json(meta_path.read_text(encoding="utf-8"))
            except Exception:
                continue
            subj = (meta.subject or "").strip()
            if subj and subj != "未分类" and subj not in seen:
                seen.add(subj)
                book_subjects.append(subj)

    book_subjects.sort()
    return [*vault_dirs, *book_subjects]


def _watch_book_targets(
    books_dir: Path, notes_dir: Path, cfg: AppConfig
) -> list[tuple[BookMetadata, Path]]:
    targets = []
    if books_dir.exists():
        for book_dir in sorted(books_dir.iterdir()):
            meta_path = book_dir / "meta.json"
            if not book_dir.is_dir() or not meta_path.exists():
                continue
            try:
                meta = BookMetadata.model_validate_json(meta_path.read_text(encoding="utf-8"))
                target_dir = resolve_book_notes_dir_from_meta(meta, notes_dir, cfg=cfg).resolve()
            except Exception:
                continue
            targets.append((meta, target_dir))
    return targets


def _match_obsidian_book_change(
    resolved: Path,
    obsidian_root: Path,
    books_dir: Path,
    notes_dir: Path,
    cfg: AppConfig,
    targets: list[tuple[BookMetadata, Path]] | None = None,
) -> dict[str, str] | None:
    """Map an Obsidian vault filesystem change back to its `(book_slug, filename)`."""
    if not resolved.is_relative_to(obsidian_root):
        return None

    if targets is None:
        targets = _watch_book_targets(books_dir, notes_dir, cfg)
    for meta, target_dir in targets:
        if not resolved.is_relative_to(target_dir):
            continue

        rel_in_book = resolved.relative_to(target_dir).as_posix()
        book_subject = sanitize_filename((meta.subject or "").strip() or "未分类", fallback="未分类")
        kind = get_source_kind(meta)
        if kind == "textbook":
            return {
                "book_slug": meta.slug,
                "subject": book_subject,
                "filename": rel_in_book,
                "kind": "note",
                "timestamp": _utc_now_iso(),
            }

        # For slides / single_chapter sharing a subject folder, match exact note or slug-prefixed asset.
        expected_notes = {Path(ch.note_filename).name for ch in meta.chapters}
        if resolved.parent == target_dir and resolved.name in expected_notes:
            return {
                "book_slug": meta.slug,
                "subject": book_subject,
                "filename": resolved.name,
                "kind": "note",
                "timestamp": _utc_now_iso(),
            }
        if rel_in_book.startswith("assets/") and resolved.name.startswith(f"{meta.slug}_"):
            return {
                "book_slug": meta.slug,
                "subject": book_subject,
                "filename": rel_in_book,
                "kind": "note",
                "timestamp": _utc_now_iso(),
            }

    rel = resolved.relative_to(obsidian_root)
    rel_from_root = rel.as_posix()
    rel_parts = rel.parts
    if len(rel_parts) >= 2 and not rel_parts[0].startswith(".") and rel_parts[0].lower() != "assets":
        subject_name = rel_parts[0]
        sub_filename = rel_parts[1] if len(rel_parts) == 2 else "/".join(rel_parts[1:])
        return {
            "book_slug": "*",
            "subject": subject_name,
            "filename": sub_filename,
            "rel_path": rel_from_root,
            "kind": "obsidian",
            "timestamp": _utc_now_iso(),
        }
    return {
        "book_slug": "*",
        "subject": "",
        "filename": rel_from_root,
        "rel_path": rel_from_root,
        "kind": "obsidian",
        "timestamp": _utc_now_iso(),
    }


def _classify_fs_change(
    changed_path: Path,
    notes_dir: Path,
    books_dir: Path,
    obsidian_root: Path | None = None,
    cfg: AppConfig | None = None,
    targets: list[tuple[BookMetadata, Path]] | None = None,
) -> dict[str, str] | None:
    """Convert a changed filesystem path into an SSE `fs_change` event payload."""
    try:
        resolved = changed_path.resolve()
    except OSError:
        resolved = changed_path

    name = resolved.name
    if not name or name.startswith(".") or name.endswith("~") or name.endswith(".tmp"):
        return None

    if obsidian_root is not None and cfg is not None and resolved.is_relative_to(obsidian_root):
        return _match_obsidian_book_change(resolved, obsidian_root, books_dir, notes_dir, cfg, targets)

    notes_resolved = notes_dir.resolve()
    if resolved.is_relative_to(notes_resolved):
        rel = resolved.relative_to(notes_resolved)
        parts = rel.parts
        if len(parts) < 2:
            return None
        book_slug = parts[0]
        if book_slug.startswith("."):
            return None
        filename = "/".join(parts[1:])
        return {
            "book_slug": book_slug,
            "filename": filename,
            "kind": "note",
            "timestamp": _utc_now_iso(),
        }

    books_resolved = books_dir.resolve()
    if resolved.is_relative_to(books_resolved):
        rel = resolved.relative_to(books_resolved)
        parts = rel.parts
        if len(parts) < 2:
            return None
        book_slug = parts[0]
        if book_slug.startswith("."):
            return None
        # Ignore internal chat history, session & snapshot writes to avoid self-triggered reload loops.
        if parts[1] in ("chats", "history"):
            return None
        filename = "/".join(parts[1:])
        return {
            "book_slug": book_slug,
            "filename": filename,
            "kind": "book",
            "timestamp": _utc_now_iso(),
        }

    return None


def _classify_change_batch(
    paths: list[Path], notes_dir: Path, books_dir: Path, obsidian_root: Path | None, cfg: AppConfig
) -> list[dict[str, str]]:
    """Read book metadata at most once per watch batch, never cache across imports."""
    targets = None
    unique = {}
    for path in paths:
        if targets is None and obsidian_root and path.is_relative_to(obsidian_root):
            targets = _watch_book_targets(books_dir, notes_dir, cfg)
        event = _classify_fs_change(path, notes_dir, books_dir, obsidian_root, cfg, targets)
        if event:
            key = (event["book_slug"], event.get("subject", ""), event["filename"], event["kind"])
            unique[key] = event
    return list(unique.values())


def _snapshot_mtimes(roots: tuple[Path, ...]) -> dict[Path, int]:
    """Snapshot file mtimes under watch roots for fallback polling."""
    snapshot: dict[Path, int] = {}
    for root in roots:
        if not root.exists():
            continue
        try:
            for item in root.rglob("*"):
                if item.is_file():
                    try:
                        snapshot[item] = item.stat().st_mtime_ns
                    except OSError:
                        continue
        except OSError:
            continue
    return snapshot


_QUEUE_WAIT_TIMEOUT = object()
_QUEUE_WAIT_SHUTDOWN = object()

_ACTIVE_SHUTDOWN_EVENTS: set[tuple[asyncio.AbstractEventLoop, asyncio.Event]] = set()
_UVICORN_ORIG_HANDLE_EXIT: Any = None


def _signal_active_shutdown_events() -> None:
    """Signal every registered lifespan `shutdown_event` on its owning event loop."""
    for loop, evt in tuple(_ACTIVE_SHUTDOWN_EVENTS):
        if loop.is_closed():
            continue
        try:
            loop.call_soon_threadsafe(evt.set)
        except RuntimeError:
            pass


def _install_uvicorn_exit_hook() -> None:
    """Idempotently hook Uvicorn exit/shutdown so SSE streams close before connection draining."""
    global _UVICORN_ORIG_HANDLE_EXIT
    try:
        import uvicorn
        import uvicorn.server as uvicorn_server_mod
    except Exception:
        return

    server_cls = getattr(uvicorn, "Server", None)
    if server_cls is None:
        return

    handle_exit = getattr(server_cls, "handle_exit", None)
    if callable(handle_exit) and not getattr(handle_exit, "_ai_learning_patched", False):
        _UVICORN_ORIG_HANDLE_EXIT = handle_exit

        def _wrapped_handle_exit(self: Any, sig: int, frame: Any) -> Any:
            _signal_active_shutdown_events()
            return handle_exit(self, sig, frame)

        _wrapped_handle_exit._ai_learning_patched = True  # type: ignore[attr-defined]
        server_cls.handle_exit = _wrapped_handle_exit  # type: ignore[method-assign]

    shutdown = getattr(server_cls, "shutdown", None)
    if callable(shutdown) and not getattr(shutdown, "_ai_learning_patched", False):

        async def _wrapped_shutdown(self: Any, sockets: Any = None) -> Any:
            _signal_active_shutdown_events()
            return await shutdown(self, sockets=sockets)

        _wrapped_shutdown._ai_learning_patched = True  # type: ignore[attr-defined]
        server_cls.shutdown = _wrapped_shutdown  # type: ignore[method-assign]

    # Under `uvicorn --reload`, `Server.capture_signals()` registers `self.handle_exit`
    # before importing `ai_learning.web.app`. Rebind any live main-thread signal handler
    # still pointing at the unpatched `Server.handle_exit`.
    if (
        _UVICORN_ORIG_HANDLE_EXIT is not None
        and threading.current_thread() is threading.main_thread()
    ):
        handled_sigs = getattr(
            uvicorn_server_mod, "HANDLED_SIGNALS", (signal.SIGINT, signal.SIGTERM)
        )
        for sig in handled_sigs:
            try:
                current = signal.getsignal(sig)
            except (ValueError, OSError):
                continue
            bound_self = getattr(current, "__self__", None)
            bound_func = getattr(current, "__func__", None)
            if isinstance(bound_self, server_cls) and bound_func is _UVICORN_ORIG_HANDLE_EXIT:
                try:
                    signal.signal(sig, bound_self.handle_exit)
                except (ValueError, OSError):
                    pass


_install_uvicorn_exit_hook()


async def _bridge_stop_events(
    sources: list[asyncio.Event],
    target: asyncio.Event,
) -> None:
    """Mirror the first set event among `sources` into `target` immediately."""
    if any(src.is_set() for src in sources):
        target.set()
        return
    if not sources:
        return
    if len(sources) == 1:
        await sources[0].wait()
        target.set()
        return
    waiters = [asyncio.create_task(src.wait()) for src in sources]
    try:
        await asyncio.wait(waiters, return_when=asyncio.FIRST_COMPLETED)
        target.set()
    finally:
        for waiter in waiters:
            if not waiter.done():
                waiter.cancel()
        await asyncio.gather(*waiters, return_exceptions=True)


async def _wait_for_any_event(events: list[asyncio.Event], timeout: float) -> bool:
    """Wait up to `timeout` seconds for any event in `events` to be set."""
    if any(evt.is_set() for evt in events):
        return True
    if not events:
        await asyncio.sleep(timeout)
        return False
    if len(events) == 1:
        try:
            await asyncio.wait_for(events[0].wait(), timeout=timeout)
            return True
        except asyncio.TimeoutError:
            return False
    waiters = [asyncio.create_task(evt.wait()) for evt in events]
    try:
        done, _pending = await asyncio.wait(
            waiters, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
        )
        return bool(done)
    finally:
        for waiter in waiters:
            if not waiter.done():
                waiter.cancel()
        await asyncio.gather(*waiters, return_exceptions=True)


async def _get_or_shutdown(
    queue: asyncio.Queue[Any],
    shutdown_event: asyncio.Event | None,
    *,
    stop_signal: asyncio.Event | None = None,
    timeout: float = 1.0,
) -> Any:
    """Wait for an item from `queue`, waking immediately on `shutdown_event` or `stop_signal`."""
    stop_events = [evt for evt in (shutdown_event, stop_signal) if evt is not None]
    if any(evt.is_set() for evt in stop_events):
        return _QUEUE_WAIT_SHUTDOWN
    if not queue.empty():
        try:
            return queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
    if not stop_events:
        try:
            return await asyncio.wait_for(queue.get(), timeout=timeout)
        except asyncio.TimeoutError:
            return _QUEUE_WAIT_TIMEOUT

    get_task = asyncio.create_task(queue.get())
    stop_tasks = [asyncio.create_task(evt.wait()) for evt in stop_events]
    all_tasks = [get_task, *stop_tasks]
    try:
        done, pending = await asyncio.wait(
            all_tasks,
            timeout=timeout,
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

        if any(t in done for t in stop_tasks) or any(evt.is_set() for evt in stop_events):
            return _QUEUE_WAIT_SHUTDOWN
        if get_task in done or (
            get_task.done() and not get_task.cancelled() and get_task.exception() is None
        ):
            return get_task.result()
        return _QUEUE_WAIT_TIMEOUT
    finally:
        for task in all_tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*all_tasks, return_exceptions=True)


async def _watch_fs_events(
    request: Request,
    notes_dir: Path,
    books_dir: Path,
    *,
    stop_signal: asyncio.Event | None = None,
) -> AsyncIterator[str]:
    """Yield SSE `fs_change` events across `notes/`, `data/books/`, and connected Obsidian vault."""
    notes_dir.mkdir(parents=True, exist_ok=True)
    books_dir.mkdir(parents=True, exist_ok=True)

    # Flush response headers immediately so EventSource transitions to OPEN.
    yield ": connected\n\n"

    shutdown_event: asyncio.Event | None = getattr(request.app.state, "shutdown_event", None)
    stop_events = [evt for evt in (shutdown_event, stop_signal) if evt is not None]
    last_keepalive = time.monotonic()

    def _should_stop() -> bool:
        return any(evt.is_set() for evt in stop_events)

    if _should_stop():
        return

    try:
        from watchfiles import awatch
    except ImportError:
        awatch = None

    resolved_notes = notes_dir.resolve()
    resolved_books = books_dir.resolve()

    if awatch is not None:
        try:
            while not _should_stop():
                if await request.is_disconnected():
                    return
                cfg = load_config()
                obsidian_root = _get_obsidian_watch_root(cfg)
                watch_targets: list[Path] = [resolved_notes, resolved_books]
                if obsidian_root is not None and obsidian_root not in watch_targets:
                    watch_targets.append(obsidian_root)

                stop_event = asyncio.Event()
                restart_watcher = False
                bridge_task: asyncio.Task[None] | None = (
                    asyncio.create_task(_bridge_stop_events(stop_events, stop_event))
                    if stop_events
                    else None
                )
                try:
                    async for changes in awatch(
                        *watch_targets,
                        debounce=300,
                        step=50,
                        stop_event=stop_event,
                        rust_timeout=1000,
                        yield_on_timeout=True,
                    ):
                        if _should_stop() or await request.is_disconnected():
                            stop_event.set()
                            return

                        # Reload watch targets dynamically if user just connected/switched Obsidian vault.
                        latest_cfg = load_config()
                        latest_obsidian = _get_obsidian_watch_root(latest_cfg)
                        if latest_obsidian != obsidian_root:
                            stop_event.set()
                            restart_watcher = True
                            break

                        events = await anyio.to_thread.run_sync(
                            _classify_change_batch, [Path(raw) for _, raw in changes],
                            notes_dir, books_dir, obsidian_root, latest_cfg,
                        )
                        for payload in events:
                            yield _sse_event("fs_change", payload)

                        now = time.monotonic()
                        if events:
                            last_keepalive = now
                        elif now - last_keepalive >= KEEPALIVE_INTERVAL_SECONDS:
                            yield ": keepalive\n\n"
                            last_keepalive = now
                finally:
                    stop_event.set()
                    if bridge_task is not None:
                        if not bridge_task.done():
                            bridge_task.cancel()
                        await asyncio.gather(bridge_task, return_exceptions=True)

                if not restart_watcher:
                    return
            return
        except asyncio.CancelledError:
            return
        except Exception as exc:  # pragma: no cover - OS watcher fallback
            logger.warning("watchfiles watcher unavailable, falling back to polling: %s", exc)

    # Clean async mtime polling fallback
    cfg = load_config()
    obsidian_root = _get_obsidian_watch_root(cfg)
    roots = (notes_dir, books_dir, obsidian_root) if obsidian_root else (notes_dir, books_dir)
    prev = await anyio.to_thread.run_sync(_snapshot_mtimes, roots)
    try:
        while not _should_stop():
            if await request.is_disconnected():
                break
            if await _wait_for_any_event(stop_events, timeout=1.0):
                break
            if _should_stop() or await request.is_disconnected():
                break

            latest_cfg = load_config()
            latest_obsidian = _get_obsidian_watch_root(latest_cfg)
            if latest_obsidian != obsidian_root:
                obsidian_root = latest_obsidian
                roots = (
                    (notes_dir, books_dir, obsidian_root)
                    if obsidian_root
                    else (notes_dir, books_dir)
                )
                prev = await anyio.to_thread.run_sync(_snapshot_mtimes, roots)
                continue

            curr = await anyio.to_thread.run_sync(_snapshot_mtimes, roots)
            changed_paths = {p for p, mt in curr.items() if prev.get(p) != mt} | {
                p for p in prev if p not in curr
            }
            prev = curr

            events = await anyio.to_thread.run_sync(
                _classify_change_batch, sorted(changed_paths),
                notes_dir, books_dir, obsidian_root, latest_cfg,
            )
            for payload in events:
                yield _sse_event("fs_change", payload)

            now = time.monotonic()
            if events:
                last_keepalive = now
            elif now - last_keepalive >= KEEPALIVE_INTERVAL_SECONDS:
                yield ": keepalive\n\n"
                last_keepalive = now
    except asyncio.CancelledError:
        return


async def _multiplex_sse_events(
    request: Request,
    notes_dir: Path,
    books_dir: Path,
    jobs_mgr: AsyncJobManager,
) -> AsyncIterator[str]:
    """Multiplex filesystem `fs_change` events and background `job_update` events over one SSE stream."""
    yield ": connected\n\n"

    shutdown_event: asyncio.Event | None = getattr(request.app.state, "shutdown_event", None)
    if shutdown_event is not None and shutdown_event.is_set():
        return

    stream_stop = asyncio.Event()
    out_queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=256)

    def _enqueue(chunk: str) -> None:
        if out_queue.full():
            try:
                out_queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            out_queue.put_nowait(chunk)
        except asyncio.QueueFull:
            pass

    async def _pump_fs() -> None:
        first_chunk = True
        try:
            async for chunk in _watch_fs_events(
                request, notes_dir, books_dir, stop_signal=stream_stop
            ):
                if first_chunk and chunk == ": connected\n\n":
                    first_chunk = False
                    continue
                first_chunk = False
                _enqueue(chunk)
        except asyncio.CancelledError:
            return
        except Exception as exc:  # pragma: no cover - defensive guard
            logger.warning("FS event stream ended unexpectedly: %s", exc)

    async def _pump_jobs() -> None:
        sub_q = jobs_mgr.add_subscriber()
        try:
            while not stream_stop.is_set():
                record = await _get_or_shutdown(
                    sub_q, shutdown_event, stop_signal=stream_stop, timeout=1.0
                )
                if record is _QUEUE_WAIT_SHUTDOWN:
                    return
                if record is _QUEUE_WAIT_TIMEOUT:
                    continue
                _enqueue(_sse_event("job_update", record.model_dump()))
        except asyncio.CancelledError:
            return
        finally:
            jobs_mgr.remove_subscriber(sub_q)

    fs_task = asyncio.create_task(_pump_fs())
    jobs_task = asyncio.create_task(_pump_jobs())

    try:
        while True:
            if shutdown_event is not None and shutdown_event.is_set():
                return
            if await request.is_disconnected():
                return
            chunk = await _get_or_shutdown(
                out_queue, shutdown_event, stop_signal=stream_stop, timeout=1.0
            )
            if chunk is _QUEUE_WAIT_SHUTDOWN:
                return
            if chunk is _QUEUE_WAIT_TIMEOUT:
                continue
            if chunk is None:
                return
            yield chunk
    except asyncio.CancelledError:
        return
    finally:
        stream_stop.set()
        for task in (fs_task, jobs_task):
            if not task.done():
                task.cancel()
        await asyncio.gather(fs_task, jobs_task, return_exceptions=True)


# ---------------------------------------------------------------------------
# FastAPI Application Factory
# ---------------------------------------------------------------------------


@asynccontextmanager
async def _lifespan(application: FastAPI) -> AsyncIterator[None]:
    _install_uvicorn_exit_hook()
    shutdown_event = asyncio.Event()
    application.state.shutdown_event = shutdown_event
    loop = asyncio.get_running_loop()
    entry = (loop, shutdown_event)
    _ACTIVE_SHUTDOWN_EVENTS.add(entry)
    try:
        yield
    finally:
        _ACTIVE_SHUTDOWN_EVENTS.discard(entry)
        shutdown_event.set()
        jobs_mgr: AsyncJobManager | None = getattr(application.state, "job_manager", None)
        if jobs_mgr is not None:
            await jobs_mgr.shutdown()
        await active_processes.cleanup()


def create_app() -> FastAPI:
    application = FastAPI(
        title="AI Learning System Workbench",
        version=__version__,
        lifespan=_lifespan,
    )
    jobs_mgr = AsyncJobManager(registry=active_processes)
    application.state.job_manager = jobs_mgr

    application.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # ------------------------------------------------------------------
    # Health, Configuration, CLI Drivers & Obsidian CLI Connection
    # ------------------------------------------------------------------

    @application.get("/api/health")
    async def api_health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    @application.get("/api/config")
    async def api_get_config() -> dict[str, object]:
        return public_config_view(load_config())

    @application.put("/api/config")
    async def api_update_config(payload: ConfigUpdateRequest) -> dict[str, object]:
        cfg = load_config()

        if payload.obsidian_vault_path is not None:
            cfg.obsidian_vault_path = payload.obsidian_vault_path.strip()
        if payload.obsidian_vault_name is not None:
            cfg.obsidian_vault_name = payload.obsidian_vault_name.strip()
        if payload.obsidian_subdir is not None:
            cfg.obsidian_subdir = payload.obsidian_subdir.strip()
        if payload.storage_mode is not None:
            cfg.storage_mode = payload.storage_mode
        if payload.auto_sync_obsidian is not None:
            cfg.auto_sync_obsidian = payload.auto_sync_obsidian
        if payload.default_cli_agent is not None:
            cfg.default_cli_agent = payload.default_cli_agent.strip() or "auto"
        if payload.cli_models is not None:
            merged_models = dict(cfg.cli_models)
            for raw_cli, raw_model in payload.cli_models.items():
                cli_key = str(raw_cli or "").strip().lower()
                if not cli_key:
                    continue
                model_val = str(raw_model or "").strip()
                if model_val:
                    merged_models[cli_key] = model_val
                else:
                    merged_models.pop(cli_key, None)
            cfg.cli_models = merged_models
        if payload.llm_base_url is not None:
            cfg.llm_base_url = payload.llm_base_url.strip()
        if payload.llm_model is not None:
            cfg.llm_model = payload.llm_model.strip()
        if payload.default_ocr_mode is not None:
            cfg.default_ocr_mode = payload.default_ocr_mode
        if payload.render_dpi is not None:
            cfg.render_dpi = payload.render_dpi

        if payload.clear_api_key:
            cfg.llm_api_key = ""
        elif payload.llm_api_key is not None and payload.llm_api_key.strip():
            cfg.llm_api_key = payload.llm_api_key.strip()

        save_config(cfg)
        return public_config_view(cfg)

    @application.get("/api/clis")
    async def api_list_clis(refresh: bool = False) -> dict[str, Any]:
        cfg = load_config()
        clis = await anyio.to_thread.run_sync(
            lambda: detect_available_clis(cfg, refresh_models=refresh)
        )
        return {
            "clis": clis,
            "default_cli": cfg.default_cli_agent,
            "cli_models": dict(cfg.cli_models),
        }

    @application.get("/api/obsidian/status")
    async def api_obsidian_status() -> dict[str, object]:
        cfg = load_config()
        return await anyio.to_thread.run_sync(get_obsidian_status, cfg)

    @application.post("/api/obsidian/connect")
    async def api_obsidian_connect(
        payload: ObsidianConnectRequest | None = Body(default=None),
    ) -> dict[str, Any]:
        req = payload or ObsidianConnectRequest()
        cfg = load_config()

        raw_path = (req.vault_path or "").strip()
        raw_name = (req.vault_name or "").strip()

        if req.auto_detect and not raw_path:
            active = await anyio.to_thread.run_sync(get_active_obsidian_vault)
            if active and active.get("path"):
                raw_path = active["path"]
                raw_name = raw_name or active.get("name", "")
            else:
                raise HTTPException(
                    status_code=400,
                    detail="未能通过 Obsidian CLI 自动检测到运行中的仓库。请先启动 Obsidian 桌面端，或在下方手动选择/输入本地 Vault 路径。",
                )

        if not raw_path:
            if cfg.obsidian_vault_path.strip():
                raw_path = cfg.obsidian_vault_path.strip()
                raw_name = raw_name or cfg.obsidian_vault_name.strip()
            else:
                raise HTTPException(
                    status_code=400,
                    detail="请填写 Obsidian Vault 本地路径，或点击通过 Obsidian CLI 一键自动检测。",
                )

        try:
            vault = Path(raw_path).expanduser().resolve()
            vault_valid = vault.exists() and vault.is_dir()
        except OSError as exc:
            raise HTTPException(status_code=400, detail=f"无法访问 Obsidian Vault 目录：{exc}") from exc

        if not vault_valid:
            raise HTTPException(status_code=400, detail=f"Obsidian Vault 目录不存在：{vault}")

        cfg.obsidian_vault_path = str(vault)
        cfg.obsidian_vault_name = raw_name or vault.name
        if req.subdir is not None:
            cfg.obsidian_subdir = req.subdir.strip()
        elif not cfg.obsidian_subdir.strip():
            cfg.obsidian_subdir = "AI复习笔记"
        cfg.storage_mode = "obsidian_direct"
        cfg.auto_sync_obsidian = True
        save_config(cfg)

        try:
            await anyio.to_thread.run_sync(
                ensure_obsidian_root_initialized, vault, cfg.obsidian_subdir
            )
        except OSError as exc:
            raise HTTPException(
                status_code=400,
                detail=f"初始化 Obsidian 笔记目录失败：{exc}",
            ) from exc

        status = await anyio.to_thread.run_sync(get_obsidian_status, cfg)
        return {
            "status": status,
            "config": public_config_view(cfg),
        }

    @application.post("/api/obsidian/open")
    async def api_obsidian_open(payload: ObsidianOpenRequest) -> dict[str, Any]:
        cfg = load_config()
        raw_rel = (payload.rel_path or "").strip()

        if raw_rel:
            vault_str = cfg.obsidian_vault_path.strip()
            if not vault_str:
                return {
                    "opened": False,
                    "path": "",
                    "uri": "",
                    "detail": "尚未连接有效的 Obsidian Vault，请先连接仓库后再打开笔记。",
                }
            try:
                vault = Path(vault_str).expanduser().resolve()
                vault_ok = vault.exists() and vault.is_dir()
            except OSError:
                vault_ok = False
                vault = Path(vault_str)
            if not vault_ok:
                return {
                    "opened": False,
                    "path": "",
                    "uri": "",
                    "detail": "尚未连接有效的 Obsidian Vault，请先连接仓库后再打开笔记。",
                }

            rel_path = _resolve_safe_vault_rel_path(vault, raw_rel)
            uri = build_obsidian_open_uri(
                rel_path,
                vault_name=cfg.obsidian_vault_name,
                vault_path=cfg.obsidian_vault_path,
            )
            opened, detail = await anyio.to_thread.run_sync(
                _invoke_open_in_obsidian,
                rel_path,
                cfg.obsidian_vault_name,
                cfg.obsidian_vault_path,
            )
            return {
                "opened": opened,
                "path": rel_path,
                "uri": uri,
                "detail": detail,
            }

        if not payload.book_slug or not payload.filename:
            raise HTTPException(
                status_code=400,
                detail="请提供 rel_path 或 (book_slug, filename) 参数",
            )

        safe_slug = _validate_segment(payload.book_slug, "book slug")
        safe_name = _validate_segment(payload.filename, "note filename")
        paths = get_paths()
        _ensure_book_exists(paths["books_dir"], safe_slug)

        rel_path = resolve_obsidian_relative_path(paths["books_dir"], safe_slug, safe_name, cfg)
        if not rel_path:
            return {
                "opened": False,
                "path": "",
                "uri": "",
                "detail": "尚未连接有效的 Obsidian Vault，请先连接仓库后再打开笔记。",
            }

        uri = build_obsidian_open_uri(
            rel_path,
            vault_name=cfg.obsidian_vault_name,
            vault_path=cfg.obsidian_vault_path,
        )
        opened, detail = await anyio.to_thread.run_sync(
            _invoke_open_in_obsidian,
            rel_path,
            cfg.obsidian_vault_name,
            cfg.obsidian_vault_path,
        )
        return {
            "opened": opened,
            "path": rel_path,
            "uri": uri,
            "detail": detail,
        }

    @application.get("/api/taxonomy")
    async def api_get_taxonomy() -> dict[str, Any]:
        paths = get_paths()
        cfg = load_config()
        vault_subjects = await anyio.to_thread.run_sync(
            _discover_vault_subjects, paths["books_dir"], cfg
        )
        return {
            "vault_subjects": vault_subjects,
            "subjects": PRESET_SUBJECTS,
            "templates": TEMPLATE_PROFILES,
        }

    # ------------------------------------------------------------------
    # First-Class Obsidian Subject Directories, Notes & Free Chat
    # ------------------------------------------------------------------

    @application.get("/api/subjects")
    async def api_list_subjects() -> dict[str, Any]:
        paths = get_paths()
        cfg = load_config()
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {"subjects": [_serialize_subject_directory(s) for s in subjects]}

    @application.post("/api/subjects")
    async def api_create_subject(payload: CreateSubjectRequest) -> dict[str, Any]:
        paths = get_paths()
        cfg = load_config()
        cfg_view = public_config_view(cfg)
        if not cfg_view["vault_exists"]:
            raise HTTPException(
                status_code=400,
                detail="请先连接 Obsidian 仓库目录，再新建学科目录。",
            )

        vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
        try:
            created = await anyio.to_thread.run_sync(
                create_subject_directory, vault, cfg.obsidian_subdir, payload.name
            )
        except (ValueError, FileNotFoundError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        serialized = [_serialize_subject_directory(s) for s in subjects]
        matched = next(
            (s for s in serialized if s["name"] == created["name"]),
            {
                "name": created["name"],
                "template_profile": infer_template_profile(created["name"]),
                "rel_dir": created["rel_dir"],
                "has_moc": True,
                "moc_filename": created["moc_filename"],
                "books": [],
                "standalone_notes": [],
                "total_notes": 0,
            },
        )
        return {"subject": matched, "subjects": serialized}

    @application.post("/api/subjects/{subject}/folders")
    async def api_create_subject_folder(
        subject: str,
        payload: CreateFolderRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        try:
            created = await anyio.to_thread.run_sync(
                create_subject_folder, cfg, safe_subject, payload.path
            )
        except (FileNotFoundError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "folder": created,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.post("/api/subjects/{subject}/folders/rename")
    async def api_rename_subject_folder(
        subject: str,
        payload: RenameFolderRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        try:
            renamed = await anyio.to_thread.run_sync(
                rename_subject_folder, cfg, safe_subject, payload.old_path, payload.new_path
            )
        except (FileNotFoundError, FileExistsError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "folder": renamed,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.delete("/api/subjects/{subject}/folders/{folder_path:path}")
    async def api_delete_subject_folder(
        subject: str,
        folder_path: str,
        recursive: bool = False,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        try:
            removed = await anyio.to_thread.run_sync(
                lambda: delete_subject_folder(
                    cfg, safe_subject, folder_path, recursive=recursive
                )
            )
        except (FileNotFoundError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "result": removed,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.post("/api/subjects/{subject}/source-folders")
    async def api_create_source_folder(
        subject: str,
        payload: CreateFolderRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        subjects_dir = paths["root"] / "data" / "subjects"
        try:
            created = await anyio.to_thread.run_sync(
                create_source_folder, subjects_dir, safe_subject, payload.path
            )
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "folder": created,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.post("/api/subjects/{subject}/source-folders/rename")
    async def api_rename_source_folder(
        subject: str,
        payload: RenameFolderRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        subjects_dir = paths["root"] / "data" / "subjects"
        try:
            renamed = await anyio.to_thread.run_sync(
                rename_source_folder,
                subjects_dir,
                paths["books_dir"],
                safe_subject,
                payload.old_path,
                payload.new_path,
            )
        except (FileNotFoundError, FileExistsError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        books = await anyio.to_thread.run_sync(
            list_books, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "folder": renamed,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
            "books": [b.model_dump() for b in books],
        }

    @application.delete("/api/subjects/{subject}/source-folders/{folder_path:path}")
    async def api_delete_source_folder(
        subject: str,
        folder_path: str,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        subjects_dir = paths["root"] / "data" / "subjects"
        try:
            removed = await anyio.to_thread.run_sync(
                delete_source_folder,
                subjects_dir,
                paths["books_dir"],
                safe_subject,
                folder_path,
            )
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        books = await anyio.to_thread.run_sync(
            list_books, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "result": removed,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
            "books": [b.model_dump() for b in books],
        }

    @application.post("/api/books/{slug}/source-folder")
    async def api_move_book_source_folder(
        slug: str,
        payload: MoveBookFolderRequest,
    ) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        paths = get_paths()
        cfg = load_config()
        subjects_dir = paths["root"] / "data" / "subjects"
        try:
            meta = await anyio.to_thread.run_sync(
                move_book_source_folder,
                subjects_dir,
                paths["books_dir"],
                safe_slug,
                payload.path,
            )
        except (FileNotFoundError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        books = await anyio.to_thread.run_sync(
            list_books, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "slug": meta.slug,
            "source_folder": meta.source_folder,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
            "books": [b.model_dump() for b in books],
        }

    @application.post("/api/subjects/{subject}/notes/create")
    async def api_create_subject_note(
        subject: str,
        payload: CreateNoteRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        try:
            note = await anyio.to_thread.run_sync(
                lambda: create_subject_note(
                    cfg,
                    safe_subject,
                    payload.path,
                    title=payload.title,
                    content=payload.content,
                )
            )
        except (FileNotFoundError, FileExistsError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "note": note.model_dump(),
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.post("/api/subjects/{subject}/notes/move")
    async def api_move_subject_note(
        subject: str,
        payload: MoveNoteRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        try:
            note = await anyio.to_thread.run_sync(
                move_subject_note, cfg, safe_subject, payload.old_path, payload.new_path
            )
        except (FileNotFoundError, FileExistsError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "note": note.model_dump(),
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.get("/api/subjects/{subject}/notes/{filename:path}")
    async def api_get_subject_note(subject: str, filename: str) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        cfg = load_config()
        try:
            note = await anyio.to_thread.run_sync(read_subject_note, cfg, safe_subject, filename)
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"note": note.model_dump()}

    @application.put("/api/subjects/{subject}/notes/{filename:path}")
    async def api_save_subject_note(
        subject: str,
        filename: str,
        payload: SaveNoteRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        cfg = load_config()
        try:
            note = await anyio.to_thread.run_sync(
                save_subject_note, cfg, safe_subject, filename, payload.content
            )
        except (FileNotFoundError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"note": note.model_dump()}

    @application.delete("/api/subjects/{subject}/notes/{filename:path}")
    async def api_delete_subject_note(subject: str, filename: str) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        try:
            removed = await anyio.to_thread.run_sync(
                delete_subject_note, cfg, safe_subject, filename
            )
        except (FileNotFoundError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "result": removed,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.post("/api/subjects/{subject}/source-folders")
    async def api_create_source_folder(
        subject: str,
        payload: CreateFolderRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        subjects_dir = paths["root"] / "data" / "subjects"
        try:
            created = await anyio.to_thread.run_sync(
                create_source_folder, subjects_dir, safe_subject, payload.path
            )
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "folder": created,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.post("/api/subjects/{subject}/source-folders/rename")
    async def api_rename_source_folder(
        subject: str,
        payload: RenameFolderRequest,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        subjects_dir = paths["root"] / "data" / "subjects"
        try:
            renamed = await anyio.to_thread.run_sync(
                rename_source_folder,
                subjects_dir,
                paths["books_dir"],
                safe_subject,
                payload.old_path,
                payload.new_path,
            )
        except (FileNotFoundError, FileExistsError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        books = await anyio.to_thread.run_sync(
            list_books, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "folder": renamed,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
            "books": [b.model_dump() for b in books],
        }

    @application.delete("/api/subjects/{subject}/source-folders/{folder_path:path}")
    async def api_delete_source_folder(
        subject: str,
        folder_path: str,
    ) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=False)
        paths = get_paths()
        cfg = load_config()
        subjects_dir = paths["root"] / "data" / "subjects"
        try:
            removed = await anyio.to_thread.run_sync(
                delete_source_folder,
                subjects_dir,
                paths["books_dir"],
                safe_subject,
                folder_path,
            )
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        books = await anyio.to_thread.run_sync(
            list_books, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "result": removed,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
            "books": [b.model_dump() for b in books],
        }

    @application.post("/api/books/{slug}/source-folder")
    async def api_move_book_source_folder(
        slug: str,
        payload: MoveBookFolderRequest,
    ) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        paths = get_paths()
        cfg = load_config()
        subjects_dir = paths["root"] / "data" / "subjects"
        try:
            meta = await anyio.to_thread.run_sync(
                move_book_source_folder,
                subjects_dir,
                paths["books_dir"],
                safe_slug,
                payload.path,
            )
        except (FileNotFoundError, ValueError, OSError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        books = await anyio.to_thread.run_sync(
            list_books, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "slug": meta.slug,
            "source_folder": meta.source_folder,
            "subjects": [_serialize_subject_directory(s) for s in subjects],
            "books": [b.model_dump() for b in books],
        }

    @application.get("/api/subjects/{subject}/chat")
    async def api_get_subject_chat(subject: str) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        paths = get_paths()
        subjects_dir = paths["root"] / "data" / "subjects"
        history = load_subject_chat_history(subjects_dir, safe_subject)
        return {"chat_history": history}

    @application.post("/api/subjects/{subject}/chat")
    async def api_subject_chat(
        subject: str,
        payload: SubjectChatRequest,
    ) -> StreamingResponse:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        message_text = payload.message.strip()
        if not message_text:
            raise HTTPException(status_code=400, detail="消息内容不能为空")

        selected_text = (payload.selected_text or "").strip()
        active_note_filename = (payload.active_note_filename or "").strip()
        if active_note_filename:
            active_note_filename = _validate_segment(active_note_filename, "note filename")

        paths = get_paths()
        subjects_dir = paths["root"] / "data" / "subjects"
        cfg = load_config()
        effective_driver = resolve_effective_cli(
            payload.cli_agent, cfg, legacy_mode=payload.mode
        )
        sse_headers = {
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        }
        clean_client_msg_id = (payload.client_message_id or "").strip()
        if (
            clean_client_msg_id
            and effective_driver in LOCAL_CLI_IDS
            and session_dispatch_gate.is_duplicate(
                (f"subject:{safe_subject}", "chat"), clean_client_msg_id
            )
        ):

            async def subject_duplicate_stream() -> AsyncIterator[str]:
                yield make_error_event(
                    f"检测到重复消息请求（{clean_client_msg_id}），已跳过重复执行。",
                    duplicate=True,
                    client_message_id=clean_client_msg_id,
                ).to_sse()

            return StreamingResponse(
                subject_duplicate_stream(),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        history = load_subject_chat_history(subjects_dir, safe_subject)
        prior_history = list(history)

        user_msg = _make_chat_message(
            role="user",
            content=message_text,
            selected_text=selected_text,
        )
        history.append(user_msg)
        save_subject_chat_history(subjects_dir, safe_subject, history)

        is_general = safe_subject == GENERAL_SUBJECT_KEY
        template_profile: TemplateProfile = (
            "stem_math" if is_general else infer_template_profile(safe_subject)
        )

        # Resolve optional Obsidian subject directory & existing notes without blocking chat
        subject_dir: Path | None = None
        existing_notes: list[str] = []
        active_note_content = ""

        if not is_general and is_obsidian_direct_active(cfg):
            try:
                vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
                clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
                shelf_root = vault / clean_subdir if clean_subdir else vault
                shelf_resolved = shelf_root.resolve()
                direct_cand = (shelf_resolved / safe_subject).resolve()
                if direct_cand.is_relative_to(shelf_resolved) and direct_cand.is_dir():
                    subject_dir = direct_cand
                else:
                    folder_name = sanitize_filename(safe_subject, fallback="未分类")
                    cand = (shelf_resolved / folder_name).resolve()
                    if cand.is_relative_to(shelf_resolved):
                        subject_dir = cand
                if subject_dir is not None and subject_dir.is_dir():
                    existing_notes = sorted(
                        p.name
                        for p in subject_dir.glob("*.md")
                        if p.is_file()
                        and not p.name.startswith(".")
                        and not (p.name.startswith("00-") and p.name.endswith("-MOC.md"))
                    )
                if active_note_filename:
                    active_doc = read_subject_note(cfg, safe_subject, active_note_filename)
                    if active_doc.exists:
                        active_note_content = active_doc.content
            except Exception:
                subject_dir = None

        # 1. Local Terminal CLI Subprocess Mode (Claude Code / Codex / AGY / Gemini)
        if effective_driver in LOCAL_CLI_IDS:
            sessions = load_subject_cli_sessions(subjects_dir, safe_subject)
            prev_session_id = sessions.get(effective_driver)

            extra_dirs: list[Path] = []
            if subject_dir is not None:
                extra_dirs.append(subject_dir)
            if cfg.obsidian_vault_path.strip():
                try:
                    v_root = Path(cfg.obsidian_vault_path).expanduser().resolve()
                    if v_root.is_dir():
                        extra_dirs.append(v_root)
                except OSError:
                    pass

            cli_model_flag, display_model, display_model_label = await anyio.to_thread.run_sync(
                lambda: cli_drivers.resolve_driver_model_info(
                    effective_driver, cfg, payload.cli_model
                )
            )

            async def subject_cli_stream() -> AsyncIterator[str]:
                collected_text: list[str] = []
                tool_events_log: list[dict[str, Any]] = []
                changed_files_log: list[str] = []
                latest_session_id: str | None = prev_session_id
                latest_model: str = display_model
                latest_model_label: str = display_model_label
                note_updated_on_disk = False
                last_error_detail = ""

                try:
                    subject_cli_runner = (
                        stream_subject_cli_agent
                        if stream_subject_cli_agent is not _DEFAULT_STREAM_SUBJECT_CLI_AGENT
                        else cli_drivers.stream_subject_cli_agent
                    )
                    async for evt in subject_cli_runner(
                        cli_agent=effective_driver,
                        project_root=paths["root"],
                        subject=safe_subject,
                        template_profile=template_profile,
                        instruction=message_text,
                        subject_dir=subject_dir,
                        active_note_filename=active_note_filename,
                        active_note_content=active_note_content,
                        existing_notes=existing_notes,
                        selected_text=selected_text,
                        session_id=prev_session_id,
                        extra_dirs=extra_dirs,
                        registry=active_processes,
                        registry_key=(f"subject:{safe_subject}", "chat"),
                        cli_model=cli_model_flag,
                        display_model=display_model,
                        display_model_label=display_model_label,
                        client_message_id=clean_client_msg_id,
                        dispatch_gate=session_dispatch_gate,
                    ):
                        if evt.event == "cli_meta":
                            if evt.data.get("session_id"):
                                latest_session_id = str(evt.data["session_id"])
                            evt_model = str(
                                evt.data.get("model") or evt.data.get("cli_model") or ""
                            ).strip()
                            evt_label = str(
                                evt.data.get("model_label")
                                or evt.data.get("cli_model_label")
                                or ""
                            ).strip()
                            if evt_model:
                                if evt_model.lower() != latest_model.lower():
                                    latest_model = evt_model
                                    latest_model_label = evt_label or evt_model
                                elif evt_label and not latest_model_label:
                                    latest_model_label = evt_label
                            elif evt_label and not latest_model_label:
                                latest_model_label = evt_label
                            if latest_model and not evt.data.get("model"):
                                evt.data["model"] = latest_model
                            if latest_model and not evt.data.get("cli_model"):
                                evt.data["cli_model"] = latest_model
                            if latest_model_label and not evt.data.get("model_label"):
                                evt.data["model_label"] = latest_model_label
                            if latest_model_label and not evt.data.get("cli_model_label"):
                                evt.data["cli_model_label"] = latest_model_label
                            yield evt.to_sse()
                            continue

                        if evt.event == "tool_event":
                            tool_events_log.append(dict(evt.data))
                            yield evt.to_sse()
                            continue

                        if evt.event == "token":
                            delta = str(evt.data.get("delta") or "")
                            if delta:
                                collected_text.append(delta)
                            yield evt.to_sse()
                            continue

                        if evt.event == "file_changed":
                            note_updated_on_disk = True
                            if "subject" not in evt.data:
                                evt.data["subject"] = safe_subject
                            fname = str(evt.data.get("filename") or "").strip()
                            if fname:
                                changed_files_log.append(fname)
                            yield evt.to_sse()
                            continue

                        if evt.event == "status":
                            yield evt.to_sse()
                            continue

                        if evt.event == "error":
                            last_error_detail = str(evt.data.get("detail") or "").strip() or last_error_detail
                            yield evt.to_sse()
                            continue

                        if evt.event == "done":
                            latest_session_id = (
                                str(evt.data["session_id"])
                                if evt.data.get("session_id")
                                else latest_session_id
                            )
                            done_model = str(
                                evt.data.get("model") or evt.data.get("cli_model") or ""
                            ).strip()
                            done_label = str(
                                evt.data.get("model_label")
                                or evt.data.get("cli_model_label")
                                or ""
                            ).strip()
                            if done_model:
                                if done_model.lower() != latest_model.lower():
                                    latest_model = done_model
                                    latest_model_label = done_label or done_model
                                elif done_label and not latest_model_label:
                                    latest_model_label = done_label
                            elif done_label and not latest_model_label:
                                latest_model_label = done_label
                            note_updated_on_disk = bool(
                                evt.data.get("note_updated_on_disk") or note_updated_on_disk
                            )
                            if isinstance(evt.data.get("changed_files"), list):
                                for cf in evt.data["changed_files"]:
                                    if isinstance(cf, str) and cf.strip():
                                        changed_files_log.append(cf.strip())

                            dedup_changed = list(dict.fromkeys(changed_files_log))
                            full_text = str(
                                evt.data.get("text") or "".join(collected_text)
                            ).strip()
                            if not full_text and not note_updated_on_disk:
                                label = CLI_LABELS.get(effective_driver, effective_driver)
                                yield _sse_event(
                                    "error",
                                    {
                                        "detail": last_error_detail
                                        or f"{label} 已退出但未返回任何正文内容也未写入笔记文件，请点击重试或切换 CLI 引擎。"
                                    },
                                )
                                continue

                            if latest_session_id:
                                sessions[effective_driver] = latest_session_id
                                save_subject_cli_sessions(subjects_dir, safe_subject, sessions)

                            if note_updated_on_disk and not is_general and is_obsidian_direct_active(cfg):
                                try:
                                    vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
                                    await anyio.to_thread.run_sync(
                                        lambda: refresh_subject_mocs(
                                            vault_path=vault,
                                            subdir=cfg.obsidian_subdir,
                                            subject_name=safe_subject,
                                            rebuild_subject_moc=True,
                                        )
                                    )
                                except Exception as exc:
                                    logger.warning(
                                        "Post-CLI subject MOC refresh failed for %s: %s",
                                        safe_subject,
                                        exc,
                                    )

                            if not full_text and note_updated_on_disk:
                                label = CLI_LABELS.get(effective_driver, effective_driver)
                                if dedup_changed:
                                    files_str = "、".join(f"`{f}`" for f in dedup_changed)
                                    full_text = f"已完成并写入笔记：{files_str}，画布已自动同步更新。"
                                else:
                                    full_text = f"已由 {label} 直接写入 Obsidian 学科目录「{safe_subject}」并同步画布。"

                            canvas_md = extract_canvas_markdown(full_text)
                            assistant_msg = _make_chat_message(
                                role="assistant",
                                content=full_text,
                                canvas_markdown=canvas_md,
                                cli_agent=effective_driver,
                                cli_model=latest_model or None,
                                cli_model_label=latest_model_label or None,
                                tool_events=tool_events_log,
                                note_updated_on_disk=note_updated_on_disk,
                            )
                            latest_history = load_subject_chat_history(subjects_dir, safe_subject)
                            latest_history.append(assistant_msg)
                            save_subject_chat_history(subjects_dir, safe_subject, latest_history)

                            yield _sse_event(
                                "done",
                                {
                                    "text": full_text,
                                    "message": assistant_msg,
                                    "canvas_markdown": canvas_md,
                                    "session_id": latest_session_id,
                                    "note_updated_on_disk": note_updated_on_disk,
                                    "changed_files": dedup_changed,
                                    "model": latest_model,
                                    "model_label": latest_model_label,
                                    "cli_model": latest_model,
                                    "cli_model_label": latest_model_label,
                                },
                            )
                except Exception as exc:
                    logger.exception("Subject CLI stream failed for %s", safe_subject)
                    yield _sse_event("error", {"detail": str(exc)})

            return StreamingResponse(
                _with_sse_keepalive(subject_cli_stream()),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        # 2. Cloud / Ollama OpenAI-Compatible API Mode
        if effective_driver == "llm_api":
            llm_configured = bool(public_config_view(cfg)["llm_configured"])
            if not llm_configured:
                async def unconfigured_subject_stream() -> AsyncIterator[str]:
                    yield _sse_event(
                        "error",
                        {
                            "detail": "尚未配置外部 LLM / Ollama API，请在设置中填写 Base URL 与模型名称，或切换到本地终端 CLI 引擎。"
                        },
                    )

                return StreamingResponse(
                    unconfigured_subject_stream(),
                    media_type="text/event-stream",
                    headers=sse_headers,
                )

            async def subject_llm_stream() -> AsyncIterator[str]:
                chunks: list[str] = []
                llm_model = cfg.llm_model.strip()
                try:
                    meta_evt = make_cli_meta_event(
                        cli="llm_api",
                        label=CLI_LABELS["llm_api"],
                        session_id=None,
                        resumed=False,
                        model=llm_model,
                        model_label=llm_model,
                    )
                    yield meta_evt.to_sse()
                    async for delta in stream_subject_llm_chat(
                        cfg=cfg,
                        subject=safe_subject,
                        template_profile=template_profile,
                        history=prior_history,
                        user_message=message_text,
                        selected_text=selected_text,
                        active_note_filename=active_note_filename,
                        active_note_content=active_note_content,
                        existing_notes=existing_notes,
                    ):
                        chunks.append(delta)
                        yield _sse_event("token", {"delta": delta})

                    full_text = "".join(chunks)
                    canvas_md = extract_canvas_markdown(full_text)
                    assistant_msg = _make_chat_message(
                        role="assistant",
                        content=full_text,
                        canvas_markdown=canvas_md,
                        cli_agent="llm_api",
                        cli_model=llm_model or None,
                        cli_model_label=llm_model or None,
                    )
                    history.append(assistant_msg)
                    save_subject_chat_history(subjects_dir, safe_subject, history)
                    yield _sse_event(
                        "done",
                        {
                            "text": full_text,
                            "message": assistant_msg,
                            "canvas_markdown": canvas_md,
                            "session_id": None,
                            "note_updated_on_disk": False,
                            "model": llm_model,
                            "model_label": llm_model,
                            "cli_model": llm_model,
                            "cli_model_label": llm_model,
                        },
                    )
                except Exception as exc:
                    logger.exception("Subject LLM stream failed for %s", safe_subject)
                    yield _sse_event("error", {"detail": str(exc)})

            return StreamingResponse(
                _with_sse_keepalive(subject_llm_stream()),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        # 3. Manual Terminal Skill Copy-Prompt Mode (zero subprocess, zero API key)
        terminal_prompt = build_subject_manual_prompt(
            subject=safe_subject,
            template_profile=template_profile,
            instruction=message_text,
            subject_dir=subject_dir,
            active_note_filename=active_note_filename,
            active_note_content=active_note_content,
            existing_notes=existing_notes,
            selected_text=selected_text,
        )
        mode_note = (
            "当前已启用 **终端内置 Skill 手动复制模式**（零外部 API 费用）。"
            if payload.mode == "terminal" or payload.cli_agent == "manual"
            else "当前未检测到可用本地 CLI 或外部 LLM API，已自动切换为 **终端内置 Skill 手动复制模式**。"
        )
        if is_general:
            guidance = (
                f"{mode_note}\n\n"
                "请复制下方提问指令发送给你的终端 AI Agent（Antigravity / Claude Code / Codex / Cursor / Gemini CLI），"
                "或在左侧选中/新建具体学科目录后直接将专题笔记写入 Obsidian。"
            )
        else:
            target_hint = (
                f"- 若你让 Agent 新建或更新笔记，它会直接写入 `{subject_dir}`，右侧画布与学科目录会自动刷新。"
                if subject_dir is not None
                else "- 连接 Obsidian 仓库后，Agent 可直接将专题笔记写入该学科目录并同步右侧画布。"
            )
            guidance = (
                f"{mode_note}\n\n"
                f"请复制下方「{safe_subject}」学科协作指令发送给你的终端 AI Agent（Antigravity / Claude Code / Codex / Cursor / Gemini CLI）：\n"
                f"{target_hint}"
            )
        assistant_msg = _make_chat_message(
            role="assistant",
            content=guidance,
            terminal_prompt=terminal_prompt,
            cli_agent="manual",
        )
        history.append(assistant_msg)
        save_subject_chat_history(subjects_dir, safe_subject, history)

        async def subject_terminal_stream() -> AsyncIterator[str]:
            yield _sse_event(
                "terminal_prompt",
                {"prompt": terminal_prompt, "message": assistant_msg},
            )
            yield _sse_event(
                "done",
                {
                    "text": guidance,
                    "message": assistant_msg,
                    "canvas_markdown": None,
                    "session_id": None,
                    "note_updated_on_disk": False,
                },
            )

        return StreamingResponse(
            subject_terminal_stream(),
            media_type="text/event-stream",
            headers=sse_headers,
        )

    @application.delete("/api/subjects/{subject}/chat")
    async def api_clear_subject_chat(subject: str) -> dict[str, bool]:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        paths = get_paths()
        subjects_dir = paths["root"] / "data" / "subjects"
        clear_subject_chat_storage(subjects_dir, safe_subject)
        return {"cleared": True}

    @application.post("/api/subjects/{subject}/chat/cancel")
    async def api_cancel_subject_chat(subject: str) -> dict[str, bool]:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        cancelled = await active_processes.cancel(f"subject:{safe_subject}", "chat")
        return {"cancelled": cancelled}

    # ------------------------------------------------------------------
    # File-Independent AI Conversation Threads (`/api/threads`)
    # ------------------------------------------------------------------

    @application.get("/api/threads")
    async def api_list_threads() -> dict[str, Any]:
        paths = get_paths()
        threads = list_threads(_get_threads_dir(paths))
        return {"threads": [t.model_dump() for t in threads]}

    @application.post("/api/threads")
    async def api_create_thread(
        payload: CreateThreadRequest | None = Body(default=None),
    ) -> dict[str, Any]:
        req = payload or CreateThreadRequest()
        paths = get_paths()
        record = create_thread(
            _get_threads_dir(paths),
            title=req.title,
            subject=req.subject,
            mode=req.mode,
        )
        return {"thread": record.model_dump()}

    @application.get("/api/threads/{thread_id}")
    async def api_get_thread(thread_id: str) -> dict[str, Any]:
        safe_id = _validate_segment(thread_id, "thread id")
        paths = get_paths()
        try:
            record = get_thread(_get_threads_dir(paths), safe_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=f"Thread '{safe_id}' not found") from exc
        return {"thread": record.model_dump()}

    def _get_memory_dir(paths: dict[str, Path]) -> Path:
        return paths["root"] / "data" / "memory"

    @application.get("/api/subjects/{subject}/memory")
    async def api_get_subject_memory(subject: str) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        paths = get_paths()
        memory = load_subject_memory(_get_memory_dir(paths), safe_subject)
        return {"memory": serialize_subject_memory(memory)}

    @application.post("/api/subjects/{subject}/memory/review/{item_id}/resolve")
    async def api_resolve_subject_review(subject: str, item_id: str) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        safe_item = _validate_segment(item_id, "review item id")
        paths = get_paths()
        memory = resolve_review_item(_get_memory_dir(paths), safe_subject, safe_item)
        return {"memory": serialize_subject_memory(memory)}

    @application.delete("/api/subjects/{subject}/memory/concepts/{concept_id:path}")
    async def api_delete_subject_concept(subject: str, concept_id: str) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        paths = get_paths()
        memory = delete_concept_record(_get_memory_dir(paths), safe_subject, concept_id)
        return {"memory": serialize_subject_memory(memory)}

    @application.delete("/api/subjects/{subject}/memory")
    async def api_clear_subject_memory(subject: str) -> dict[str, Any]:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        paths = get_paths()
        memory = clear_subject_memory(_get_memory_dir(paths), safe_subject)
        return {"memory": serialize_subject_memory(memory)}

    @application.post("/api/subjects/{subject}/side-chat")
    async def api_subject_side_chat(
        subject: str,
        payload: SideChatRequest,
    ) -> StreamingResponse:
        safe_subject = _validate_subject_segment(subject, allow_general=True)
        clean_subj = "" if safe_subject == GENERAL_SUBJECT_KEY else safe_subject
        paths = get_paths()
        cfg = load_config()
        question_text = payload.question.strip()
        if not question_text:
            raise HTTPException(status_code=400, detail="旁路提问不能为空")

        prompt = build_side_chat_prompt(
            question_text,
            subject=clean_subj,
            active_note_title=payload.active_note_title,
            recent_exchanges=payload.recent_exchanges,
        )
        effective_driver = resolve_effective_cli(payload.cli_agent, cfg)
        sse_headers = {
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        }

        if effective_driver in LOCAL_CLI_IDS:
            cli_model_flag, _dm, _dml = _resolve_cli_model_selection(
                effective_driver, cfg, payload.cli_model
            )

            async def side_cli_stream() -> AsyncIterator[str]:
                try:
                    async for evt in cli_drivers.stream_side_chat_cli_agent(
                        cli_agent=effective_driver,
                        project_root=paths["root"],
                        prompt=prompt,
                        cli_model=cli_model_flag,
                        subject=safe_subject,
                        registry=active_processes,
                    ):
                        if evt.event == "token":
                            yield _sse_event("token", evt.data)
                        elif evt.event == "done":
                            yield _sse_event("done", {"text": str(evt.data.get("text") or "")})
                        elif evt.event == "error":
                            yield _sse_event("error", evt.data)
                except Exception as exc:
                    yield _sse_event("error", {"detail": str(exc)})

            return StreamingResponse(
                _with_sse_keepalive(side_cli_stream()),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        if effective_driver == "llm_api" and public_config_view(cfg)["llm_configured"]:
            async def side_llm_stream() -> AsyncIterator[str]:
                from openai import AsyncOpenAI

                try:
                    client = AsyncOpenAI(
                        api_key=cfg.llm_api_key.strip() or "ollama",
                        base_url=cfg.llm_base_url.strip() or None,
                    )
                    stream = await client.chat.completions.create(
                        model=cfg.llm_model.strip(),
                        messages=[{"role": "user", "content": prompt}],
                        stream=True,
                    )
                    chunks: list[str] = []
                    async for chunk in stream:
                        delta = (
                            chunk.choices[0].delta.content
                            if chunk.choices and chunk.choices[0].delta
                            else None
                        )
                        if delta:
                            chunks.append(delta)
                            yield _sse_event("token", {"delta": delta})
                    yield _sse_event("done", {"text": "".join(chunks)})
                except Exception as exc:
                    yield _sse_event("error", {"detail": str(exc)})

            return StreamingResponse(
                _with_sse_keepalive(side_llm_stream()),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        async def side_unavail_stream() -> AsyncIterator[str]:
            yield _sse_event(
                "error",
                {"detail": "当前为手动复制模式，请切换到本机 CLI 或云端 API 以使用旁路快问。"},
            )

        return StreamingResponse(
            side_unavail_stream(), media_type="text/event-stream", headers=sse_headers
        )

    @application.patch("/api/threads/{thread_id}")
    async def api_rename_thread(
        thread_id: str,
        payload: RenameThreadRequest,
    ) -> dict[str, Any]:
        safe_id = _validate_segment(thread_id, "thread id")
        paths = get_paths()
        try:
            meta = update_thread_settings(
                _get_threads_dir(paths),
                safe_id,
                title=payload.title,
                mode=payload.mode,
                teach_phase=payload.teach_phase,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=f"Thread '{safe_id}' not found") from exc
        return {"thread": meta.model_dump()}

    @application.post("/api/threads/{thread_id}/answers")
    async def api_save_thread_answer(
        thread_id: str,
        payload: SaveThreadAnswerRequest,
    ) -> dict[str, Any]:
        safe_id = _validate_segment(thread_id, "thread id")
        paths = get_paths()
        try:
            saved = save_thread_answer(
                _get_threads_dir(paths),
                safe_id,
                payload.question_key,
                payload.answer,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=f"Thread '{safe_id}' not found") from exc
        memory_subject = (saved.subject or "").strip() or GENERAL_SUBJECT_KEY
        updated_mem = record_answer_to_memory(
            _get_memory_dir(paths),
            memory_subject,
            answer=payload.answer,
            learning_plan=saved.learning_plan,
            thread_id=safe_id,
        )
        return {
            "thread": saved.model_dump(),
            "memory": serialize_subject_memory(updated_mem),
        }

    @application.delete("/api/threads/{thread_id}")
    async def api_delete_thread(thread_id: str) -> dict[str, Any]:
        safe_id = _validate_segment(thread_id, "thread id")
        paths = get_paths()
        try:
            deleted = delete_thread(_get_threads_dir(paths), safe_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Thread '{safe_id}' not found")
        await active_processes.cancel(f"thread:{safe_id}", "chat")
        return {"deleted": True, "id": safe_id}

    @application.post("/api/threads/{thread_id}/recall")
    async def api_recall_turn(thread_id: str, payload: RecallTurnRequest) -> dict[str, Any]:
        safe_id = _validate_segment(thread_id, "thread id")
        directory = _get_threads_dir(get_paths())
        try:
            record = get_thread(directory, safe_id)
            recall_turn(record, payload.message_id, payload.last_user_id)
        except FileNotFoundError as exc:
            raise HTTPException(404, "该对话已删除") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        saved = save_thread(directory, record)
        await active_processes.cancel(f"thread:{safe_id}", "chat")
        return {"thread": saved.model_dump()}

    @application.post("/api/threads/{thread_id}/chat/cancel")
    async def api_cancel_thread_chat(thread_id: str) -> dict[str, bool]:
        safe_id = _validate_segment(thread_id, "thread id")
        cancelled = await active_processes.cancel(f"thread:{safe_id}", "chat")
        return {"cancelled": cancelled}

    @application.post("/api/threads/{thread_id}/chat")
    async def api_thread_chat(
        thread_id: str,
        payload: ThreadChatRequest,
    ) -> StreamingResponse:
        safe_id = _validate_segment(thread_id, "thread id")
        message_text = payload.message.strip()
        if not message_text and payload.screenshots:
            message_text = "请分析这次附上的截图。"
        if not message_text:
            raise HTTPException(status_code=400, detail="消息内容不能为空")

        paths = get_paths()
        threads_dir = _get_threads_dir(paths)
        try:
            thread = get_thread(threads_dir, safe_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=f"Thread '{safe_id}' not found") from exc

        cfg = load_config()
        selected_text = payload.selected_text.strip()
        attach_active = bool(payload.attach_active_context)

        raw_subject = payload.subject.strip()
        explicit_general = raw_subject == GENERAL_SUBJECT_KEY
        clean_subject = "" if explicit_general else raw_subject
        if clean_subject:
            clean_subject = _validate_subject_segment(clean_subject, allow_general=False)

        active_book: BookMetadata | None = None
        active_chapter: ChapterMeta | None = None
        active_pages: list[PageContent] | None = None
        active_note_path: Path | None = None
        active_note_content = ""
        chapter_dump_path: Path | None = None
        page_image_paths: list[Path] = []
        supplement_pages_map: dict[str, list[PageContent]] | None = None
        context_pack: ContextPack | None = None
        raw_note = payload.note_filename.strip() if attach_active else ""

        if attach_active:
            raw_slug = payload.book_slug.strip()
            raw_ch = payload.chapter_id.strip()

            if raw_slug:
                safe_slug = _validate_segment(raw_slug, "book slug")
                active_book = _ensure_book_exists(paths["books_dir"], safe_slug)
                chosen_ch = raw_ch or (
                    active_book.chapters[0].chapter_id if active_book.chapters else "ch01"
                )
                safe_ch = _validate_segment(chosen_ch, "chapter id")
                try:
                    ch_content = get_chapter_content(paths["books_dir"], safe_slug, safe_ch)
                except FileNotFoundError as exc:
                    raise HTTPException(status_code=404, detail=str(exc)) from exc

                active_chapter = ch_content.chapter
                active_pages = ch_content.pages
                active_notes_dir = resolve_book_notes_dir(
                    paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg
                )
                if raw_note:
                    target_note_name = _validate_segment(raw_note, "note filename")
                    if not target_note_name.endswith(".md"):
                        target_note_name += ".md"
                else:
                    target_note_name = active_chapter.note_filename

                active_note_path = active_notes_dir / target_note_name
                current_doc = read_note(
                    paths["notes_dir"],
                    safe_slug,
                    target_note_name,
                    books_dir=paths["books_dir"],
                    cfg=cfg,
                )
                active_note_content = current_doc.content
                chapter_dump_path = paths["books_dir"] / safe_slug / "chapters" / f"{safe_ch}.md"
                page_image_paths = _collect_chapter_page_images(
                    paths["books_dir"], safe_slug, active_chapter
                )
                supplement_pages_map = (
                    _load_chapter_supplement_pages(paths["books_dir"], active_book, safe_ch)
                    or None
                )
                context_pack = build_precision_context_pack(
                    book=active_book,
                    chapter=active_chapter,
                    pages=active_pages,
                    current_note=active_note_content,
                    user_message=message_text,
                    selected_text=selected_text,
                    supplement_pages=supplement_pages_map,
                )

        # Always preserve active course scope (`effective_subject`) even when `attach_active_context=False`!
        if not explicit_general:
            if not clean_subject and active_book is not None and (active_book.subject or "").strip():
                clean_subject = active_book.subject.strip()
            if not clean_subject and (thread.subject or "").strip():
                clean_subject = thread.subject.strip()
            if not clean_subject:
                discovered_subjects = _discover_vault_subjects(paths["books_dir"], cfg)
                if len(discovered_subjects) == 1:
                    clean_subject = discovered_subjects[0]

        if attach_active and active_book is None and clean_subject and raw_note:
            safe_note = _validate_segment(raw_note, "note filename")
            if not safe_note.endswith(".md"):
                safe_note += ".md"
            if is_obsidian_direct_active(cfg):
                try:
                    subj_doc = read_subject_note(cfg, clean_subject, safe_note)
                    active_note_path = Path(subj_doc.path)
                    if subj_doc.exists:
                        active_note_content = subj_doc.content
                except Exception:
                    active_note_path = None

        subject_dir, existing_notes = _resolve_subject_dir_and_notes(cfg, clean_subject)
        course_catalog = _build_course_catalog(
            books_dir=paths["books_dir"],
            notes_dir=paths["notes_dir"],
            cfg=cfg,
            subject=clean_subject,
            subject_dir=subject_dir,
        )
        extra_context_items, ref_extra_dirs = _resolve_thread_extra_refs(
            payload.extra_refs,
            paths["books_dir"],
            paths["notes_dir"],
            cfg,
        )

        if active_book is not None:
            template_profile: str = active_book.template_profile
        elif clean_subject:
            template_profile = infer_template_profile(clean_subject)
        else:
            template_profile = "stem_math"

        effective_driver = resolve_effective_cli(payload.cli_agent, cfg)

        sse_headers = {
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        }
        clean_client_msg_id = (payload.client_message_id or "").strip()
        if (
            clean_client_msg_id
            and effective_driver in LOCAL_CLI_IDS
            and session_dispatch_gate.is_duplicate(
                (f"thread:{safe_id}", "chat"), clean_client_msg_id
            )
        ):

            async def thread_duplicate_stream() -> AsyncIterator[str]:
                yield make_error_event(
                    f"检测到重复消息请求（{clean_client_msg_id}），已跳过重复执行。",
                    duplicate=True,
                    client_message_id=clean_client_msg_id,
                ).to_sse()

            return StreamingResponse(
                thread_duplicate_stream(),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        screenshots = []
        if payload.screenshots:
            if effective_driver not in LOCAL_CLI_IDS and effective_driver != "llm_api":
                raise HTTPException(400, "手动复制模式无法读取临时截图，请切换到本地 CLI 或视觉模型")
            screenshots = await anyio.to_thread.run_sync(_decode_screenshots, payload.screenshots)

            # Screenshot validation yields to other requests, including recall.
            try:
                latest = get_thread(threads_dir, safe_id)
            except FileNotFoundError as exc:
                raise HTTPException(404, "该对话已删除") from exc
            if latest.updated_at != thread.updated_at:
                raise HTTPException(409, "对话已变化，请重新发送")
        prior_history = list(thread.messages)
        if thread.title == DEFAULT_THREAD_TITLE:
            thread.title = auto_title_from_message(message_text)
        if clean_subject and not thread.subject:
            thread.subject = clean_subject
        if payload.mode.strip() and is_valid_thread_mode(payload.mode):
            req_mode = normalize_thread_mode(payload.mode)
            if req_mode != thread.mode:
                thread.mode = req_mode
                thread.cli_sessions.clear()
        effective_mode = normalize_thread_mode(thread.mode)
        memory_subject_key = clean_subject or GENERAL_SUBJECT_KEY
        subject_memory = load_subject_memory(_get_memory_dir(paths), memory_subject_key)
        memory_prompt_block = format_memory_prompt_block(subject_memory, mode=effective_mode)
        recent_answers_list = (
            list(thread.question_answers.values())[-6:]
            if thread.question_answers
            else None
        )

        user_msg = _make_chat_message(
            role="user",
            content=message_text,
            selected_text=selected_text,
        )
        if clean_client_msg_id:
            user_msg["client_message_id"] = clean_client_msg_id
        if screenshots:
            user_msg["screenshot_count"] = len(screenshots)
        thread.messages.append(user_msg)
        thread = save_thread(threads_dir, thread)

        # 1. Local Terminal CLI Subprocess Mode (Claude Code / Codex / AGY / Gemini)
        if effective_driver in LOCAL_CLI_IDS:
            prev_session_id = thread.cli_sessions.get(effective_driver)

            extra_dirs: list[Path] = list(ref_extra_dirs)
            if active_note_path is not None:
                extra_dirs.append(active_note_path.parent)
            if subject_dir is not None:
                extra_dirs.append(subject_dir)
            if cfg.obsidian_vault_path.strip():
                try:
                    v_root = Path(cfg.obsidian_vault_path).expanduser().resolve()
                    if v_root.is_dir():
                        extra_dirs.append(v_root)
                except OSError:
                    pass

            cli_model_flag, display_model, display_model_label = await anyio.to_thread.run_sync(
                lambda: cli_drivers.resolve_driver_model_info(
                    effective_driver, cfg, payload.cli_model
                )
            )
            obsidian_root = _get_obsidian_watch_root(cfg)

            async def thread_cli_stream() -> AsyncIterator[str]:
                nonlocal thread
                collected_text: list[str] = []
                tool_events_log: list[dict[str, Any]] = []
                changed_files_log: list[str] = []
                changed_book_slugs: set[str] = set()
                changed_subjects: set[str] = set()
                latest_session_id: str | None = prev_session_id
                latest_snapshot_id: str | None = None
                latest_context_pack: dict[str, Any] | None = (
                    context_pack.to_meta_dict() if context_pack is not None else None
                )
                latest_model: str = display_model
                latest_model_label: str = display_model_label
                note_updated_on_disk = False
                last_error_detail = ""
                finalized = False

                temp = None
                try:
                    image_paths = []
                    if screenshots:
                        temp = tempfile.TemporaryDirectory(prefix="study_chat_")
                        for index, (ext, raw) in enumerate(screenshots):
                            path = Path(temp.name) / f"shot-{index + 1}.{ext}"
                            await anyio.Path(path).write_bytes(raw)
                            image_paths.append(path)
                    if pending_thread(threads_dir, safe_id, user_msg["id"]) is None:
                        return
                    thread_cli_runner = (
                        stream_thread_cli_agent
                        if stream_thread_cli_agent is not _DEFAULT_STREAM_THREAD_CLI_AGENT
                        else cli_drivers.stream_thread_cli_agent
                    )
                    async for evt in thread_cli_runner(
                        cli_agent=effective_driver,
                        project_root=paths["root"],
                        thread_id=safe_id,
                        user_message=message_text,
                        selected_text=selected_text,
                        session_id=prev_session_id,
                        cli_model=cli_model_flag,
                        display_model=display_model,
                        display_model_label=display_model_label,
                        history=prior_history,
                        subject=clean_subject,
                        template_profile=template_profile,
                        subject_dir=subject_dir,
                        existing_notes=existing_notes,
                        active_book=active_book,
                        active_chapter=active_chapter,
                        active_pages=active_pages,
                        active_note_content=active_note_content,
                        active_note_path=active_note_path,
                        chapter_dump_path=chapter_dump_path,
                        page_image_paths=page_image_paths,
                        extra_context_items=extra_context_items or None,
                        extra_dirs=[*extra_dirs, *([Path(temp.name)] if temp else [])],
                        **({"screenshot_paths": image_paths} if image_paths else {}),
                        books_dir=paths["books_dir"],
                        supplement_pages=supplement_pages_map,
                        context_pack=context_pack,
                        course_catalog=course_catalog,
                        registry=active_processes,
                        client_message_id=clean_client_msg_id,
                        dispatch_gate=session_dispatch_gate,
                        mode=effective_mode,
                        learning_plan=thread.learning_plan,
                        recent_answers=recent_answers_list,
                        teach_phase=thread.teach_phase,
                        probe_summary=thread.probe_summary,
                        memory_prompt_block=memory_prompt_block,
                    ):
                        if evt.event == "cli_meta":
                            if evt.data.get("session_id"):
                                latest_session_id = str(evt.data["session_id"])
                            if evt.data.get("snapshot_id"):
                                latest_snapshot_id = str(evt.data["snapshot_id"])
                            if isinstance(evt.data.get("context_pack"), dict):
                                latest_context_pack = evt.data["context_pack"]
                            evt_model = str(
                                evt.data.get("model") or evt.data.get("cli_model") or ""
                            ).strip()
                            evt_label = str(
                                evt.data.get("model_label")
                                or evt.data.get("cli_model_label")
                                or ""
                            ).strip()
                            if evt_model:
                                if evt_model.lower() != latest_model.lower():
                                    latest_model = evt_model
                                    latest_model_label = evt_label or evt_model
                                elif evt_label and not latest_model_label:
                                    latest_model_label = evt_label
                            elif evt_label and not latest_model_label:
                                latest_model_label = evt_label
                            if latest_model and not evt.data.get("model"):
                                evt.data["model"] = latest_model
                            if latest_model and not evt.data.get("cli_model"):
                                evt.data["cli_model"] = latest_model
                            if latest_model_label and not evt.data.get("model_label"):
                                evt.data["model_label"] = latest_model_label
                            if latest_model_label and not evt.data.get("cli_model_label"):
                                evt.data["cli_model_label"] = latest_model_label
                            yield evt.to_sse()
                            continue

                        if evt.event == "tool_event":
                            tool_events_log.append(dict(evt.data))
                            yield evt.to_sse()
                            continue

                        if evt.event == "token":
                            delta = str(evt.data.get("delta") or "")
                            if delta:
                                collected_text.append(delta)
                            yield evt.to_sse()
                            continue

                        if evt.event == "file_changed":
                            note_updated_on_disk = True
                            if "subject" not in evt.data or not str(evt.data.get("subject") or "").strip():
                                evt.data["subject"] = clean_subject
                            if "book_slug" not in evt.data:
                                evt.data["book_slug"] = (
                                    active_book.slug if active_book is not None else ""
                                )
                            if "snapshot_id" not in evt.data:
                                evt.data["snapshot_id"] = latest_snapshot_id

                            # Backfill book_slug/subject from vault path when CLI edited another book's note
                            raw_fc_path = str(evt.data.get("path") or "").strip()
                            if (
                                not str(evt.data.get("book_slug") or "").strip()
                                and raw_fc_path
                                and obsidian_root is not None
                            ):
                                try:
                                    matched = _match_obsidian_book_change(
                                        Path(raw_fc_path).resolve(),
                                        obsidian_root,
                                        paths["books_dir"],
                                        paths["notes_dir"],
                                        cfg,
                                    )
                                    if matched:
                                        m_slug = matched.get("book_slug", "")
                                        if m_slug and m_slug != "*":
                                            evt.data["book_slug"] = m_slug
                                        if not evt.data.get("subject") and matched.get("subject"):
                                            evt.data["subject"] = matched["subject"]
                                except OSError:
                                    pass

                            fc_slug = str(evt.data.get("book_slug") or "").strip()
                            fc_subj = str(evt.data.get("subject") or "").strip()
                            fc_name = str(evt.data.get("filename") or "").strip()
                            if fc_slug:
                                changed_book_slugs.add(fc_slug)
                            if fc_subj:
                                changed_subjects.add(fc_subj)
                            if fc_name:
                                changed_files_log.append(fc_name)
                            if evt.data.get("snapshot_id"):
                                latest_snapshot_id = str(evt.data["snapshot_id"])
                            yield evt.to_sse()
                            continue

                        if evt.event == "status":
                            yield evt.to_sse()
                            continue

                        if evt.event == "error":
                            last_error_detail = str(evt.data.get("detail") or "").strip() or last_error_detail
                            yield evt.to_sse()
                            continue

                        if evt.event == "done":
                            latest_session_id = (
                                str(evt.data["session_id"])
                                if evt.data.get("session_id")
                                else latest_session_id
                            )
                            if evt.data.get("snapshot_id"):
                                latest_snapshot_id = str(evt.data["snapshot_id"])
                            if isinstance(evt.data.get("context_pack"), dict):
                                latest_context_pack = evt.data["context_pack"]
                            done_model = str(
                                evt.data.get("model") or evt.data.get("cli_model") or ""
                            ).strip()
                            done_label = str(
                                evt.data.get("model_label")
                                or evt.data.get("cli_model_label")
                                or ""
                            ).strip()
                            if done_model:
                                if done_model.lower() != latest_model.lower():
                                    latest_model = done_model
                                    latest_model_label = done_label or done_model
                                elif done_label and not latest_model_label:
                                    latest_model_label = done_label
                            elif done_label and not latest_model_label:
                                latest_model_label = done_label
                            note_updated_on_disk = bool(
                                evt.data.get("note_updated_on_disk") or note_updated_on_disk
                            )
                            if isinstance(evt.data.get("changed_files"), list):
                                for cf in evt.data["changed_files"]:
                                    if isinstance(cf, str) and cf.strip():
                                        changed_files_log.append(cf.strip())

                            dedup_changed = list(dict.fromkeys(changed_files_log))
                            full_text = str(
                                evt.data.get("text") or "".join(collected_text)
                            ).strip()
                            if not full_text and not note_updated_on_disk:
                                label = CLI_LABELS.get(effective_driver, effective_driver)
                                yield _sse_event(
                                    "error",
                                    {
                                        "detail": last_error_detail
                                        or f"{label} 已退出但未返回任何正文内容也未写入笔记文件，请点击重试或切换 CLI 引擎。"
                                    },
                                )
                                continue

                            if latest_session_id:
                                thread.cli_sessions[effective_driver] = latest_session_id

                            if note_updated_on_disk:
                                refreshed_subjects: set[str] = set()
                                slugs_to_refresh = set(changed_book_slugs)
                                if active_book is not None:
                                    slugs_to_refresh.add(active_book.slug)
                                for slug_item in slugs_to_refresh:
                                    try:
                                        b_meta = get_book_meta(paths["books_dir"], slug_item)
                                        b_kind = get_source_kind(b_meta)
                                        await anyio.to_thread.run_sync(
                                            sync_book_assets_to_notes,
                                            paths["books_dir"],
                                            paths["notes_dir"],
                                            slug_item,
                                            cfg,
                                        )
                                        if is_obsidian_direct_active(cfg):
                                            await anyio.to_thread.run_sync(
                                                lambda s=slug_item, k=b_kind: refresh_obsidian_mocs(
                                                    paths["books_dir"],
                                                    paths["notes_dir"],
                                                    s,
                                                    cfg=cfg,
                                                    rebuild_book_moc=(k == "textbook"),
                                                )
                                            )
                                            if (b_meta.subject or "").strip():
                                                refreshed_subjects.add(
                                                    sanitize_filename(
                                                        b_meta.subject.strip(), fallback="未分类"
                                                    )
                                                )
                                        elif b_kind == "textbook":
                                            await anyio.to_thread.run_sync(
                                                build_moc,
                                                paths["books_dir"],
                                                paths["notes_dir"],
                                                slug_item,
                                                cfg,
                                            )
                                    except Exception as exc:
                                        logger.warning(
                                            "Post-CLI thread MOC refresh failed for book %s: %s",
                                            slug_item,
                                            exc,
                                        )

                                if is_obsidian_direct_active(cfg):
                                    subjects_to_refresh = set(changed_subjects)
                                    if clean_subject:
                                        subjects_to_refresh.add(clean_subject)
                                    vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
                                    for subj_item in subjects_to_refresh:
                                        norm_subj = sanitize_filename(subj_item, fallback="未分类")
                                        if norm_subj in refreshed_subjects:
                                            continue
                                        moc_fname = f"00-{norm_subj}-MOC.md"
                                        raw_moc_fname = f"00-{subj_item}-MOC.md"
                                        non_moc_changed = any(
                                            f not in {moc_fname, raw_moc_fname}
                                            for f in changed_files_log
                                        )
                                        rebuild_moc = non_moc_changed or not changed_files_log
                                        try:
                                            await anyio.to_thread.run_sync(
                                                lambda s=subj_item, r=rebuild_moc: refresh_subject_mocs(
                                                    vault_path=vault,
                                                    subdir=cfg.obsidian_subdir,
                                                    subject_name=s,
                                                    rebuild_subject_moc=r,
                                                )
                                            )
                                            refreshed_subjects.add(norm_subj)
                                        except Exception as exc:
                                            logger.warning(
                                                "Post-CLI thread subject MOC refresh failed for %s: %s",
                                                subj_item,
                                                exc,
                                            )

                            if not full_text and note_updated_on_disk:
                                label = CLI_LABELS.get(effective_driver, effective_driver)
                                if dedup_changed:
                                    files_str = "、".join(f"`{f}`" for f in dedup_changed)
                                    full_text = f"已完成并写入笔记：{files_str}，画布已自动同步更新。"
                                else:
                                    full_text = f"已由 {label} 直接写入 Obsidian 笔记并同步画布。"

                            canvas_md = extract_canvas_markdown(full_text)
                            extracted_plan = extract_latest_learn_plan(full_text)
                            extracted_probe = extract_latest_probe_summary(full_text)
                            extracted_conclude = extract_latest_learn_conclude(full_text)
                            assistant_msg = _make_chat_message(
                                role="assistant",
                                content=full_text,
                                canvas_markdown=canvas_md,
                                cli_agent=effective_driver,
                                cli_model=latest_model or None,
                                cli_model_label=latest_model_label or None,
                                tool_events=tool_events_log,
                                note_updated_on_disk=note_updated_on_disk,
                                snapshot_id=latest_snapshot_id,
                                context_pack=latest_context_pack,
                            )
                            latest_thread = pending_thread(threads_dir, safe_id, user_msg["id"])
                            if latest_thread is None:
                                return
                            if extracted_probe is not None:
                                latest_thread.probe_summary = extracted_probe
                                latest_thread.teach_phase = "teaching"
                                record_probe_summary_to_memory(
                                    _get_memory_dir(paths),
                                    memory_subject_key,
                                    extracted_probe,
                                    thread_id=safe_id,
                                )
                            if extracted_plan is not None:
                                latest_thread.learning_plan = merge_plan_preserving_progress(
                                    latest_thread.learning_plan, extracted_plan
                                )
                                latest_thread.teach_phase = "teaching"
                                record_plan_to_memory(
                                    _get_memory_dir(paths),
                                    memory_subject_key,
                                    latest_thread.learning_plan,
                                    thread_id=safe_id,
                                )
                            if extracted_conclude is not None:
                                record_practice_conclude_to_memory(
                                    _get_memory_dir(paths),
                                    memory_subject_key,
                                    extracted_conclude,
                                    thread_id=safe_id,
                                )
                            if latest_session_id:
                                latest_thread.cli_sessions[effective_driver] = latest_session_id
                            latest_thread.last_cli = effective_driver
                            latest_thread.last_model_label = latest_model_label or latest_model
                            latest_thread.messages.append(assistant_msg)
                            thread = save_thread(threads_dir, latest_thread)
                            finalized = True
                            thread_meta = thread_meta_from_record(thread).model_dump()

                            yield _sse_event(
                                "done",
                                {
                                    "text": full_text,
                                    "message": assistant_msg,
                                    "canvas_markdown": canvas_md,
                                    "session_id": latest_session_id,
                                    "note_updated_on_disk": note_updated_on_disk,
                                    "changed_files": dedup_changed,
                                    "snapshot_id": latest_snapshot_id,
                                    "context_pack": latest_context_pack,
                                    "model": latest_model,
                                    "model_label": latest_model_label,
                                    "cli_model": latest_model,
                                    "cli_model_label": latest_model_label,
                                    "thread": thread_meta,
                                    "learning_plan": thread.learning_plan,
                                    "probe_summary": thread.probe_summary,
                                    "teach_phase": thread.teach_phase,
                                },
                            )
                except Exception as exc:
                    logger.exception("Thread CLI stream failed for %s", safe_id)
                    yield _sse_event("error", {"detail": str(exc)})

                finally:
                    if not finalized:
                        _persist_stopped_partial(
                            threads_dir,
                            safe_id,
                            user_msg["id"],
                            "".join(collected_text),
                            cli_agent=effective_driver,
                            cli_model=latest_model or None,
                            cli_model_label=latest_model_label or None,
                            tool_events=tool_events_log,
                            note_updated_on_disk=note_updated_on_disk,
                            snapshot_id=latest_snapshot_id,
                            context_pack=latest_context_pack,
                        )
                    if temp:
                        temp.cleanup()

            return StreamingResponse(
                _with_sse_keepalive(thread_cli_stream()),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        # 2. Cloud / Ollama OpenAI-Compatible API Mode
        if effective_driver == "llm_api":
            llm_configured = bool(public_config_view(cfg)["llm_configured"])
            if not llm_configured:
                async def unconfigured_thread_stream() -> AsyncIterator[str]:
                    yield _sse_event(
                        "error",
                        {
                            "detail": "尚未配置外部 LLM / Ollama API，请在设置中填写 Base URL 与模型名称，或切换到本地终端 CLI 引擎。"
                        },
                    )

                return StreamingResponse(
                    unconfigured_thread_stream(),
                    media_type="text/event-stream",
                    headers=sse_headers,
                )

            llm_context_meta = context_pack.to_meta_dict() if context_pack is not None else None

            async def thread_llm_stream() -> AsyncIterator[str]:
                nonlocal thread
                chunks: list[str] = []
                llm_model = cfg.llm_model.strip()
                finalized = False
                try:
                    meta_evt = make_cli_meta_event(
                        cli="llm_api",
                        label=CLI_LABELS["llm_api"],
                        session_id=None,
                        resumed=False,
                        model=llm_model,
                        model_label=llm_model,
                    )
                    if llm_context_meta is not None:
                        meta_evt.data["context_pack"] = llm_context_meta
                    yield meta_evt.to_sse()

                    thread_llm_runner = (
                        stream_thread_llm_chat
                        if stream_thread_llm_chat is not _DEFAULT_STREAM_THREAD_LLM_CHAT
                        else cli_drivers.stream_thread_llm_chat
                    )
                    async for delta in thread_llm_runner(
                        **({"screenshots": payload.screenshots} if screenshots else {}),
                        cfg=cfg,
                        thread_id=safe_id,
                        user_message=message_text,
                        history=prior_history,
                        selected_text=selected_text,
                        subject=clean_subject,
                        template_profile=template_profile,
                        existing_notes=existing_notes,
                        active_book=active_book,
                        active_chapter=active_chapter,
                        active_pages=active_pages,
                        active_note_content=active_note_content,
                        active_note_path=active_note_path,
                        chapter_dump_path=chapter_dump_path,
                        extra_context_items=extra_context_items or None,
                        context_pack=context_pack,
                        course_catalog=course_catalog,
                        project_root=paths["root"],
                        mode=effective_mode,
                        learning_plan=thread.learning_plan,
                        recent_answers=recent_answers_list,
                        teach_phase=thread.teach_phase,
                        probe_summary=thread.probe_summary,
                        memory_prompt_block=memory_prompt_block,
                    ):
                        chunks.append(delta)
                        yield _sse_event("token", {"delta": delta})

                    full_text = "".join(chunks)
                    canvas_md = extract_canvas_markdown(full_text)
                    extracted_plan = extract_latest_learn_plan(full_text)
                    extracted_probe = extract_latest_probe_summary(full_text)
                    extracted_conclude = extract_latest_learn_conclude(full_text)
                    assistant_msg = _make_chat_message(
                        role="assistant",
                        content=full_text,
                        canvas_markdown=canvas_md,
                        cli_agent="llm_api",
                        cli_model=llm_model or None,
                        cli_model_label=llm_model or None,
                        context_pack=llm_context_meta,
                    )
                    latest_thread = pending_thread(threads_dir, safe_id, user_msg["id"])
                    if latest_thread is None:
                        return
                    thread = latest_thread
                    if extracted_probe is not None:
                        thread.probe_summary = extracted_probe
                        thread.teach_phase = "teaching"
                        record_probe_summary_to_memory(
                            _get_memory_dir(paths),
                            memory_subject_key,
                            extracted_probe,
                            thread_id=safe_id,
                        )
                    if extracted_plan is not None:
                        thread.learning_plan = merge_plan_preserving_progress(
                            thread.learning_plan, extracted_plan
                        )
                        thread.teach_phase = "teaching"
                        record_plan_to_memory(
                            _get_memory_dir(paths),
                            memory_subject_key,
                            thread.learning_plan,
                            thread_id=safe_id,
                        )
                    if extracted_conclude is not None:
                        record_practice_conclude_to_memory(
                            _get_memory_dir(paths),
                            memory_subject_key,
                            extracted_conclude,
                            thread_id=safe_id,
                        )
                    thread.last_cli = "llm_api"
                    thread.last_model_label = llm_model
                    thread.messages.append(assistant_msg)
                    thread = save_thread(threads_dir, thread)
                    finalized = True
                    thread_meta = thread_meta_from_record(thread).model_dump()

                    yield _sse_event(
                        "done",
                        {
                            "text": full_text,
                            "message": assistant_msg,
                            "canvas_markdown": canvas_md,
                            "session_id": None,
                            "note_updated_on_disk": False,
                            "snapshot_id": None,
                            "context_pack": llm_context_meta,
                            "model": llm_model,
                            "model_label": llm_model,
                            "cli_model": llm_model,
                            "cli_model_label": llm_model,
                            "thread": thread_meta,
                            "learning_plan": thread.learning_plan,
                            "probe_summary": thread.probe_summary,
                            "teach_phase": thread.teach_phase,
                        },
                    )
                except Exception as exc:
                    logger.exception("Thread LLM stream failed for %s", safe_id)
                    yield _sse_event("error", {"detail": str(exc)})
                finally:
                    if not finalized:
                        _persist_stopped_partial(
                            threads_dir,
                            safe_id,
                            user_msg["id"],
                            "".join(chunks),
                            cli_agent="llm_api",
                            cli_model=llm_model or None,
                            cli_model_label=llm_model or None,
                            context_pack=llm_context_meta,
                        )

            return StreamingResponse(
                _with_sse_keepalive(thread_llm_stream()),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        # 3. Manual Terminal Skill Copy-Prompt Mode (zero subprocess, zero API key)
        terminal_prompt = build_thread_manual_prompt(
            history=prior_history,
            thread_id=safe_id,
            user_message=message_text,
            selected_text=selected_text,
            subject=clean_subject,
            template_profile=template_profile,
            subject_dir=subject_dir,
            existing_notes=existing_notes,
            active_book=active_book,
            active_chapter=active_chapter,
            active_pages=active_pages,
            active_note_content=active_note_content,
            active_note_path=active_note_path,
            chapter_dump_path=chapter_dump_path,
            page_image_paths=page_image_paths,
            extra_context_items=extra_context_items or None,
            context_pack=context_pack,
            course_catalog=course_catalog,
            mode=effective_mode,
            learning_plan=thread.learning_plan,
            recent_answers=recent_answers_list,
            teach_phase=thread.teach_phase,
            probe_summary=thread.probe_summary,
            memory_prompt_block=memory_prompt_block,
        )
        mode_note = (
            "当前已启用 **终端内置 Skill 手动复制模式**（零外部 API 费用）。"
            if payload.cli_agent.strip().lower() in ("manual", "terminal")
            else "当前未检测到可用本地 CLI 或外部 LLM API，已自动切换为 **终端内置 Skill 手动复制模式**。"
        )
        if active_book is not None and active_chapter is not None:
            target_display = str(active_note_path) if active_note_path is not None else active_chapter.note_filename
            ref_hint = (
                f"\n- 已同时附加 {len(extra_context_items)} 份跨资料引用上下文"
                if extra_context_items
                else ""
            )
            guidance = (
                f"{mode_note}\n\n"
                "请复制下方协作指令发送给你的终端 AI Agent（Antigravity / Claude Code / Codex / Cursor / Gemini CLI）：\n"
                f"- 本轮已挂载 `{active_book.title}` ({active_book.slug}/{active_chapter.chapter_id}){ref_hint}\n"
                f"- 目标笔记路径：`{target_display}`\n"
                "- 本地文件落盘后，中间画布会通过实时监听自动热刷新。"
            )
        elif clean_subject:
            target_hint = (
                f"- 若让 Agent 新建或更新笔记，它会直接写入 `{subject_dir}`，中间画布与学科目录会自动刷新。"
                if subject_dir is not None
                else "- 连接 Obsidian 仓库后，Agent 可直接将专题笔记写入该学科目录并同步画布。"
            )
            guidance = (
                f"{mode_note}\n\n"
                f"请复制下方「{clean_subject}」学科协作指令发送给你的终端 AI Agent（Antigravity / Claude Code / Codex / Cursor / Gemini CLI）：\n"
                f"{target_hint}"
            )
        else:
            guidance = (
                f"{mode_note}\n\n"
                "请复制下方自由学习提问指令发送给你的终端 AI Agent（Antigravity / Claude Code / Codex / Cursor / Gemini CLI）。"
            )

        assistant_msg = _make_chat_message(
            role="assistant",
            content=guidance,
            terminal_prompt=terminal_prompt,
            cli_agent="manual",
            context_pack=(context_pack.to_meta_dict() if context_pack is not None else None),
        )
        thread.last_cli = "manual"
        thread.last_model_label = "手动粘贴到任意终端"
        thread.messages.append(assistant_msg)
        thread = save_thread(threads_dir, thread)
        thread_meta = thread_meta_from_record(thread).model_dump()

        async def thread_terminal_stream() -> AsyncIterator[str]:
            yield _sse_event(
                "terminal_prompt",
                {"prompt": terminal_prompt, "message": assistant_msg},
            )
            yield _sse_event(
                "done",
                {
                    "text": guidance,
                    "message": assistant_msg,
                    "canvas_markdown": None,
                    "session_id": None,
                    "note_updated_on_disk": False,
                    "thread": thread_meta,
                },
            )

        return StreamingResponse(
            thread_terminal_stream(),
            media_type="text/event-stream",
            headers=sse_headers,
        )

    # ------------------------------------------------------------------
    # Native Local File Picker & Symlink Batch Import
    # ------------------------------------------------------------------

    @application.post("/api/local/pick-files")
    async def api_local_pick_files(
        mode: Literal["files", "folders", "mixed"] = "mixed",
    ) -> dict[str, Any]:
        if sys.platform != "darwin":
            return {
                "supported": False,
                "cancelled": False,
                "paths": [],
                "detail": "当前系统不是 macOS，无法打开原生 Finder 文件选择窗口。",
            }

        osascript_bin = shutil.which("osascript")
        if not osascript_bin:
            return {
                "supported": False,
                "cancelled": False,
                "paths": [],
                "detail": "未找到 macOS osascript 命令，无法打开原生文件选择窗口。",
            }

        # Use the system's dedicated dialogs so navigating a folder in file
        # mode cannot submit it. Keep NSOpenPanel for explicit mixed selection.
        picker_exts_json = json.dumps(MACOS_PICKER_EXTENSIONS)
        if mode == "mixed":
            # Set the type filter first: it can reset canChooseDirectories on macOS.
            picker_script = f"""
            ObjC.import("AppKit");
            const app = $.NSApplication.sharedApplication;
            const panel = $.NSOpenPanel.openPanel;
            panel.allowedFileTypes = {picker_exts_json};
            panel.canChooseFiles = true;
            panel.canChooseDirectories = true;
            panel.allowsMultipleSelection = true;
            panel.message = "选择学习资料文件或文件夹（支持 PDF/PPTX/MD/Word/TXT/Notebook/HTML/图片），不复制原文件。";
            panel.prompt = "添加";
            app.activateIgnoringOtherApps(true);
            const accepted = Number(panel.runModal) === Number($.NSModalResponseOK);
            JSON.stringify(accepted ? panel.URLs.js.map(url => url.path.js) : []);
            """

        else:
            selection = (
                f'app.chooseFile({{withPrompt: "选择学习资料文件（PDF/PPTX/MD/Word/TXT/Notebook/HTML/图片），可多选", '
                f'ofType: {picker_exts_json}, multipleSelectionsAllowed: true}})'
                if mode == "files"
                else 'app.chooseFolder({withPrompt: "导入所选文件夹及子文件夹中的学习资料（PDF/PPTX/MD/Word/TXT/Notebook 等）", '
                'multipleSelectionsAllowed: true})'
            )
            picker_script = f"""
            const app = Application.currentApplication();
            app.includeStandardAdditions = true;
            app.activate();
            const paths = {selection};
            JSON.stringify(paths.map(path => path.toString()));
            """

        try:
            proc = await asyncio.create_subprocess_exec(
                osascript_bin,
                "-l", "JavaScript", "-e", picker_script,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            stdout_bytes, stderr_bytes = await proc.communicate()
        except OSError as exc:
            return {
                "supported": False,
                "cancelled": False,
                "paths": [],
                "detail": f"无法启动系统文件选择窗口：{exc}",
            }

        stdout_text = stdout_bytes.decode("utf-8", errors="replace")
        stderr_text = stderr_bytes.decode("utf-8", errors="replace")

        if proc.returncode != 0:
            if "user canceled" in stderr_text.lower() or "-128" in stderr_text:
                return {
                    "supported": True,
                    "cancelled": True,
                    "paths": [],
                }
            return {
                "supported": False,
                "cancelled": False,
                "paths": [],
                "detail": stderr_text.strip()
                or f"系统文件选择窗口调用失败 (exit {proc.returncode})",
            }

        try:
            picked_paths = json.loads(stdout_text)
            if not isinstance(picked_paths, list) or not all(isinstance(p, str) for p in picked_paths):
                raise ValueError
        except ValueError as exc:
            raise HTTPException(status_code=500, detail="无法读取系统选择的路径") from exc
        return {"supported": True, "cancelled": not picked_paths, "paths": picked_paths}

    # ------------------------------------------------------------------
    # Books & Upload (PDF + PPTX, Obsidian-First Guard)
    # ------------------------------------------------------------------

    @application.get("/api/books")
    def api_list_books() -> dict[str, Any]:
        paths = get_paths()
        cfg = load_config()
        books = list_books(paths["books_dir"], paths["notes_dir"], cfg=cfg)
        return {"books": [b.model_dump() for b in books]}

    @application.post("/api/books/upload")
    async def api_upload_book(
        file: UploadFile = File(...),
        source_kind: str = Form("auto"),
        ocr_mode: Literal["auto", "always", "off"] = Form("auto"),
        render_pages: bool = Form(True),
        chunk_pages: int = Form(15),
        title: str | None = Form(None),
        subject: str = Form("未分类"),
        course: str = Form(""),
        template_profile: str = Form(""),
        allow_local_fallback: bool = Form(False),
    ) -> dict[str, Any]:
        cfg = load_config()
        cfg_view = public_config_view(cfg)
        if (
            not allow_local_fallback
            and cfg.storage_mode == "obsidian_direct"
            and not cfg_view["vault_exists"]
        ):
            raise HTTPException(status_code=400, detail=OBSIDIAN_REQUIRED_DETAIL)

        content = await file.read()
        raw_name, ext = _validate_material_upload(file.filename, content)

        raw_kind = (source_kind or "auto").strip().lower()
        if raw_kind not in ("auto", "slides", "single_chapter", "textbook"):
            raise HTTPException(status_code=400, detail=f"不支持的资料类型：{source_kind}")
        resolved_source_kind: SourceKindOption = raw_kind  # type: ignore[assignment]

        raw_tpl = (template_profile or "").strip()
        resolved_template: TemplateProfile | None = None
        if raw_tpl:
            if raw_tpl not in ("stem_math", "cs_engineering", "concept_memory"):
                raise HTTPException(status_code=400, detail=f"不支持的模板类型：{raw_tpl}")
            resolved_template = raw_tpl  # type: ignore[assignment]

        paths = get_paths()
        resolved_title = title.strip() if title and title.strip() else None
        resolved_chunk_pages = max(1, chunk_pages)

        def _process_upload() -> BookSummary:
            with tempfile.TemporaryDirectory(prefix="study_upload_") as tmp_dir:
                safe_name = raw_name.replace("\x00", "") or f"upload{ext}"
                tmp_file = Path(tmp_dir) / safe_name
                tmp_file.write_bytes(content)

                active_local_notes_dir = (
                    None if is_obsidian_direct_active(cfg) else paths["notes_dir"]
                )
                meta = extract_book(
                    pdf_path=tmp_file,
                    books_dir=paths["books_dir"],
                    notes_dir=active_local_notes_dir,
                    book_title=resolved_title,
                    subject=subject,
                    course=course,
                    template_profile=resolved_template,
                    ocr_mode=ocr_mode,
                    render_pages=render_pages,
                    render_dpi=cfg.render_dpi,
                    max_pages_per_chunk=resolved_chunk_pages,
                    copy_source_pdf=True,
                    link_source=False,
                    source_kind=resolved_source_kind,
                    cfg=cfg,
                )
                sync_book_assets_to_notes(paths["books_dir"], paths["notes_dir"], meta.slug, cfg=cfg)
                if is_obsidian_direct_active(cfg):
                    refresh_obsidian_mocs(
                        paths["books_dir"],
                        paths["notes_dir"],
                        meta.slug,
                        cfg=cfg,
                        rebuild_book_moc=(get_source_kind(meta) == "textbook"),
                    )
                elif get_source_kind(meta) == "textbook":
                    build_moc(paths["books_dir"], paths["notes_dir"], meta.slug, cfg=cfg)

                summary = _find_book_summary(
                    paths["books_dir"], paths["notes_dir"], meta.slug, cfg=cfg
                )
                if summary is None:
                    raise RuntimeError(f"Failed to load summary for uploaded book '{meta.slug}'")
                return summary

        try:
            summary = await anyio.to_thread.run_sync(_process_upload)
        except HTTPException:
            raise
        except Exception as exc:
            logger.exception("Failed to parse uploaded material %s", raw_name)
            raise HTTPException(status_code=400, detail=f"文件解析失败: {exc}") from exc

        return {"book": summary.model_dump()}

    @application.post("/api/books/upload-batch", status_code=202)
    async def api_upload_batch(
        files: list[UploadFile] = File(...),
        subject: str = Form("未分类"),
        course: str = Form(""),
        source_kind: str = Form("auto"),
        template_profile: str = Form(""),
        ocr_mode: Literal["auto", "always", "off"] = Form("auto"),
        render_pages: bool = Form(True),
        chunk_pages: int = Form(15),
        auto_generate: bool = Form(False),
        cli_agent: str = Form("auto"),
        cli_model: str = Form(""),
        smart_merge: bool = Form(default=False),
        allow_local_fallback: bool = Form(False),
    ) -> dict[str, Any]:
        cfg = load_config()
        cfg_view = public_config_view(cfg)
        if (
            not allow_local_fallback
            and cfg.storage_mode == "obsidian_direct"
            and not cfg_view["vault_exists"]
        ):
            raise HTTPException(status_code=400, detail=OBSIDIAN_REQUIRED_DETAIL)

        if not files:
            raise HTTPException(status_code=400, detail="请至少选择一个 PDF 或 PPTX 文件")

        raw_kind = (source_kind or "auto").strip().lower()
        if raw_kind not in ("auto", "slides", "single_chapter", "textbook"):
            raise HTTPException(status_code=400, detail=f"不支持的资料类型：{source_kind}")

        raw_tpl = (template_profile or "").strip()
        resolved_template: TemplateProfile | None = None
        if raw_tpl:
            if raw_tpl not in ("stem_math", "cs_engineering", "concept_memory"):
                raise HTTPException(status_code=400, detail=f"不支持的模板类型：{raw_tpl}")
            resolved_template = raw_tpl  # type: ignore[assignment]

        validated_files: list[tuple[str, str, bytes]] = []
        for upload in files:
            content = await upload.read()
            raw_name, ext = _validate_material_upload(upload.filename, content)
            validated_files.append((raw_name, ext, content))

        paths = get_paths()
        resolved_chunk_pages = max(1, chunk_pages)
        effective_smart_merge = bool(smart_merge)
        job_kind: Literal["smart_ingest", "ingest_new"] = (
            "smart_ingest" if effective_smart_merge else "ingest_new"
        )
        enqueued_jobs: list[dict[str, Any]] = []

        for raw_name, ext, content in validated_files:
            tmp_dir = Path(tempfile.mkdtemp(prefix="study_batch_"))
            safe_name = raw_name.replace("\x00", "") or f"upload{ext}"
            staged_path = tmp_dir / safe_name
            staged_path.write_bytes(content)

            job = jobs_mgr.enqueue(
                kind=job_kind,
                file_path=staged_path,
                file_name=raw_name,
                books_dir=paths["books_dir"],
                notes_dir=paths["notes_dir"],
                project_root=paths["root"],
                subject=subject,
                course=course,
                source_kind=raw_kind,
                template_profile=resolved_template,
                ocr_mode=ocr_mode,
                render_pages=render_pages,
                chunk_pages=resolved_chunk_pages,
                auto_generate=auto_generate,
                cli_agent=cli_agent,
                cli_model=cli_model,
                smart_merge=effective_smart_merge,
                cleanup_dir=tmp_dir,
                cleanup_source=True,
                import_mode="upload",
            )
            enqueued_jobs.append(job.model_dump())

        return {"jobs": enqueued_jobs}

    @application.post("/api/books/link-batch", status_code=202)
    async def api_link_batch(payload: LinkBatchRequest) -> dict[str, Any]:
        cfg = load_config()
        cfg_view = public_config_view(cfg)
        if (
            not payload.allow_local_fallback
            and cfg.storage_mode == "obsidian_direct"
            and not cfg_view["vault_exists"]
        ):
            raise HTTPException(status_code=400, detail=OBSIDIAN_REQUIRED_DETAIL)

        raw_paths = [p for p in payload.paths if isinstance(p, str) and p.strip()]
        if not raw_paths:
            raise HTTPException(status_code=400, detail="请至少提供一个本地文件或文件夹路径")

        raw_kind = (payload.source_kind or "auto").strip().lower()
        if raw_kind not in ("auto", "slides", "single_chapter", "textbook"):
            raise HTTPException(status_code=400, detail=f"不支持的资料类型：{payload.source_kind}")

        raw_tpl = (payload.template_profile or "").strip()
        resolved_template: TemplateProfile | None = None
        if raw_tpl:
            if raw_tpl not in ("stem_math", "cs_engineering", "concept_memory"):
                raise HTTPException(status_code=400, detail=f"不支持的模板类型：{raw_tpl}")
            resolved_template = raw_tpl  # type: ignore[assignment]

        seen_paths: dict[Path, None] = {}
        for raw_p in raw_paths:
            cleaned_p = _normalize_local_import_path(raw_p)
            if not cleaned_p:
                raise HTTPException(status_code=400, detail=f"无效的本地文件路径：{raw_p}")
            try:
                candidate = Path(cleaned_p).expanduser().resolve()
            except OSError as exc:
                raise HTTPException(
                    status_code=400, detail=f"无效的本地文件路径：{raw_p} ({exc})"
                ) from exc
            if not candidate.exists():
                raise HTTPException(status_code=400, detail=f"本地文件不存在：{raw_p}")
            if candidate.is_dir():
                materials = await asyncio.to_thread(_folder_materials, candidate)
                for path in materials:
                    seen_paths.setdefault(Path(path), None)
            elif candidate.is_file() and candidate.suffix.lower() in SUPPORTED_SOURCE_EXTENSIONS:
                seen_paths.setdefault(candidate, None)
            else:
                raise HTTPException(
                    status_code=400,
                    detail=f"暂不支持该文件格式（支持 {SUPPORTED_FORMATS_LABEL} 或文件夹）：{raw_p}",
                )

        validated_paths = list(seen_paths)
        if not validated_paths:
            raise HTTPException(
                status_code=400,
                detail=f"所选路径及子文件夹中没有可读取的学习资料（支持 {SUPPORTED_FORMATS_LABEL}）",
            )

        paths = get_paths()
        resolved_chunk_pages = max(1, payload.chunk_pages)
        effective_smart_merge = bool(payload.smart_merge)
        job_kind: Literal["smart_ingest", "ingest_new"] = (
            "smart_ingest" if effective_smart_merge else "ingest_new"
        )
        enqueued_jobs: list[dict[str, Any]] = []

        for local_path in validated_paths:
            job = jobs_mgr.enqueue(
                kind=job_kind,
                file_path=local_path,
                file_name=local_path.name,
                books_dir=paths["books_dir"],
                notes_dir=paths["notes_dir"],
                project_root=paths["root"],
                subject=payload.subject,
                course=payload.course,
                source_kind=raw_kind,
                template_profile=resolved_template,
                ocr_mode=payload.ocr_mode,
                render_pages=payload.render_pages,
                chunk_pages=resolved_chunk_pages,
                auto_generate=payload.auto_generate,
                cli_agent=payload.cli_agent,
                cli_model=payload.cli_model,
                smart_merge=effective_smart_merge,
                cleanup_dir=None,
                cleanup_source=False,
                import_mode="symlink",
            )
            enqueued_jobs.append(job.model_dump())

        return {"jobs": enqueued_jobs}

    @application.post("/api/books/merge")
    async def api_merge_books(payload: MergeBooksRequest) -> dict[str, Any]:
        safe_target = _validate_segment(payload.target_slug.strip(), "target slug")
        safe_sources = [
            _validate_segment(s.strip(), "source slug")
            for s in payload.source_slugs
            if isinstance(s, str) and s.strip()
        ]
        if not safe_sources:
            raise HTTPException(status_code=400, detail="请至少选择一份待合并的源资料")
        if safe_target in safe_sources:
            raise HTTPException(status_code=400, detail="目标资料不能同时出现在待合并源列表中")

        paths = get_paths()
        cfg = load_config()
        try:
            merged_meta = await anyio.to_thread.run_sync(
                lambda: merge_books_into_target(
                    books_dir=paths["books_dir"],
                    notes_dir=paths["notes_dir"],
                    target_slug=safe_target,
                    source_slugs=safe_sources,
                    merged_title=payload.merged_title,
                    cfg=cfg,
                )
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        summary = _find_book_summary(
            paths["books_dir"], paths["notes_dir"], merged_meta.slug, cfg=cfg
        )
        if summary is None:
            raise HTTPException(status_code=404, detail=f"Book '{merged_meta.slug}' not found")
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "book": summary.model_dump(),
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    @application.post("/api/books/{slug}/supplements")
    async def api_append_supplement(
        slug: str,
        file: UploadFile = File(...),
        chapter_id: str = Form("ch01"),
        title: str | None = Form(None),
        ocr_mode: Literal["auto", "always", "off"] = Form("auto"),
        render_pages: bool = Form(True),
        auto_generate: bool = Form(False),
        cli_agent: str = Form("auto"),
        cli_model: str = Form(""),
        async_mode: bool = Form(True),
    ) -> Response:
        safe_slug = _validate_segment(slug, "book slug")
        safe_ch = _validate_segment(chapter_id or "ch01", "chapter id")
        paths = get_paths()
        cfg = load_config()
        meta = _ensure_book_exists(paths["books_dir"], safe_slug)

        content = await file.read()
        raw_name, ext = _validate_material_upload(file.filename, content)
        resolved_title = title.strip() if title and title.strip() else None

        if async_mode:
            tmp_dir = Path(tempfile.mkdtemp(prefix="study_sup_"))
            safe_name = raw_name.replace("\x00", "") or f"supplement{ext}"
            staged_path = tmp_dir / safe_name
            staged_path.write_bytes(content)

            job = jobs_mgr.enqueue(
                kind="append_merge",
                file_path=staged_path,
                file_name=raw_name,
                books_dir=paths["books_dir"],
                notes_dir=paths["notes_dir"],
                project_root=paths["root"],
                subject=meta.subject,
                course=meta.course,
                source_kind="auto",
                title=resolved_title,
                target_slug=safe_slug,
                target_chapter_id=safe_ch,
                ocr_mode=ocr_mode,
                render_pages=render_pages,
                auto_generate=auto_generate,
                cli_agent=cli_agent,
                cli_model=cli_model,
                cleanup_dir=tmp_dir,
                cleanup_source=True,
                import_mode="upload",
            )
            return JSONResponse(status_code=202, content={"job": job.model_dump()})

        def _process_sync() -> tuple[BookSummary, dict[str, Any]]:
            with tempfile.TemporaryDirectory(prefix="study_sup_sync_") as tmp_dir:
                safe_name = raw_name.replace("\x00", "") or f"supplement{ext}"
                tmp_file = Path(tmp_dir) / safe_name
                tmp_file.write_bytes(content)

                active_local_notes_dir = (
                    None if is_obsidian_direct_active(cfg) else paths["notes_dir"]
                )
                _meta_out, supplement = append_material_to_book(
                    file_path=tmp_file,
                    books_dir=paths["books_dir"],
                    notes_dir=active_local_notes_dir,
                    slug=safe_slug,
                    target_chapter_id=safe_ch,
                    title=resolved_title,
                    ocr_mode=ocr_mode,
                    render_pages=render_pages,
                    render_dpi=cfg.render_dpi,
                    copy_source_pdf=True,
                    link_source=False,
                    cfg=cfg,
                )
                sync_book_assets_to_notes(paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg)
                summary = _find_book_summary(
                    paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg
                )
                if summary is None:
                    raise RuntimeError(f"Failed to reload summary for '{safe_slug}'")
                return summary, supplement.model_dump()

        try:
            summary, sup_dict = await anyio.to_thread.run_sync(_process_sync)
        except HTTPException:
            raise
        except Exception as exc:
            logger.exception("Failed to append supplement %s to %s", raw_name, safe_slug)
            raise HTTPException(status_code=400, detail=f"补充资料解析失败: {exc}") from exc

        return JSONResponse(
            status_code=200,
            content={"book": summary.model_dump(), "supplement": sup_dict},
        )

    @application.get("/api/books/{slug}/supplements/{sup_id}/pages/{filename}")
    async def api_get_supplement_page_image(
        slug: str,
        sup_id: str,
        filename: str,
    ) -> FileResponse:
        safe_slug = _validate_segment(slug, "book slug")
        safe_sup = _validate_segment(sup_id, "supplement id")
        safe_name = _validate_segment(filename, "page filename")
        paths = get_paths()
        pages_dir = paths["books_dir"] / safe_slug / "supplements" / safe_sup / "pages"
        target = _safe_child_path(pages_dir, safe_name)
        if not target.is_file():
            raise HTTPException(
                status_code=404,
                detail=f"Supplement page image '{safe_sup}/{safe_name}' not found",
            )
        return FileResponse(target)

    @application.post("/api/books/{slug}/supplements/{supplement_id}/split")
    async def api_split_supplement(slug: str, supplement_id: str) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        safe_sup_id = _validate_segment(supplement_id, "supplement id")
        paths = get_paths()
        cfg = load_config()
        try:
            parent_meta, new_meta = await anyio.to_thread.run_sync(
                lambda: split_supplement_to_book(
                    books_dir=paths["books_dir"],
                    notes_dir=paths["notes_dir"],
                    slug=safe_slug,
                    supplement_id=safe_sup_id,
                    cfg=cfg,
                )
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        parent_summary = _find_book_summary(
            paths["books_dir"], paths["notes_dir"], parent_meta.slug, cfg=cfg
        )
        new_summary = _find_book_summary(
            paths["books_dir"], paths["notes_dir"], new_meta.slug, cfg=cfg
        )
        if parent_summary is None or new_summary is None:
            raise HTTPException(status_code=500, detail="拆分后重新加载资料信息失败")
        subjects = await anyio.to_thread.run_sync(
            list_subject_directories, paths["books_dir"], paths["notes_dir"], cfg
        )
        return {
            "parent_book": parent_summary.model_dump(),
            "new_book": new_summary.model_dump(),
            "subjects": [_serialize_subject_directory(s) for s in subjects],
        }

    # ------------------------------------------------------------------
    # Async Background Job Queue Endpoints
    # ------------------------------------------------------------------

    @application.get("/api/jobs")
    async def api_list_jobs() -> dict[str, Any]:
        return {"jobs": [j.model_dump() for j in jobs_mgr.list_jobs()]}

    @application.post("/api/jobs/{job_id}/cancel")
    async def api_cancel_job(job_id: str) -> dict[str, Any]:
        safe_job_id = _validate_segment(job_id, "job id")
        cancelled = await jobs_mgr.cancel(safe_job_id)
        job = jobs_mgr.get_job(safe_job_id)
        return {
            "cancelled": cancelled,
            "job": job.model_dump() if job is not None else None,
        }

    @application.get("/api/books/{slug}")
    async def api_get_book(slug: str) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        paths = get_paths()
        cfg = load_config()
        summary = _find_book_summary(paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg)
        if summary is None:
            raise HTTPException(status_code=404, detail=f"Book '{safe_slug}' not found")
        return {"book": summary.model_dump()}

    @application.patch("/api/books/{slug}")
    async def api_update_book(slug: str, payload: UpdateBookRequest) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        paths = get_paths()
        cfg = load_config()

        resolved_template: TemplateProfile | None = None
        if payload.template_profile is not None:
            raw_tpl = payload.template_profile.strip()
            if raw_tpl:
                if raw_tpl not in ("stem_math", "cs_engineering", "concept_memory"):
                    raise HTTPException(status_code=400, detail=f"不支持的模板类型：{raw_tpl}")
                resolved_template = raw_tpl  # type: ignore[assignment]

        try:
            meta = update_book_taxonomy(
                books_dir=paths["books_dir"],
                slug=safe_slug,
                title=payload.title,
                subject=payload.subject,
                course=payload.course,
                template_profile=resolved_template,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=f"Book '{safe_slug}' not found") from exc

        if is_obsidian_direct_active(cfg):
            await anyio.to_thread.run_sync(
                lambda: refresh_obsidian_mocs(
                    paths["books_dir"],
                    paths["notes_dir"],
                    safe_slug,
                    cfg=cfg,
                    rebuild_book_moc=(get_source_kind(meta) == "textbook"),
                )
            )
        elif (paths["notes_dir"] / safe_slug / "00-总览-MOC.md").exists():
            await anyio.to_thread.run_sync(
                build_moc, paths["books_dir"], paths["notes_dir"], safe_slug, cfg
            )

        summary = _find_book_summary(paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg)
        if summary is None:
            raise HTTPException(status_code=404, detail=f"Book '{safe_slug}' not found")
        return {"book": summary.model_dump()}

    @application.delete("/api/books/{slug}")
    async def api_delete_book(slug: str, delete_notes: bool = False) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        paths = get_paths()
        cfg = load_config()
        book_dir = _safe_child_path(paths["books_dir"], safe_slug)
        if not book_dir.exists():
            raise HTTPException(status_code=404, detail=f"Book '{safe_slug}' not found")

        meta: BookMetadata | None = None
        try:
            meta = get_book_meta(paths["books_dir"], safe_slug)
        except FileNotFoundError:
            meta = None

        candidate_asset_dirs: list[Path] = [paths["notes_dir"] / safe_slug / "assets"]
        if meta is not None:
            obsidian_target = resolve_obsidian_target_dir_from_meta(meta, cfg)
            if obsidian_target is not None:
                candidate_asset_dirs.append(obsidian_target / "assets")
            if is_obsidian_direct_active(cfg):
                active_obs_dir = resolve_book_notes_dir_from_meta(meta, paths["notes_dir"], cfg=cfg)
                candidate_asset_dirs.append(active_obs_dir / "assets")

        if not delete_notes:
            # Materialize any symlinks pointing into `data/books/<slug>/` so Obsidian & local notes never break.
            try:
                await asyncio.to_thread(_materialize_symlinks_pointing_into, book_dir, candidate_asset_dirs)
            except OSError as exc:
                raise HTTPException(
                    status_code=500, detail=f"无法保留笔记附件，已停止删除资料缓存：{exc}"
                ) from exc
        elif meta is not None and get_source_kind(meta) != "textbook":
            # Clean up symlinks in shared subject `assets/` pointing into the deleted cache folder.
            _unlink_symlinks_pointing_into(book_dir, candidate_asset_dirs)

        shutil.rmtree(book_dir)
        if delete_notes:
            local_note_dir = _safe_child_path(paths["notes_dir"], safe_slug)
            if local_note_dir.exists():
                shutil.rmtree(local_note_dir)

            if meta is not None and is_obsidian_direct_active(cfg):
                obsidian_dir = resolve_book_notes_dir_from_meta(meta, paths["notes_dir"], cfg=cfg)
                if get_source_kind(meta) == "textbook":
                    if obsidian_dir.exists() and obsidian_dir.name == safe_slug:
                        shutil.rmtree(obsidian_dir)
                else:
                    # Never delete the shared subject folder; remove only this material's note file(s).
                    for ch in meta.chapters:
                        note_file = obsidian_dir / Path(ch.note_filename).name
                        if note_file.is_file():
                            note_file.unlink()

        return {"deleted": True, "slug": safe_slug}

    # ------------------------------------------------------------------
    # Chapters & Notes
    # ------------------------------------------------------------------

    @application.get("/api/books/{slug}/chapters/{chapter_id}")
    async def api_get_chapter(slug: str, chapter_id: str) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        safe_ch = _validate_segment(chapter_id, "chapter id")
        paths = get_paths()
        cfg = load_config()
        try:
            chapter = get_chapter_content(paths["books_dir"], safe_slug, safe_ch)
        except FileNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail=f"Chapter '{safe_ch}' not found for book '{safe_slug}'",
            ) from exc

        note = read_note(
            paths["notes_dir"],
            safe_slug,
            chapter.chapter.note_filename,
            books_dir=paths["books_dir"],
            cfg=cfg,
        )
        chat_history = load_chat_history(paths["books_dir"], safe_slug, safe_ch)
        return {
            "chapter": chapter.model_dump(),
            "note": note.model_dump(),
            "chat_history": chat_history,
        }

    @application.get("/api/books/{slug}/notes")
    async def api_list_notes(slug: str) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        paths = get_paths()
        cfg = load_config()
        _ensure_book_exists(paths["books_dir"], safe_slug)
        return {
            "notes": list_book_notes(
                paths["notes_dir"], safe_slug, books_dir=paths["books_dir"], cfg=cfg
            )
        }

    @application.get("/api/books/{slug}/notes/{filename}")
    async def api_get_note(slug: str, filename: str) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        safe_name = _validate_segment(filename, "note filename")
        if not safe_name.endswith(".md"):
            safe_name += ".md"
        paths = get_paths()
        cfg = load_config()
        _ensure_book_exists(paths["books_dir"], safe_slug)
        note = read_note(
            paths["notes_dir"],
            safe_slug,
            safe_name,
            books_dir=paths["books_dir"],
            cfg=cfg,
        )
        return {"note": note.model_dump()}

    @application.put("/api/books/{slug}/notes/{filename}")
    async def api_save_note(slug: str, filename: str, payload: SaveNoteRequest) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        safe_name = _validate_segment(filename, "note filename")
        paths = get_paths()
        cfg = load_config()
        meta = _ensure_book_exists(paths["books_dir"], safe_slug)

        note = save_note(
            paths["notes_dir"],
            safe_slug,
            safe_name,
            payload.content,
            books_dir=paths["books_dir"],
            cfg=cfg,
            snapshot_reason=payload.snapshot_reason,
        )

        obsidian_sync: dict[str, Any] | None = None
        if is_obsidian_direct_active(cfg):
            if cfg.auto_sync_obsidian:
                vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
                clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
                shelf_root = vault / clean_subdir if clean_subdir else vault
                subject_folder = sanitize_filename(
                    (meta.subject or "").strip() or "未分类", fallback="未分类"
                )
                target_dir = resolve_book_notes_dir(
                    paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg
                )
                dashboard_path = str(shelf_root / "00-学习总览-Dashboard.md")
                subject_moc_path = str(shelf_root / subject_folder / f"00-{subject_folder}-MOC.md")
                obsidian_sync = {
                    "book_slug": safe_slug,
                    "book_title": meta.title,
                    "subject": meta.subject,
                    "course": meta.course,
                    "template_profile": meta.template_profile,
                    "vault_path": str(vault),
                    "target_dir": str(target_dir),
                    "copied_notes": [note.filename],
                    "preserved_notes": [],
                    "copied_assets": [],
                    "subject_moc_path": subject_moc_path,
                    "dashboard_path": dashboard_path,
                    "shelf_index_path": dashboard_path,
                    "synced_at": _utc_now_iso(),
                }
        elif cfg.auto_sync_obsidian and cfg.obsidian_vault_path.strip():
            vault = Path(cfg.obsidian_vault_path).expanduser()
            if vault.exists() and vault.is_dir():
                try:
                    sync_res = await anyio.to_thread.run_sync(
                        lambda: sync_to_obsidian(
                            books_dir=paths["books_dir"],
                            notes_dir=paths["notes_dir"],
                            slug=safe_slug,
                            vault_path=vault,
                            subdir=cfg.obsidian_subdir,
                        )
                    )
                    obsidian_sync = sync_res.model_dump()
                except Exception as exc:
                    logger.warning("Auto-sync to Obsidian failed for %s: %s", safe_slug, exc)

        return {"note": note.model_dump(), "obsidian_sync": obsidian_sync}

    @application.get("/api/books/{slug}/notes/{filename}/snapshots")
    async def api_list_note_snapshots(slug: str, filename: str) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        safe_name = _validate_segment(filename, "note filename")
        if not safe_name.endswith(".md"):
            safe_name += ".md"
        paths = get_paths()
        _ensure_book_exists(paths["books_dir"], safe_slug)
        snaps = list_note_snapshots(paths["books_dir"], safe_slug, safe_name)
        return {"snapshots": [s.model_dump() for s in snaps]}

    @application.post("/api/books/{slug}/notes/{filename}/rollback")
    async def api_rollback_note_snapshot(
        slug: str,
        filename: str,
        payload: RollbackNoteRequest,
    ) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        safe_name = _validate_segment(filename, "note filename")
        if not safe_name.endswith(".md"):
            safe_name += ".md"
        paths = get_paths()
        cfg = load_config()
        _ensure_book_exists(paths["books_dir"], safe_slug)

        try:
            restored_note, restored_meta = await anyio.to_thread.run_sync(
                lambda: rollback_note_snapshot(
                    books_dir=paths["books_dir"],
                    notes_dir=paths["notes_dir"],
                    slug=safe_slug,
                    filename=safe_name,
                    snapshot_id=payload.snapshot_id,
                    cfg=cfg,
                )
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        updated_snaps = list_note_snapshots(paths["books_dir"], safe_slug, safe_name)
        return {
            "note": restored_note.model_dump(),
            "restored_snapshot_id": restored_meta.snapshot_id,
            "snapshots": [s.model_dump() for s in updated_snaps],
        }

    # ------------------------------------------------------------------
    # MOC & Obsidian Sync
    # ------------------------------------------------------------------

    @application.post("/api/books/{slug}/moc")
    async def api_build_moc(slug: str) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        paths = get_paths()
        cfg = load_config()
        _ensure_book_exists(paths["books_dir"], safe_slug)
        moc_path = await anyio.to_thread.run_sync(
            build_moc, paths["books_dir"], paths["notes_dir"], safe_slug, cfg
        )
        note = read_note(
            paths["notes_dir"],
            safe_slug,
            moc_path.name,
            books_dir=paths["books_dir"],
            cfg=cfg,
        )
        return {"note": note.model_dump()}

    @application.post("/api/books/{slug}/sync-obsidian")
    async def api_sync_obsidian(
        slug: str,
        payload: SyncObsidianRequest | None = Body(default=None),
    ) -> dict[str, Any]:
        safe_slug = _validate_segment(slug, "book slug")
        paths = get_paths()
        _ensure_book_exists(paths["books_dir"], safe_slug)

        cfg = load_config()
        raw_vault = (
            payload.vault_path
            if payload is not None and payload.vault_path is not None
            else cfg.obsidian_vault_path
        )
        vault_str = (raw_vault or "").strip()
        if not vault_str:
            raise HTTPException(
                status_code=400,
                detail="尚未配置 Obsidian Vault 路径，请在设置中填写本地 Vault 目录或一键连接 Obsidian。",
            )

        vault = Path(vault_str).expanduser()
        if not vault.exists() or not vault.is_dir():
            raise HTTPException(
                status_code=400,
                detail=f"Obsidian Vault 目录不存在：{vault}",
            )

        subdir = (
            payload.subdir
            if payload is not None and payload.subdir is not None
            else cfg.obsidian_subdir
        )
        preserve_user_edits = payload.preserve_user_edits if payload is not None else True

        sync_res = await anyio.to_thread.run_sync(
            lambda: sync_to_obsidian(
                books_dir=paths["books_dir"],
                notes_dir=paths["notes_dir"],
                slug=safe_slug,
                vault_path=vault,
                subdir=subdir,
                preserve_user_edits=preserve_user_edits,
            )
        )
        return {"sync": sync_res.model_dump()}

    # ------------------------------------------------------------------
    # Chapter Chat (Golutra Multi-CLI / LLM API / Manual Skill Mode)
    # ------------------------------------------------------------------

    @application.post("/api/books/{slug}/chapters/{chapter_id}/chat")
    async def api_chapter_chat(
        slug: str,
        chapter_id: str,
        payload: ChatRequest,
    ) -> StreamingResponse:
        safe_slug = _validate_segment(slug, "book slug")
        safe_ch = _validate_segment(chapter_id, "chapter id")
        message_text = payload.message.strip()
        if not message_text:
            raise HTTPException(status_code=400, detail="消息内容不能为空")

        selected_text = (payload.selected_text or "").strip()
        paths = get_paths()

        try:
            book_meta = get_book_meta(paths["books_dir"], safe_slug)
            chapter_content = get_chapter_content(paths["books_dir"], safe_slug, safe_ch)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        cfg = load_config()
        effective_driver = resolve_effective_cli(
            payload.cli_agent, cfg, legacy_mode=payload.mode
        )

        sse_headers = {
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        }
        clean_client_msg_id = (payload.client_message_id or "").strip()
        if (
            clean_client_msg_id
            and effective_driver in LOCAL_CLI_IDS
            and session_dispatch_gate.is_duplicate((safe_slug, safe_ch), clean_client_msg_id)
        ):

            async def chapter_duplicate_stream() -> AsyncIterator[str]:
                yield make_error_event(
                    f"检测到重复消息请求（{clean_client_msg_id}），已跳过重复执行。",
                    duplicate=True,
                    client_message_id=clean_client_msg_id,
                ).to_sse()

            return StreamingResponse(
                chapter_duplicate_stream(),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        history = load_chat_history(paths["books_dir"], safe_slug, safe_ch)
        prior_history = list(history)

        user_msg = _make_chat_message(
            role="user",
            content=message_text,
            selected_text=selected_text,
        )
        history.append(user_msg)
        save_chat_history(paths["books_dir"], safe_slug, safe_ch, history)

        # 1. Local Terminal CLI Subprocess Mode (Claude Code / Codex / AGY / Gemini)
        if effective_driver in LOCAL_CLI_IDS:
            active_notes_dir = resolve_book_notes_dir(
                paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg
            )
            target_note_path = active_notes_dir / chapter_content.chapter.note_filename
            chapter_dump_path = paths["books_dir"] / safe_slug / "chapters" / f"{safe_ch}.md"
            chapter_pages = (
                f"P{chapter_content.chapter.start_page}–P{chapter_content.chapter.end_page}"
            )
            source_kind = get_source_kind(book_meta)

            # Prioritize formula-heavy & scanned pages first for multimodal verification
            pages_dir = paths["books_dir"] / safe_slug / "pages"
            priority_nums = sorted(
                set(
                    chapter_content.chapter.formula_heavy_pages
                    + chapter_content.chapter.scanned_pages
                )
            )
            page_image_paths: list[Path] = []
            seen_imgs: set[Path] = set()
            for pnum in priority_nums:
                cand = pages_dir / f"page_{pnum:04d}.png"
                if cand.is_file() and cand not in seen_imgs:
                    seen_imgs.add(cand)
                    page_image_paths.append(cand)
            for rel_img in chapter_content.chapter.page_images:
                cand = paths["books_dir"] / safe_slug / rel_img
                if cand.is_file() and cand not in seen_imgs:
                    seen_imgs.add(cand)
                    page_image_paths.append(cand)

            current_note_doc = read_note(
                paths["notes_dir"],
                safe_slug,
                chapter_content.chapter.note_filename,
                books_dir=paths["books_dir"],
                cfg=cfg,
            )
            supplement_pages_map = _load_chapter_supplement_pages(
                paths["books_dir"], book_meta, safe_ch
            )
            context_pack = build_precision_context_pack(
                book=book_meta,
                chapter=chapter_content.chapter,
                pages=chapter_content.pages,
                current_note=current_note_doc.content,
                user_message=message_text,
                selected_text=selected_text,
                supplement_pages=supplement_pages_map or None,
            )

            sessions = load_cli_sessions(paths["books_dir"], safe_slug, safe_ch)
            prev_session_id = sessions.get(effective_driver)

            extra_dirs: list[Path] = [active_notes_dir]
            if cfg.obsidian_vault_path.strip():
                try:
                    v_root = Path(cfg.obsidian_vault_path).expanduser().resolve()
                    if v_root.is_dir():
                        extra_dirs.append(v_root)
                except OSError:
                    pass

            cli_model_flag, display_model, display_model_label = await anyio.to_thread.run_sync(
                lambda: cli_drivers.resolve_driver_model_info(
                    effective_driver, cfg, payload.cli_model
                )
            )

            async def cli_stream() -> AsyncIterator[str]:
                collected_text: list[str] = []
                tool_events_log: list[dict[str, Any]] = []
                latest_session_id: str | None = prev_session_id
                latest_snapshot_id: str | None = None
                latest_context_pack: dict[str, Any] | None = context_pack.to_meta_dict()
                latest_model: str = display_model
                latest_model_label: str = display_model_label
                note_updated_on_disk = False
                last_error_detail = ""

                try:
                    cli_runner = (
                        stream_cli_agent
                        if stream_cli_agent is not _DEFAULT_STREAM_CLI_AGENT
                        else cli_drivers.stream_cli_agent
                    )
                    async for evt in cli_runner(
                        cli_agent=effective_driver,
                        project_root=paths["root"],
                        target_note_path=target_note_path,
                        source_kind=source_kind,
                        book_slug=safe_slug,
                        book_title=book_meta.title,
                        subject=book_meta.subject,
                        course=book_meta.course,
                        template_profile=book_meta.template_profile,
                        chapter_id=safe_ch,
                        chapter_title=chapter_content.chapter.title,
                        chapter_pages=chapter_pages,
                        chapter_dump_path=chapter_dump_path,
                        page_image_paths=page_image_paths,
                        instruction=message_text,
                        selected_text=selected_text,
                        session_id=prev_session_id,
                        extra_dirs=extra_dirs,
                        registry=active_processes,
                        context_pack=context_pack,
                        books_dir=paths["books_dir"],
                        cli_model=cli_model_flag,
                        display_model=display_model,
                        display_model_label=display_model_label,
                        client_message_id=clean_client_msg_id,
                        dispatch_gate=session_dispatch_gate,
                    ):
                        if evt.event == "cli_meta":
                            if evt.data.get("session_id"):
                                latest_session_id = str(evt.data["session_id"])
                            if evt.data.get("snapshot_id"):
                                latest_snapshot_id = str(evt.data["snapshot_id"])
                            if isinstance(evt.data.get("context_pack"), dict):
                                latest_context_pack = evt.data["context_pack"]
                            evt_model = str(
                                evt.data.get("model") or evt.data.get("cli_model") or ""
                            ).strip()
                            evt_label = str(
                                evt.data.get("model_label")
                                or evt.data.get("cli_model_label")
                                or ""
                            ).strip()
                            if evt_model:
                                if evt_model.lower() != latest_model.lower():
                                    latest_model = evt_model
                                    latest_model_label = evt_label or evt_model
                                elif evt_label and not latest_model_label:
                                    latest_model_label = evt_label
                            elif evt_label and not latest_model_label:
                                latest_model_label = evt_label
                            if latest_model and not evt.data.get("model"):
                                evt.data["model"] = latest_model
                            if latest_model and not evt.data.get("cli_model"):
                                evt.data["cli_model"] = latest_model
                            if latest_model_label and not evt.data.get("model_label"):
                                evt.data["model_label"] = latest_model_label
                            if latest_model_label and not evt.data.get("cli_model_label"):
                                evt.data["cli_model_label"] = latest_model_label
                            yield evt.to_sse()
                            continue

                        if evt.event == "tool_event":
                            tool_events_log.append(dict(evt.data))
                            yield evt.to_sse()
                            continue

                        if evt.event == "token":
                            delta = str(evt.data.get("delta") or "")
                            if delta:
                                collected_text.append(delta)
                            yield evt.to_sse()
                            continue

                        if evt.event == "file_changed":
                            note_updated_on_disk = True
                            yield evt.to_sse()
                            continue

                        if evt.event == "status":
                            yield evt.to_sse()
                            continue

                        if evt.event == "error":
                            last_error_detail = str(evt.data.get("detail") or "").strip() or last_error_detail
                            yield evt.to_sse()
                            continue

                        if evt.event == "done":
                            latest_session_id = (
                                str(evt.data["session_id"])
                                if evt.data.get("session_id")
                                else latest_session_id
                            )
                            if evt.data.get("snapshot_id"):
                                latest_snapshot_id = str(evt.data["snapshot_id"])
                            if isinstance(evt.data.get("context_pack"), dict):
                                latest_context_pack = evt.data["context_pack"]
                            done_model = str(
                                evt.data.get("model") or evt.data.get("cli_model") or ""
                            ).strip()
                            done_label = str(
                                evt.data.get("model_label")
                                or evt.data.get("cli_model_label")
                                or ""
                            ).strip()
                            if done_model:
                                if done_model.lower() != latest_model.lower():
                                    latest_model = done_model
                                    latest_model_label = done_label or done_model
                                elif done_label and not latest_model_label:
                                    latest_model_label = done_label
                            elif done_label and not latest_model_label:
                                latest_model_label = done_label
                            note_updated_on_disk = bool(
                                evt.data.get("note_updated_on_disk") or note_updated_on_disk
                            )

                            full_text = str(
                                evt.data.get("text") or "".join(collected_text)
                            ).strip()
                            if not full_text and not note_updated_on_disk:
                                label = CLI_LABELS.get(effective_driver, effective_driver)
                                yield _sse_event(
                                    "error",
                                    {
                                        "detail": last_error_detail
                                        or f"{label} 已退出但未返回任何正文内容也未写入笔记文件，请点击重试或切换 CLI 引擎。"
                                    },
                                )
                                continue

                            if latest_session_id:
                                sessions[effective_driver] = latest_session_id
                                save_cli_sessions(paths["books_dir"], safe_slug, safe_ch, sessions)

                            if note_updated_on_disk:
                                try:
                                    await anyio.to_thread.run_sync(
                                        sync_book_assets_to_notes,
                                        paths["books_dir"],
                                        paths["notes_dir"],
                                        safe_slug,
                                        cfg,
                                    )
                                    if is_obsidian_direct_active(cfg):
                                        await anyio.to_thread.run_sync(
                                            lambda: refresh_obsidian_mocs(
                                                paths["books_dir"],
                                                paths["notes_dir"],
                                                safe_slug,
                                                cfg=cfg,
                                                rebuild_book_moc=(source_kind == "textbook"),
                                            )
                                        )
                                    elif source_kind == "textbook":
                                        await anyio.to_thread.run_sync(
                                            build_moc,
                                            paths["books_dir"],
                                            paths["notes_dir"],
                                            safe_slug,
                                            cfg,
                                        )
                                except Exception as exc:
                                    logger.warning(
                                        "Post-CLI MOC refresh failed for %s: %s", safe_slug, exc
                                    )

                            if not full_text and note_updated_on_disk:
                                full_text = (
                                    f"已完成并写入笔记：`{target_note_path.name}`，画布已自动同步更新。"
                                )

                            canvas_md = extract_canvas_markdown(full_text)
                            assistant_msg = _make_chat_message(
                                role="assistant",
                                content=full_text,
                                canvas_markdown=canvas_md,
                                cli_agent=effective_driver,
                                cli_model=latest_model or None,
                                cli_model_label=latest_model_label or None,
                                tool_events=tool_events_log,
                                note_updated_on_disk=note_updated_on_disk,
                                snapshot_id=latest_snapshot_id,
                                context_pack=latest_context_pack,
                            )
                            latest_history = load_chat_history(
                                paths["books_dir"], safe_slug, safe_ch
                            )
                            latest_history.append(assistant_msg)
                            save_chat_history(paths["books_dir"], safe_slug, safe_ch, latest_history)

                            yield _sse_event(
                                "done",
                                {
                                    "text": full_text,
                                    "message": assistant_msg,
                                    "canvas_markdown": canvas_md,
                                    "session_id": latest_session_id,
                                    "note_updated_on_disk": note_updated_on_disk,
                                    "snapshot_id": latest_snapshot_id,
                                    "context_pack": latest_context_pack,
                                    "model": latest_model,
                                    "model_label": latest_model_label,
                                    "cli_model": latest_model,
                                    "cli_model_label": latest_model_label,
                                },
                            )
                except Exception as exc:
                    logger.exception("CLI stream failed for %s/%s", safe_slug, safe_ch)
                    yield _sse_event("error", {"detail": str(exc)})

            return StreamingResponse(
                _with_sse_keepalive(cli_stream()),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        # 2. Cloud / Ollama OpenAI-Compatible API Mode
        if effective_driver == "llm_api":
            llm_configured = bool(public_config_view(cfg)["llm_configured"])
            if not llm_configured:
                async def unconfigured_stream() -> AsyncIterator[str]:
                    yield _sse_event(
                        "error",
                        {
                            "detail": "尚未配置外部 LLM / Ollama API，请在设置中填写 Base URL 与模型名称，或切换到本地终端 CLI 引擎。"
                        },
                    )

                return StreamingResponse(
                    unconfigured_stream(),
                    media_type="text/event-stream",
                    headers=sse_headers,
                )

            try:
                source_text = get_chapter_markdown_dump(paths["books_dir"], safe_slug, safe_ch)
            except FileNotFoundError:
                source_text = "\n\n".join(
                    f"## Page {p.page}\n{p.combined_text}" for p in chapter_content.pages
                )
            current_note = read_note(
                paths["notes_dir"],
                safe_slug,
                chapter_content.chapter.note_filename,
                books_dir=paths["books_dir"],
                cfg=cfg,
            ).content
            supplement_pages_map = _load_chapter_supplement_pages(
                paths["books_dir"], book_meta, safe_ch
            )
            llm_context_pack = build_precision_context_pack(
                book=book_meta,
                chapter=chapter_content.chapter,
                pages=chapter_content.pages,
                current_note=current_note,
                user_message=message_text,
                selected_text=selected_text,
                supplement_pages=supplement_pages_map or None,
            )
            effective_source_text = (
                llm_context_pack.focused_source_context
                if llm_context_pack.mode == "precision"
                and llm_context_pack.focused_source_context.strip()
                else source_text
            )
            llm_context_meta = llm_context_pack.to_meta_dict()
            chapter_pages = (
                f"P{chapter_content.chapter.start_page}–P{chapter_content.chapter.end_page}"
            )

            async def llm_stream() -> AsyncIterator[str]:
                chunks: list[str] = []
                llm_model = cfg.llm_model.strip()
                try:
                    meta_evt = make_cli_meta_event(
                        cli="llm_api",
                        label=CLI_LABELS["llm_api"],
                        session_id=None,
                        resumed=False,
                        model=llm_model,
                        model_label=llm_model,
                    )
                    meta_evt.data["context_pack"] = llm_context_meta
                    yield meta_evt.to_sse()
                    async for delta in stream_review_chat(
                        cfg=cfg,
                        book_title=book_meta.title,
                        chapter_title=chapter_content.chapter.title,
                        chapter_pages=chapter_pages,
                        source_text=effective_source_text,
                        current_note=current_note,
                        history=prior_history,
                        user_message=message_text,
                        selected_text=selected_text,
                        subject=book_meta.subject,
                        course=book_meta.course,
                        template_profile=book_meta.template_profile,
                    ):
                        chunks.append(delta)
                        yield _sse_event("token", {"delta": delta})

                    full_text = "".join(chunks)
                    canvas_md = extract_canvas_markdown(full_text)
                    assistant_msg = _make_chat_message(
                        role="assistant",
                        content=full_text,
                        canvas_markdown=canvas_md,
                        cli_agent="llm_api",
                        cli_model=llm_model or None,
                        cli_model_label=llm_model or None,
                        context_pack=llm_context_meta,
                    )
                    history.append(assistant_msg)
                    save_chat_history(paths["books_dir"], safe_slug, safe_ch, history)
                    yield _sse_event(
                        "done",
                        {
                            "text": full_text,
                            "message": assistant_msg,
                            "canvas_markdown": canvas_md,
                            "session_id": None,
                            "note_updated_on_disk": False,
                            "snapshot_id": None,
                            "context_pack": llm_context_meta,
                            "model": llm_model,
                            "model_label": llm_model,
                            "cli_model": llm_model,
                            "cli_model_label": llm_model,
                        },
                    )
                except Exception as exc:
                    logger.exception("LLM stream failed for %s/%s", safe_slug, safe_ch)
                    yield _sse_event("error", {"detail": str(exc)})

            return StreamingResponse(
                _with_sse_keepalive(llm_stream()),
                media_type="text/event-stream",
                headers=sse_headers,
            )

        # 3. Manual Terminal Skill Copy-Prompt Mode (zero subprocess, zero API key)
        terminal_prompt = build_terminal_skill_prompt(
            book=book_meta,
            chapter=chapter_content.chapter,
            instruction=message_text,
            selected_text=selected_text,
            cfg=cfg,
        )
        target_dir_display = resolve_book_notes_dir(
            paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg
        )
        target_display = (
            str(target_dir_display / chapter_content.chapter.note_filename)
            if is_obsidian_direct_active(cfg)
            else f"notes/{safe_slug}/{chapter_content.chapter.note_filename}"
        )
        mode_note = (
            "当前已启用 **终端内置 Skill 手动复制模式**（零外部 API 费用）。"
            if payload.mode == "terminal" or payload.cli_agent == "manual"
            else "当前未检测到可用本地 CLI 或外部 LLM API，已自动切换为 **终端内置 Skill 手动复制模式**。"
        )
        guidance = (
            f"{mode_note}\n\n"
            "请复制下方协作指令发送给你的终端 AI Agent（Antigravity / Claude Code / Codex / Cursor / Gemini CLI）：\n"
            f"- 终端 Agent 将读取 `{safe_slug}/{safe_ch}` 原文及公式原页截图\n"
            f"- 直接写入 `{target_display}`\n"
            "- 本地文件落盘后，右侧 Obsidian Canvas 会通过实时监听自动热刷新。"
        )
        assistant_msg = _make_chat_message(
            role="assistant",
            content=guidance,
            terminal_prompt=terminal_prompt,
            cli_agent="manual",
        )
        history.append(assistant_msg)
        save_chat_history(paths["books_dir"], safe_slug, safe_ch, history)

        async def terminal_stream() -> AsyncIterator[str]:
            yield _sse_event(
                "terminal_prompt",
                {"prompt": terminal_prompt, "message": assistant_msg},
            )
            yield _sse_event(
                "done",
                {
                    "text": guidance,
                    "message": assistant_msg,
                    "canvas_markdown": None,
                    "session_id": None,
                    "note_updated_on_disk": False,
                },
            )

        return StreamingResponse(
            terminal_stream(),
            media_type="text/event-stream",
            headers=sse_headers,
        )

    @application.post("/api/books/{slug}/chapters/{chapter_id}/chat/cancel")
    async def api_cancel_chapter_chat(slug: str, chapter_id: str) -> dict[str, bool]:
        safe_slug = _validate_segment(slug, "book slug")
        safe_ch = _validate_segment(chapter_id, "chapter id")
        cancelled = await active_processes.cancel(safe_slug, safe_ch)
        return {"cancelled": cancelled}

    @application.delete("/api/books/{slug}/chapters/{chapter_id}/chat")
    async def api_clear_chapter_chat(slug: str, chapter_id: str) -> dict[str, bool]:
        safe_slug = _validate_segment(slug, "book slug")
        safe_ch = _validate_segment(chapter_id, "chapter id")
        paths = get_paths()
        _ensure_book_exists(paths["books_dir"], safe_slug)

        chat_file = _safe_child_path(paths["books_dir"], safe_slug, "chats", f"{safe_ch}.json")
        if chat_file.exists():
            chat_file.unlink()
        sessions_file = _safe_child_path(
            paths["books_dir"], safe_slug, "chats", f"{safe_ch}.sessions.json"
        )
        if sessions_file.exists():
            sessions_file.unlink()
        return {"cleared": True}

    # ------------------------------------------------------------------
    # Rendered PDF/Slide Pages & Extracted Figures
    # ------------------------------------------------------------------

    @application.get("/api/books/{slug}/pages/{filename}")
    async def api_get_page_image(slug: str, filename: str) -> FileResponse:
        safe_slug = _validate_segment(slug, "book slug")
        safe_name = _validate_segment(filename, "page filename")
        paths = get_paths()
        pages_dir = paths["books_dir"] / safe_slug / "pages"
        target = _safe_child_path(pages_dir, safe_name)
        if not target.is_file():
            raise HTTPException(status_code=404, detail=f"Page image '{safe_name}' not found")
        return FileResponse(target)

    @application.get("/api/books/{slug}/assets/{filename}")
    async def api_get_asset_image(slug: str, filename: str) -> FileResponse:
        safe_slug = _validate_segment(slug, "book slug")
        safe_name = _validate_segment(filename, "asset filename")
        paths = get_paths()
        cfg = load_config()

        if safe_slug.startswith("subject:"):
            subj_name = _validate_subject_segment(safe_slug[len("subject:"):])
            if is_obsidian_direct_active(cfg):
                vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
                clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
                shelf_root = vault / clean_subdir if clean_subdir else vault
                subj_assets_dir = _safe_child_path(shelf_root, subj_name, "assets")
                subj_asset = _safe_asset_path(
                    subj_assets_dir,
                    safe_name,
                    (subj_assets_dir, paths["books_dir"]),
                )
                if subj_asset is not None:
                    return FileResponse(subj_asset)
            raise HTTPException(status_code=404, detail=f"Asset '{safe_name}' not found")

        primary_dir = paths["books_dir"] / safe_slug / "assets"
        primary = _safe_child_path(primary_dir, safe_name)
        if primary.is_file():
            return FileResponse(primary)

        if is_obsidian_direct_active(cfg):
            active_notes_dir = resolve_book_notes_dir(
                paths["books_dir"], paths["notes_dir"], safe_slug, cfg=cfg
            )
            obs_assets_dir = active_notes_dir / "assets"
            obsidian_asset = _safe_asset_path(
                obs_assets_dir, safe_name, (obs_assets_dir, primary_dir)
            )
            if obsidian_asset is not None:
                return FileResponse(obsidian_asset)

        fallback_dir = paths["notes_dir"] / safe_slug / "assets"
        fallback = _safe_asset_path(fallback_dir, safe_name, (fallback_dir, primary_dir))
        if fallback is not None:
            return FileResponse(fallback)

        raise HTTPException(status_code=404, detail=f"Asset '{safe_name}' not found")

    # ------------------------------------------------------------------
    # Live Filesystem SSE Stream
    # ------------------------------------------------------------------

    @application.get("/api/events")
    async def api_events(request: Request) -> StreamingResponse:
        paths = get_paths()
        return StreamingResponse(
            _multiplex_sse_events(request, paths["notes_dir"], paths["books_dir"], jobs_mgr),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    # ------------------------------------------------------------------
    # Static Frontend & SPA Fallback (must remain last)
    # ------------------------------------------------------------------

    @application.get("/", include_in_schema=False)
    @application.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str = "") -> Response:
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")

        dist_dir = _resolve_web_dist_dir()
        if dist_dir is None:
            if full_path:
                raise HTTPException(status_code=404, detail="Frontend bundle not built")
            return HTMLResponse(
                content=(
                    "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>"
                    "<title>AI 复习笔记工作台</title></head>"
                    "<body style='font-family:system-ui,sans-serif;max-width:640px;margin:64px auto;padding:0 24px;'>"
                    "<h1>AI 复习笔记工作台 — 后端已运行</h1>"
                    "<p>尚未检测到前端构建产物 <code>web/dist/index.html</code>。</p>"
                    "<p>请在项目根目录运行 <code>cd web &amp;&amp; npm install &amp;&amp; npm run build</code>，"
                    "或以开发模式启动 <code>npm run dev</code>。</p>"
                    "</body></html>"
                ),
                status_code=200,
            )

        dist_resolved = dist_dir.resolve()
        if full_path:
            candidate = (dist_resolved / full_path).resolve()
            if candidate.is_relative_to(dist_resolved) and candidate.is_file():
                return FileResponse(candidate)
            if (
                full_path.startswith("assets/")
                or Path(full_path).suffix.lower() in STATIC_ASSET_EXTENSIONS
            ):
                raise HTTPException(status_code=404, detail="Static asset not found")

        return FileResponse(dist_resolved / "index.html")

    return application


app = create_app()
