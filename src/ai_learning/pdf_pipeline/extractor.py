"""Extract PDF/PPTX text, run offline OCR on scanned pages, crop figures, and split into chapters."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Literal

import pymupdf as fitz  # PyMuPDF
from pydantic import BaseModel, Field

from ai_learning.config import AppConfig
from .inspector import (
    SourceKind,
    SourceKindOption,
    TocEntry,
    detect_pdf_source_kind,
    inspect_page,
    propose_chapters,
)
from .ocr import OcrEngine


TemplateProfile = Literal["stem_math", "cs_engineering", "concept_memory"]

PRESET_SUBJECTS: list[str] = [
    "高等数学",
    "线性代数",
    "概率统计",
    "数据结构与算法",
    "操作系统",
    "计算机网络",
    "数据库系统",
    "计算机组成原理",
    "机器学习",
    "深度学习",
    "编译原理",
    "大学物理",
    "信号与系统",
    "微观经济学",
    "英语",
    "未分类",
]

TEMPLATE_PROFILES: list[dict[str, str]] = [
    {
        "id": "stem_math",
        "label": "数理推导类",
        "desc": "适用于高数、线代、概率、物理、信号、电路等学科，突出定理证明、公式推导与典型题型。",
    },
    {
        "id": "cs_engineering",
        "label": "计算机与工程类",
        "desc": "适用于操作系统、数据库、计网、数据结构、机器学习等学科，突出架构图、核心算法、伪代码与权衡对比。",
    },
    {
        "id": "concept_memory",
        "label": "概念记忆类",
        "desc": "适用于经管、医学、生物、心理、法学、英语等学科，突出概念辨析表、思维导图、案例分析与高频问答。",
    },
]

_CS_SPECIFIC_KEYWORDS: tuple[str, ...] = (
    "数据库",
    "操作系统",
    "计算机网络",
    "计算机组成",
    "体系结构",
    "数据结构",
    "算法",
    "编译原理",
    "编译",
    "机器学习",
    "深度学习",
    "人工智能",
    "软件工程",
    "分布式",
    "编程语言",
    "嵌入式",
    "计算机",
    "软件",
    "编程",
    "网络",
    "database",
    "operating system",
    "computer network",
    "computer architecture",
    "data structure",
    "algorithm",
    "compiler",
    "machine learning",
    "deep learning",
    "artificial intelligence",
    "software engineering",
    "distributed",
    "programming",
    "embedded",
)

_CONCEPT_MEMORY_KEYWORDS: tuple[str, ...] = (
    "经济",
    "金融",
    "管理",
    "经管",
    "会计",
    "生物",
    "医学",
    "解剖",
    "生理",
    "药理",
    "心理",
    "法学",
    "法律",
    "政治",
    "历史",
    "社会",
    "社科",
    "语言",
    "英语",
    "语文",
    "文学",
    "哲学",
    "economics",
    "finance",
    "management",
    "accounting",
    "biology",
    "medicine",
    "anatomy",
    "psychology",
    "law",
    "politics",
    "history",
    "sociology",
    "language",
    "english",
    "philosophy",
)

_STEM_MATH_KEYWORDS: tuple[str, ...] = (
    "高等数学",
    "微积分",
    "线性代数",
    "线代",
    "概率",
    "数理统计",
    "统计",
    "离散数学",
    "数学分析",
    "复变函数",
    "数学",
    "大学物理",
    "物理",
    "力学",
    "电磁",
    "光学",
    "热力学",
    "量子",
    "信号与系统",
    "信号",
    "电路",
    "控制",
    "化学",
    "calculus",
    "linear algebra",
    "probability",
    "statistics",
    "physics",
    "mechanics",
    "electromagnet",
    "signal",
    "circuit",
    "control",
    "chemistry",
    "math",
)

_CS_FALLBACK_KEYWORDS: tuple[str, ...] = (
    "系统",
    "电子",
    "工程",
    "system",
    "electronic",
    "engineering",
)


def infer_template_profile(
    subject: str,
    course: str = "",
    title: str = "",
) -> TemplateProfile:
    """Infer the best discipline note template profile from concrete subject, optional course, and book title."""
    candidates: list[str] = []
    clean_subject = (subject or "").strip()
    if clean_subject and clean_subject != "未分类":
        candidates.append(clean_subject.lower())
    clean_course = (course or "").strip()
    if clean_course:
        candidates.append(clean_course.lower())
    clean_title = (title or "").strip()
    if clean_title:
        candidates.append(clean_title.lower())

    for text in candidates:
        if any(kw in text for kw in _CS_SPECIFIC_KEYWORDS):
            return "cs_engineering"
        if any(kw in text for kw in _CONCEPT_MEMORY_KEYWORDS):
            return "concept_memory"
        if any(kw in text for kw in _STEM_MATH_KEYWORDS):
            return "stem_math"
        if any(kw in text for kw in _CS_FALLBACK_KEYWORDS):
            return "cs_engineering"

    return "stem_math"


class PageContent(BaseModel):
    page: int
    text: str = ""
    ocr_text: str = ""
    ocr_engine: str = "none"
    ocr_confidence: float = 0.0
    is_scanned: bool = False
    has_formulas: bool = False
    page_image: str | None = None
    figures: list[str] = Field(default_factory=list)

    @property
    def combined_text(self) -> str:
        t = self.text.strip()
        o = self.ocr_text.strip()
        if t and o:
            if o in t:
                return t
            if t in o:
                return o
            return f"{t}\n\n[OCR补充]\n{o}"
        return o or t


class ChapterMeta(BaseModel):
    chapter_id: str
    index: int
    title: str
    start_page: int
    end_page: int
    note_filename: str
    source: str = "chunk"
    scanned_pages: list[int] = Field(default_factory=list)
    formula_heavy_pages: list[int] = Field(default_factory=list)
    figures: list[str] = Field(default_factory=list)
    page_images: list[str] = Field(default_factory=list)
    char_count: int = 0


class ChapterContent(BaseModel):
    book_slug: str
    chapter: ChapterMeta
    pages: list[PageContent] = Field(default_factory=list)


class SupplementSource(BaseModel):
    supplement_id: str
    file_name: str
    title: str
    source_kind: SourceKind
    source_path: str = ""
    source_is_symlink: bool = False
    target_chapter_id: str = "ch01"
    page_count: int
    dump_rel: str
    json_rel: str
    page_images: list[str] = Field(default_factory=list)
    figures: list[str] = Field(default_factory=list)
    ocr_pages: list[int] = Field(default_factory=list)
    formula_heavy_pages: list[int] = Field(default_factory=list)
    char_count: int = 0
    added_at: str


class BookMetadata(BaseModel):
    slug: str
    title: str
    author: str = ""
    subject: str = "未分类"
    course: str = ""
    source_folder: str = ""
    template_profile: TemplateProfile = "stem_math"
    source_kind: SourceKind = "textbook"
    source_pdf: str
    source_is_symlink: bool = False
    file_name: str
    page_count: int
    ocr_mode: str = "auto"
    ocr_pages: list[int] = Field(default_factory=list)
    formula_heavy_pages: list[int] = Field(default_factory=list)
    has_toc: bool = False
    created_at: str
    updated_at: str
    chapters: list[ChapterMeta] = Field(default_factory=list)
    supplements: list[SupplementSource] = Field(default_factory=list)


def _is_obsidian_direct(cfg: AppConfig | None) -> bool:
    """Return True when `cfg` is in `obsidian_direct` mode with an existing vault directory."""
    if cfg is None or cfg.storage_mode != "obsidian_direct":
        return False
    vault_str = (cfg.obsidian_vault_path or "").strip()
    if not vault_str:
        return False
    try:
        vault = Path(vault_str).expanduser()
        return vault.exists() and vault.is_dir()
    except OSError:
        return False


def create_symlink_or_copy(src: Path, dst: Path) -> bool:
    """Create a zero-copy symlink at `dst` -> `src`, falling back to `shutil.copy2` on `OSError`.

    Returns `True` when `dst` is a symlink pointing to `src`, or `False` when copied or already the same file.
    """
    resolved_src = src.expanduser().resolve()
    dst.parent.mkdir(parents=True, exist_ok=True)

    if dst.is_symlink():
        try:
            if dst.resolve(strict=True) == resolved_src:
                return True
        except OSError:
            pass
        dst.unlink()
    elif dst.exists():
        try:
            if dst.resolve() == resolved_src:
                return False
        except OSError:
            pass
        dst.unlink()

    try:
        os.symlink(resolved_src, dst)
        return True
    except OSError:
        shutil.copy2(resolved_src, dst)
        return False


def slugify_book_name(name: str) -> str:
    """Create a clean filesystem-safe slug while preserving Chinese characters."""
    from .formats import strip_known_extension

    stem = strip_known_extension(name)
    cleaned = re.sub(r'[\\/:*?"<>|\s]+', "-", stem.strip())
    cleaned = re.sub(r"[^\w\u4e00-\u9fff\-]+", "", cleaned)
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-_")
    return cleaned[:80] or "untitled-book"


def sanitize_filename(name: str, max_len: int = 72, fallback: str = "未命名章节") -> str:
    """Sanitize a title or folder name for cross-platform Obsidian Markdown paths."""
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", name.strip())
    cleaned = re.sub(r"\s+", "-", cleaned).strip(".- ")
    return (cleaned[:max_len].rstrip(".- ") or fallback)


_GENERIC_METADATA_TITLES: frozenset[str] = frozenset(
    {
        "untitled",
        "document",
        "presentation",
        "powerpoint presentation",
        "microsoft powerpoint",
        "microsoft word",
        "slide 1",
        "slides",
        "幻灯片",
        "幻灯片 1",
        "演示文稿",
        "未命名",
        "文档",
        "课件",
    }
)
_GENERIC_METADATA_PREFIXES: tuple[str, ...] = (
    "microsoft powerpoint",
    "microsoft word",
    "powerpoint",
    "wps",
)


def _is_generic_metadata_title(raw_title: str) -> bool:
    """Return True when embedded PDF/PPTX metadata title looks like a generic template placeholder."""
    clean = (raw_title or "").strip()
    if not clean:
        return True
    lower = clean.lower()
    if lower in _GENERIC_METADATA_TITLES:
        return True
    if any(lower.startswith(prefix) for prefix in _GENERIC_METADATA_PREFIXES):
        return True
    if clean.endswith(("课件", "演示文稿")) and len(clean) <= 12:
        return True
    return False


def _resolve_document_title(
    explicit_title: str | None,
    metadata_title: str | None,
    file_path: Path,
    source_kind: SourceKind,
) -> str:
    """Resolve clean document title, preferring filename stem for slides/single_chapter to avoid template collisions."""
    clean_explicit = (explicit_title or "").strip()
    if clean_explicit:
        return clean_explicit

    stem = file_path.stem.strip()
    clean_meta = (metadata_title or "").strip()

    if source_kind in ("slides", "single_chapter"):
        return stem or clean_meta or "未命名资料"

    if clean_meta and not _is_generic_metadata_title(clean_meta):
        return clean_meta
    return stem or clean_meta or "未命名资料"


def resolve_unique_note_filename(
    books_dir: Path,
    subject: str,
    course: str,
    slug: str,
    desired_filename: str,
    *,
    exclude_slugs: set[str] | None = None,
) -> str:
    """Ensure `desired_filename` does not collide with another slides/single_chapter book in the same subject."""
    clean_desired = Path(desired_filename).name
    if not clean_desired.endswith(".md"):
        clean_desired += ".md"

    target_subject = sanitize_filename((subject or "").strip() or "未分类", fallback="未分类")
    course_clean = (course or "").strip()
    target_course = sanitize_filename(course_clean, fallback=course_clean) if course_clean else ""
    excluded = {slug} | (exclude_slugs or set())

    claimed: set[str] = set()
    if books_dir.exists():
        for book_dir in books_dir.iterdir():
            if not book_dir.is_dir() or book_dir.name in excluded:
                continue
            meta_path = book_dir / "meta.json"
            if not meta_path.is_file():
                continue
            try:
                other = BookMetadata.model_validate_json(meta_path.read_text(encoding="utf-8"))
            except Exception:
                continue
            if other.slug in excluded:
                continue
            if other.source_kind not in ("slides", "single_chapter"):
                continue
            other_subject = sanitize_filename(
                (other.subject or "").strip() or "未分类", fallback="未分类"
            )
            other_course_raw = (other.course or "").strip()
            other_course = (
                sanitize_filename(other_course_raw, fallback=other_course_raw)
                if other_course_raw
                else ""
            )
            if other_subject != target_subject or other_course != target_course:
                continue
            for ch in other.chapters:
                claimed.add(Path(ch.note_filename).name.lower())

    if clean_desired.lower() not in claimed:
        return clean_desired

    slug_base = sanitize_filename(slug, fallback="未命名章节")
    slug_candidate = f"{slug_base}.md"
    if slug_candidate.lower() not in claimed:
        return slug_candidate

    counter = 2
    while True:
        candidate = f"{slug_base}-{counter}.md"
        if candidate.lower() not in claimed:
            return candidate
        counter += 1


def make_note_filename(index: int, title: str) -> str:
    """Build deterministic Obsidian note filename like `01-第1章-函数与极限.md`."""
    safe_title = sanitize_filename(title)
    return f"{index:02d}-{safe_title}.md"


def _extract_page_figures(
    doc: fitz.Document,
    page: fitz.Page,
    page_num: int,
    assets_dir: Path,
    seen_hashes: set[str],
    min_width: int = 120,
    min_height: int = 80,
    filename_prefix: str = "",
) -> list[str]:
    """Extract non-trivial embedded figures/diagrams from a PDF page as PNGs."""
    saved: list[str] = []
    images = page.get_images(full=True)
    fig_idx = 0

    for img_info in images:
        xref = img_info[0]
        try:
            pix = fitz.Pixmap(doc, xref)
            if pix.width < min_width or pix.height < min_height:
                continue
            # Convert CMYK / DeviceN to RGB before saving as PNG
            if pix.n - pix.alpha >= 4:
                pix = fitz.Pixmap(fitz.csRGB, pix)
            png_bytes = pix.tobytes("png")
        except Exception:
            continue

        digest = hashlib.sha1(png_bytes).hexdigest()[:16]
        if digest in seen_hashes:
            continue
        seen_hashes.add(digest)

        fig_idx += 1
        prefix = f"{filename_prefix}_" if filename_prefix else ""
        rel_name = f"assets/{prefix}p{page_num:03d}_fig{fig_idx:02d}.png"
        (assets_dir.parent / rel_name).write_bytes(png_bytes)
        saved.append(rel_name)

    return saved


def _render_chapter_markdown(
    book_title: str,
    chapter: ChapterMeta,
    pages: list[PageContent],
    source_kind: SourceKind = "textbook",
) -> str:
    """Render an agent-friendly plain-text/markdown dump of a parsed chapter or slide deck."""
    is_slides = source_kind == "slides"
    kind_labels = {
        "slides": "slides（单章 PPT / 幻灯片课件）",
        "single_chapter": "single_chapter（单章讲义 / 论文）",
        "textbook": "textbook（整本教材）",
    }
    range_label = (
        f"Slide {chapter.start_page}–Slide {chapter.end_page}"
        if is_slides
        else f"P{chapter.start_page}–P{chapter.end_page}"
    )

    lines: list[str] = [
        f"# {book_title} — {chapter.title}",
        "",
        f"- **章节 ID**: `{chapter.chapter_id}`",
        f"- **资料类型**: `{kind_labels.get(source_kind, source_kind)}`",
        f"- **页码范围**: {range_label}",
        f"- **建议笔记文件名**: `{chapter.note_filename}`",
        f"- **扫描页 (已触发 OCR)**: {chapter.scanned_pages or '无'}",
        f"- **公式/图表密集页 (建议结合原页截图核对)**: {chapter.formula_heavy_pages or '无'}",
        "",
    ]

    unit_label = "Slide" if is_slides else "Page"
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


def extract_book(
    pdf_path: Path,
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
    max_pages_per_chunk: int = 15,
    toc_level: int | None = None,
    copy_source_pdf: bool = False,
    progress_cb: Callable[[int, int, str], None] | None = None,
    source_kind: SourceKindOption = "auto",
    link_source: bool = True,
    cfg: AppConfig | None = None,
) -> BookMetadata:
    """Parse a PDF or PPTX into structured chapter(s), OCR scanned pages, render PNGs, and extract figures."""
    resolved_pdf = pdf_path.expanduser().resolve()
    if not resolved_pdf.exists():
        raise FileNotFoundError(f"Material not found: {resolved_pdf}")

    suffix = resolved_pdf.suffix.lower()
    if suffix == ".pptx":
        from .pptx_extractor import extract_pptx

        return extract_pptx(
            pptx_path=resolved_pdf,
            books_dir=books_dir,
            notes_dir=notes_dir,
            book_slug=book_slug,
            book_title=book_title,
            subject=subject,
            course=course,
            template_profile=template_profile,
            ocr_mode=ocr_mode,
            ocr_backend=ocr_backend,
            render_pages=render_pages,
            render_dpi=render_dpi,
            extract_images=extract_images,
            copy_source_file=copy_source_pdf,
            progress_cb=progress_cb,
            source_kind=source_kind,
            link_source=link_source,
            cfg=cfg,
        )

    from .formats import is_document_or_image_extension

    if is_document_or_image_extension(suffix):
        from .doc_extractor import extract_document

        return extract_document(
            file_path=resolved_pdf,
            books_dir=books_dir,
            notes_dir=notes_dir,
            book_slug=book_slug,
            book_title=book_title,
            subject=subject,
            course=course,
            template_profile=template_profile,
            ocr_mode=ocr_mode,
            ocr_backend=ocr_backend,
            render_pages=render_pages,
            render_dpi=render_dpi,
            extract_images=extract_images,
            copy_source_file=copy_source_pdf,
            progress_cb=progress_cb,
            source_kind=source_kind,
            link_source=link_source,
            cfg=cfg,
        )

    slug = slugify_book_name(book_slug or resolved_pdf.name)
    book_dir = books_dir / slug
    pages_dir = book_dir / "pages"
    assets_dir = book_dir / "assets"
    chapters_dir = book_dir / "chapters"

    for d in (book_dir, pages_dir, assets_dir, chapters_dir):
        d.mkdir(parents=True, exist_ok=True)

    stored_pdf_path = resolved_pdf
    source_is_symlink = False
    source_ext = resolved_pdf.suffix.lower() or ".pdf"
    dest_pdf = book_dir / f"source{source_ext}"
    if copy_source_pdf:
        if dest_pdf.is_symlink():
            dest_pdf.unlink()
        if resolved_pdf != dest_pdf:
            shutil.copy2(resolved_pdf, dest_pdf)
        stored_pdf_path = dest_pdf
        source_is_symlink = False
    elif link_source:
        source_is_symlink = create_symlink_or_copy(resolved_pdf, dest_pdf)
        stored_pdf_path = resolved_pdf if source_is_symlink else dest_pdf

    ocr_engine = OcrEngine(backend=ocr_backend)
    zoom = render_dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)

    resolved_subject = (subject or "").strip() or "未分类"
    resolved_course = (course or "").strip()

    with fitz.open(resolved_pdf) as doc:
        meta = doc.metadata or {}
        author = (meta.get("author") or "").strip()
        raw_toc = doc.get_toc(simple=True) or []
        toc_entries = [
            TocEntry(level=int(lvl), title=str(title).strip(), page=int(page))
            for lvl, title, page in raw_toc
            if str(title).strip()
        ]

        page_count = len(doc)
        detected_kind = detect_pdf_source_kind(doc, toc_entries, page_count)
        if source_kind == "auto":
            resolved_kind: SourceKind = detected_kind
            if (
                resolved_kind == "single_chapter"
                and max_pages_per_chunk < 15
                and page_count > max_pages_per_chunk
            ):
                resolved_kind = "textbook"
        else:
            resolved_kind = source_kind

        resolved_title = _resolve_document_title(
            explicit_title=book_title,
            metadata_title=meta.get("title"),
            file_path=resolved_pdf,
            source_kind=resolved_kind,
        )

        fig_prefix = slug if resolved_kind in ("slides", "single_chapter") else ""
        page_contents: list[PageContent] = []
        raw_texts: list[str] = []
        seen_fig_hashes: set[str] = set()
        ocr_pages: list[int] = []
        formula_pages: list[int] = []

        for idx in range(page_count):
            page_num = idx + 1
            page = doc[idx]
            if progress_cb:
                progress_cb(page_num, page_count, f"解析第 {page_num}/{page_count} 页")

            page_info, text = inspect_page(page, page_num)
            raw_texts.append(text)

            need_ocr = (
                ocr_mode == "always"
                or (ocr_mode == "auto" and (page_info.likely_scanned or page_info.text_chars < 60))
            )

            page_img_rel: str | None = None
            if render_pages or need_ocr:
                page_img_rel = f"pages/page_{page_num:04d}.png"
                pix = page.get_pixmap(matrix=matrix, alpha=False)
                pix.save(str(book_dir / page_img_rel))

            ocr_text = ""
            ocr_used = "none"
            ocr_conf = 0.0
            if need_ocr and page_img_rel:
                if progress_cb:
                    progress_cb(page_num, page_count, f"第 {page_num}/{page_count} 页执行离线 OCR")
                ocr_res = ocr_engine.recognize_file(book_dir / page_img_rel)
                ocr_text = ocr_res.text
                ocr_used = ocr_res.engine
                ocr_conf = ocr_res.avg_confidence
                ocr_pages.append(page_num)

            figures: list[str] = []
            if extract_images and not page_info.likely_scanned:
                # Skip extracting full-page scan background images as standalone figures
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

        # If OCR produced text for scanned pages without embedded text, allow heading detection on combined text
        heading_texts = [p.combined_text for p in page_contents]
        proposals = propose_chapters(
            page_count=page_count,
            toc=toc_entries,
            page_texts=heading_texts,
            max_pages_per_chunk=max_pages_per_chunk,
            toc_level=toc_level,
            source_kind=resolved_kind,
            document_title=resolved_title,
        )

        chapters_meta: list[ChapterMeta] = []
        for prop in proposals:
            ch_pages = [p for p in page_contents if prop.start_page <= p.page <= prop.end_page]
            ch_figures: list[str] = []
            ch_page_images: list[str] = []
            ch_scanned: list[int] = []
            ch_formulas: list[int] = []
            total_chars = 0

            for p in ch_pages:
                ch_figures.extend(p.figures)
                if p.page_image:
                    ch_page_images.append(p.page_image)
                if p.is_scanned:
                    ch_scanned.append(p.page)
                if p.has_formulas:
                    ch_formulas.append(p.page)
                total_chars += len(p.combined_text)

            if resolved_kind in ("slides", "single_chapter"):
                note_filename = resolve_unique_note_filename(
                    books_dir=books_dir,
                    subject=resolved_subject,
                    course=resolved_course,
                    slug=slug,
                    desired_filename=f"{sanitize_filename(resolved_title)}.md",
                )
            else:
                note_filename = make_note_filename(prop.index, prop.title)
            ch_meta = ChapterMeta(
                chapter_id=prop.chapter_id,
                index=prop.index,
                title=prop.title,
                start_page=prop.start_page,
                end_page=prop.end_page,
                note_filename=note_filename,
                source=prop.source,
                scanned_pages=ch_scanned,
                formula_heavy_pages=ch_formulas,
                figures=ch_figures,
                page_images=ch_page_images,
                char_count=total_chars,
            )
            chapters_meta.append(ch_meta)

            ch_content = ChapterContent(book_slug=slug, chapter=ch_meta, pages=ch_pages)
            (chapters_dir / f"{ch_meta.chapter_id}.json").write_text(
                ch_content.model_dump_json(indent=2),
                encoding="utf-8",
            )
            (chapters_dir / f"{ch_meta.chapter_id}.md").write_text(
                _render_chapter_markdown(
                    resolved_title, ch_meta, ch_pages, source_kind=resolved_kind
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
        source_pdf=str(stored_pdf_path),
        source_is_symlink=source_is_symlink,
        file_name=resolved_pdf.name,
        page_count=page_count,
        ocr_mode=ocr_mode,
        ocr_pages=ocr_pages,
        formula_heavy_pages=formula_pages,
        has_toc=len(toc_entries) > 0,
        created_at=created_at,
        updated_at=now,
        chapters=chapters_meta,
    )
    meta_path.write_text(book_meta.model_dump_json(indent=2), encoding="utf-8")
    return book_meta


extract_material = extract_book
