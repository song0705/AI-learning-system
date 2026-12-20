"""Manual multi-select book merging and supplement splitting operations."""

from __future__ import annotations

import json
import os
import re
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path

from pydantic import TypeAdapter

from ai_learning.config import AppConfig
from .append import _allocate_supplement_id, _render_supplement_markdown
from .extractor import (
    BookMetadata,
    ChapterContent,
    ChapterMeta,
    PageContent,
    SupplementSource,
    _render_chapter_markdown,
    create_symlink_or_copy,
    resolve_unique_note_filename,
    sanitize_filename,
    slugify_book_name,
)
from .inspector import SourceKind

_PAGE_LIST_ADAPTER = TypeAdapter(list[PageContent])
_FIG_SUFFIX_RE = re.compile(r"([ps]\d+_fig\d+)$", re.IGNORECASE)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _find_source_file(directory: Path) -> Path | None:
    """Locate `source.<ext>` inside `directory` (including symlinks) across all supported formats."""
    from .formats import SUPPORTED_SOURCE_EXTENSIONS_TUPLE

    for ext in SUPPORTED_SOURCE_EXTENSIONS_TUPLE:
        cand = directory / f"source{ext}"
        if cand.is_symlink() or cand.is_file():
            return cand
    return None


def _copy_or_link_source(
    src_dir: Path,
    fallback_source_path: str,
    fallback_is_symlink: bool,
    file_name: str,
    dst_dir: Path,
) -> tuple[str, bool]:
    """Preserve a material's `source.pdf`/`source.pptx` (symlink or copy) inside `dst_dir`."""
    dst_dir.mkdir(parents=True, exist_ok=True)
    src_file = _find_source_file(src_dir)
    if src_file is not None:
        ext = src_file.suffix.lower() or Path(file_name).suffix.lower() or ".pdf"
        dst_file = dst_dir / f"source{ext}"
        if src_file.is_symlink():
            try:
                resolved = src_file.resolve(strict=True)
                if resolved.is_file():
                    is_sym = create_symlink_or_copy(resolved, dst_file)
                    return (str(resolved) if is_sym else str(dst_file)), is_sym
            except OSError:
                try:
                    raw_target = os.readlink(src_file)
                    if dst_file.is_symlink() or dst_file.exists():
                        dst_file.unlink()
                    os.symlink(raw_target, dst_file)
                    return str(raw_target), True
                except OSError:
                    return "", False
        elif src_file.is_file():
            shutil.copy2(src_file, dst_file)
            return str(dst_file), False

    cleaned_fallback = (fallback_source_path or "").strip()
    if cleaned_fallback:
        try:
            cand = Path(cleaned_fallback).expanduser()
            if cand.is_file():
                ext = cand.suffix.lower() or Path(file_name).suffix.lower() or ".pdf"
                dst_file = dst_dir / f"source{ext}"
                if fallback_is_symlink:
                    resolved = cand.resolve()
                    is_sym = create_symlink_or_copy(resolved, dst_file)
                    return (str(resolved) if is_sym else str(dst_file)), is_sym
                shutil.copy2(cand, dst_file)
                return str(dst_file), False
        except OSError:
            pass

    return "", False


def _allocate_unique_asset_name(
    assets_dir: Path,
    prefix: str,
    orig_name: str,
    page_num: int,
    fig_idx: int,
) -> str:
    """Create a collision-free figure filename like `{prefix}_p001_fig01.png`."""
    orig_path = Path(orig_name)
    ext = orig_path.suffix.lower() or ".png"
    match = _FIG_SUFFIX_RE.search(orig_path.stem)
    tail = match.group(1) if match else f"p{page_num:03d}_fig{fig_idx:02d}"
    base = f"{prefix}_{tail}" if prefix else tail
    candidate = f"{base}{ext}"
    counter = 2
    while (assets_dir / candidate).exists():
        candidate = f"{base}_{counter}{ext}"
        counter += 1
    return candidate


def _collect_referenced_asset_names(notes_dir_for_book: Path, note_filenames: list[str]) -> set[str]:
    """Return asset basenames referenced in existing written notes under `notes_dir_for_book`."""
    referenced: set[str] = set()
    if not notes_dir_for_book.is_dir():
        return referenced
    for fname in note_filenames:
        note_path = notes_dir_for_book / Path(fname).name
        if not note_path.is_file():
            continue
        try:
            text = note_path.read_text(encoding="utf-8")
        except OSError:
            continue
        for match in re.findall(r"assets/([^\s\]\)|\"'<>]+)", text):
            referenced.add(Path(match).name)
    return referenced


def _cleanup_symlinks_for_removed_paths(
    removed_roots: list[Path],
    removed_files: set[Path],
    candidate_asset_dirs: list[Path],
    preserve_asset_names: set[str],
) -> None:
    """Unlink or materialize symlinks in `candidate_asset_dirs` targeting files about to be deleted."""
    resolved_roots = [r.resolve() for r in removed_roots]
    resolved_files = {f.resolve() for f in removed_files}
    seen_dirs: set[Path] = set()

    for assets_dir in candidate_asset_dirs:
        try:
            resolved_dir = assets_dir.resolve()
        except OSError:
            continue
        if resolved_dir in seen_dirs or not resolved_dir.is_dir():
            continue
        seen_dirs.add(resolved_dir)

        for entry in list(assets_dir.iterdir()):
            if not entry.is_symlink():
                continue
            try:
                target = entry.resolve(strict=True)
            except OSError:
                continue

            hits_removed = target in resolved_files or any(
                target.is_relative_to(root) for root in resolved_roots
            )
            if not hits_removed:
                continue

            if entry.name in preserve_asset_names and target.is_file():
                tmp_path = entry.with_name(f".{entry.name}.{uuid.uuid4().hex[:8]}.tmp")
                try:
                    shutil.copy2(target, tmp_path)
                    os.replace(tmp_path, entry)
                except OSError:
                    tmp_path.unlink(missing_ok=True)
                    try:
                        entry.unlink()
                        shutil.copy2(target, entry)
                    except OSError:
                        pass
            else:
                try:
                    entry.unlink()
                except OSError:
                    pass


def _load_book_pages(src_dir: Path, src_meta: BookMetadata) -> list[PageContent]:
    """Load all extracted `PageContent` entries across a book's chapters in page order."""
    pages: list[PageContent] = []
    for ch in sorted(src_meta.chapters, key=lambda c: c.index):
        ch_json = src_dir / "chapters" / f"{ch.chapter_id}.json"
        if not ch_json.is_file():
            continue
        ch_content = ChapterContent.model_validate_json(ch_json.read_text(encoding="utf-8"))
        pages.extend(ch_content.pages)

    if not pages:
        return []

    seen_nums: set[int] = set()
    strictly_increasing = True
    prev_num = 0
    for p in pages:
        if p.page <= prev_num or p.page in seen_nums:
            strictly_increasing = False
            break
        seen_nums.add(p.page)
        prev_num = p.page

    if strictly_increasing:
        return pages

    renumbered: list[PageContent] = []
    for idx, p in enumerate(pages, start=1):
        renumbered.append(p.model_copy(update={"page": idx}))
    return renumbered


def _load_supplement_pages_from_disk(book_dir: Path, sup: SupplementSource) -> list[PageContent]:
    """Load `list[PageContent]` for a supplement from `sup.json_rel` or fallback path."""
    candidates = []
    if sup.json_rel:
        candidates.append(book_dir / sup.json_rel)
    candidates.append(book_dir / "supplements" / sup.supplement_id / "content.json")

    for cand in candidates:
        if cand.is_file():
            return _PAGE_LIST_ADAPTER.validate_json(cand.read_text(encoding="utf-8"))

    raise FileNotFoundError(
        f"Supplement '{sup.supplement_id}' content JSON not found under {book_dir}"
    )


def _pack_pages_as_supplement(
    *,
    target_meta: BookMetadata,
    target_dir: Path,
    target_chapter_id: str,
    src_dir: Path,
    src_pages: list[PageContent],
    src_file_name: str,
    src_title: str,
    src_kind: SourceKind,
    src_source_dir: Path,
    src_source_path: str,
    src_source_is_symlink: bool,
    src_extra_figures: list[str],
    src_ocr_pages: list[int],
    added_at: str | None = None,
) -> SupplementSource:
    """Pack a list of `PageContent` pages + rendered PNGs + figures + source file into `target_dir/supplements/supNN`."""
    sup_id = _allocate_supplement_id(target_meta, target_dir)
    sup_dir = target_dir / "supplements" / sup_id
    sup_pages_dir = sup_dir / "pages"
    target_assets_dir = target_dir / "assets"
    for directory in (sup_dir, sup_pages_dir, target_assets_dir):
        directory.mkdir(parents=True, exist_ok=True)

    stored_source_path, source_is_symlink = _copy_or_link_source(
        src_dir=src_source_dir,
        fallback_source_path=src_source_path,
        fallback_is_symlink=src_source_is_symlink,
        file_name=src_file_name,
        dst_dir=sup_dir,
    )

    fig_prefix = f"{target_meta.slug}_{sup_id}"
    new_pages: list[PageContent] = []
    copied_src_figs: dict[str, str] = {}
    all_figures: list[str] = []

    for idx, page in enumerate(src_pages, start=1):
        page_num = page.page if page.page > 0 else idx

        new_page_img_rel: str | None = None
        src_img: Path | None = None
        if page.page_image:
            cand = src_dir / page.page_image
            if cand.is_file():
                src_img = cand
        if src_img is None:
            fallback_img = src_source_dir / "pages" / f"page_{page_num:04d}.png"
            if fallback_img.is_file():
                src_img = fallback_img

        if src_img is not None:
            img_ext = src_img.suffix.lower() or ".png"
            img_name = f"page_{page_num:04d}{img_ext}"
            shutil.copy2(src_img, sup_pages_dir / img_name)
            new_page_img_rel = f"supplements/{sup_id}/pages/{img_name}"

        new_page_figs: list[str] = []
        for fig_idx, fig_rel in enumerate(page.figures, start=1):
            if fig_rel in copied_src_figs:
                new_fig_rel = copied_src_figs[fig_rel]
                new_page_figs.append(new_fig_rel)
                continue
            src_fig = src_dir / fig_rel
            if not src_fig.is_file():
                continue
            dst_name = _allocate_unique_asset_name(
                assets_dir=target_assets_dir,
                prefix=fig_prefix,
                orig_name=src_fig.name,
                page_num=page_num,
                fig_idx=fig_idx,
            )
            shutil.copy2(src_fig, target_assets_dir / dst_name)
            new_fig_rel = f"assets/{dst_name}"
            copied_src_figs[fig_rel] = new_fig_rel
            new_page_figs.append(new_fig_rel)
            all_figures.append(new_fig_rel)

        new_pages.append(
            page.model_copy(
                update={
                    "page": page_num,
                    "page_image": new_page_img_rel,
                    "figures": new_page_figs,
                }
            )
        )

    # Preserve any figure recorded at metadata level that was not attached to a specific page
    for extra_idx, fig_rel in enumerate(src_extra_figures, start=1):
        if fig_rel in copied_src_figs:
            continue
        src_fig = src_dir / fig_rel
        if not src_fig.is_file():
            continue
        dst_name = _allocate_unique_asset_name(
            assets_dir=target_assets_dir,
            prefix=fig_prefix,
            orig_name=src_fig.name,
            page_num=0,
            fig_idx=extra_idx,
        )
        shutil.copy2(src_fig, target_assets_dir / dst_name)
        new_fig_rel = f"assets/{dst_name}"
        copied_src_figs[fig_rel] = new_fig_rel
        all_figures.append(new_fig_rel)

    valid_page_nums = {p.page for p in new_pages}
    if src_ocr_pages:
        ocr_pages = [num for num in src_ocr_pages if num in valid_page_nums]
    else:
        ocr_pages = [p.page for p in new_pages if p.ocr_engine != "none"]
    formula_pages = [p.page for p in new_pages if p.has_formulas]
    all_page_images = [p.page_image for p in new_pages if p.page_image]
    total_chars = sum(len(p.combined_text) for p in new_pages)

    json_rel = f"supplements/{sup_id}/content.json"
    dump_rel = f"supplements/{sup_id}/content.md"

    (target_dir / json_rel).write_text(
        json.dumps([p.model_dump() for p in new_pages], ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (target_dir / dump_rel).write_text(
        _render_supplement_markdown(
            book=target_meta,
            supplement_id=sup_id,
            title=src_title,
            file_name=src_file_name,
            source_kind=src_kind,
            target_chapter_id=target_chapter_id,
            pages=new_pages,
            ocr_pages=ocr_pages,
            formula_pages=formula_pages,
        ),
        encoding="utf-8",
    )

    sup = SupplementSource(
        supplement_id=sup_id,
        file_name=src_file_name,
        title=src_title,
        source_kind=src_kind,
        source_path=stored_source_path,
        source_is_symlink=source_is_symlink,
        target_chapter_id=target_chapter_id,
        page_count=len(new_pages),
        dump_rel=dump_rel,
        json_rel=json_rel,
        page_images=all_page_images,
        figures=all_figures,
        ocr_pages=ocr_pages,
        formula_heavy_pages=formula_pages,
        char_count=total_chars,
        added_at=added_at or _utc_now_iso(),
    )
    target_meta.supplements.append(sup)
    return sup


def _candidate_asset_dirs_for_meta(
    meta: BookMetadata,
    notes_dir: Path,
    cfg: AppConfig | None,
) -> list[Path]:
    from ai_learning.notes.manager import (
        is_obsidian_direct_active,
        resolve_book_notes_dir_from_meta,
        resolve_obsidian_target_dir_from_meta,
    )

    dirs: list[Path] = []
    if is_obsidian_direct_active(cfg):
        active_dir = resolve_book_notes_dir_from_meta(meta, notes_dir, cfg=cfg)
        dirs.append(active_dir / "assets")
        obsidian_target = resolve_obsidian_target_dir_from_meta(meta, cfg)
        if obsidian_target is not None:
            dirs.append(obsidian_target / "assets")
    else:
        dirs.append(notes_dir / meta.slug / "assets")
        obsidian_target = resolve_obsidian_target_dir_from_meta(meta, cfg)
        if obsidian_target is not None:
            dirs.append(obsidian_target / "assets")
    return dirs


def _sync_assets_and_refresh_mocs(
    books_dir: Path,
    notes_dir: Path,
    meta: BookMetadata,
    cfg: AppConfig | None,
    *,
    extra_subjects_to_refresh: set[str] | None = None,
) -> None:
    """Sync assets via symlink (never writing repo `notes/` in `obsidian_direct`) and refresh MOCs."""
    from ai_learning.notes.manager import (
        get_source_kind,
        is_obsidian_direct_active,
        sync_book_assets_to_notes,
    )
    from ai_learning.notes.obsidian import build_moc, refresh_obsidian_mocs, refresh_subject_mocs

    direct = is_obsidian_direct_active(cfg)
    if direct:
        assert cfg is not None
        sync_book_assets_to_notes(books_dir, notes_dir, meta.slug, cfg=cfg)
        refresh_obsidian_mocs(
            books_dir,
            notes_dir,
            meta.slug,
            cfg=cfg,
            rebuild_book_moc=(get_source_kind(meta) == "textbook"),
        )
        if extra_subjects_to_refresh:
            vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
            for subj in sorted(extra_subjects_to_refresh):
                if subj and subj != meta.subject:
                    refresh_subject_mocs(
                        vault_path=vault,
                        subdir=cfg.obsidian_subdir,
                        subject_name=subj,
                        rebuild_subject_moc=True,
                    )
    else:
        if (notes_dir / meta.slug).is_dir():
            sync_book_assets_to_notes(books_dir, notes_dir, meta.slug, cfg=cfg)
        if get_source_kind(meta) == "textbook" and (notes_dir / meta.slug / "00-总览-MOC.md").exists():
            build_moc(books_dir, notes_dir, meta.slug, cfg=cfg)


def merge_books_into_target(
    books_dir: Path,
    notes_dir: Path,
    target_slug: str,
    source_slugs: list[str],
    merged_title: str | None = None,
    cfg: AppConfig | None = None,
) -> BookMetadata:
    """Fold one or more independent parsed books into `target_slug` as ordered supplements.

    Preserves all pages, rendered PNGs, extracted figures, source symlinks, and any existing
    supplements on folded books. Removes folded `data/books/<src_slug>` dirs, syncs assets into
    Obsidian without writing to repo-local `notes/` in `obsidian_direct`, and refreshes MOCs.
    """
    from ai_learning.notes.manager import resolve_book_notes_dir_from_meta

    clean_target = (target_slug or "").strip()
    if not clean_target:
        raise ValueError("target_slug 不能为空")

    cleaned_sources: list[str] = []
    seen_sources: set[str] = set()
    for raw_src in source_slugs or []:
        s = (raw_src or "").strip()
        if not s:
            continue
        if s == clean_target:
            raise ValueError("目标资料不能同时出现在待合并源列表中")
        if s not in seen_sources:
            seen_sources.add(s)
            cleaned_sources.append(s)

    if not cleaned_sources:
        raise ValueError("请至少选择一份待合并的源资料")

    target_dir = books_dir / clean_target
    target_meta_path = target_dir / "meta.json"
    if not target_meta_path.is_file():
        raise FileNotFoundError(f"Target book '{clean_target}' not found at {target_meta_path}")
    target_meta = BookMetadata.model_validate_json(target_meta_path.read_text(encoding="utf-8"))

    # Validate & load all source books upfront before mutating anything on disk
    source_entries: list[tuple[str, Path, BookMetadata]] = []
    for src_slug in cleaned_sources:
        src_dir = books_dir / src_slug
        src_meta_path = src_dir / "meta.json"
        if not src_meta_path.is_file():
            raise FileNotFoundError(f"Source book '{src_slug}' not found at {src_meta_path}")
        src_meta = BookMetadata.model_validate_json(src_meta_path.read_text(encoding="utf-8"))
        source_entries.append((src_slug, src_dir, src_meta))

    target_chapter_id = target_meta.chapters[0].chapter_id if target_meta.chapters else "ch01"

    # Optionally update merged title & single-chapter note filename cleanly
    clean_merged_title = (merged_title or "").strip()
    if clean_merged_title:
        target_meta.title = clean_merged_title
        if target_meta.source_kind in ("slides", "single_chapter") and target_meta.chapters:
            ch0 = target_meta.chapters[0]
            old_note_filename = ch0.note_filename
            desired_filename = resolve_unique_note_filename(
                books_dir=books_dir,
                subject=target_meta.subject,
                course=target_meta.course,
                slug=clean_target,
                desired_filename=f"{sanitize_filename(clean_merged_title)}.md",
                exclude_slugs=set(cleaned_sources),
            )
            active_notes_dir = resolve_book_notes_dir_from_meta(target_meta, notes_dir, cfg=cfg)
            old_note_path = active_notes_dir / old_note_filename
            new_note_path = active_notes_dir / desired_filename

            if old_note_filename != desired_filename:
                if old_note_path.is_file():
                    if not new_note_path.exists():
                        old_note_path.rename(new_note_path)
                        ch0.note_filename = desired_filename
                elif not new_note_path.exists():
                    ch0.note_filename = desired_filename
                else:
                    slug_fallback = f"{sanitize_filename(clean_target)}.md"
                    if not (active_notes_dir / slug_fallback).exists():
                        ch0.note_filename = slug_fallback

            ch0.title = clean_merged_title

            # Keep chapters/ch01.json and chapters/ch01.md in sync with updated title & note_filename
            ch0_json_path = target_dir / "chapters" / f"{ch0.chapter_id}.json"
            if ch0_json_path.is_file():
                ch0_content = ChapterContent.model_validate_json(
                    ch0_json_path.read_text(encoding="utf-8")
                )
                ch0_content.chapter = ch0
                ch0_json_path.write_text(ch0_content.model_dump_json(indent=2), encoding="utf-8")
                (target_dir / "chapters" / f"{ch0.chapter_id}.md").write_text(
                    _render_chapter_markdown(
                        target_meta.title,
                        ch0,
                        ch0_content.pages,
                        source_kind=target_meta.source_kind,
                    ),
                    encoding="utf-8",
                )

    # Fold each source book (plus any supplements already attached to it) into target_meta
    extra_subjects: set[str] = set()
    for _src_slug, src_dir, src_meta in source_entries:
        if src_meta.subject and src_meta.subject != target_meta.subject:
            extra_subjects.add(src_meta.subject)

        src_pages = _load_book_pages(src_dir, src_meta)
        src_extra_figs = [fig for ch in src_meta.chapters for fig in ch.figures]
        src_title = (src_meta.title or "").strip() or Path(src_meta.file_name).stem
        _pack_pages_as_supplement(
            target_meta=target_meta,
            target_dir=target_dir,
            target_chapter_id=target_chapter_id,
            src_dir=src_dir,
            src_pages=src_pages,
            src_file_name=src_meta.file_name,
            src_title=src_title,
            src_kind=src_meta.source_kind,
            src_source_dir=src_dir,
            src_source_path=src_meta.source_pdf,
            src_source_is_symlink=src_meta.source_is_symlink,
            src_extra_figures=src_extra_figs,
            src_ocr_pages=list(src_meta.ocr_pages),
        )

        # Preserve any nested supplements already belonging to `src_meta`
        for child_sup in src_meta.supplements:
            try:
                child_pages = _load_supplement_pages_from_disk(src_dir, child_sup)
            except FileNotFoundError:
                child_pages = []
            child_sup_dir = src_dir / "supplements" / child_sup.supplement_id
            child_title = (
                (child_sup.title or "").strip()
                or (Path(child_sup.file_name).stem if child_sup.file_name else child_sup.supplement_id)
            )
            _pack_pages_as_supplement(
                target_meta=target_meta,
                target_dir=target_dir,
                target_chapter_id=target_chapter_id,
                src_dir=src_dir,
                src_pages=child_pages,
                src_file_name=child_sup.file_name,
                src_title=child_title,
                src_kind=child_sup.source_kind,
                src_source_dir=child_sup_dir,
                src_source_path=child_sup.source_path,
                src_source_is_symlink=child_sup.source_is_symlink,
                src_extra_figures=list(child_sup.figures),
                src_ocr_pages=list(child_sup.ocr_pages),
                added_at=child_sup.added_at,
            )

    target_meta.updated_at = _utc_now_iso()
    target_meta_path.write_text(target_meta.model_dump_json(indent=2), encoding="utf-8")

    # Clean up folded source directories & any stale Obsidian asset symlinks pointing into them
    for _src_slug, src_dir, src_meta in source_entries:
        src_notes_dir = resolve_book_notes_dir_from_meta(src_meta, notes_dir, cfg=cfg)
        preserve_names = _collect_referenced_asset_names(
            src_notes_dir, [ch.note_filename for ch in src_meta.chapters]
        )
        candidate_dirs = _candidate_asset_dirs_for_meta(src_meta, notes_dir, cfg)
        _cleanup_symlinks_for_removed_paths(
            removed_roots=[src_dir],
            removed_files=set(),
            candidate_asset_dirs=candidate_dirs,
            preserve_asset_names=preserve_names,
        )
        shutil.rmtree(src_dir)

    _sync_assets_and_refresh_mocs(
        books_dir=books_dir,
        notes_dir=notes_dir,
        meta=target_meta,
        cfg=cfg,
        extra_subjects_to_refresh=extra_subjects,
    )
    return target_meta


def split_supplement_to_book(
    books_dir: Path,
    notes_dir: Path,
    slug: str,
    supplement_id: str,
    cfg: AppConfig | None = None,
) -> tuple[BookMetadata, BookMetadata]:
    """Promote an attached supplement back into its own independent parsed book entry.

    Moves/copies pages, figures, chapters, and source symlink into `data/books/<new_slug>/`,
    removes the supplement from the parent book, syncs assets into Obsidian (never writing
    to repo-local `notes/` in `obsidian_direct`), and refreshes Subject MOC & Dashboard.
    """
    from ai_learning.notes.manager import resolve_book_notes_dir_from_meta

    clean_slug = (slug or "").strip()
    clean_sup_id = (supplement_id or "").strip()
    if not clean_slug or not clean_sup_id:
        raise ValueError("slug 与 supplement_id 不能为空")

    parent_dir = books_dir / clean_slug
    parent_meta_path = parent_dir / "meta.json"
    if not parent_meta_path.is_file():
        raise FileNotFoundError(f"Book '{clean_slug}' not found at {parent_meta_path}")
    parent_meta = BookMetadata.model_validate_json(parent_meta_path.read_text(encoding="utf-8"))

    sup = next((s for s in parent_meta.supplements if s.supplement_id == clean_sup_id), None)
    if sup is None:
        raise FileNotFoundError(f"Supplement '{clean_sup_id}' not found in book '{clean_slug}'")

    sup_pages = _load_supplement_pages_from_disk(parent_dir, sup)
    sup_dir = parent_dir / "supplements" / clean_sup_id

    # Clean filename stem -> title & unique slug
    raw_file_name = (sup.file_name or "").strip()
    file_stem = Path(raw_file_name).stem.strip() if raw_file_name else ""
    new_title = file_stem or (sup.title or "").strip() or f"{parent_meta.title}-{clean_sup_id}"

    base_slug = slugify_book_name(raw_file_name or new_title)
    new_slug = base_slug
    counter = 2
    while (books_dir / new_slug).exists():
        new_slug = f"{base_slug[:74]}-{counter}"
        counter += 1

    new_book_dir = books_dir / new_slug
    new_pages_dir = new_book_dir / "pages"
    new_assets_dir = new_book_dir / "assets"
    new_chapters_dir = new_book_dir / "chapters"
    for directory in (new_book_dir, new_pages_dir, new_assets_dir, new_chapters_dir):
        directory.mkdir(parents=True, exist_ok=True)

    new_source_pdf, new_source_is_symlink = _copy_or_link_source(
        src_dir=sup_dir,
        fallback_source_path=sup.source_path,
        fallback_is_symlink=sup.source_is_symlink,
        file_name=raw_file_name or f"{new_title}.pdf",
        dst_dir=new_book_dir,
    )

    new_source_kind: SourceKind = (
        sup.source_kind
        if sup.source_kind in ("slides", "single_chapter", "textbook")
        else "slides"
    )
    fig_prefix = new_slug if new_source_kind in ("slides", "single_chapter") else ""

    new_pages: list[PageContent] = []
    copied_figs: dict[str, str] = {}
    all_new_figures: list[str] = []
    moved_parent_fig_rels: list[str] = []

    for idx, page in enumerate(sup_pages, start=1):
        page_num = page.page if page.page > 0 else idx

        new_page_img_rel: str | None = None
        src_img: Path | None = None
        if page.page_image:
            cand = parent_dir / page.page_image
            if cand.is_file():
                src_img = cand
        if src_img is None:
            fallback_img = sup_dir / "pages" / f"page_{page_num:04d}.png"
            if fallback_img.is_file():
                src_img = fallback_img

        if src_img is not None:
            img_ext = src_img.suffix.lower() or ".png"
            img_name = f"page_{page_num:04d}{img_ext}"
            shutil.copy2(src_img, new_pages_dir / img_name)
            new_page_img_rel = f"pages/{img_name}"

        new_page_figs: list[str] = []
        for fig_idx, fig_rel in enumerate(page.figures, start=1):
            if fig_rel in copied_figs:
                new_page_figs.append(copied_figs[fig_rel])
                continue
            src_fig = parent_dir / fig_rel
            if not src_fig.is_file():
                continue
            dst_name = _allocate_unique_asset_name(
                assets_dir=new_assets_dir,
                prefix=fig_prefix,
                orig_name=src_fig.name,
                page_num=page_num,
                fig_idx=fig_idx,
            )
            shutil.copy2(src_fig, new_assets_dir / dst_name)
            new_fig_rel = f"assets/{dst_name}"
            copied_figs[fig_rel] = new_fig_rel
            new_page_figs.append(new_fig_rel)
            all_new_figures.append(new_fig_rel)
            moved_parent_fig_rels.append(fig_rel)

        new_pages.append(
            page.model_copy(
                update={
                    "page": page_num,
                    "page_image": new_page_img_rel,
                    "figures": new_page_figs,
                }
            )
        )

    for extra_idx, fig_rel in enumerate(sup.figures, start=1):
        if fig_rel in copied_figs:
            continue
        src_fig = parent_dir / fig_rel
        if not src_fig.is_file():
            continue
        dst_name = _allocate_unique_asset_name(
            assets_dir=new_assets_dir,
            prefix=fig_prefix,
            orig_name=src_fig.name,
            page_num=0,
            fig_idx=extra_idx,
        )
        shutil.copy2(src_fig, new_assets_dir / dst_name)
        new_fig_rel = f"assets/{dst_name}"
        copied_figs[fig_rel] = new_fig_rel
        all_new_figures.append(new_fig_rel)
        moved_parent_fig_rels.append(fig_rel)

    ch_scanned = [p.page for p in new_pages if p.is_scanned]
    ch_formulas = [p.page for p in new_pages if p.has_formulas]
    ch_page_images = [p.page_image for p in new_pages if p.page_image]
    total_chars = sum(len(p.combined_text) for p in new_pages)

    note_filename = resolve_unique_note_filename(
        books_dir=books_dir,
        subject=parent_meta.subject,
        course=parent_meta.course,
        slug=new_slug,
        desired_filename=f"{sanitize_filename(new_title)}.md",
    )

    page_count = len(new_pages) or sup.page_count
    chapters_meta: list[ChapterMeta] = []
    if page_count > 0:
        ch_meta = ChapterMeta(
            chapter_id="ch01",
            index=1,
            title=new_title,
            start_page=new_pages[0].page if new_pages else 1,
            end_page=new_pages[-1].page if new_pages else page_count,
            note_filename=note_filename,
            source=(
                "slides"
                if new_source_kind == "slides"
                else ("single_chapter" if new_source_kind == "single_chapter" else "chunk")
            ),
            scanned_pages=ch_scanned,
            formula_heavy_pages=ch_formulas,
            figures=all_new_figures,
            page_images=ch_page_images,
            char_count=total_chars,
        )
        chapters_meta.append(ch_meta)

        ch_content = ChapterContent(book_slug=new_slug, chapter=ch_meta, pages=new_pages)
        (new_chapters_dir / "ch01.json").write_text(
            ch_content.model_dump_json(indent=2),
            encoding="utf-8",
        )
        (new_chapters_dir / "ch01.md").write_text(
            _render_chapter_markdown(
                new_title,
                ch_meta,
                new_pages,
                source_kind=new_source_kind,
            ),
            encoding="utf-8",
        )

    now = _utc_now_iso()
    new_meta = BookMetadata(
        slug=new_slug,
        title=new_title,
        author=parent_meta.author,
        subject=parent_meta.subject,
        course=parent_meta.course,
        template_profile=parent_meta.template_profile,
        source_kind=new_source_kind,
        source_pdf=new_source_pdf,
        source_is_symlink=new_source_is_symlink,
        file_name=raw_file_name or f"{new_title}.pdf",
        page_count=page_count,
        ocr_mode=parent_meta.ocr_mode,
        ocr_pages=list(sup.ocr_pages),
        formula_heavy_pages=ch_formulas or list(sup.formula_heavy_pages),
        has_toc=False,
        created_at=sup.added_at or now,
        updated_at=now,
        chapters=chapters_meta,
        supplements=[],
    )
    (new_book_dir / "meta.json").write_text(new_meta.model_dump_json(indent=2), encoding="utf-8")

    # Remove the split supplement from parent metadata & disk
    remaining_supplements = [s for s in parent_meta.supplements if s.supplement_id != clean_sup_id]
    parent_meta.supplements = remaining_supplements
    parent_meta.updated_at = now
    parent_meta_path.write_text(parent_meta.model_dump_json(indent=2), encoding="utf-8")

    if sup_dir.exists():
        shutil.rmtree(sup_dir, ignore_errors=True)
    supplements_root = parent_dir / "supplements"
    if supplements_root.is_dir():
        try:
            if not any(supplements_root.iterdir()):
                supplements_root.rmdir()
        except OSError:
            pass

    # Clean up moved figures from parent assets/ (only if unreferenced by parent's remaining content)
    still_used_by_parent = {
        fig for ch in parent_meta.chapters for fig in ch.figures
    } | {
        fig for s in parent_meta.supplements for fig in s.figures
    }
    removable_parent_figs: set[Path] = set()
    for fig_rel in moved_parent_fig_rels:
        if fig_rel in still_used_by_parent:
            continue
        candidate = parent_dir / fig_rel
        if candidate.is_file():
            removable_parent_figs.add(candidate)

    if removable_parent_figs:
        parent_notes_dir = resolve_book_notes_dir_from_meta(parent_meta, notes_dir, cfg=cfg)
        preserve_names = _collect_referenced_asset_names(
            parent_notes_dir, [ch.note_filename for ch in parent_meta.chapters]
        )
        candidate_dirs = _candidate_asset_dirs_for_meta(parent_meta, notes_dir, cfg)
        _cleanup_symlinks_for_removed_paths(
            removed_roots=[],
            removed_files=removable_parent_figs,
            candidate_asset_dirs=candidate_dirs,
            preserve_asset_names=preserve_names,
        )
        for fig_path in removable_parent_figs:
            try:
                fig_path.unlink(missing_ok=True)
            except OSError:
                pass

    _sync_assets_and_refresh_mocs(
        books_dir=books_dir,
        notes_dir=notes_dir,
        meta=new_meta,
        cfg=cfg,
    )
    return parent_meta, new_meta
