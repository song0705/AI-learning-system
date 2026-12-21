"""Native PowerPoint (`.pptx`) slide inspection, structured text/table/notes extraction, and optional rendering."""

from __future__ import annotations

import hashlib
import io
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator, Literal

import pymupdf as fitz  # PyMuPDF
from PIL import Image
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE

from ai_learning.config import AppConfig
from .extractor import (
    BookMetadata,
    ChapterContent,
    ChapterMeta,
    PageContent,
    TemplateProfile,
    _render_chapter_markdown,
    _resolve_document_title,
    create_symlink_or_copy,
    infer_template_profile,
    resolve_unique_note_filename,
    sanitize_filename,
    slugify_book_name,
)
from .inspector import (
    ChapterProposal,
    PageInspection,
    PdfInspectionReport,
    SourceKind,
    SourceKindOption,
    count_math_symbols,
)
from .ocr import OcrEngine

logger = logging.getLogger(__name__)

MIN_PPTX_IMAGE_WIDTH = 100
MIN_PPTX_IMAGE_HEIGHT = 70


def _safe_shape_type(shape: Any) -> Any:
    """Safely read `shape.shape_type`, returning None for unrecognized python-pptx shapes."""
    try:
        return shape.shape_type
    except (AttributeError, NotImplementedError):
        return None


def _iter_shapes(shapes: Any) -> Iterator[Any]:
    """Yield leaf shapes recursively so grouped shapes are extracted cleanly."""
    for shape in shapes:
        if _safe_shape_type(shape) == MSO_SHAPE_TYPE.GROUP and hasattr(shape, "shapes"):
            yield from _iter_shapes(shape.shapes)
        else:
            yield shape


def _table_to_markdown(table: Any) -> str:
    """Convert a python-pptx table into a clean GitHub-Flavored Markdown table."""
    rows: list[list[str]] = []
    for row in table.rows:
        cells: list[str] = []
        for cell in row.cells:
            cell_text = " ".join(
                line.strip() for line in (cell.text or "").splitlines() if line.strip()
            )
            cell_text = cell_text.replace("|", "\\|")
            cells.append(cell_text)
        if any(cells):
            rows.append(cells)

    if not rows:
        return ""

    col_count = max(len(r) for r in rows)
    normalized = [r + [""] * (col_count - len(r)) for r in rows]
    header = "| " + " | ".join(normalized[0]) + " |"
    sep = "| " + " | ".join(["---"] * col_count) + " |"
    body = ["| " + " | ".join(r) + " |" for r in normalized[1:]]
    return "\n".join([header, sep, *body])


def _extract_speaker_notes(slide: Any) -> str:
    """Safely extract speaker notes text from a slide without mutating the presentation."""
    if not getattr(slide, "has_notes_slide", False):
        return ""
    try:
        notes_slide = slide.notes_slide
        if notes_slide is None or notes_slide.notes_text_frame is None:
            return ""
        return (notes_slide.notes_text_frame.text or "").strip()
    except Exception:
        return ""


def _extract_slide_structure(slide: Any) -> tuple[str, str, list[bytes], int]:
    """Extract slide title, structured markdown body (bullets + tables + notes), image blobs, and image count."""
    title_shape = getattr(slide.shapes, "title", None)
    title_shape_id = getattr(title_shape, "shape_id", None) if title_shape is not None else None

    slide_title = ""
    if title_shape is not None and getattr(title_shape, "has_text_frame", False):
        slide_title = " ".join(
            p.text.strip() for p in title_shape.text_frame.paragraphs if p.text.strip()
        ).strip()

    sections: list[str] = []
    if slide_title:
        sections.append(f"### {slide_title}")

    image_blobs: list[bytes] = []
    raw_image_count = 0

    for shape in _iter_shapes(slide.shapes):
        if title_shape_id is not None and getattr(shape, "shape_id", None) == title_shape_id:
            continue

        if getattr(shape, "has_table", False):
            md_table = _table_to_markdown(shape.table)
            if md_table:
                sections.append(md_table)
            continue

        if getattr(shape, "has_text_frame", False):
            bullet_lines: list[str] = []
            for para in shape.text_frame.paragraphs:
                line = (para.text or "").strip()
                if not line:
                    continue
                level = getattr(para, "level", 0) or 0
                indent = "  " * max(0, int(level))
                bullet_lines.append(f"{indent}- {line}")
            if bullet_lines:
                sections.append("\n".join(bullet_lines))

        is_picture = _safe_shape_type(shape) == MSO_SHAPE_TYPE.PICTURE
        if not is_picture:
            try:
                is_picture = hasattr(shape, "image")
            except Exception:
                is_picture = False
        if is_picture:
            try:
                img_obj = shape.image
                blob = img_obj.blob
                if blob:
                    raw_image_count += 1
                    image_blobs.append(blob)
            except Exception:
                pass

    speaker_notes = _extract_speaker_notes(slide)
    if speaker_notes:
        sections.append(f"[讲者备注]\n{speaker_notes}")

    structured_text = "\n\n".join(sections).strip()
    return slide_title, structured_text, image_blobs, raw_image_count


def _save_slide_images(
    image_blobs: list[bytes],
    slug: str,
    slide_num: int,
    book_dir: Path,
    seen_hashes: set[str],
    min_width: int = MIN_PPTX_IMAGE_WIDTH,
    min_height: int = MIN_PPTX_IMAGE_HEIGHT,
) -> list[str]:
    """Convert embedded slide pictures to PNG via Pillow, skipping tiny decorative icons."""
    saved: list[str] = []
    fig_idx = 0

    for blob in image_blobs:
        try:
            with Image.open(io.BytesIO(blob)) as img:
                if img.width < min_width or img.height < min_height:
                    continue
                if img.mode not in ("RGB", "RGBA", "L", "LA"):
                    converted = img.convert("RGB")
                else:
                    converted = img
                buf = io.BytesIO()
                converted.save(buf, format="PNG")
                png_bytes = buf.getvalue()
        except Exception:
            continue

        digest = hashlib.sha1(png_bytes).hexdigest()[:16]
        if digest in seen_hashes:
            continue
        seen_hashes.add(digest)

        fig_idx += 1
        rel_name = f"assets/{slug}_s{slide_num:03d}_fig{fig_idx:02d}.png"
        (book_dir / rel_name).write_bytes(png_bytes)
        saved.append(rel_name)

    return saved


_MACOS_CJK_FONTCONFIG_TEMPLATE = """<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/System/Library/Fonts</dir>
  <dir>/System/Library/Fonts/Supplemental</dir>
  <dir>/System/Library/AssetsV2/com_apple_MobileAsset_Font8</dir>
  <dir>/System/Library/AssetsV2/com_apple_MobileAsset_Font7</dir>
  <dir>/Library/Fonts</dir>
  <dir>~/Library/Fonts</dir>
  <dir prefix="xdg">fonts</dir>
  <cachedir>{cache_dir}</cachedir>

  <alias><family>微软雅黑</family><prefer><family>PingFang SC</family><family>Source Han Sans SC</family><family>Heiti SC</family><family>STHeiti</family></prefer></alias>
  <alias><family>Microsoft YaHei</family><prefer><family>PingFang SC</family><family>Source Han Sans SC</family><family>Heiti SC</family><family>STHeiti</family></prefer></alias>
  <alias><family>Microsoft YaHei UI</family><prefer><family>PingFang SC</family><family>Source Han Sans SC</family><family>Heiti SC</family></prefer></alias>
  <alias><family>等线</family><prefer><family>PingFang SC</family><family>Heiti SC</family><family>STHeiti</family></prefer></alias>
  <alias><family>DengXian</family><prefer><family>PingFang SC</family><family>Heiti SC</family><family>STHeiti</family></prefer></alias>
  <alias><family>黑体</family><prefer><family>Heiti SC</family><family>STHeiti</family><family>PingFang SC</family></prefer></alias>
  <alias><family>SimHei</family><prefer><family>Heiti SC</family><family>STHeiti</family><family>PingFang SC</family></prefer></alias>
  <alias><family>宋体</family><prefer><family>Songti SC</family><family>STSong</family><family>Source Han Serif CN</family><family>PingFang SC</family></prefer></alias>
  <alias><family>SimSun</family><prefer><family>Songti SC</family><family>STSong</family><family>Source Han Serif CN</family><family>PingFang SC</family></prefer></alias>
  <alias><family>新宋体</family><prefer><family>Songti SC</family><family>STSong</family><family>Source Han Serif CN</family></prefer></alias>
  <alias><family>NSimSun</family><prefer><family>Songti SC</family><family>STSong</family><family>Source Han Serif CN</family></prefer></alias>
  <alias><family>楷体</family><prefer><family>Kaiti SC</family><family>STKaiti</family><family>Songti SC</family></prefer></alias>
  <alias><family>KaiTi</family><prefer><family>Kaiti SC</family><family>STKaiti</family><family>Songti SC</family></prefer></alias>
  <alias><family>楷体_GB2312</family><prefer><family>Kaiti SC</family><family>STKaiti</family><family>Songti SC</family></prefer></alias>
  <alias><family>仿宋</family><prefer><family>STFangsong</family><family>Songti SC</family></prefer></alias>
  <alias><family>FangSong</family><prefer><family>STFangsong</family><family>Songti SC</family></prefer></alias>
  <alias><family>仿宋_GB2312</family><prefer><family>STFangsong</family><family>Songti SC</family></prefer></alias>
  <alias><family>sans-serif</family><prefer><family>PingFang SC</family><family>Heiti SC</family><family>Arial</family></prefer></alias>
  <alias><family>serif</family><prefer><family>Songti SC</family><family>Source Han Serif CN</family><family>Times New Roman</family></prefer></alias>
</fontconfig>
"""


def _build_soffice_env(tmp_dir: Path) -> dict[str, str]:
    """Build subprocess environment ensuring LibreOffice sees macOS system CJK fonts."""
    env = os.environ.copy()
    if sys.platform == "darwin" and not env.get("FONTCONFIG_FILE"):
        cache_dir = Path(tempfile.gettempdir()) / "ai_learning_fontconfig_cache"
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
        except OSError:
            cache_dir = tmp_dir / "fc_cache"
            cache_dir.mkdir(parents=True, exist_ok=True)
        fc_path = tmp_dir / "fonts.conf"
        fc_path.write_text(
            _MACOS_CJK_FONTCONFIG_TEMPLATE.format(cache_dir=cache_dir.as_posix()),
            encoding="utf-8",
        )
        env["FONTCONFIG_FILE"] = str(fc_path)
    return env


def _render_pptx_pages_via_soffice(
    pptx_path: Path,
    pages_dir: Path,
    slide_count: int,
    render_dpi: int = 160,
    timeout_seconds: int = 90,
) -> dict[int, str]:
    """Optionally convert `.pptx` -> PDF via LibreOffice (`soffice`) and render PNGs with PyMuPDF.

    Degrades gracefully to `{}` if LibreOffice is unavailable or conversion fails.
    """
    soffice_bin = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice_bin or slide_count <= 0:
        return {}

    rendered: dict[int, str] = {}
    try:
        with tempfile.TemporaryDirectory(prefix="study_pptx_") as tmp_dir_str:
            tmp_dir = Path(tmp_dir_str)
            soffice_env = _build_soffice_env(tmp_dir)
            proc = subprocess.run(
                [
                    soffice_bin,
                    "--headless",
                    "--convert-to",
                    "pdf",
                    "--outdir",
                    str(tmp_dir),
                    str(pptx_path),
                ],
                capture_output=True,
                text=True,
                check=False,
                timeout=timeout_seconds,
                env=soffice_env,
            )
            if proc.returncode != 0:
                logger.warning(
                    "LibreOffice conversion failed (exit %s): %s",
                    proc.returncode,
                    proc.stderr.strip(),
                )
                return {}

            pdf_candidates = list(tmp_dir.glob("*.pdf"))
            if not pdf_candidates:
                return {}

            zoom = render_dpi / 72.0
            matrix = fitz.Matrix(zoom, zoom)
            with fitz.open(pdf_candidates[0]) as doc:
                limit = min(len(doc), slide_count)
                for idx in range(limit):
                    slide_num = idx + 1
                    rel_path = f"pages/page_{slide_num:04d}.png"
                    pix = doc[idx].get_pixmap(matrix=matrix, alpha=False)
                    pix.save(str(pages_dir.parent / rel_path))
                    rendered[slide_num] = rel_path
    except Exception as exc:
        logger.warning("Skipping PPTX slide PNG rendering via LibreOffice: %s", exc)
        return {}

    return rendered


def inspect_pptx(
    pptx_path: Path,
    source_kind: SourceKindOption = "auto",
) -> PdfInspectionReport:
    """Inspect a `.pptx` slide deck and return a unified `PdfInspectionReport`."""
    resolved = pptx_path.expanduser().resolve()
    if not resolved.exists():
        raise FileNotFoundError(f"PPTX file not found: {resolved}")

    prs = Presentation(str(resolved))
    core_props = prs.core_properties
    resolved_title = (core_props.title or "").strip() or resolved.stem
    author = (core_props.author or "").strip()
    resolved_kind: SourceKind = "slides" if source_kind == "auto" else source_kind

    pages: list[PageInspection] = []
    for idx, slide in enumerate(prs.slides, start=1):
        _title, text, _blobs, image_count = _extract_slide_structure(slide)
        stripped = text.strip()
        text_chars = len(stripped)
        math_hits = count_math_symbols(stripped)
        likely_scanned = text_chars < 40 and image_count >= 1
        likely_formula_heavy = math_hits >= 4 or (image_count >= 2 and text_chars < 650)

        pages.append(
            PageInspection(
                page=idx,
                text_chars=text_chars,
                image_count=image_count,
                drawing_count=0,
                math_symbol_hits=math_hits,
                likely_scanned=likely_scanned,
                likely_formula_heavy=likely_formula_heavy,
            )
        )

    slide_count = len(pages)
    scanned_pages = [p.page for p in pages if p.likely_scanned]
    formula_pages = [p.page for p in pages if p.likely_formula_heavy]
    scanned_ratio = round(len(scanned_pages) / slide_count, 3) if slide_count else 0.0
    formula_ratio = round(len(formula_pages) / slide_count, 3) if slide_count else 0.0
    rec_ocr: Literal["auto", "always", "off"] = "always" if scanned_ratio >= 0.7 else "auto"

    proposals = (
        [
            ChapterProposal(
                chapter_id="ch01",
                index=1,
                title=resolved_title,
                start_page=1,
                end_page=slide_count,
                source="slides" if resolved_kind == "slides" else "single_chapter",
            )
        ]
        if slide_count > 0
        else []
    )

    return PdfInspectionReport(
        pdf_path=str(resolved),
        file_name=resolved.name,
        file_size_bytes=resolved.stat().st_size,
        page_count=slide_count,
        title=resolved_title,
        author=author,
        source_kind=resolved_kind,
        has_toc=False,
        toc=[],
        scanned_pages=scanned_pages,
        formula_heavy_pages=formula_pages,
        scanned_ratio=scanned_ratio,
        formula_ratio=formula_ratio,
        recommended_ocr_mode=rec_ocr,
        proposed_chapters=proposals,
        pages=pages,
    )


def extract_pptx(
    pptx_path: Path,
    books_dir: Path,
    notes_dir: Path | None = None,
    book_slug: str | None = None,
    book_title: str | None = None,
    subject: str = "未分类",
    course: str = "",
    template_profile: TemplateProfile | None = None,
    ocr_mode: Literal["auto", "always", "off"] = "auto",
    ocr_backend: Literal["auto", "rapidocr", "tesseract"] = "auto",
    render_pages: bool = True,
    render_dpi: int = 160,
    extract_images: bool = True,
    copy_source_file: bool = False,
    progress_cb: Callable[[int, int, str], None] | None = None,
    source_kind: SourceKindOption = "auto",
    link_source: bool = True,
    cfg: AppConfig | None = None,
) -> BookMetadata:
    """Parse a `.pptx` deck into one cohesive study chapter with tables, speaker notes, and figures."""
    resolved_pptx = pptx_path.expanduser().resolve()
    if not resolved_pptx.exists():
        raise FileNotFoundError(f"PPTX not found: {resolved_pptx}")

    slug = slugify_book_name(book_slug or resolved_pptx.name)
    book_dir = books_dir / slug
    pages_dir = book_dir / "pages"
    assets_dir = book_dir / "assets"
    chapters_dir = book_dir / "chapters"

    for d in (book_dir, pages_dir, assets_dir, chapters_dir):
        d.mkdir(parents=True, exist_ok=True)

    stored_source_path = resolved_pptx
    source_is_symlink = False
    source_ext = resolved_pptx.suffix.lower() or ".pptx"
    dest_file = book_dir / f"source{source_ext}"
    if copy_source_file:
        if dest_file.is_symlink():
            dest_file.unlink()
        if resolved_pptx != dest_file:
            shutil.copy2(resolved_pptx, dest_file)
        stored_source_path = dest_file
        source_is_symlink = False
    elif link_source:
        source_is_symlink = create_symlink_or_copy(resolved_pptx, dest_file)
        stored_source_path = resolved_pptx if source_is_symlink else dest_file

    resolved_subject = (subject or "").strip() or "未分类"
    resolved_course = (course or "").strip()

    prs = Presentation(str(resolved_pptx))
    core_props = prs.core_properties
    resolved_kind: SourceKind = "slides" if source_kind == "auto" else source_kind
    resolved_title = _resolve_document_title(
        explicit_title=book_title,
        metadata_title=core_props.title,
        file_path=resolved_pptx,
        source_kind=resolved_kind,
    )
    author = (core_props.author or "").strip()

    slides = list(prs.slides)
    slide_count = len(slides)

    rendered_pages: dict[int, str] = {}
    if render_pages and slide_count > 0:
        if progress_cb:
            progress_cb(1, slide_count, "尝试通过 LibreOffice 渲染幻灯片原图")
        rendered_pages = _render_pptx_pages_via_soffice(
            pptx_path=resolved_pptx,
            pages_dir=pages_dir,
            slide_count=slide_count,
            render_dpi=render_dpi,
        )

    ocr_engine = OcrEngine(backend=ocr_backend)
    seen_fig_hashes: set[str] = set()
    page_contents: list[PageContent] = []
    ocr_pages: list[int] = []
    formula_pages: list[int] = []

    for idx, slide in enumerate(slides, start=1):
        if progress_cb:
            progress_cb(idx, slide_count, f"解析第 {idx}/{slide_count} 页幻灯片")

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
                slug=slug,
                slide_num=idx,
                book_dir=book_dir,
                seen_hashes=seen_fig_hashes,
            )

        page_img_rel = rendered_pages.get(idx)
        ocr_text = ""
        ocr_used = "none"
        ocr_conf = 0.0

        need_page_ocr = (
            page_img_rel is not None
            and (
                ocr_mode == "always"
                or (ocr_mode != "off" and text_chars < 40)
            )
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
                progress_cb(idx, slide_count, f"第 {idx}/{slide_count} 页幻灯片执行离线 OCR")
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

    chapters_meta: list[ChapterMeta] = []
    if slide_count > 0:
        ch_figures: list[str] = []
        ch_page_images: list[str] = []
        ch_scanned: list[int] = []
        ch_formulas: list[int] = []
        total_chars = 0

        for p in page_contents:
            ch_figures.extend(p.figures)
            if p.page_image:
                ch_page_images.append(p.page_image)
            if p.is_scanned:
                ch_scanned.append(p.page)
            if p.has_formulas:
                ch_formulas.append(p.page)
            total_chars += len(p.combined_text)

        base_note_filename = f"{sanitize_filename(resolved_title)}.md"
        note_filename = (
            resolve_unique_note_filename(
                books_dir=books_dir,
                subject=resolved_subject,
                course=resolved_course,
                slug=slug,
                desired_filename=base_note_filename,
            )
            if resolved_kind in ("slides", "single_chapter")
            else base_note_filename
        )
        ch_meta = ChapterMeta(
            chapter_id="ch01",
            index=1,
            title=resolved_title,
            start_page=1,
            end_page=slide_count,
            note_filename=note_filename,
            source="slides" if resolved_kind == "slides" else "single_chapter",
            scanned_pages=ch_scanned,
            formula_heavy_pages=ch_formulas,
            figures=ch_figures,
            page_images=ch_page_images,
            char_count=total_chars,
        )
        chapters_meta.append(ch_meta)

        ch_content = ChapterContent(book_slug=slug, chapter=ch_meta, pages=page_contents)
        (chapters_dir / f"{ch_meta.chapter_id}.json").write_text(
            ch_content.model_dump_json(indent=2),
            encoding="utf-8",
        )
        (chapters_dir / f"{ch_meta.chapter_id}.md").write_text(
            _render_chapter_markdown(
                resolved_title, ch_meta, page_contents, source_kind=resolved_kind
            ),
            encoding="utf-8",
        )

    now = datetime.now(timezone.utc).isoformat()
    meta_path = book_dir / "meta.json"
    created_at = now
    if meta_path.exists():
        try:
            old = json.loads(meta_path.read_text(encoding="utf-8"))
            created_at = old.get("created_at", now)
        except Exception:
            pass

    resolved_template: TemplateProfile = (
        template_profile
        if template_profile is not None
        else infer_template_profile(resolved_subject, resolved_course, resolved_title)
    )

    book_meta = BookMetadata(
        slug=slug,
        title=resolved_title,
        author=author,
        subject=resolved_subject,
        course=resolved_course,
        template_profile=resolved_template,
        source_kind=resolved_kind,
        source_pdf=str(stored_source_path),
        source_is_symlink=source_is_symlink,
        file_name=resolved_pptx.name,
        page_count=slide_count,
        ocr_mode=ocr_mode,
        ocr_pages=ocr_pages,
        formula_heavy_pages=formula_pages,
        has_toc=False,
        created_at=created_at,
        updated_at=now,
        chapters=chapters_meta,
    )
    meta_path.write_text(book_meta.model_dump_json(indent=2), encoding="utf-8")
    return book_meta
