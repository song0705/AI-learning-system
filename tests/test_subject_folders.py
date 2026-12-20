"""Tests for VS Code-style nested folder & standalone note CRUD inside Obsidian subject dirs."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ai_learning.config import AppConfig, save_config
from ai_learning.notes.manager import (
    create_subject_folder,
    create_subject_note,
    delete_subject_folder,
    delete_subject_note,
    list_subject_directories,
    move_subject_note,
    read_subject_note,
    rename_subject_folder,
    save_subject_note,
)
from ai_learning.web.app import create_app


def _make_cfg(vault: Path) -> AppConfig:
    (vault / ".obsidian").mkdir(parents=True, exist_ok=True)
    return AppConfig(
        obsidian_vault_path=str(vault),
        obsidian_vault_name=vault.name,
        obsidian_subdir="AI复习笔记",
        storage_mode="obsidian_direct",
        auto_sync_obsidian=True,
    )


def test_folder_and_nested_note_crud_manager(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    cfg = _make_cfg(vault)
    books_dir = tmp_path / "books"
    notes_dir = tmp_path / "notes"
    books_dir.mkdir()
    notes_dir.mkdir()

    subject_dir = vault / "AI复习笔记" / "数据库系统"
    subject_dir.mkdir(parents=True)

    # Create top-level & nested folders
    f1 = create_subject_folder(cfg, "数据库系统", "真题整理")
    assert f1["path"] == "真题整理"
    f2 = create_subject_folder(cfg, "数据库系统", "真题整理/2024期末")
    assert f2["path"] == "真题整理/2024期末"
    assert (subject_dir / "真题整理" / "2024期末").is_dir()

    # Reject traversal and reserved assets
    with pytest.raises(ValueError):
        create_subject_folder(cfg, "数据库系统", "../outside")
    with pytest.raises(ValueError):
        create_subject_folder(cfg, "数据库系统", "assets")

    # Create, read, update nested note
    created = create_subject_note(cfg, "数据库系统", "真题整理/2024期末/回忆版")
    assert created.filename == "真题整理/2024期末/回忆版.md"
    assert created.exists is True
    assert "# 回忆版" in created.content
    assert "<!-- user-notes:start -->" in created.content

    saved = save_subject_note(cfg, "数据库系统", "真题整理/2024期末/回忆版.md", created.content + "\n补充一条\n")
    assert "补充一条" in saved.content

    loaded = read_subject_note(cfg, "数据库系统", "真题整理/2024期末/回忆版.md")
    assert loaded.exists is True
    assert "补充一条" in loaded.content

    # list_subject_directories exposes folders and nested notes cleanly
    subjects = list_subject_directories(books_dir, notes_dir, cfg)
    db_subj = next(s for s in subjects if s["name"] == "数据库系统")
    assert "真题整理" in db_subj["folders"]
    assert "真题整理/2024期末" in db_subj["folders"]
    nested = next(
        n for n in db_subj["standalone_notes"] if n["filename"] == "真题整理/2024期末/回忆版.md"
    )
    assert nested["folder"] == "真题整理/2024期末"

    # Move note to root & rename folder
    moved = move_subject_note(cfg, "数据库系统", "真题整理/2024期末/回忆版.md", "2024真题汇总.md")
    assert moved.filename == "2024真题汇总.md"
    assert (subject_dir / "2024真题汇总.md").is_file()
    assert not (subject_dir / "真题整理" / "2024期末" / "回忆版.md").exists()

    renamed = rename_subject_folder(cfg, "数据库系统", "真题整理/2024期末", "真题整理/2025期末")
    assert renamed["new_path"] == "真题整理/2025期末"
    assert (subject_dir / "真题整理" / "2025期末").is_dir()

    # Non-empty folder requires recursive=True
    with pytest.raises(ValueError, match="文件夹非空"):
        delete_subject_folder(cfg, "数据库系统", "真题整理", recursive=False)

    removed = delete_subject_folder(cfg, "数据库系统", "真题整理", recursive=True)
    assert removed["deleted"] == "真题整理"
    assert not (subject_dir / "真题整理").exists()

    # Delete root standalone note
    del_note = delete_subject_note(cfg, "数据库系统", "2024真题汇总.md")
    assert del_note["deleted"] == "2024真题汇总.md"
    assert not (subject_dir / "2024真题汇总.md").exists()


def test_folder_and_nested_note_http_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    vault = tmp_path / "vault"
    cfg = _make_cfg(vault)
    (vault / "AI复习笔记" / "算法").mkdir(parents=True)

    monkeypatch.setenv("STUDY_PROJECT_ROOT", str(tmp_path))
    for var in (
        "OBSIDIAN_VAULT_PATH",
        "OBSIDIAN_VAULT_NAME",
        "OBSIDIAN_SUBDIR",
        "STORAGE_MODE",
        "AUTO_SYNC_OBSIDIAN",
        "DEFAULT_CLI_AGENT",
    ):
        monkeypatch.delenv(var, raising=False)
    save_config(cfg, project_root=tmp_path)

    client = TestClient(create_app())

    # Create folder
    r = client.post("/api/subjects/算法/folders", json={"path": "图论专题/最短路"})
    assert r.status_code == 200, r.text
    algo = next(s for s in r.json()["subjects"] if s["name"] == "算法")
    assert "图论专题" in algo["folders"]
    assert "图论专题/最短路" in algo["folders"]

    # Create nested note
    r = client.post("/api/subjects/算法/notes/create", json={"path": "图论专题/最短路/Dijkstra错题"})
    assert r.status_code == 200, r.text
    assert r.json()["note"]["filename"] == "图论专题/最短路/Dijkstra错题.md"

    # Read & Save nested note via wildcard path
    r = client.get("/api/subjects/算法/notes/图论专题/最短路/Dijkstra错题.md")
    assert r.status_code == 200, r.text
    assert r.json()["note"]["exists"] is True

    r = client.put(
        "/api/subjects/算法/notes/图论专题/最短路/Dijkstra错题.md",
        json={"content": "# Dijkstra错题\n负权边反例\n"},
    )
    assert r.status_code == 200, r.text
    assert "负权边反例" in r.json()["note"]["content"]

    # Move note
    r = client.post(
        "/api/subjects/算法/notes/move",
        json={
            "old_path": "图论专题/最短路/Dijkstra错题.md",
            "new_path": "图论专题/Dijkstra错题.md",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["note"]["filename"] == "图论专题/Dijkstra错题.md"

    # Rename folder
    r = client.post(
        "/api/subjects/算法/folders/rename",
        json={"old_path": "图论专题/最短路", "new_path": "图论专题/最小生成树"},
    )
    assert r.status_code == 200, r.text
    algo = next(s for s in r.json()["subjects"] if s["name"] == "算法")
    assert "图论专题/最小生成树" in algo["folders"]

    # Delete empty subfolder
    r = client.delete("/api/subjects/算法/folders/图论专题/最小生成树")
    assert r.status_code == 200, r.text

    # Delete non-empty folder without recursive -> 400
    r = client.delete("/api/subjects/算法/folders/图论专题")
    assert r.status_code == 400

    # Delete with recursive=true -> 200
    r = client.delete("/api/subjects/算法/folders/图论专题?recursive=true")
    assert r.status_code == 200, r.text
    assert r.json()["result"]["removed_notes"] == 1


def test_source_folders_and_move_book_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    vault = tmp_path / "vault"
    cfg = _make_cfg(vault)
    (vault / "AI复习笔记" / "数据库").mkdir(parents=True)

    # Seed one minimal parsed book in tmp_path/data/books/
    book_dir = tmp_path / "data" / "books" / "ch1-slides"
    book_dir.mkdir(parents=True)
    (book_dir / "meta.json").write_text(
        """{
  "slug": "ch1-slides",
  "title": "第一章 绪论",
  "author": "",
  "subject": "数据库",
  "course": "",
  "template_profile": "cs_engineering",
  "source_kind": "slides",
  "source_pdf": "/tmp/ch1.pdf",
  "file_name": "ch1.pdf",
  "page_count": 20,
  "ocr_mode": "auto",
  "created_at": "2026-12-20T00:00:00Z",
  "updated_at": "2026-12-20T00:00:00Z",
  "chapters": []
}""",
        encoding="utf-8",
    )

    monkeypatch.setenv("STUDY_PROJECT_ROOT", str(tmp_path))
    for var in (
        "OBSIDIAN_VAULT_PATH",
        "OBSIDIAN_VAULT_NAME",
        "OBSIDIAN_SUBDIR",
        "STORAGE_MODE",
        "AUTO_SYNC_OBSIDIAN",
        "DEFAULT_CLI_AGENT",
    ):
        monkeypatch.delenv(var, raising=False)
    save_config(cfg, project_root=tmp_path)

    client = TestClient(create_app())

    # Create nested source folder
    r = client.post("/api/subjects/数据库/source-folders", json={"path": "授课PPT/上学期"})
    assert r.status_code == 200, r.text
    db = next(s for s in r.json()["subjects"] if s["name"] == "数据库")
    assert "授课PPT" in db["source_folders"]
    assert "授课PPT/上学期" in db["source_folders"]

    # Move book into nested source folder
    r = client.post("/api/books/ch1-slides/source-folder", json={"path": "授课PPT/上学期"})
    assert r.status_code == 200, r.text
    assert r.json()["source_folder"] == "授课PPT/上学期"

    # Rename parent folder -> cascades to child folder and book's source_folder!
    r = client.post(
        "/api/subjects/数据库/source-folders/rename",
        json={"old_path": "授课PPT", "new_path": "课件资料"},
    )
    assert r.status_code == 200, r.text
    moved_book = next(b for b in r.json()["books"] if b["slug"] == "ch1-slides")
    assert moved_book["source_folder"] == "课件资料/上学期"

    # Delete subfolder -> lifts book safely back to parent folder ("课件资料") without deleting the book!
    r = client.delete("/api/subjects/数据库/source-folders/课件资料/上学期")
    assert r.status_code == 200, r.text
    assert r.json()["result"]["lifted_books"] == 1
    lifted_book = next(b for b in r.json()["books"] if b["slug"] == "ch1-slides")
    assert lifted_book["source_folder"] == "课件资料"

