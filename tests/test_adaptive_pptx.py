"""Tests for adaptive PPTX, landscape slides PDF, single-chapter PDF detection, and direct Obsidian storage."""

from __future__ import annotations

from pathlib import Path

from PIL import Image

from ai_learning.config import AppConfig
from ai_learning.notes.manager import (
    get_chapter_content,
    get_chapter_markdown_dump,
    list_book_notes,
    list_books,
    parse_frontmatter,
    read_note,
    resolve_book_notes_dir,
    resolve_obsidian_relative_path,
    save_note,
)
from ai_learning.notes.obsidian import sync_to_obsidian
from ai_learning.pdf_pipeline import extract_book, extract_material, inspect_material, inspect_pdf


def test_pptx_extraction_and_direct_obsidian_stratified_storage(
    synthetic_pptx: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
) -> None:
    """Verify real `.pptx` extraction (titles, bullets, table, speaker notes, diagram) & direct Obsidian write."""
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"

    # 1. Inspection detects slides & single cohesive chapter
    report = inspect_material(synthetic_pptx)
    assert report.source_kind == "slides"
    assert report.page_count == 2
    assert report.title == "第3章 事务与并发控制"
    assert len(report.proposed_chapters) == 1
    assert report.proposed_chapters[0].chapter_id == "ch01"
    assert report.proposed_chapters[0].start_page == 1
    assert report.proposed_chapters[0].end_page == 2
    assert report.proposed_chapters[0].source == "slides"

    # 2. Extraction preserves bullets, GFM table, [讲者备注], and slug-prefixed diagram (skipping tiny icon)
    assert extract_material is extract_book
    meta = extract_book(
        pdf_path=synthetic_pptx,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="db-ch03-tx",
        subject="数据库系统",
        ocr_mode="off",
        render_pages=False,
        extract_images=True,
        copy_source_pdf=True,
    )

    assert meta.source_kind == "slides"
    assert meta.subject == "数据库系统"
    assert meta.template_profile == "cs_engineering"
    assert meta.page_count == 2
    assert len(meta.chapters) == 1
    assert (books_dir / meta.slug / "source.pptx").exists()

    ch01 = meta.chapters[0]
    assert ch01.chapter_id == "ch01"
    assert ch01.start_page == 1
    assert ch01.end_page == 2
    assert ch01.source == "slides"
    assert ch01.note_filename == "第3章-事务与并发控制.md"
    assert not ch01.note_filename.startswith("01-")

    # Embedded diagram >= 160x120 is extracted with slug prefix; tiny 48x48 icon is filtered out
    assert len(ch01.figures) == 1
    fig_rel = ch01.figures[0]
    assert fig_rel == f"assets/{meta.slug}_s001_fig01.png"
    fig_path = books_dir / meta.slug / fig_rel
    assert fig_path.exists()
    with Image.open(fig_path) as img:
        assert img.width >= 160 and img.height >= 120

    # Verify extracted slide text, Markdown table, and [讲者备注]
    ch_content = get_chapter_content(books_dir, meta.slug, "ch01")
    assert len(ch_content.pages) == 2
    s1_text = ch_content.pages[0].text
    s2_text = ch_content.pages[1].text

    assert "事务的 ACID 特性与状态转换" in s1_text
    assert "原子性 (Atomicity)" in s1_text
    assert "[讲者备注]" in s1_text
    assert "WAL 原则必须先写 redo log" in s1_text

    assert "隔离级别与两阶段锁协议 (2PL)" in s2_text
    assert "| 隔离级别 | 脏读 | 幻读 |" in s2_text
    assert "| --- | --- | --- |" in s2_text
    assert "| Repeatable Read | 避免 | InnoDB MVCC+Next-Key 避免 |" in s2_text
    assert "[讲者备注]" in s2_text
    assert "Strict 2PL" in s2_text

    ch_dump = get_chapter_markdown_dump(books_dir, meta.slug, "ch01")
    assert "## Slide 1" in ch_dump
    assert "## Slide 2" in ch_dump
    assert fig_rel in ch_dump

    # 3. Direct Obsidian storage: saves straight into <vault>/AI复习笔记/数据库系统/<title>.md (NO subfolder/book MOC)
    cfg = AppConfig(
        obsidian_vault_path=str(fake_obsidian_vault),
        obsidian_vault_name="MockObsidianVault",
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
        auto_sync_obsidian=True,
    )
    resolved_dir = resolve_book_notes_dir(books_dir, notes_dir, meta.slug, cfg=cfg)
    expected_subject_dir = (fake_obsidian_vault / "AI复习笔记" / "数据库系统").resolve()
    assert resolved_dir == expected_subject_dir

    rel_obsidian_path = resolve_obsidian_relative_path(
        books_dir, meta.slug, ch01.note_filename, cfg
    )
    assert rel_obsidian_path == f"AI复习笔记/数据库系统/{ch01.note_filename}"

    # Seed an unrelated sibling note in the same subject folder to verify scoping
    expected_subject_dir.mkdir(parents=True, exist_ok=True)
    sibling_note = expected_subject_dir / "第1章-关系代数.md"
    sibling_note.write_text(
        '---\ntitle: "第1章 关系代数"\nsource_kind: slides\nmastery: 已掌握\n---\n\n# 关系代数\n',
        encoding="utf-8",
    )

    slide_note_md = (
        "---\n"
        'title: "第3章 事务与并发控制"\n'
        'subject: "数据库系统"\n'
        "source_kind: slides\n"
        "template_profile: cs_engineering\n"
        "mastery: 待复习\n"
        "tags:\n"
        "  - AI复习笔记/数据库系统\n"
        "---\n\n"
        "# 第3章 事务与并发控制\n\n"
        "综合 ACID 与 2PL 协议（Slide 1–2）。\n\n"
        f"![[{fig_rel}]]\n\n"
        "## 个人批注与错题补充\n\n"
        "<!-- user-notes:start -->\n"
        "> [!todo] 在 Obsidian 中记录你的课堂笔记，再次同步时将自动保留此区块。\n"
        "<!-- user-notes:end -->\n"
    )
    saved = save_note(
        notes_dir=notes_dir,
        slug=meta.slug,
        filename=ch01.note_filename,
        content=slide_note_md,
        books_dir=books_dir,
        cfg=cfg,
    )

    direct_note_path = expected_subject_dir / ch01.note_filename
    assert saved.exists is True
    assert Path(saved.path).resolve() == direct_note_path
    assert direct_note_path.exists()

    # Must NOT create redundant per-book subfolder or per-book 00-总览-MOC.md
    assert not (expected_subject_dir / meta.slug).exists()
    assert not (expected_subject_dir / "00-总览-MOC.md").exists()

    # Slug-prefixed asset copied into subject-level assets/ without collision
    vault_asset = expected_subject_dir / fig_rel
    assert vault_asset.exists() and vault_asset.stat().st_size > 0

    # Subject MOC and Dashboard automatically updated with direct link to slide note
    subject_moc = expected_subject_dir / "00-数据库系统-MOC.md"
    dashboard = (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").resolve()
    assert subject_moc.exists()
    assert dashboard.exists()

    subj_moc_text = subject_moc.read_text(encoding="utf-8")
    subj_fm, subj_body = parse_frontmatter(subj_moc_text)
    assert subj_fm["single_notes_count"] == 2
    assert "[[第3章-事务与并发控制|第3章 事务与并发控制]]" in subj_body
    assert "课件 PPT" in subj_body

    dash_text = dashboard.read_text(encoding="utf-8")
    dash_fm, dash_body = parse_frontmatter(dash_text)
    assert dash_fm["single_notes_count"] == 2
    assert "[[数据库系统/第3章-事务与并发控制|第3章 事务与并发控制]]" in dash_body

    # list_book_notes must ONLY return this PPT's note (not sibling_note or Subject MOC!)
    scoped_notes = list_book_notes(notes_dir, meta.slug, books_dir=books_dir, cfg=cfg)
    assert [n["filename"] for n in scoped_notes] == [ch01.note_filename]

    # list_books reports source_kind == "slides", has_moc == False, notes_completed == 1
    summaries = list_books(books_dir, notes_dir, cfg=cfg)
    assert len(summaries) == 1
    assert summaries[0].source_kind == "slides"
    assert summaries[0].has_moc is False
    assert summaries[0].notes_completed == 1
    assert summaries[0].obsidian_rel_dir == "AI复习笔记/数据库系统"

    # Re-running sync_to_obsidian on direct-mode slides works without SameFileError or book MOC clutter
    sync_res = sync_to_obsidian(
        books_dir=books_dir,
        notes_dir=notes_dir,
        slug=meta.slug,
        vault_path=fake_obsidian_vault,
        subdir="AI复习笔记",
    )
    assert Path(sync_res.target_dir) == expected_subject_dir
    assert ch01.note_filename in sync_res.copied_notes
    assert not (expected_subject_dir / "00-总览-MOC.md").exists()
    assert read_note(notes_dir, meta.slug, ch01.note_filename, books_dir=books_dir, cfg=cfg).exists


def test_landscape_16_9_pdf_detected_as_slides_with_single_unified_chapter(
    landscape_slides_pdf: Path,
    tmp_path: Path,
) -> None:
    """Landscape 16:9 PDF (`width > height * 1.15`) must auto-detect as `slides` with 1 unified chapter."""
    report = inspect_pdf(landscape_slides_pdf)
    assert report.source_kind == "slides"
    assert report.page_count == 18
    assert len(report.proposed_chapters) == 1
    assert report.proposed_chapters[0].chapter_id == "ch01"
    assert (report.proposed_chapters[0].start_page, report.proposed_chapters[0].end_page) == (1, 18)
    assert report.proposed_chapters[0].source == "slides"

    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    meta = extract_book(
        pdf_path=landscape_slides_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="net-tcp-slides",
        subject="计算机网络",
        ocr_mode="off",
        render_pages=False,
        extract_images=True,
        max_pages_per_chunk=15,  # 18 pages > 15, yet slides MUST NOT be split into 2 chunks!
    )

    assert meta.source_kind == "slides"
    assert meta.template_profile == "cs_engineering"
    assert len(meta.chapters) == 1
    ch01 = meta.chapters[0]
    assert ch01.chapter_id == "ch01"
    assert (ch01.start_page, ch01.end_page) == (1, 18)
    assert meta.title == "network_slides"
    assert ch01.note_filename == "network_slides.md"
    assert f"assets/{meta.slug}_p001_fig01.png" in ch01.figures


def test_short_portrait_pdf_without_toc_detected_as_single_chapter(
    short_single_chapter_pdf: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
) -> None:
    """Short portrait 3-page PDF without multi-chapter TOC must auto-detect as `single_chapter`."""
    report = inspect_pdf(short_single_chapter_pdf)
    assert report.source_kind == "single_chapter"
    assert report.page_count == 3
    assert report.has_toc is False
    assert len(report.proposed_chapters) == 1
    assert report.proposed_chapters[0].chapter_id == "ch01"
    assert (report.proposed_chapters[0].start_page, report.proposed_chapters[0].end_page) == (1, 3)
    assert report.proposed_chapters[0].source == "single_chapter"

    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    meta = extract_book(
        pdf_path=short_single_chapter_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="attention-handout",
        subject="深度学习",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
    )

    assert meta.source_kind == "single_chapter"
    assert meta.template_profile == "cs_engineering"
    assert len(meta.chapters) == 1
    assert meta.title == "attention_handout"
    assert meta.chapters[0].note_filename == "attention_handout.md"

    # Direct Obsidian storage puts single_chapter straight into <vault>/AI复习笔记/深度学习/
    cfg = AppConfig(
        obsidian_vault_path=str(fake_obsidian_vault),
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
    )
    assert resolve_book_notes_dir(books_dir, notes_dir, meta.slug, cfg=cfg) == (
        fake_obsidian_vault / "AI复习笔记" / "深度学习"
    ).resolve()
