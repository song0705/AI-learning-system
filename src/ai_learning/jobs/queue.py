"""Async batch upload, append-merge, and auto-generate background job queue."""

from __future__ import annotations

import asyncio
import logging
import shutil
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

import anyio
from pydantic import BaseModel

from ai_learning.agents import drivers as cli_drivers
from ai_learning.agents.drivers import LOCAL_CLI_IDS
from ai_learning.agents.transport import ActiveProcessRegistry, active_processes
from ai_learning.config import AppConfig, load_config, public_config_view
from ai_learning.teaching import (
    CODE_STYLE_RULE,
    NOTE_WRITING_RULE,
    SCOPE_AND_COVERAGE_RULE,
    WRITING_FRAMEWORK_RULE,
)
from ai_learning.llm.client import extract_canvas_markdown, stream_review_chat
from ai_learning.notes.manager import (
    get_chapter_content,
    get_chapter_markdown_dump,
    get_source_kind,
    is_obsidian_direct_active,
    read_note,
    resolve_book_notes_dir_from_meta,
    save_note,
    sync_book_assets_to_notes,
)
from ai_learning.notes.obsidian import build_moc, refresh_obsidian_mocs
from ai_learning.pdf_pipeline.extractor import (
    BookMetadata,
    ChapterMeta,
    TemplateProfile,
    extract_book,
)
from ai_learning.pdf_pipeline.inspector import SourceKindOption
from ai_learning.pdf_pipeline.matcher import find_merge_target

logger = logging.getLogger(__name__)

# Re-exported module symbol so tests can monkeypatch either
# `ai_learning.jobs.queue.stream_cli_agent` or `ai_learning.agents.drivers.stream_cli_agent`.
_DEFAULT_STREAM_CLI_AGENT = cli_drivers.stream_cli_agent
stream_cli_agent = _DEFAULT_STREAM_CLI_AGENT

MAX_JOB_RECORDS = 100
PROGRESS_THROTTLE_SECONDS = 0.25


class JobCancelledError(Exception):
    """Raised from the progress callback inside the parse thread to abort a cancelled job.

    The queue has a single serial worker, so a cancelled-but-still-parsing job would otherwise
    keep the worker busy until the whole document finished and block every queued job.
    """


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


JobKind = Literal["ingest_new", "append_merge", "smart_ingest"]
JobResolution = Literal["pending", "created_new", "auto_merged"]
JobStatus = Literal["queued", "parsing", "generating", "completed", "failed", "cancelled"]
ImportMode = Literal["symlink", "upload"]


class JobRecord(BaseModel):
    """Serializable state snapshot for an asynchronous ingest, smart-ingest, or append-merge job."""

    job_id: str
    kind: JobKind
    import_mode: ImportMode = "upload"
    status: JobStatus
    file_name: str
    subject: str = "未分类"
    course: str = ""
    source_kind: str = "auto"
    target_slug: str = ""
    target_chapter_id: str = "ch01"
    smart_merge: bool = False
    resolution: JobResolution = "pending"
    matched_title: str = ""
    match_reason: str = ""
    auto_generate: bool = False
    cli_agent: str = "auto"
    cli_model: str = ""
    progress_current: int = 0
    progress_total: int = 0
    stage_label: str = "排队等待中"
    book_slug: str = ""
    supplement_id: str = ""
    error: str = ""
    created_at: str
    updated_at: str


@dataclass
class _JobPayload:
    staged_path: Path
    cleanup_dir: Path | None
    books_dir: Path
    notes_dir: Path
    project_root: Path
    title: str | None = None
    template_profile: TemplateProfile | None = None
    ocr_mode: Literal["auto", "always", "off"] = "auto"
    render_pages: bool = True
    chunk_pages: int = 15
    cleanup_source: bool = True
    import_mode: ImportMode = "upload"


def _collect_chapter_page_images(books_dir: Path, slug: str, chapter: ChapterMeta) -> list[Path]:
    pages_dir = books_dir / slug / "pages"
    priority_nums = sorted(set(chapter.formula_heavy_pages + chapter.scanned_pages))
    result: list[Path] = []
    seen: set[Path] = set()
    for pnum in priority_nums:
        cand = pages_dir / f"page_{pnum:04d}.png"
        if cand.is_file() and cand not in seen:
            seen.add(cand)
            result.append(cand)
    for rel_img in chapter.page_images:
        cand = books_dir / slug / rel_img
        if cand.is_file() and cand not in seen:
            seen.add(cand)
            result.append(cand)
    return result


def _build_default_merge_prompt(
    book: BookMetadata,
    chapter: ChapterMeta,
    supplement: Any,
    target_note_path: Path,
    existing_note: str,
    books_dir: Path,
    supplement_markdown: str | None = None,
) -> str:
    """Build a merge prompt using `notes.manager.build_merge_supplement_prompt` when available."""
    try:
        from ai_learning.notes import manager as notes_manager

        builder = getattr(notes_manager, "build_merge_supplement_prompt", None)
        if callable(builder):
            return str(
                builder(
                    book=book,
                    chapter=chapter,
                    supplement=supplement,
                    target_note_path=target_note_path,
                    existing_note=existing_note,
                    supplement_markdown=supplement_markdown,
                )
            )
    except Exception:
        logger.warning("Falling back to default merge prompt builder", exc_info=True)

    sup_id = getattr(supplement, "supplement_id", "sup01")
    sup_title = getattr(supplement, "title", getattr(supplement, "file_name", sup_id))
    sup_dump_rel = getattr(supplement, "dump_rel", f"supplements/{sup_id}/content.md")
    sup_dump_path = books_dir / book.slug / sup_dump_rel
    return "\n".join(
        [
            "请按照仓库 `.agents/skills/pdf-review-notes/references/adaptive-modes.md` 中的 **多资料增量融合（Append & Merge）** 规范执行任务：",
            f"- 主资料：`{book.title}`（slug: `{book.slug}`，章节 `{chapter.chapter_id}`）",
            f"- 补充资料：`{sup_title}`（ID: `{sup_id}`，原文路径：`{sup_dump_path}`）",
            f"- 目标 Obsidian 笔记路径（请直接融合更新此文件）：`{target_note_path}`",
            NOTE_WRITING_RULE,
            "- 核心要求：",
            "  1. 完整保留原有已整理的知识点、结构、Frontmatter `mastery` 状态以及文末 `<!-- user-notes:start -->` ... `<!-- user-notes:end -->` 手写批注区。",
            "  2. 按首次学习的顺序补齐前置概念，并用原案例解释新增条件会改变哪一步。将补充资料的新增考点、例题、推导与插图有机融入对应章节；**正文标题、段落、要点、图解与自测解析中严禁穿插 `(补充·Slide N)`、`(习题·P3)`、`(P12)` 等行内页码标记**，所有主资料与本次补充资料的标题及涵盖范围统一汇总在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）的 `## 引用资料` 小节中（绝不编造未读取的文件）。",
            "  3. 用 `> [!warning] 补充考点` 与折叠自测题 `> [!question]-` 突出新增高频考点。",
            f"  4. {SCOPE_AND_COVERAGE_RULE} {WRITING_FRAMEWORK_RULE} {CODE_STYLE_RULE}",
            "  5. 完成后用简洁中文总结新增了哪些内容。",
        ]
    )


def _create_pre_write_snapshot_safe(
    books_dir: Path,
    slug: str,
    filename: str,
    content: str,
    reason: str,
) -> str | None:
    if not content.strip():
        return None
    try:
        from ai_learning.notes.snapshots import create_note_snapshot

        snap = create_note_snapshot(
            books_dir=books_dir,
            slug=slug,
            filename=filename,
            content=content,
            reason=reason,
        )
        return snap.snapshot_id if snap is not None else None
    except ImportError:
        return None
    except Exception:
        logger.warning("Failed to create snapshot (%s) for %s/%s", reason, slug, filename, exc_info=True)
        return None


def _cleanup_staging(payload: _JobPayload) -> None:
    if not payload.cleanup_source or payload.import_mode == "symlink":
        return
    try:
        if payload.cleanup_dir is not None and payload.cleanup_dir.exists():
            shutil.rmtree(payload.cleanup_dir, ignore_errors=True)
        elif payload.staged_path.exists():
            payload.staged_path.unlink(missing_ok=True)
    except OSError:
        pass


def _list_book_dirs(books_dir: Path) -> set[str]:
    try:
        return {p.name for p in books_dir.iterdir() if p.is_dir()}
    except OSError:
        return set()


def _remove_unfinished_book_dirs(books_dir: Path, before: set[str]) -> None:
    """Drop half-written book folders created by an aborted parse (never touches finished books)."""
    for name in _list_book_dirs(books_dir) - before:
        book_dir = books_dir / name
        if not (book_dir / "meta.json").exists():
            shutil.rmtree(book_dir, ignore_errors=True)


class AsyncJobManager:
    """In-memory single-worker async queue for batch uploads, append-merges, and auto-generation."""

    def __init__(
        self,
        *,
        max_records: int = MAX_JOB_RECORDS,
        registry: ActiveProcessRegistry | None = None,
    ) -> None:
        self._max_records = max(10, max_records)
        self._registry = registry if registry is not None else active_processes
        self._jobs: dict[str, JobRecord] = {}
        self._payloads: dict[str, _JobPayload] = {}
        self._cancelled_ids: set[str] = set()
        self._subscribers: set[asyncio.Queue[JobRecord]] = set()
        self._queue: asyncio.Queue[str | None] | None = None
        self._worker_task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stopping = False

    def _ensure_loop_bound(self) -> asyncio.AbstractEventLoop | None:
        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            return None

        if self._loop is not running_loop or self._queue is None:
            self._loop = running_loop
            self._queue = asyncio.Queue()
            self._worker_task = None
            self._stopping = False
            # Re-enqueue any pending queued jobs that were added before the loop existed
            for job_id, rec in self._jobs.items():
                if rec.status == "queued" and job_id in self._payloads:
                    self._queue.put_nowait(job_id)

        if (self._worker_task is None or self._worker_task.done()) and not self._stopping:
            self._worker_task = running_loop.create_task(
                self._worker_loop(),
                name="ai_learning_async_job_worker",
            )
        return running_loop

    def _trim_history(self) -> None:
        if len(self._jobs) <= self._max_records:
            return
        # Prefer evicting oldest terminal jobs first
        terminal_statuses = {"completed", "failed", "cancelled"}
        for jid in list(self._jobs.keys()):
            if len(self._jobs) <= self._max_records:
                break
            if self._jobs[jid].status in terminal_statuses:
                self._jobs.pop(jid, None)
                self._cancelled_ids.discard(jid)
        while len(self._jobs) > self._max_records:
            oldest_key = next(iter(self._jobs))
            self._jobs.pop(oldest_key, None)
            self._cancelled_ids.discard(oldest_key)

    def _broadcast(self, record: JobRecord) -> None:
        snapshot = record.model_copy(deep=True)
        for sub_q in list(self._subscribers):
            if sub_q.full():
                try:
                    sub_q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                sub_q.put_nowait(snapshot)
            except asyncio.QueueFull:
                pass

    def _update_job(self, job_id: str, **changes: Any) -> JobRecord | None:
        rec = self._jobs.get(job_id)
        if rec is None:
            return None
        for key, value in changes.items():
            setattr(rec, key, value)
        rec.updated_at = _utc_now_iso()
        self._broadcast(rec)
        return rec

    def add_subscriber(self) -> asyncio.Queue[JobRecord]:
        q: asyncio.Queue[JobRecord] = asyncio.Queue(maxsize=128)
        self._subscribers.add(q)
        return q

    def remove_subscriber(self, q: asyncio.Queue[JobRecord]) -> None:
        self._subscribers.discard(q)

    async def subscribe(self) -> AsyncIterator[JobRecord]:
        """Yield live `JobRecord` updates for SSE streaming."""
        q = self.add_subscriber()
        try:
            while True:
                rec = await q.get()
                yield rec
        finally:
            self.remove_subscriber(q)

    def list_jobs(self) -> list[JobRecord]:
        """Return recent jobs newest-first."""
        return [rec.model_copy(deep=True) for rec in reversed(list(self._jobs.values()))]

    def get_job(self, job_id: str) -> JobRecord | None:
        rec = self._jobs.get(job_id)
        return rec.model_copy(deep=True) if rec is not None else None

    def enqueue(
        self,
        *,
        kind: JobKind,
        file_path: Path,
        file_name: str,
        books_dir: Path,
        notes_dir: Path,
        project_root: Path,
        subject: str = "未分类",
        course: str = "",
        source_kind: str = "auto",
        template_profile: TemplateProfile | None = None,
        title: str | None = None,
        target_slug: str = "",
        target_chapter_id: str = "ch01",
        ocr_mode: Literal["auto", "always", "off"] = "auto",
        render_pages: bool = True,
        chunk_pages: int = 15,
        auto_generate: bool = False,
        cli_agent: str = "auto",
        cli_model: str = "",
        smart_merge: bool | None = None,
        cleanup_dir: Path | None = None,
        cleanup_source: bool | None = None,
        import_mode: ImportMode = "upload",
    ) -> JobRecord:
        """Enqueue a new background ingest, smart-ingest, or append-merge job and wake the worker."""
        now = _utc_now_iso()
        job_id = uuid.uuid4().hex[:12]
        resolved_smart_merge = (
            bool(smart_merge) if smart_merge is not None else (kind == "smart_ingest")
        )
        resolved_import_mode: ImportMode = "symlink" if import_mode == "symlink" else "upload"
        resolved_cleanup_source = (
            False
            if resolved_import_mode == "symlink"
            else (True if cleanup_source is None else bool(cleanup_source))
        )
        record = JobRecord(
            job_id=job_id,
            kind=kind,
            import_mode=resolved_import_mode,
            status="queued",
            file_name=file_name,
            subject=(subject or "").strip() or "未分类",
            course=(course or "").strip(),
            source_kind=(source_kind or "auto").strip() or "auto",
            target_slug=target_slug,
            target_chapter_id=(target_chapter_id or "ch01").strip() or "ch01",
            smart_merge=resolved_smart_merge,
            resolution="pending",
            matched_title="",
            match_reason="",
            auto_generate=bool(auto_generate),
            cli_agent=(cli_agent or "auto").strip() or "auto",
            cli_model=(cli_model or "").strip(),
            progress_current=0,
            progress_total=0,
            stage_label="排队等待中",
            book_slug=target_slug if kind == "append_merge" else "",
            supplement_id="",
            error="",
            created_at=now,
            updated_at=now,
        )
        self._jobs[job_id] = record
        self._payloads[job_id] = _JobPayload(
            staged_path=Path(file_path),
            cleanup_dir=cleanup_dir,
            books_dir=Path(books_dir),
            notes_dir=Path(notes_dir),
            project_root=Path(project_root),
            title=title,
            template_profile=template_profile,
            ocr_mode=ocr_mode,
            render_pages=render_pages,
            chunk_pages=max(1, chunk_pages),
            cleanup_source=resolved_cleanup_source,
            import_mode=resolved_import_mode,
        )
        self._trim_history()
        self._broadcast(record)

        loop = self._ensure_loop_bound()
        if loop is not None and self._queue is not None:
            self._queue.put_nowait(job_id)

        return record.model_copy(deep=True)

    async def cancel(self, job_id: str) -> bool:
        """Cancel a queued job or terminate an active CLI process for a generating job."""
        rec = self._jobs.get(job_id)
        if rec is None:
            return False
        if rec.status in ("completed", "failed", "cancelled"):
            return False

        self._cancelled_ids.add(job_id)
        prev_status = rec.status

        if prev_status == "queued":
            payload = self._payloads.pop(job_id, None)
            if payload is not None:
                _cleanup_staging(payload)
            self._update_job(job_id, status="cancelled", stage_label="已取消")
            return True

        if prev_status == "generating":
            slug = rec.book_slug or rec.target_slug
            ch_id = rec.target_chapter_id or "ch01"
            if slug:
                await self._registry.cancel(slug, ch_id)
            self._update_job(job_id, status="cancelled", stage_label="已取消生成")
            return True

        # Currently in parsing thread; mark cancelled so post-parse steps abort immediately
        self._update_job(job_id, status="cancelled", stage_label="已取消")
        return True

    async def shutdown(self) -> None:
        """Gracefully stop the background worker and clean up staged files on server shutdown."""
        self._stopping = True
        if self._queue is not None:
            try:
                self._queue.put_nowait(None)
            except Exception:
                pass

        task = self._worker_task
        self._worker_task = None
        if task is not None and not task.done():
            task.cancel()
            try:
                await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), timeout=3.0)
            except asyncio.TimeoutError:
                pass

        # Clean up any unconsumed staged temp files
        for jid, payload in list(self._payloads.items()):
            _cleanup_staging(payload)
            self._payloads.pop(jid, None)
            rec = self._jobs.get(jid)
            if rec is not None and rec.status in ("queued", "parsing", "generating"):
                rec.status = "cancelled"
                rec.stage_label = "服务关闭，任务已取消"
                rec.updated_at = _utc_now_iso()

        self._queue = None
        self._loop = None

    async def _worker_loop(self) -> None:
        assert self._queue is not None
        while not self._stopping:
            try:
                job_id = await self._queue.get()
            except asyncio.CancelledError:
                return

            if job_id is None:
                return

            try:
                await self._execute_job(job_id)
            except asyncio.CancelledError:
                return
            except Exception as exc:  # pragma: no cover - defensive guard
                logger.exception("Unhandled error in background job %s", job_id)
                if job_id in self._jobs and job_id not in self._cancelled_ids:
                    self._update_job(
                        job_id,
                        status="failed",
                        stage_label="任务执行异常",
                        error=str(exc),
                    )
            finally:
                try:
                    self._queue.task_done()
                except ValueError:
                    pass

    def _make_progress_cb(self, job_id: str) -> Any:
        loop = asyncio.get_running_loop()
        last_emit = {"ts": 0.0, "label": ""}

        def _progress_cb(cur: int, total: int, msg: str) -> None:
            rec = self._jobs.get(job_id)
            if job_id in self._cancelled_ids:
                # Abort the extraction thread at the next page boundary
                raise JobCancelledError(job_id)
            if rec is None:
                return
            now = time.monotonic()
            should_emit = (
                cur <= 1
                or (total > 0 and cur >= total)
                or (now - last_emit["ts"]) >= PROGRESS_THROTTLE_SECONDS
                or (msg != last_emit["label"] and "OCR" in msg)
            )
            if not should_emit:
                return
            last_emit["ts"] = now
            last_emit["label"] = msg

            def _apply() -> None:
                if job_id in self._cancelled_ids:
                    return
                current = self._jobs.get(job_id)
                if current is None or current.status in ("cancelled", "failed", "completed"):
                    return
                current.progress_current = cur
                current.progress_total = total
                current.stage_label = msg
                current.updated_at = _utc_now_iso()
                self._broadcast(current)

            try:
                loop.call_soon_threadsafe(_apply)
            except RuntimeError:
                pass

        return _progress_cb

    async def _refresh_mocs_after_write(
        self,
        books_dir: Path,
        notes_dir: Path,
        meta: BookMetadata,
        cfg: AppConfig,
    ) -> None:
        source_kind = get_source_kind(meta)

        def _sync() -> None:
            sync_book_assets_to_notes(books_dir, notes_dir, meta.slug, cfg=cfg)
            if is_obsidian_direct_active(cfg):
                refresh_obsidian_mocs(
                    books_dir,
                    notes_dir,
                    meta.slug,
                    cfg=cfg,
                    rebuild_book_moc=(source_kind == "textbook"),
                )
            elif source_kind == "textbook":
                build_moc(books_dir, notes_dir, meta.slug, cfg=cfg)

        await anyio.to_thread.run_sync(_sync)

    async def _run_auto_generation(
        self,
        *,
        job_id: str,
        effective_driver: str,
        meta: BookMetadata,
        chapter: ChapterMeta,
        payload: _JobPayload,
        cfg: AppConfig,
        instruction: str,
        custom_prompt: str | None = None,
        snapshot_reason: str | None = None,
        supplement_dump_text: str = "",
        cli_model: str = "",
    ) -> tuple[bool, str]:
        """Run automatic note generation or supplement merge via local CLI or configured LLM API."""
        active_notes_dir = resolve_book_notes_dir_from_meta(meta, payload.notes_dir, cfg=cfg)
        target_note_path = active_notes_dir / chapter.note_filename
        source_kind = get_source_kind(meta)

        # Capture pre-write snapshot if an existing note is about to be mutated
        existing_content = ""
        if target_note_path.is_file():
            try:
                existing_content = target_note_path.read_text(encoding="utf-8")
            except OSError:
                existing_content = ""
        if existing_content.strip():
            _create_pre_write_snapshot_safe(
                books_dir=payload.books_dir,
                slug=meta.slug,
                filename=chapter.note_filename,
                content=existing_content,
                reason=snapshot_reason or f"before_cli:{effective_driver}",
            )

        if effective_driver in LOCAL_CLI_IDS:
            chapter_dump_path = (
                payload.books_dir / meta.slug / "chapters" / f"{chapter.chapter_id}.md"
            )
            chapter_pages = f"P{chapter.start_page}–P{chapter.end_page}"
            page_image_paths = _collect_chapter_page_images(payload.books_dir, meta.slug, chapter)

            extra_dirs: list[Path] = [active_notes_dir]
            if cfg.obsidian_vault_path.strip():
                try:
                    v_root = Path(cfg.obsidian_vault_path).expanduser().resolve()
                    if v_root.is_dir():
                        extra_dirs.append(v_root)
                except OSError:
                    pass

            runner = (
                stream_cli_agent
                if stream_cli_agent is not _DEFAULT_STREAM_CLI_AGENT
                else cli_drivers.stream_cli_agent
            )

            cli_model_flag, display_model, display_model_label = await anyio.to_thread.run_sync(
                lambda: cli_drivers.resolve_driver_model_info(effective_driver, cfg, cli_model)
            )

            collected_text: list[str] = []
            note_updated_on_disk = False
            error_detail = ""

            async for evt in runner(
                cli_agent=effective_driver,
                project_root=payload.project_root,
                target_note_path=target_note_path,
                source_kind=source_kind,
                book_slug=meta.slug,
                book_title=meta.title,
                subject=meta.subject,
                course=meta.course,
                template_profile=meta.template_profile,
                chapter_id=chapter.chapter_id,
                chapter_title=chapter.title,
                chapter_pages=chapter_pages,
                chapter_dump_path=chapter_dump_path,
                page_image_paths=page_image_paths,
                instruction=instruction,
                selected_text="",
                session_id=None,
                extra_dirs=extra_dirs,
                registry=self._registry,
                books_dir=payload.books_dir,
                custom_prompt=custom_prompt,
                snapshot_reason=snapshot_reason,
                cli_model=cli_model_flag,
                display_model=display_model,
                display_model_label=display_model_label,
            ):
                if job_id in self._cancelled_ids:
                    return False, "已取消"
                if evt.event == "token":
                    delta = str(evt.data.get("delta") or "")
                    if delta:
                        collected_text.append(delta)
                elif evt.event == "file_changed":
                    note_updated_on_disk = True
                elif evt.event == "error":
                    error_detail = str(evt.data.get("detail") or "CLI 生成失败")
                elif evt.event == "done":
                    if evt.data.get("note_updated_on_disk"):
                        note_updated_on_disk = True

            if job_id in self._cancelled_ids:
                return False, "已取消"
            if error_detail:
                return False, error_detail

            # If CLI streamed a ```canvas``` block instead of writing directly, persist it cleanly.
            if not note_updated_on_disk:
                canvas_md = extract_canvas_markdown("".join(collected_text))
                if canvas_md:
                    await anyio.to_thread.run_sync(
                        lambda: save_note(
                            payload.notes_dir,
                            meta.slug,
                            chapter.note_filename,
                            canvas_md,
                            books_dir=payload.books_dir,
                            cfg=cfg,
                            preserve_existing=bool(existing_content.strip()),
                        )
                    )

            await self._refresh_mocs_after_write(payload.books_dir, payload.notes_dir, meta, cfg)
            return True, ""

        if effective_driver == "llm_api":
            if not bool(public_config_view(cfg)["llm_configured"]):
                return False, "未配置外部 LLM / Ollama API"

            try:
                source_text = get_chapter_markdown_dump(
                    payload.books_dir, meta.slug, chapter.chapter_id
                )
            except FileNotFoundError:
                ch_content = get_chapter_content(payload.books_dir, meta.slug, chapter.chapter_id)
                source_text = "\n\n".join(
                    f"## Page {p.page}\n{p.combined_text}" for p in ch_content.pages
                )

            if supplement_dump_text.strip():
                source_text = f"{source_text}\n\n---\n\n## 新增补充资料\n{supplement_dump_text}"

            current_note = read_note(
                payload.notes_dir,
                meta.slug,
                chapter.note_filename,
                books_dir=payload.books_dir,
                cfg=cfg,
            ).content
            chapter_pages = f"P{chapter.start_page}–P{chapter.end_page}"

            chunks: list[str] = []
            async for delta in stream_review_chat(
                cfg=cfg,
                book_title=meta.title,
                chapter_title=chapter.title,
                chapter_pages=chapter_pages,
                source_text=source_text,
                current_note=current_note,
                history=[],
                user_message=instruction,
                selected_text="",
                subject=meta.subject,
                course=meta.course,
                template_profile=meta.template_profile,
            ):
                if job_id in self._cancelled_ids:
                    return False, "已取消"
                chunks.append(delta)

            full_text = "".join(chunks).strip()
            canvas_md = extract_canvas_markdown(full_text) or full_text
            if canvas_md:
                await anyio.to_thread.run_sync(
                    lambda: save_note(
                        payload.notes_dir,
                        meta.slug,
                        chapter.note_filename,
                        canvas_md,
                        books_dir=payload.books_dir,
                        cfg=cfg,
                        preserve_existing=bool(existing_content.strip()),
                    )
                )
            await self._refresh_mocs_after_write(payload.books_dir, payload.notes_dir, meta, cfg)
            return True, ""

        return True, ""

    async def _execute_job(self, job_id: str) -> None:
        rec = self._jobs.get(job_id)
        payload = self._payloads.pop(job_id, None)
        if rec is None or payload is None:
            return

        try:
            if job_id in self._cancelled_ids or rec.status == "cancelled":
                return

            cfg = load_config(payload.project_root)
            progress_cb = self._make_progress_cb(job_id)

            should_smart_match = rec.kind == "smart_ingest" or (
                rec.kind == "ingest_new" and rec.smart_merge
            )
            effective_kind: Literal["ingest_new", "append_merge"] = (
                "append_merge" if rec.kind == "append_merge" else "ingest_new"
            )

            if should_smart_match:
                self._update_job(
                    job_id,
                    status="parsing",
                    stage_label="正在识别同主题已有笔记…",
                )
                decision = await anyio.to_thread.run_sync(
                    lambda: find_merge_target(
                        file_path=payload.staged_path,
                        subject=rec.subject,
                        course=rec.course,
                        books_dir=payload.books_dir,
                        notes_dir=payload.notes_dir,
                        cfg=cfg,
                        explicit_title=payload.title or "",
                    )
                )
                if job_id in self._cancelled_ids:
                    self._update_job(job_id, status="cancelled", stage_label="已取消")
                    return

                if decision.should_merge and decision.target_slug:
                    effective_kind = "append_merge"
                    self._update_job(
                        job_id,
                        resolution="auto_merged",
                        target_slug=decision.target_slug,
                        target_chapter_id=decision.target_chapter_id,
                        book_slug=decision.target_slug,
                        matched_title=decision.matched_title,
                        match_reason=decision.reason,
                        stage_label=f"识别到同主题笔记《{decision.matched_title}》，正在自动融合…",
                    )
                else:
                    effective_kind = "ingest_new"
                    self._update_job(
                        job_id,
                        resolution="created_new",
                        match_reason=decision.reason or "未发现同主题笔记，自动创建新笔记",
                    )

            if effective_kind == "ingest_new":
                ingest_updates: dict[str, Any] = {
                    "status": "parsing",
                    "stage_label": f"正在解析 {rec.file_name}…",
                }
                if rec.resolution == "pending":
                    ingest_updates["resolution"] = "created_new"
                self._update_job(job_id, **ingest_updates)
                raw_kind = rec.source_kind if rec.source_kind in ("auto", "slides", "single_chapter", "textbook") else "auto"
                resolved_source_kind: SourceKindOption = raw_kind  # type: ignore[assignment]

                def _run_extract() -> BookMetadata:
                    use_symlink = payload.import_mode == "symlink"
                    active_local_notes_dir = (
                        None if is_obsidian_direct_active(cfg) else payload.notes_dir
                    )
                    meta = extract_book(
                        pdf_path=payload.staged_path,
                        books_dir=payload.books_dir,
                        notes_dir=active_local_notes_dir,
                        book_title=payload.title,
                        subject=rec.subject,
                        course=rec.course,
                        template_profile=payload.template_profile,
                        ocr_mode=payload.ocr_mode,
                        render_pages=payload.render_pages,
                        render_dpi=cfg.render_dpi,
                        max_pages_per_chunk=payload.chunk_pages,
                        copy_source_pdf=not use_symlink,
                        link_source=use_symlink,
                        progress_cb=progress_cb,
                        source_kind=resolved_source_kind,
                        cfg=cfg,
                    )
                    sync_book_assets_to_notes(
                        payload.books_dir, payload.notes_dir, meta.slug, cfg=cfg
                    )
                    if is_obsidian_direct_active(cfg):
                        refresh_obsidian_mocs(
                            payload.books_dir,
                            payload.notes_dir,
                            meta.slug,
                            cfg=cfg,
                            rebuild_book_moc=(get_source_kind(meta) == "textbook"),
                        )
                    elif get_source_kind(meta) == "textbook":
                        build_moc(payload.books_dir, payload.notes_dir, meta.slug, cfg=cfg)
                    return meta

                books_before = _list_book_dirs(payload.books_dir)
                try:
                    meta = await anyio.to_thread.run_sync(_run_extract)
                except JobCancelledError:
                    await anyio.to_thread.run_sync(
                        lambda: _remove_unfinished_book_dirs(payload.books_dir, books_before)
                    )
                    raise
                if job_id in self._cancelled_ids:
                    self._update_job(job_id, status="cancelled", stage_label="已取消")
                    return

                self._update_job(
                    job_id,
                    book_slug=meta.slug,
                    subject=meta.subject,
                    course=meta.course,
                    source_kind=get_source_kind(meta),
                    progress_current=meta.page_count,
                    progress_total=meta.page_count,
                )

                if rec.auto_generate and meta.chapters:
                    effective_driver = cli_drivers.resolve_effective_cli(rec.cli_agent, cfg)
                    can_run_llm = effective_driver == "llm_api" and bool(
                        public_config_view(cfg)["llm_configured"]
                    )
                    if effective_driver in LOCAL_CLI_IDS or can_run_llm:
                        target_ch = meta.chapters[0]
                        effective_cli_model = (
                            rec.cli_model.strip()
                            or str(cfg.cli_models.get(effective_driver, "") or "").strip()
                        )
                        self._update_job(
                            job_id,
                            status="generating",
                            cli_agent=effective_driver,
                            cli_model=effective_cli_model,
                            target_chapter_id=target_ch.chapter_id,
                            stage_label=f"调用 {effective_driver} 生成初稿…",
                        )
                        instruction = (
                            "融合本节 PPT 生成完整结构化复习笔记，并直接写入目标 Obsidian 笔记文件。"
                            if get_source_kind(meta) == "slides"
                            else "生成本章完整结构化复习笔记，并直接写入目标 Obsidian 笔记文件。"
                        )
                        ok, err = await self._run_auto_generation(
                            job_id=job_id,
                            effective_driver=effective_driver,
                            meta=meta,
                            chapter=target_ch,
                            payload=payload,
                            cfg=cfg,
                            instruction=instruction,
                            snapshot_reason=f"before_cli:{effective_driver}",
                            cli_model=effective_cli_model,
                        )
                        if job_id in self._cancelled_ids:
                            self._update_job(job_id, status="cancelled", stage_label="已取消生成")
                            return
                        if not ok:
                            self._update_job(
                                job_id,
                                status="failed",
                                stage_label="自动生成失败",
                                error=err,
                            )
                            return

                        self._update_job(
                            job_id,
                            status="completed",
                            stage_label="解析并生成初稿完成",
                        )
                        return

                self._update_job(
                    job_id,
                    status="completed",
                    stage_label="解析完成",
                )
                return

            if effective_kind == "append_merge":
                if rec.resolution != "auto_merged":
                    self._update_job(
                        job_id,
                        status="parsing",
                        stage_label=f"正在解析补充资料 {rec.file_name}…",
                    )

                def _run_append() -> tuple[BookMetadata, Any]:
                    from ai_learning.pdf_pipeline.append import append_material_to_book

                    use_symlink = payload.import_mode == "symlink"
                    active_local_notes_dir = (
                        None if is_obsidian_direct_active(cfg) else payload.notes_dir
                    )
                    meta_out, sup_out = append_material_to_book(
                        file_path=payload.staged_path,
                        books_dir=payload.books_dir,
                        notes_dir=active_local_notes_dir,
                        slug=rec.target_slug,
                        target_chapter_id=rec.target_chapter_id,
                        title=payload.title,
                        ocr_mode=payload.ocr_mode,
                        render_pages=payload.render_pages,
                        render_dpi=cfg.render_dpi,
                        copy_source_pdf=not use_symlink,
                        link_source=use_symlink,
                        progress_cb=progress_cb,
                        cfg=cfg,
                    )
                    sync_book_assets_to_notes(
                        payload.books_dir, payload.notes_dir, meta_out.slug, cfg=cfg
                    )
                    return meta_out, sup_out

                meta, supplement = await anyio.to_thread.run_sync(_run_append)
                if job_id in self._cancelled_ids:
                    self._update_job(job_id, status="cancelled", stage_label="已取消")
                    return

                self._update_job(
                    job_id,
                    book_slug=meta.slug,
                    subject=meta.subject,
                    course=meta.course,
                    source_kind=supplement.source_kind,
                    target_chapter_id=supplement.target_chapter_id,
                    supplement_id=supplement.supplement_id,
                    progress_current=supplement.page_count,
                    progress_total=supplement.page_count,
                )

                if rec.auto_generate and meta.chapters:
                    effective_driver = cli_drivers.resolve_effective_cli(rec.cli_agent, cfg)
                    can_run_llm = effective_driver == "llm_api" and bool(
                        public_config_view(cfg)["llm_configured"]
                    )
                    if effective_driver in LOCAL_CLI_IDS or can_run_llm:
                        target_ch = next(
                            (
                                ch
                                for ch in meta.chapters
                                if ch.chapter_id == supplement.target_chapter_id
                            ),
                            meta.chapters[0],
                        )
                        active_notes_dir = resolve_book_notes_dir_from_meta(
                            meta, payload.notes_dir, cfg=cfg
                        )
                        target_note_path = active_notes_dir / target_ch.note_filename
                        existing_note = (
                            target_note_path.read_text(encoding="utf-8")
                            if target_note_path.is_file()
                            else ""
                        )
                        sup_dump_path = payload.books_dir / meta.slug / supplement.dump_rel
                        sup_dump_text = (
                            sup_dump_path.read_text(encoding="utf-8")
                            if sup_dump_path.is_file()
                            else ""
                        )
                        merge_prompt = _build_default_merge_prompt(
                            book=meta,
                            chapter=target_ch,
                            supplement=supplement,
                            target_note_path=target_note_path,
                            existing_note=existing_note,
                            books_dir=payload.books_dir,
                            supplement_markdown=sup_dump_text,
                        )

                        effective_cli_model = (
                            rec.cli_model.strip()
                            or str(cfg.cli_models.get(effective_driver, "") or "").strip()
                        )
                        self._update_job(
                            job_id,
                            status="generating",
                            cli_agent=effective_driver,
                            cli_model=effective_cli_model,
                            target_chapter_id=target_ch.chapter_id,
                            stage_label=f"调用 {effective_driver} 融合补充资料…",
                        )
                        ok, err = await self._run_auto_generation(
                            job_id=job_id,
                            effective_driver=effective_driver,
                            meta=meta,
                            chapter=target_ch,
                            payload=payload,
                            cfg=cfg,
                            instruction=f"请将补充资料 `{rec.file_name}` 的重点与例题无损融合进现有笔记。",
                            custom_prompt=merge_prompt,
                            snapshot_reason=f"before_merge:{rec.file_name}",
                            supplement_dump_text=sup_dump_text,
                            cli_model=effective_cli_model,
                        )
                        if job_id in self._cancelled_ids:
                            self._update_job(job_id, status="cancelled", stage_label="已取消生成")
                            return
                        if not ok:
                            self._update_job(
                                job_id,
                                status="failed",
                                stage_label="补充融合失败",
                                error=err,
                            )
                            return

                        self._update_job(
                            job_id,
                            status="completed",
                            stage_label=(
                                f"已自动融合更新《{rec.matched_title}》"
                                if rec.resolution == "auto_merged" and rec.matched_title
                                else "补充解析并融合完成"
                            ),
                        )
                        return

                self._update_job(
                    job_id,
                    status="completed",
                    stage_label=(
                        f"已自动归并至《{rec.matched_title}》"
                        if rec.resolution == "auto_merged" and rec.matched_title
                        else "补充资料解析完成"
                    ),
                )
        except JobCancelledError:
            logger.info("Job %s (%s) aborted after cancellation", job_id, rec.file_name)
            self._update_job(job_id, status="cancelled", stage_label="已取消")
        except Exception as exc:
            logger.exception("Job %s (%s) failed", job_id, rec.file_name)
            if job_id not in self._cancelled_ids:
                self._update_job(
                    job_id,
                    status="failed",
                    stage_label="处理失败",
                    error=str(exc),
                )
        finally:
            _cleanup_staging(payload)


job_manager = AsyncJobManager()
