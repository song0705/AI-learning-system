"""Tests for note saving, MOC generation, chat helpers, and Obsidian Vault syncing."""

from __future__ import annotations

from pathlib import Path
import json
import os
import subprocess

import pytest

from ai_learning.config import AppConfig, get_project_root, public_config_view
from ai_learning.notes.manager import (
    build_terminal_skill_prompt,
    get_book_meta,
    list_book_notes,
    list_books,
    load_chat_history,
    parse_frontmatter,
    read_note,
    save_chat_history,
    save_note,
    update_book_taxonomy,
)
from ai_learning.notes.obsidian import (
    build_moc,
    merge_with_existing_vault_note,
    sync_to_obsidian,
)
from ai_learning.pdf_pipeline.extractor import extract_book, infer_template_profile


RICH_CH01_NOTE = """---
title: "第1章 微积分与极限"
book: "高等数学与线性代数精讲"
book_slug: "stem-obsidian-test"
chapter_id: "ch01"
pages: "P1-P1"
mastery: 已掌握
concepts:
  - 定积分
  - 梯度算子
tags:
  - AI复习笔记
  - 高等数学
updated: 2026-12-10
---

# 第1章 微积分与极限

> [!abstract] 本章一句话核心脉络
> 从黎曼和引出 [[定积分]]，并与 [[微积分基本定理]] 建立连接（见 [[00-总览-MOC]]）。

## 核心公式与关键推导

$$
\\int_a^b f(x)\\,dx = \\lim_{n \\to \\infty} \\sum_{i=1}^n f(\\xi_i)\\Delta x_i
$$

## 重要图示

![[assets/p001_fig01.png]]

## 主动回忆自测题

> [!question]- 自测 1：定积分的几何意义是什么？
> **参考解析**：当 $f(x) \\ge 0$ 时，表示曲边梯形的有向面积。
"""


@pytest.fixture
def extracted_book(synthetic_stem_pdf: Path, tmp_path: Path) -> tuple[Path, Path, str]:
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    meta = extract_book(
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="stem-obsidian-test",
        ocr_mode="off",  # keep note/obsidian unit tests fast
        render_pages=False,
        extract_images=True,
    )
    return books_dir, notes_dir, meta.slug


def test_save_note_mirrors_assets_and_updates_book_stats(
    extracted_book: tuple[Path, Path, str],
) -> None:
    books_dir, notes_dir, slug = extracted_book
    meta = get_book_meta(books_dir, slug)
    ch01 = meta.chapters[0]

    # Before saving any note
    missing = read_note(notes_dir, slug, ch01.note_filename)
    assert missing.exists is False
    assert missing.content == ""

    doc = save_note(
        notes_dir=notes_dir,
        slug=slug,
        filename=ch01.note_filename,
        content=RICH_CH01_NOTE,
        books_dir=books_dir,
    )

    assert doc.exists is True
    assert doc.filename == ch01.note_filename
    assert doc.frontmatter["mastery"] == "已掌握"
    assert doc.frontmatter["concepts"] == ["定积分", "梯度算子"]
    assert doc.content.endswith("\n")

    # Extracted textbook asset is mirrored into notes/<slug>/assets/
    mirrored_asset = notes_dir / slug / "assets" / "p001_fig01.png"
    assert mirrored_asset.exists() and mirrored_asset.stat().st_size > 0

    # Book summary & note listing reflect completion
    notes_list = list_book_notes(notes_dir, slug)
    assert len(notes_list) == 1
    assert notes_list[0]["filename"] == ch01.note_filename
    assert notes_list[0]["is_moc"] is False

    books = list_books(books_dir, notes_dir)
    assert len(books) == 1
    assert books[0].notes_completed == 1
    assert books[0].chapters_total == 2
    assert books[0].has_moc is False
    assert books[0].chapters[0].has_note is True
    assert books[0].chapters[1].has_note is False


def test_build_moc_generates_progress_table_and_concepts(
    extracted_book: tuple[Path, Path, str],
) -> None:
    books_dir, notes_dir, slug = extracted_book
    meta = get_book_meta(books_dir, slug)
    ch01 = meta.chapters[0]
    save_note(notes_dir, slug, ch01.note_filename, RICH_CH01_NOTE, books_dir=books_dir)

    moc_path = build_moc(books_dir, notes_dir, slug)
    assert moc_path == notes_dir / slug / "00-总览-MOC.md"
    assert moc_path.exists()

    moc_text = moc_path.read_text(encoding="utf-8")
    fm, body = parse_frontmatter(moc_text)
    assert fm["type"] == "moc"
    assert fm["book_slug"] == slug
    assert fm["chapters_completed"] == 1
    assert fm["chapters_total"] == 2

    # Chapter table reflects ch01 completed and ch02 pending
    assert "✅ 已掌握" in body
    assert "⬜ 待生成" in body
    assert f"[[{Path(ch01.note_filename).stem}\\|{ch01.title}]]" in body

    # Concepts aggregated from both frontmatter and body wikilinks
    assert "[[定积分]]" in body
    assert "[[梯度算子]]" in body
    assert "[[微积分基本定理]]" in body

    books = list_books(books_dir, notes_dir)
    assert books[0].has_moc is True


def test_sync_to_obsidian_writes_notes_moc_assets_and_shelf_index(
    extracted_book: tuple[Path, Path, str],
    fake_obsidian_vault: Path,
) -> None:
    books_dir, notes_dir, slug = extracted_book
    meta = get_book_meta(books_dir, slug)
    ch01 = meta.chapters[0]
    save_note(notes_dir, slug, ch01.note_filename, RICH_CH01_NOTE, books_dir=books_dir)

    # Validate public_config_view recognizes simulated .obsidian vault
    cfg_view = public_config_view(AppConfig(obsidian_vault_path=str(fake_obsidian_vault)))
    assert cfg_view["vault_exists"] is True
    assert cfg_view["is_obsidian_vault"] is True

    result = sync_to_obsidian(
        books_dir=books_dir,
        notes_dir=notes_dir,
        slug=slug,
        vault_path=fake_obsidian_vault,
        subdir="AI复习笔记",
        rebuild_moc=True,
    )

    target_dir = fake_obsidian_vault / "AI复习笔记" / "未分类" / slug
    subject_moc = fake_obsidian_vault / "AI复习笔记" / "未分类" / "00-未分类-MOC.md"
    dashboard = fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md"

    assert result.book_slug == slug
    assert result.book_title == meta.title
    assert result.subject == "未分类"
    assert result.course == ""
    assert Path(result.target_dir) == target_dir.resolve()
    assert Path(result.subject_moc_path) == subject_moc.resolve()
    assert Path(result.dashboard_path) == dashboard.resolve()
    assert Path(result.shelf_index_path) == dashboard.resolve()
    assert result.preserved_notes == []

    assert ch01.note_filename in result.copied_notes
    assert "00-总览-MOC.md" in result.copied_notes
    assert "assets/p001_fig01.png" in result.copied_assets

    # Verify files on disk inside Obsidian Vault
    assert (target_dir / ch01.note_filename).exists()
    assert (target_dir / "00-总览-MOC.md").exists()
    assert (target_dir / "assets" / "p001_fig01.png").exists()
    assert subject_moc.exists()
    assert dashboard.exists()

    dashboard_text = dashboard.read_text(encoding="utf-8")
    dashboard_fm, dashboard_body = parse_frontmatter(dashboard_text)
    assert dashboard_fm["type"] == "dashboard"
    assert f"[[未分类/{slug}/00-总览-MOC|" in dashboard_body
    assert "[[未分类/00-未分类-MOC|未分类]]" in dashboard_body


def test_hierarchical_concrete_subjects_optional_subtopic_and_three_level_mocs(
    synthetic_stem_pdf: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
) -> None:
    """Verify concrete subject folders (direct & optional sub-topic), template inference, and 3-level MOCs."""
    assert infer_template_profile("数据库系统") == "cs_engineering"
    assert infer_template_profile("操作系统") == "cs_engineering"
    assert infer_template_profile("线性代数") == "stem_math"
    assert infer_template_profile("高等数学", "考研强化") == "stem_math"
    assert infer_template_profile("微观经济学") == "concept_memory"
    assert infer_template_profile("英语") == "concept_memory"

    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"

    # 1) Direct concrete subject without sub-topic: 数据库系统 -> cs_engineering
    db_meta = extract_book(
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="db-concepts",
        book_title="数据库系统概念",
        subject="数据库系统",
        course="",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
    )
    assert db_meta.subject == "数据库系统"
    assert db_meta.course == ""
    assert db_meta.template_profile == "cs_engineering"

    # 2) Direct concrete subject without sub-topic: 线性代数 -> stem_math
    la_meta = extract_book(
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="mit-linear-algebra",
        book_title="线性代数导论",
        subject="线性代数",
        course="",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
    )
    assert la_meta.subject == "线性代数"
    assert la_meta.template_profile == "stem_math"

    # 3) Concrete subject with optional sub-topic: 高等数学 / 考研强化 -> stem_math
    calc_meta = extract_book(
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="calc-kaoyan",
        book_title="高等数学强化讲义",
        subject="高等数学",
        course="考研强化",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
    )
    assert calc_meta.subject == "高等数学"
    assert calc_meta.course == "考研强化"
    assert calc_meta.template_profile == "stem_math"

    # Save one chapter note for each book
    save_note(
        notes_dir,
        db_meta.slug,
        db_meta.chapters[0].note_filename,
        "---\ntitle: \"第1章 存储引擎与B+树\"\nsubject: \"数据库系统\"\ncourse: \"\"\ntemplate_profile: cs_engineering\nmastery: 待复习\ntags:\n  - AI复习笔记/数据库系统\n---\n\n# 第1章 存储引擎与B+树\n\n核心概念 [[B+树索引]]。\n",
        books_dir=books_dir,
    )
    save_note(
        notes_dir,
        la_meta.slug,
        la_meta.chapters[0].note_filename,
        "---\ntitle: \"第1章 矩阵分解\"\nsubject: \"线性代数\"\ncourse: \"\"\ntemplate_profile: stem_math\nmastery: 已掌握\ntags:\n  - AI复习笔记/线性代数\n---\n\n# 第1章 矩阵分解\n\n核心概念 [[特征值分解]]。\n",
        books_dir=books_dir,
    )
    save_note(
        notes_dir,
        calc_meta.slug,
        calc_meta.chapters[0].note_filename,
        "---\ntitle: \"第1章 极限与连续\"\nsubject: \"高等数学\"\ncourse: \"考研强化\"\ntemplate_profile: stem_math\nmastery: 待复习\ntags:\n  - AI复习笔记/高等数学/考研强化\n---\n\n# 第1章 极限与连续\n\n核心概念 [[洛必达法则]]。\n",
        books_dir=books_dir,
    )

    # Sync all three books
    db_sync = sync_to_obsidian(books_dir, notes_dir, db_meta.slug, fake_obsidian_vault)
    la_sync = sync_to_obsidian(books_dir, notes_dir, la_meta.slug, fake_obsidian_vault)
    calc_sync = sync_to_obsidian(books_dir, notes_dir, calc_meta.slug, fake_obsidian_vault)

    # Verify exact vault folder structure
    db_target = fake_obsidian_vault / "AI复习笔记" / "数据库系统" / "db-concepts"
    la_target = fake_obsidian_vault / "AI复习笔记" / "线性代数" / "mit-linear-algebra"
    calc_target = fake_obsidian_vault / "AI复习笔记" / "高等数学" / "考研强化" / "calc-kaoyan"
    assert Path(db_sync.target_dir) == db_target.resolve()
    assert Path(la_sync.target_dir) == la_target.resolve()
    assert Path(calc_sync.target_dir) == calc_target.resolve()

    # Verify Book MOC frontmatter & backlinks
    calc_moc_text = (calc_target / "00-总览-MOC.md").read_text(encoding="utf-8")
    calc_moc_fm, calc_moc_body = parse_frontmatter(calc_moc_text)
    assert calc_moc_fm["subject"] == "高等数学"
    assert calc_moc_fm["course"] == "考研强化"
    assert "AI复习笔记/高等数学/考研强化" in calc_moc_fm["tags"]
    assert "[[00-高等数学-MOC]]" in calc_moc_body
    assert "[[00-学习总览-Dashboard]]" in calc_moc_body

    # Verify Subject MOCs (1-level and 2-level books)
    db_subj_moc = fake_obsidian_vault / "AI复习笔记" / "数据库系统" / "00-数据库系统-MOC.md"
    la_subj_moc = fake_obsidian_vault / "AI复习笔记" / "线性代数" / "00-线性代数-MOC.md"
    calc_subj_moc = fake_obsidian_vault / "AI复习笔记" / "高等数学" / "00-高等数学-MOC.md"
    assert Path(db_sync.subject_moc_path) == db_subj_moc.resolve()
    assert Path(la_sync.subject_moc_path) == la_subj_moc.resolve()
    assert Path(calc_sync.subject_moc_path) == calc_subj_moc.resolve()
    assert db_subj_moc.exists() and la_subj_moc.exists() and calc_subj_moc.exists()

    db_subj_text = db_subj_moc.read_text(encoding="utf-8")
    assert "[[db-concepts/00-总览-MOC|数据库系统概念]]" in db_subj_text
    assert "[[00-学习总览-Dashboard]]" in db_subj_text

    calc_subj_text = calc_subj_moc.read_text(encoding="utf-8")
    assert "### 考研强化" in calc_subj_text
    assert "[[考研强化/calc-kaoyan/00-总览-MOC|高等数学强化讲义]]" in calc_subj_text

    # Verify Top-level Dashboard aggregates all three concrete subjects cleanly
    dashboard_path = fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md"
    assert Path(calc_sync.dashboard_path) == dashboard_path.resolve()
    dash_text = dashboard_path.read_text(encoding="utf-8")
    dash_fm, dash_body = parse_frontmatter(dash_text)
    assert dash_fm["type"] == "dashboard"
    assert dash_fm["subjects_count"] == 3
    assert dash_fm["books_count"] == 3
    assert dash_fm["notes_count"] == 3
    assert "[[数据库系统/00-数据库系统-MOC|数据库系统]]" in dash_body
    assert "[[线性代数/00-线性代数-MOC|线性代数]]" in dash_body
    assert "[[高等数学/00-高等数学-MOC|高等数学]]" in dash_body
    assert "[[数据库系统/db-concepts/00-总览-MOC|数据库系统概念]]" in dash_body
    assert "[[线性代数/mit-linear-algebra/00-总览-MOC|线性代数导论]]" in dash_body
    assert "[考研强化] [[高等数学/考研强化/calc-kaoyan/00-总览-MOC|高等数学强化讲义]]" in dash_body

    # Verify update_book_taxonomy auto-reinfers template when subject changes
    updated = update_book_taxonomy(books_dir, db_meta.slug, subject="微观经济学", course="核心概念")
    assert updated.subject == "微观经济学"
    assert updated.course == "核心概念"
    assert updated.template_profile == "concept_memory"


def test_obsidian_sync_preserves_handwritten_notes_and_mastery(
    synthetic_stem_pdf: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
) -> None:
    """Re-syncing updated AI notes must preserve Obsidian mastery & user handwritten notes."""
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    meta = extract_book(
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="preserve-demo",
        book_title="操作系统导论",
        subject="操作系统",
        course="",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
    )
    ch01, ch02 = meta.chapters[0], meta.chapters[1]

    # Unit check: placeholder-only existing note should NOT trigger preservation
    placeholder_md = (
        "---\ntitle: \"T\"\nmastery: 待复习\n---\n\n# T\n\n"
        "## 个人批注与错题补充\n\n"
        "<!-- user-notes:start -->\n"
        "> [!todo] 在 Obsidian 中记录你的课堂笔记，再次同步时将自动保留此区块。\n"
        "<!-- user-notes:end -->\n"
    )
    _, did_preserve_placeholder = merge_with_existing_vault_note(placeholder_md, placeholder_md)
    assert did_preserve_placeholder is False

    # Initial AI notes saved locally
    ch01_v1 = (
        "---\n"
        'title: "第1章 进程与线程"\n'
        'subject: "操作系统"\n'
        "mastery: 待复习\n"
        "updated: 2026-12-10\n"
        "---\n\n"
        "# 第1章 进程与线程\n\n"
        "初版 AI 正文：进程是资源分配的基本单位。\n\n"
        "## 个人批注与错题补充\n\n"
        "<!-- user-notes:start -->\n"
        "> [!todo] 在 Obsidian 中记录你的课堂笔记，再次同步时将自动保留此区块。\n"
        "<!-- user-notes:end -->\n"
    )
    ch02_v1 = (
        "---\n"
        'title: "第2章 内存管理"\n'
        'subject: "操作系统"\n'
        "mastery: 待复习\n"
        "updated: 2026-12-10\n"
        "---\n\n"
        "# 第2章 内存管理\n\n"
        "初版 AI 正文：虚拟内存通过页表映射物理页框。\n\n"
        "## 个人批注与错题补充\n\n"
        "<!-- user-notes:start -->\n"
        "> [!todo] 再次同步时将自动保留此区块。\n"
        "<!-- user-notes:end -->\n"
    )
    save_note(notes_dir, meta.slug, ch01.note_filename, ch01_v1, books_dir=books_dir)
    save_note(notes_dir, meta.slug, ch02.note_filename, ch02_v1, books_dir=books_dir)

    first_sync = sync_to_obsidian(books_dir, notes_dir, meta.slug, fake_obsidian_vault)
    assert first_sync.preserved_notes == []
    vault_book_dir = Path(first_sync.target_dir)

    # Simulate user editing ch01 inside Obsidian (with comment markers + mastery: 已掌握)
    vault_ch01 = vault_book_dir / ch01.note_filename
    vault_ch01_edited = ch01_v1.replace("mastery: 待复习", "mastery: 已掌握").replace(
        "> [!todo] 在 Obsidian 中记录你的课堂笔记，再次同步时将自动保留此区块。",
        "- 课堂笔记：上下文切换需要保存寄存器与页表基址 CR3。\n- 错题回顾：[[错题-内核态切换]]",
    )
    vault_ch01.write_text(vault_ch01_edited, encoding="utf-8")

    # Simulate user editing ch02 inside Obsidian directly under heading WITHOUT comment markers
    vault_ch02 = vault_book_dir / ch02.note_filename
    vault_ch02_edited = (
        "---\n"
        'title: "第2章 内存管理"\n'
        'subject: "操作系统"\n'
        "mastery: 需二刷\n"
        "updated: 2026-12-10\n"
        "---\n\n"
        "# 第2章 内存管理\n\n"
        "初版 AI 正文：虚拟内存通过页表映射物理页框。\n\n"
        "## 个人批注与错题补充\n\n"
        "我的手写总结：TLB 未命中时才触发多级页表遍历，注意区分缺页中断！\n"
    )
    vault_ch02.write_text(vault_ch02_edited, encoding="utf-8")

    # Now update local AI notes (fresh AI body, reset mastery: 待复习 & default placeholder)
    ch01_v2 = (
        "---\n"
        'title: "第1章 进程与线程"\n'
        'subject: "操作系统"\n'
        "mastery: 待复习\n"
        "updated: 2026-12-11\n"
        "---\n\n"
        "# 第1章 进程与线程\n\n"
        "第二版 AI 正文：补充了 CFS 调度与多级反馈队列对比。\n\n"
        "## 个人批注与错题补充\n\n"
        "<!-- user-notes:start -->\n"
        "> [!todo] 再次同步时将自动保留此区块。\n"
        "<!-- user-notes:end -->\n"
    )
    ch02_v2 = (
        "---\n"
        'title: "第2章 内存管理"\n'
        'subject: "操作系统"\n'
        "mastery: 待复习\n"
        "updated: 2026-12-11\n"
        "---\n\n"
        "# 第2章 内存管理\n\n"
        "第二版 AI 正文：补充了工作集模型与 Clock 置换算法。\n"
    )
    save_note(notes_dir, meta.slug, ch01.note_filename, ch01_v2, books_dir=books_dir)
    save_note(notes_dir, meta.slug, ch02.note_filename, ch02_v2, books_dir=books_dir)

    # Re-sync with preserve_user_edits=True
    second_sync = sync_to_obsidian(
        books_dir,
        notes_dir,
        meta.slug,
        fake_obsidian_vault,
        preserve_user_edits=True,
    )
    assert ch01.note_filename in second_sync.preserved_notes
    assert ch02.note_filename in second_sync.preserved_notes
    assert "00-总览-MOC.md" not in second_sync.preserved_notes

    # Verify ch01: AI body updated, mastery preserved, marker-wrapped handwritten notes preserved
    ch01_final = vault_ch01.read_text(encoding="utf-8")
    ch01_fm, ch01_body = parse_frontmatter(ch01_final)
    assert ch01_fm["mastery"] == "已掌握"
    assert ch01_fm["updated"] == "2026-12-11"
    assert "第二版 AI 正文：补充了 CFS 调度与多级反馈队列对比。" in ch01_body
    assert "初版 AI 正文" not in ch01_body
    assert "上下文切换需要保存寄存器与页表基址 CR3" in ch01_body
    assert "[[错题-内核态切换]]" in ch01_body
    assert "<!-- user-notes:start -->" in ch01_body
    assert "<!-- user-notes:end -->" in ch01_body

    # Verify ch02: AI body updated, mastery preserved, heading-only handwritten notes appended cleanly
    ch02_final = vault_ch02.read_text(encoding="utf-8")
    ch02_fm, ch02_body = parse_frontmatter(ch02_final)
    assert ch02_fm["mastery"] == "需二刷"
    assert ch02_fm["updated"] == "2026-12-11"
    assert "第二版 AI 正文：补充了工作集模型与 Clock 置换算法。" in ch02_body
    assert "## 个人批注与错题补充" in ch02_body
    assert "TLB 未命中时才触发多级页表遍历" in ch02_body

    # Verify preserve_user_edits=False cleanly overwrites without preserving
    overwrite_sync = sync_to_obsidian(
        books_dir,
        notes_dir,
        meta.slug,
        fake_obsidian_vault,
        preserve_user_edits=False,
    )
    assert overwrite_sync.preserved_notes == []
    ch01_overwritten_fm, ch01_overwritten_body = parse_frontmatter(
        vault_ch01.read_text(encoding="utf-8")
    )
    assert ch01_overwritten_fm["mastery"] == "待复习"
    assert "上下文切换需要保存寄存器" not in ch01_overwritten_body


def test_sync_to_obsidian_missing_vault_raises(
    extracted_book: tuple[Path, Path, str],
    tmp_path: Path,
) -> None:
    books_dir, notes_dir, slug = extracted_book
    with pytest.raises(FileNotFoundError):
        sync_to_obsidian(
            books_dir=books_dir,
            notes_dir=notes_dir,
            slug=slug,
            vault_path=tmp_path / "nonexistent_vault",
        )


def test_chat_history_persistence_and_terminal_skill_prompt(
    extracted_book: tuple[Path, Path, str],
) -> None:
    books_dir, _notes_dir, slug = extracted_book
    meta = get_book_meta(books_dir, slug)
    ch01 = meta.chapters[0]

    assert load_chat_history(books_dir, slug, "ch01") == []

    messages = [
        {"id": "m1", "role": "user", "content": "推导定积分定义"},
        {"id": "m2", "role": "assistant", "content": "见右侧 Canvas"},
    ]
    save_chat_history(books_dir, slug, "ch01", messages)
    assert load_chat_history(books_dir, slug, "ch01") == messages

    prompt = build_terminal_skill_prompt(
        book=meta,
        chapter=ch01,
        instruction="补充 3 道折叠自测题",
        selected_text="∫ f(x) dx",
    )
    assert "pdf-review-notes" in prompt
    assert f"uv run study chapter {slug} ch01" in prompt
    assert f"notes/{slug}/{ch01.note_filename}" in prompt
    assert "∫ f(x) dx" in prompt
    assert "补充 3 道折叠自测题" in prompt
    assert f"uv run study build-moc {slug}" in prompt
    assert f".agents/skills/pdf-review-notes/references/templates/{meta.template_profile}.md" in prompt
    assert "<!-- user-notes:start -->" in prompt


def test_cli_save_note_handles_unquoted_yaml_date_frontmatter(
    synthetic_stem_pdf: Path, tmp_path: Path
) -> None:
    """Regression: `uv run study save-note` must serialize YAML `updated: YYYY-MM-DD` dates cleanly."""
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    meta = extract_book(
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="cli-date-test",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
    )
    ch01 = meta.chapters[0]
    src_note = tmp_path / "note_with_date.md"
    src_note.write_text(RICH_CH01_NOTE, encoding="utf-8")

    env = dict(os.environ)
    env["STUDY_PROJECT_ROOT"] = str(tmp_path)
    proc = subprocess.run(
        [
            "uv",
            "run",
            "study",
            "save-note",
            meta.slug,
            ch01.note_filename,
            "--from-file",
            str(src_note),
        ],
        cwd=str(get_project_root()),
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert proc.returncode == 0, f"study save-note failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    payload = json.loads(proc.stdout)
    assert payload["note"]["exists"] is True
    assert payload["note"]["frontmatter"]["updated"] == "2026-12-10"


def test_obsidian_cli_wrapper_and_root_init_safe_behavior(
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify obsidian_cli wrapper parses CLI outputs, degrades on IPC errors, and initializes root safely."""
    from ai_learning.notes import obsidian_cli
    from ai_learning.notes.obsidian import ensure_obsidian_root_initialized

    # Seed pre-existing user files in the mock vault that MUST remain untouched
    (fake_obsidian_vault / "123.md").write_text("# user note\n", encoding="utf-8")
    (fake_obsidian_vault / "欢迎.md").write_text("# welcome\n", encoding="utf-8")

    shelf_root = ensure_obsidian_root_initialized(fake_obsidian_vault, "AI复习笔记")
    assert shelf_root == (fake_obsidian_vault / "AI复习笔记").resolve()
    assert (shelf_root / "00-学习总览-Dashboard.md").exists()
    assert (fake_obsidian_vault / "123.md").read_text(encoding="utf-8") == "# user note\n"
    assert (fake_obsidian_vault / "欢迎.md").read_text(encoding="utf-8") == "# welcome\n"

    # Mock official obsidian CLI responses
    monkeypatch.setattr(obsidian_cli.shutil, "which", lambda cmd: "/opt/homebrew/bin/obsidian")

    def _fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        args = cmd[1:]
        if args == ["vaults", "verbose"]:
            return subprocess.CompletedProcess(
                cmd, 0, stdout=f"notes\t{fake_obsidian_vault}\n", stderr=""
            )
        if args == ["vault", "info=name"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="name\tnotes\n", stderr="")
        if args == ["vault", "info=path"]:
            return subprocess.CompletedProcess(
                cmd, 0, stdout=f"path\t{fake_obsidian_vault}\n", stderr=""
            )
        if args[-1] == "folders":
            return subprocess.CompletedProcess(
                cmd, 0, stdout="AI复习笔记\nAI复习笔记/数据库系统\n", stderr=""
            )
        if "open" in args:
            return subprocess.CompletedProcess(cmd, 0, stdout="Opened", stderr="")
        return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="unknown")

    monkeypatch.setattr(obsidian_cli.subprocess, "run", _fake_run)

    assert obsidian_cli.is_obsidian_cli_installed() is True
    vaults = obsidian_cli.list_obsidian_vaults()
    assert vaults == [{"name": "notes", "path": str(fake_obsidian_vault)}]
    assert obsidian_cli.get_active_obsidian_vault() == {
        "name": "notes",
        "path": str(fake_obsidian_vault),
    }
    assert "AI复习笔记/数据库系统" in obsidian_cli.list_obsidian_folders("notes")
    opened, detail = obsidian_cli.open_in_obsidian("AI复习笔记/数据库系统/第3章.md", vault_name="notes")
    assert opened is True
    assert detail

    cfg = AppConfig(
        obsidian_vault_path=str(fake_obsidian_vault),
        obsidian_vault_name="notes",
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
    )
    status = obsidian_cli.get_obsidian_status(cfg)
    assert status["cli_available"] is True
    assert status["obsidian_running"] is True
    assert status["connected"] is True
    assert status["configured_vault_name"] == "notes"
    assert "AI复习笔记" in status["folders"]

    # Graceful degradation on timeout / IPC failure (never raises!)
    def _timeout_run(*_args: object, **_kwargs: object) -> subprocess.CompletedProcess[str]:
        raise subprocess.TimeoutExpired(cmd=["obsidian"], timeout=5.0)

    monkeypatch.setattr(obsidian_cli.subprocess, "run", _timeout_run)
    assert obsidian_cli.list_obsidian_vaults() == []
    assert obsidian_cli.get_active_obsidian_vault() is None
    ok_open, msg_open = obsidian_cli.open_in_obsidian("AI复习笔记/demo.md")
    assert ok_open is False and "超时" in msg_open
    fallback_status = obsidian_cli.get_obsidian_status(cfg)
    assert fallback_status["obsidian_running"] is False
    assert fallback_status["connected"] is True
    assert "AI复习笔记" in fallback_status["folders"]


def test_cli_sessions_and_direct_mode_prompt_and_mixed_subject_moc(
    synthetic_pptx: Path,
    synthetic_stem_pdf: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
) -> None:
    """Verify CLI session persistence, direct-mode prompt paths, and mixed slide + textbook MOC."""
    from ai_learning.notes.manager import load_cli_sessions, save_cli_sessions

    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    cfg = AppConfig(
        obsidian_vault_path=str(fake_obsidian_vault),
        obsidian_vault_name="MockVault",
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
        auto_sync_obsidian=True,
    )

    # Extract both a PPTX slide deck AND a full textbook under the same concrete subject `数据库系统`
    ppt_meta = extract_book(
        pdf_path=synthetic_pptx,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="db-slides-ch3",
        subject="数据库系统",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
    )
    book_meta = extract_book(
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="db-textbook",
        book_title="数据库系统概念教材",
        subject="数据库系统",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
    )

    # CLI session ID persistence per driver
    assert load_cli_sessions(books_dir, ppt_meta.slug, "ch01") == {}
    save_cli_sessions(books_dir, ppt_meta.slug, "ch01", {"claude": "sess-1", "codex": "thr-2"})
    assert load_cli_sessions(books_dir, ppt_meta.slug, "ch01") == {
        "claude": "sess-1",
        "codex": "thr-2",
    }

    # Direct-mode terminal prompt carries source kind & exact Obsidian vault path
    prompt = build_terminal_skill_prompt(
        book=ppt_meta,
        chapter=ppt_meta.chapters[0],
        instruction="融合本节 PPT 生成复习笔记",
        cfg=cfg,
    )
    expected_ppt_path = (
        fake_obsidian_vault / "AI复习笔记" / "数据库系统" / ppt_meta.chapters[0].note_filename
    ).resolve()
    assert "单章 PPT 课件" in prompt
    assert str(expected_ppt_path) in prompt

    # Save notes for both in direct mode -> Subject MOC & Dashboard list BOTH cleanly!
    save_note(
        notes_dir,
        ppt_meta.slug,
        ppt_meta.chapters[0].note_filename,
        '---\ntitle: "第3章 事务与并发控制"\nsource_kind: slides\nmastery: 待复习\n---\n\n# 事务与并发控制\n',
        books_dir=books_dir,
        cfg=cfg,
    )
    save_note(
        notes_dir,
        book_meta.slug,
        book_meta.chapters[0].note_filename,
        '---\ntitle: "第1章 存储引擎"\nsource_kind: textbook\nmastery: 已掌握\n---\n\n# 存储引擎\n',
        books_dir=books_dir,
        cfg=cfg,
    )

    subject_moc = (fake_obsidian_vault / "AI复习笔记" / "数据库系统" / "00-数据库系统-MOC.md").read_text(
        encoding="utf-8"
    )
    assert "[[第3章-事务与并发控制|第3章 事务与并发控制]]" in subject_moc
    assert "[[db-textbook/00-总览-MOC|数据库系统概念教材]]" in subject_moc

    dashboard = (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").read_text(
        encoding="utf-8"
    )
    assert "[[数据库系统/第3章-事务与并发控制|第3章 事务与并发控制]]" in dashboard
    assert "[[数据库系统/db-textbook/00-总览-MOC|数据库系统概念教材]]" in dashboard


# ---------------------------------------------------------------------------
# Obsidian URI fallback & open_in_obsidian tests (fully mocked; never launches GUI)
# ---------------------------------------------------------------------------


def test_build_obsidian_open_uri_vault_name_and_vault_path_fallback(
    fake_obsidian_vault: Path,
) -> None:
    """build_obsidian_open_uri encodes Chinese/spaces for vault_name and supports vault_path fallback."""
    from urllib.parse import quote

    from ai_learning.notes.obsidian_cli import build_obsidian_open_uri

    # 1) With vault_name (Chinese paths, spaces, backslashes, leading slash)
    uri_by_name = build_obsidian_open_uri(
        "/AI复习笔记\\数据库系统/第3章 事务.md",
        vault_name="My Notes",
        vault_path=fake_obsidian_vault,
    )
    assert uri_by_name == (
        "obsidian://open?vault=My%20Notes&file="
        f"{quote('AI复习笔记/数据库系统/第3章 事务.md', safe='/')}"
    )

    # 2) Fallback to vault_path when vault_name is empty
    uri_by_path = build_obsidian_open_uri(
        "/AI复习笔记/第1章 绪论.md",
        vault_name="",
        vault_path=fake_obsidian_vault,
    )
    expected_abs = fake_obsidian_vault.resolve() / "AI复习笔记/第1章 绪论.md"
    assert uri_by_path == f"obsidian://open?path={quote(str(expected_abs), safe='/')}"

    # 3) Returns empty string when neither vault_name nor vault_path is provided, or rel_path is empty
    assert build_obsidian_open_uri("AI复习笔记/demo.md") == ""
    assert build_obsidian_open_uri("   ", vault_name="notes", vault_path=fake_obsidian_vault) == ""


def test_open_in_obsidian_succeeds_via_cli_when_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """open_in_obsidian returns immediately when Obsidian CLI succeeds without calling OS URI opener."""
    from ai_learning.notes import obsidian_cli

    monkeypatch.setattr(
        obsidian_cli.shutil,
        "which",
        lambda cmd: "/opt/homebrew/bin/obsidian" if cmd == "obsidian" else None,
    )

    cli_calls: list[list[str]] = []

    def _fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        cli_calls.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, stdout="Opened", stderr="")

    def _forbid_os_open(*_args: object, **_kwargs: object) -> tuple[bool, str]:
        raise AssertionError("_open_uri_with_os must not be called when Obsidian CLI succeeds")

    monkeypatch.setattr(obsidian_cli.subprocess, "run", _fake_run)
    monkeypatch.setattr(obsidian_cli, "_open_uri_with_os", _forbid_os_open)

    opened, detail = obsidian_cli.open_in_obsidian(
        "AI复习笔记/数据库系统/第3章.md",
        vault_name="notes",
    )
    assert opened is True
    assert detail == "Opened"
    assert cli_calls == [
        [
            "/opt/homebrew/bin/obsidian",
            "vault=notes",
            "open",
            "path=AI复习笔记/数据库系统/第3章.md",
        ]
    ]


def test_open_in_obsidian_falls_back_to_macos_open_uri_when_obsidian_not_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When CLI reports Obsidian is not running, open_in_obsidian wakes Obsidian via macOS `open`."""
    from ai_learning.notes import obsidian_cli

    ipc_err = "The CLI is unable to find Obsidian. Please make sure Obsidian is running and try again."

    monkeypatch.setattr(obsidian_cli.sys, "platform", "darwin")
    monkeypatch.setattr(
        obsidian_cli.shutil,
        "which",
        lambda cmd: "/opt/homebrew/bin/obsidian" if cmd == "obsidian" else None,
    )

    # Variant A: CLI exits non-zero with IPC message on stderr
    recorded_cmds: list[list[str]] = []

    def _fake_run_stderr(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        recorded_cmds.append(cmd)
        if cmd[0] == "/opt/homebrew/bin/obsidian":
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr=ipc_err)
        if cmd[0] == "open":
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")
        raise AssertionError(f"Unexpected command: {cmd}")

    monkeypatch.setattr(obsidian_cli.subprocess, "run", _fake_run_stderr)

    rel = "AI复习笔记/数据库系统/第3章 事务.md"
    expected_uri = obsidian_cli.build_obsidian_open_uri(rel, vault_name="notes")

    opened, detail = obsidian_cli.open_in_obsidian(rel, vault_name="notes")
    assert opened is True
    assert detail == f"已通过 Obsidian 协议唤醒并打开：{rel}"
    assert recorded_cmds == [
        ["/opt/homebrew/bin/obsidian", "vault=notes", "open", f"path={rel}"],
        ["open", expected_uri],
    ]

    # Variant B: CLI exits 0 but prints IPC error on stdout
    recorded_cmds.clear()

    def _fake_run_stdout(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        recorded_cmds.append(cmd)
        if cmd[0] == "/opt/homebrew/bin/obsidian":
            return subprocess.CompletedProcess(cmd, 0, stdout=ipc_err, stderr="")
        if cmd[0] == "open":
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")
        raise AssertionError(f"Unexpected command: {cmd}")

    monkeypatch.setattr(obsidian_cli.subprocess, "run", _fake_run_stdout)

    opened_b, detail_b = obsidian_cli.open_in_obsidian(rel, vault_name="notes")
    assert opened_b is True
    assert detail_b == f"已通过 Obsidian 协议唤醒并打开：{rel}"
    assert recorded_cmds[-1] == ["open", expected_uri]


def test_open_in_obsidian_falls_back_to_uri_when_cli_binary_missing(
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When `obsidian` CLI is not installed, open_in_obsidian falls back cleanly to `obsidian://` URI."""
    from ai_learning.notes import obsidian_cli

    monkeypatch.setattr(obsidian_cli.shutil, "which", lambda _cmd: None)

    opened_uris: list[str] = []

    def _fake_os_open(uri: str, timeout: float = 8.0) -> tuple[bool, str]:
        opened_uris.append(uri)
        return True, "ok"

    monkeypatch.setattr(obsidian_cli, "_open_uri_with_os", _fake_os_open)

    rel = "AI复习笔记/数据库系统/第3章.md"
    ok1, detail1 = obsidian_cli.open_in_obsidian(rel, vault_name="notes")
    assert ok1 is True
    assert detail1 == f"已通过 Obsidian 协议唤醒并打开：{rel}"
    assert opened_uris[-1] == obsidian_cli.build_obsidian_open_uri(rel, vault_name="notes")

    # Also works with empty vault_name using vault_path fallback
    ok2, detail2 = obsidian_cli.open_in_obsidian(rel, vault_name="", vault_path=fake_obsidian_vault)
    assert ok2 is True
    assert detail2 == f"已通过 Obsidian 协议唤醒并打开：{rel}"
    assert opened_uris[-1] == obsidian_cli.build_obsidian_open_uri(
        rel, vault_name="", vault_path=fake_obsidian_vault
    )


def test_open_in_obsidian_returns_friendly_chinese_error_when_both_cli_and_uri_fail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When both CLI and OS URI handler fail, return clear Chinese guidance instead of raw English."""
    from ai_learning.notes import obsidian_cli

    ipc_err = "The CLI is unable to find Obsidian. Please make sure Obsidian is running and try again."
    monkeypatch.setattr(
        obsidian_cli.shutil,
        "which",
        lambda cmd: "/opt/homebrew/bin/obsidian" if cmd == "obsidian" else None,
    )
    monkeypatch.setattr(
        obsidian_cli,
        "_run_obsidian_cmd",
        lambda _args, timeout=8.0: (False, "", ipc_err),
    )
    monkeypatch.setattr(
        obsidian_cli,
        "_open_uri_with_os",
        lambda _uri, timeout=8.0: (False, "系统未能唤醒 Obsidian（No application knows how to open URL）"),
    )

    ok, detail = obsidian_cli.open_in_obsidian("AI复习笔记/demo.md", vault_name="notes")
    assert ok is False
    assert "The CLI is unable to find Obsidian" not in detail
    assert "未检测到运行中的 Obsidian 桌面端" in detail
    assert "请确认已安装并启动 Obsidian 桌面端后重试" in detail


def test_api_obsidian_open_uri_fallback_returns_opened_true_and_uri(
    tmp_path: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST /api/obsidian/open returns opened=True + uri when CLI IPC fails and URI launcher succeeds."""
    from fastapi.testclient import TestClient

    from ai_learning.notes import obsidian_cli
    from ai_learning.web.app import create_app

    monkeypatch.setenv("STUDY_PROJECT_ROOT", str(tmp_path))
    for var in (
        "OBSIDIAN_VAULT_PATH",
        "OBSIDIAN_VAULT_NAME",
        "OBSIDIAN_SUBDIR",
        "STORAGE_MODE",
        "AUTO_SYNC_OBSIDIAN",
    ):
        monkeypatch.delenv(var, raising=False)
    (tmp_path / "data" / "books").mkdir(parents=True, exist_ok=True)
    (tmp_path / "notes").mkdir(parents=True, exist_ok=True)

    ipc_err = "The CLI is unable to find Obsidian. Please make sure Obsidian is running and try again."
    monkeypatch.setattr(obsidian_cli.sys, "platform", "darwin")
    monkeypatch.setattr(
        obsidian_cli.shutil,
        "which",
        lambda cmd: "/opt/homebrew/bin/obsidian" if cmd == "obsidian" else None,
    )

    os_open_cmds: list[list[str]] = []

    def _fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        if cmd[0] == "/opt/homebrew/bin/obsidian":
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr=ipc_err)
        if cmd[0] == "open":
            os_open_cmds.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")
        raise AssertionError(f"Unexpected command: {cmd}")

    monkeypatch.setattr(obsidian_cli.subprocess, "run", _fake_run)

    with TestClient(create_app()) as client:
        conn = client.post(
            "/api/obsidian/connect",
            json={
                "vault_path": str(fake_obsidian_vault),
                "vault_name": "MockVault",
                "subdir": "AI复习笔记",
            },
        )
        assert conn.status_code == 200, conn.text

        rel_path = "AI复习笔记/数据库系统/第3章 事务.md"
        note_file = fake_obsidian_vault / rel_path
        note_file.parent.mkdir(parents=True, exist_ok=True)
        note_file.write_text("# 第3章 事务\n", encoding="utf-8")

        resp = client.post("/api/obsidian/open", json={"rel_path": rel_path})
        assert resp.status_code == 200, resp.text
        data = resp.json()
        expected_uri = obsidian_cli.build_obsidian_open_uri(
            rel_path,
            vault_name="MockVault",
            vault_path=fake_obsidian_vault,
        )
        assert data["opened"] is True
        assert data["path"] == rel_path
        assert data["uri"] == expected_uri
        assert "已通过 Obsidian 协议唤醒并打开" in data["detail"]
        assert os_open_cmds == [["open", expected_uri]]

        # Also verify vault_path fallback via /api/obsidian/open when vault_name is cleared
        cfg_resp = client.put("/api/config", json={"obsidian_vault_name": ""})
        assert cfg_resp.status_code == 200, cfg_resp.text
        os_open_cmds.clear()

        resp2 = client.post("/api/obsidian/open", json={"rel_path": rel_path})
        assert resp2.status_code == 200, resp2.text
        data2 = resp2.json()
        expected_path_uri = obsidian_cli.build_obsidian_open_uri(
            rel_path,
            vault_name="",
            vault_path=fake_obsidian_vault,
        )
        assert data2["opened"] is True
        assert data2["uri"] == expected_path_uri
        assert data2["uri"].startswith("obsidian://open?path=")
        assert os_open_cmds == [["open", expected_path_uri]]


