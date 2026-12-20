"""Inspect PDF and PPTX structure, TOC, scanned pages, source kind, and STEM formula density."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

import pymupdf as fitz  # PyMuPDF
from pydantic import BaseModel, Field

SourceKind = Literal["textbook", "slides", "single_chapter"]
SourceKindOption = Literal["auto", "textbook", "slides", "single_chapter"]

MATH_SYMBOLS = set("∫∑∏√∂∇≈≠≤≥∞±×÷∈∉⊂⊃∪∩∀∃⇒⇔→←↔αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ")
CHAPTER_HEADING_PATTERNS = [
    re.compile(r"^\s*第[一二三四五六七八九十百千万0-9]+\s*[章节讲篇单元回]\s*.*$"),
    re.compile(r"^\s*(?:Chapter|CHAPTER|Part|PART|Unit|UNIT|Lecture|LECTURE)\s+[0-9IVX]+(?:[\s:.\-].*)?$"),
    re.compile(r"^\s*§\s*[0-9]+(?:\.[0-9]+)?\s+\S+.*$"),
]


class TocEntry(BaseModel):
    level: int
    title: str
    page: int


class PageInspection(BaseModel):
    page: int
    text_chars: int
    image_count: int
    drawing_count: int
    math_symbol_hits: int
    likely_scanned: bool
    likely_formula_heavy: bool


class ChapterProposal(BaseModel):
    chapter_id: str
    index: int
    title: str
    start_page: int
    end_page: int
    source: Literal["toc", "heading", "chunk", "slides", "single_chapter"]


class PdfInspectionReport(BaseModel):
    pdf_path: str
    file_name: str
    file_size_bytes: int
    page_count: int
    title: str
    author: str
    source_kind: SourceKind = "textbook"
    has_toc: bool
    toc: list[TocEntry] = Field(default_factory=list)
    scanned_pages: list[int] = Field(default_factory=list)
    formula_heavy_pages: list[int] = Field(default_factory=list)
    scanned_ratio: float = 0.0
    formula_ratio: float = 0.0
    recommended_ocr_mode: Literal["auto", "always", "off"] = "auto"
    proposed_chapters: list[ChapterProposal] = Field(default_factory=list)
    pages: list[PageInspection] = Field(default_factory=list)


def _count_meaningful_toc_chapters(toc_entries: list[TocEntry], page_count: int) -> int:
    """Count distinct chapter entries at the coarsest meaningful TOC level."""
    if not toc_entries or page_count <= 0:
        return 0
    valid = [e for e in toc_entries if 1 <= e.page <= page_count]
    if not valid:
        return 0

    levels = sorted({e.level for e in valid})
    coarsest = levels[0]
    coarsest_entries = [e for e in valid if e.level == coarsest]
    coarsest_pages = {e.page for e in coarsest_entries}
    if len(coarsest_pages) >= 2:
        return len(coarsest_pages)

    # Single top-level entry: if it already looks like a single chapter heading
    # (e.g., "第3章 ..." or "Chapter 3 ..."), treat level 1 as the chapter level.
    if len(coarsest_entries) == 1:
        top_title = coarsest_entries[0].title.strip()
        if any(pat.match(top_title) for pat in CHAPTER_HEADING_PATTERNS):
            return 1
        # Otherwise treat it as a book-title wrapper and inspect deeper levels.
        for lvl in levels[1:]:
            lvl_pages = {e.page for e in valid if e.level == lvl}
            if len(lvl_pages) >= 2:
                return len(lvl_pages)

    return len(coarsest_pages)


def detect_pdf_source_kind(
    doc: fitz.Document,
    toc_entries: list[TocEntry],
    page_count: int,
) -> SourceKind:
    """Classify a PDF as `slides` (landscape deck), `single_chapter` (short handout/paper), or `textbook`."""
    if page_count <= 0:
        return "single_chapter"

    landscape_pages = 0
    for idx in range(page_count):
        rect = doc[idx].rect
        if rect.height > 0 and rect.width > rect.height * 1.15:
            landscape_pages += 1

    if (landscape_pages / page_count) >= 0.6:
        return "slides"

    if page_count <= 35 and _count_meaningful_toc_chapters(toc_entries, page_count) < 2:
        return "single_chapter"

    return "textbook"


def count_math_symbols(text: str) -> int:
    """Count mathematical symbols and equation-like expressions in page text."""
    symbol_hits = sum(1 for ch in text if ch in MATH_SYMBOLS)
    eq_hits = len(re.findall(r"[A-Za-z0-9\)\]]\s*[=<>≤≥≈]\s*[A-Za-z0-9\(\[\\-]", text))
    return symbol_hits + eq_hits


def inspect_page(page: fitz.Page, page_num: int) -> tuple[PageInspection, str]:
    """Analyze a single PyMuPDF page and return inspection metadata + extracted text."""
    text = page.get_text("text", sort=True) or ""
    stripped = text.strip()
    text_chars = len(stripped)
    image_count = len(page.get_images(full=True))
    drawing_count = len(page.get_drawings())
    math_hits = count_math_symbols(stripped)

    likely_scanned = (text_chars < 40 and image_count >= 1) or (text_chars < 15 and drawing_count > 0)
    likely_formula_heavy = (
        math_hits >= 4
        or (drawing_count >= 30 and text_chars > 0)
        or (image_count >= 2 and 40 <= text_chars < 650)
    )

    return (
        PageInspection(
            page=page_num,
            text_chars=text_chars,
            image_count=image_count,
            drawing_count=drawing_count,
            math_symbol_hits=math_hits,
            likely_scanned=likely_scanned,
            likely_formula_heavy=likely_formula_heavy,
        ),
        text,
    )


def propose_chapters(
    page_count: int,
    toc: list[TocEntry],
    page_texts: list[str],
    max_pages_per_chunk: int = 15,
    toc_level: int | None = None,
    source_kind: SourceKind = "textbook",
    document_title: str = "",
) -> list[ChapterProposal]:
    """Build chapter boundaries from PDF TOC, detected headings, or fixed-size page chunks.

    For `slides` and `single_chapter` materials, keeps the entire document as one cohesive `ch01`.
    """
    if page_count <= 0:
        return []

    if source_kind in ("slides", "single_chapter"):
        clean_title = document_title.strip() or (
            f"全部幻灯片 (Slide 1-{page_count})"
            if source_kind == "slides"
            else f"全文内容 (P1-{page_count})"
        )
        return [
            ChapterProposal(
                chapter_id="ch01",
                index=1,
                title=clean_title,
                start_page=1,
                end_page=page_count,
                source=source_kind,
            )
        ]

    # 1. Try PDF TOC bookmarks first
    if toc:
        target_level = toc_level
        if target_level is None:
            levels = sorted({entry.level for entry in toc})
            target_level = levels[0]
            # If top level only contains 1 wrapper item (e.g., book title), descend one level
            for lvl in levels:
                count_at_lvl = sum(1 for e in toc if e.level == lvl)
                if count_at_lvl >= 2:
                    target_level = lvl
                    break

        selected = [
            e for e in toc if e.level == target_level and 1 <= e.page <= page_count
        ]
        # Deduplicate entries landing on the same page while preserving order
        deduped: list[TocEntry] = []
        seen_pages: set[int] = set()
        for entry in selected:
            if entry.page not in seen_pages:
                deduped.append(entry)
                seen_pages.add(entry.page)

        if len(deduped) >= 2:
            chapters: list[ChapterProposal] = []
            # If first TOC chapter starts after page 1, keep front matter
            if deduped[0].page > 1:
                chapters.append(
                    ChapterProposal(
                        chapter_id="ch00",
                        index=0,
                        title="前言与目录",
                        start_page=1,
                        end_page=deduped[0].page - 1,
                        source="toc",
                    )
                )
            for idx, entry in enumerate(deduped, start=1):
                end_page = deduped[idx].page - 1 if idx < len(deduped) else page_count
                end_page = max(entry.page, end_page)
                chapters.append(
                    ChapterProposal(
                        chapter_id=f"ch{idx:02d}",
                        index=idx,
                        title=entry.title.strip() or f"第{idx}章",
                        start_page=entry.page,
                        end_page=end_page,
                        source="toc",
                    )
                )
            return chapters

    # 2. Try heading detection on first few lines of each page
    detected: list[tuple[int, str]] = []
    for page_idx, text in enumerate(page_texts, start=1):
        top_lines = [line.strip() for line in text.splitlines() if line.strip()][:5]
        for line in top_lines:
            if len(line) > 80:
                continue
            if any(pat.match(line) for pat in CHAPTER_HEADING_PATTERNS):
                detected.append((page_idx, line))
                break

    if len(detected) >= 2:
        chapters = []
        if detected[0][0] > 1:
            chapters.append(
                ChapterProposal(
                    chapter_id="ch00",
                    index=0,
                    title="前言与导论",
                    start_page=1,
                    end_page=detected[0][0] - 1,
                    source="heading",
                )
            )
        for idx, (start_page, heading) in enumerate(detected, start=1):
            end_page = detected[idx][0] - 1 if idx < len(detected) else page_count
            end_page = max(start_page, end_page)
            chapters.append(
                ChapterProposal(
                    chapter_id=f"ch{idx:02d}",
                    index=idx,
                    title=heading,
                    start_page=start_page,
                    end_page=end_page,
                    source="heading",
                )
            )
        return chapters

    # 3. Fallback: split evenly into manageable review chunks
    chunk_size = max(1, max_pages_per_chunk)
    chapters = []
    idx = 1
    for start in range(1, page_count + 1, chunk_size):
        end = min(page_count, start + chunk_size - 1)
        title = (
            f"全文内容 (P{start}-{end})"
            if page_count <= chunk_size
            else f"第{idx:02d}部分 (P{start}-{end})"
        )
        chapters.append(
            ChapterProposal(
                chapter_id=f"ch{idx:02d}",
                index=idx,
                title=title,
                start_page=start,
                end_page=end,
                source="chunk",
            )
        )
        idx += 1
    return chapters


def inspect_pdf(
    pdf_path: Path,
    max_pages_per_chunk: int = 15,
    toc_level: int | None = None,
    source_kind: SourceKindOption = "auto",
) -> PdfInspectionReport:
    """Inspect a PDF or PPTX file and produce a structured diagnostic report."""
    resolved = pdf_path.expanduser().resolve()
    if not resolved.exists():
        raise FileNotFoundError(f"Material file not found: {resolved}")

    suffix = resolved.suffix.lower()
    if suffix == ".pptx":
        from .pptx_extractor import inspect_pptx

        return inspect_pptx(resolved, source_kind=source_kind)

    from .formats import is_document_or_image_extension

    if is_document_or_image_extension(suffix):
        from .doc_extractor import inspect_document

        return inspect_document(resolved, source_kind=source_kind)

    with fitz.open(resolved) as doc:
        meta = doc.metadata or {}
        raw_toc = doc.get_toc(simple=True) or []
        toc_entries = [
            TocEntry(level=int(lvl), title=str(title).strip(), page=int(page))
            for lvl, title, page in raw_toc
            if len(str(title).strip()) > 0
        ]

        pages: list[PageInspection] = []
        page_texts: list[str] = []
        for idx in range(len(doc)):
            page_info, text = inspect_page(doc[idx], idx + 1)
            pages.append(page_info)
            page_texts.append(text)

        page_count = len(doc)
        resolved_title = (meta.get("title") or "").strip() or resolved.stem
        scanned_pages = [p.page for p in pages if p.likely_scanned]
        formula_pages = [p.page for p in pages if p.likely_formula_heavy]
        scanned_ratio = round(len(scanned_pages) / page_count, 3) if page_count else 0.0
        formula_ratio = round(len(formula_pages) / page_count, 3) if page_count else 0.0

        if scanned_ratio >= 0.7:
            rec_ocr: Literal["auto", "always", "off"] = "always"
        elif scanned_ratio > 0:
            rec_ocr = "auto"
        else:
            rec_ocr = "auto"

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

        chapters = propose_chapters(
            page_count=page_count,
            toc=toc_entries,
            page_texts=page_texts,
            max_pages_per_chunk=max_pages_per_chunk,
            toc_level=toc_level,
            source_kind=resolved_kind,
            document_title=resolved_title,
        )

        return PdfInspectionReport(
            pdf_path=str(resolved),
            file_name=resolved.name,
            file_size_bytes=resolved.stat().st_size,
            page_count=page_count,
            title=resolved_title,
            author=(meta.get("author") or "").strip(),
            source_kind=resolved_kind,
            has_toc=len(toc_entries) > 0,
            toc=toc_entries,
            scanned_pages=scanned_pages,
            formula_heavy_pages=formula_pages,
            scanned_ratio=scanned_ratio,
            formula_ratio=formula_ratio,
            recommended_ocr_mode=rec_ocr,
            proposed_chapters=chapters,
            pages=pages,
        )


def inspect_material(
    material_path: Path,
    max_pages_per_chunk: int = 15,
    toc_level: int | None = None,
    source_kind: SourceKindOption = "auto",
) -> PdfInspectionReport:
    """Inspect a PDF or PPTX study material and produce a structured diagnostic report."""
    return inspect_pdf(
        pdf_path=material_path,
        max_pages_per_chunk=max_pages_per_chunk,
        toc_level=toc_level,
        source_kind=source_kind,
    )
