"""Tests for zero-copy local symlink imports, asset materialization, Finder picker, and obsidian_direct isolation."""

from __future__ import annotations

import asyncio
import shutil
import sys
import time
from pathlib import Path
from typing import Any

import pymupdf
import pytest
from fastapi.testclient import TestClient

from ai_learning.config import load_config
from ai_learning.notes.manager import sync_book_assets_to_notes
from ai_learning.pdf_pipeline.append import append_material_to_book
from ai_learning.pdf_pipeline.extractor import extract_book
from ai_learning.web.app import _resolve_thread_extra_refs, create_app
from conftest import (
    UNICODE_FONT_CANDIDATES,
    _find_first_font,
    _make_diagram_png,
    build_synthetic_pptx,
    build_synthetic_stem_pdf,
)


def _build_topic_pdf(
    dest: Path,
    *,
    title: str,
    lines: list[str],
    include_diagram: bool = True,
) -> Path:
    """Create a realistic synthetic PDF with optional embedded diagram PNG."""
    doc = pymupdf.open()
    doc.set_metadata({"title": title, "author": "AI Learning Symlink Test"})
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
        page.insert_image(
            pymupdf.Rect(80, min(y + 20, 420), 400, min(y + 220, 620)),
            stream=diagram_bytes,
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
    """Isolate `STUDY_PROJECT_ROOT` to `tmp_path` so the real repo & Obsidian vault are never touched."""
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


def _connect_mock_vault(
    client: TestClient,
    vault_path: Path,
    subdir: str = "AI复习笔记",
) -> None:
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
# 1. Unit Tests: `extract_book(..., link_source=True)` on PDF & PPTX
# ---------------------------------------------------------------------------


def test_extract_book_symlink_pdf_and_pptx(tmp_path: Path) -> None:
    """Verify `extract_book(..., link_source=True)` creates real OS symlinks for both PDF and PPTX."""
    books_dir = tmp_path / "data" / "books"
    orig_dir = tmp_path / "originals"

    orig_pdf = build_synthetic_stem_pdf(orig_dir / "calculus_ch1.pdf")
    orig_pptx = build_synthetic_pptx(
        orig_dir / "第3章-事务与并发控制.pptx",
        title="第3章 事务与并发控制",
    )
    pdf_bytes_before = orig_pdf.read_bytes()
    pptx_bytes_before = orig_pptx.read_bytes()

    meta_pdf = extract_book(
        pdf_path=orig_pdf,
        books_dir=books_dir,
        notes_dir=None,
        book_slug="sym-pdf",
        subject="高等数学",
        ocr_mode="off",
        render_pages=False,
        extract_images=True,
        copy_source_pdf=False,
        link_source=True,
    )
    source_pdf_link = books_dir / "sym-pdf" / "source.pdf"
    assert source_pdf_link.is_symlink() is True
    assert source_pdf_link.resolve() == orig_pdf.resolve()
    assert meta_pdf.source_is_symlink is True
    assert Path(meta_pdf.source_pdf).resolve() == orig_pdf.resolve()
    assert orig_pdf.exists() and orig_pdf.read_bytes() == pdf_bytes_before

    meta_pptx = extract_book(
        pdf_path=orig_pptx,
        books_dir=books_dir,
        notes_dir=None,
        book_slug="sym-pptx",
        subject="数据库系统",
        ocr_mode="off",
        render_pages=False,
        extract_images=True,
        copy_source_pdf=False,
        link_source=True,
    )
    source_pptx_link = books_dir / "sym-pptx" / "source.pptx"
    assert source_pptx_link.is_symlink() is True
    assert source_pptx_link.resolve() == orig_pptx.resolve()
    assert meta_pptx.source_is_symlink is True
    assert Path(meta_pptx.source_pdf).resolve() == orig_pptx.resolve()
    assert orig_pptx.exists() and orig_pptx.read_bytes() == pptx_bytes_before


# ---------------------------------------------------------------------------
# 2. Unit Tests: `append_material_to_book(..., link_source=True)`
# ---------------------------------------------------------------------------


def test_append_material_to_book_symlink_source(tmp_path: Path) -> None:
    """Verify `append_material_to_book(..., link_source=True)` creates a real symlink for `sup01`."""
    books_dir = tmp_path / "data" / "books"
    orig_dir = tmp_path / "originals"

    main_pptx = build_synthetic_pptx(
        orig_dir / "第3章-事务与并发控制.pptx",
        title="第3章 事务与并发控制",
    )
    extract_book(
        pdf_path=main_pptx,
        books_dir=books_dir,
        notes_dir=None,
        book_slug="db-ch03",
        subject="数据库系统",
        ocr_mode="off",
        render_pages=False,
        extract_images=True,
        copy_source_pdf=False,
        link_source=True,
    )

    sup_pdf = _build_topic_pdf(
        orig_dir / "第3章-事务习题课补充.pdf",
        title="第3章 事务与并发控制 习题补充",
        lines=[
            "补充例题：判断两阶段锁协议 (2PL) 下的死锁检测等待图。",
            "MVCC 快照读与当前读的区别，以及 Next-Key Lock 解决幻读的原理。",
        ],
        include_diagram=True,
    )
    sup_bytes_before = sup_pdf.read_bytes()

    _meta_after, sup = append_material_to_book(
        file_path=sup_pdf,
        books_dir=books_dir,
        notes_dir=None,
        slug="db-ch03",
        target_chapter_id="ch01",
        ocr_mode="off",
        render_pages=False,
        extract_images=True,
        copy_source_pdf=False,
        link_source=True,
    )

    sup_link = books_dir / "db-ch03" / "supplements" / "sup01" / "source.pdf"
    assert sup.supplement_id == "sup01"
    refs, _ = _resolve_thread_extra_refs(
        [{"kind": "source", "book_slug": "db-ch03", "supplement_id": sup.supplement_id}],
        books_dir, books_dir.parent / "notes", load_config(),
    )
    assert Path(refs[0]["dump_path"]).samefile(books_dir / "db-ch03" / sup.dump_rel)
    assert "note_path" not in refs[0]
    assert sup_link.is_symlink() is True
    assert sup_link.resolve() == sup_pdf.resolve()
    assert sup.source_is_symlink is True
    assert Path(sup.source_path).resolve() == sup_pdf.resolve()
    assert sup_pdf.exists() and sup_pdf.read_bytes() == sup_bytes_before


# ---------------------------------------------------------------------------
# 3. Asset Symlinks + Broken-Link Materialization on Delete
# ---------------------------------------------------------------------------


def test_asset_symlinks_and_delete_book_materializes_obsidian_assets(
    monkeypatch: pytest.MonkeyPatch,
    isolated_env: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Vault figures are symlinks into cache and are materialized before `DELETE /api/books/{slug}?delete_notes=false`."""
    orig_pptx = build_synthetic_pptx(
        isolated_env / "originals" / "第3章-事务与并发控制.pptx",
        title="第3章 事务与并发控制",
    )
    orig_bytes = orig_pptx.read_bytes()

    app = create_app()
    with TestClient(app) as client:
        _connect_mock_vault(client, fake_obsidian_vault)

        resp = client.post(
            "/api/books/link-batch",
            json={
                "paths": [str(orig_pptx)],
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": False,
                "smart_merge": False,
            },
        )
        assert resp.status_code == 202, resp.text
        jobs = resp.json()["jobs"]
        assert len(jobs) == 1
        assert jobs[0]["import_mode"] == "symlink"

        done = _poll_jobs_until_terminal(client, [jobs[0]["job_id"]])
        job = done[jobs[0]["job_id"]]
        assert job["status"] == "completed", job
        slug = job["book_slug"]
        assert slug

        cache_assets_dir = isolated_env / "data" / "books" / slug / "assets"
        cache_pngs = sorted(cache_assets_dir.glob("*.png"))
        assert len(cache_pngs) >= 1
        src_fig = cache_pngs[0]
        expected_png_bytes = src_fig.read_bytes()
        assert expected_png_bytes.startswith(b"\x89PNG\r\n\x1a\n")

        vault_assets_dir = fake_obsidian_vault / "AI复习笔记" / "数据库系统" / "assets"
        vault_fig = vault_assets_dir / src_fig.name
        assert vault_fig.is_symlink() is True
        assert vault_fig.resolve() == src_fig.resolve()
        assert vault_fig.read_bytes() == expected_png_bytes

        # Symlink-safe asset serving endpoint returns the figure cleanly
        asset_resp = client.get(f"/api/books/{slug}/assets/{src_fig.name}")
        assert asset_resp.status_code == 200
        assert asset_resp.content == expected_png_bytes

        def fail_copy(source: Path, destination: Path) -> None:
            raise OSError("disk full")

        with monkeypatch.context() as patch:
            patch.setattr(shutil, "copy2", fail_copy)
            failed = client.delete(f"/api/books/{slug}")
            assert failed.status_code == 500
            assert "已停止删除" in failed.json()["detail"]
            assert vault_fig.is_symlink()
            assert vault_fig.read_bytes() == expected_png_bytes
            assert src_fig.exists()

        # Deleting cached book with delete_notes=false must materialize the vault asset
        del_resp = client.delete(f"/api/books/{slug}", params={"delete_notes": "false"})
        assert del_resp.status_code == 200, del_resp.text
        assert del_resp.json() == {"deleted": True, "slug": slug}

        assert not (isolated_env / "data" / "books" / slug).exists()
        assert vault_fig.exists() is True
        assert vault_fig.is_file() is True
        assert vault_fig.is_symlink() is False
        materialized_bytes = vault_fig.read_bytes()
        assert materialized_bytes.startswith(b"\x89PNG\r\n\x1a\n")
        assert materialized_bytes == expected_png_bytes

        # Original local PPTX is completely untouched
        assert orig_pptx.exists() and orig_pptx.read_bytes() == orig_bytes


# ---------------------------------------------------------------------------
# 4. `POST /api/books/link-batch` Validation & Lifecycle
# ---------------------------------------------------------------------------


def test_link_batch_validation_and_never_deletes_originals(
    isolated_env: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Verify `POST /api/books/link-batch` error guards, symlink creation, auto-merge, and original-file preservation."""
    orig_dir = isolated_env / "local_materials"
    orig_pptx = build_synthetic_pptx(
        orig_dir / "第3章-事务与并发控制.pptx",
        title="第3章 事务与并发控制",
    )
    orig_sup_pdf = _build_topic_pdf(
        orig_dir / "第3章-事务与并发控制-习题补充.pdf",
        title="第3章 事务与并发控制 习题补充",
        lines=[
            "事务的 ACID 特性、WAL 日志先写原则与 Strict 2PL 协议复习题。",
            "前驱图冲突可串行化判定与隔离级别对比补充讲解。",
        ],
        include_diagram=True,
    )
    bad_txt = orig_dir / "unsupported.exe"
    bad_txt.write_bytes(b"MZ-not-a-study-file")

    pptx_bytes = orig_pptx.read_bytes()
    sup_bytes = orig_sup_pdf.read_bytes()

    app = create_app()
    with TestClient(app) as client:
        # 1) Reject with 400 when Obsidian is not connected
        r_unconnected = client.post(
            "/api/books/link-batch",
            json={"paths": [str(orig_pptx)], "subject": "数据库系统"},
        )
        assert r_unconnected.status_code == 400

        # Connect vault
        _connect_mock_vault(client, fake_obsidian_vault)

        # 2) Reject with 400 on empty paths, missing file, empty directory, or unsupported extension
        assert (
            client.post("/api/books/link-batch", json={"paths": [], "subject": "数据库系统"}).status_code
            == 400
        )
        assert (
            client.post(
                "/api/books/link-batch",
                json={"paths": [str(orig_dir / "does_not_exist.pdf")], "subject": "数据库系统"},
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/books/link-batch",
                json={"paths": [str(bad_txt)], "subject": "数据库系统"},
            ).status_code
            == 400
        )
        empty = orig_dir / "无课件"
        empty.mkdir()
        assert (
            client.post(
                "/api/books/link-batch",
                json={"paths": [str(empty)], "subject": "数据库系统"},
            ).status_code
            == 400
        )

        # Overlapping selections should create just one job.
        selected = orig_dir / "selected"
        nested = selected / "子目录"
        nested.mkdir(parents=True)
        orig_pptx = orig_pptx.rename(nested / orig_pptx.name)
        (selected / "~$temporary.pptx").touch()
        (selected / "ignored.bin").touch()
        (selected / "outside.pdf").symlink_to(orig_sup_pdf)
        (selected / ".cache").mkdir()
        (selected / ".cache" / "skip.pdf").touch()

        r1 = client.post(
            "/api/books/link-batch",
            json={
                "paths": [str(selected), str(orig_pptx), str(nested)],
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": False,
                "smart_merge": True,
            },
        )
        assert r1.status_code == 202, r1.text
        j1_list = r1.json()["jobs"]
        assert len(j1_list) == 1
        assert j1_list[0]["import_mode"] == "symlink"

        done1 = _poll_jobs_until_terminal(client, [j1_list[0]["job_id"]])
        job1 = done1[j1_list[0]["job_id"]]
        assert job1["status"] == "completed", job1
        assert job1["import_mode"] == "symlink"
        assert job1["resolution"] == "created_new"
        slug = job1["book_slug"]

        book_source_link = isolated_env / "data" / "books" / slug / "source.pptx"
        assert book_source_link.is_symlink() is True
        assert book_source_link.resolve() == orig_pptx.resolve()
        assert orig_pptx.exists() and orig_pptx.read_bytes() == pptx_bytes

        book_info = client.get(f"/api/books/{slug}").json()["book"]
        assert book_info["source_is_symlink"] is True
        assert Path(book_info["source_pdf"]).resolve() == orig_pptx.resolve()

        # 4) Second link-batch auto-merges into symlinked supplement and keeps original untouched
        r2 = client.post(
            "/api/books/link-batch",
            json={
                "paths": [str(orig_sup_pdf)],
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": False,
                "smart_merge": True,
            },
        )
        assert r2.status_code == 202, r2.text
        j2_list = r2.json()["jobs"]
        assert len(j2_list) == 1
        assert j2_list[0]["import_mode"] == "symlink"

        done2 = _poll_jobs_until_terminal(client, [j2_list[0]["job_id"]])
        job2 = done2[j2_list[0]["job_id"]]
        assert job2["status"] == "completed", job2
        assert job2["import_mode"] == "symlink"
        assert job2["resolution"] == "auto_merged"
        assert job2["book_slug"] == slug
        assert job2["supplement_id"] == "sup01"

        sup_source_link = (
            isolated_env / "data" / "books" / slug / "supplements" / "sup01" / "source.pdf"
        )
        assert sup_source_link.is_symlink() is True
        assert sup_source_link.resolve() == orig_sup_pdf.resolve()

        book_after = client.get(f"/api/books/{slug}").json()["book"]
        assert len(book_after["supplements"]) == 1
        assert book_after["supplements"][0]["source_is_symlink"] is True
        assert Path(book_after["supplements"][0]["source_path"]).resolve() == orig_sup_pdf.resolve()

        # Neither original local file was deleted or modified
        assert orig_pptx.exists() and orig_pptx.read_bytes() == pptx_bytes
        assert orig_sup_pdf.exists() and orig_sup_pdf.read_bytes() == sup_bytes


# ---------------------------------------------------------------------------
# 5. `POST /api/local/pick-files` (Mocked `asyncio.create_subprocess_exec`)
# ---------------------------------------------------------------------------


def test_local_pick_files_selected_and_cancelled(
    isolated_env: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify `POST /api/local/pick-files` handles multi-file selection and user cancellation cleanly."""
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(
        shutil,
        "which",
        lambda cmd: "/usr/bin/osascript" if cmd == "osascript" else None,
    )

    class _FakeProc:
        def __init__(self, returncode: int, stdout: bytes, stderr: bytes) -> None:
            self.returncode = returncode
            self._stdout = stdout
            self._stderr = stderr

        async def communicate(self) -> tuple[bytes, bytes]:
            return self._stdout, self._stderr

    app = create_app()
    with TestClient(app) as client:
        # (a) User selected 2 files
        async def _fake_exec_selected(*args: Any, **kwargs: Any) -> _FakeProc:
            assert args[0] == "/usr/bin/osascript"
            assert args[1:4] == ("-l", "JavaScript", "-e")
            for option in ("canChooseDirectories", "canChooseFiles", "allowsMultipleSelection"):
                assert f"panel.{option} = true" in args[4]
            return _FakeProc(
                returncode=0,
                stdout=b'["/Users/example/Lectures/ch01.pdf","/Users/example/Folder"]',
                stderr=b"",
            )

        monkeypatch.setattr(asyncio, "create_subprocess_exec", _fake_exec_selected)
        resp_ok = client.post("/api/local/pick-files")
        assert resp_ok.status_code == 200, resp_ok.text
        assert resp_ok.json() == {
            "supported": True,
            "cancelled": False,
            "paths": [
                "/Users/example/Lectures/ch01.pdf",
                "/Users/example/Folder",
            ],
        }

        for mode, command in (("files", "chooseFile"), ("folders", "chooseFolder")):
            async def _fake_dialog(*args: Any, **kwargs: Any) -> _FakeProc:
                assert f"app.{command}(" in args[4]
                assert "multipleSelectionsAllowed: true" in args[4]
                assert ("ofType: [" in args[4] and '"pdf"' in args[4] and '"md"' in args[4]) == (mode == "files")
                return _FakeProc(0, b'["/tmp/course"]', b"")

            monkeypatch.setattr(asyncio, "create_subprocess_exec", _fake_dialog)
            result = client.post("/api/local/pick-files", params={"mode": mode})
            assert result.json()["paths"] == ["/tmp/course"]

        async def _cancel_dialog(*args: Any, **kwargs: Any) -> _FakeProc:
            return _FakeProc(1, b"", b"User canceled. (-128)")

        monkeypatch.setattr(asyncio, "create_subprocess_exec", _cancel_dialog)
        assert client.post("/api/local/pick-files?mode=files").json()["cancelled"]
        assert client.post("/api/local/pick-files?mode=invalid").status_code == 422

        # NSOpenPanel returns an empty selection on cancellation.
        async def _fake_exec_cancelled(*args: Any, **kwargs: Any) -> _FakeProc:
            return _FakeProc(0, b"[]", b"")

        monkeypatch.setattr(asyncio, "create_subprocess_exec", _fake_exec_cancelled)
        resp_cancel = client.post("/api/local/pick-files")
        assert resp_cancel.status_code == 200, resp_cancel.text
        assert resp_cancel.json() == {
            "supported": True,
            "cancelled": True,
            "paths": [],
        }


# ---------------------------------------------------------------------------
# 6. Regression Test (#65): `obsidian_direct` NEVER Writes to Local `notes/`
# ---------------------------------------------------------------------------


def test_obsidian_direct_never_writes_to_local_notes_dir(
    isolated_env: Path,
    fake_obsidian_vault: Path,
) -> None:
    """When `obsidian_direct` is active, NO extract/append/link-batch/upload-batch call writes to local `notes/`."""
    local_notes_dir = isolated_env / "notes"
    (local_notes_dir / ".gitkeep").write_text("\n", encoding="utf-8")

    def _assert_local_notes_untouched() -> None:
        entries = sorted(p.name for p in local_notes_dir.iterdir())
        assert entries == [".gitkeep"], f"Unexpected entries written into local notes/: {entries}"

    orig_dir = isolated_env / "inputs"
    db_pptx = build_synthetic_pptx(
        orig_dir / "第3章-事务与并发控制.pptx",
        title="第3章 事务与并发控制",
    )
    db_sup_pdf = _build_topic_pdf(
        orig_dir / "第3章-事务补充讲义.pdf",
        title="第3章 事务补充讲义",
        lines=["WAL 日志恢复与检查点机制。", "隔离级别与幻读防护。"],
        include_diagram=True,
    )
    os_pdf = _build_topic_pdf(
        orig_dir / "第2章-进程调度与死锁.pdf",
        title="第2章 进程调度与死锁",
        lines=["时间片轮转、多级反馈队列与银行家算法。", "进程状态转换图与上下文切换开销。"],
        include_diagram=True,
    )
    net_pptx = build_synthetic_pptx(
        orig_dir / "第4章-传输层TCP拥塞控制.pptx",
        title="第4章 传输层TCP拥塞控制",
    )

    app = create_app()
    with TestClient(app) as client:
        _connect_mock_vault(client, fake_obsidian_vault)
        cfg = load_config()
        assert cfg.storage_mode == "obsidian_direct"

        books_dir = isolated_env / "data" / "books"

        # (a) Direct `extract_book` + `sync_book_assets_to_notes` with `cfg`
        meta_db = extract_book(
            pdf_path=db_pptx,
            books_dir=books_dir,
            notes_dir=local_notes_dir,
            book_slug="db-direct",
            subject="数据库系统",
            ocr_mode="off",
            render_pages=False,
            extract_images=True,
            link_source=True,
            cfg=cfg,
        )
        synced_count = sync_book_assets_to_notes(books_dir, local_notes_dir, meta_db.slug, cfg=cfg)
        assert synced_count >= 1
        _assert_local_notes_untouched()
        db_vault_assets = list((fake_obsidian_vault / "AI复习笔记" / "数据库系统" / "assets").glob("*.png"))
        assert len(db_vault_assets) >= 1
        assert all(p.is_symlink() for p in db_vault_assets)

        # (b) Direct `append_material_to_book` with `cfg`
        _meta_after, sup = append_material_to_book(
            file_path=db_sup_pdf,
            books_dir=books_dir,
            notes_dir=local_notes_dir,
            slug=meta_db.slug,
            target_chapter_id="ch01",
            ocr_mode="off",
            render_pages=False,
            extract_images=True,
            link_source=True,
            cfg=cfg,
        )
        assert sup.source_is_symlink is True
        _assert_local_notes_untouched()
        db_vault_assets_after = list(
            (fake_obsidian_vault / "AI复习笔记" / "数据库系统" / "assets").glob("*.png")
        )
        assert len(db_vault_assets_after) > len(db_vault_assets)

        # (c) `POST /api/books/link-batch`
        r_link = client.post(
            "/api/books/link-batch",
            json={
                "paths": [str(os_pdf)],
                "subject": "操作系统",
                "ocr_mode": "off",
                "render_pages": False,
                "smart_merge": False,
            },
        )
        assert r_link.status_code == 202, r_link.text
        link_jid = r_link.json()["jobs"][0]["job_id"]
        link_done = _poll_jobs_until_terminal(client, [link_jid])[link_jid]
        assert link_done["status"] == "completed", link_done
        _assert_local_notes_untouched()
        assert (fake_obsidian_vault / "AI复习笔记" / "操作系统" / "00-操作系统-MOC.md").is_file()
        os_vault_assets = list((fake_obsidian_vault / "AI复习笔记" / "操作系统" / "assets").glob("*.png"))
        assert len(os_vault_assets) >= 1 and all(p.is_symlink() for p in os_vault_assets)

        # (d) `POST /api/books/upload-batch`
        r_upload = client.post(
            "/api/books/upload-batch",
            files=[
                (
                    "files",
                    (
                        net_pptx.name,
                        net_pptx.read_bytes(),
                        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                    ),
                )
            ],
            data={
                "subject": "计算机网络",
                "ocr_mode": "off",
                "render_pages": "false",
                "smart_merge": "false",
            },
        )
        assert r_upload.status_code == 202, r_upload.text
        up_jid = r_upload.json()["jobs"][0]["job_id"]
        up_done = _poll_jobs_until_terminal(client, [up_jid])[up_jid]
        assert up_done["status"] == "completed", up_done
        _assert_local_notes_untouched()
        assert (fake_obsidian_vault / "AI复习笔记" / "计算机网络" / "00-计算机网络-MOC.md").is_file()
        net_vault_assets = list((fake_obsidian_vault / "AI复习笔记" / "计算机网络" / "assets").glob("*.png"))
        assert len(net_vault_assets) >= 1 and all(p.is_symlink() for p in net_vault_assets)
