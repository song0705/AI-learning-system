"""Tests for Smart Subject Directory Selection and Automatic Same-Topic Merge."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pymupdf
import pytest
from fastapi.testclient import TestClient

from ai_learning.agents.transport import (
    make_cli_meta_event,
    make_done_event,
    make_file_changed_event,
    make_token_event,
)
from ai_learning.config import AppConfig
from ai_learning.notes.manager import read_note, save_note
from ai_learning.pdf_pipeline import (
    MatchDecision,
    extract_book,
    find_merge_target,
)
from ai_learning.web.app import create_app
from conftest import (
    UNICODE_FONT_CANDIDATES,
    _find_first_font,
    _make_diagram_png,
    build_synthetic_pptx,
)


def _build_topic_pdf(
    dest: Path,
    *,
    title: str,
    lines: list[str],
    include_diagram: bool = False,
) -> Path:
    """Create a realistic synthetic Chinese/English PDF for smart-merge testing."""
    doc = pymupdf.open()
    doc.set_metadata({"title": title, "author": "AI Learning Smart Merge Test"})
    unicode_font = _find_first_font(UNICODE_FONT_CANDIDATES)
    diagram_bytes = _make_diagram_png(320, 200) if include_diagram else None

    page = doc.new_page(width=595, height=842)
    if unicode_font:
        page.insert_font(fontname="uni", fontfile=unicode_font)
        font_name = "uni"
    else:
        font_name = "china-s"

    page.insert_text((50, 75), title, fontname=font_name, fontsize=17)
    y = 125
    for line in lines:
        page.insert_text((50, y), line, fontname=font_name, fontsize=12)
        y += 32

    if diagram_bytes is not None:
        page.insert_image(pymupdf.Rect(80, min(y + 20, 420), 400, min(y + 220, 620)), stream=diagram_bytes)

    dest.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(dest))
    doc.close()
    return dest


def _poll_jobs_until_terminal(
    client: TestClient,
    job_ids: list[str],
    timeout_sec: float = 20.0,
) -> dict[str, dict[str, Any]]:
    """Poll `GET /api/jobs` until every job in `job_ids` finishes."""
    terminal = {"completed", "failed", "cancelled"}
    deadline = time.monotonic() + timeout_sec
    latest: dict[str, dict[str, Any]] = {}
    while time.monotonic() < deadline:
        resp = client.get("/api/jobs")
        assert resp.status_code == 200
        by_id = {j["job_id"]: j for j in resp.json()["jobs"]}
        latest = {jid: by_id[jid] for jid in job_ids if jid in by_id}
        if len(latest) == len(job_ids) and all(
            latest[jid]["status"] in terminal for jid in job_ids
        ):
            return latest
        time.sleep(0.05)
    raise AssertionError(f"Jobs did not finish within {timeout_sec}s: {latest}")


@pytest.fixture
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Isolate `STUDY_PROJECT_ROOT` to `tmp_path` so real repo & vault are never touched."""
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


def _connect_mock_vault(client: TestClient, vault_path: Path, subdir: str = "AI复习笔记") -> None:
    resp = client.post(
        "/api/obsidian/connect",
        json={
            "vault_path": str(vault_path),
            "vault_name": "MockVault",
            "subdir": subdir,
        },
    )
    assert resp.status_code == 200, resp.text


# ---------------------------------------------------------------------------
# 1. Unit Tests: `find_merge_target`
# ---------------------------------------------------------------------------


def test_find_merge_target_matches_same_subject_supplement_and_guards_chapter_and_subject(
    tmp_path: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Verify same-subject matching, explicit chapter number guard, and strict subject boundary."""
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    cfg = AppConfig(
        obsidian_vault_path=str(fake_obsidian_vault),
        obsidian_vault_name="MockVault",
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
        auto_sync_obsidian=True,
    )

    # Seed existing lecture slides in `数据库系统`
    ch3_pptx = build_synthetic_pptx(
        tmp_path / "inputs" / "第3章-事务与并发控制.pptx",
        title="第3章 事务与并发控制",
    )
    meta = extract_book(
        pdf_path=ch3_pptx,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="db-ch03-tx",
        subject="数据库系统",
        ocr_mode="off",
        render_pages=False,
        extract_images=True,
        copy_source_pdf=True,
    )

    # Case A: Same subject (`数据库系统`) + supplement PDF for Chapter 3 -> MUST auto-merge
    ch3_sup_pdf = _build_topic_pdf(
        tmp_path / "inputs" / "第3章-事务与并发控制-习题课补充.pdf",
        title="第3章 事务与并发控制 习题课补充",
        lines=[
            "例题 3.1：冲突可串行化判定与前驱图 G=(V,E) 环路检测。",
            "重点回顾：事务 ACID 特性、两阶段锁协议 (2PL) 与严格 2PL 避免级联回滚。",
            "高频考点：WAL 日志先行原则与 MVCC 隔离级别对比。",
        ],
        include_diagram=True,
    )
    match_decision = find_merge_target(
        file_path=ch3_sup_pdf,
        subject="数据库系统",
        course="",
        books_dir=books_dir,
        notes_dir=notes_dir,
        cfg=cfg,
    )
    assert isinstance(match_decision, MatchDecision)
    assert match_decision.should_merge is True
    assert match_decision.target_slug == meta.slug
    assert match_decision.target_chapter_id == "ch01"
    assert match_decision.score >= 0.55
    assert "第3章" in match_decision.matched_title or "事务" in match_decision.matched_title
    assert match_decision.reason

    # Case B: Same subject (`数据库系统`) + DIFFERENT chapter (`第4章-故障恢复系统.pdf`) -> MUST NOT merge
    ch4_pdf = _build_topic_pdf(
        tmp_path / "inputs" / "第4章-故障恢复系统.pdf",
        title="第4章 故障恢复系统",
        lines=[
            "本章介绍数据库故障分类：事务故障、系统崩溃与介质故障。",
            "ARIES 崩溃恢复算法包含 Analysis、Redo、Undo 三个阶段。",
            "检查点 (Checkpoint) 与模糊检查点用于缩短系统重启恢复时间。",
        ],
    )
    diff_chapter_decision = find_merge_target(
        file_path=ch4_pdf,
        subject="数据库系统",
        course="",
        books_dir=books_dir,
        notes_dir=notes_dir,
        cfg=cfg,
    )
    assert diff_chapter_decision.should_merge is False
    assert diff_chapter_decision.target_slug == ""

    # Case C: Different subject (`操作系统`) + `第3章-内存管理-习题课.pdf` -> MUST NOT merge
    os_ch3_pdf = _build_topic_pdf(
        tmp_path / "inputs" / "第3章-内存管理-习题课.pdf",
        title="第3章 内存管理 习题课",
        lines=[
            "虚拟内存、多级页表、TLB 快表命中率与缺页中断处理流程。",
            "页面置换算法：OPT、LRU、Clock 扫描算法与 Belady 异常分析。",
        ],
    )
    diff_subject_decision = find_merge_target(
        file_path=os_ch3_pdf,
        subject="操作系统",
        course="",
        books_dir=books_dir,
        notes_dir=notes_dir,
        cfg=cfg,
    )
    assert diff_subject_decision.should_merge is False
    assert diff_subject_decision.target_slug == ""
    assert diff_subject_decision.score == 0.0


def test_find_merge_target_picks_specific_chapter_in_multichapter_textbook(
    synthetic_stem_pdf: Path,
    tmp_path: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Multi-chapter textbook candidate should target the exact matching chapter (ch02)."""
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
        pdf_path=synthetic_stem_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        book_slug="math-textbook",
        subject="高等数学",
        source_kind="textbook",
        ocr_mode="off",
        render_pages=False,
        extract_images=False,
        copy_source_pdf=True,
    )
    assert len(meta.chapters) == 2

    ch2_exercise_pdf = _build_topic_pdf(
        tmp_path / "Chapter-2-Linear-Algebra-Exercises.pdf",
        title="Chapter 2 Linear Algebra Exercises",
        lines=[
            "Exercise 2.1: Compute eigenvalues and eigenvectors via det(A - lI) = 0.",
            "Verify Trace(A) = l1 + l2 and Det(A) = l1 * l2 for symmetric matrices.",
        ],
    )
    decision = find_merge_target(
        file_path=ch2_exercise_pdf,
        subject="高等数学",
        course="",
        books_dir=books_dir,
        notes_dir=notes_dir,
        cfg=cfg,
    )
    assert decision.should_merge is True
    assert decision.target_slug == meta.slug
    assert decision.target_chapter_id == "ch02"
    assert decision.score >= 0.55


# ---------------------------------------------------------------------------
# 2. API Test: `GET /api/taxonomy` Live Vault Subject Directory Discovery
# ---------------------------------------------------------------------------


def test_api_taxonomy_discovers_real_vault_subject_directories(
    isolated_env: Path,
    fake_obsidian_vault: Path,
) -> None:
    """`GET /api/taxonomy` returns real subject subdirectories in the vault and ignores noise."""
    shelf_root = fake_obsidian_vault / "AI复习笔记"
    for folder in ("数据库系统", "线性代数", "计算机网络"):
        (shelf_root / folder).mkdir(parents=True, exist_ok=True)
    # Noise directories & files that MUST be ignored
    (shelf_root / "assets").mkdir(parents=True, exist_ok=True)
    (shelf_root / ".obsidian_cache").mkdir(parents=True, exist_ok=True)
    (shelf_root / "未分类").mkdir(parents=True, exist_ok=True)
    (shelf_root / "学习总览-Dashboard.md").write_text("# Dashboard\n", encoding="utf-8")

    app = create_app()
    with TestClient(app) as client:
        _connect_mock_vault(client, fake_obsidian_vault)
        resp = client.get("/api/taxonomy")
        assert resp.status_code == 200
        data = resp.json()

        vault_subjects = data["vault_subjects"]
        assert set(vault_subjects) == {"数据库系统", "线性代数", "计算机网络"}
        assert "assets" not in vault_subjects
        assert ".obsidian_cache" not in vault_subjects
        assert "未分类" not in vault_subjects
        assert "学习总览-Dashboard.md" not in vault_subjects
        assert isinstance(data["subjects"], list) and len(data["subjects"]) > 0
        assert isinstance(data["templates"], list) and len(data["templates"]) >= 3


# ---------------------------------------------------------------------------
# 3. End-to-End API Test: `POST /api/books/upload-batch` Smart-Merge Flow
# ---------------------------------------------------------------------------


def test_upload_batch_smart_merge_end_to_end_flow(
    isolated_env: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
) -> None:
    """Upload ch3 slides -> auto-merge ch3 supplement -> create distinct ch4 note."""
    ch3_pptx = build_synthetic_pptx(
        tmp_path / "inputs" / "第3章-事务与并发控制.pptx",
        title="第3章 事务与并发控制",
    )
    ch3_sup_pdf = _build_topic_pdf(
        tmp_path / "inputs" / "第3章-事务与并发控制-习题课补充.pdf",
        title="第3章 事务与并发控制 习题课补充",
        lines=[
            "例题 3.1（冲突可串行化判定）：构造前驱图 G=(V,E) 判断调度是否可串行化。",
            "核心考点：ACID、隔离级别、2PL 协议与 WAL 日志落盘顺序。",
        ],
        include_diagram=True,
    )
    ch4_pdf = _build_topic_pdf(
        tmp_path / "inputs" / "第4章-故障恢复系统.pdf",
        title="第4章 故障恢复系统",
        lines=[
            "本章讲解数据库崩溃恢复机制与 ARIES 恢复算法三阶段。",
            "检查点、Redo/Undo 日志记录与补偿日志记录 CLR。",
        ],
    )

    app = create_app()
    with TestClient(app) as client:
        _connect_mock_vault(client, fake_obsidian_vault)

        # Step 1: Upload `第3章-事务与并发控制.pptx` into `数据库系统` (`smart_merge=true`)
        r1 = client.post(
            "/api/books/upload-batch",
            data={
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": "false",
                "auto_generate": "false",
                "smart_merge": "true",
            },
            files=[
                (
                    "files",
                    (
                        ch3_pptx.name,
                        ch3_pptx.read_bytes(),
                        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                    ),
                )
            ],
        )
        assert r1.status_code == 202, r1.text
        job1_id = r1.json()["jobs"][0]["job_id"]
        assert r1.json()["jobs"][0]["kind"] == "smart_ingest"

        done1 = _poll_jobs_until_terminal(client, [job1_id])[job1_id]
        assert done1["status"] == "completed", done1
        assert done1["resolution"] == "created_new"
        ch3_slug = done1["book_slug"]
        assert ch3_slug

        # Step 2: Upload `第3章-事务与并发控制-习题课补充.pdf` into SAME `数据库系统` WITHOUT target slug
        r2 = client.post(
            "/api/books/upload-batch",
            data={
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": "true",
                "auto_generate": "false",
                "smart_merge": "true",
            },
            files=[
                (
                    "files",
                    (ch3_sup_pdf.name, ch3_sup_pdf.read_bytes(), "application/pdf"),
                )
            ],
        )
        assert r2.status_code == 202, r2.text
        job2_id = r2.json()["jobs"][0]["job_id"]

        done2 = _poll_jobs_until_terminal(client, [job2_id])[job2_id]
        assert done2["status"] == "completed", done2
        assert done2["resolution"] == "auto_merged"
        assert done2["book_slug"] == ch3_slug
        assert done2["target_slug"] == ch3_slug
        assert done2["supplement_id"] == "sup01"
        assert "第3章" in done2["matched_title"] and "事务" in done2["matched_title"]
        assert done2["match_reason"]

        books_after_merge = client.get("/api/books").json()["books"]
        assert len(books_after_merge) == 1
        ch3_book = books_after_merge[0]
        assert ch3_book["slug"] == ch3_slug
        assert len(ch3_book["supplements"]) == 1
        assert ch3_book["supplements"][0]["file_name"] == ch3_sup_pdf.name
        assert len(ch3_book["supplements"][0]["page_images"]) >= 1

        # Step 3: Upload `第4章-故障恢复系统.pdf` into `数据库系统` (`smart_merge=true`) -> distinct new note!
        r3 = client.post(
            "/api/books/upload-batch",
            data={
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": "true",
                "auto_generate": "false",
                "smart_merge": "true",
            },
            files=[
                (
                    "files",
                    (ch4_pdf.name, ch4_pdf.read_bytes(), "application/pdf"),
                )
            ],
        )
        assert r3.status_code == 202, r3.text
        job3_id = r3.json()["jobs"][0]["job_id"]

        done3 = _poll_jobs_until_terminal(client, [job3_id])[job3_id]
        assert done3["status"] == "completed", done3
        assert done3["resolution"] == "created_new"
        assert done3["book_slug"] != ch3_slug

        books_final = client.get("/api/books").json()["books"]
        assert len(books_final) == 2
        slugs = {b["slug"] for b in books_final}
        assert slugs == {ch3_slug, done3["book_slug"]}


def test_upload_batch_smart_merge_disabled_creates_new_and_auto_generate_creates_snapshot(
    isolated_env: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify `smart_merge=false` bypasses merge, and `smart_merge=true` + `auto_generate=true` snapshots before merge."""
    import ai_learning.jobs.queue as queue_mod

    ch3_pptx = build_synthetic_pptx(
        tmp_path / "inputs" / "第3章-事务与并发控制.pptx",
        title="第3章 事务与并发控制",
    )
    ch3_sup_pdf = _build_topic_pdf(
        tmp_path / "inputs" / "第3章-事务与并发控制-习题课补充.pdf",
        title="第3章 事务与并发控制 习题课补充",
        lines=[
            "例题 3.1：冲突可串行化判定与前驱图环路检验。",
            "ACID 特性、两阶段锁协议 2PL 与 WAL 原则。",
        ],
    )

    async def fake_stream_cli_agent(**kwargs: Any):
        target_note_path: Path = kwargs["target_note_path"]
        existing = target_note_path.read_text(encoding="utf-8") if target_note_path.is_file() else ""
        merged = existing + "\n## 补充考点（习题课）\n\n> [!warning] 补充考点\n> 冲突可串行化判定 (补充·P1)。\n"
        target_note_path.parent.mkdir(parents=True, exist_ok=True)
        target_note_path.write_text(merged, encoding="utf-8")
        yield make_cli_meta_event(cli="claude", label="Claude Code", session_id="sess-smart-1")
        yield make_token_event("已自动融合习题课补充考点。")
        yield make_file_changed_event(
            path=target_note_path,
            filename=target_note_path.name,
            content=merged,
        )
        yield make_done_event(
            text="已自动融合习题课补充考点。",
            session_id="sess-smart-1",
            note_updated_on_disk=True,
        )

    monkeypatch.setattr(queue_mod, "stream_cli_agent", fake_stream_cli_agent)
    monkeypatch.setattr(queue_mod.cli_drivers, "resolve_effective_cli", lambda _req, _cfg: "claude")

    books_dir = isolated_env / "data" / "books"
    notes_dir = isolated_env / "notes"
    cfg = AppConfig(
        obsidian_vault_path=str(fake_obsidian_vault),
        obsidian_vault_name="MockVault",
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
        auto_sync_obsidian=True,
    )

    app = create_app()
    with TestClient(app) as client:
        _connect_mock_vault(client, fake_obsidian_vault)

        # Seed primary Chapter 3 book and note
        meta = extract_book(
            pdf_path=ch3_pptx,
            books_dir=books_dir,
            notes_dir=notes_dir,
            book_slug="db-ch03-auto",
            subject="数据库系统",
            ocr_mode="off",
            render_pages=False,
        )
        note_filename = meta.chapters[0].note_filename
        initial_note = (
            "---\n"
            'title: "第3章 事务与并发控制"\n'
            'subject: "数据库系统"\n'
            "source_kind: slides\n"
            "---\n\n"
            "# 第3章 事务与并发控制\n\n"
            "## ACID 特性 (Slide 1)\n\n"
            "原子性、一致性、隔离性、持久性。\n"
        )
        save_note(
            notes_dir=notes_dir,
            slug=meta.slug,
            filename=note_filename,
            content=initial_note,
            books_dir=books_dir,
            cfg=cfg,
        )

        # 1) Upload supplement with `smart_merge=true` + `auto_generate=true` -> merges & creates pre-merge snapshot
        r_merge = client.post(
            "/api/books/upload-batch",
            data={
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": "false",
                "auto_generate": "true",
                "cli_agent": "claude",
                "smart_merge": "true",
            },
            files=[("files", (ch3_sup_pdf.name, ch3_sup_pdf.read_bytes(), "application/pdf"))],
        )
        assert r_merge.status_code == 202, r_merge.text
        jid_merge = r_merge.json()["jobs"][0]["job_id"]
        done_merge = _poll_jobs_until_terminal(client, [jid_merge])[jid_merge]
        assert done_merge["status"] == "completed", done_merge
        assert done_merge["resolution"] == "auto_merged"
        assert done_merge["book_slug"] == meta.slug

        updated_note = read_note(notes_dir, meta.slug, note_filename, books_dir=books_dir, cfg=cfg).content
        assert "补充考点（习题课）" in updated_note

        snaps_resp = client.get(f"/api/books/{meta.slug}/notes/{note_filename}/snapshots")
        assert snaps_resp.status_code == 200
        snaps = snaps_resp.json()["snapshots"]
        assert any(s["reason"].startswith("before_merge:") for s in snaps)

        # 2) Upload supplement with `smart_merge=false` -> bypasses matcher and creates a new book
        r_new = client.post(
            "/api/books/upload-batch",
            data={
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": "false",
                "auto_generate": "false",
                "smart_merge": "false",
            },
            files=[("files", (ch3_sup_pdf.name, ch3_sup_pdf.read_bytes(), "application/pdf"))],
        )
        assert r_new.status_code == 202, r_new.text
        jid_new = r_new.json()["jobs"][0]["job_id"]
        done_new = _poll_jobs_until_terminal(client, [jid_new])[jid_new]
        assert done_new["status"] == "completed", done_new
        assert done_new["resolution"] == "created_new"
        assert done_new["book_slug"] != meta.slug
