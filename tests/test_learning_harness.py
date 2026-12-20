"""Unit and API tests for LearnHarness-inspired interactive Q&A modes."""

from __future__ import annotations

import json
import sys
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_learning.agents.transport import make_done_event
from ai_learning.learning_harness import (
    build_mode_prompt_overlay,
    extract_latest_learn_plan,
    format_plan_summary,
    is_valid_thread_mode,
    merge_plan_preserving_progress,
    normalize_thread_mode,
    update_plan_node_progress,
)
from ai_learning.notes.threads import get_thread, save_thread
from ai_learning.web.app import create_app


def _parse_sse(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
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


def test_mode_normalization_and_validation() -> None:
    assert normalize_thread_mode("teach") == "teach"
    assert normalize_thread_mode("PRACTICE") == "practice"
    assert normalize_thread_mode("unknown") == "chat"
    assert normalize_thread_mode(None) == "chat"
    assert is_valid_thread_mode("chat") is True
    assert is_valid_thread_mode("teach") is True
    assert is_valid_thread_mode("practice") is True
    assert is_valid_thread_mode("invalid") is False


def test_build_mode_prompt_overlay_variants() -> None:
    assert build_mode_prompt_overlay("chat") == ""

    plan = {
        "goal": "掌握关系代数选择与投影",
        "nodes": [
            {"id": "n1", "title": "关系模式", "status": "done"},
            {"id": "n2", "title": "选择运算", "status": "current"},
            {"id": "n3", "title": "投影去重", "status": "pending"},
        ],
        "edges": [{"from": "n1", "to": "n2"}, {"from": "n2", "to": "n3"}],
    }
    answers = [
        {
            "kind": "predict",
            "node_id": "n2",
            "question_text": "选择运算是否改变列数？",
            "correct": False,
            "confidence": 90,
            "thinking": "以为会顺带过滤空列",
        }
    ]
    teach = build_mode_prompt_overlay("teach", learning_plan=plan, recent_answers=answers)
    assert "摸底（Probe）" in teach
    assert "learn-plan" in teach
    assert "learn-question" in teach
    assert "高信心 + 做错" in teach
    assert "掌握关系代数选择与投影" in teach
    assert "信心 90%" in teach
    assert "以为会顺带过滤空列" in teach

    practice = build_mode_prompt_overlay("practice", recent_answers=answers)
    assert "R0–R5" in practice
    assert "learn-problem" in practice
    assert "discrimination" in practice
    assert "composition" in practice
    assert "第一处断点" in practice
    assert "信心 90%" in practice


def test_extract_merge_and_update_learn_plan() -> None:
    markdown = """
先给你第一版：
```learn-plan
goal: "初版目标"
nodes:
  - { id: n1, title: "节点一", status: done }
  - { id: n2, title: "节点二", status: pending }
edges:
  - [n1, n2]
```

再给你更新版（JSON 也支持）：
```learn-plan
{
  "goal": "新版目标",
  "nodes": [
    {"id": "n1", "title": "节点一", "status": "pending"},
    {"id": "n2", "title": "节点二", "status": "current"},
    {"id": "n3", "title": "节点三", "status": "pending"}
  ],
  "edges": [["n1", "n2"], ["n2", "n3"], ["n2", "missing"], ["n1", "n1"]]
}
```
"""
    latest = extract_latest_learn_plan(markdown)
    assert latest is not None
    assert latest["goal"] == "新版目标"
    assert [n["id"] for n in latest["nodes"]] == ["n1", "n2", "n3"]
    assert latest["edges"] == [{"from": "n1", "to": "n2"}, {"from": "n2", "to": "n3"}]

    assert extract_latest_learn_plan("没有代码块") is None
    assert extract_latest_learn_plan("```learn-plan\n:bad: [yaml\n```") is None

    existing = {
        "goal": "旧版",
        "nodes": [
            {"id": "n1", "title": "节点一", "status": "done"},
            {"id": "n2", "title": "节点二", "status": "pending"},
        ],
        "edges": [],
    }
    merged = merge_plan_preserving_progress(existing, latest)
    assert merged["nodes"][0]["status"] == "done"
    assert merged["nodes"][1]["status"] == "current"
    assert merged["nodes"][2]["status"] == "pending"
    assert format_plan_summary(merged) == {"done": 1, "total": 3}

    # Wrong answer focuses n2 as current without dropping n1=done
    after_wrong = update_plan_node_progress(merged, "n2", correct=False)
    assert after_wrong is not None
    assert after_wrong["nodes"][0]["status"] == "done"
    assert after_wrong["nodes"][1]["status"] == "current"

    # Correct answer marks n2 done and advances n3 to current
    after_correct = update_plan_node_progress(after_wrong, "n2", correct=True)
    assert after_correct is not None
    assert after_correct["nodes"][1]["status"] == "done"
    assert after_correct["nodes"][2]["status"] == "current"
    assert format_plan_summary(after_correct) == {"done": 2, "total": 3}

    # dont_know on n3 keeps it current (not done)
    after_dk = update_plan_node_progress(after_correct, "n3", correct=None, dont_know=True)
    assert after_dk is not None
    assert after_dk["nodes"][2]["status"] == "current"


def test_thread_mode_answer_recall_and_plan_extraction_api(
    isolated_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured: dict[str, Any] = {}

    async def fake_stream_thread_cli_agent(**kwargs: Any) -> AsyncIterator[Any]:
        captured["mode"] = kwargs.get("mode")
        captured["learning_plan"] = kwargs.get("learning_plan")
        captured["recent_answers"] = kwargs.get("recent_answers")
        reply = (
            "我们按这条路线图推进：\n\n"
            "```learn-plan\n"
            'goal: "理解 B+ 树索引"\n'
            "nodes:\n"
            '  - { id: n1, title: "磁盘页与扇出", status: current }\n'
            '  - { id: n2, title: "叶子链表范围查询", status: pending }\n'
            "edges:\n"
            "  - [n1, n2]\n"
            "```\n"
        )
        yield make_done_event(
            text=reply,
            session_id="sess-1",
            note_updated_on_disk=False,
        )

    web_app_mod = sys.modules["ai_learning.web.app"]
    monkeypatch.setattr(web_app_mod, "resolve_effective_cli", lambda *_: "claude")
    monkeypatch.setattr(
        web_app_mod.cli_drivers, "resolve_driver_model_info", lambda *_: ("", "", "")
    )
    monkeypatch.setattr(web_app_mod, "stream_thread_cli_agent", fake_stream_thread_cli_agent)

    app = create_app()
    client = TestClient(app)

    # 1. Create thread with mode='teach'
    res = client.post("/api/threads", json={"title": "B+ 树教学", "subject": "数据库系统", "mode": "teach"})
    assert res.status_code == 200
    thread = res.json()["thread"]
    tid = thread["id"]
    assert thread["mode"] == "teach"
    assert thread["plan_summary"] is None

    # 2. Send a chat turn and verify mode forwarded + learn-plan extracted into done event
    chat_res = client.post(
        f"/api/threads/{tid}/chat",
        json={
            "message": "带我学 B+ 树",
            "cli_agent": "claude",
            "subject": "数据库系统",
            "client_message_id": "u1",
        },
    )
    assert chat_res.status_code == 200
    events = _parse_sse(chat_res.text)
    done_payload = dict(events)["done"]
    assert captured["mode"] == "teach"
    assert done_payload["learning_plan"]["goal"] == "理解 B+ 树索引"
    assert done_payload["thread"]["plan_summary"] == {"done": 0, "total": 2}
    assistant_id = done_payload["message"]["id"]

    # 3. Save an interactive answer linked to n1 -> advances plan_summary to 1/2
    ans_key = f"{assistant_id}:q:abc123"
    ans_res = client.post(
        f"/api/threads/{tid}/answers",
        json={
            "question_key": ans_key,
            "answer": {
                "kind": "check",
                "node_id": "n1",
                "question_text": "扇出越大树高如何变化？",
                "correct": True,
                "confidence": 90,
            },
        },
    )
    assert ans_res.status_code == 200
    saved = ans_res.json()["thread"]
    assert ans_key in saved["question_answers"]
    assert saved["plan_summary"] == {"done": 1, "total": 2}
    assert saved["learning_plan"]["nodes"][0]["status"] == "done"
    assert saved["learning_plan"]["nodes"][1]["status"] == "current"

    # 4. Switching mode clears cli_sessions while preserving messages & plan; invalid mode -> 422
    bad_res = client.patch(f"/api/threads/{tid}", json={"mode": "bogus"})
    assert bad_res.status_code == 422

    threads_dir = isolated_env / "data" / "threads"
    rec = get_thread(threads_dir, tid)
    assert rec.cli_sessions.get("claude") == "sess-1"

    patch_res = client.patch(f"/api/threads/{tid}", json={"mode": "practice"})
    assert patch_res.status_code == 200
    assert patch_res.json()["thread"]["mode"] == "practice"
    rec_after = get_thread(threads_dir, tid)
    assert rec_after.cli_sessions == {}
    assert len(rec_after.messages) == 2

    # 5. Recall turn prunes question_answers belonging to removed message IDs
    recall_res = client.post(
        f"/api/threads/{tid}/recall",
        json={"message_id": "u1", "last_user_id": "u1"},
    )
    assert recall_res.status_code == 200
    recalled = recall_res.json()["thread"]
    assert recalled["messages"] == []
    assert ans_key not in recalled["question_answers"]

    # Ensure unrelated save_thread round-trip works cleanly
    save_thread(threads_dir, get_thread(threads_dir, tid))
