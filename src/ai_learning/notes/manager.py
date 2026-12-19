"""Read/write review notes (Obsidian-first or local), chapter metadata, assets, and CLI/chat sessions."""

from __future__ import annotations

import json
import re
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, Field, TypeAdapter

from ai_learning.config import AppConfig
from ai_learning.teaching import NOTE_WRITING_RULE
from ai_learning.pdf_pipeline.extractor import (
    BookMetadata,
    ChapterContent,
    ChapterMeta,
    PageContent,
    SupplementSource,
    TemplateProfile,
    create_symlink_or_copy,
    infer_template_profile,
    sanitize_filename,
)

SOURCE_KIND_LABELS: dict[str, str] = {
    "slides": "单章 PPT 课件",
    "single_chapter": "单章讲义 PDF",
    "textbook": "整本教材",
}


class ChapterNoteStatus(BaseModel):
    chapter_id: str
    index: int
    title: str
    start_page: int
    end_page: int
    note_filename: str
    has_note: bool
    note_updated_at: str | None = None
    note_char_count: int = 0
    scanned_pages: list[int] = Field(default_factory=list)
    formula_heavy_pages: list[int] = Field(default_factory=list)
    figures: list[str] = Field(default_factory=list)
    page_images: list[str] = Field(default_factory=list)
    char_count: int = 0


class BookSummary(BaseModel):
    slug: str
    title: str
    author: str = ""
    subject: str = "未分类"
    course: str = ""
    template_profile: TemplateProfile = "stem_math"
    source_kind: str = "textbook"
    source_pdf: str = ""
    source_is_symlink: bool = False
    obsidian_rel_dir: str = ""
    file_name: str
    page_count: int
    ocr_mode: str
    ocr_pages_count: int
    formula_pages_count: int
    has_toc: bool
    has_moc: bool
    notes_completed: int
    chapters_total: int
    updated_at: str
    chapters: list[ChapterNoteStatus] = Field(default_factory=list)
    supplements: list[SupplementSource] = Field(default_factory=list)


class NoteDocument(BaseModel):
    book_slug: str
    filename: str
    path: str
    exists: bool
    content: str
    frontmatter: dict[str, Any] = Field(default_factory=dict)
    updated_at: str | None = None


FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n?", re.DOTALL)


def get_source_kind(meta: BookMetadata) -> str:
    """Safely read `source_kind` from `BookMetadata` (defaulting to `'textbook'`)."""
    raw = getattr(meta, "source_kind", "textbook") or "textbook"
    return str(raw) if raw in ("textbook", "slides", "single_chapter") else "textbook"


def is_obsidian_direct_active(cfg: AppConfig | None) -> bool:
    """Return True when `cfg` is configured for Obsidian direct mode and the vault exists."""
    if cfg is None or cfg.storage_mode != "obsidian_direct":
        return False
    vault_str = cfg.obsidian_vault_path.strip()
    if not vault_str:
        return False
    vault = Path(vault_str).expanduser()
    try:
        return vault.exists() and vault.is_dir()
    except OSError:
        return False


def _obsidian_shelf_root(cfg: AppConfig) -> Path:
    vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
    clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
    return vault / clean_subdir if clean_subdir else vault


def _compute_obsidian_rel_dir(meta: BookMetadata, cfg: AppConfig | None = None) -> str:
    """Compute the clean POSIX relative target directory inside an Obsidian vault."""
    subdir_clean = (cfg.obsidian_subdir if cfg is not None else "AI复习笔记").strip().strip("/\\")
    subject_folder = sanitize_filename((meta.subject or "").strip() or "未分类", fallback="未分类")
    course_clean = (meta.course or "").strip()
    course_folder = sanitize_filename(course_clean, fallback=course_clean) if course_clean else ""

    parts: list[str] = []
    if subdir_clean:
        parts.append(subdir_clean)
    parts.append(subject_folder)
    if course_folder:
        parts.append(course_folder)
    if get_source_kind(meta) == "textbook":
        parts.append(meta.slug)
    return "/".join(parts)


def resolve_obsidian_target_dir_from_meta(
    meta: BookMetadata,
    cfg: AppConfig | None,
) -> Path | None:
    """Resolve the book's stratified target dir inside the configured Obsidian vault, if the vault exists."""
    if cfg is None:
        return None
    vault_str = (cfg.obsidian_vault_path or "").strip()
    if not vault_str:
        return None
    try:
        vault = Path(vault_str).expanduser().resolve()
        if not vault.exists() or not vault.is_dir():
            return None
    except OSError:
        return None
    rel_dir = _compute_obsidian_rel_dir(meta, cfg=cfg)
    return (vault / rel_dir) if rel_dir else vault


def resolve_book_notes_dir_from_meta(
    meta: BookMetadata,
    notes_dir: Path,
    cfg: AppConfig | None = None,
) -> Path:
    """Resolve the active notes directory for a book from its loaded `BookMetadata`."""
    if is_obsidian_direct_active(cfg):
        assert cfg is not None
        shelf_root = _obsidian_shelf_root(cfg)
        subject_folder = sanitize_filename((meta.subject or "").strip() or "未分类", fallback="未分类")
        subject_dir = shelf_root / subject_folder
        course_clean = (meta.course or "").strip()
        base_dir = (
            subject_dir / sanitize_filename(course_clean, fallback=course_clean)
            if course_clean
            else subject_dir
        )
        if get_source_kind(meta) in ("slides", "single_chapter"):
            return base_dir
        return base_dir / meta.slug
    return notes_dir / meta.slug


def resolve_book_notes_dir(
    books_dir: Path,
    notes_dir: Path,
    slug: str,
    cfg: AppConfig | None = None,
) -> Path:
    """Resolve the stratified notes directory for `slug` (Obsidian direct or local workspace)."""
    if is_obsidian_direct_active(cfg):
        try:
            meta = get_book_meta(books_dir, slug)
        except FileNotFoundError:
            return notes_dir / slug
        return resolve_book_notes_dir_from_meta(meta, notes_dir, cfg=cfg)
    return notes_dir / slug


def resolve_obsidian_relative_path(
    books_dir: Path,
    slug: str,
    filename: str,
    cfg: AppConfig,
) -> str | None:
    """Return a clean POSIX path relative to `cfg.obsidian_vault_path` (for `obsidian open path=...`)."""
    vault_str = cfg.obsidian_vault_path.strip()
    if not vault_str:
        return None
    try:
        vault = Path(vault_str).expanduser().resolve()
        if not vault.exists() or not vault.is_dir():
            return None
    except OSError:
        return None

    try:
        meta = get_book_meta(books_dir, slug)
    except FileNotFoundError:
        return None

    rel_dir = _compute_obsidian_rel_dir(meta, cfg=cfg)
    safe_name = Path(filename).name if filename.strip() else ""
    if safe_name:
        target = (vault / rel_dir / safe_name).resolve() if rel_dir else (vault / safe_name).resolve()
    else:
        target = (vault / rel_dir).resolve() if rel_dir else vault

    try:
        return target.relative_to(vault).as_posix()
    except ValueError:
        return None


def _normalize_yaml_value(value: Any) -> Any:
    """Convert YAML-parsed date/datetime/nested values into JSON-serializable primitives."""
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(k): _normalize_yaml_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_normalize_yaml_value(v) for v in value]
    return value


def parse_frontmatter(markdown: str) -> tuple[dict[str, Any], str]:
    """Extract YAML frontmatter dictionary and body text from Markdown."""
    match = FRONTMATTER_RE.match(markdown)
    if not match:
        return {}, markdown
    raw_yaml = match.group(1)
    body = markdown[match.end() :]
    try:
        parsed = yaml.safe_load(raw_yaml)
        if not isinstance(parsed, dict):
            return {}, body
        return _normalize_yaml_value(parsed), body
    except yaml.YAMLError:
        return {}, markdown


def get_book_meta(books_dir: Path, slug: str) -> BookMetadata:
    """Load `meta.json` for a parsed book."""
    meta_path = books_dir / slug / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"Book '{slug}' not found at {meta_path}")
    return BookMetadata.model_validate_json(meta_path.read_text(encoding="utf-8"))


def update_book_taxonomy(
    books_dir: Path,
    slug: str,
    title: str | None = None,
    subject: str | None = None,
    course: str | None = None,
    template_profile: TemplateProfile | None = None,
) -> BookMetadata:
    """Update a book's title, concrete subject, optional course/sub-topic, or template profile in `meta.json`."""
    meta = get_book_meta(books_dir, slug)
    subject_changed = False

    if title is not None and title.strip():
        meta.title = title.strip()
    if subject is not None:
        new_subject = subject.strip() or "未分类"
        if new_subject != meta.subject:
            subject_changed = True
        meta.subject = new_subject
    if course is not None:
        meta.course = course.strip()

    if template_profile is not None:
        meta.template_profile = template_profile
    elif subject_changed:
        meta.template_profile = infer_template_profile(meta.subject, meta.course, meta.title)

    meta.updated_at = datetime.now(timezone.utc).isoformat()
    meta_path = books_dir / slug / "meta.json"
    meta_path.write_text(meta.model_dump_json(indent=2), encoding="utf-8")
    return meta


def get_chapter_content(books_dir: Path, slug: str, chapter_id: str) -> ChapterContent:
    """Load full extracted chapter JSON (text, OCR, figures, page PNGs)."""
    ch_path = books_dir / slug / "chapters" / f"{chapter_id}.json"
    if not ch_path.exists():
        raise FileNotFoundError(f"Chapter '{chapter_id}' not found for book '{slug}'")
    return ChapterContent.model_validate_json(ch_path.read_text(encoding="utf-8"))


def get_chapter_markdown_dump(books_dir: Path, slug: str, chapter_id: str) -> str:
    """Read the agent-friendly markdown dump of a chapter."""
    md_path = books_dir / slug / "chapters" / f"{chapter_id}.md"
    if not md_path.exists():
        raise FileNotFoundError(f"Chapter markdown dump not found: {md_path}")
    return md_path.read_text(encoding="utf-8")


_VALID_SUPPLEMENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_PAGE_LIST_ADAPTER = TypeAdapter(list[PageContent])


def _resolve_supplement_rel(
    books_dir: Path,
    slug: str,
    supplement_id: str,
    attr: str,
    default_filename: str,
) -> Path:
    clean_id = (supplement_id or "").strip()
    if not clean_id or not _VALID_SUPPLEMENT_ID_RE.fullmatch(clean_id):
        raise FileNotFoundError(f"Invalid supplement id: {supplement_id!r}")

    book_dir = books_dir / slug
    try:
        meta = get_book_meta(books_dir, slug)
        for sup in meta.supplements:
            if sup.supplement_id == clean_id:
                rel = str(getattr(sup, attr, "") or "").strip()
                if rel:
                    candidate = (book_dir / rel).resolve()
                    if candidate.is_relative_to(book_dir.resolve()):
                        return candidate
    except FileNotFoundError:
        pass

    return book_dir / "supplements" / clean_id / default_filename


def get_supplement_pages(
    books_dir: Path,
    slug: str,
    supplement_id: str,
) -> list[PageContent]:
    """Load extracted `list[PageContent]` JSON for an appended supplement."""
    json_path = _resolve_supplement_rel(
        books_dir=books_dir,
        slug=slug,
        supplement_id=supplement_id,
        attr="json_rel",
        default_filename="content.json",
    )
    if not json_path.exists() or not json_path.is_file():
        raise FileNotFoundError(
            f"Supplement '{supplement_id}' pages JSON not found for book '{slug}' at {json_path}"
        )
    return _PAGE_LIST_ADAPTER.validate_json(json_path.read_text(encoding="utf-8"))


def get_supplement_markdown_dump(
    books_dir: Path,
    slug: str,
    supplement_id: str,
) -> str:
    """Read the agent-friendly Markdown dump of an appended supplement."""
    md_path = _resolve_supplement_rel(
        books_dir=books_dir,
        slug=slug,
        supplement_id=supplement_id,
        attr="dump_rel",
        default_filename="content.md",
    )
    if not md_path.exists() or not md_path.is_file():
        raise FileNotFoundError(
            f"Supplement '{supplement_id}' markdown dump not found for book '{slug}' at {md_path}"
        )
    return md_path.read_text(encoding="utf-8")


def sync_book_assets_to_notes(
    books_dir: Path,
    notes_dir: Path,
    slug: str,
    cfg: AppConfig | None = None,
) -> int:
    """Symlink (or copy as fallback) extracted figures from `data/books/<slug>/assets` into active notes `assets/`."""
    src_assets = books_dir / slug / "assets"
    if not src_assets.exists():
        return 0
    asset_files = [item for item in src_assets.iterdir() if item.is_file()]
    if not asset_files:
        return 0
    book_notes_dir = resolve_book_notes_dir(books_dir, notes_dir, slug, cfg=cfg)
    dst_assets = book_notes_dir / "assets"
    dst_assets.mkdir(parents=True, exist_ok=True)
    synced = 0
    for item in asset_files:
        target = dst_assets / item.name
        try:
            resolved_item = item.resolve()
            if target.is_symlink() and target.resolve(strict=True) == resolved_item:
                continue
            if not target.is_symlink() and target.exists() and target.resolve() == resolved_item:
                continue
        except OSError:
            pass
        create_symlink_or_copy(item, target)
        synced += 1
    return synced


def list_books(
    books_dir: Path,
    notes_dir: Path,
    cfg: AppConfig | None = None,
) -> list[BookSummary]:
    """List all parsed books/slides together with chapter note completion stats."""
    if not books_dir.exists():
        return []

    summaries: list[BookSummary] = []
    for book_dir in sorted(books_dir.iterdir()):
        meta_path = book_dir / "meta.json"
        if not book_dir.is_dir() or not meta_path.exists():
            continue
        try:
            meta = BookMetadata.model_validate_json(meta_path.read_text(encoding="utf-8"))
        except Exception:
            continue

        source_kind = get_source_kind(meta)
        book_notes_dir = resolve_book_notes_dir_from_meta(meta, notes_dir, cfg=cfg)
        chapter_statuses: list[ChapterNoteStatus] = []
        completed = 0

        for ch in meta.chapters:
            note_path = book_notes_dir / ch.note_filename
            has_note = note_path.exists() and note_path.stat().st_size > 0
            note_updated = None
            note_chars = 0
            if has_note:
                completed += 1
                st = note_path.stat()
                note_updated = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat()
                note_chars = len(note_path.read_text(encoding="utf-8"))

            chapter_statuses.append(
                ChapterNoteStatus(
                    chapter_id=ch.chapter_id,
                    index=ch.index,
                    title=ch.title,
                    start_page=ch.start_page,
                    end_page=ch.end_page,
                    note_filename=ch.note_filename,
                    has_note=has_note,
                    note_updated_at=note_updated,
                    note_char_count=note_chars,
                    scanned_pages=ch.scanned_pages,
                    formula_heavy_pages=ch.formula_heavy_pages,
                    figures=ch.figures,
                    page_images=ch.page_images,
                    char_count=ch.char_count,
                )
            )

        has_moc = (
            (book_notes_dir / "00-总览-MOC.md").exists()
            if source_kind == "textbook"
            else False
        )
        summaries.append(
            BookSummary(
                slug=meta.slug,
                title=meta.title,
                author=meta.author,
                subject=meta.subject,
                course=meta.course,
                template_profile=meta.template_profile,
                source_kind=source_kind,
                source_pdf=meta.source_pdf,
                source_is_symlink=meta.source_is_symlink,
                obsidian_rel_dir=_compute_obsidian_rel_dir(meta, cfg=cfg),
                file_name=meta.file_name,
                page_count=meta.page_count,
                ocr_mode=meta.ocr_mode,
                ocr_pages_count=len(meta.ocr_pages),
                formula_pages_count=len(meta.formula_heavy_pages),
                has_toc=meta.has_toc,
                has_moc=has_moc,
                notes_completed=completed,
                chapters_total=len(meta.chapters),
                updated_at=meta.updated_at,
                chapters=chapter_statuses,
                supplements=meta.supplements,
            )
        )

    summaries.sort(key=lambda b: b.updated_at, reverse=True)
    return summaries


def read_note(
    notes_dir: Path,
    slug: str,
    filename: str,
    books_dir: Path | None = None,
    cfg: AppConfig | None = None,
) -> NoteDocument:
    """Read a Markdown note for a book (from Obsidian direct target when `cfg` is active)."""
    safe_name = Path(filename).name
    if books_dir is not None and cfg is not None:
        book_notes_dir = resolve_book_notes_dir(books_dir, notes_dir, slug, cfg=cfg)
    else:
        book_notes_dir = notes_dir / slug

    note_path = book_notes_dir / safe_name
    if not note_path.exists():
        return NoteDocument(
            book_slug=slug,
            filename=safe_name,
            path=str(note_path),
            exists=False,
            content="",
        )
    content = note_path.read_text(encoding="utf-8")
    fm, _ = parse_frontmatter(content)
    updated_at = datetime.fromtimestamp(note_path.stat().st_mtime, tz=timezone.utc).isoformat()
    return NoteDocument(
        book_slug=slug,
        filename=safe_name,
        path=str(note_path),
        exists=True,
        content=content,
        frontmatter=fm,
        updated_at=updated_at,
    )


def save_note(
    notes_dir: Path,
    slug: str,
    filename: str,
    content: str,
    books_dir: Path | None = None,
    cfg: AppConfig | None = None,
    preserve_existing: bool = False,
    snapshot_reason: str | None = None,
) -> NoteDocument:
    """Write a Markdown note to the resolved target dir, mirror assets, and refresh MOCs in direct mode."""
    safe_name = Path(filename).name
    if not safe_name.endswith(".md"):
        safe_name += ".md"

    direct_mode = bool(books_dir is not None and is_obsidian_direct_active(cfg))
    if direct_mode and books_dir is not None:
        book_notes_dir = resolve_book_notes_dir(books_dir, notes_dir, slug, cfg=cfg)
    else:
        book_notes_dir = notes_dir / slug
    book_notes_dir.mkdir(parents=True, exist_ok=True)

    if books_dir is not None:
        sync_book_assets_to_notes(books_dir, notes_dir, slug, cfg=cfg)

    note_path = book_notes_dir / safe_name
    normalized = content.rstrip() + "\n"

    existing_md = note_path.read_text(encoding="utf-8") if note_path.exists() else ""

    if snapshot_reason and books_dir is not None and existing_md.strip():
        from ai_learning.notes.snapshots import create_note_snapshot

        create_note_snapshot(
            books_dir=books_dir,
            slug=slug,
            filename=safe_name,
            content=existing_md,
            reason=snapshot_reason,
        )

    if preserve_existing and existing_md and safe_name != "00-总览-MOC.md":
        from ai_learning.notes.obsidian import merge_with_existing_vault_note

        normalized, _ = merge_with_existing_vault_note(normalized, existing_md)

    note_path.write_text(normalized, encoding="utf-8")

    if direct_mode and books_dir is not None and cfg is not None:
        from ai_learning.notes.obsidian import refresh_obsidian_mocs

        try:
            refresh_obsidian_mocs(
                books_dir=books_dir,
                notes_dir=notes_dir,
                slug=slug,
                cfg=cfg,
                rebuild_book_moc=(safe_name != "00-总览-MOC.md"),
            )
        except FileNotFoundError:
            pass

    return read_note(notes_dir, slug, safe_name, books_dir=books_dir, cfg=cfg)


def list_book_notes(
    notes_dir: Path,
    slug: str,
    books_dir: Path | None = None,
    cfg: AppConfig | None = None,
) -> list[dict[str, Any]]:
    """Return metadata for Markdown files belonging to `slug` (scoped safely for slides/single_chapter)."""
    if books_dir is not None and cfg is not None:
        book_notes_dir = resolve_book_notes_dir(books_dir, notes_dir, slug, cfg=cfg)
    else:
        book_notes_dir = notes_dir / slug

    if not book_notes_dir.exists():
        return []

    allowed_names: set[str] | None = None
    if books_dir is not None:
        try:
            meta = get_book_meta(books_dir, slug)
            if get_source_kind(meta) in ("slides", "single_chapter"):
                allowed_names = {Path(ch.note_filename).name for ch in meta.chapters}
        except FileNotFoundError:
            pass

    result: list[dict[str, Any]] = []
    for path in sorted(book_notes_dir.glob("*.md")):
        if allowed_names is not None and path.name not in allowed_names:
            continue
        st = path.stat()
        result.append(
            {
                "filename": path.name,
                "size": st.st_size,
                "updated_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                "is_moc": path.name == "00-总览-MOC.md",
            }
        )
    return result


def load_chat_history(books_dir: Path, slug: str, chapter_id: str) -> list[dict[str, Any]]:
    """Load persisted ChatGPT-style conversation messages for a chapter."""
    chat_path = books_dir / slug / "chats" / f"{chapter_id}.json"
    if not chat_path.exists():
        return []
    try:
        data = json.loads(chat_path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def save_chat_history(
    books_dir: Path,
    slug: str,
    chapter_id: str,
    messages: list[dict[str, Any]],
) -> None:
    """Persist chat history for a chapter."""
    chats_dir = books_dir / slug / "chats"
    chats_dir.mkdir(parents=True, exist_ok=True)
    (chats_dir / f"{chapter_id}.json").write_text(
        json.dumps(messages, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def load_cli_sessions(books_dir: Path, slug: str, chapter_id: str) -> dict[str, str]:
    """Load persisted CLI driver session IDs (`{driver_id: session_id}`) for multi-turn resume."""
    sessions_path = books_dir / slug / "chats" / f"{chapter_id}.sessions.json"
    if not sessions_path.exists():
        return {}
    try:
        data = json.loads(sessions_path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return {}
        return {str(k): str(v) for k, v in data.items() if str(k).strip() and str(v).strip()}
    except (json.JSONDecodeError, OSError):
        return {}


def save_cli_sessions(
    books_dir: Path,
    slug: str,
    chapter_id: str,
    sessions: dict[str, str],
) -> None:
    """Persist CLI driver session IDs (`{driver_id: session_id}`) for a chapter."""
    chats_dir = books_dir / slug / "chats"
    chats_dir.mkdir(parents=True, exist_ok=True)
    cleaned = {str(k): str(v) for k, v in sessions.items() if str(k).strip() and str(v).strip()}
    (chats_dir / f"{chapter_id}.sessions.json").write_text(
        json.dumps(cleaned, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


# ---------------------------------------------------------------------------
# First-Class Obsidian Subject Directories, Standalone Notes & Subject Chat
# ---------------------------------------------------------------------------

GENERAL_SUBJECT_KEY = "__general__"


def _validate_single_segment_name(raw: str, label: str) -> str:
    cleaned = (raw or "").strip()
    if (
        not cleaned
        or cleaned in {".", ".."}
        or "/" in cleaned
        or "\\" in cleaned
        or "\x00" in cleaned
        or Path(cleaned).name != cleaned
    ):
        raise ValueError(f"Invalid {label}: {raw!r}")
    return cleaned


def _resolve_obsidian_subject_dir(cfg: AppConfig, subject: str) -> tuple[Path, str, str]:
    """Resolve `(subject_dir, folder_name, rel_dir)` inside the connected Obsidian vault."""
    vault_str = cfg.obsidian_vault_path.strip()
    if not vault_str:
        raise FileNotFoundError("尚未连接 Obsidian Vault 目录。")
    vault = Path(vault_str).expanduser().resolve()
    if not vault.exists() or not vault.is_dir():
        raise FileNotFoundError(f"Obsidian Vault 目录不存在：{vault}")

    raw_name = _validate_single_segment_name(subject, "subject")
    if raw_name == GENERAL_SUBJECT_KEY or raw_name.startswith(".") or raw_name.lower() == "assets":
        raise ValueError(f"Invalid subject directory name: {subject!r}")

    shelf_root = _obsidian_shelf_root(cfg)
    shelf_resolved = shelf_root.resolve()

    # Prefer an already-existing real vault folder name (e.g. with spaces); otherwise sanitize.
    direct_candidate = (shelf_resolved / raw_name).resolve()
    if direct_candidate.is_relative_to(shelf_resolved) and direct_candidate.is_dir():
        folder_name = raw_name
        subject_dir = direct_candidate
    else:
        folder_name = sanitize_filename(raw_name, fallback="")
        if (
            not folder_name
            or folder_name in {".", "..", GENERAL_SUBJECT_KEY}
            or folder_name.startswith(".")
            or folder_name.lower() == "assets"
        ):
            raise ValueError(f"Invalid subject directory name: {subject!r}")
        subject_dir = (shelf_resolved / folder_name).resolve()
        if not subject_dir.is_relative_to(shelf_resolved):
            raise ValueError(f"Invalid subject directory path: {subject!r}")

    clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
    rel_dir = f"{clean_subdir}/{folder_name}" if clean_subdir else folder_name
    return subject_dir, folder_name, rel_dir


def list_subject_directories(
    books_dir: Path,
    notes_dir: Path,
    cfg: AppConfig,
) -> list[dict[str, Any]]:
    """List all concrete subject directories cleanly sorted.

    Combines real directories under `<vault>/<subdir>/` AND subjects referenced by parsed
    `BookSummary` entries, skipping hidden directories and `assets`.
    """
    all_books = list_books(books_dir, notes_dir, cfg=cfg)
    books_by_subject: dict[str, list[BookSummary]] = {}
    subject_names: set[str] = set()

    shelf_root: Path | None = None
    clean_subdir = (cfg.obsidian_subdir or "").strip().strip("/\\")
    vault_str = cfg.obsidian_vault_path.strip()
    if vault_str:
        try:
            vault = Path(vault_str).expanduser().resolve()
            if vault.exists() and vault.is_dir():
                shelf_root = vault / clean_subdir if clean_subdir else vault
                if shelf_root.exists() and shelf_root.is_dir():
                    for child in sorted(shelf_root.iterdir(), key=lambda p: p.name):
                        if not child.is_dir():
                            continue
                        name = child.name.strip()
                        if not name or name.startswith(".") or name.lower() == "assets":
                            continue
                        subject_names.add(name)
        except OSError:
            shelf_root = None

    for book in all_books:
        raw_subj = (book.subject or "").strip() or "未分类"
        if shelf_root is not None and (shelf_root / raw_subj).is_dir():
            subj_key = raw_subj
        else:
            subj_key = sanitize_filename(raw_subj, fallback="未分类")
        subject_names.add(subj_key)
        books_by_subject.setdefault(subj_key, []).append(book)

    sorted_subjects = sorted(subject_names, key=lambda name: (name == "未分类", name))
    results: list[dict[str, Any]] = []

    for subj_name in sorted_subjects:
        rel_dir = f"{clean_subdir}/{subj_name}" if clean_subdir else subj_name
        moc_filename = f"00-{subj_name}-MOC.md"
        subject_books = books_by_subject.get(subj_name, [])

        # Collect direct note filenames owned by single-chapter/slide books in this subject folder
        owned_filenames: set[str] = set()
        for b in subject_books:
            if b.source_kind in ("slides", "single_chapter") and not (b.course or "").strip():
                for ch in b.chapters:
                    owned_filenames.add(Path(ch.note_filename).name)

        has_moc = False
        standalone_notes: list[dict[str, Any]] = []
        if shelf_root is not None:
            subject_dir = shelf_root / subj_name
            if subject_dir.exists() and subject_dir.is_dir():
                has_moc = (subject_dir / moc_filename).is_file()
                for md_file in sorted(subject_dir.glob("*.md"), key=lambda p: p.name):
                    if not md_file.is_file():
                        continue
                    fname = md_file.name
                    if fname.startswith("."):
                        continue
                    if (
                        fname == moc_filename
                        or (fname.startswith("00-") and fname.endswith("-MOC.md"))
                        or fname == "00-学习总览-Dashboard.md"
                    ):
                        continue
                    if fname in owned_filenames:
                        continue
                    try:
                        st = md_file.stat()
                    except OSError:
                        continue
                    standalone_notes.append(
                        {
                            "filename": fname,
                            "rel_path": f"{rel_dir}/{fname}" if rel_dir else fname,
                            "updated_at": datetime.fromtimestamp(
                                st.st_mtime, tz=timezone.utc
                            ).isoformat(),
                            "size": st.st_size,
                        }
                    )

        total_notes = sum(b.notes_completed for b in subject_books) + len(standalone_notes)
        results.append(
            {
                "name": subj_name,
                "template_profile": infer_template_profile(subj_name),
                "rel_dir": rel_dir,
                "has_moc": has_moc,
                "moc_filename": moc_filename,
                "books": subject_books,
                "standalone_notes": standalone_notes,
                "total_notes": total_notes,
            }
        )

    return results


def read_subject_note(
    cfg: AppConfig,
    subject: str,
    filename: str,
) -> NoteDocument:
    """Read a Markdown note (Subject MOC or standalone note) directly from `<vault>/<subdir>/<subject>/`."""
    subject_dir, folder_name, _rel_dir = _resolve_obsidian_subject_dir(cfg, subject)
    safe_name = _validate_single_segment_name(filename, "note filename")
    if not safe_name.endswith(".md"):
        safe_name += ".md"

    note_path = (subject_dir / safe_name).resolve()
    if not note_path.is_relative_to(subject_dir.resolve()):
        raise ValueError(f"Invalid note path: {filename!r}")

    if not note_path.is_file():
        return NoteDocument(
            book_slug=f"subject:{folder_name}",
            filename=safe_name,
            path=str(note_path),
            exists=False,
            content="",
        )

    content = note_path.read_text(encoding="utf-8")
    fm, _ = parse_frontmatter(content)
    updated_at = datetime.fromtimestamp(note_path.stat().st_mtime, tz=timezone.utc).isoformat()
    return NoteDocument(
        book_slug=f"subject:{folder_name}",
        filename=safe_name,
        path=str(note_path),
        exists=True,
        content=content,
        frontmatter=fm,
        updated_at=updated_at,
    )


def save_subject_note(
    cfg: AppConfig,
    subject: str,
    filename: str,
    content: str,
) -> NoteDocument:
    """Save a Markdown note directly into `<vault>/<subdir>/<subject>/` and refresh Subject MOC & Dashboard."""
    subject_dir, folder_name, _rel_dir = _resolve_obsidian_subject_dir(cfg, subject)
    safe_name = _validate_single_segment_name(filename, "note filename")
    if not safe_name.endswith(".md"):
        safe_name += ".md"

    subject_dir.mkdir(parents=True, exist_ok=True)
    note_path = (subject_dir / safe_name).resolve()
    if not note_path.is_relative_to(subject_dir.resolve()):
        raise ValueError(f"Invalid note path: {filename!r}")

    normalized = content.rstrip() + "\n"
    note_path.write_text(normalized, encoding="utf-8")

    from ai_learning.notes.obsidian import refresh_subject_mocs

    vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
    moc_filename = f"00-{folder_name}-MOC.md"
    refresh_subject_mocs(
        vault_path=vault,
        subdir=cfg.obsidian_subdir,
        subject_name=folder_name,
        rebuild_subject_moc=(safe_name != moc_filename),
    )

    return read_subject_note(cfg, folder_name, safe_name)


def _subject_storage_dir(subjects_dir: Path, subject: str) -> Path:
    raw = (subject or "").strip()
    if not raw or raw == GENERAL_SUBJECT_KEY:
        key = GENERAL_SUBJECT_KEY
    else:
        key = sanitize_filename(raw, fallback=GENERAL_SUBJECT_KEY)
    base = subjects_dir.resolve()
    target = (base / key).resolve()
    if not target.is_relative_to(base):
        raise ValueError(f"Invalid subject storage key: {subject!r}")
    return target


def load_subject_chat_history(subjects_dir: Path, subject: str) -> list[dict[str, Any]]:
    """Load persisted chat history for a subject (or `__general__`) from `data/subjects/<safe_subject>/chat.json`."""
    chat_path = _subject_storage_dir(subjects_dir, subject) / "chat.json"
    if not chat_path.exists():
        return []
    try:
        data = json.loads(chat_path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def save_subject_chat_history(
    subjects_dir: Path,
    subject: str,
    messages: list[dict[str, Any]],
) -> None:
    """Persist chat history for a subject (or `__general__`) to `data/subjects/<safe_subject>/chat.json`."""
    target_dir = _subject_storage_dir(subjects_dir, subject)
    target_dir.mkdir(parents=True, exist_ok=True)
    (target_dir / "chat.json").write_text(
        json.dumps(messages, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def load_subject_cli_sessions(subjects_dir: Path, subject: str) -> dict[str, str]:
    """Load persisted CLI session IDs for a subject (or `__general__`) from `sessions.json`."""
    sessions_path = _subject_storage_dir(subjects_dir, subject) / "sessions.json"
    if not sessions_path.exists():
        return {}
    try:
        data = json.loads(sessions_path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return {}
        return {str(k): str(v) for k, v in data.items() if str(k).strip() and str(v).strip()}
    except (json.JSONDecodeError, OSError):
        return {}


def save_subject_cli_sessions(
    subjects_dir: Path,
    subject: str,
    sessions: dict[str, str],
) -> None:
    """Persist CLI session IDs for a subject (or `__general__`) to `sessions.json`."""
    target_dir = _subject_storage_dir(subjects_dir, subject)
    target_dir.mkdir(parents=True, exist_ok=True)
    cleaned = {str(k): str(v) for k, v in sessions.items() if str(k).strip() and str(v).strip()}
    (target_dir / "sessions.json").write_text(
        json.dumps(cleaned, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def clear_subject_chat_storage(subjects_dir: Path, subject: str) -> None:
    """Delete persisted `chat.json` and `sessions.json` for a subject (or `__general__`)."""
    target_dir = _subject_storage_dir(subjects_dir, subject)
    for fname in ("chat.json", "sessions.json"):
        f = target_dir / fname
        if f.exists():
            f.unlink()


def build_terminal_skill_prompt(
    book: BookMetadata,
    chapter: ChapterMeta,
    instruction: str,
    selected_text: str = "",
    cfg: AppConfig | None = None,
) -> str:
    """Generate a copy-ready prompt for any AI terminal using the repo's built-in skill."""
    subject_name = (book.subject or "").strip() or "未分类"
    course_name = (book.course or "").strip()
    subject_tag = sanitize_filename(subject_name, fallback="未分类")
    nested_tag = (
        f"AI复习笔记/{subject_tag}/{sanitize_filename(course_name, fallback=course_name)}"
        if course_name
        else f"AI复习笔记/{subject_tag}"
    )
    template_path = f".agents/skills/pdf-review-notes/references/templates/{book.template_profile}.md"
    source_kind = get_source_kind(book)
    source_kind_label = SOURCE_KIND_LABELS.get(source_kind, "整本教材")

    if is_obsidian_direct_active(cfg):
        target_dir = resolve_book_notes_dir_from_meta(book, Path("notes"), cfg=cfg)
        target_note_path = str(target_dir / chapter.note_filename)
    else:
        target_note_path = f"notes/{book.slug}/{chapter.note_filename}"

    lines = [
        "请按照本仓库内置的 `pdf-review-notes` Skill 规范完成以下复习笔记任务：",
        f"- 教材：`{book.title}` (slug: `{book.slug}`)",
        f"- 资料类型：`{source_kind_label}` (`{source_kind}`)",
        f"- 学科：`{subject_name}`" + (f" · 课程/细分专题：`{course_name}`" if course_name else ""),
        NOTE_WRITING_RULE,
        f"- 学科笔记模板：`{template_path}`（请按此模板结构撰写）",
    ]
    if source_kind in ("slides", "single_chapter"):
        lines.append(
            "- 自适应模式规范：`.agents/skills/pdf-review-notes/references/adaptive-modes.md`（严禁按页流水账，将碎片要点/讲者备注融合为连贯单篇复习笔记）"
        )
    lines.extend(
        [
            f"- 章节：`{chapter.chapter_id}` — {chapter.title} (P{chapter.start_page}–P{chapter.end_page})",
            f"- 目标笔记文件：`{target_note_path}`",
            f"- 读取章节原文命令：`uv run study chapter {book.slug} {chapter.chapter_id}`",
            f"- Frontmatter 必须包含 `subject: \"{subject_name}\"`"
            + (f"、`course: \"{course_name}\"`" if course_name else "")
            + f"、`source_kind: {source_kind}`、嵌套标签 `{nested_tag}`；知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）必须包含 `## 引用资料` 小节，据实列出实际查阅的资料标题（`《...》`）、页码/Slide 范围及 `[[...]]` 关联笔记（严禁编造未读取的文件）；文末保留 `## 个人批注与错题补充` 及 `<!-- user-notes:start -->` / `<!-- user-notes:end -->` 标记（以便同步 Obsidian 时无损保留手写批注与掌握度）。",
            "- 写作质量（知识点总结框架 · 层次性 / 逻辑性 / 可读性 & 正文零页码干扰）：① 层次性：标题一律使用学科规范的知识点名词 + 清晰数字编号（如 `## 1. 数据库系统概述` → `### 1.1 基本概念`），**严禁**博客式 `为什么需要…` / `如何理解…` / `从 A 到 B：…` 问句/抒情标题与散文过渡废话，严守 `H1 → H2（4–6 个核心知识板块）→ H3` 三级骨架，同级超 6 条按维度分组，核心板块可标 `★`、非核心拓展收进 `> [!info]-`、易错点入 `> [!warning]`、自测解析沉降进 `> [!question]-`；② 逻辑性：遵循学科知识体系，章首用 1 张精炼树状知识框架 Mermaid 图（3–4 层关键词）统领全局（专项图放对应知识点下），各知识点按「定义/本质 → 分类/构成 → 核心规则/原理/公式 → 优缺点与适用边界」闭环展开；③ 可读性（克制加粗 · 视觉降噪）：以树状要点列表为主，条目前短词条加粗，正文与表格克制加粗、绝不整句乱加粗（单段 ≤ 2–3 行），2 项以上并列阶段/模型/机制/易混概念优先用同维度对比矩阵表，克制使用 Callout；**严禁满篇加粗（克制使用 `**...**`）**——列表项仅加粗条目前的短词条名（如 `- **实体**：...`），条文解释内默认用正常字体，切忌一句多处或整句加粗；表格单元格正文原则上不加粗（仅首列词条名可按需加粗，其余列保持常规字体）；段落、Callout 与自测解析每段最多只对 1 个真正核心的辨析词点睛加粗，避免「全都是重点 = 没有重点」；④ **正文标题、段落、表格、图解与自测解析中严禁穿插 `(Slide N)`、`(P12)`、`(补充·Slide N)`、`（对应原书 P6）` 等页码标记**，所有资料来源统一汇总在文末 `## 引用资料`。",
        ]
    )
    if chapter.formula_heavy_pages or chapter.scanned_pages:
        visual_pages = sorted(set(chapter.formula_heavy_pages + chapter.scanned_pages))
        lines.append(
            f"- 重点核对原页截图（含公式/扫描页）：`data/books/{book.slug}/pages/` 第 {visual_pages} 页"
        )
    if selected_text.strip():
        lines.append("")
        lines.append("用户选中的笔记片段：")
        lines.append("```markdown")
        lines.append(selected_text.strip())
        lines.append("```")
    lines.append("")
    lines.append(f"具体要求：{instruction.strip()}")
    if source_kind == "textbook":
        lines.append(
            f"完成后请直接更新 `{target_note_path}`，并运行 `uv run study build-moc {book.slug}` 更新总览索引（网页端会自动热刷新）。"
        )
    else:
        lines.append(
            f"完成后请直接更新 `{target_note_path}`（单篇笔记直落学科目录，无需多余单书 MOC），网页端会自动热刷新；如需刷新学科 MOC 可运行 `uv run study sync-obsidian {book.slug}`。"
        )
    return "\n".join(lines)


def build_merge_supplement_prompt(
    book: BookMetadata,
    chapter: ChapterMeta,
    supplement: SupplementSource,
    target_note_path: str | Path,
    existing_note: str = "",
    *,
    supplement_markdown: str | None = None,
    instruction: str = "",
) -> str:
    """Build an Append & Merge prompt to organically fold a supplementary material into an existing note."""
    subject_name = (book.subject or "").strip() or "未分类"
    course_name = (book.course or "").strip()
    template_path = f".agents/skills/pdf-review-notes/references/templates/{book.template_profile}.md"
    source_kind = get_source_kind(book)
    source_kind_label = SOURCE_KIND_LABELS.get(source_kind, "整本教材")
    sup_kind_label = SOURCE_KIND_LABELS.get(supplement.source_kind, supplement.source_kind)
    sup_dump_path = f"data/books/{book.slug}/{supplement.dump_rel}"
    sup_pages_dir = f"data/books/{book.slug}/supplements/{supplement.supplement_id}/pages/"

    lines = [
        "请严格按照本仓库内置 `pdf-review-notes` Skill 的 **模式 4：多资料增量融合（Append & Merge）**（见 `.agents/skills/pdf-review-notes/references/adaptive-modes.md`），将新追加的补充资料有机融合进已有复习笔记中：",
        f"- 主资料：`{book.title}` (slug: `{book.slug}` · {source_kind_label})",
        f"- 学科：`{subject_name}`" + (f" · 细分专题：`{course_name}`" if course_name else ""),
        NOTE_WRITING_RULE,
        f"- 学科模板：`{template_path}`",
        f"- 目标章节：`{chapter.chapter_id}` — {chapter.title}",
        f"- 目标笔记文件：`{target_note_path}`",
        f"- 新增补充资料：`{supplement.supplement_id}` — `{supplement.title}`（源文件 `{supplement.file_name}`，{sup_kind_label}，共 {supplement.page_count} 页）",
        f"- 补充资料解析文本：`{sup_dump_path}`",
    ]

    visual_pages = sorted(set(supplement.formula_heavy_pages + supplement.ocr_pages))
    if visual_pages:
        lines.append(
            f"- 补充资料公式/扫描页原图（请务必核对 LaTeX 公式与图表）：`{sup_pages_dir}` 第 {visual_pages} 页"
        )
    elif supplement.page_images:
        lines.append(f"- 补充资料渲染页目录：`{sup_pages_dir}`")

    if supplement.figures:
        figs_str = ", ".join(f"`{fig}`" for fig in supplement.figures[:12])
        lines.append(
            f"- 补充资料提取插图（防冲突命名，可用 `![[assets/...]]` 嵌入）：{figs_str}"
        )

    lines.extend(
        [
            "",
            "### 增量融合硬性规范（必须严格遵守）",
            "1. **绝不丢弃已有精华与手写批注**：完整保留目标笔记中已经打磨好的核心脉络、公式推导、Frontmatter（尤其是 `mastery` / `subject` / `course` / `tags`）以及文末 `## 个人批注与错题补充`（`<!-- user-notes:start -->` ... `<!-- user-notes:end -->`）。",
            "2. **按知识主线有机嵌入，严禁文末流水账堆砌**：阅读补充资料后，将新知识点、补充推导、易错辨析与典型习题自然融入对应章节小节；若主笔记已覆盖同类概念，请做增量补充或加深对比，避免重复啰嗦。",
            f"3. **正文零页码干扰，文末 `## 引用资料` 统一汇总**：融合补充资料时，**严禁**在正文标题、段落、要点、图解或自测解析中穿插 `(补充·Slide N)`、`(习题·P3)`、`(Slide N)`、`(P12)`、`（对应原书 P6）` 等行内页码标记，避免破坏行文流畅度与结构美感；在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）的 `## 引用资料` 小节中据实保留主资料并统一追加本次补充资料《{supplement.title}》的标题与涵盖范围（严禁编造未读取的文件）。",
            "4. **补充考点与主动回忆卡片**：将补充资料强调的高频考点/易错陷阱用 `> [!warning] 补充考点` 突出；将典型例题、习题或真题整理为新的 Obsidian 折叠自测题（`> [!question]- 补充自测：...`）。",
            "5. **公式与图示准确**：所有公式使用标准 LaTeX（`$...$` / `$$...$$`），不编造补充资料中不存在的题干或结论。",
            "6. **守护知识点总结框架（层次性 · 逻辑性 · 可读性）**：融合后保持纯名词 + 数字编号的 `H1 → H2（4–6 个核心知识板块）→ H3` 树状大纲（严禁引入博客式 `为什么需要…` / `如何理解…` / `从 A 到 B：…` 问句/抒情标题与散文过渡废话），各知识点按「定义/本质 → 分类/构成 → 核心规则/原理/公式 → 优缺点与适用边界」闭环展开；以树状要点列表为主，条目前短词条加粗，正文与表格克制加粗、绝不整句乱加粗（单段 ≤ 2–3 行；**严禁满篇加粗**：列表项仅加粗条目前的短词条名、条文解释默认用正常字体，表格单元格正文原则上不加粗、仅首列词条名可按需加粗，段落/Callout/自测解析每段最多只对 1 个核心辨析词点睛加粗，避免「全都是重点 = 没有重点」），2 项以上并列优先用同维度对比矩阵表，同级超 6 条按维度分组，非核心拓展收进 `> [!info]-` 并克制使用 Callout，严禁破坏原有编号层次或产生文字墙。",
        ]
    )

    if instruction.strip():
        lines.extend(["", f"用户补充要求：{instruction.strip()}"])

    clean_existing = existing_note.strip()
    if clean_existing:
        if len(clean_existing) <= 10000:
            lines.extend(
                [
                    "",
                    "### 当前已有笔记内容（请在此基础上增量融合，切勿清空重写）",
                    "```markdown",
                    clean_existing,
                    "```",
                ]
            )
        else:
            headings = [
                ln.strip()
                for ln in clean_existing.splitlines()
                if ln.lstrip().startswith(("## ", "### "))
            ]
            outline_str = "\n".join(f"- {h}" for h in headings[:40]) or "- （无二级标题）"
            lines.extend(
                [
                    "",
                    f"### 当前已有笔记概览（全文共 {len(clean_existing)} 字符，请先读取 `{target_note_path}` 全文再精准融合）",
                    outline_str,
                ]
            )
    else:
        lines.extend(
            [
                "",
                f"注意：目标笔记 `{target_note_path}` 尚未创建，请结合主章节原文（`data/books/{book.slug}/chapters/{chapter.chapter_id}.md`）与本次补充资料（`{sup_dump_path}`）一并生成完整结构化复习笔记。",
            ]
        )

    if supplement_markdown and supplement_markdown.strip():
        sup_body = supplement_markdown.strip()
        if len(sup_body) > 12000:
            sup_body = sup_body[:12000] + f"\n\n...（完整补充文本请读取 `{sup_dump_path}`）"
        lines.extend(
            [
                "",
                "### 本次补充资料提取文本",
                "```markdown",
                sup_body,
                "```",
            ]
        )

    lines.append("")
    if source_kind == "textbook":
        lines.append(
            f"完成后请直接更新 `{target_note_path}`，并运行 `uv run study build-moc {book.slug}` 刷新总览索引（网页端会自动热刷新）。"
        )
    else:
        lines.append(
            f"完成后请直接更新 `{target_note_path}`（单篇笔记直落学科目录，无需多余单书 MOC），网页端会自动热刷新。"
        )
    return "\n".join(lines)
