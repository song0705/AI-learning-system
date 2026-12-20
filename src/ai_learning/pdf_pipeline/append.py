"""Append supplementary PDF or PPTX materials onto an existing parsed book/slide deck."""

from __future__ import annotations

import json
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Literal

import pymupdf as fitz  # PyMuPDF
from pptx import Presentation

from ai_learning.config import AppConfig
from .extractor import (
    BookMetadata,
    PageContent,
    SupplementSource,
    _extract_page_figures,
    _is_obsidian_direct,
    create_symlink_or_copy,
)
from .inspector import (
    SourceKind,
    TocEntry,
    count_math_symbols,
    detect_pdf_source_kind,
    inspect_page,
)
from .ocr import OcrEngine
from .pptx_extractor import (
    _extract_slide_structure,
    _render_pptx_pages_via_soffice,
    _save_slide_images,
)

_SUP_ID_RE = re.compile(r"^sup(\d+)$")


def _allocate_supplement_id(meta: BookMetadata, book_dir: Path) -> str:
    """Allocate the next deterministic `sup{N:02d}` identifier for a book."""
    max_num = 0
    for existing in meta.supplements:
        match = _SUP_ID_RE.match(existing.supplement_id)
        if match:
            max_num = max(max_num, int(match.group(1)))

    supplements_root = book_dir / "supplements"
    if supplements_root.exists():
        for child in supplements_root.iterdir():
            if child.is_dir():
                match = _SUP_ID_RE.match(child.name)
                if match:
                    max_num = max(max_num, int(match.group(1)))

    return f"sup{max_num + 1:02d}"


def _render_supplement_markdown(
    book: BookMetadata,
    supplement_id: str,
    title: str,
    file_name: str,
    source_kind: SourceKind,
    target_chapter_id: str,
    pages: list[PageContent],
    ocr_pages: list[int],
    formula_pages: list[int],
) -> str:
    """Render an agent-friendly Markdown dump of an appended supplementary material."""
    is_slides = source_kind == "slides"
    kind_labels = {
        "slides": "slides（补充 PPT / 幻灯片课件）",
        "single_chapter": "single_chapter（补充讲义 / 习题 / 提纲 PDF）",
        "textbook": "textbook（补充长文档 PDF）",
    }
    page_count = len(pages)
    if page_count > 0:
        range_label = (
            f"补充·Slide 1–Slide {page_count}" if is_slides else f"补充·P1–P{page_count}"
        )
    else:
        range_label = "0 页"

    lines: list[str] = [
        f"# 补充资料 ({supplement_id}) — {title}",
        "",
        f"- **所属主资料**: `{book.title}` (`{book.slug}`)",
        f"- **补充 ID**: `{supplement_id}`",
        f"- **源文件**: `{file_name}`",
        f"- **目标融合章节**: `{target_chapter_id}`",
        f"- **资料类型**: `{kind_labels.get(source_kind, source_kind)}`",
        f"- **页码范围**: {range_label}",
        f"- **扫描页 (已触发 OCR)**: {ocr_pages or '无'}",
        f"- **公式/图表密集页 (建议结合原页截图核对)**: {formula_pages or '无'}",
        "",
    ]

    unit_label = "补充·Slide" if is_slides else "补充·Page"
    for p in pages:
        flags: list[str] = []
        if p.is_scanned:
            flags.append("扫描页")
        if p.has_formulas:
            flags.append("公式/图表密集")
        if p.ocr_engine != "none":
            flags.append(f"OCR:{p.ocr_engine}")
        flag_str = f" ({', '.join(flags)})" if flags else ""
        lines.append("---")
        lines.append(f"## {unit_label} {p.page}{flag_str}")
        if p.page_image:
            lines.append(f"- 原页截图: `{p.page_image}`")
        if p.figures:
            lines.append(f"- 提取插图: {', '.join(f'`{f}`' for f in p.figures)}")
        lines.append("")
        body = p.combined_text.strip()
        lines.append(body if body else "_（本页未提取到文字，请查看原页截图）_")
        lines.append("")

    return "\n".join(lines).strip() + "\n"


def _extract_supplement_pptx(
    resolved_file: Path,
    book_dir: Path,
    sup_pages_dir: Path,
    slug: str,
    sup_id: str,
    title: str | None,
    ocr_mode: Literal["auto", "always", "off"],
    ocr_engine: OcrEngine,
    render_pages: bool,
    render_dpi: int,
    extract_images: bool,
    progress_cb: Callable[[int, int, str], None] | None,
) -> tuple[str, SourceKind, list[PageContent], list[int], list[int]]:
    """Extract a `.pptx` supplement reusing native python-pptx and optional LibreOffice rendering."""
    prs = Presentation(str(resolved_file))
    resolved_title = (title or "").strip() or resolved_file.stem
    resolved_kind: SourceKind = "slides"

    slides = list(prs.slides)
    slide_count = len(slides)

    rendered_pages: dict[int, str] = {}
    if render_pages and slide_count > 0:
        if progress_cb:
            progress_cb(1, slide_count, "尝试通过 LibreOffice 渲染补充幻灯片原图")
        raw_rendered = _render_pptx_pages_via_soffice(
            pptx_path=resolved_file,
            pages_dir=sup_pages_dir,
            slide_count=slide_count,
            render_dpi=render_dpi,
        )
        rendered_pages = {
            slide_num: f"supplements/{sup_id}/{rel_path}"
            for slide_num, rel_path in raw_rendered.items()
        }

    seen_fig_hashes: set[str] = set()
    page_contents: list[PageContent] = []
    ocr_pages: list[int] = []
    formula_pages: list[int] = []
    fig_slug_prefix = f"{slug}_{sup_id}"

    for idx, slide in enumerate(slides, start=1):
        if progress_cb:
            progress_cb(idx, slide_count, f"解析补充幻灯片第 {idx}/{slide_count} 页")

        _slide_title, structured_text, image_blobs, raw_image_count = _extract_slide_structure(
            slide
        )
        text_chars = len(structured_text.strip())
        math_hits = count_math_symbols(structured_text)
        likely_scanned = text_chars < 40 and raw_image_count >= 1
        likely_formula_heavy = math_hits >= 4 or (raw_image_count >= 2 and text_chars < 650)

        figures: list[str] = []
        if extract_images and image_blobs:
            figures = _save_slide_images(
                image_blobs=image_blobs,
                slug=fig_slug_prefix,
                slide_num=idx,
                book_dir=book_dir,
                seen_hashes=seen_fig_hashes,
            )

        page_img_rel = rendered_pages.get(idx)
        ocr_text = ""
        ocr_used = "none"
        ocr_conf = 0.0

        need_page_ocr = page_img_rel is not None and (
            ocr_mode == "always" or (ocr_mode != "off" and text_chars < 40)
        )
        need_figure_ocr = (
            not need_page_ocr
            and page_img_rel is None
            and ocr_mode != "off"
            and text_chars < 40
            and len(figures) > 0
        )

        if need_page_ocr and page_img_rel:
            if progress_cb:
                progress_cb(idx, slide_count, f"补充幻灯片第 {idx}/{slide_count} 页执行离线 OCR")
            ocr_res = ocr_engine.recognize_file(book_dir / page_img_rel)
            ocr_text = ocr_res.text
            ocr_used = ocr_res.engine
            ocr_conf = ocr_res.avg_confidence
            ocr_pages.append(idx)
        elif need_figure_ocr:
            ocr_chunks: list[str] = []
            confs: list[float] = []
            for fig_rel in figures:
                ocr_res = ocr_engine.recognize_file(book_dir / fig_rel)
                if ocr_res.text.strip():
                    ocr_chunks.append(ocr_res.text.strip())
                    confs.append(ocr_res.avg_confidence)
                    ocr_used = ocr_res.engine
            if ocr_chunks:
                ocr_text = "\n\n".join(ocr_chunks)
                ocr_conf = round(sum(confs) / len(confs), 4) if confs else 0.0
                ocr_pages.append(idx)

        if likely_formula_heavy:
            formula_pages.append(idx)

        page_contents.append(
            PageContent(
                page=idx,
                text=structured_text,
                ocr_text=ocr_text.strip(),
                ocr_engine=ocr_used,
                ocr_confidence=ocr_conf,
                is_scanned=likely_scanned,
                has_formulas=likely_formula_heavy,
                page_image=page_img_rel,
                figures=figures,
            )
        )

    return resolved_title, resolved_kind, page_contents, ocr_pages, formula_pages


def _extract_supplement_pdf(
    resolved_file: Path,
    book_dir: Path,
    assets_dir: Path,
    slug: str,
    sup_id: str,
    title: str | None,
    ocr_mode: Literal["auto", "always", "off"],
    ocr_engine: OcrEngine,
    render_pages: bool,
    render_dpi: int,
    extract_images: bool,
    progress_cb: Callable[[int, int, str], None] | None,
) -> tuple[str, SourceKind, list[PageContent], list[int], list[int]]:
    """Extract a `.pdf` supplement with PyMuPDF, offline OCR, page rendering, and prefixed figures."""
    zoom = render_dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)
    fig_prefix = f"{slug}_{sup_id}"

    page_contents: list[PageContent] = []
    seen_fig_hashes: set[str] = set()
    ocr_pages: list[int] = []
    formula_pages: list[int] = []

    with fitz.open(resolved_file) as doc:
        resolved_title = (title or "").strip() or resolved_file.stem
        raw_toc = doc.get_toc(simple=True) or []
        toc_entries = [
            TocEntry(level=int(lvl), title=str(t).strip(), page=int(p))
            for lvl, t, p in raw_toc
            if str(t).strip()
        ]
        page_count = len(doc)
        resolved_kind = detect_pdf_source_kind(doc, toc_entries, page_count)

        for idx in range(page_count):
            page_num = idx + 1
            page = doc[idx]
            if progress_cb:
                progress_cb(page_num, page_count, f"解析补充资料第 {page_num}/{page_count} 页")

            page_info, text = inspect_page(page, page_num)
            need_ocr = ocr_mode == "always" or (
                ocr_mode == "auto" and (page_info.likely_scanned or page_info.text_chars < 60)
            )

            page_img_rel: str | None = None
            if render_pages or need_ocr:
                page_img_rel = f"supplements/{sup_id}/pages/page_{page_num:04d}.png"
                pix = page.get_pixmap(matrix=matrix, alpha=False)
                pix.save(str(book_dir / page_img_rel))

            ocr_text = ""
            ocr_used = "none"
            ocr_conf = 0.0
            if need_ocr and page_img_rel:
                if progress_cb:
                    progress_cb(
                        page_num, page_count, f"补充资料第 {page_num}/{page_count} 页执行离线 OCR"
                    )
                ocr_res = ocr_engine.recognize_file(book_dir / page_img_rel)
                ocr_text = ocr_res.text
                ocr_used = ocr_res.engine
                ocr_conf = ocr_res.avg_confidence
                ocr_pages.append(page_num)

            figures: list[str] = []
            if extract_images and not page_info.likely_scanned:
                figures = _extract_page_figures(
                    doc=doc,
                    page=page,
                    page_num=page_num,
                    assets_dir=assets_dir,
                    seen_hashes=seen_fig_hashes,
                    filename_prefix=fig_prefix,
                )

            if page_info.likely_formula_heavy:
                formula_pages.append(page_num)

            page_contents.append(
                PageContent(
                    page=page_num,
                    text=text.strip(),
                    ocr_text=ocr_text.strip(),
                    ocr_engine=ocr_used,
                    ocr_confidence=ocr_conf,
                    is_scanned=page_info.likely_scanned,
                    has_formulas=page_info.likely_formula_heavy,
                    page_image=page_img_rel,
                    figures=figures,
                )
            )

    return resolved_title, resolved_kind, page_contents, ocr_pages, formula_pages


def append_material_to_book(
    file_path: Path,
    books_dir: Path,
    notes_dir: Path | None,
    slug: str,
    target_chapter_id: str = "ch01",
    title: str | None = None,
    ocr_mode: Literal["auto", "always", "off"] = "auto",
    ocr_backend: Literal["auto", "rapidocr", "tesseract"] = "auto",
    render_pages: bool = True,
    render_dpi: int = 160,
    extract_images: bool = True,
    progress_cb: Callable[[int, int, str], None] | None = None,
    copy_source_pdf: bool = False,
    link_source: bool = True,
    cfg: AppConfig | None = None,
) -> tuple[BookMetadata, SupplementSource]:
    """Parse a supplementary `.pdf` or `.pptx` and attach it to an existing parsed book/slide deck.

    Never overwrites existing notes; saves rendered pages under `supplements/<sup_id>/pages/`,
    collision-free figures under `assets/{slug}_{sup_id}_...png`, `content.json`, and `content.md`.
    """
    resolved_file = file_path.expanduser().resolve()
    if not resolved_file.exists():
        raise FileNotFoundError(f"Supplement material not found: {resolved_file}")

    from .formats import (
        SUPPORTED_FORMATS_LABEL,
        SUPPORTED_SOURCE_EXTENSIONS,
        is_document_or_image_extension,
    )

    suffix = resolved_file.suffix.lower()
    if suffix not in SUPPORTED_SOURCE_EXTENSIONS:
        raise ValueError(
            f"Unsupported supplement format '{resolved_file.suffix}': supported formats are {SUPPORTED_FORMATS_LABEL}"
        )

    book_dir = books_dir / slug
    meta_path = book_dir / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"Book '{slug}' not found at {meta_path}")

    meta = BookMetadata.model_validate_json(meta_path.read_text(encoding="utf-8"))

    valid_chapter_ids = {ch.chapter_id for ch in meta.chapters}
    if target_chapter_id in valid_chapter_ids:
        resolved_chapter_id = target_chapter_id
    elif meta.chapters:
        resolved_chapter_id = meta.chapters[0].chapter_id
    else:
        resolved_chapter_id = target_chapter_id or "ch01"

    sup_id = _allocate_supplement_id(meta, book_dir)
    sup_dir = book_dir / "supplements" / sup_id
    sup_pages_dir = sup_dir / "pages"
    assets_dir = book_dir / "assets"
    for directory in (sup_dir, sup_pages_dir, assets_dir):
        directory.mkdir(parents=True, exist_ok=True)

    stored_source_path = resolved_file
    source_is_symlink = False
    dest_source = sup_dir / f"source{suffix}"
    if copy_source_pdf:
        if dest_source.is_symlink():
            dest_source.unlink()
        if resolved_file != dest_source:
            shutil.copy2(resolved_file, dest_source)
        stored_source_path = dest_source
        source_is_symlink = False
    elif link_source:
        source_is_symlink = create_symlink_or_copy(resolved_file, dest_source)
        stored_source_path = resolved_file if source_is_symlink else dest_source

    ocr_engine = OcrEngine(backend=ocr_backend)

    if suffix == ".pptx":
        resolved_title, resolved_kind, page_contents, ocr_pages, formula_pages = (
            _extract_supplement_pptx(
                resolved_file=resolved_file,
                book_dir=book_dir,
                sup_pages_dir=sup_pages_dir,
                slug=slug,
                sup_id=sup_id,
                title=title,
                ocr_mode=ocr_mode,
                ocr_engine=ocr_engine,
                render_pages=render_pages,
                render_dpi=render_dpi,
                extract_images=extract_images,
                progress_cb=progress_cb,
            )
        )
    elif is_document_or_image_extension(suffix):
        from .doc_extractor import extract_supplement_document

        resolved_title, resolved_kind, page_contents, ocr_pages, formula_pages = (
            extract_supplement_document(
                resolved_file=resolved_file,
                book_dir=book_dir,
                sup_pages_dir=sup_pages_dir,
                slug=slug,
                sup_id=sup_id,
                title=title,
                ocr_mode=ocr_mode,
                ocr_engine=ocr_engine,
                extract_images=extract_images,
                progress_cb=progress_cb,
            )
        )
    else:
        resolved_title, resolved_kind, page_contents, ocr_pages, formula_pages = (
            _extract_supplement_pdf(
                resolved_file=resolved_file,
                book_dir=book_dir,
                assets_dir=assets_dir,
                slug=slug,
                sup_id=sup_id,
                title=title,
                ocr_mode=ocr_mode,
                ocr_engine=ocr_engine,
                render_pages=render_pages,
                render_dpi=render_dpi,
                extract_images=extract_images,
                progress_cb=progress_cb,
            )
        )

    all_page_images = [p.page_image for p in page_contents if p.page_image]
    all_figures = [fig for p in page_contents for fig in p.figures]
    total_chars = sum(len(p.combined_text) for p in page_contents)

    json_rel = f"supplements/{sup_id}/content.json"
    dump_rel = f"supplements/{sup_id}/content.md"

    (book_dir / json_rel).write_text(
        json.dumps([p.model_dump() for p in page_contents], ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (book_dir / dump_rel).write_text(
        _render_supplement_markdown(
            book=meta,
            supplement_id=sup_id,
            title=resolved_title,
            file_name=resolved_file.name,
            source_kind=resolved_kind,
            target_chapter_id=resolved_chapter_id,
            pages=page_contents,
            ocr_pages=ocr_pages,
            formula_pages=formula_pages,
        ),
        encoding="utf-8",
    )

    # Mirror newly extracted supplement figures cleanly without touching `.md` notes:
    # - When `obsidian_direct` is active, symlink directly into the Obsidian target `assets/` dir
    #   and NEVER write into repo-local `notes/`.
    # - Otherwise, only mirror to local `notes/<slug>/assets/` when that local notes dir already exists.
    if all_figures:
        if _is_obsidian_direct(cfg):
            from ai_learning.notes.manager import resolve_book_notes_dir_from_meta

            target_notes_dir = resolve_book_notes_dir_from_meta(
                meta, notes_dir or Path("notes"), cfg=cfg
            )
            dst_assets = target_notes_dir / "assets"
            dst_assets.mkdir(parents=True, exist_ok=True)
            for fig_rel in all_figures:
                src_fig = book_dir / fig_rel
                if src_fig.is_file():
                    create_symlink_or_copy(src_fig, dst_assets / src_fig.name)
        elif notes_dir is not None:
            local_book_notes = notes_dir / slug
            if local_book_notes.exists() and local_book_notes.is_dir():
                dst_assets = local_book_notes / "assets"
                dst_assets.mkdir(parents=True, exist_ok=True)
                for fig_rel in all_figures:
                    src_fig = book_dir / fig_rel
                    if src_fig.is_file():
                        create_symlink_or_copy(src_fig, dst_assets / src_fig.name)

    now = datetime.now(timezone.utc).isoformat()
    supplement = SupplementSource(
        supplement_id=sup_id,
        file_name=resolved_file.name,
        title=resolved_title,
        source_kind=resolved_kind,
        source_path=str(stored_source_path),
        source_is_symlink=source_is_symlink,
        target_chapter_id=resolved_chapter_id,
        page_count=len(page_contents),
        dump_rel=dump_rel,
        json_rel=json_rel,
        page_images=all_page_images,
        figures=all_figures,
        ocr_pages=ocr_pages,
        formula_heavy_pages=formula_pages,
        char_count=total_chars,
        added_at=now,
    )

    meta.supplements.append(supplement)
    meta.updated_at = now
    meta_path.write_text(meta.model_dump_json(indent=2), encoding="utf-8")
    return meta, supplement
