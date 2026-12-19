"""Tests for filename-first slide titles, default unmerged imports, manual merge, and supplement split."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pymupdf
import pytest
from fastapi.testclient import TestClient

from ai_learning.pdf_pipeline import extract_book
from ai_learning.web.app import create_app
from conftest import (
    UNICODE_FONT_CANDIDATES,
    _find_first_font,
    _make_diagram_png,
)


def _build_generic_meta_slides_pdf(
    dest: Path,
    *,
    slide_heading: str,
    body_lines: list[str],
    meta_title: str = "数据库系统课件",
    page_count: int = 2,
    include_diagram: bool = True,
) -> Path:
    """Create a 16:9 landscape slides PDF whose embedded PDF metadata title is generic."""
    doc = pymupdf.open()
    doc.set_metadata({"title": meta_title, "author": "University Template"})
    unicode_font = _find_first_font(UNICODE_FONT_CANDIDATES)
    diagram_bytes = _make_diagram_png(320, 200) if include_diagram else None

    for idx in range(1, page_count + 1):
        page = doc.new_page(width=960, height=540)
        if unicode_font:
            page.insert_font(fontname="uni", fontfile=unicode_font)
            font_name = "uni"
        else:
            font_name = "china-s"

        page.insert_text(
            (55, 75),
            f"{slide_heading} (Slide {idx})",
            fontname=font_name,
            fontsize=20,
        )
        y = 130
        for line in body_lines:
            page.insert_text((55, y), line, fontname=font_name, fontsize=13)
            y += 30
        if diagram_bytes is not None and idx == 1:
            page.insert_image(pymupdf.Rect(520, 180, 840, 380), stream=diagram_bytes)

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
    notes_dir = tmp_path / "notes"
    notes_dir.mkdir(parents=True, exist_ok=True)
    (notes_dir / ".gitkeep").write_text("\n", encoding="utf-8")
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


def _assert_local_notes_untouched(isolated_env: Path) -> None:
    notes_dir = isolated_env / "notes"
    entries = sorted(p.name for p in notes_dir.iterdir())
    assert entries == [".gitkeep"], f"Unexpected files written to local notes/: {entries}"


# ---------------------------------------------------------------------------
# 1. Generic PDF Metadata Title Must NOT Cause Title or `note_filename` Collisions
# ---------------------------------------------------------------------------


def test_generic_pdf_metadata_title_uses_filename_and_unique_note_filenames(
    tmp_path: Path,
) -> None:
    """Three slides PDFs sharing metadata `title='数据库系统课件'` get unique filename titles & `.md` names."""
    books_dir = tmp_path / "data" / "books"
    notes_dir = tmp_path / "notes"
    inputs_dir = tmp_path / "inputs"

    specs = [
        ("第11次课.pdf", "第11次课", "第11次课.md", "数据库安全性与访问控制"),
        ("第12次课.pdf", "第12次课", "第12次课.md", "关系数据理论与函数依赖"),
        ("第16次课.pdf", "第16次课", "第16次课.md", "数据库设计与 ER 模型转换"),
    ]

    extracted_titles: list[str] = []
    extracted_note_filenames: list[str] = []

    for filename, expected_title, expected_note_filename, topic in specs:
        pdf_path = _build_generic_meta_slides_pdf(
            inputs_dir / filename,
            slide_heading=topic,
            body_lines=[f"本讲主题：{topic}。", "包含模板通用元数据 title=数据库系统课件。"],
            meta_title="数据库系统课件",
            page_count=2,
            include_diagram=False,
        )
        meta = extract_book(
            pdf_path=pdf_path,
            books_dir=books_dir,
            notes_dir=notes_dir,
            subject="数据库系统",
            ocr_mode="off",
            render_pages=False,
            extract_images=False,
        )
        assert meta.source_kind == "slides"
        assert meta.title == expected_title
        assert meta.title != "数据库系统课件"
        assert len(meta.chapters) == 1
        assert meta.chapters[0].note_filename == expected_note_filename
        assert meta.chapters[0].note_filename != "数据库系统课件.md"
        extracted_titles.append(meta.title)
        extracted_note_filenames.append(meta.chapters[0].note_filename)

    assert len(set(extracted_titles)) == 3
    assert len(set(extracted_note_filenames)) == 3


# ---------------------------------------------------------------------------
# 2. Default `upload-batch` & `link-batch` Omit Auto-Merge (Keep Files Independent)
# ---------------------------------------------------------------------------


def test_default_upload_batch_and_link_batch_do_not_auto_merge(
    isolated_env: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Omitting `smart_merge` in both `upload-batch` and `link-batch` keeps similar slides independent."""
    inputs_dir = isolated_env / "inputs"
    sql_lines = [
        "第三章 SQL 数据查询：SELECT / FROM / WHERE / GROUP BY / HAVING。",
        "连接查询、嵌套子查询、聚合函数与视图更新限制条件。",
    ]
    lec6 = _build_generic_meta_slides_pdf(
        inputs_dir / "第6次课-第三章-SQL.pdf",
        slide_heading="第三章 SQL 数据定义与单表查询",
        body_lines=sql_lines,
        meta_title="数据库系统课件",
        page_count=2,
        include_diagram=True,
    )
    lec7 = _build_generic_meta_slides_pdf(
        inputs_dir / "第7次课-第三章-SQL.pdf",
        slide_heading="第三章 SQL 连接查询与嵌套查询",
        body_lines=sql_lines,
        meta_title="数据库系统课件",
        page_count=2,
        include_diagram=True,
    )
    lec8 = _build_generic_meta_slides_pdf(
        inputs_dir / "第8次课-第三章-SQL.pdf",
        slide_heading="第三章 SQL 视图与数据更新",
        body_lines=sql_lines,
        meta_title="数据库系统课件",
        page_count=2,
        include_diagram=True,
    )
    lec9 = _build_generic_meta_slides_pdf(
        inputs_dir / "第9次课-第三章-SQL.pdf",
        slide_heading="第三章 SQL 综合练习与考点",
        body_lines=sql_lines,
        meta_title="数据库系统课件",
        page_count=2,
        include_diagram=True,
    )

    app = create_app()
    with TestClient(app) as client:
        _connect_mock_vault(client, fake_obsidian_vault)

        # (a) Default `POST /api/books/upload-batch` WITHOUT `smart_merge` field
        r_up = client.post(
            "/api/books/upload-batch",
            data={
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": "false",
                "auto_generate": "false",
            },
            files=[
                ("files", (lec6.name, lec6.read_bytes(), "application/pdf")),
                ("files", (lec7.name, lec7.read_bytes(), "application/pdf")),
            ],
        )
        assert r_up.status_code == 202, r_up.text
        up_jobs = r_up.json()["jobs"]
        assert len(up_jobs) == 2
        assert all(j["kind"] == "ingest_new" for j in up_jobs)
        assert all(j["smart_merge"] is False for j in up_jobs)

        up_done = _poll_jobs_until_terminal(client, [j["job_id"] for j in up_jobs])
        for j in up_done.values():
            assert j["status"] == "completed", j
            assert j["resolution"] == "created_new"

        books_after_upload = client.get("/api/books").json()["books"]
        assert len(books_after_upload) == 2
        assert {b["title"] for b in books_after_upload} == {
            "第6次课-第三章-SQL",
            "第7次课-第三章-SQL",
        }
        assert all(len(b["supplements"]) == 0 for b in books_after_upload)
        assert all(b["title"] != "数据库系统课件" for b in books_after_upload)
        _assert_local_notes_untouched(isolated_env)

        # (b) Default `POST /api/books/link-batch` WITHOUT `smart_merge` field
        r_link = client.post(
            "/api/books/link-batch",
            json={
                "paths": [str(lec8), str(lec9)],
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": False,
                "auto_generate": False,
            },
        )
        assert r_link.status_code == 202, r_link.text
        link_jobs = r_link.json()["jobs"]
        assert len(link_jobs) == 2
        assert all(j["kind"] == "ingest_new" for j in link_jobs)
        assert all(j["smart_merge"] is False for j in link_jobs)
        assert all(j["import_mode"] == "symlink" for j in link_jobs)

        link_done = _poll_jobs_until_terminal(client, [j["job_id"] for j in link_jobs])
        for j in link_done.values():
            assert j["status"] == "completed", j
            assert j["resolution"] == "created_new"

        books_final = client.get("/api/books").json()["books"]
        assert len(books_final) == 4
        assert {b["title"] for b in books_final} == {
            "第6次课-第三章-SQL",
            "第7次课-第三章-SQL",
            "第8次课-第三章-SQL",
            "第9次课-第三章-SQL",
        }
        assert all(len(b["supplements"]) == 0 for b in books_final)
        _assert_local_notes_untouched(isolated_env)


# ---------------------------------------------------------------------------
# 3. Manual Multi-Select Merge (`POST /api/books/merge`) & Supplement Split
#    (`POST /api/books/{slug}/supplements/{sup_id}/split`)
# ---------------------------------------------------------------------------


def test_manual_merge_and_supplement_split_end_to_end(
    isolated_env: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Manually merge 3 independent slides -> verify preservation -> split sup01 back out."""
    inputs_dir = isolated_env / "inputs"
    lec6 = _build_generic_meta_slides_pdf(
        inputs_dir / "第6次课 第三章 SQL.pdf",
        slide_heading="第6次课 第三章 SQL 概述",
        body_lines=["SQL 基本表创建 CREATE TABLE 与单表 SELECT 查询。"],
        meta_title="数据库系统课件",
        page_count=2,
        include_diagram=True,
    )
    lec7 = _build_generic_meta_slides_pdf(
        inputs_dir / "第7次课 第三章 SQL.pdf",
        slide_heading="第7次课 第三章 SQL 嵌套查询",
        body_lines=["IN / EXISTS 相关子查询与 ALL/ANY 谓词比较。"],
        meta_title="数据库系统课件",
        page_count=3,
        include_diagram=True,
    )
    lec8 = _build_generic_meta_slides_pdf(
        inputs_dir / "第8次课 第三章 SQL.pdf",
        slide_heading="第8次课 第三章 SQL 视图与更新",
        body_lines=["CREATE VIEW 视图定义、行列子集视图更新与数据控制。"],
        meta_title="数据库系统课件",
        page_count=2,
        include_diagram=True,
    )

    books_dir = isolated_env / "data" / "books"
    vault_subject_dir = fake_obsidian_vault / "AI复习笔记" / "数据库系统"
    vault_assets_dir = vault_subject_dir / "assets"

    app = create_app()
    with TestClient(app) as client:
        _connect_mock_vault(client, fake_obsidian_vault)

        # Seed 3 independent symlinked slides via default unmerged link-batch with rendered pages
        r_link = client.post(
            "/api/books/link-batch",
            json={
                "paths": [str(lec6), str(lec7), str(lec8)],
                "subject": "数据库系统",
                "ocr_mode": "off",
                "render_pages": True,
                "auto_generate": False,
            },
        )
        assert r_link.status_code == 202, r_link.text
        jobs = r_link.json()["jobs"]
        done = _poll_jobs_until_terminal(client, [j["job_id"] for j in jobs])
        assert all(j["status"] == "completed" for j in done.values()), done

        books = client.get("/api/books").json()["books"]
        assert len(books) == 3
        by_title = {b["title"]: b for b in books}
        assert set(by_title) == {
            "第6次课 第三章 SQL",
            "第7次课 第三章 SQL",
            "第8次课 第三章 SQL",
        }

        slug6 = by_title["第6次课 第三章 SQL"]["slug"]
        slug7 = by_title["第7次课 第三章 SQL"]["slug"]
        slug8 = by_title["第8次课 第三章 SQL"]["slug"]

        # Guard checks on invalid merge requests
        assert (
            client.post(
                "/api/books/merge",
                json={"target_slug": slug6, "source_slugs": [slug6]},
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/books/merge",
                json={"target_slug": slug6, "source_slugs": []},
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/books/merge",
                json={"target_slug": slug6, "source_slugs": ["nonexistent-slug"]},
            ).status_code
            == 404
        )

        # Step A: Manually merge lec7 & lec8 into lec6 with custom merged_title="第三章 SQL"
        merge_resp = client.post(
            "/api/books/merge",
            json={
                "target_slug": slug6,
                "source_slugs": [slug7, slug8],
                "merged_title": "第三章 SQL",
            },
        )
        assert merge_resp.status_code == 200, merge_resp.text
        merge_data = merge_resp.json()
        merged_book = merge_data["book"]
        assert merged_book["slug"] == slug6
        assert merged_book["title"] == "第三章 SQL"
        assert merged_book["chapters"][0]["note_filename"] == "第三章-SQL.md"
        assert len(merged_book["supplements"]) == 2

        sup1, sup2 = merged_book["supplements"]
        assert sup1["supplement_id"] == "sup01"
        assert sup1["file_name"] == lec7.name
        assert sup1["page_count"] == 3
        assert len(sup1["page_images"]) == 3
        assert len(sup1["figures"]) == 1
        assert sup1["source_is_symlink"] is True

        assert sup2["supplement_id"] == "sup02"
        assert sup2["file_name"] == lec8.name
        assert sup2["page_count"] == 2
        assert len(sup2["page_images"]) == 2
        assert len(sup2["figures"]) == 1
        assert sup2["source_is_symlink"] is True

        # Folded book directories MUST be removed from `data/books/`
        assert (books_dir / slug6).is_dir()
        assert not (books_dir / slug7).exists()
        assert not (books_dir / slug8).exists()

        # Verify subject directory response reflects 1 merged book
        db_subj = next(s for s in merge_data["subjects"] if s["name"] == "数据库系统")
        assert len(db_subj["books"]) == 1
        assert db_subj["books"][0]["slug"] == slug6

        # Rendered supplement pages & merged figures are servable via API and present in Obsidian assets
        sup1_png = client.get(f"/api/books/{slug6}/supplements/sup01/pages/page_0001.png")
        assert sup1_png.status_code == 200
        assert sup1_png.content.startswith(b"\x89PNG\r\n\x1a\n")

        sup2_png = client.get(f"/api/books/{slug6}/supplements/sup02/pages/page_0002.png")
        assert sup2_png.status_code == 200
        assert sup2_png.content.startswith(b"\x89PNG\r\n\x1a\n")

        for fig_rel in merged_book["chapters"][0]["figures"] + sup1["figures"] + sup2["figures"]:
            fig_name = Path(fig_rel).name
            assert (books_dir / slug6 / fig_rel).is_file()
            vault_fig = vault_assets_dir / fig_name
            assert vault_fig.is_symlink() and vault_fig.is_file()
            asset_resp = client.get(f"/api/books/{slug6}/assets/{fig_name}")
            assert asset_resp.status_code == 200
            assert asset_resp.content.startswith(b"\x89PNG\r\n\x1a\n")

        # No broken symlinks left in vault assets after folded dirs were removed
        for entry in vault_assets_dir.iterdir():
            assert entry.exists(), f"Broken symlink in vault assets after merge: {entry}"

        # Obsidian MOC & Dashboard refreshed; repo-local `notes/` remains untouched
        assert (vault_subject_dir / "00-数据库系统-MOC.md").is_file()
        assert (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").is_file()
        _assert_local_notes_untouched(isolated_env)

        # Step B: Split `sup01` (`第7次课 第三章 SQL.pdf`) back out into an independent book
        assert (
            client.post(f"/api/books/{slug6}/supplements/sup99/split").status_code == 404
        )

        split_resp = client.post(f"/api/books/{slug6}/supplements/sup01/split")
        assert split_resp.status_code == 200, split_resp.text
        split_data = split_resp.json()

        parent_book = split_data["parent_book"]
        new_book = split_data["new_book"]

        # Parent book now has 1 supplement remaining (`sup02`), and `sup01` dir removed
        assert parent_book["slug"] == slug6
        assert len(parent_book["supplements"]) == 1
        assert parent_book["supplements"][0]["supplement_id"] == "sup02"
        assert parent_book["supplements"][0]["file_name"] == lec8.name
        assert not (books_dir / slug6 / "supplements" / "sup01").exists()

        # New independent book has clean filename title, intact pages & figures, symlink source
        new_slug = new_book["slug"]
        assert new_slug != slug6
        assert new_book["title"] == "第7次课 第三章 SQL"
        assert new_book["file_name"] == lec7.name
        assert new_book["subject"] == "数据库系统"
        assert new_book["source_kind"] == "slides"
        assert new_book["page_count"] == 3
        assert new_book["source_is_symlink"] is True
        assert new_book["supplements"] == []
        assert len(new_book["chapters"]) == 1
        assert new_book["chapters"][0]["note_filename"] == "第7次课-第三章-SQL.md"
        assert len(new_book["chapters"][0]["page_images"]) == 3
        assert len(new_book["chapters"][0]["figures"]) == 1

        # Verify split book's rendered pages & figures serve cleanly
        split_page_resp = client.get(f"/api/books/{new_slug}/pages/page_0003.png")
        assert split_page_resp.status_code == 200
        assert split_page_resp.content.startswith(b"\x89PNG\r\n\x1a\n")

        split_fig_name = Path(new_book["chapters"][0]["figures"][0]).name
        assert (books_dir / new_slug / "assets" / split_fig_name).is_file()
        assert (vault_assets_dir / split_fig_name).is_symlink()
        assert (vault_assets_dir / split_fig_name).is_file()
        split_fig_resp = client.get(f"/api/books/{new_slug}/assets/{split_fig_name}")
        assert split_fig_resp.status_code == 200
        assert split_fig_resp.content.startswith(b"\x89PNG\r\n\x1a\n")

        # Verify original source symlink preserved & original local PDF files untouched
        split_source_link = books_dir / new_slug / "source.pdf"
        assert split_source_link.is_symlink() and split_source_link.resolve() == lec7.resolve()
        assert lec6.is_file() and lec7.is_file() and lec8.is_file()

        # Subjects list now shows 2 books under `数据库系统`
        db_subj_after = next(s for s in split_data["subjects"] if s["name"] == "数据库系统")
        assert len(db_subj_after["books"]) == 2
        assert {b["title"] for b in db_subj_after["books"]} == {
            "第三章 SQL",
            "第7次课 第三章 SQL",
        }

        # Zero broken symlinks in Obsidian vault assets & zero writes to local `notes/`
        for entry in vault_assets_dir.iterdir():
            assert entry.exists(), f"Broken symlink in vault assets after split: {entry}"
        _assert_local_notes_untouched(isolated_env)
