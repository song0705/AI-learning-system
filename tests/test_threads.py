"""End-to-end tests for File-Independent AI Conversations (`/api/threads`) & Dynamic Multi-Context Chips."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_learning.notes.threads import auto_title_from_message
from ai_learning.config import load_config
from ai_learning.web.app import _resolve_thread_extra_refs, create_app
from conftest import build_synthetic_pptx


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


def _upload_slide_book(
    client: TestClient,
    tmp_path: Path,
    filename: str,
    title: str,
    subject: str = "数据库系统",
) -> dict[str, Any]:
    pptx_path = build_synthetic_pptx(tmp_path / filename, title=title)
    with pptx_path.open("rb") as fh:
        resp = client.post(
            "/api/books/upload",
            files={"file": (filename, fh, "application/octet-stream")},
            data={"subject": subject, "ocr_mode": "off", "render_pages": "false"},
        )
    assert resp.status_code == 200, resp.text
    return resp.json()["book"]


def test_threads_crud_lifecycle_and_404_handling(
    client: TestClient,
    isolated_env: Path,
) -> None:
    """GET / POST / PATCH / DELETE /api/threads full CRUD lifecycle plus 404/400 validation."""
    # 1. Initially empty
    empty_resp = client.get("/api/threads")
    assert empty_resp.status_code == 200, empty_resp.text
    assert empty_resp.json() == {"threads": []}

    # 2. Create first thread with default payload
    create1 = client.post("/api/threads", json={})
    assert create1.status_code == 200, create1.text
    t1 = create1.json()["thread"]
    assert t1["id"].startswith("thr_")
    assert t1["title"] == "新对话"
    assert t1["subject"] == ""
    assert t1["message_count"] == 0
    assert t1["messages"] == []
    assert t1["cli_sessions"] == {}
    assert (isolated_env / "data" / "threads" / f"{t1['id']}.json").is_file()

    # 3. Create second thread with explicit title & subject
    create2 = client.post(
        "/api/threads",
        json={"title": "数据库复习梳理", "subject": "数据库系统"},
    )
    assert create2.status_code == 200, create2.text
    t2 = create2.json()["thread"]
    assert t2["title"] == "数据库复习梳理"
    assert t2["subject"] == "数据库系统"
    assert t2["message_count"] == 0

    # 4. GET /api/threads sorted newest updated_at first (t2 before t1)
    list_resp = client.get("/api/threads")
    assert list_resp.status_code == 200
    listed = list_resp.json()["threads"]
    assert [item["id"] for item in listed] == [t2["id"], t1["id"]]

    # 5. GET /api/threads/{id} returns full ThreadRecord
    get1 = client.get(f"/api/threads/{t1['id']}")
    assert get1.status_code == 200
    assert get1.json()["thread"]["id"] == t1["id"]
    assert get1.json()["thread"]["messages"] == []
    assert get1.json()["thread"]["cli_sessions"] == {}

    # 6. PATCH /api/threads/{id} renames thread and bumps updated_at to top of list
    patch1 = client.patch(f"/api/threads/{t1['id']}", json={"title": "跨章节重难点讨论"})
    assert patch1.status_code == 200, patch1.text
    patched_meta = patch1.json()["thread"]
    assert patched_meta["id"] == t1["id"]
    assert patched_meta["title"] == "跨章节重难点讨论"
    assert patched_meta["updated_at"] >= t1["updated_at"]

    listed_after_patch = client.get("/api/threads").json()["threads"]
    assert listed_after_patch[0]["id"] == t1["id"]
    assert listed_after_patch[0]["title"] == "跨章节重难点讨论"

    # Reject blank rename title with 400
    bad_patch = client.patch(f"/api/threads/{t1['id']}", json={"title": "   "})
    assert bad_patch.status_code == 400

    # Cancel endpoint returns False cleanly when idle
    cancel_idle = client.post(f"/api/threads/{t1['id']}/chat/cancel")
    assert cancel_idle.status_code == 200
    assert cancel_idle.json() == {"cancelled": False}

    # Empty chat message rejected with 400
    bad_chat = client.post(
        f"/api/threads/{t1['id']}/chat",
        json={"message": "   ", "cli_agent": "manual"},
    )
    assert bad_chat.status_code == 400

    # 7. DELETE /api/threads/{id} removes persisted file
    del1 = client.delete(f"/api/threads/{t1['id']}")
    assert del1.status_code == 200, del1.text
    assert del1.json() == {"deleted": True, "id": t1["id"]}
    assert not (isolated_env / "data" / "threads" / f"{t1['id']}.json").exists()

    # Remaining list has only t2
    remaining = client.get("/api/threads").json()["threads"]
    assert [item["id"] for item in remaining] == [t2["id"]]

    # 8. 404 on deleted and unknown threads across GET / PATCH / DELETE / POST chat
    for missing_id in (t1["id"], "thr_nonexistent_999"):
        assert client.get(f"/api/threads/{missing_id}").status_code == 404
        assert (
            client.patch(f"/api/threads/{missing_id}", json={"title": "新名字"}).status_code
            == 404
        )
        assert client.delete(f"/api/threads/{missing_id}").status_code == 404
        assert (
            client.post(
                f"/api/threads/{missing_id}/chat",
                json={"message": "你好", "cli_agent": "manual"},
            ).status_code
            == 404
        )


def test_thread_chat_switches_files_with_multi_context_and_free_chat_resuming_cli_session(
    client: TestClient,
    isolated_env: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Single thread handles Turn 1 (book1) -> Turn 2 (book2 + extra_ref book1 + resumed CLI session) -> Turn 3 (free chat)."""
    import ai_learning.agents.drivers as drivers_mod

    _connect_mock_vault(client, fake_obsidian_vault)
    assert client.post("/api/subjects", json={"name": "数据库系统"}).status_code == 200

    book1 = _upload_slide_book(
        client,
        isolated_env / "src_slides",
        "第1次课 第一章 绪论.pptx",
        title="第1次课 第一章 绪论",
        subject="数据库系统",
    )
    book2 = _upload_slide_book(
        client,
        isolated_env / "src_slides",
        "第6次课 第三章 SQL.pptx",
        title="第6次课 第三章 SQL",
        subject="数据库系统",
    )
    slug1 = book1["slug"]
    slug2 = book2["slug"]
    title1 = book1["title"]
    title2 = book2["title"]

    # Record prompts & CLI invocations across all 3 turns
    captured_prompts_file = isolated_env / "captured_prompts.jsonl"
    captured_cmd_calls: list[dict[str, Any]] = []

    fake_cli = isolated_env / "fake_thread_claude_cli.py"
    fake_cli.write_text(
        "\n".join(
            [
                "import json, pathlib, sys",
                "log_path = pathlib.Path(sys.argv[1])",
                "turn_session = sys.argv[2]",
                "prompt = sys.stdin.read()",
                "with log_path.open('a', encoding='utf-8') as fh:",
                "    fh.write(json.dumps({'passed_session': turn_session, 'prompt': prompt}, ensure_ascii=False) + '\\n')",
                "sid = turn_session if turn_session != 'NONE' else 'thread-sess-alpha-01'",
                "reply = f'已收到本轮问题（session={sid}）。'",
                "print(json.dumps({'type': 'system', 'subtype': 'init', 'session_id': sid}), flush=True)",
                "print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': reply}}}), flush=True)",
                "print(json.dumps({'type': 'result', 'session_id': sid, 'result': reply, 'is_error': False}), flush=True)",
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

    def _fake_build_cli_command(cli_agent: str, **kwargs: Any) -> list[str]:
        captured_cmd_calls.append({"cli_agent": cli_agent, **kwargs})
        passed_sid = kwargs.get("session_id") or "NONE"
        return [sys.executable, str(fake_cli), str(captured_prompts_file), str(passed_sid)]

    monkeypatch.setattr(drivers_mod, "build_cli_command", _fake_build_cli_command)

    # Create fresh thread with default title "新对话"
    thread = client.post("/api/threads", json={}).json()["thread"]
    thread_id = thread["id"]
    assert thread["title"] == "新对话"

    # ------------------------------------------------------------------
    # Turn 1: book1 / ch01 with attach_active_context=True
    # ------------------------------------------------------------------
    turn1_msg = "请梳理第1次课数据库三级模式与两级映像的核心概念"
    resp1 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": turn1_msg,
            "cli_agent": "claude",
            "subject": "数据库系统",
            "book_slug": slug1,
            "chapter_id": "ch01",
            "attach_active_context": True,
        },
    )
    assert resp1.status_code == 200, resp1.text
    events1 = _parse_sse(resp1.text)
    assert "error" not in [e for e, _ in events1]
    done1 = next(data for name, data in events1 if name == "done")
    expected_title = auto_title_from_message(turn1_msg)

    assert done1["session_id"] == "thread-sess-alpha-01"
    assert done1["thread"]["id"] == thread_id
    assert done1["thread"]["title"] == expected_title
    assert done1["thread"]["title"] != "新对话"
    assert done1["thread"]["message_count"] == 2
    assert done1["thread"]["last_cli"] == "claude"

    # First CLI call had no prior session
    assert len(captured_cmd_calls) == 1
    assert captured_cmd_calls[0]["session_id"] is None

    saved1 = client.get(f"/api/threads/{thread_id}").json()["thread"]
    assert saved1["title"] == expected_title
    assert len(saved1["messages"]) == 2
    assert saved1["messages"][0]["role"] == "user"
    assert saved1["messages"][0]["content"] == turn1_msg
    assert saved1["messages"][1]["role"] == "assistant"
    assert saved1["cli_sessions"] == {"claude": "thread-sess-alpha-01"}

    # ------------------------------------------------------------------
    # Turn 2: SAME thread, switched to book2 / ch01 + extra_refs=[book1]
    # ------------------------------------------------------------------
    turn2_msg = "请结合第1次课，对比第6次课 SQL 视图和外模式的关系"
    resp2 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": turn2_msg,
            "cli_agent": "claude",
            "subject": "数据库系统",
            "book_slug": slug2,
            "chapter_id": "ch01",
            "attach_active_context": True,
            "extra_refs": [{"book_slug": slug1, "chapter_id": "ch01"}],
        },
    )
    assert resp2.status_code == 200, resp2.text
    events2 = _parse_sse(resp2.text)
    assert "error" not in [e for e, _ in events2]
    meta2 = next(data for name, data in events2 if name == "cli_meta")
    done2 = next(data for name, data in events2 if name == "done")

    # Resumed prior CLI session cleanly
    assert meta2["resumed"] is True
    assert meta2["session_id"] == "thread-sess-alpha-01"
    assert len(captured_cmd_calls) == 2
    assert captured_cmd_calls[1]["session_id"] == "thread-sess-alpha-01"

    # Title stays Turn 1's auto-title; messages accumulate in the SAME thread
    assert done2["thread"]["title"] == expected_title
    assert done2["thread"]["message_count"] == 4

    saved2 = client.get(f"/api/threads/{thread_id}").json()["thread"]
    assert len(saved2["messages"]) == 4
    assert saved2["messages"][0]["content"] == turn1_msg
    assert saved2["messages"][2]["content"] == turn2_msg
    assert saved2["cli_sessions"] == {"claude": "thread-sess-alpha-01"}

    # ------------------------------------------------------------------
    # Turn 3: SAME thread, explicit pure free chat (`attach_active_context=False`, `subject="__general__"`)
    # ------------------------------------------------------------------
    turn3_msg = "不看任何课件，用费曼学习法总结关系代数的五个基本运算"
    resp3 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": turn3_msg,
            "cli_agent": "claude",
            "subject": "__general__",
            "book_slug": slug2,  # must be ignored because attach_active_context=False
            "chapter_id": "ch01",
            "attach_active_context": False,
            "extra_refs": [],
        },
    )
    assert resp3.status_code == 200, resp3.text
    events3 = _parse_sse(resp3.text)
    assert "error" not in [e for e, _ in events3]
    done3 = next(data for name, data in events3 if name == "done")

    assert len(captured_cmd_calls) == 3
    assert captured_cmd_calls[2]["session_id"] == "thread-sess-alpha-01"
    assert done3["thread"]["message_count"] == 6
    assert done3["thread"]["title"] == expected_title

    saved3 = client.get(f"/api/threads/{thread_id}").json()["thread"]
    assert len(saved3["messages"]) == 6
    assert [m["role"] for m in saved3["messages"]] == [
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
    ]
    assert saved3["messages"][4]["content"] == turn3_msg

    # Verify exact prompt contents across all 3 turns
    logged_turns = [
        json.loads(line)
        for line in captured_prompts_file.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert len(logged_turns) == 3

    # Turn 1 prompt focuses on book1 AND still exposes the full course catalog (including book2)
    p1 = logged_turns[0]["prompt"]
    assert logged_turns[0]["passed_session"] == "NONE"
    assert slug1 in p1
    assert title1 in p1
    assert "当前画布聚焦文档" in p1
    assert "## 当前课程知识库（可自由翻阅）" in p1
    assert f"`{slug1}`" in p1
    assert "**[当前画布聚焦]**" in p1
    assert slug2 in p1  # Listed in course catalog so AI can cross-reference the course

    # Turn 2 prompt includes BOTH book2 (focused active doc) AND book1 (extra_ref), and resumed session
    p2 = logged_turns[1]["prompt"]
    assert logged_turns[1]["passed_session"] == "thread-sess-alpha-01"
    assert turn1_msg in p2 and "已收到本轮问题" in p2
    assert slug2 in p2
    assert title2 in p2
    assert slug1 in p2
    assert title1 in p2
    assert "附加跨资料引用" in p2 or "额外引用" in p2 or "跨资料" in p2

    # Turn 3 prompt (`subject="__general__"`) is pure free chat: ZERO file & ZERO course catalog attached
    p3 = logged_turns[2]["prompt"]
    assert logged_turns[2]["passed_session"] == "thread-sess-alpha-01"
    assert slug1 not in p3
    assert slug2 not in p3
    assert "## 当前课程知识库（可自由翻阅）" not in p3
    assert "未绑定任何课件" in p3
    assert turn3_msg in p3


def test_thread_chat_manual_mode_across_files_and_free_chat(
    client: TestClient,
    isolated_env: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Manual mode in a single thread switches files, attaches extra_refs, and detaches cleanly."""
    _connect_mock_vault(client, fake_obsidian_vault)
    assert client.post("/api/subjects", json={"name": "数据库系统"}).status_code == 200

    book1 = _upload_slide_book(
        client,
        isolated_env / "manual_slides",
        "第1次课 第一章 绪论.pptx",
        title="第1次课 第一章 绪论",
    )
    book2 = _upload_slide_book(
        client,
        isolated_env / "manual_slides",
        "第2次课 第一章 绪论.pptx",
        title="第2次课 第一章 绪论",
    )
    slug1, slug2 = book1["slug"], book2["slug"]
    title1, title2 = book1["title"], book2["title"]

    thread_id = client.post("/api/threads", json={}).json()["thread"]["id"]

    # Turn 1: book1 manual prompt
    r1 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "生成第1次课精炼复习笔记",
            "cli_agent": "manual",
            "subject": "数据库系统",
            "book_slug": slug1,
            "chapter_id": "ch01",
            "attach_active_context": True,
        },
    )
    assert r1.status_code == 200, r1.text
    ev1 = _parse_sse(r1.text)
    tp1 = next(data for name, data in ev1 if name == "terminal_prompt")["prompt"]
    done1 = next(data for name, data in ev1 if name == "done")
    assert slug1 in tp1
    assert title1 in tp1
    assert done1["thread"]["title"] == "生成第1次课精炼复习笔记"
    assert done1["thread"]["message_count"] == 2

    # Turn 2: switch to book2 + extra_ref book1 in SAME thread
    r2 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "对比第1次课和第2次课的数据模型差异",
            "cli_agent": "manual",
            "subject": "数据库系统",
            "book_slug": slug2,
            "chapter_id": "ch01",
            "attach_active_context": True,
            "extra_refs": [{"book_slug": slug1, "chapter_id": "ch01"}],
        },
    )
    assert r2.status_code == 200, r2.text
    ev2 = _parse_sse(r2.text)
    tp2 = next(data for name, data in ev2 if name == "terminal_prompt")["prompt"]
    done2 = next(data for name, data in ev2 if name == "done")
    assert slug2 in tp2
    assert slug1 in tp2
    assert title2 in tp2
    assert title1 in tp2
    assert done2["thread"]["message_count"] == 4

    # Turn 3: explicit zero-course free chat with zero file attached
    r3 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "什么是数据独立性？",
            "cli_agent": "manual",
            "subject": "__general__",
            "attach_active_context": False,
        },
    )
    assert r3.status_code == 200, r3.text
    ev3 = _parse_sse(r3.text)
    tp3 = next(data for name, data in ev3 if name == "terminal_prompt")["prompt"]
    done3 = next(data for name, data in ev3 if name == "done")
    assert slug1 not in tp3
    assert slug2 not in tp3
    assert "## 当前课程知识库（可自由翻阅）" not in tp3
    assert "自由学习对话" in tp3
    assert done3["thread"]["message_count"] == 6


def test_thread_chat_detached_file_still_injects_full_course_catalog_for_autonomous_browsing(
    client: TestClient,
    isolated_env: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """With attach_active_context=False and subject='数据库系统', prompt still injects full naturally-ordered course catalog and autonomous browsing instructions (never '尚未挂载')."""
    import ai_learning.agents.drivers as drivers_mod

    _connect_mock_vault(client, fake_obsidian_vault)
    assert client.post("/api/subjects", json={"name": "数据库系统"}).status_code == 200

    # Upload 3 lectures out of order to verify natural Chinese ordering: 第1次课 < 第2次课 < 第10次课
    b10 = _upload_slide_book(
        client,
        isolated_env / "catalog_slides",
        "第10次课 第三章 SQL.pptx",
        title="第10次课 第三章 SQL",
        subject="数据库系统",
    )
    b1 = _upload_slide_book(
        client,
        isolated_env / "catalog_slides",
        "第1次课 第一章 绪论.pptx",
        title="第1次课 第一章 绪论",
        subject="数据库系统",
    )
    b2 = _upload_slide_book(
        client,
        isolated_env / "catalog_slides",
        "第2次课 第一章 绪论.pptx",
        title="第2次课 第一章 绪论",
        subject="数据库系统",
    )

    # Seed one generated note in Obsidian so catalog distinguishes [已生成] vs [未生成]
    note1_name = b1["chapters"][0]["note_filename"]
    save_r = client.put(
        f"/api/books/{b1['slug']}/notes/{note1_name}",
        json={"content": "# 第1次课 第一章 绪论\n\n三级模式与两级映像复习笔记。\n"},
    )
    assert save_r.status_code == 200, save_r.text

    expected_obs_dir = str((fake_obsidian_vault / "AI复习笔记" / "数据库系统").resolve())
    thread_id = client.post("/api/threads", json={"subject": "数据库系统"}).json()["thread"]["id"]

    def _assert_course_catalog_prompt(prompt_text: str) -> None:
        assert "## 当前课程知识库（可自由翻阅）" in prompt_text
        assert "## 当前画布聚焦文档" not in prompt_text
        assert "尚未挂载" not in prompt_text
        assert "未绑定任何课件" not in prompt_text
        assert "绝不要反问用户" in prompt_text
        assert "自主翻阅授权" in prompt_text
        assert expected_obs_dir in prompt_text
        assert "cs_engineering.md" in prompt_text

        # All 3 lectures & their chapters/ch01.md paths present in natural order
        for book in (b1, b2, b10):
            assert book["title"] in prompt_text
            assert f"data/books/{book['slug']}/chapters/ch01.md" in prompt_text
            assert f"data/books/{book['slug']}/pages/" in prompt_text
        idx1 = prompt_text.index(b1["slug"])
        idx2 = prompt_text.index(b2["slug"])
        idx10 = prompt_text.index(b10["slug"])
        assert idx1 < idx2 < idx10, "Course catalog must be naturally sorted (第1次课 < 第2次课 < 第10次课)"

        # Existing Obsidian note listed with [已生成], others [未生成]
        assert note1_name in prompt_text
        assert "[已生成]" in prompt_text
        assert "[未生成]" in prompt_text

    ref = {"book_slug": b1["slug"], "chapter_id": "ch01"}
    items, _ = _resolve_thread_extra_refs(
        [{**ref, "kind": "source"}, {"kind": "source", "book_slug": b1["slug"]},
         {**ref, "kind": "note"}],
        isolated_env / "data" / "books", isolated_env / "notes", load_config(),
    )
    assert len(items) == 2
    assert Path(items[0]["dump_path"]).is_file() and "note_path" not in items[0]
    assert Path(items[1]["note_path"]).name == note1_name and "dump_path" not in items[1]

    # Default course mode ignores the open book unless explicitly attached.
    manual_resp = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "帮我撰写第一章知识点总结",
            "cli_agent": "manual",
            "subject": "数据库系统",
            "book_slug": b1["slug"],
        },
    )
    assert manual_resp.status_code == 200, manual_resp.text
    manual_events = _parse_sse(manual_resp.text)
    manual_prompt = next(data for name, data in manual_events if name == "terminal_prompt")["prompt"]
    _assert_course_catalog_prompt(manual_prompt)

    # 2. Mocked CLI mode with attach_active_context=False & subject="" (inherits thread.subject="数据库系统")
    captured_prompt_file = isolated_env / "catalog_cli_prompt.txt"
    captured_add_dirs: list[list[Path]] = []

    fake_cli = isolated_env / "fake_catalog_cli.py"
    fake_cli.write_text(
        "\n".join(
            [
                "import json, pathlib, sys",
                "out_path = pathlib.Path(sys.argv[1])",
                "out_path.write_text(sys.stdin.read(), encoding='utf-8')",
                "reply = '已查阅第1次课与第2次课课件，第一章知识点总结如下。'",
                "print(json.dumps({'type': 'system', 'subtype': 'init', 'session_id': 'cat-sess-1'}), flush=True)",
                "print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': reply}}}), flush=True)",
                "print(json.dumps({'type': 'result', 'session_id': 'cat-sess-1', 'result': reply, 'is_error': False}), flush=True)",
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

    def _capture_cmd(cli_agent: str, **kwargs: Any) -> list[str]:
        captured_add_dirs.append(list(kwargs.get("add_dirs") or []))
        return [sys.executable, str(fake_cli), str(captured_prompt_file)]

    monkeypatch.setattr(drivers_mod, "build_cli_command", _capture_cmd)

    cli_resp = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "帮我撰写第一章知识点总结",
            "cli_agent": "claude",
            "subject": "",  # Must still preserve thread.subject="数据库系统"!
            "attach_active_context": False,
        },
    )
    assert cli_resp.status_code == 200, cli_resp.text
    cli_events = _parse_sse(cli_resp.text)
    assert "error" not in [name for name, _ in cli_events]

    cli_prompt = captured_prompt_file.read_text(encoding="utf-8")
    _assert_course_catalog_prompt(cli_prompt)

    # Confirm Obsidian vault root is included in add_dirs so CLI can read/write notes autonomously
    assert len(captured_add_dirs) == 1
    resolved_dirs = {p.resolve() for p in captured_add_dirs[0]}
    assert fake_obsidian_vault.resolve() in resolved_dirs


def test_thread_chat_mocked_cli_writes_and_creates_obsidian_notes_with_snapshot_and_moc_refresh(
    client: TestClient,
    isolated_env: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mocked CLI modifying an existing book note and creating a new note emits file_changed, creates pre-write snapshot, and refreshes MOC + Dashboard."""
    import ai_learning.agents.drivers as drivers_mod

    _connect_mock_vault(client, fake_obsidian_vault)
    assert client.post("/api/subjects", json={"name": "数据库系统"}).status_code == 200
    subject_dir = fake_obsidian_vault / "AI复习笔记" / "数据库系统"

    book1 = _upload_slide_book(
        client,
        isolated_env / "obsidian_slides",
        "第1次课-第一章-绪论.pptx",
        title="第1次课 第一章 绪论",
        subject="数据库系统",
    )
    slug1 = book1["slug"]
    note_filename = book1["chapters"][0]["note_filename"]

    # Seed an existing note in Obsidian so pre-write auto-snapshot captures the original version
    original_note = (
        "---\n"
        'title: "第1次课 第一章 绪论"\n'
        'subject: "数据库系统"\n'
        "source_kind: slides\n"
        "mastery: 复习中\n"
        "tags:\n"
        "  - AI复习笔记\n"
        "  - AI复习笔记/数据库系统\n"
        "---\n\n"
        "# 第1次课 第一章 绪论\n\n"
        "初版内容：数据库系统概述（待补充三级模式）。\n\n"
        "## 个人批注与错题补充\n"
        "<!-- user-notes:start -->\n"
        "- 手写批注：注意物理独立性与逻辑独立性的区别。\n"
        "<!-- user-notes:end -->\n"
    )
    put_resp = client.put(
        f"/api/books/{slug1}/notes/{note_filename}",
        json={"content": original_note},
    )
    assert put_resp.status_code == 200, put_resp.text
    active_note_path = subject_dir / note_filename
    assert active_note_path.is_file()

    # Fake CLI that:
    # - On Turn 1: modifies the existing book chapter note in Obsidian
    # - On Turn 2: creates a brand-new standalone note in the subject folder
    fake_cli = isolated_env / "fake_obsidian_writer_cli.py"
    fake_cli.write_text(
        "\n".join(
            [
                "import json, pathlib, sys",
                "mode = sys.argv[1]",
                "target_path = pathlib.Path(sys.argv[2])",
                "_prompt = sys.stdin.read()",
                "print(json.dumps({'type': 'system', 'subtype': 'init', 'session_id': 'obs-write-sess-7'}), flush=True)",
                "print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_start', 'content_block': {'type': 'tool_use', 'id': 'tu_w1', 'name': 'Write', 'input': {'file_path': str(target_path)}}}}), flush=True)",
                "if mode == 'update':",
                "    updated = (",
                "        '---\\n'",
                "        'title: \"第1次课 第一章 绪论\"\\n'",
                "        'subject: \"数据库系统\"\\n'",
                "        'source_kind: slides\\n'",
                "        'mastery: 复习中\\n'",
                "        'tags:\\n  - AI复习笔记\\n  - AI复习笔记/数据库系统\\n'",
                "        '---\\n\\n'",
                "        '# 第1次课 第一章 绪论\\n\\n'",
                "        '升级版内容：已补充外模式、模式、内模式与两级映像完整推导。\\n\\n'",
                "        '## 个人批注与错题补充\\n'",
                "        '<!-- user-notes:start -->\\n'",
                "        '- 手写批注：注意物理独立性与逻辑独立性的区别。\\n'",
                "        '<!-- user-notes:end -->\\n'",
                "    )",
                "    target_path.write_text(updated, encoding='utf-8')",
                "    reply = '已更新《第1次课 第一章 绪论》笔记并保留手写批注。'",
                "else:",
                "    created = (",
                "        '---\\n'",
                "        'title: \"三级模式与数据独立性专题\"\\n'",
                "        'subject: \"数据库系统\"\\n'",
                "        'source_kind: single_chapter\\n'",
                "        'mastery: 待复习\\n'",
                "        'tags:\\n  - AI复习笔记\\n  - AI复习笔记/数据库系统\\n'",
                "        '---\\n\\n'",
                "        '# 三级模式与数据独立性专题\\n\\n'",
                "        '外模式/模式映像保障逻辑独立性；模式/内模式映像保障物理独立性。\\n\\n'",
                "        '## 个人批注与错题补充\\n'",
                "        '<!-- user-notes:start -->\\n'",
                "        '<!-- user-notes:end -->\\n'",
                "    )",
                "    target_path.write_text(created, encoding='utf-8')",
                "    reply = '已新建《三级模式与数据独立性专题》笔记到 Obsidian 数据库系统目录。'",
                "print(json.dumps({'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': 'tu_w1', 'content': 'ok'}]}}), flush=True)",
                "print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': reply}}}), flush=True)",
                "print(json.dumps({'type': 'result', 'session_id': 'obs-write-sess-7', 'result': reply, 'is_error': False}), flush=True)",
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

    state = {"mode": "update", "target": active_note_path}
    monkeypatch.setattr(
        drivers_mod,
        "build_cli_command",
        lambda cli_agent, **kwargs: [
            sys.executable,
            str(fake_cli),
            str(state["mode"]),
            str(state["target"]),
        ],
    )

    thread_id = client.post("/api/threads", json={"subject": "数据库系统"}).json()["thread"]["id"]

    # ------------------------------------------------------------------
    # Turn 1: CLI modifies existing active note -> file_changed + pre-write snapshot + MOC refresh
    # ------------------------------------------------------------------
    resp1 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "帮我补充三级模式与两级映像的完整说明并写回当前笔记",
            "cli_agent": "claude",
            "subject": "数据库系统",
            "book_slug": slug1,
            "chapter_id": "ch01",
            "attach_active_context": True,
        },
    )
    assert resp1.status_code == 200, resp1.text
    events1 = _parse_sse(resp1.text)
    event_names1 = [name for name, _ in events1]
    assert "cli_meta" in event_names1
    assert "tool_event" in event_names1
    assert "file_changed" in event_names1
    assert "done" in event_names1
    assert "error" not in event_names1

    fc1 = [data for name, data in events1 if name == "file_changed"]
    assert len(fc1) == 1
    assert fc1[0]["filename"] == note_filename
    assert fc1[0]["subject"] == "数据库系统"
    assert fc1[0]["book_slug"] == slug1
    assert "升级版内容" in fc1[0]["content"]
    snapshot_id = fc1[0]["snapshot_id"]
    assert snapshot_id is not None and len(snapshot_id) > 0

    done1 = next(data for name, data in events1 if name == "done")
    assert done1["note_updated_on_disk"] is True
    assert done1["snapshot_id"] == snapshot_id
    assert note_filename in done1["changed_files"]
    assert done1["thread"]["message_count"] == 2

    # Pre-write snapshot persisted and can roll back to original pre-write content
    snaps_resp = client.get(f"/api/books/{slug1}/notes/{note_filename}/snapshots")
    assert snaps_resp.status_code == 200, snaps_resp.text
    snaps = snaps_resp.json()["snapshots"]
    assert any(s["snapshot_id"] == snapshot_id for s in snaps)

    # Verify Subject MOC & Dashboard exist and reference the note
    moc_path = subject_dir / "00-数据库系统-MOC.md"
    dash_path = fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md"
    assert moc_path.is_file()
    assert dash_path.is_file()
    assert Path(note_filename).stem in moc_path.read_text(encoding="utf-8")
    assert "数据库系统" in dash_path.read_text(encoding="utf-8")

    # Verify rollback actually restores pre-write content captured by snapshot
    rb_resp = client.post(
        f"/api/books/{slug1}/notes/{note_filename}/rollback",
        json={"snapshot_id": snapshot_id},
    )
    assert rb_resp.status_code == 200, rb_resp.text
    assert "初版内容：数据库系统概述" in rb_resp.json()["note"]["content"]

    # ------------------------------------------------------------------
    # Turn 2: SAME thread, CLI creates brand-new standalone note -> DirectoryChangeTracker + MOC refresh
    # ------------------------------------------------------------------
    new_note_path = subject_dir / "三级模式与数据独立性专题.md"
    state["mode"] = "create"
    state["target"] = new_note_path

    resp2 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "再帮我在数据库系统目录新建一篇《三级模式与数据独立性专题》笔记",
            "cli_agent": "claude",
            "subject": "数据库系统",
            "attach_active_context": False,
        },
    )
    assert resp2.status_code == 200, resp2.text
    events2 = _parse_sse(resp2.text)
    assert "error" not in [name for name, _ in events2]

    fc2 = [data for name, data in events2 if name == "file_changed"]
    assert len(fc2) == 1
    assert fc2[0]["filename"] == "三级模式与数据独立性专题.md"
    assert fc2[0]["subject"] == "数据库系统"
    assert "外模式/模式映像保障逻辑独立性" in fc2[0]["content"]

    done2 = next(data for name, data in events2 if name == "done")
    assert done2["note_updated_on_disk"] is True
    assert "三级模式与数据独立性专题.md" in done2["changed_files"]
    assert done2["thread"]["message_count"] == 4

    # Disk file exists and Subject MOC + Dashboard were automatically refreshed to link it
    assert new_note_path.is_file()
    assert "三级模式与数据独立性专题" in moc_path.read_text(encoding="utf-8")
    assert "三级模式与数据独立性专题" in dash_path.read_text(encoding="utf-8")

    # GET /api/subjects reflects the new standalone note
    subjects_list = client.get("/api/subjects").json()["subjects"]
    db_subject = next(s for s in subjects_list if s["name"] == "数据库系统")
    standalone_names = [n["filename"] for n in db_subject["standalone_notes"]]
    assert "三级模式与数据独立性专题.md" in standalone_names


def test_thread_chat_never_persists_blank_assistant_message_on_empty_agy_abort(
    isolated_env: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify `/api/threads/{id}/chat` emits `error` and persists zero blank assistant bubbles on empty abort."""
    import importlib

    from ai_learning.agents import drivers as drivers_mod
    from ai_learning.agents.transport import make_done_event

    web_app_mod = importlib.import_module("ai_learning.web.app")

    app = create_app()
    client = TestClient(app)

    # 1. End-to-end replay of real `agy` headless permission denial (exit 0, empty response, denied_actions)
    fake_agy = isolated_env / "fake_agy_denied.py"
    fake_agy.write_text(
        "\n".join(
            [
                "import json, sys",
                "_ = sys.stdin.read()",
                "print(json.dumps({'event': 'init', 'conversation_id': 'agy-denied-01', 'init': {'permission_mode': 'request-review'}}), flush=True)",
                "print(json.dumps({'event': 'step_update', 'step_update': {'conversation_id': 'agy-denied-01', 'step_index': 2, 'state': 'ACTIVE', 'step_type': 'tool', 'tool_name': 'run_command', 'tool_info': {'name': 'run_command', 'parameters': {'CommandLine': 'ls -la /tmp/obs'}}}}), flush=True)",
                "print(json.dumps({'event': 'step_update', 'step_update': {'conversation_id': 'agy-denied-01', 'step_index': 2, 'state': 'ERROR', 'step_type': 'tool', 'tool_name': 'run_command', 'tool_info': {'name': 'run_command', 'parameters': {'CommandLine': 'ls -la /tmp/obs'}, 'error': {'type': 'TOOL_ERROR', 'message': 'user denied permission to run command'}}}}), flush=True)",
                "print(json.dumps({'event': 'result', 'result': {'conversation_id': 'agy-denied-01', 'status': 'SUCCESS', 'response': '', 'denied_actions': [{'action': 'command', 'display_name': 'Bash'}]}}), flush=True)",
                "print('jetski: no output produced — command permission auto-denied', file=sys.stderr, flush=True)",
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    monkeypatch.setattr(
        drivers_mod.shutil,
        "which",
        lambda name: str(fake_agy) if name == "agy" else None,
    )
    monkeypatch.setattr(
        drivers_mod,
        "build_cli_command",
        lambda cli_agent, **kwargs: [sys.executable, str(fake_agy)],
    )

    thread_id = client.post("/api/threads", json={"subject": "数据库系统"}).json()["thread"]["id"]
    resp = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "帮我总结第一章知识点",
            "cli_agent": "agy",
            "subject": "数据库系统",
            "attach_active_context": False,
        },
    )
    assert resp.status_code == 200, resp.text
    events = _parse_sse(resp.text)
    event_names = [name for name, _ in events]
    assert "error" in event_names
    assert "done" not in event_names
    err_payload = next(data for name, data in events if name == "error")
    assert "Bash (command)" in err_payload["detail"]
    assert "user denied permission" in err_payload["detail"]

    # Thread JSON on disk must contain ONLY the user message — zero blank assistant messages!
    thread_data = client.get(f"/api/threads/{thread_id}").json()["thread"]
    assert len(thread_data["messages"]) == 1
    assert thread_data["messages"][0]["role"] == "user"
    assert not any(
        m["role"] == "assistant" and not (m.get("content") or "").strip()
        for m in thread_data["messages"]
    )
    assert "agy" not in thread_data.get("cli_sessions", {})

    # 2. Defense-in-depth route guard: even if runner yields blank `done`, route converts to `error` & doesn't persist
    async def _blank_done_runner(**kwargs: Any):
        yield make_done_event(text="", session_id="bad-sess", note_updated_on_disk=False)

    monkeypatch.setattr(web_app_mod, "stream_thread_cli_agent", _blank_done_runner)
    resp2 = client.post(
        f"/api/threads/{thread_id}/chat",
        json={
            "message": "再试一次",
            "cli_agent": "agy",
            "subject": "数据库系统",
            "attach_active_context": False,
        },
    )
    assert resp2.status_code == 200, resp2.text
    events2 = _parse_sse(resp2.text)
    assert "error" in [name for name, _ in events2]
    assert "done" not in [name for name, _ in events2]

    thread_data2 = client.get(f"/api/threads/{thread_id}").json()["thread"]
    assert all(m["role"] == "user" for m in thread_data2["messages"])
    assert len(thread_data2["messages"]) == 2
    assert "agy" not in thread_data2.get("cli_sessions", {})


def test_thread_chat_keeps_partial_answer_when_stopped_mid_stream(
    isolated_env: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Stopping a turn (CLI killed → error after some tokens) must keep the half answer, flagged `stopped`."""
    import importlib

    from ai_learning.agents import drivers as drivers_mod
    from ai_learning.agents.transport import make_error_event, make_token_event

    web_app_mod = importlib.import_module("ai_learning.web.app")
    client = TestClient(create_app())

    monkeypatch.setattr(drivers_mod.shutil, "which", lambda name: "/usr/bin/true" if name == "agy" else None)

    async def _killed_runner(**kwargs: Any):
        yield make_token_event("## 1. 数据库系统概述\n\n")
        yield make_token_event("数据库是长期存储在计算机内、有组织的")
        yield make_error_event("进程已被用户终止")

    monkeypatch.setattr(web_app_mod, "stream_thread_cli_agent", _killed_runner)

    thread_id = client.post("/api/threads", json={"subject": "数据库系统"}).json()["thread"]["id"]
    resp = client.post(
        f"/api/threads/{thread_id}/chat",
        json={"message": "总结第一章", "cli_agent": "agy", "subject": "数据库系统", "attach_active_context": False},
    )
    assert resp.status_code == 200, resp.text
    assert "done" not in [name for name, _ in _parse_sse(resp.text)]

    messages = client.get(f"/api/threads/{thread_id}").json()["thread"]["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant"]
    partial = messages[1]
    assert partial.get("stopped") is True
    assert partial["content"].startswith("## 1. 数据库系统概述")
    assert "有组织的" in partial["content"]
    assert partial.get("cli_agent") == "agy"

    # Nothing streamed → nothing persisted (no blank bubbles)
    async def _silent_runner(**kwargs: Any):
        yield make_error_event("进程已被用户终止")

    monkeypatch.setattr(web_app_mod, "stream_thread_cli_agent", _silent_runner)
    client.post(
        f"/api/threads/{thread_id}/chat",
        json={"message": "再来", "cli_agent": "agy", "subject": "数据库系统", "attach_active_context": False},
    )
    messages2 = client.get(f"/api/threads/{thread_id}").json()["thread"]["messages"]
    assert [m["role"] for m in messages2] == ["user", "assistant", "user"]


def test_thread_chat_deduplicates_duplicate_client_message_id(
    isolated_env: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify `/api/threads/{id}/chat` rejects duplicate `client_message_id` without re-spawning CLI or duplicating user messages."""
    from ai_learning.agents import drivers as drivers_mod
    from ai_learning.agents.transport import session_dispatch_gate

    app = create_app()
    client = TestClient(app)

    call_log = isolated_env / "cli_calls.log"
    fake_cli = isolated_env / "fake_dedup_cli.py"
    fake_cli.write_text(
        "\n".join(
            [
                "import json, pathlib, sys",
                "log_path = pathlib.Path(sys.argv[1])",
                "_ = sys.stdin.read()",
                "with log_path.open('a', encoding='utf-8') as fh:",
                "    fh.write('called\\n')",
                "reply = '第一章绪论核心是数据模型与三级模式两级映像。'",
                "print(json.dumps({'type': 'system', 'subtype': 'init', 'session_id': 'dedup-sess-1'}), flush=True)",
                "print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': reply}}}), flush=True)",
                "print(json.dumps({'type': 'result', 'session_id': 'dedup-sess-1', 'result': reply, 'is_error': False}), flush=True)",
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
        lambda cli_agent, **kwargs: [sys.executable, str(fake_cli), str(call_log)],
    )

    thread_id = client.post("/api/threads", json={"subject": "数据库系统"}).json()["thread"]["id"]
    gate_key = (f"thread:{thread_id}", "chat")
    session_dispatch_gate.clear(gate_key)

    try:
        # 1. First request with client_message_id succeeds and records message_id in recent window
        resp1 = client.post(
            f"/api/threads/{thread_id}/chat",
            json={
                "message": "帮我总结第一章绪论",
                "cli_agent": "claude",
                "subject": "数据库系统",
                "attach_active_context": False,
                "client_message_id": "msg_dedup_001",
            },
        )
        assert resp1.status_code == 200, resp1.text
        events1 = _parse_sse(resp1.text)
        assert "done" in [name for name, _ in events1]
        assert "error" not in [name for name, _ in events1]
        assert call_log.read_text(encoding="utf-8").splitlines() == ["called"]

        thread_after_1 = client.get(f"/api/threads/{thread_id}").json()["thread"]
        assert len(thread_after_1["messages"]) == 2
        assert [m["role"] for m in thread_after_1["messages"]] == ["user", "assistant"]

        # 2. Replaying the exact same client_message_id is short-circuited before persistence & CLI spawn
        resp_dup = client.post(
            f"/api/threads/{thread_id}/chat",
            json={
                "message": "帮我总结第一章绪论",
                "cli_agent": "claude",
                "subject": "数据库系统",
                "attach_active_context": False,
                "client_message_id": "msg_dedup_001",
            },
        )
        assert resp_dup.status_code == 200, resp_dup.text
        events_dup = _parse_sse(resp_dup.text)
        assert [name for name, _ in events_dup] == ["error"]
        dup_data = events_dup[0][1]
        assert dup_data["duplicate"] is True
        assert dup_data["client_message_id"] == "msg_dedup_001"
        assert "重复" in dup_data["detail"]

        # CLI was NOT invoked a second time, and user message was NOT duplicated on disk
        assert call_log.read_text(encoding="utf-8").splitlines() == ["called"]
        thread_after_dup = client.get(f"/api/threads/{thread_id}").json()["thread"]
        assert len(thread_after_dup["messages"]) == 2

        # 3. A fresh client_message_id (e.g. retry or next turn) runs normally
        resp2 = client.post(
            f"/api/threads/{thread_id}/chat",
            json={
                "message": "再补充下逻辑独立性和物理独立性",
                "cli_agent": "claude",
                "subject": "数据库系统",
                "attach_active_context": False,
                "client_message_id": "msg_dedup_002",
            },
        )
        assert resp2.status_code == 200, resp2.text
        events2 = _parse_sse(resp2.text)
        assert "done" in [name for name, _ in events2]
        assert "error" not in [name for name, _ in events2]
        assert len(call_log.read_text(encoding="utf-8").splitlines()) == 2
        thread_after_2 = client.get(f"/api/threads/{thread_id}").json()["thread"]
        assert len(thread_after_2["messages"]) == 4
    finally:
        session_dispatch_gate.clear(gate_key)



def test_thread_temporary_screenshot(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    import base64
    import importlib
    import io

    from PIL import Image

    from ai_learning.agents.transport import make_done_event

    web = importlib.import_module("ai_learning.web.app")
    monkeypatch.setattr(web, "resolve_effective_cli", lambda *_: "codex")
    monkeypatch.setattr(web.cli_drivers, "resolve_driver_model_info", lambda *_: ("", "", ""))
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), "red").save(buf, format="PNG")
    url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
    paths = []

    async def runner(**kwargs: Any):
        paths.extend(kwargs["screenshot_paths"])
        assert paths[0].read_bytes() == buf.getvalue()
        yield make_done_event(text="收到", session_id="test", note_updated_on_disk=False)

    monkeypatch.setattr(web, "stream_thread_cli_agent", runner)
    tid = client.post("/api/threads", json={}).json()["thread"]["id"]
    route = f"/api/threads/{tid}"
    for invalid in ["file:///test", "data:image/png;base64,Zm9v"]:
        resp = client.post(route + "/chat", json={"message": "", "screenshots": [invalid]})
        assert resp.status_code == 400
    assert not client.get(route).json()["thread"]["messages"]
    resp = client.post(route + "/chat", json={"message": "", "screenshots": [url]})
    assert "done" in [name for name, _ in _parse_sse(resp.text)], resp.text
    assert paths and not paths[0].parent.exists()
    saved = client.get(route).json()["thread"]
    assert saved["messages"][0]["screenshot_count"] == 1
    assert url not in str(saved) and str(paths[0]) not in str(saved)


def test_recall_retains_previous_turns_and_invalidates_sessions(client: TestClient, monkeypatch):
    import importlib

    from ai_learning.agents.transport import make_done_event

    web = importlib.import_module("ai_learning.web.app")
    monkeypatch.setattr(web.cli_drivers, "resolve_driver_model_info", lambda *_: ("", "", ""))
    calls = []

    async def runner(**kwargs):
        calls.append(kwargs)
        yield make_done_event(text="回复", session_id="old-session", note_updated_on_disk=False)

    monkeypatch.setattr(web, "stream_thread_cli_agent", runner)
    tid = client.post("/api/threads", json={}).json()["thread"]["id"]
    url = f"/api/threads/{tid}"

    def send(key):
        result = client.post(url + "/chat", json={
            "message": key, "client_message_id": key, "cli_agent": "codex",
        })
        assert "done" in [event for event, _ in _parse_sse(result.text)], result.text

    def recall(key, last):
        return client.post(url + "/recall", json={"message_id": key, "last_user_id": last})

    send("first")
    send("second")
    send("third")
    assert calls[-1]["session_id"] == "old-session"
    saved = client.get(url).json()["thread"]
    assert recall("second", "second").status_code == 409
    assert recall(saved["messages"][1]["id"], "third").status_code == 409
    assert client.get(url).json()["thread"] == saved
    restored = recall("second", "third").json()["thread"]
    assert restored["messages"] == saved["messages"][:2]
    assert restored["message_count"] == 2 and not restored["cli_sessions"]
    assert client.get(url).json()["thread"] == restored
    send("replacement")
    assert calls[-1]["session_id"] is None
    assert calls[-1]["history"] == restored["messages"]
    empty = recall(restored["messages"][0]["id"], "replacement").json()["thread"]
    assert empty["title"] == "新对话" and not empty["messages"]


def test_recall_during_generation_blocks_late_reply(client: TestClient, monkeypatch):
    import importlib

    from ai_learning.agents.transport import make_done_event

    web = importlib.import_module("ai_learning.web.app")
    monkeypatch.setattr(web.cli_drivers, "resolve_driver_model_info", lambda *_: ("", "", ""))
    tid = client.post("/api/threads", json={"title": "自定义"}).json()["thread"]["id"]
    url = f"/api/threads/{tid}"

    async def runner(**kwargs):
        directory = web._get_threads_dir(web.get_paths())
        thread = web.get_thread(directory, tid)
        web.recall_turn(thread, "msg_1", "msg_1")
        web.save_thread(directory, thread)
        yield make_done_event(text="晚到的回答", session_id="old-session", note_updated_on_disk=False)

    monkeypatch.setattr(web, "stream_thread_cli_agent", runner)
    resp = client.post(url + "/chat", json={
        "message": "问题", "client_message_id": "msg_1", "cli_agent": "codex",
    })
    assert resp.status_code == 200 and "晚到的回答" not in resp.text
    saved = client.get(url).json()["thread"]
    assert saved["title"] == "自定义" and not saved["messages"] and not saved["cli_sessions"]


@pytest.mark.parametrize("resumed", [False, True])
def test_followup_restores_options_after_long_table(resumed):
    from ai_learning.agents.drivers import build_thread_chat_prompt, build_thread_manual_prompt

    reply = "分组表\n" + "|课程|示例|\n" * 210 + "**A（推荐）**：生成专题笔记\n**B**：合并文件"
    history = [
        {"role": "user", "content": "整理课件"},
        {"role": "assistant", "content": reply, "tool_events": ["private-tool-log"]},
    ]
    for prompt in (
        build_thread_chat_prompt(user_message="A", history=history, resumed=resumed),
        build_thread_manual_prompt(user_message="A", history=history),
    ):
        assert "整理课件" in prompt and "A（推荐）" in prompt and "生成专题笔记" in prompt
        assert "private-tool-log" not in prompt
        assert prompt.index("合并文件") < prompt.index("## 用户问题 / 指令\nA")


def test_thread_recovery_bounds_and_lookup():
    from ai_learning.agents.drivers import _thread_history, build_thread_chat_prompt

    text = "开头" + "表" * 8000 + "\n- **A**：选择专题\n" + "长" * 23000 + "结尾"
    history = [{"role": "assistant", "content": text}] * 12
    recent, partial = _thread_history(history, "选 A")
    assert partial and sum(len(m["content"]) for m in recent) <= 24000
    assert all(s in recent[-1]["content"] for s in ("开头", "选择专题", "结尾"))
    prompt = build_thread_chat_prompt(user_message="A", thread_id="thr_example", history=history)
    assert "data/threads/thr_example.json" in prompt
    empty = build_thread_chat_prompt(user_message="A", thread_id="thr_example", history=[])
    assert "本对话近期记录" not in empty and "data/threads/" not in empty


def test_sse_keepalive_emits_heartbeats_without_cancelling_slow_stream() -> None:
    import asyncio
    from ai_learning.web.app import _with_sse_keepalive

    async def _slow_source():
        await asyncio.sleep(0.06)
        yield "event: token\ndata: {\"delta\":\"ok\"}\n\n"
        await asyncio.sleep(0.06)
        yield "event: done\ndata: {\"text\":\"ok\"}\n\n"

    async def _collect() -> list[str]:
        out: list[str] = []
        async for chunk in _with_sse_keepalive(_slow_source(), interval=0.02):
            out.append(chunk)
        return out

    chunks = asyncio.run(_collect())
    assert chunks[0] == ": connected\n\n"
    assert ": keepalive\n\n" in chunks
    assert any("event: token" in c for c in chunks)
    assert any("event: done" in c for c in chunks)
