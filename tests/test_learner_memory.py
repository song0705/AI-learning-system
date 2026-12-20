"""Tests for persistent cross-session learner memory, hard Probe->Teach state machine & side-chat."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ai_learning.learner_memory import (
    clear_subject_memory,
    delete_concept_record,
    format_memory_prompt_block,
    load_subject_memory,
    record_answer_to_memory,
    record_plan_to_memory,
    record_practice_conclude_to_memory,
    record_probe_summary_to_memory,
    resolve_review_item,
    serialize_subject_memory,
)
from ai_learning.learning_harness import (
    build_mode_prompt_overlay,
    build_side_chat_prompt,
    extract_latest_learn_conclude,
    extract_latest_probe_summary,
)
from ai_learning.web.app import create_app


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


def test_calibration_and_review_queue_lifecycle(tmp_path: Path) -> None:
    mem_dir = tmp_path / "memory"
    plan = {
        "goal": "掌握最短路径",
        "nodes": [
            {"id": "n1", "title": "Dijkstra 贪心条件", "status": "current"},
            {"id": "n2", "title": "Bellman-Ford 松弛", "status": "pending"},
        ],
    }

    # 1. High-confidence wrong -> misconception + priority 2 review queue
    mem = record_answer_to_memory(
        mem_dir,
        "算法设计与分析",
        answer={
            "kind": "check",
            "node_id": "n1",
            "question_text": "Dijkstra 能否直接处理负权边？",
            "correct": False,
            "confidence": 90,
            "thinking": "只要没有负权环就可以",
        },
        learning_plan=plan,
        thread_id="thr_1",
    )
    data = serialize_subject_memory(mem)
    assert data["stats"]["misconception_count"] == 1
    assert data["stats"]["pending_reviews_count"] == 1
    assert data["stats"]["high_priority_reviews_count"] == 1
    assert data["review_queue"][0]["concept"] == "Dijkstra 贪心条件"
    assert data["review_queue"][0]["priority"] == 2

    # 2. Prompt block reflects high-confidence misconception & review queue
    prompt_block = format_memory_prompt_block(mem, mode="practice")
    assert "Dijkstra 贪心条件" in prompt_block
    assert "高信心误解" in prompt_block
    assert "待复测错题" in prompt_block

    # 3. Low-confidence correct on n2 -> fragile
    mem = record_answer_to_memory(
        mem_dir,
        "算法设计与分析",
        answer={
            "kind": "check",
            "node_id": "n2",
            "question_text": "Bellman-Ford 最多需要几轮松弛？",
            "correct": True,
            "confidence": 50,
        },
        learning_plan=plan,
        thread_id="thr_1",
    )
    assert serialize_subject_memory(mem)["stats"]["fragile_count"] == 1

    # 4. High-confidence correct on n1 -> mastered + auto-resolves review item!
    mem = record_answer_to_memory(
        mem_dir,
        "算法设计与分析",
        answer={
            "kind": "check",
            "node_id": "n1",
            "question_text": "Dijkstra 负权边反例",
            "correct": True,
            "confidence": 90,
        },
        learning_plan=plan,
        thread_id="thr_2",
    )
    data = serialize_subject_memory(mem)
    assert data["stats"]["mastered_count"] == 1
    assert data["stats"]["pending_reviews_count"] == 0

    # 5. Practice conclude with high hints -> re-enqueued
    mem = record_practice_conclude_to_memory(
        mem_dir,
        "算法设计与分析",
        {
            "target": "最小生成树切分性质",
            "verdict": "partial",
            "error_type": "辨析混淆",
            "hints_used": 3,
            "takeaway": "注意横切边必须是跨集合的最小权边",
            "needs_retest": True,
        },
        thread_id="thr_2",
    )
    data = serialize_subject_memory(mem)
    assert data["stats"]["pending_reviews_count"] == 1
    rev_id = data["review_queue"][0]["id"]

    # Manual resolve & delete & clear
    mem = resolve_review_item(mem_dir, "算法设计与分析", rev_id)
    assert serialize_subject_memory(mem)["stats"]["pending_reviews_count"] == 0
    mem = delete_concept_record(mem_dir, "算法设计与分析", "最小生成树切分性质")
    assert all(c.title != "最小生成树切分性质" for c in mem.concepts.values())
    mem = clear_subject_memory(mem_dir, "算法设计与分析")
    assert serialize_subject_memory(mem)["stats"]["total_concepts"] == 0


def test_probe_summary_conclude_extraction_and_phase_gate(tmp_path: Path) -> None:
    md = """
诊断完成：
```probe-summary
goal: 掌握 BCNF 与 3NF 拆表判断
solid_ground:
  - 函数依赖与闭包计算
  - 候选码求解
gaps:
  - 区分主属性对非主属性的传递依赖
starting_point: 用一个含 3NF 但非 BCNF 的课程表实例对比
```
"""
    probe = extract_latest_probe_summary(md)
    assert probe is not None
    assert probe["goal"] == "掌握 BCNF 与 3NF 拆表判断"
    assert len(probe["solid_ground"]) == 2
    assert len(probe["gaps"]) == 1

    mem = record_probe_summary_to_memory(tmp_path / "mem", "数据库系统", probe, thread_id="thr_a")
    assert mem.latest_probe is not None
    assert "函数依赖与闭包计算" in [c.title for c in mem.concepts.values()]

    probing_overlay = build_mode_prompt_overlay("teach", teach_phase="probing")
    assert "摸底阶段（Probing" in probing_overlay
    assert "probe-summary" in probing_overlay

    teaching_overlay = build_mode_prompt_overlay(
        "teach", teach_phase="teaching", probe_summary=probe
    )
    assert "单步讲授阶段（Teaching" in teaching_overlay
    assert "BCNF 与 3NF" in teaching_overlay

    conclude_md = """
```learn-conclude
target: 3NF 无损连接分解
verdict: wrong
errorType: 执行失误
hintsUsed: 2
takeaway: 投影分解后忘检查候选码是否保留
needsRetest: true
```
"""
    conclude = extract_latest_learn_conclude(conclude_md)
    assert conclude is not None
    assert conclude["verdict"] == "wrong"
    assert conclude["error_type"] == "执行失误"
    assert conclude["hints_used"] == 2
    assert conclude["needs_retest"] is True

    side_prompt = build_side_chat_prompt("自然连接和等值连接区别？", subject="数据库系统")
    assert "旁路快问澄清助手" in side_prompt
    assert "数据库系统" in side_prompt


def test_memory_phase_and_side_chat_http_api(isolated_env: Path) -> None:
    client = TestClient(create_app())

    # Create teach thread -> defaults to probing
    r = client.post("/api/threads", json={"subject": "数据库系统", "mode": "teach"})
    assert r.status_code == 200
    tid = r.json()["thread"]["id"]
    assert r.json()["thread"]["teach_phase"] == "probing"

    # Toggle phase via PATCH
    r = client.patch(f"/api/threads/{tid}", json={"teach_phase": "teaching"})
    assert r.status_code == 200
    assert r.json()["thread"]["teach_phase"] == "teaching"

    # Submit wrong high-confidence answer -> automatically updates subject memory
    r = client.post(
        f"/api/threads/{tid}/answers",
        json={
            "question_key": "q1",
            "answer": {
                "kind": "check",
                "concept": "外连接 NULL 填充",
                "question_text": "LEFT JOIN 右表无匹配时如何填充？",
                "correct": False,
                "confidence": 90,
                "thinking": "以为会直接丢弃左表行",
            },
        },
    )
    assert r.status_code == 200
    assert r.json()["memory"]["stats"]["pending_reviews_count"] == 1

    # Fetch memory endpoint reflects persisted record across sessions
    r = client.get("/api/subjects/数据库系统/memory")
    assert r.status_code == 200
    mem = r.json()["memory"]
    assert mem["stats"]["misconception_count"] == 1
    rev_id = mem["review_queue"][0]["id"]

    # Resolve review item via API
    r = client.post(f"/api/subjects/数据库系统/memory/review/{rev_id}/resolve")
    assert r.status_code == 200
    assert r.json()["memory"]["stats"]["pending_reviews_count"] == 0

    # Side-chat in manual mode returns clean SSE error without crashing
    r = client.post(
        "/api/subjects/数据库系统/side-chat",
        json={"question": "什么叫候选码？", "cli_agent": "manual"},
    )
    assert r.status_code == 200
    assert "手动复制模式" in r.text
