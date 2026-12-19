"""Tests for PDF inspection, chapter splitting, figure extraction, and RapidOCR pipeline."""

from __future__ import annotations

from pathlib import Path

import pytest
from PIL import Image

from ai_learning.notes.manager import get_book_meta, get_chapter_content, get_chapter_markdown_dump
from ai_learning.pdf_pipeline.extractor import extract_book
from ai_learning.pdf_pipeline.inspector import inspect_pdf


def test_inspect_pdf_detects_toc_math_and_scanned_page(synthetic_stem_pdf: Path) -> None:
    report = inspect_pdf(synthetic_stem_pdf)

    assert report.page_count == 2
    assert report.title == "高等数学与线性代数精讲"
    assert report.author == "AI Learning Test Suite"
    assert report.has_toc is True
    assert len(report.toc) == 2
    assert report.toc[0].title == "第1章 微积分与极限"
    assert report.toc[1].title == "Chapter 2 Linear Algebra"

    # Page 1: rich CJK + math symbols + embedded figure, NOT scanned
    p1 = report.pages[0]
    assert p1.page == 1
    assert p1.likely_scanned is False
    assert p1.text_chars >= 80
    assert p1.math_symbol_hits >= 4
    assert p1.likely_formula_heavy is True
    assert p1.image_count >= 1
    assert 1 in report.formula_heavy_pages

    # Page 2: pure scanned image with zero PDF text layer
    p2 = report.pages[1]
    assert p2.page == 2
    assert p2.text_chars == 0
    assert p2.image_count == 1
    assert p2.likely_scanned is True
    assert report.scanned_pages == [2]
    assert report.scanned_ratio == 0.5
    assert report.recommended_ocr_mode == "auto"

    # Proposed chapters from TOC
    assert len(report.proposed_chapters) == 2
    assert report.proposed_chapters[0].chapter_id == "ch01"
    assert report.proposed_chapters[0].start_page == 1
    assert report.proposed_chapters[0].end_page == 1
    assert report.proposed_chapters[0].source == "toc"
    assert report.proposed_chapters[1].chapter_id == "ch02"
    assert report.proposed_chapters[1].start_page == 2
    assert report.proposed_chapters[1].end_page == 2
    assert report.proposed_chapters[1].source == "toc"


def test_inspect_pdf_missing_file_raises(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        inspect_pdf(tmp_path / "does_not_exist.pdf")


def test_extract_book_toc_rapidocr_pages_and_figures(
    synthetic_stem_pdf: Path, tmp_path: Path
) -> None:
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"

    meta = extract_book(
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="stem-calculus-linalg",
        ocr_mode="auto",
        ocr_backend="rapidocr",
        render_pages=True,
        render_dpi=150,
        extract_images=True,
        copy_source_pdf=True,
    )

    book_dir = books_dir / meta.slug
    assert meta.slug == "stem-calculus-linalg"
    assert meta.title == "高等数学与线性代数精讲"
    assert meta.page_count == 2
    assert meta.has_toc is True
    assert meta.ocr_pages == [2]
    assert 1 in meta.formula_heavy_pages
    assert len(meta.chapters) == 2
    assert (book_dir / "meta.json").exists()
    assert (book_dir / "source.pdf").exists()

    # Round-trip meta.json loading
    reloaded = get_book_meta(books_dir, meta.slug)
    assert reloaded.title == meta.title
    assert len(reloaded.chapters) == 2

    # Rendered page PNGs exist and are valid images
    for page_num in (1, 2):
        page_png = book_dir / "pages" / f"page_{page_num:04d}.png"
        assert page_png.exists()
        with Image.open(page_png) as img:
            assert img.width > 300 and img.height > 400

    # Embedded diagram extracted on Page 1; full-page scan on Page 2 skipped
    ch01_meta, ch02_meta = meta.chapters
    assert ch01_meta.chapter_id == "ch01"
    assert ch01_meta.source == "toc"
    assert "assets/p001_fig01.png" in ch01_meta.figures
    fig_path = book_dir / "assets" / "p001_fig01.png"
    assert fig_path.exists()
    with Image.open(fig_path) as fig:
        assert fig.width >= 200 and fig.height >= 140

    assert ch02_meta.chapter_id == "ch02"
    assert ch02_meta.scanned_pages == [2]
    assert ch02_meta.figures == []

    # Verify Chapter 1 text + math symbols + markdown dump
    ch01_content = get_chapter_content(books_dir, meta.slug, "ch01")
    assert len(ch01_content.pages) == 1
    p1_text = ch01_content.pages[0].text
    assert "微积分" in p1_text or "Calculus" in p1_text
    assert "f(x) = x^2" in p1_text
    assert "∫" in p1_text and "∑" in p1_text
    assert ch01_content.pages[0].ocr_engine == "none"

    ch01_dump = get_chapter_markdown_dump(books_dir, meta.slug, "ch01")
    assert "pages/page_0001.png" in ch01_dump
    assert "assets/p001_fig01.png" in ch01_dump

    # Verify RapidOCR genuinely executed on scanned Page 2 and extracted text
    ch02_content = get_chapter_content(books_dir, meta.slug, "ch02")
    assert len(ch02_content.pages) == 1
    p2 = ch02_content.pages[0]
    assert p2.is_scanned is True
    assert p2.text == ""
    assert p2.ocr_engine == "rapidocr"
    assert p2.ocr_confidence > 0.5
    assert p2.ocr_text.strip() != ""

    ocr_lower = p2.ocr_text.lower()
    assert "linear" in ocr_lower and "algebra" in ocr_lower
    assert "eigenvalues" in ocr_lower
    assert "chapter 2" in ocr_lower
    assert p2.combined_text == p2.ocr_text

    ch02_dump = get_chapter_markdown_dump(books_dir, meta.slug, "ch02")
    assert "OCR:rapidocr" in ch02_dump
    assert "pages/page_0002.png" in ch02_dump


def test_extract_book_ocr_off_and_chunk_fallback(
    plain_chunk_pdf: Path, tmp_path: Path
) -> None:
    books_dir = tmp_path / "books"
    notes_dir = tmp_path / "notes"

    meta = extract_book(
        pdf_path=plain_chunk_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
        max_pages_per_chunk=2,
    )

    assert meta.page_count == 3
    assert meta.has_toc is False
    assert meta.ocr_pages == []
    assert len(meta.chapters) == 2
    assert meta.chapters[0].source == "chunk"
    assert (meta.chapters[0].start_page, meta.chapters[0].end_page) == (1, 2)
    assert (meta.chapters[1].start_page, meta.chapters[1].end_page) == (3, 3)
    assert meta.chapters[0].page_images == []
