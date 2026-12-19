"""End-to-end tests for First-Class Obsidian Subject Directories & Zero-Upload Subject/General Free Chat."""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_learning.agents.transport import DirectoryChangeTracker
from ai_learning.web.app import create_app


def _parse_sse(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    """Parse SSE text into a list of `(event_name, json_data)` tuples."""
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith(":"):
                continue
            if line.startswith("event:"):
                event_name = line[len("event:") :].strip()
            elif line.startswith("data:"):
                data_lines.append(line[len("data:") :].strip())
        if data_lines:
            events.append((event_name, json.loads("\n".join(data_lines))))
    return events


@pytest.fixture
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point `STUDY_PROJECT_ROOT` to an isolated tmp directory and clear host env vars."""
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
def client(isolated_env: Path) -> TestClient:
    with TestClient(create_app()) as test_client:
        yield test_client


def _connect_mock_vault(client: TestClient, vault: Path, subdir: str = "AI复习笔记") -> None:
    resp = client.post(
        "/api/obsidian/connect",
        json={
            "vault_path": str(vault),
            "vault_name": "MockVault",
            "subdir": subdir,
        },
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"]["connected"] is True


def test_directory_change_tracker_ignores_mocs_and_detects_new_and_updated_notes(
    tmp_path: Path,
) -> None:
    """DirectoryChangeTracker ignores MOC/Dashboard files and detects created/modified notes."""
    subject_dir = tmp_path / "数据库系统"
    subject_dir.mkdir(parents=True)
    moc = subject_dir / "00-数据库系统-MOC.md"
    moc.write_text("# 初始 MOC\n", encoding="utf-8")

    tracker = DirectoryChangeTracker(subject_dir)
    assert tracker.check() == []
    assert tracker.has_changed_since_start() is False

    # Updating MOC or Dashboard must be ignored
    moc.write_text("# 更新后的 MOC\n", encoding="utf-8")
    (subject_dir / "00-学习总览-Dashboard.md").write_text("# Dashboard\n", encoding="utf-8")
    assert tracker.check() == []
    assert tracker.has_changed_since_start() is False

    # Creating a new standalone note is detected
    note = subject_dir / "MVCC与隔离级别.md"
    note.write_text("# MVCC\n第一版内容\n", encoding="utf-8")
    changes = tracker.check()
    assert len(changes) == 1
    assert changes[0][0].name == "MVCC与隔离级别.md"
    assert "第一版内容" in changes[0][1]
    assert tracker.has_changed_since_start() is True

    # Subsequent check with no further edit returns empty
    assert tracker.check() == []

    # Modifying the note is detected again
    note.write_text("# MVCC\n第二版补充 ReadView\n", encoding="utf-8")
    changes2 = tracker.check()
    assert len(changes2) == 1
    assert "ReadView" in changes2[0][1]


def test_create_subject_requires_obsidian_and_creates_moc_and_dashboard(
    client: TestClient,
    fake_obsidian_vault: Path,
) -> None:
    """POST /api/subjects rejects when unconnected and creates folder + MOC + Dashboard when connected."""
    # 1. Unconnected -> 400
    unconn = client.post("/api/subjects", json={"name": "操作系统"})
    assert unconn.status_code == 400
    assert "Obsidian" in unconn.json()["detail"]

    # 2. Connect mock vault
    _connect_mock_vault(client, fake_obsidian_vault)

    # 3. Invalid names rejected with 400
    for bad_name in ("", "   ", "..", "__general__", "assets", ".hidden"):
        bad_resp = client.post("/api/subjects", json={"name": bad_name})
        assert bad_resp.status_code == 400, f"Expected 400 for {bad_name!r}, got {bad_resp.status_code}"

    # 4. Create concrete subject `操作系统`
    resp = client.post("/api/subjects", json={"name": "操作系统"})
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    subj = payload["subject"]
    assert subj["name"] == "操作系统"
    assert subj["template_profile"] == "cs_engineering"
    assert subj["rel_dir"] == "AI复习笔记/操作系统"
    assert subj["has_moc"] is True
    assert subj["moc_filename"] == "00-操作系统-MOC.md"
    assert subj["books"] == []
    assert subj["standalone_notes"] == []
    assert subj["total_notes"] == 0
    assert any(s["name"] == "操作系统" for s in payload["subjects"])

    # 5. Verify actual vault artifacts on disk
    os_dir = fake_obsidian_vault / "AI复习笔记" / "操作系统"
    os_moc = os_dir / "00-操作系统-MOC.md"
    dashboard = fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md"
    assert os_dir.is_dir()
    assert os_moc.is_file()
    moc_text = os_moc.read_text(encoding="utf-8")
    assert "type: subject-moc" in moc_text
    assert 'subject: "操作系统"' in moc_text
    assert "AI复习笔记/操作系统" in moc_text

    assert dashboard.is_file()
    dash_text = dashboard.read_text(encoding="utf-8")
    assert "操作系统" in dash_text
    assert "操作系统/00-操作系统-MOC" in dash_text


def test_list_subjects_combines_empty_uploaded_and_standalone_notes(
    client: TestClient,
    fake_obsidian_vault: Path,
    synthetic_pptx: Path,
) -> None:
    """GET /api/subjects lists empty subjects, uploaded PPTX/PDF books, and standalone Obsidian notes."""
    _connect_mock_vault(client, fake_obsidian_vault)
    shelf_root = fake_obsidian_vault / "AI复习笔记"

    # 1. Newly created empty subject
    res_os = client.post("/api/subjects", json={"name": "操作系统"})
    assert res_os.status_code == 200

    # 2. Subject with uploaded .pptx + saved book note + standalone .md note
    res_db = client.post("/api/subjects", json={"name": "数据库系统"})
    assert res_db.status_code == 200
    with synthetic_pptx.open("rb") as fh:
        up = client.post(
            "/api/books/upload",
            files={"file": ("第3章-事务与并发控制.pptx", fh, "application/octet-stream")},
            data={"subject": "数据库系统", "ocr_mode": "off", "render_pages": "false"},
        )
    assert up.status_code == 200, up.text
    book = up.json()["book"]
    slug = book["slug"]
    owned_note_name = book["chapters"][0]["note_filename"]

    # Write the book's own chapter note so it exists in `<vault>/AI复习笔记/数据库系统/`
    save_ch = client.put(
        f"/api/books/{slug}/notes/{owned_note_name}",
        json={"content": "# 第3章 事务与并发控制\n\nWAL 与 2PL 复习笔记。\n"},
    )
    assert save_ch.status_code == 200

    # Write a standalone note directly into the Obsidian subject folder (NOT owned by any book)
    standalone_db = shelf_root / "数据库系统" / "索引与B+树总结.md"
    standalone_db.write_text("# 索引与 B+ 树总结\n\n独立笔记内容。\n", encoding="utf-8")

    # 3. Subject folder created directly in Obsidian vault with ONLY a standalone note (0 uploads!)
    la_dir = shelf_root / "线性代数"
    la_dir.mkdir(parents=True, exist_ok=True)
    (la_dir / "特征值与特征向量速记.md").write_text(
        "---\ntitle: \"特征值与特征向量速记\"\nsubject: \"线性代数\"\n---\n\n$Ax = \\lambda x$\n",
        encoding="utf-8",
    )

    # 4. Ignored folders (`.trash`, `assets`)
    (shelf_root / ".trash").mkdir(parents=True, exist_ok=True)
    (shelf_root / "assets").mkdir(parents=True, exist_ok=True)

    # 5. GET /api/subjects
    list_resp = client.get("/api/subjects")
    assert list_resp.status_code == 200, list_resp.text
    subjects = {s["name"]: s for s in list_resp.json()["subjects"]}
    assert set(subjects.keys()) == {"操作系统", "数据库系统", "线性代数"}

    # Empty subject
    os_subj = subjects["操作系统"]
    assert os_subj["has_moc"] is True
    assert os_subj["books"] == []
    assert os_subj["standalone_notes"] == []
    assert os_subj["total_notes"] == 0

    # Subject with uploaded PPTX + standalone note
    db_subj = subjects["数据库系统"]
    assert db_subj["has_moc"] is True
    assert len(db_subj["books"]) == 1
    assert db_subj["books"][0]["slug"] == slug
    db_standalone_names = [n["filename"] for n in db_subj["standalone_notes"]]
    assert db_standalone_names == ["索引与B+树总结.md"]
    assert owned_note_name not in db_standalone_names
    assert db_subj["moc_filename"] not in db_standalone_names
    assert db_subj["total_notes"] == 2  # 1 book note + 1 standalone note

    # Pure Obsidian subject with standalone note only
    la_subj = subjects["线性代数"]
    assert la_subj["template_profile"] == "stem_math"
    assert la_subj["books"] == []
    assert len(la_subj["standalone_notes"]) == 1
    assert la_subj["standalone_notes"][0]["filename"] == "特征值与特征向量速记.md"
    assert la_subj["standalone_notes"][0]["rel_path"] == "AI复习笔记/线性代数/特征值与特征向量速记.md"
    assert la_subj["total_notes"] == 1


def test_subject_notes_read_save_and_obsidian_open(
    client: TestClient,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """GET/PUT /api/subjects/{subject}/notes/{filename} reads & writes MOC and standalone notes directly in Obsidian."""
    _connect_mock_vault(client, fake_obsidian_vault)
    assert client.post("/api/subjects", json={"name": "操作系统"}).status_code == 200

    # 1. Read auto-created Subject MOC
    moc_get = client.get("/api/subjects/操作系统/notes/00-操作系统-MOC.md")
    assert moc_get.status_code == 200, moc_get.text
    moc_doc = moc_get.json()["note"]
    assert moc_doc["exists"] is True
    assert moc_doc["book_slug"] == "subject:操作系统"
    assert moc_doc["filename"] == "00-操作系统-MOC.md"
    assert "操作系统 — 学科复习总览" in moc_doc["content"]

    # 2. Save custom edit to Subject MOC directly (must preserve user edits, not overwrite with template)
    custom_moc = moc_doc["content"] + "\n## 个人学习计划\n- 先复习进程调度与死锁\n"
    moc_put = client.put(
        "/api/subjects/操作系统/notes/00-操作系统-MOC.md",
        json={"content": custom_moc},
    )
    assert moc_put.status_code == 200, moc_put.text
    assert "先复习进程调度与死锁" in moc_put.json()["note"]["content"]
    disk_moc = (fake_obsidian_vault / "AI复习笔记" / "操作系统" / "00-操作系统-MOC.md").read_text(
        encoding="utf-8"
    )
    assert "先复习进程调度与死锁" in disk_moc

    # 3. Save a brand-new standalone pure-chat note into `<vault>/AI复习笔记/操作系统/`
    note_md = (
        "---\n"
        'title: "进程与线程核心对比"\n'
        'subject: "操作系统"\n'
        "mastery: 待复习\n"
        "tags:\n"
        "  - AI复习笔记\n"
        "  - AI复习笔记/操作系统\n"
        "---\n\n"
        "# 进程与线程核心对比\n\n"
        "进程是资源分配的基本单位，线程是 CPU 调度的基本单位。\n\n"
        "## 个人批注与错题补充\n"
        "<!-- user-notes:start -->\n"
        "<!-- user-notes:end -->\n"
    )
    put_note = client.put(
        "/api/subjects/操作系统/notes/进程与线程核心对比.md",
        json={"content": note_md},
    )
    assert put_note.status_code == 200, put_note.text
    saved = put_note.json()["note"]
    assert saved["exists"] is True
    assert saved["frontmatter"]["subject"] == "操作系统"

    disk_note = fake_obsidian_vault / "AI复习笔记" / "操作系统" / "进程与线程核心对比.md"
    assert disk_note.is_file()
    assert "资源分配的基本单位" in disk_note.read_text(encoding="utf-8")

    # Subject MOC and Dashboard should now link the new standalone note
    refreshed_moc = (fake_obsidian_vault / "AI复习笔记" / "操作系统" / "00-操作系统-MOC.md").read_text(
        encoding="utf-8"
    )
    assert "进程与线程核心对比" in refreshed_moc
    refreshed_dash = (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").read_text(
        encoding="utf-8"
    )
    assert "进程与线程核心对比" in refreshed_dash

    # 4. Read standalone note back via GET
    get_note = client.get("/api/subjects/操作系统/notes/进程与线程核心对比.md")
    assert get_note.status_code == 200
    assert get_note.json()["note"]["exists"] is True
    assert "进程是资源分配的基本单位" in get_note.json()["note"]["content"]

    # 5. Open standalone note in Obsidian via rel_path
    web_app_module = importlib.import_module("ai_learning.web.app")
    captured_open: list[tuple[str, str]] = []
    monkeypatch.setattr(
        web_app_module,
        "open_in_obsidian",
        lambda rel_path, vault_name: (captured_open.append((rel_path, vault_name)) or True, "ok"),
    )
    open_resp = client.post(
        "/api/obsidian/open",
        json={"rel_path": "AI复习笔记/操作系统/进程与线程核心对比.md"},
    )
    assert open_resp.status_code == 200, open_resp.text
    assert open_resp.json()["opened"] is True
    assert captured_open == [("AI复习笔记/操作系统/进程与线程核心对比.md", "MockVault")]


def test_subject_free_chat_manual_mode_and_history_zero_uploads(
    client: TestClient,
    fake_obsidian_vault: Path,
) -> None:
    """POST /api/subjects/{subject}/chat works in manual mode with ZERO uploaded files and persists history."""
    _connect_mock_vault(client, fake_obsidian_vault)
    assert client.post("/api/subjects", json={"name": "数据库系统"}).status_code == 200

    # Confirm 0 uploaded books
    assert client.get("/api/books").json()["books"] == []

    # Send free-chat question in manual mode
    chat_resp = client.post(
        "/api/subjects/数据库系统/chat",
        json={
            "message": "请通俗讲解 InnoDB 的 MVCC 与 ReadView 可见性判断规则",
            "cli_agent": "manual",
            "active_note_filename": "00-数据库系统-MOC.md",
        },
    )
    assert chat_resp.status_code == 200, chat_resp.text
    events = _parse_sse(chat_resp.text)
    event_names = [name for name, _ in events]
    assert "terminal_prompt" in event_names
    assert "done" in event_names

    tp_data = next(data for name, data in events if name == "terminal_prompt")
    prompt_text = tp_data["prompt"]
    assert "数据库系统" in prompt_text
    assert "cs_engineering.md" in prompt_text
    assert str(fake_obsidian_vault / "AI复习笔记" / "数据库系统") in prompt_text
    assert "MVCC 与 ReadView" in prompt_text

    # History saved via GET /api/subjects/{subject}/chat
    hist_resp = client.get("/api/subjects/数据库系统/chat")
    assert hist_resp.status_code == 200
    history = hist_resp.json()["chat_history"]
    assert len(history) == 2
    assert history[0]["role"] == "user"
    assert "ReadView" in history[0]["content"]
    assert history[1]["role"] == "assistant"
    assert history[1]["terminal_prompt"] == prompt_text

    # Clear history via DELETE /api/subjects/{subject}/chat
    del_resp = client.delete("/api/subjects/数据库系统/chat")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"cleared": True}
    assert client.get("/api/subjects/数据库系统/chat").json()["chat_history"] == []


def test_subject_free_chat_mocked_cli_writes_standalone_note_and_refreshes_moc(
    client: TestClient,
    isolated_env: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mocked CLI writes MVCC与隔离级别.md into temp Obsidian vault -> DirectoryChangeTracker emits file_changed, refreshes MOC, and GET /api/subjects lists it."""
    import ai_learning.agents.drivers as drivers_mod

    _connect_mock_vault(client, fake_obsidian_vault)
    assert client.post("/api/subjects", json={"name": "数据库系统"}).status_code == 200
    subject_dir = fake_obsidian_vault / "AI复习笔记" / "数据库系统"

    # Build a tiny fake Claude CLI script executed as a real subprocess via sys.executable
    fake_cli = isolated_env / "fake_claude_subject_cli.py"
    fake_cli.write_text(
        "\n".join(
            [
                "import json, pathlib, sys",
                "prompt = sys.stdin.read()",
                "assert '数据库系统' in prompt, f'missing subject in prompt: {prompt[:200]}'",
                "target_dir = pathlib.Path(sys.argv[1])",
                "print(json.dumps({'type': 'system', 'subtype': 'init', 'session_id': 'subj-cli-sess-42'}), flush=True)",
                "print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_start', 'content_block': {'type': 'tool_use', 'id': 'tu_1', 'name': 'Write', 'input': {'file_path': str(target_dir / 'MVCC与隔离级别.md')}}}}), flush=True)",
                "note_md = (",
                "    '---\\n'",
                "    'title: \"MVCC 与隔离级别专题笔记\"\\n'",
                "    'subject: \"数据库系统\"\\n'",
                "    'source_kind: single_chapter\\n'",
                "    'template_profile: cs_engineering\\n'",
                "    'mastery: 待复习\\n'",
                "    'tags:\\n  - AI复习笔记\\n  - AI复习笔记/数据库系统\\n'",
                "    '---\\n\\n'",
                "    '# MVCC 与隔离级别\\n\\n'",
                "    'ReadView 通过 `m_ids`、`min_trx_id`、`max_trx_id` 判断版本可见性。\\n\\n'",
                "    '## 个人批注与错题补充\\n'",
                "    '<!-- user-notes:start -->\\n'",
                "    '<!-- user-notes:end -->\\n'",
                ")",
                "(target_dir / 'MVCC与隔离级别.md').write_text(note_md, encoding='utf-8')",
                "print(json.dumps({'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': 'tu_1', 'content': 'written'}]}}), flush=True)",
                "print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': '已为你生成并写入《MVCC与隔离级别》专题笔记到数据库系统目录。'}}}), flush=True)",
                "print(json.dumps({'type': 'result', 'session_id': 'subj-cli-sess-42', 'result': '已为你生成并写入《MVCC与隔离级别》专题笔记到数据库系统目录。', 'is_error': False}), flush=True)",
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    monkeypatch.setattr(
        drivers_mod.shutil,
        "which",
        lambda name: str(fake_cli) if name == "claude" else None,
    )
    monkeypatch.setattr(
        drivers_mod,
        "build_cli_command",
        lambda cli_agent, **kwargs: [sys.executable, str(fake_cli), str(subject_dir)],
    )

    # Zero uploaded files; ask CLI to write a standalone study note into 数据库系统
    resp = client.post(
        "/api/subjects/数据库系统/chat",
        json={
            "message": "帮我写一篇 MVCC 与隔离级别的复习笔记写入 Obsidian",
            "cli_agent": "claude",
        },
    )
    assert resp.status_code == 200, resp.text
    events = _parse_sse(resp.text)
    event_names = [name for name, _ in events]

    assert "cli_meta" in event_names
    assert "tool_event" in event_names
    assert "file_changed" in event_names
    assert "token" in event_names
    assert "done" in event_names
    assert "error" not in event_names

    # Verify file_changed SSE payload emitted by real DirectoryChangeTracker
    fc_events = [data for name, data in events if name == "file_changed"]
    assert len(fc_events) == 1
    assert fc_events[0]["filename"] == "MVCC与隔离级别.md"
    assert fc_events[0]["subject"] == "数据库系统"
    assert "ReadView" in fc_events[0]["content"]

    # Verify done event metadata
    done_data = next(data for name, data in events if name == "done")
    assert done_data["note_updated_on_disk"] is True
    assert done_data["session_id"] == "subj-cli-sess-42"
    assert "MVCC与隔离级别.md" in done_data["changed_files"]

    # Verify note exists on disk and Subject MOC + Dashboard were automatically refreshed!
    created_note = subject_dir / "MVCC与隔离级别.md"
    assert created_note.is_file()
    moc_text = (subject_dir / "00-数据库系统-MOC.md").read_text(encoding="utf-8")
    assert "MVCC" in moc_text
    dash_text = (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").read_text(
        encoding="utf-8"
    )
    assert "MVCC" in dash_text

    # Verify GET /api/subjects lists MVCC与隔离级别.md under standalone_notes!
    subjects_resp = client.get("/api/subjects")
    assert subjects_resp.status_code == 200
    db_subj = next(s for s in subjects_resp.json()["subjects"] if s["name"] == "数据库系统")
    standalone_names = [n["filename"] for n in db_subj["standalone_notes"]]
    assert "MVCC与隔离级别.md" in standalone_names
    assert db_subj["total_notes"] == 1

    # Verify note is readable via GET /api/subjects/数据库系统/notes/MVCC与隔离级别.md
    read_resp = client.get("/api/subjects/数据库系统/notes/MVCC与隔离级别.md")
    assert read_resp.status_code == 200
    assert read_resp.json()["note"]["exists"] is True
    assert "ReadView" in read_resp.json()["note"]["content"]

    # Verify session & chat history persisted
    sessions_file = isolated_env / "data" / "subjects" / "数据库系统" / "sessions.json"
    assert sessions_file.is_file()
    assert json.loads(sessions_file.read_text(encoding="utf-8"))["claude"] == "subj-cli-sess-42"
    assert len(client.get("/api/subjects/数据库系统/chat").json()["chat_history"]) == 2

    # Cancel endpoint responds cleanly when idle
    cancel_resp = client.post("/api/subjects/数据库系统/chat/cancel")
    assert cancel_resp.status_code == 200
    assert cancel_resp.json() == {"cancelled": False}


def test_general_subject_chat_works_with_no_subject_and_no_obsidian(
    client: TestClient,
    isolated_env: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST /api/subjects/__general__/chat works cleanly with zero subjects and even before Obsidian connect."""
    import ai_learning.agents.drivers as drivers_mod

    # Manual mode with zero Obsidian connection and zero selected subject
    manual_resp = client.post(
        "/api/subjects/__general__/chat",
        json={
            "message": "如何高效使用费曼学习法复习计算机专业课？",
            "cli_agent": "manual",
        },
    )
    assert manual_resp.status_code == 200, manual_resp.text
    manual_events = _parse_sse(manual_resp.text)
    assert any(name == "terminal_prompt" for name, _ in manual_events)
    assert any(name == "done" for name, _ in manual_events)
    tp = next(data for name, data in manual_events if name == "terminal_prompt")
    assert "费曼学习法" in tp["prompt"]

    # Mocked CLI Q&A in __general__ mode (no file writes)
    fake_general_cli = isolated_env / "fake_general_cli.py"
    fake_general_cli.write_text(
        "\n".join(
            [
                "import json, sys",
                "prompt = sys.stdin.read()",
                "assert '自由学习对话' in prompt",
                "print(json.dumps({'type': 'system', 'subtype': 'init', 'session_id': 'gen-sess-1'}), flush=True)",
                "print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': '费曼学习法分为选定概念、简化复述、查漏补缺、类比内化四步。'}}}), flush=True)",
                "print(json.dumps({'type': 'result', 'session_id': 'gen-sess-1', 'result': '费曼学习法分为选定概念、简化复述、查漏补缺、类比内化四步。', 'is_error': False}), flush=True)",
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(
        drivers_mod.shutil,
        "which",
        lambda name: str(fake_general_cli) if name == "claude" else None,
    )
    monkeypatch.setattr(
        drivers_mod,
        "build_cli_command",
        lambda cli_agent, **kwargs: [sys.executable, str(fake_general_cli)],
    )

    cli_resp = client.post(
        "/api/subjects/__general__/chat",
        json={
            "message": "一句话总结费曼学习法",
            "cli_agent": "claude",
        },
    )
    assert cli_resp.status_code == 200, cli_resp.text
    cli_events = _parse_sse(cli_resp.text)
    assert any(name == "token" and "四步" in data["delta"] for name, data in cli_events)
    done_evt = next(data for name, data in cli_events if name == "done")
    assert done_evt["note_updated_on_disk"] is False
    assert not any(name == "file_changed" for name, _ in cli_events)

    # Verify history persisted & clearable under __general__
    hist = client.get("/api/subjects/__general__/chat").json()["chat_history"]
    assert len(hist) == 4  # 2 turns (manual + cli)
    assert client.delete("/api/subjects/__general__/chat").json() == {"cleared": True}
    assert client.get("/api/subjects/__general__/chat").json()["chat_history"] == []
