"""Comprehensive V2 tests for multi-material append, async batch upload queue, auto-generate, and cancel."""

from __future__ import annotations

import importlib
import threading
import time
from pathlib import Path
from typing import Any

import pymupdf
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from ai_learning.agents.transport import (
    make_cli_meta_event,
    make_done_event,
    make_file_changed_event,
    make_status_event,
    make_token_event,
)
from ai_learning.config import AppConfig
from ai_learning.notes.manager import (
    build_merge_supplement_prompt,
    get_supplement_markdown_dump,
    get_supplement_pages,
    read_note,
    resolve_book_notes_dir,
    save_note,
)
from ai_learning.pdf_pipeline import (
    SupplementSource,
    append_material_to_book,
    extract_book,
)
from ai_learning.web.app import create_app
from conftest import (
    UNICODE_FONT_CANDIDATES,
    _find_first_font,
    _make_diagram_png,
)


def _build_supplement_exercise_pdf(
    dest: Path,
    title: str = "第3章 习题课补充与历年真题",
    page_count: int = 2,
) -> Path:
    """Create a synthetic supplementary exercise-sheet PDF with Chinese/English text and a diagram PNG."""
    doc = pymupdf.open()
    doc.set_metadata({"title": title, "author": "AI Learning V2 Test Suite"})
    unicode_font = _find_first_font(UNICODE_FONT_CANDIDATES)
    diagram_bytes = _make_diagram_png(340, 210)

    for idx in range(1, page_count + 1):
        page = doc.new_page(width=595, height=842)
        if unicode_font:
            page.insert_font(fontname="uni", fontfile=unicode_font)
            font_name = "uni"
        else:
            font_name = "china-s"

        page.insert_text(
            (50, 75),
            f"{title} — 第 {idx} 页",
            fontname=font_name,
            fontsize=17,
        )
        if idx == 1:
            page.insert_text(
                (50, 125),
                "例题 3.1（冲突可串行化判定）：给定调度 S = r1(A), w2(A), w1(B), r2(B)，",
                fontname=font_name,
                fontsize=12,
            )
            page.insert_text(
                (50, 155),
                "构造前驱图 G=(V,E)：存在边 T1 -> T2 与 T2 -> T1，构成环路，故不可冲突串行化。",
                fontname=font_name,
                fontsize=12,
            )
            page.insert_text(
                (50, 190),
                "高频考点：时间戳排序协议 (Timestamp Ordering) 与 Thomas 写规则的死锁免疫特性。",
                fontname=font_name,
                fontsize=12,
            )
            page.insert_image(pymupdf.Rect(80, 240, 420, 450), stream=diagram_bytes)
        else:
            page.insert_text(
                (50, 125),
                "例题 3.2（ARIES 崩溃恢复）：分析 Analysis / Redo / Undo 三阶段中脏页表 DPT 与事务表作用。",
                fontname=font_name,
                fontsize=12,
            )
            page.insert_text(
                (50, 160),
                "补偿日志记录 CLR (Compensation Log Record) 保证 Undo 过程幂等且不重复回滚。",
                fontname=font_name,
                fontsize=12,
            )

    dest.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(dest))
    doc.close()
    return dest


def _poll_jobs_until_terminal(
    client: TestClient,
    job_ids: list[str],
    timeout_sec: float = 20.0,
) -> dict[str, dict[str, Any]]:
    """Poll `GET /api/jobs` until all `job_ids` reach a terminal state."""
    terminal = {"completed", "failed", "cancelled"}
    deadline = time.monotonic() + timeout_sec
    latest: dict[str, dict[str, Any]] = {}
    while time.monotonic() < deadline:
        resp = client.get("/api/jobs")
        assert resp.status_code == 200
        jobs_by_id = {j["job_id"]: j for j in resp.json()["jobs"]}
        latest = {jid: jobs_by_id[jid] for jid in job_ids if jid in jobs_by_id}
        if len(latest) == len(job_ids) and all(
            latest[jid]["status"] in terminal for jid in job_ids
        ):
            return latest
        time.sleep(0.05)
    raise AssertionError(f"Jobs did not finish within {timeout_sec}s: {latest}")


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


@pytest.fixture
def supplement_pdf(tmp_path: Path) -> Path:
    return _build_supplement_exercise_pdf(tmp_path / "第3章-习题课补充.pdf")


def test_append_material_to_book_preserves_note_and_avoids_figure_collisions(
    synthetic_pptx: Path,
    supplement_pdf: Path,
    fake_obsidian_vault: Path,
    tmp_path: Path,
) -> None:
    """Append a supplementary exercise PDF onto a `.pptx` lecture note without touching Obsidian note."""
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    cfg = AppConfig(
        obsidian_vault_path=str(fake_obsidian_vault),
        obsidian_vault_name="MockVault",
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
        auto_sync_obsidian=True,
    )

    # 1. Extract primary `.pptx` lecture (`source_kind == "slides"`)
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
    assert len(meta.chapters) == 1
    assert meta.supplements == []
    main_figures = list(meta.chapters[0].figures)
    assert len(main_figures) == 1
    assert main_figures[0] == f"assets/{meta.slug}_s001_fig01.png"

    # 2. Seed an existing polished Obsidian note (with user handwritten block)
    note_filename = meta.chapters[0].note_filename
    original_note_content = (
        "---\n"
        'title: "第3章 事务与并发控制"\n'
        'subject: "数据库系统"\n'
        "source_kind: slides\n"
        "mastery: 复习中\n"
        "tags:\n"
        "  - AI复习笔记/数据库系统\n"
        "---\n\n"
        "# 第3章 事务与并发控制\n\n"
        "## 核心特性 ACID (Slide 1)\n\n"
        "原子性、一致性、隔离性、持久性。\n\n"
        "## 个人批注与错题补充\n"
        "<!-- user-notes:start -->\n"
        "- 老师课堂强调 WAL 先写日志再刷脏页。\n"
        "<!-- user-notes:end -->\n"
    )
    saved_doc = save_note(
        notes_dir=notes_dir,
        slug=meta.slug,
        filename=note_filename,
        content=original_note_content,
        books_dir=books_dir,
        cfg=cfg,
    )
    obsidian_note_path = Path(saved_doc.path)
    assert obsidian_note_path.is_file()
    assert obsidian_note_path.parent == (fake_obsidian_vault / "AI复习笔记" / "数据库系统").resolve()
    mtime_before = obsidian_note_path.stat().st_mtime_ns

    # 3. Append synthetic supplementary exercise PDF (with diagram & rendered page PNGs)
    updated_meta, sup = append_material_to_book(
        file_path=supplement_pdf,
        books_dir=books_dir,
        notes_dir=notes_dir,
        slug=meta.slug,
        target_chapter_id="ch01",
        ocr_mode="off",
        render_pages=True,
        render_dpi=120,
        extract_images=True,
    )

    assert isinstance(sup, SupplementSource)
    assert sup.supplement_id == "sup01"
    assert sup.file_name == supplement_pdf.name
    assert sup.target_chapter_id == "ch01"
    assert sup.page_count == 2
    assert sup.dump_rel == "supplements/sup01/content.md"
    assert sup.json_rel == "supplements/sup01/content.json"
    assert len(updated_meta.supplements) == 1
    assert updated_meta.supplements[0].supplement_id == "sup01"

    book_dir = books_dir / meta.slug
    sup_dir = book_dir / "supplements" / "sup01"
    assert (sup_dir / "content.md").is_file()
    assert (sup_dir / "content.json").is_file()
    assert sup.page_images == [
        "supplements/sup01/pages/page_0001.png",
        "supplements/sup01/pages/page_0002.png",
    ]
    for rel_png in sup.page_images:
        png_path = book_dir / rel_png
        assert png_path.is_file()
        with Image.open(png_path) as img:
            assert img.width > 100 and img.height > 100

    # Supplement figures MUST be prefixed with `{slug}_sup01_` and have zero collision with main slide figures
    assert len(sup.figures) == 1
    sup_fig_rel = sup.figures[0]
    assert sup_fig_rel.startswith(f"assets/{meta.slug}_sup01_")
    assert sup_fig_rel not in main_figures
    assert (book_dir / sup_fig_rel).is_file()
    assert (book_dir / main_figures[0]).is_file()

    # Helper functions cleanly read supplement pages, dump, and build merge prompt
    sup_pages = get_supplement_pages(books_dir, meta.slug, "sup01")
    assert len(sup_pages) == 2
    assert "例题 3.1" in sup_pages[0].combined_text
    assert "ARIES" in sup_pages[1].combined_text

    sup_dump = get_supplement_markdown_dump(books_dir, meta.slug, "sup01")
    assert "sup01" in sup_dump
    assert "例题 3.1" in sup_dump
    assert sup_fig_rel in sup_dump

    merge_prompt = build_merge_supplement_prompt(
        book=updated_meta,
        chapter=updated_meta.chapters[0],
        supplement=sup,
        target_note_path=obsidian_note_path,
        existing_note=original_note_content,
        supplement_markdown=sup_dump,
    )
    assert "Append & Merge" in merge_prompt or "增量融合" in merge_prompt
    assert str(obsidian_note_path) in merge_prompt
    assert "sup01" in merge_prompt

    # CRITICAL: Existing Obsidian note MUST remain completely untouched until merged!
    assert obsidian_note_path.read_text(encoding="utf-8") == original_note_content
    assert obsidian_note_path.stat().st_mtime_ns == mtime_before
    assert (
        read_note(notes_dir, meta.slug, note_filename, books_dir=books_dir, cfg=cfg).content
        == original_note_content
    )

    # Appending a second supplement allocates deterministic `sup02`
    updated_meta2, sup2 = append_material_to_book(
        file_path=synthetic_pptx,
        books_dir=books_dir,
        notes_dir=notes_dir,
        slug=meta.slug,
        target_chapter_id="ch01",
        ocr_mode="off",
        render_pages=False,
        extract_images=True,
    )
    assert sup2.supplement_id == "sup02"
    assert len(updated_meta2.supplements) == 2
    assert all(fig.startswith(f"assets/{meta.slug}_sup02_") for fig in sup2.figures)


def test_upload_batch_obsidian_gate_multi_file_and_supplements_api(
    isolated_env: Path,
    synthetic_pptx: Path,
    short_single_chapter_pdf: Path,
    supplement_pdf: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Verify Obsidian 400 gate, multi-file 202 batch upload, supplement 202 async + PNG serving."""
    with TestClient(create_app()) as client:
        # 1. Obsidian-first 400 gate blocks upload-batch when unconnected
        with synthetic_pptx.open("rb") as f1:
            blocked = client.post(
                "/api/books/upload-batch",
                files=[("files", ("第3章-事务与并发控制.pptx", f1, "application/octet-stream"))],
                data={"subject": "数据库系统", "ocr_mode": "off", "render_pages": "false"},
            )
        assert blocked.status_code == 400
        assert "请先连接 Obsidian" in blocked.json()["detail"]

        # 2. Connect temporary mock Obsidian vault
        conn = client.post(
            "/api/obsidian/connect",
            json={
                "vault_path": str(fake_obsidian_vault),
                "vault_name": "TempTestVault",
                "subdir": "AI复习笔记",
            },
        )
        assert conn.status_code == 200, conn.text
        assert conn.json()["status"]["connected"] is True

        # 3. Upload multi-file `.pptx` + `.pdf` in one `POST /api/books/upload-batch` -> HTTP 202
        with synthetic_pptx.open("rb") as f_pptx, short_single_chapter_pdf.open("rb") as f_pdf:
            batch_resp = client.post(
                "/api/books/upload-batch",
                files=[
                    ("files", ("第3章-事务与并发控制.pptx", f_pptx, "application/octet-stream")),
                    ("files", ("注意力机制论文精读讲义.pdf", f_pdf, "application/pdf")),
                ],
                data={
                    "subject": "数据库系统",
                    "source_kind": "auto",
                    "ocr_mode": "off",
                    "render_pages": "false",
                    "auto_generate": "false",
                },
            )
        assert batch_resp.status_code == 202, batch_resp.text
        enqueued = batch_resp.json()["jobs"]
        assert len(enqueued) == 2
        assert {j["file_name"] for j in enqueued} == {
            "第3章-事务与并发控制.pptx",
            "注意力机制论文精读讲义.pdf",
        }
        assert all(j["kind"] == "ingest_new" for j in enqueued)

        job_ids = [j["job_id"] for j in enqueued]
        finished = _poll_jobs_until_terminal(client, job_ids)
        for jid in job_ids:
            assert finished[jid]["status"] == "completed", finished[jid]
            assert finished[jid]["book_slug"]

        # Verify both books exist via GET /api/books and figures synced to temp Obsidian vault
        books_resp = client.get("/api/books")
        assert books_resp.status_code == 200
        books = books_resp.json()["books"]
        assert len(books) == 2
        pptx_book = next(b for b in books if b["source_kind"] == "slides")
        pdf_book = next(b for b in books if b["source_kind"] == "single_chapter")
        slug = pptx_book["slug"]
        assert pptx_book["obsidian_rel_dir"] == "AI复习笔记/数据库系统"
        assert pdf_book["obsidian_rel_dir"] == "AI复习笔记/数据库系统"
        assert (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").is_file()
        assert (
            fake_obsidian_vault / "AI复习笔记" / "数据库系统" / "00-数据库系统-MOC.md"
        ).is_file()

        # 4. Append supplement asynchronously via POST /api/books/{slug}/supplements (`async_mode=true`)
        with supplement_pdf.open("rb") as f_sup:
            sup_resp = client.post(
                f"/api/books/{slug}/supplements",
                files={"file": ("第3章-习题课补充.pdf", f_sup, "application/pdf")},
                data={
                    "chapter_id": "ch01",
                    "ocr_mode": "off",
                    "render_pages": "true",
                    "auto_generate": "false",
                    "async_mode": "true",
                },
            )
        assert sup_resp.status_code == 202, sup_resp.text
        sup_job = sup_resp.json()["job"]
        assert sup_job["kind"] == "append_merge"
        assert sup_job["target_slug"] == slug

        sup_done = _poll_jobs_until_terminal(client, [sup_job["job_id"]])[sup_job["job_id"]]
        assert sup_done["status"] == "completed", sup_done
        assert sup_done["supplement_id"] == "sup01"

        # Book summary reflects the appended supplement and its figures mirrored to temp vault
        book_detail = client.get(f"/api/books/{slug}").json()["book"]
        assert len(book_detail["supplements"]) == 1
        sup_meta = book_detail["supplements"][0]
        assert sup_meta["supplement_id"] == "sup01"
        assert sup_meta["file_name"] == "第3章-习题课补充.pdf"
        assert len(sup_meta["page_images"]) == 2
        assert len(sup_meta["figures"]) == 1
        assert (
            fake_obsidian_vault / "AI复习笔记" / "数据库系统" / sup_meta["figures"][0]
        ).is_file()

        # 5. GET /api/books/{slug}/supplements/{sup_id}/pages/page_0001.png serves valid PNG
        png_resp = client.get(f"/api/books/{slug}/supplements/sup01/pages/page_0001.png")
        assert png_resp.status_code == 200
        assert png_resp.headers["content-type"].startswith("image/png")
        assert png_resp.content[:8] == b"\x89PNG\r\n\x1a\n"

        missing_png = client.get(f"/api/books/{slug}/supplements/sup01/pages/page_9999.png")
        assert missing_png.status_code == 404

        # 6. Synchronous supplement endpoint (`async_mode=false`) returns 200 with book + sup02
        with supplement_pdf.open("rb") as f_sup2:
            sync_sup = client.post(
                f"/api/books/{slug}/supplements",
                files={"file": ("第3章-期末冲刺补充.pdf", f_sup2, "application/pdf")},
                data={
                    "chapter_id": "ch01",
                    "ocr_mode": "off",
                    "render_pages": "false",
                    "async_mode": "false",
                },
            )
        assert sync_sup.status_code == 200, sync_sup.text
        assert sync_sup.json()["supplement"]["supplement_id"] == "sup02"
        assert len(sync_sup.json()["book"]["supplements"]) == 2


def test_auto_generate_transitions_and_creates_pre_write_snapshot(
    isolated_env: Path,
    synthetic_pptx: Path,
    supplement_pdf: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mocked CLI driver verifies `queued -> parsing -> generating -> completed` and pre-write snapshot."""
    queue_mod = importlib.import_module("ai_learning.jobs.queue")
    drivers_mod = importlib.import_module("ai_learning.agents.drivers")

    # Force resolved CLI driver to `claude` regardless of host PATH
    monkeypatch.setattr(drivers_mod, "resolve_effective_cli", lambda cli_agent, cfg, **kw: "claude")

    cli_calls: list[dict[str, Any]] = []

    async def fake_stream_cli_agent(**kwargs: Any):
        cli_calls.append(kwargs)
        target_path: Path = kwargs["target_note_path"]
        target_path.parent.mkdir(parents=True, exist_ok=True)
        existing = target_path.read_text(encoding="utf-8") if target_path.is_file() else ""
        if kwargs.get("custom_prompt"):
            merged = (
                existing.rstrip()
                + "\n\n## 补充例题与高频考点 (补充·P1)\n\n"
                "> [!warning] 补充考点\n"
                "> 冲突可串行化前驱图判环与 ARIES 三阶段恢复。\n"
            )
        else:
            merged = (
                "---\n"
                'title: "第3章 事务与并发控制"\n'
                'subject: "数据库系统"\n'
                "source_kind: slides\n"
                "mastery: 待复习\n"
                "---\n\n"
                "# 第3章 事务与并发控制\n\n"
                "由自动生成流程创建的初始完整笔记（Slide 1–2）。\n"
            )
        target_path.write_text(merged, encoding="utf-8")

        yield make_cli_meta_event(cli="claude", label="Claude Code", session_id="sess-auto-1")
        yield make_status_event("writing", "正在写入 Obsidian 笔记…")
        yield make_token_event("已将内容写入目标 Obsidian 笔记。")
        yield make_file_changed_event(
            path=target_path,
            filename=target_path.name,
            content=merged,
        )
        yield make_done_event(
            text="已将内容写入目标 Obsidian 笔记。",
            session_id="sess-auto-1",
            note_updated_on_disk=True,
        )

    monkeypatch.setattr(queue_mod, "stream_cli_agent", fake_stream_cli_agent)

    app = create_app()
    transitions: dict[str, list[str]] = {}
    orig_broadcast = app.state.job_manager._broadcast

    def _recording_broadcast(record: Any) -> None:
        seq = transitions.setdefault(record.job_id, [])
        if not seq or seq[-1] != record.status:
            seq.append(record.status)
        orig_broadcast(record)

    monkeypatch.setattr(app.state.job_manager, "_broadcast", _recording_broadcast)

    with TestClient(app) as client:
        conn = client.post(
            "/api/obsidian/connect",
            json={"vault_path": str(fake_obsidian_vault), "subdir": "AI复习笔记"},
        )
        assert conn.status_code == 200

        # A. Upload `.pptx` with `auto_generate=true` -> queued -> parsing -> generating -> completed
        with synthetic_pptx.open("rb") as fh:
            resp = client.post(
                "/api/books/upload-batch",
                files=[("files", ("第3章-事务与并发控制.pptx", fh, "application/octet-stream"))],
                data={
                    "subject": "数据库系统",
                    "ocr_mode": "off",
                    "render_pages": "false",
                    "auto_generate": "true",
                    "cli_agent": "claude",
                },
            )
        assert resp.status_code == 202, resp.text
        ingest_job_id = resp.json()["jobs"][0]["job_id"]
        ingest_done = _poll_jobs_until_terminal(client, [ingest_job_id])[ingest_job_id]
        assert ingest_done["status"] == "completed", ingest_done
        assert transitions[ingest_job_id] == ["queued", "parsing", "generating", "completed"]

        slug = ingest_done["book_slug"]
        book_info = client.get(f"/api/books/{slug}").json()["book"]
        note_filename = book_info["chapters"][0]["note_filename"]
        vault_note = fake_obsidian_vault / "AI复习笔记" / "数据库系统" / note_filename
        assert vault_note.is_file()
        v1_text = vault_note.read_text(encoding="utf-8")
        assert "由自动生成流程创建的初始完整笔记" in v1_text

        # B. Append supplement PDF with `auto_generate=true` onto existing note ->
        #    MUST transition `queued -> parsing -> generating -> completed` AND create pre-write snapshot!
        with supplement_pdf.open("rb") as f_sup:
            merge_resp = client.post(
                f"/api/books/{slug}/supplements",
                files={"file": ("第3章-习题课补充.pdf", f_sup, "application/pdf")},
                data={
                    "chapter_id": "ch01",
                    "ocr_mode": "off",
                    "render_pages": "false",
                    "auto_generate": "true",
                    "cli_agent": "claude",
                    "async_mode": "true",
                },
            )
        assert merge_resp.status_code == 202, merge_resp.text
        merge_job_id = merge_resp.json()["job"]["job_id"]
        merge_done = _poll_jobs_until_terminal(client, [merge_job_id])[merge_job_id]
        assert merge_done["status"] == "completed", merge_done
        assert transitions[merge_job_id] == ["queued", "parsing", "generating", "completed"]

        # Verify merged content was written directly to temp Obsidian vault
        merged_text = vault_note.read_text(encoding="utf-8")
        assert "补充例题与高频考点" in merged_text

        # Verify pre-write snapshot was automatically created before the CLI merge mutated the note!
        snaps_resp = client.get(f"/api/books/{slug}/notes/{note_filename}/snapshots")
        assert snaps_resp.status_code == 200
        snaps = snaps_resp.json()["snapshots"]
        assert len(snaps) >= 1
        assert snaps[0]["reason"] == "before_merge:第3章-习题课补充.pdf"
        assert snaps[0]["char_count"] == len(v1_text)
        assert len(cli_calls) == 2


def test_cancel_queued_job_via_api(
    isolated_env: Path,
    synthetic_pptx: Path,
    short_single_chapter_pdf: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify `POST /api/jobs/{job_id}/cancel` deterministically cancels a queued job."""
    queue_mod = importlib.import_module("ai_learning.jobs.queue")
    real_extract = queue_mod.extract_book

    first_started = threading.Event()
    release_first = threading.Event()
    call_count = {"n": 0}

    def _gated_extract(*args: Any, **kwargs: Any):
        call_count["n"] += 1
        if call_count["n"] == 1:
            first_started.set()
            assert release_first.wait(timeout=10.0), "Timed out waiting for release_first"
        return real_extract(*args, **kwargs)

    monkeypatch.setattr(queue_mod, "extract_book", _gated_extract)

    with TestClient(create_app()) as client:
        conn = client.post(
            "/api/obsidian/connect",
            json={"vault_path": str(fake_obsidian_vault), "subdir": "AI复习笔记"},
        )
        assert conn.status_code == 200

        with synthetic_pptx.open("rb") as f1, short_single_chapter_pdf.open("rb") as f2:
            batch_resp = client.post(
                "/api/books/upload-batch",
                files=[
                    ("files", ("first.pptx", f1, "application/octet-stream")),
                    ("files", ("second.pdf", f2, "application/pdf")),
                ],
                data={
                    "subject": "数据库系统",
                    "ocr_mode": "off",
                    "render_pages": "false",
                    "auto_generate": "false",
                },
            )
        assert batch_resp.status_code == 202
        jobs = batch_resp.json()["jobs"]
        first_id = jobs[0]["job_id"]
        second_id = jobs[1]["job_id"]

        # Wait until worker is actively parsing job 1 so job 2 is deterministically still `queued`
        assert first_started.wait(timeout=5.0), "Worker did not start first job in time"

        cancel_resp = client.post(f"/api/jobs/{second_id}/cancel")
        assert cancel_resp.status_code == 200, cancel_resp.text
        cancel_data = cancel_resp.json()
        assert cancel_data["cancelled"] is True
        assert cancel_data["job"]["job_id"] == second_id
        assert cancel_data["job"]["status"] == "cancelled"

        # Cancelling an already-cancelled job returns cancelled=False cleanly
        repeat_cancel = client.post(f"/api/jobs/{second_id}/cancel")
        assert repeat_cancel.status_code == 200
        assert repeat_cancel.json()["cancelled"] is False

        # Release job 1 and verify final states
        release_first.set()
        final = _poll_jobs_until_terminal(client, [first_id, second_id])
        assert final[first_id]["status"] == "completed"
        assert final[second_id]["status"] == "cancelled"
        assert call_count["n"] == 1


def test_cancel_parsing_job_frees_worker_for_queued_jobs(
    isolated_env: Path,
    synthetic_pptx: Path,
    short_single_chapter_pdf: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cancelling a job mid-parse must abort its thread so the next queued job starts right away
    (previously a cancelled 387-page PDF kept the single worker busy and later jobs sat in 排队)."""
    queue_mod = importlib.import_module("ai_learning.jobs.queue")
    real_extract = queue_mod.extract_book

    first_parsing = threading.Event()
    created_dirs: list[Path] = []
    call_count = {"n": 0}

    def _slow_then_real(*args: Any, **kwargs: Any):
        call_count["n"] += 1
        if call_count["n"] == 1:
            cb = kwargs["progress_cb"]
            half_dir = Path(kwargs["books_dir"]) / "half-written-book"
            (half_dir / "pages").mkdir(parents=True, exist_ok=True)
            created_dirs.append(half_dir)
            for page in range(1, 400):
                cb(page, 399, f"解析第 {page}/399 页")
                first_parsing.set()
                time.sleep(0.02)
            raise AssertionError("cancelled parse kept running to the end")
        return real_extract(*args, **kwargs)

    monkeypatch.setattr(queue_mod, "extract_book", _slow_then_real)

    with TestClient(create_app()) as client:
        assert client.post(
            "/api/obsidian/connect",
            json={"vault_path": str(fake_obsidian_vault), "subdir": "AI复习笔记"},
        ).status_code == 200

        with synthetic_pptx.open("rb") as f1, short_single_chapter_pdf.open("rb") as f2:
            batch_resp = client.post(
                "/api/books/upload-batch",
                files=[
                    ("files", ("huge.pptx", f1, "application/octet-stream")),
                    ("files", ("next.pdf", f2, "application/pdf")),
                ],
                data={
                    "subject": "数据库系统",
                    "ocr_mode": "off",
                    "render_pages": "false",
                    "auto_generate": "false",
                },
            )
        assert batch_resp.status_code == 202
        first_id, second_id = (j["job_id"] for j in batch_resp.json()["jobs"])

        assert first_parsing.wait(timeout=5.0)
        assert client.post(f"/api/jobs/{first_id}/cancel").json()["cancelled"] is True

        started = time.monotonic()
        final = _poll_jobs_until_terminal(client, [first_id, second_id])
        assert final[first_id]["status"] == "cancelled"
        assert final[second_id]["status"] == "completed", final[second_id]
        assert time.monotonic() - started < 6.0
        # Half-written folder from the aborted parse is cleaned up
        assert created_dirs and not created_dirs[0].exists()
