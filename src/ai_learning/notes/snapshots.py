"""Pre-write note snapshot history and one-click rollback with safety checkpoints."""

from __future__ import annotations

import hashlib
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from pydantic import BaseModel

from ai_learning.config import AppConfig
from ai_learning.notes.manager import NoteDocument, read_note, save_note
from ai_learning.pdf_pipeline.extractor import sanitize_filename

_VALID_SNAPSHOT_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_LEADING_TS_RE = re.compile(r"^(\d+)_")


class SnapshotMeta(BaseModel):
    snapshot_id: str
    book_slug: str
    filename: str
    reason: str
    sha256: str
    char_count: int
    delta_chars: int = 0
    created_at: str


class SnapshotRecord(SnapshotMeta):
    content: str


def _snapshot_dir(books_dir: Path, slug: str, filename: str) -> Path:
    safe_name = Path(filename).name
    stem = Path(safe_name).stem if safe_name else ""
    safe_stem = sanitize_filename(stem, max_len=72, fallback="note")
    return books_dir / slug / "history" / safe_stem


def _snapshot_sort_key(path: Path) -> tuple[int, str]:
    match = _LEADING_TS_RE.match(path.stem)
    ts = int(match.group(1)) if match else 0
    return (ts, path.stem)


def _list_snapshot_files(history_dir: Path) -> list[Path]:
    if not history_dir.exists() or not history_dir.is_dir():
        return []
    files = [p for p in history_dir.glob("*.json") if p.is_file()]
    files.sort(key=_snapshot_sort_key, reverse=True)
    return files


def create_note_snapshot(
    books_dir: Path,
    slug: str,
    filename: str,
    content: str,
    reason: str = "auto",
    max_snapshots: int = 25,
    *,
    allow_duplicate: bool = False,
) -> SnapshotMeta | None:
    """Persist a deduplicated snapshot of a note's Markdown content prior to modification.

    Returns `None` when `content` is empty/whitespace or matches the most recent snapshot's SHA-256
    (unless `allow_duplicate=True`). Automatically prunes oldest files beyond `max_snapshots`.
    """
    safe_name = Path(filename).name
    if not safe_name or not content or not content.strip():
        return None

    sha = hashlib.sha256(content.encode("utf-8")).hexdigest()
    history_dir = _snapshot_dir(books_dir, slug, safe_name)
    existing_files = _list_snapshot_files(history_dir)

    latest_meta: SnapshotMeta | None = None
    latest_ts_ms: int | None = None
    for candidate in existing_files:
        try:
            latest_meta = SnapshotMeta.model_validate_json(candidate.read_text(encoding="utf-8"))
            latest_ts_ms = _snapshot_sort_key(candidate)[0]
            break
        except Exception:
            continue

    if latest_meta is not None:
        if not allow_duplicate and latest_meta.sha256 == sha:
            return None
        delta_chars = len(content) - latest_meta.char_count
    else:
        delta_chars = 0

    ts_ms = int(time.time() * 1000)
    if latest_ts_ms is not None and ts_ms <= latest_ts_ms:
        ts_ms = latest_ts_ms + 1

    snapshot_id = f"{ts_ms}_{uuid.uuid4().hex[:8]}"
    created_at = datetime.now(timezone.utc).isoformat()
    clean_reason = (reason or "auto").strip() or "auto"

    record = SnapshotRecord(
        snapshot_id=snapshot_id,
        book_slug=slug,
        filename=safe_name,
        reason=clean_reason,
        sha256=sha,
        char_count=len(content),
        delta_chars=delta_chars,
        created_at=created_at,
        content=content,
    )

    history_dir.mkdir(parents=True, exist_ok=True)
    snap_path = history_dir / f"{snapshot_id}.json"
    snap_path.write_text(record.model_dump_json(indent=2), encoding="utf-8")

    if max_snapshots > 0:
        all_files = _list_snapshot_files(history_dir)
        for stale in all_files[max_snapshots:]:
            try:
                stale.unlink()
            except OSError:
                pass

    return SnapshotMeta.model_validate(record.model_dump(exclude={"content"}))


def list_note_snapshots(books_dir: Path, slug: str, filename: str) -> list[SnapshotMeta]:
    """Return newest-first snapshot metadata entries for `(slug, filename)`."""
    history_dir = _snapshot_dir(books_dir, slug, filename)
    metas: list[SnapshotMeta] = []
    for path in _list_snapshot_files(history_dir):
        try:
            metas.append(SnapshotMeta.model_validate_json(path.read_text(encoding="utf-8")))
        except Exception:
            continue
    return metas


def get_note_snapshot(
    books_dir: Path,
    slug: str,
    filename: str,
    snapshot_id: str,
) -> SnapshotRecord:
    """Load the full snapshot record (including Markdown content) for `snapshot_id`."""
    clean_id = (snapshot_id or "").strip()
    if clean_id.endswith(".json"):
        clean_id = clean_id[:-5]
    if not clean_id or not _VALID_SNAPSHOT_ID_RE.fullmatch(clean_id):
        raise FileNotFoundError(f"Invalid snapshot id: {snapshot_id!r}")

    history_dir = _snapshot_dir(books_dir, slug, filename)
    snap_path = history_dir / f"{clean_id}.json"
    if not snap_path.exists() or not snap_path.is_file():
        raise FileNotFoundError(
            f"Snapshot '{snapshot_id}' not found for '{slug}/{Path(filename).name}'"
        )

    return SnapshotRecord.model_validate_json(snap_path.read_text(encoding="utf-8"))


def rollback_note_snapshot(
    books_dir: Path,
    notes_dir: Path,
    slug: str,
    filename: str,
    snapshot_id: str,
    cfg: AppConfig | None = None,
) -> tuple[NoteDocument, SnapshotMeta]:
    """Safely roll a note back to a historical snapshot.

    Saves a `before_rollback` safety snapshot of the current note (if present) before restoring
    the target snapshot via `save_note(..., cfg=cfg)` so Obsidian direct mode & MOCs stay in sync.
    """
    target = get_note_snapshot(books_dir, slug, filename, snapshot_id)

    safe_name = Path(filename).name
    if safe_name and not safe_name.endswith(".md"):
        safe_name += ".md"

    current = read_note(notes_dir, slug, safe_name, books_dir=books_dir, cfg=cfg)
    if current.exists and current.content.strip():
        create_note_snapshot(
            books_dir=books_dir,
            slug=slug,
            filename=safe_name,
            content=current.content,
            reason="before_rollback",
            allow_duplicate=True,
        )

    restored_doc = save_note(
        notes_dir=notes_dir,
        slug=slug,
        filename=safe_name,
        content=target.content,
        books_dir=books_dir,
        cfg=cfg,
        preserve_existing=False,
    )
    restored_meta = SnapshotMeta.model_validate(target.model_dump(exclude={"content"}))
    return restored_doc, restored_meta
