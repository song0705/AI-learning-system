"""Comprehensive V2 tests for pre-write note snapshots, one-click rollback, and Precision Context Router."""

from __future__ import annotations

import importlib
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_learning.agents.context_router import ContextPack, build_precision_context_pack
from ai_learning.agents.transport import (
    make_cli_meta_event,
    make_done_event,
    make_file_changed_event,
    make_status_event,
    make_token_event,
)
from ai_learning.config import AppConfig
from ai_learning.notes.manager import read_note, save_note
from ai_learning.notes.snapshots import (
    SnapshotMeta,
    SnapshotRecord,
    create_note_snapshot,
    get_note_snapshot,
    list_note_snapshots,
    rollback_note_snapshot,
)
from ai_learning.pdf_pipeline import extract_book
from ai_learning.pdf_pipeline.extractor import BookMetadata, ChapterMeta, PageContent
from ai_learning.web.app import create_app


@pytest.fixture
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Isolate `STUDY_PROJECT_ROOT` to `tmp_path` so real repo & real vault are never touched."""
    monkeypatch.setenv("STUDY_PROJECT_ROOT", str(tmp_path))
    for var in (
        "OBSIDIAN_VAULT_PATH",
        "OBSIDIAN_VAULT_NAME",
        "OBSIDIAN_SUBDIR",
        "STORAGE_MODE",
        "AUTO_SYNC_OBSIDIAN",
        "DEFAULT_CLI_AGENT",
        "LLM_BASE_URL",
        "LLM_API_KEY",
        "LLM_MODEL",
    ):
        monkeypatch.delenv(var, raising=False)
    (tmp_path / "data" / "books").mkdir(parents=True, exist_ok=True)
    (tmp_path / "notes").mkdir(parents=True, exist_ok=True)
    return tmp_path


def _make_12_page_database_chapter() -> tuple[BookMetadata, ChapterMeta, list[PageContent]]:
    """Create a 12-page synthetic lecture chapter with distinct per-page STEM/CS topics."""
    page_topics: list[tuple[int, str, bool]] = [
        (1, "课程导论：数据库系统体系结构与三级模式两级映像（外模式、概念模式、内模式）。", False),
        (2, "关系模型基础：域、笛卡尔积、关系代数选择投影连接运算与完整性约束。", False),
        (3, "B+树索引结构：叶节点有序链表、节点分裂合并策略与扇出系数计算。", True),
        (4, "查询优化器：基于代价的优化 CBO、选择率估计与连接顺序动态规划。", False),
        (5, "事务 ACID 特性：原子性 Atomicity、一致性 Consistency、隔离性、持久性。", False),
        (6, "并发异常现象：脏写 Dirty Write、脏读 Dirty Read、不可重复读与幻读 Phantom。", False),
        (
            7,
            "两阶段锁协议 (2PL) 与严格 2PL：增长阶段只加锁不解锁，缩减阶段只解锁不加锁；"
            "冲突可串行化前驱图 G=(V,E) 无环判定定理。",
            True,
        ),
        (8, "多版本并发控制 MVCC：ReadView 快照读、undo log 版本链与 Next-Key Lock 间隙锁。", False),
        (9, "死锁检测与预防：等待图 Wait-For Graph、Wait-Die 与 Wound-Wait 时间戳策略。", False),
        (
            10,
            "ARIES 崩溃恢复算法：Write-Ahead Logging (WAL) 先写日志原则、Analysis/Redo/Undo 三阶段、"
            "脏页表 DPT 与补偿日志记录 CLR。",
            True,
        ),
        (11, "分布式事务提交协议：两阶段提交 2PC 协调者阻塞问题与三阶段提交 3PC 超时机制。", False),
        (12, "本章小结与课后作业安排：实验环境配置与提交截止日期说明。", False),
    ]

    pages = [
        PageContent(
            page=pnum,
            text=text,
            has_formulas=has_formula,
            page_image=f"pages/page_{pnum:04d}.png",
        )
        for pnum, text, has_formula in page_topics
    ]
    chapter = ChapterMeta(
        chapter_id="ch01",
        index=1,
        title="第3章 事务与并发控制",
        start_page=1,
        end_page=12,
        source="slides",
        note_filename="第3章-事务与并发控制.md",
        page_images=[p.page_image for p in pages if p.page_image],
        formula_heavy_pages=[3, 7, 10],
    )
    book = BookMetadata(
        slug="db-ch03-12p",
        title="第3章 事务与并发控制",
        file_name="第3章-事务与并发控制.pdf",
        source_pdf="source.pdf",
        subject="数据库系统",
        course="事务管理",
        template_profile="cs_engineering",
        source_kind="slides",
        page_count=12,
        has_toc=False,
        chapters=[chapter],
        created_at="2026-12-10T00:00:00Z",
        updated_at="2026-12-10T00:00:00Z",
    )
    return book, chapter, pages


def test_create_note_snapshot_dedup_and_pruning(tmp_path: Path) -> None:
    """Verify `create_note_snapshot` persists JSON, deduplicates identical SHA-256, and prunes old entries."""
    books_dir = tmp_path / "data" / "books"
    slug = "linear-algebra"
    filename = "01-特征值.md"

    # Empty / whitespace content returns None
    assert create_note_snapshot(books_dir, slug, filename, "   \n\t ") is None
    assert list_note_snapshots(books_dir, slug, filename) == []

    # First snapshot succeeds with delta_chars == 0
    s1 = create_note_snapshot(
        books_dir,
        slug,
        filename,
        "# 版本 1\n特征值定义 $Ax = \\lambda x$。\n",
        reason="before_cli:claude",
        max_snapshots=3,
    )
    assert isinstance(s1, SnapshotMeta)
    assert s1.book_slug == slug
    assert s1.filename == filename
    assert s1.reason == "before_cli:claude"
    assert s1.delta_chars == 0

    # Identical SHA-256 content MUST be deduplicated (returns None)
    dup = create_note_snapshot(
        books_dir,
        slug,
        filename,
        "# 版本 1\n特征值定义 $Ax = \\lambda x$。\n",
        reason="before_save",
        max_snapshots=3,
    )
    assert dup is None
    assert len(list_note_snapshots(books_dir, slug, filename)) == 1

    # Create 4 more distinct versions with max_snapshots=3 -> prunes oldest so only 3 remain
    created_ids: list[str] = [s1.snapshot_id]
    prev_len = s1.char_count
    for idx in range(2, 6):
        body = f"# 版本 {idx}\n" + ("特征向量推导补充内容。\n" * idx)
        snap = create_note_snapshot(
            books_dir,
            slug,
            filename,
            body,
            reason=f"before_save_v{idx}",
            max_snapshots=3,
        )
        assert snap is not None
        assert snap.delta_chars == len(body) - prev_len
        prev_len = len(body)
        created_ids.append(snap.snapshot_id)

    remaining = list_note_snapshots(books_dir, slug, filename)
    assert len(remaining) == 3
    # Newest-first ordering -> versions 5, 4, 3 kept; versions 1, 2 pruned
    assert [m.snapshot_id for m in remaining] == list(reversed(created_ids[-3:]))
    assert [m.reason for m in remaining] == [
        "before_save_v5",
        "before_save_v4",
        "before_save_v3",
    ]

    # Pruned snapshot raises FileNotFoundError; kept snapshot loads full SnapshotRecord
    with pytest.raises(FileNotFoundError):
        get_note_snapshot(books_dir, slug, filename, created_ids[0])

    latest_rec = get_note_snapshot(books_dir, slug, filename, created_ids[-1])
    assert isinstance(latest_rec, SnapshotRecord)
    assert "# 版本 5" in latest_rec.content


def test_rollback_note_snapshot_creates_safety_backup_and_restores_obsidian_vault(
    synthetic_pptx: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
) -> None:
    """Verify `rollback_note_snapshot` saves `before_rollback` safety snapshot and restores Obsidian file."""
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    cfg = AppConfig(
        obsidian_vault_path=str(fake_obsidian_vault),
        obsidian_vault_name="MockVault",
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
        auto_sync_obsidian=True,
    )

    meta = extract_book(
        pdf_path=synthetic_pptx,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="db-rollback-test",
        subject="数据库系统",
        ocr_mode="off",
        render_pages=False,
    )
    filename = meta.chapters[0].note_filename

    v1_content = (
        "---\n"
        'title: "第3章 事务与并发控制"\n'
        'subject: "数据库系统"\n'
        "source_kind: slides\n"
        "mastery: 待复习\n"
        "---\n\n"
        "# 第3章 事务与并发控制 (V1 稳定版)\n\n"
        "这是初版核心总结。\n"
    )
    v2_content = (
        "---\n"
        'title: "第3章 事务与并发控制"\n'
        'subject: "数据库系统"\n'
        "source_kind: slides\n"
        "mastery: 复习中\n"
        "---\n\n"
        "# 第3章 事务与并发控制 (V2 误改版)\n\n"
        "这段改写不小心删掉了 ACID 推导！\n"
    )

    save_note(notes_dir, meta.slug, filename, v1_content, books_dir=books_dir, cfg=cfg)
    snap_v1 = create_note_snapshot(
        books_dir, meta.slug, filename, v1_content, reason="before_cli:claude"
    )
    assert snap_v1 is not None

    # Mutate note in Obsidian vault to V2
    save_note(
        notes_dir,
        meta.slug,
        filename,
        v2_content,
        books_dir=books_dir,
        cfg=cfg,
        preserve_existing=False,
    )
    vault_note = fake_obsidian_vault / "AI复习笔记" / "数据库系统" / filename
    assert vault_note.read_text(encoding="utf-8") == v2_content

    # Rollback to snap_v1
    restored_doc, restored_meta = rollback_note_snapshot(
        books_dir=books_dir,
        notes_dir=notes_dir,
        slug=meta.slug,
        filename=filename,
        snapshot_id=snap_v1.snapshot_id,
        cfg=cfg,
    )

    assert restored_meta.snapshot_id == snap_v1.snapshot_id
    assert restored_doc.exists is True
    assert restored_doc.content == v1_content
    # Restored directly inside Obsidian vault on disk!
    assert vault_note.read_text(encoding="utf-8") == v1_content
    assert read_note(notes_dir, meta.slug, filename, books_dir=books_dir, cfg=cfg).content == v1_content

    # Safety snapshot (`before_rollback`) MUST contain V2 so rollback itself is reversible!
    all_snaps = list_note_snapshots(books_dir, meta.slug, filename)
    assert len(all_snaps) == 2
    assert all_snaps[0].reason == "before_rollback"
    safety_rec = get_note_snapshot(books_dir, meta.slug, filename, all_snaps[0].snapshot_id)
    assert safety_rec.content == v2_content


def test_snapshots_and_rollback_http_endpoints_end_to_end(
    isolated_env: Path,
    synthetic_pptx: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Verify `GET .../snapshots`, `PUT` with `snapshot_reason`, and `POST .../rollback` end-to-end."""
    with TestClient(create_app()) as client:
        conn = client.post(
            "/api/obsidian/connect",
            json={"vault_path": str(fake_obsidian_vault), "subdir": "AI复习笔记"},
        )
        assert conn.status_code == 200

        with synthetic_pptx.open("rb") as fh:
            up = client.post(
                "/api/books/upload",
                files={"file": ("第3章-事务与并发控制.pptx", fh, "application/octet-stream")},
                data={"subject": "数据库系统", "ocr_mode": "off", "render_pages": "false"},
            )
        assert up.status_code == 200
        book = up.json()["book"]
        slug = book["slug"]
        filename = book["chapters"][0]["note_filename"]
        vault_note = fake_obsidian_vault / "AI复习笔记" / "数据库系统" / filename

        v1 = "---\ntitle: \"第3章 事务与并发控制\"\nsubject: \"数据库系统\"\nsource_kind: slides\n---\n\n# V1 原始笔记\nACID 核心内容。\n"
        v2 = "---\ntitle: \"第3章 事务与并发控制\"\nsubject: \"数据库系统\"\nsource_kind: slides\n---\n\n# V2 二次编辑\n新增了 MVCC 版本链。\n"
        v3 = "---\ntitle: \"第3章 事务与并发控制\"\nsubject: \"数据库系统\"\nsource_kind: slides\n---\n\n# V3 应用画布\n准备回滚测试的内容。\n"

        # Save V1 (no prior note yet -> 0 snapshots)
        assert client.put(
            f"/api/books/{slug}/notes/{filename}",
            json={"content": v1, "snapshot_reason": "before_save"},
        ).status_code == 200
        assert client.get(f"/api/books/{slug}/notes/{filename}/snapshots").json()["snapshots"] == []

        # Save V2 -> snapshots V1 with reason `before_save`
        assert client.put(
            f"/api/books/{slug}/notes/{filename}",
            json={"content": v2, "snapshot_reason": "before_save"},
        ).status_code == 200

        # Save V3 -> snapshots V2 with reason `before_canvas_apply`
        assert client.put(
            f"/api/books/{slug}/notes/{filename}",
            json={"content": v3, "snapshot_reason": "before_canvas_apply"},
        ).status_code == 200

        snaps_resp = client.get(f"/api/books/{slug}/notes/{filename}/snapshots")
        assert snaps_resp.status_code == 200
        snaps = snaps_resp.json()["snapshots"]
        assert len(snaps) == 2
        assert snaps[0]["reason"] == "before_canvas_apply"  # V2 backup
        assert snaps[1]["reason"] == "before_save"  # V1 backup
        v1_snap_id = snaps[1]["snapshot_id"]

        # Rollback via HTTP POST to V1
        rb_resp = client.post(
            f"/api/books/{slug}/notes/{filename}/rollback",
            json={"snapshot_id": v1_snap_id},
        )
        assert rb_resp.status_code == 200, rb_resp.text
        rb_data = rb_resp.json()
        assert rb_data["restored_snapshot_id"] == v1_snap_id
        assert rb_data["note"]["content"] == v1
        assert vault_note.read_text(encoding="utf-8") == v1
        assert len(rb_data["snapshots"]) == 3
        assert rb_data["snapshots"][0]["reason"] == "before_rollback"

        # Invalid snapshot id -> 404
        bad_rb = client.post(
            f"/api/books/{slug}/notes/{filename}/rollback",
            json={"snapshot_id": "9999999999999_deadbeef"},
        )
        assert bad_rb.status_code == 404


def test_precision_context_router_explicit_citation_lexical_and_full_mode() -> None:
    """Verify `build_precision_context_pack` across explicit `(Slide 7)`, lexical ranking, and full mode."""
    book, chapter, pages = _make_12_page_database_chapter()
    existing_note = (
        "---\n"
        'title: "第3章 事务与并发控制"\n'
        "---\n\n"
        "# 第3章 事务与并发控制\n\n"
        "## 1. ACID 特性与隔离异常\n"
        "脏读与幻读对比 (Slide 5–6)。\n\n"
        "## 2. 两阶段锁协议 (2PL)\n"
        "严格 2PL 避免级联回滚，冲突可串行化通过前驱图判环 (Slide 7)。\n\n"
        "## 3. ARIES 恢复机制\n"
        "WAL 先写日志保障持久性 (Slide 10)。\n"
    )

    # Case 1: `selected_text` citing `(Slide 7)` on a 12-page chapter -> precision mode with Page 7!
    pack_cite = build_precision_context_pack(
        book=book,
        chapter=chapter,
        pages=pages,
        current_note=existing_note,
        user_message="请把这一段的严格 2PL 与前驱图判环讲得更透彻，补一个反例。",
        selected_text="严格 2PL 避免级联回滚，冲突可串行化通过前驱图判环 (Slide 7)。",
    )
    assert isinstance(pack_cite, ContextPack)
    assert pack_cite.mode == "precision"
    assert pack_cite.total_pages == 12
    assert 7 in pack_cite.matched_pages
    assert 1 <= len(pack_cite.matched_pages) <= 3
    assert "两阶段锁协议 (2PL)" in pack_cite.focused_source_context
    # Unrelated pages (Page 1 & Page 12) MUST NOT bloat focused_source_context!
    assert "课程导论：数据库系统体系结构" not in pack_cite.focused_source_context
    assert "实验环境配置与提交截止日期说明" not in pack_cite.focused_source_context
    assert "pages/page_0007.png" in pack_cite.focused_page_images
    assert len(pack_cite.focused_page_images) == len(pack_cite.matched_pages)
    assert "## 2. 两阶段锁协议 (2PL)" in pack_cite.note_outline
    assert "两阶段锁协议 (2PL)" in pack_cite.focused_note_excerpt
    assert "精准上下文" in pack_cite.summary_label
    assert "P7" in pack_cite.summary_label

    # Case 2: Chinese/English lexical query (NO explicit page citation) -> ranks Page 10 into top 1–3!
    pack_lexical = build_precision_context_pack(
        book=book,
        chapter=chapter,
        pages=pages,
        current_note=existing_note,
        user_message="请详细解释 ARIES 崩溃恢复中的 WAL、脏页表 DPT 与补偿日志记录 CLR 的作用？",
        selected_text="",
    )
    assert pack_lexical.mode == "precision"
    assert 10 in pack_lexical.matched_pages
    assert 1 <= len(pack_lexical.matched_pages) <= 3
    assert "ARIES 崩溃恢复算法" in pack_lexical.focused_source_context
    assert "课程导论：数据库系统体系结构" not in pack_lexical.focused_source_context
    assert "pages/page_0010.png" in pack_lexical.focused_page_images

    # Case 3: Full-note generation prompt with empty `selected_text` -> `mode == "full"`
    pack_full = build_precision_context_pack(
        book=book,
        chapter=chapter,
        pages=pages,
        current_note="",
        user_message="生成本章完整复习笔记",
        selected_text="",
    )
    assert pack_full.mode == "full"
    assert pack_full.matched_pages == []
    assert pack_full.total_pages == 12
    assert pack_full.focused_source_context == ""
    assert pack_full.summary_label == "全章上下文"

    # Case 4: Supplement lexical + hint routing includes matching supplement page
    sup_pages = {
        "sup01": [
            PageContent(
                page=1,
                text="补充习题：Thomas 写规则 (Thomas Write Rule) 与时间戳排序并发控制对比。",
                page_image="supplements/sup01/pages/page_0001.png",
            )
        ]
    }
    pack_sup = build_precision_context_pack(
        book=book,
        chapter=chapter,
        pages=pages,
        current_note=existing_note,
        user_message="补充习题里的 Thomas 写规则和时间戳排序有什么关系？",
        selected_text="",
        supplement_pages=sup_pages,
    )
    assert pack_sup.mode == "precision"
    assert "sup01" in pack_sup.matched_supplements
    assert "Thomas 写规则" in pack_sup.focused_source_context
    assert "supplements/sup01/pages/page_0001.png" in pack_sup.focused_page_images


def test_chat_sse_emits_precision_context_pack_and_snapshot_id(
    isolated_env: Path,
    synthetic_pptx: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify `/chat` SSE emits `context_pack` and `snapshot_id` for surgical follow-up edits."""
    web_app_mod = importlib.import_module("ai_learning.web.app")
    drivers_mod = importlib.import_module("ai_learning.agents.drivers")

    monkeypatch.setattr(web_app_mod, "resolve_effective_cli", lambda *a, **kw: "claude")
    captured: dict[str, Any] = {}

    async def fake_stream_cli_agent(**kwargs: Any):
        captured.update(kwargs)
        pack: ContextPack | None = kwargs.get("context_pack")
        target_path: Path = kwargs["target_note_path"]
        books_dir: Path | None = kwargs.get("books_dir")
        assert books_dir is not None
        snap = create_note_snapshot(
            books_dir=books_dir,
            slug=kwargs["book_slug"],
            filename=target_path.name,
            content=target_path.read_text(encoding="utf-8"),
            reason="before_cli:claude",
        )
        snap_id = snap.snapshot_id if snap else None

        meta_evt = make_cli_meta_event(cli="claude", label="Claude Code", session_id="sess-ctx-1")
        if pack is not None:
            meta_evt.data["context_pack"] = pack.to_meta_dict()
        if snap_id:
            meta_evt.data["snapshot_id"] = snap_id
        yield meta_evt

        updated = target_path.read_text(encoding="utf-8") + "\n> 精准补充：严格 2PL 释锁时机。\n"
        target_path.write_text(updated, encoding="utf-8")
        yield make_token_event("已精准补充严格 2PL 说明。")
        fc_evt = make_file_changed_event(
            path=target_path, filename=target_path.name, content=updated
        )
        if snap_id:
            fc_evt.data["snapshot_id"] = snap_id
        yield fc_evt
        done_evt = make_done_event(
            text="已精准补充严格 2PL 说明。",
            session_id="sess-ctx-1",
            note_updated_on_disk=True,
        )
        if snap_id:
            done_evt.data["snapshot_id"] = snap_id
        if pack is not None:
            done_evt.data["context_pack"] = pack.to_meta_dict()
        yield done_evt

    monkeypatch.setattr(web_app_mod, "stream_cli_agent", fake_stream_cli_agent)
    monkeypatch.setattr(drivers_mod, "stream_cli_agent", fake_stream_cli_agent)

    with TestClient(create_app()) as client:
        assert (
            client.post(
                "/api/obsidian/connect",
                json={"vault_path": str(fake_obsidian_vault), "subdir": "AI复习笔记"},
            ).status_code
            == 200
        )
        with synthetic_pptx.open("rb") as fh:
            up = client.post(
                "/api/books/upload",
                files={"file": ("第3章-事务与并发控制.pptx", fh, "application/octet-stream")},
                data={"subject": "数据库系统", "ocr_mode": "off", "render_pages": "false"},
            )
        assert up.status_code == 200
        book = up.json()["book"]
        slug = book["slug"]
        note_filename = book["chapters"][0]["note_filename"]

        # Seed existing note before surgical edit
        init_md = "# 第3章 事务与并发控制\n\n## 隔离级别与 2PL (Slide 2)\n严格 2PL 说明。\n"
        assert (
            client.put(
                f"/api/books/{slug}/notes/{note_filename}",
                json={"content": init_md},
            ).status_code
            == 200
        )

        chat_resp = client.post(
            f"/api/books/{slug}/chapters/ch01/chat",
            json={
                "message": "请补充严格 2PL 的释锁时机",
                "selected_text": "隔离级别与 2PL (Slide 2)",
                "cli_agent": "claude",
            },
        )
        assert chat_resp.status_code == 200, chat_resp.text
        events: list[tuple[str, dict[str, Any]]] = []
        for block in chat_resp.text.strip().split("\n\n"):
            if not block.strip():
                continue
            ev_name = "message"
            data_lines: list[str] = []
            for line in block.splitlines():
                if line.startswith(":"):
                    continue
                if line.startswith("event:"):
                    ev_name = line[len("event:") :].strip()
                elif line.startswith("data:"):
                    data_lines.append(line[len("data:") :].strip())
            if data_lines:
                events.append((ev_name, json.loads("\n".join(data_lines))))

        cli_meta = next(data for name, data in events if name == "cli_meta")
        done_data = next(data for name, data in events if name == "done")

        assert cli_meta["context_pack"]["mode"] == "precision"
        assert 2 in cli_meta["context_pack"]["matched_pages"]
        assert cli_meta["snapshot_id"]
        assert done_data["snapshot_id"] == cli_meta["snapshot_id"]
        assert done_data["note_updated_on_disk"] is True
        assert captured["context_pack"].mode == "precision"
