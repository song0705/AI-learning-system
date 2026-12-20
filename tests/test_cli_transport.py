"""Unit tests for the Golutra-inspired multi-CLI transport, NDJSON parsers, ChangeTracker, and drivers."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

import pytest

from ai_learning.agents import drivers as drivers_mod
from ai_learning.agents.drivers import (
    build_cli_agent_prompt,
    build_cli_command,
    build_subject_chat_prompt,
    build_thread_chat_prompt,
    detect_available_clis,
    parse_agy_stream_line,
    parse_claude_stream_line,
    parse_codex_stream_line,
    parse_gemini_stream_line,
    resolve_effective_cli,
    stream_cli_agent,
    stream_subject_cli_agent,
    stream_thread_cli_agent,
)
from ai_learning.agents.transport import (
    DISPATCH_RECENT_LIMIT,
    ActiveProcessRegistry,
    ChangeTracker,
    SessionDispatchGate,
    run_cli_subprocess,
    strip_ansi,
)
from ai_learning.config import AppConfig


def test_strip_ansi_removes_csi_osc_and_preserves_utf8() -> None:
    raw = "\x1b[32m✓ 已完成\x1b[0m \x1b]8;;https://example.com\x07链接\x1b]8;;\x07 \x1b[1;34mΔx\x1b[m"
    assert strip_ansi(raw) == "✓ 已完成 链接 Δx"
    assert strip_ansi("plain 中文 text") == "plain 中文 text"


def test_parse_claude_stream_line_full_lifecycle() -> None:
    state: dict[str, Any] = {}

    # 1. System init with session_id
    evts = parse_claude_stream_line(
        json.dumps({"type": "system", "subtype": "init", "session_id": "claude-sess-001"}),
        state=state,
    )
    assert any(e.event == "cli_meta" and e.data["session_id"] == "claude-sess-001" for e in evts)
    assert any(e.event == "status" and e.data["phase"] == "thinking" for e in evts)

    # 2. message_start + tool_use block start + text_delta streaming
    assert parse_claude_stream_line(
        json.dumps({"type": "stream_event", "event": {"type": "message_start"}}),
        state=state,
    ) == []

    tool_start_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "stream_event",
                "event": {
                    "type": "content_block_start",
                    "content_block": {
                        "type": "tool_use",
                        "id": "toolu_1",
                        "name": "Read",
                        "input": {"file_path": "/tmp/ch01.md"},
                    },
                },
            }
        ),
        state=state,
    )
    assert any(
        e.event == "tool_event"
        and e.data["tool"] == "Read"
        and e.data["status"] == "running"
        and "ch01.md" in e.data["summary"]
        for e in tool_start_evts
    )

    # ANSI-wrapped delta line
    delta1 = parse_claude_stream_line(
        "\x1b[36m"
        + json.dumps(
            {
                "type": "stream_event",
                "event": {
                    "type": "content_block_delta",
                    "delta": {"type": "text_delta", "text": "已完成事务与并发控制"},
                },
            }
        )
        + "\x1b[0m",
        state=state,
    )
    assert len(delta1) == 1
    assert delta1[0].event == "token"
    assert delta1[0].data["delta"] == "已完成事务与并发控制"

    # 3. assistant message duplicates already-streamed text -> must NOT duplicate token!
    dup_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "assistant",
                "message": {
                    "content": [
                        {
                            "type": "tool_use",
                            "id": "toolu_1",
                            "name": "Read",
                            "input": {"file_path": "/tmp/ch01.md"},
                        },
                        {"type": "text", "text": "已完成事务与并发控制"},
                    ]
                },
            }
        ),
        state=state,
    )
    assert not any(e.event == "token" for e in dup_evts)

    # 4. user tool_result marks tool done
    done_tool_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "user",
                "message": {
                    "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "ok"}]
                },
            }
        ),
        state=state,
    )
    assert len(done_tool_evts) == 1
    assert done_tool_evts[0].event == "tool_event"
    assert done_tool_evts[0].data["status"] == "done"

    # 5. result does NOT re-emit already streamed text
    res_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "result",
                "session_id": "claude-sess-001",
                "result": "已完成事务与并发控制",
                "is_error": False,
            }
        ),
        state=state,
    )
    assert not any(e.event == "token" for e in res_evts)

    # 6. Fresh state fallback: result text IS emitted if nothing was streamed earlier
    fresh_state: dict[str, Any] = {}
    fallback_evts = parse_claude_stream_line(
        json.dumps({"type": "result", "session_id": "claude-sess-002", "result": "直接结果文本"}),
        state=fresh_state,
    )
    assert any(e.event == "cli_meta" and e.data["session_id"] == "claude-sess-002" for e in fallback_evts)
    assert any(e.event == "token" and e.data["delta"] == "直接结果文本" for e in fallback_evts)

    # 7. Error & non-JSON handling
    err_evts = parse_claude_stream_line(
        json.dumps({"type": "result", "is_error": True, "result": "API rate limit exceeded"})
    )
    assert len(err_evts) == 1
    assert err_evts[0].event == "error"
    assert "rate limit" in err_evts[0].data["detail"]
    assert parse_claude_stream_line("not valid json noise") == []


def test_parse_claude_stream_line_ignores_synthetic_model_and_emits_api_retry_status() -> None:
    state: dict[str, Any] = {}

    # 1. system init with real model sets model cleanly
    init_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "system",
                "subtype": "init",
                "session_id": "claude-sess-retry",
                "model": "claude-sonnet-4-5",
            }
        ),
        state=state,
    )
    assert any(
        e.event == "cli_meta"
        and e.data["session_id"] == "claude-sess-retry"
        and e.data["model"] == "claude-sonnet-4-5"
        for e in init_evts
    )

    # 2. system api_retry emits friendly thinking status with attempt/max_retries
    retry_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "system",
                "subtype": "api_retry",
                "attempt": 2,
                "max_retries": 10,
                "error": "rate_limit",
            }
        ),
        state=state,
    )
    assert len(retry_evts) == 1
    assert retry_evts[0].event == "status"
    assert retry_evts[0].data["phase"] == "thinking"
    assert "2/10" in retry_evts[0].data["label"]
    assert "重试" in retry_evts[0].data["label"]

    # 3. "<synthetic>" model on error/assistant/result messages must be ignored
    syn_assistant_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "assistant",
                "message": {
                    "model": "<synthetic>",
                    "content": [{"type": "text", "text": "API rate limit reached"}],
                },
            }
        ),
        state=state,
    )
    assert not any(e.event == "cli_meta" for e in syn_assistant_evts)
    assert state["model"] == "claude-sonnet-4-5"

    # Fresh state receiving only "<synthetic>" across init/assistant/result never emits "<synthetic>"
    fresh_state: dict[str, Any] = {}
    fresh_init = parse_claude_stream_line(
        json.dumps(
            {
                "type": "system",
                "subtype": "init",
                "session_id": "claude-sess-syn",
                "model": "<synthetic>",
            }
        ),
        state=fresh_state,
    )
    meta_evts = [e for e in fresh_init if e.event == "cli_meta"]
    assert len(meta_evts) == 1
    assert meta_evts[0].data["model"] == ""
    assert "model" not in fresh_state

    fresh_err_msg = parse_claude_stream_line(
        json.dumps(
            {
                "type": "assistant",
                "model": "<synthetic>",
                "message": {"model": "<synthetic>", "content": []},
            }
        ),
        state=fresh_state,
    )
    assert not any(e.event == "cli_meta" for e in fresh_err_msg)
    assert "model" not in fresh_state

    fresh_res = parse_claude_stream_line(
        json.dumps(
            {
                "type": "result",
                "session_id": "claude-sess-syn",
                "is_error": False,
                "modelUsage": {"<synthetic>": {"inputTokens": 0}},
                "result": "",
            }
        ),
        state=fresh_state,
    )
    assert not any(e.event == "cli_meta" for e in fresh_res)
    assert "model" not in fresh_state


def test_parse_codex_stream_line_full_lifecycle() -> None:
    state: dict[str, Any] = {}

    # 1. thread.started -> session_id
    evts = parse_codex_stream_line(
        json.dumps({"type": "thread.started", "thread_id": "thr_abc123"}),
        state=state,
    )
    assert any(
        e.event == "cli_meta"
        and e.data["cli"] == "codex"
        and e.data["session_id"] == "thr_abc123"
        for e in evts
    )

    # 2. reasoning -> thinking status
    reason_evts = parse_codex_stream_line(
        json.dumps(
            {
                "type": "item.updated",
                "item": {"id": "rs_1", "type": "reasoning", "text": "正在整理 B+ 树与锁协议结构"},
            }
        ),
        state=state,
    )
    assert len(reason_evts) == 1
    assert reason_evts[0].event == "status"
    assert reason_evts[0].data["phase"] == "thinking"

    # 3. command_execution started -> completed
    cmd_start = parse_codex_stream_line(
        json.dumps(
            {
                "type": "item.started",
                "item": {
                    "id": "cmd_1",
                    "type": "command_execution",
                    "command": "uv run study chapter db-ch03-tx ch01",
                },
            }
        ),
        state=state,
    )
    assert any(
        e.event == "tool_event"
        and e.data["tool"] == "command_execution"
        and e.data["status"] == "running"
        for e in cmd_start
    )

    cmd_done = parse_codex_stream_line(
        json.dumps(
            {
                "type": "item.completed",
                "item": {
                    "id": "cmd_1",
                    "type": "command_execution",
                    "command": "uv run study chapter db-ch03-tx ch01",
                },
            }
        ),
        state=state,
    )
    assert any(e.event == "tool_event" and e.data["status"] == "done" for e in cmd_done)

    # 4. file_change tool event
    fc_evts = parse_codex_stream_line(
        json.dumps(
            {
                "type": "item.completed",
                "item": {
                    "id": "fc_1",
                    "type": "file_change",
                    "changes": [{"path": "/vault/AI复习笔记/数据库系统/第3章-事务与并发控制.md"}],
                },
            }
        ),
        state=state,
    )
    assert len(fc_evts) == 1
    assert fc_evts[0].event == "tool_event"
    assert "第3章-事务与并发控制.md" in fc_evts[0].data["summary"]

    # 5. agent_message incremental deduplication (partial -> full -> repeated completed)
    m1 = parse_codex_stream_line(
        json.dumps(
            {
                "type": "item.updated",
                "item": {"id": "msg_1", "type": "agent_message", "text": "已整理"},
            }
        ),
        state=state,
    )
    m2 = parse_codex_stream_line(
        json.dumps(
            {
                "type": "item.updated",
                "item": {"id": "msg_1", "type": "agent_message", "text": "已整理完整笔记！"},
            }
        ),
        state=state,
    )
    m3 = parse_codex_stream_line(
        json.dumps(
            {
                "type": "item.completed",
                "item": {"id": "msg_1", "type": "agent_message", "text": "已整理完整笔记！"},
            }
        ),
        state=state,
    )
    assert [e.data["delta"] for e in m1] == ["已整理"]
    assert [e.data["delta"] for e in m2] == ["完整笔记！"]
    assert m3 == []

    # 6. turn.failed -> error; non-JSON noise ignored
    fail_evts = parse_codex_stream_line(
        json.dumps({"type": "turn.failed", "error": {"message": "sandbox denied write"}})
    )
    assert len(fail_evts) == 1
    assert fail_evts[0].event == "error"
    assert "sandbox denied" in fail_evts[0].data["detail"]
    assert parse_codex_stream_line("WARNING: proceeding, even though...") == []


def test_parse_agy_and_gemini_stream_lines_with_ansi_and_fallback() -> None:
    state: dict[str, Any] = {}

    # 1. Conversation ID + delta
    evts = parse_agy_stream_line(
        json.dumps({"conversation_id": "agy-conv-99", "delta": "正在归纳 ACID 特性"}),
        state=state,
    )
    assert any(
        e.event == "cli_meta"
        and e.data["cli"] == "agy"
        and e.data["session_id"] == "agy-conv-99"
        for e in evts
    )
    assert any(e.event == "token" and e.data["delta"] == "正在归纳 ACID 特性" for e in evts)

    # 2. Tool call & tool result
    t_run = parse_agy_stream_line(
        json.dumps(
            {
                "type": "tool_use",
                "name": "write_file",
                "input": {"Path": "/vault/AI复习笔记/数据库系统/第3章-事务与并发控制.md"},
            }
        ),
        state=state,
    )
    assert any(e.event == "tool_event" and e.data["status"] == "running" for e in t_run)

    t_done = parse_agy_stream_line(
        json.dumps({"type": "tool_result", "name": "write_file", "status": "done"}),
        state=state,
    )
    assert any(e.event == "tool_event" and e.data["status"] == "done" for e in t_done)

    # 3. Error event
    err = parse_agy_stream_line(json.dumps({"type": "error", "error": "quota exceeded"}))
    assert len(err) == 1 and err[0].event == "error" and "quota" in err[0].data["detail"]

    # 4. ANSI-wrapped plain text fallback -> clean token
    plain = parse_agy_stream_line("\x1b[1;36m普通中文输出内容\x1b[0m\n", state=state)
    assert len(plain) == 1
    assert plain[0].event == "token"
    assert plain[0].data["delta"].strip() == "普通中文输出内容"

    # 5. Internal glog diagnostic line must be filtered out
    assert parse_agy_stream_line("I0410 10:22:01.123456 9981 main.cc:42] diagnostic log") == []

    # 6. Gemini parser basic init + assistant message + error
    g_state: dict[str, Any] = {}
    g_init = parse_gemini_stream_line(
        json.dumps({"type": "init", "session_id": "gem-001"}), state=g_state
    )
    assert any(e.event == "cli_meta" and e.data["session_id"] == "gem-001" for e in g_init)
    g_msg = parse_gemini_stream_line(
        json.dumps({"type": "message", "role": "assistant", "content": "Gemini 笔记片段"}),
        state=g_state,
    )
    assert len(g_msg) == 1 and g_msg[0].data["delta"] == "Gemini 笔记片段"
    g_err = parse_gemini_stream_line(json.dumps({"type": "error", "message": "auth required"}))
    assert len(g_err) == 1 and g_err[0].event == "error"


def test_parse_agy_real_stream_json_ndjson_full_capture() -> None:
    """Regression test against exact real NDJSON lines from `agy --output-format stream-json`."""
    conv_id = "07d12d54-f8d5-4437-8e1d-7d52988a5120"
    state: dict[str, Any] = {}

    # 1. init event -> cli_meta (with session_id & nested init.model) + thinking status, no tokens
    init_line = json.dumps(
        {
            "event": "init",
            "conversation_id": conv_id,
            "init": {
                "model": "gemini-4-neon-high",
                "cwd": "/workspace/ai-learning-system",
                "tools": ["view_file", "write_to_file", "run_command"],
                "permission_mode": "request-review",
            },
        },
        ensure_ascii=False,
    )
    init_evts = parse_agy_stream_line(init_line, state=state)
    assert any(
        e.event == "cli_meta"
        and e.data["cli"] == "agy"
        and e.data["session_id"] == conv_id
        and e.data["model"] == "gemini-4-neon-high"
        for e in init_evts
    )
    assert any(e.event == "status" and e.data["phase"] == "thinking" for e in init_evts)
    assert not any(e.event == "token" for e in init_evts)

    # 2. step_update user_input -> thinking status, NOT empty token, no duplicate cli_meta
    user_input_line = json.dumps(
        {
            "event": "step_update",
            "step_update": {
                "conversation_id": conv_id,
                "step_index": 0,
                "state": "DONE",
                "step_type": "user_input",
            },
        },
        ensure_ascii=False,
    )
    user_input_evts = parse_agy_stream_line(user_input_line, state=state)
    assert any(e.event == "status" and e.data["phase"] == "thinking" for e in user_input_evts)
    assert not any(e.event == "token" for e in user_input_evts)
    assert not any(e.event == "cli_meta" for e in user_input_evts)

    # 3. Multiple step_update agent_response text_delta chunks -> clean token stream
    delta_lines = [
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 1,
                    "state": "ACTIVE",
                    "step_type": "agent_response",
                    "text_delta": "你好",
                },
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 1,
                    "state": "DONE",
                    "step_type": "agent_response",
                    "text_delta": "，有什么可以帮你？\n",
                    "duration_seconds": 9.56,
                    "usage": {"input_tokens": 120, "output_tokens": 14},
                },
            },
            ensure_ascii=False,
        ),
    ]
    streamed_tokens: list[str] = []
    for raw_line in delta_lines:
        evts = parse_agy_stream_line(raw_line, state=state)
        assert not any(e.event == "error" for e in evts)
        for e in evts:
            if e.event == "token":
                streamed_tokens.append(e.data["delta"])
    assert streamed_tokens == ["你好", "，有什么可以帮你？\n"]
    assert "".join(streamed_tokens) == "你好，有什么可以帮你？\n"

    # Empty agent_response tick produces no empty token
    empty_agent_tick = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 1,
                    "state": "DONE",
                    "step_type": "agent_response",
                },
            }
        ),
        state=state,
    )
    assert not any(e.event == "token" for e in empty_agent_tick)

    # 4. Final result SUCCESS does NOT duplicate text when deltas already streamed
    result_line = json.dumps(
        {
            "event": "result",
            "result": {
                "conversation_id": conv_id,
                "status": "SUCCESS",
                "response": "你好，有什么可以帮你？\n",
                "duration_seconds": 9.59,
                "num_turns": 1,
                "usage": {"input_tokens": 120, "output_tokens": 14},
            },
        },
        ensure_ascii=False,
    )
    res_evts = parse_agy_stream_line(result_line, state=state)
    assert not any(e.event == "token" for e in res_evts)
    assert not any(e.event == "error" for e in res_evts)

    # 5. Final result SUCCESS DOES emit response as fallback when no deltas were streamed
    fresh_state: dict[str, Any] = {}
    fallback_evts = parse_agy_stream_line(result_line, state=fresh_state)
    assert any(
        e.event == "cli_meta" and e.data["session_id"] == conv_id for e in fallback_evts
    )
    token_evts = [e for e in fallback_evts if e.event == "token"]
    assert len(token_evts) == 1
    assert token_evts[0].data["delta"] == "你好，有什么可以帮你？\n"
    assert fresh_state.get("any_text_emitted") is True


def test_parse_agy_real_stream_json_error_and_tool_step_updates() -> None:
    """Verify error result, step error, thinking dedup, and tool step_update dedup in agy NDJSON."""
    conv_id = "conv-tool-err-01"
    state: dict[str, Any] = {"session_id": conv_id, "model": "gemini-4-neon-high"}

    # 1. Thinking step_update deduplicates repeated thinking_delta ticks on the same step_index
    t1 = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 1,
                    "state": "ACTIVE",
                    "step_type": "agent_response",
                    "thinking_delta": "先分析问题",
                },
            },
            ensure_ascii=False,
        ),
        state=state,
    )
    t2 = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 1,
                    "state": "ACTIVE",
                    "step_type": "agent_response",
                    "thinking_delta": "再给出结论",
                },
            },
            ensure_ascii=False,
        ),
        state=state,
    )
    assert len(t1) == 1 and t1[0].event == "status" and t1[0].data["phase"] == "thinking"
    assert t2 == []

    # 2. Tool step_update: ACTIVE -> duplicate ACTIVE (suppressed) -> DONE (preserves summary)
    tool_active_1 = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 2,
                    "state": "ACTIVE",
                    "step_type": "write_to_file",
                    "tool_input": {
                        "TargetFile": "/vault/AI复习笔记/数据库系统/第3章-事务与并发控制.md"
                    },
                },
            },
            ensure_ascii=False,
        ),
        state=state,
    )
    assert any(
        e.event == "tool_event"
        and e.data["tool"] == "write_to_file"
        and e.data["status"] == "running"
        and "第3章-事务与并发控制.md" in e.data["summary"]
        for e in tool_active_1
    )
    assert any(e.event == "status" and e.data["phase"] == "tool" for e in tool_active_1)

    tool_active_dup = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 2,
                    "state": "ACTIVE",
                    "step_type": "write_to_file",
                },
            }
        ),
        state=state,
    )
    assert tool_active_dup == []

    tool_done = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 2,
                    "state": "DONE",
                    "step_type": "write_to_file",
                },
            }
        ),
        state=state,
    )
    assert len(tool_done) == 1
    assert tool_done[0].event == "tool_event"
    assert tool_done[0].data["tool"] == "write_to_file"
    assert tool_done[0].data["status"] == "done"
    assert "第3章-事务与并发控制.md" in tool_done[0].data["summary"]

    # 3. Error result (status: ERROR, error: "...") -> emits error event
    err_res = parse_agy_stream_line(
        json.dumps(
            {
                "event": "result",
                "result": {
                    "conversation_id": conv_id,
                    "status": "ERROR",
                    "error": "upstream rate limit exceeded",
                },
            }
        ),
        state=state,
    )
    assert len(err_res) == 1
    assert err_res[0].event == "error"
    assert "upstream rate limit exceeded" in err_res[0].data["detail"]

    # 4. Intermediate tool step error is RECOVERABLE -> emits done tool_event, NOT fatal error
    step_err = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 3,
                    "state": "ERROR",
                    "step_type": "run_command",
                    "error": "permission denied",
                },
            }
        ),
        state=state,
    )
    assert len(step_err) == 1
    assert step_err[0].event == "tool_event"
    assert step_err[0].data["tool"] == "run_command"
    assert step_err[0].data["status"] == "done"
    assert "已重试/跳过" in step_err[0].data["summary"]

    # 5. Non-tool step_update error -> still emits error event
    non_tool_err = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 4,
                    "state": "ERROR",
                    "step_type": "agent_response",
                    "error": "model context overflow",
                },
            }
        ),
        state=state,
    )
    assert len(non_tool_err) == 1
    assert non_tool_err[0].event == "error"
    assert "model context overflow" in non_tool_err[0].data["detail"]


def test_parse_agy_tool_info_parameters_and_recoverable_tool_step_stream(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify agy tool_info.parameters extraction, recoverable tool errors, and fatal result errors."""
    conv_id = "conv-agy-recoverable-01"
    state: dict[str, Any] = {}

    # 1. Real captured tool_info.parameters payload -> summary includes exact filename ch01.md
    active_evts = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 2,
                    "state": "ACTIVE",
                    "step_type": "tool",
                    "tool_name": "read_file",
                    "tool_info": {
                        "name": "read_file",
                        "parameters": {"Path": "/a/b/ch01.md"},
                    },
                },
            },
            ensure_ascii=False,
        ),
        state=state,
    )
    assert any(
        e.event == "tool_event"
        and e.data["tool"] == "read_file"
        and e.data["status"] == "running"
        and "ch01.md" in e.data["summary"]
        for e in active_evts
    )
    assert any(
        e.event == "status"
        and e.data["phase"] == "tool"
        and "ch01.md" in e.data["label"]
        for e in active_evts
    )

    # Subsequent DONE preserves ch01.md summary even without repeating tool_info
    done_evts = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 2,
                    "state": "DONE",
                    "step_type": "tool",
                    "tool_name": "read_file",
                },
            },
            ensure_ascii=False,
        ),
        state=state,
    )
    assert len(done_evts) == 1
    assert done_evts[0].event == "tool_event"
    assert done_evts[0].data["status"] == "done"
    assert "ch01.md" in done_evts[0].data["summary"]

    # 2. Full stream_cli_agent run: recoverable tool step ERROR -> streams "整理完成" -> clean done
    project_root = tmp_path / "repo"
    project_root.mkdir()
    target_note = tmp_path / "vault" / "AI复习笔记" / "数据库系统" / "第1章.md"
    chapter_dump = project_root / "data" / "books" / "db-ch01" / "chapters" / "ch01.md"
    chapter_dump.parent.mkdir(parents=True, exist_ok=True)
    chapter_dump.write_text("# 第1章\n", encoding="utf-8")

    monkeypatch.setattr(drivers_mod.shutil, "which", lambda cmd: f"/usr/local/bin/{cmd}")

    recoverable_lines = [
        json.dumps(
            {
                "event": "init",
                "conversation_id": conv_id,
                "init": {"model": "gemini-4-neon-high"},
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 1,
                    "state": "ACTIVE",
                    "step_type": "tool",
                    "tool_name": "read_file",
                    "tool_info": {
                        "name": "read_file",
                        "parameters": {"Path": "/a/b/ch01.md"},
                    },
                },
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 1,
                    "state": "ERROR",
                    "step_type": "tool",
                    "tool_name": "read_file",
                    "error": "file not found",
                },
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 2,
                    "state": "DONE",
                    "step_type": "agent_response",
                    "text_delta": "整理完成",
                },
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "event": "result",
                "result": {
                    "conversation_id": conv_id,
                    "status": "SUCCESS",
                    "response": "整理完成",
                },
            },
            ensure_ascii=False,
        ),
    ]

    async def _run_stream(lines: list[str], exit_code: int = 0) -> list[Any]:
        async def _fake_run_cli_subprocess(*args: Any, **kwargs: Any):
            for raw in lines:
                yield ("stdout", raw + "\n")
            yield ("exit", exit_code)

        monkeypatch.setattr(drivers_mod, "run_cli_subprocess", _fake_run_cli_subprocess)
        collected = []
        async for evt in stream_cli_agent(
            cli_agent="agy",
            project_root=project_root,
            target_note_path=target_note,
            source_kind="slides",
            book_slug="db-ch01",
            book_title="第1章 概述",
            subject="数据库系统",
            course="",
            template_profile="cs_engineering",
            chapter_id="ch01",
            chapter_title="第1章 概述",
            chapter_pages="P1–P10",
            chapter_dump_path=chapter_dump,
            page_image_paths=[],
            instruction="帮我撰写第一章知识点总结",
            registry=ActiveProcessRegistry(),
            custom_prompt="测试指令",
        ):
            collected.append(evt)
        return collected

    rec_events = asyncio.run(_run_stream(recoverable_lines, exit_code=0))
    assert not any(e.event == "error" for e in rec_events)
    assert any(
        e.event == "tool_event"
        and e.data["tool"] == "read_file"
        and e.data["status"] == "done"
        and "ch01.md" in e.data["summary"]
        and "已重试/跳过" in e.data["summary"]
        for e in rec_events
    )
    streamed_text = "".join(e.data["delta"] for e in rec_events if e.event == "token")
    assert streamed_text == "整理完成"
    done_list = [e for e in rec_events if e.event == "done"]
    assert len(done_list) == 1
    assert done_list[0].data["text"] == "整理完成"

    # 3. Fatal result.status == "ERROR" still emits fatal error event and does NOT emit done
    fatal_lines = [
        json.dumps(
            {
                "event": "init",
                "conversation_id": conv_id,
                "init": {"model": "gemini-4-neon-high"},
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 1,
                    "state": "ACTIVE",
                    "step_type": "agent_response",
                    "text_delta": "半截输出",
                },
            },
            ensure_ascii=False,
        ),
        json.dumps(
            {
                "event": "result",
                "result": {
                    "conversation_id": conv_id,
                    "status": "ERROR",
                    "error": "upstream rate limit exceeded",
                },
            },
            ensure_ascii=False,
        ),
    ]
    fatal_events = asyncio.run(_run_stream(fatal_lines, exit_code=0))
    err_list = [e for e in fatal_events if e.event == "error"]
    assert len(err_list) == 1
    assert "upstream rate limit exceeded" in err_list[0].data["detail"]
    assert not any(e.event == "done" for e in fatal_events)


def test_build_cli_command_deduplicates_nested_add_dirs(tmp_path: Path) -> None:
    """Verify nested add_dirs keep only top-most unique roots regardless of input order."""
    proj_root = tmp_path / "repo"
    proj_root.mkdir()
    proj_sub = proj_root / "data"
    proj_sub.mkdir()

    vault = tmp_path / "vault"
    vault_sub = vault / "AI复习笔记" / "数据库系统"
    vault_sub.mkdir(parents=True)

    sibling = tmp_path / "external_refs"
    sibling.mkdir()

    def _extract_add_dirs(cmd: list[str]) -> list[str]:
        return [cmd[i + 1] for i, token in enumerate(cmd) if token == "--add-dir" and i + 1 < len(cmd)]

    expected_vault = str(vault.resolve())
    expected_sibling = str(sibling.resolve())

    for cli in ("claude", "codex", "agy"):
        # Child before parent -> emits only parent
        cmd_child_first = build_cli_command(
            cli,
            project_root=proj_root,
            add_dirs=[vault_sub, vault],
        )
        assert _extract_add_dirs(cmd_child_first) == [expected_vault]

        # Parent before child -> emits only parent
        cmd_parent_first = build_cli_command(
            cli,
            project_root=proj_root,
            add_dirs=[vault, vault_sub],
        )
        assert _extract_add_dirs(cmd_parent_first) == [expected_vault]

        # Mix with sibling & project subdir -> keeps unique top roots outside project_root
        cmd_mixed = build_cli_command(
            cli,
            project_root=proj_root,
            add_dirs=[vault_sub, proj_sub, vault, sibling, sibling / "notes"],
        )
        assert _extract_add_dirs(cmd_mixed) == [expected_vault, expected_sibling]


def test_change_tracker_detects_create_modify_untouched_and_delete(tmp_path: Path) -> None:
    note_file = tmp_path / "第3章-事务与并发控制.md"
    tracker = ChangeTracker(note_file)

    # Initially missing and untouched
    assert tracker.initial_state.exists is False
    assert tracker.check() == (False, None)
    assert tracker.has_changed_since_start() is False

    # Created on disk
    note_file.write_text("# v1 笔记内容\n", encoding="utf-8")
    changed, content = tracker.check()
    assert changed is True
    assert content == "# v1 笔记内容\n"
    assert tracker.has_changed_since_start() is True

    # Untouched after baseline updated
    assert tracker.check() == (False, None)

    # Rewriting exact same bytes does NOT trigger false positive
    note_file.write_text("# v1 笔记内容\n", encoding="utf-8")
    assert tracker.check() == (False, None)

    # Real content update triggers change
    note_file.write_text("# v2 更新后的笔记内容\n", encoding="utf-8")
    changed2, content2 = tracker.check()
    assert changed2 is True
    assert content2 == "# v2 更新后的笔记内容\n"

    # Deletion detected cleanly
    note_file.unlink()
    changed3, content3 = tracker.check()
    assert changed3 is True
    assert content3 is None
    assert tracker.has_changed_since_start() is False


def test_detect_available_clis_and_command_prompt_builders(tmp_path: Path) -> None:
    cfg_no_llm = AppConfig()
    drivers = detect_available_clis(cfg_no_llm)
    by_id = {d["id"]: d for d in drivers}

    for expected_id in ("claude", "codex", "agy", "gemini", "llm_api", "manual"):
        assert expected_id in by_id
        entry = by_id[expected_id]
        for key in ("id", "name", "command", "installed", "version_hint", "supports_resume", "description"):
            assert key in entry

    assert by_id["manual"]["installed"] is True
    assert by_id["llm_api"]["installed"] is False

    cfg_with_llm = AppConfig(llm_base_url="http://localhost:11434/v1", llm_model="qwen2.5")
    drivers_llm = {d["id"]: d for d in detect_available_clis(cfg_with_llm)}
    assert drivers_llm["llm_api"]["installed"] is True
    assert drivers_llm["llm_api"]["version_hint"] == "qwen2.5"

    # Explicit overrides & legacy mode mapping
    assert resolve_effective_cli("manual", cfg_with_llm) == "manual"
    assert resolve_effective_cli("claude", cfg_no_llm) == "claude"
    assert resolve_effective_cli("", cfg_no_llm, legacy_mode="terminal") == "manual"
    assert resolve_effective_cli("", cfg_with_llm, legacy_mode="llm") == "llm_api"

    # Command builders include vault add_dirs and resume flags cleanly
    vault_dir = tmp_path / "Vault"
    vault_dir.mkdir()
    proj_root = tmp_path / "repo"
    proj_root.mkdir()

    claude_cmd = build_cli_command("claude", project_root=proj_root, add_dirs=[vault_dir], session_id="s1")
    assert "--output-format" in claude_cmd and "stream-json" in claude_cmd
    assert "--add-dir" in claude_cmd and str(vault_dir.resolve()) in claude_cmd
    assert "--resume" in claude_cmd and "s1" in claude_cmd

    codex_new = build_cli_command("codex", project_root=proj_root, add_dirs=[vault_dir])
    assert codex_new[:3] == ["codex", "exec", "--json"]
    assert "--add-dir" in codex_new and codex_new[-1] == "-"

    codex_resume = build_cli_command("codex", project_root=proj_root, session_id="thr_1")
    assert codex_resume[:3] == ["codex", "exec", "resume"]
    assert "thr_1" in codex_resume

    agy_cmd = build_cli_command("agy", project_root=proj_root, add_dirs=[vault_dir], session_id="conv_1")
    assert "--output-format" in agy_cmd and "--conversation" in agy_cmd and "conv_1" in agy_cmd

    # Adaptive slides prompt mentions anti-chronological fusion & exact Obsidian path
    note_target = vault_dir / "AI复习笔记" / "数据库系统" / "第3章-事务与并发控制.md"
    prompt = build_cli_agent_prompt(
        target_note_path=note_target,
        source_kind="slides",
        book_slug="db-ch03",
        book_title="第3章 事务与并发控制",
        subject="数据库系统",
        course="",
        template_profile="cs_engineering",
        chapter_id="ch01",
        chapter_title="第3章 事务与并发控制",
        chapter_pages="P1–P2",
        chapter_dump_path=proj_root / "data" / "books" / "db-ch03" / "chapters" / "ch01.md",
        page_image_paths=[],
        instruction="融合本节 PPT 生成复习笔记",
    )
    assert "严禁按页流水账" in prompt
    assert str(note_target) in prompt
    assert "adaptive-modes.md" in prompt


def test_run_cli_subprocess_stdin_and_cancel_registry() -> None:
    """Verify async subprocess runner delivers stdin cleanly and ActiveProcessRegistry cancels without zombies."""

    async def _exercise() -> None:
        registry = ActiveProcessRegistry()

        # 1. Echo stdin through python subprocess
        stdout_lines: list[str] = []
        stderr_lines: list[str] = []
        exit_code = None
        async for kind, payload in run_cli_subprocess(
            [
                sys.executable,
                "-c",
                "import sys; data = sys.stdin.read(); print('OUT:' + data.strip()); print('ERR:ok', file=sys.stderr)",
            ],
            prompt_stdin="你好 Obsidian 复习系统\n",
            registry=registry,
            registry_key=("demo-book", "ch01"),
        ):
            if kind == "stdout":
                stdout_lines.append(payload.strip())
            elif kind == "stderr":
                stderr_lines.append(payload.strip())
            elif kind == "exit":
                exit_code = payload

        assert exit_code == 0
        assert stdout_lines == ["OUT:你好 Obsidian 复习系统"]
        assert stderr_lines == ["ERR:ok"]
        assert registry.active_count() == 0

        # 2. Cancel a long-running subprocess cleanly
        started = asyncio.Event()

        async def _run_sleeper() -> int | None:
            code = None
            async for kind, payload in run_cli_subprocess(
                [sys.executable, "-c", "import time, sys; print('READY', flush=True); time.sleep(30)"],
                registry=registry,
                registry_key=("demo-book", "ch02"),
            ):
                if kind == "stdout" and "READY" in payload:
                    started.set()
                elif kind == "exit":
                    code = payload
            return code

        task = asyncio.create_task(_run_sleeper())
        await asyncio.wait_for(started.wait(), timeout=5.0)
        assert registry.is_running("demo-book", "ch02") is True

        cancelled = await registry.cancel("demo-book", "ch02", grace_seconds=1.0)
        assert cancelled is True
        await asyncio.wait_for(task, timeout=5.0)
        assert registry.was_cancelled("demo-book", "ch02") is True
        assert registry.active_count() == 0

    asyncio.run(_exercise())


def test_build_cli_command_agy_headless_flags_and_prompt_tool_preference(tmp_path: Path) -> None:
    """Verify `agy` uses headless-safe auto/skip-permissions flags and prompts prefer direct file tools."""
    proj_root = tmp_path / "repo"
    proj_root.mkdir()
    vault_dir = tmp_path / "Vault"
    vault_dir.mkdir()
    subject_dir = vault_dir / "AI复习笔记" / "数据库系统"
    subject_dir.mkdir(parents=True)

    agy_cmd = build_cli_command(
        "agy",
        project_root=proj_root,
        add_dirs=[subject_dir, vault_dir],
        session_id="conv_headless_1",
        model="gemini-4-neon-high",
    )
    assert "--mode" in agy_cmd
    assert agy_cmd[agy_cmd.index("--mode") + 1] == "auto"
    assert "--dangerously-skip-permissions" in agy_cmd
    assert "accept-edits" not in agy_cmd
    assert agy_cmd[agy_cmd.index("--add-dir") + 1] == str(vault_dir.resolve())
    assert agy_cmd[agy_cmd.index("--conversation") + 1] == "conv_headless_1"

    cli_prompt = build_cli_agent_prompt(
        target_note_path=subject_dir / "第1章.md",
        source_kind="slides",
        book_slug="db-ch01",
        book_title="第1章 概述",
        subject="数据库系统",
        course="",
        template_profile="cs_engineering",
        chapter_id="ch01",
        chapter_title="第1章 概述",
        chapter_pages="P1–P10",
        chapter_dump_path=proj_root / "data" / "books" / "db-ch01" / "chapters" / "ch01.md",
        page_image_paths=[],
        instruction="撰写第一章知识点总结",
    )
    assert "read_file" in cli_prompt and "write_file" in cli_prompt

    subj_prompt = build_subject_chat_prompt(
        subject="数据库系统",
        template_profile="cs_engineering",
        instruction="新建专题笔记",
        subject_dir=subject_dir,
        existing_notes=["第1章.md"],
    )
    assert "read_file" in subj_prompt and "write_file" in subj_prompt

    thread_prompt = build_thread_chat_prompt(
        user_message="帮我总结第一章知识点",
        subject="数据库系统",
        template_profile="cs_engineering",
        subject_dir=subject_dir,
        existing_notes=["第1章.md"],
        course_catalog={
            "subject": "数据库系统",
            "template_profile": "cs_engineering",
            "obsidian_subject_dir": str(subject_dir),
            "existing_notes": [{"filename": "第1章.md", "path": str(subject_dir / "第1章.md")}],
            "materials": [],
        },
    )
    assert "read_file" in thread_prompt and "write_file" in thread_prompt


def test_parse_agy_real_probe_denied_command_and_abort_states() -> None:
    """Replay real empirical `agy` headless permission denial NDJSON and check abort status handling."""
    conv_id = "5a86e049-5ffe-4c60-b129-00f2be79555f"
    state: dict[str, Any] = {}

    # Real captured init + run_command ACTIVE + ERROR (tool_info.error) + SUCCESS result with denied_actions
    parse_agy_stream_line(
        json.dumps(
            {
                "event": "init",
                "conversation_id": conv_id,
                "init": {
                    "cwd": "/workspace/ai-learning-system",
                    "permission_mode": "request-review",
                },
            }
        ),
        state=state,
    )
    parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 2,
                    "state": "ACTIVE",
                    "step_type": "tool",
                    "tool_name": "run_command",
                    "tool_info": {
                        "name": "run_command",
                        "parameters": {"CommandLine": "ls -la /tmp/agy_probe"},
                    },
                },
            }
        ),
        state=state,
    )
    err_step_evts = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": conv_id,
                    "step_index": 2,
                    "state": "ERROR",
                    "step_type": "tool",
                    "tool_name": "run_command",
                    "tool_info": {
                        "name": "run_command",
                        "parameters": {"CommandLine": "ls -la /tmp/agy_probe"},
                        "error": {
                            "type": "TOOL_ERROR",
                            "message": (
                                'permission check failed for unsandboxed "ls -la /tmp/agy_probe": '
                                "user denied permission to run command:\n"
                                "ls -la /tmp/agy_probe\n"
                                "Do not attempt to circumvent this denial by rephrasing."
                            ),
                        },
                    },
                },
            }
        ),
        state=state,
    )
    assert len(err_step_evts) == 1
    assert err_step_evts[0].event == "tool_event"
    assert "已重试/跳过" in err_step_evts[0].data["summary"]
    assert "last_tool_error" in state
    assert "run_command" in state["last_tool_error"]
    assert "permission check failed" in state["last_tool_error"]
    assert "Do not attempt to circumvent" not in state["last_tool_error"]

    # Result event with status=SUCCESS, response="", denied_actions=[Bash/command] -> emits error event
    res_evts = parse_agy_stream_line(
        json.dumps(
            {
                "event": "result",
                "result": {
                    "conversation_id": conv_id,
                    "status": "SUCCESS",
                    "response": "",
                    "denied_actions": [{"action": "command", "display_name": "Bash"}],
                },
            }
        ),
        state=state,
    )
    assert len(res_evts) == 1
    assert res_evts[0].event == "error"
    assert "Bash (command)" in res_evts[0].data["detail"]
    assert "permission check failed" in res_evts[0].data["detail"]

    # Additional abort/status shapes: WAITING_FOR_USER, CANCELED (1-L), PERMISSION_DENIED
    wait_state: dict[str, Any] = {}
    wait_evts = parse_agy_stream_line(
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": "conv-wait",
                    "step_index": 1,
                    "state": "WAITING_FOR_USER",
                    "step_type": "tool",
                    "tool_name": "run_command",
                    "tool_info": {"name": "run_command", "parameters": {"CommandLine": "ls"}},
                },
            }
        ),
        state=wait_state,
    )
    assert any(e.event == "status" for e in wait_evts)
    assert "WAITING_FOR_USER" in wait_state["last_tool_error"] or "等待交互确认" in wait_state["last_tool_error"]

    canceled_state: dict[str, Any] = {}
    canceled_evts = parse_agy_stream_line(
        json.dumps(
            {
                "event": "result",
                "result": {
                    "conversation_id": "conv-cancel",
                    "status": "CANCELED",
                },
            }
        ),
        state=canceled_state,
    )
    canceled_errs = [e for e in canceled_evts if e.event == "error"]
    assert len(canceled_errs) == 1
    assert canceled_state["result_failed"] is True
    assert "取消" in canceled_errs[0].data["detail"]

    perm_state: dict[str, Any] = {}
    perm_evts = parse_agy_stream_line(
        json.dumps(
            {
                "event": "result",
                "result": {
                    "conversation_id": "conv-perm",
                    "status": "PERMISSION_DENIED",
                },
            }
        ),
        state=perm_state,
    )
    perm_errs = [e for e in perm_evts if e.event == "error"]
    assert len(perm_errs) == 1
    assert perm_state["result_failed"] is True
    assert "权限" in perm_errs[0].data["detail"]


def test_stream_runners_never_emit_silent_empty_done(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify stream_cli_agent, stream_subject_cli_agent, and stream_thread_cli_agent handle empty exits safely."""
    project_root = tmp_path / "repo"
    project_root.mkdir()
    subject_dir = tmp_path / "vault" / "AI复习笔记" / "数据库系统"
    subject_dir.mkdir(parents=True)
    target_note = subject_dir / "第1章.md"
    chapter_dump = project_root / "data" / "books" / "db-ch01" / "chapters" / "ch01.md"
    chapter_dump.parent.mkdir(parents=True, exist_ok=True)
    chapter_dump.write_text("# 第1章\n", encoding="utf-8")

    monkeypatch.setattr(drivers_mod.shutil, "which", lambda cmd: f"/usr/local/bin/{cmd}")

    async def _collect_all_runners(
        stdout_lines: list[str],
        stderr_lines: list[str] | None = None,
        exit_code: int = 0,
        write_note_during_run: bool = False,
    ) -> dict[str, list[Any]]:
        results: dict[str, list[Any]] = {}
        for runner_name in ("cli", "subject", "thread"):
            # Reset note file cleanly for each runner
            if target_note.exists():
                target_note.unlink()
            for existing_md in subject_dir.glob("*.md"):
                existing_md.unlink()

            async def _fake_subprocess(*args: Any, **kwargs: Any):
                for ln in stdout_lines:
                    yield ("stdout", ln + "\n")
                for err_ln in (stderr_lines or []):
                    yield ("stderr", err_ln + "\n")
                if write_note_during_run:
                    target_note.write_text("# 写入成功\n", encoding="utf-8")
                yield ("exit", exit_code)

            monkeypatch.setattr(drivers_mod, "run_cli_subprocess", _fake_subprocess)
            evts: list[Any] = []
            if runner_name == "cli":
                async for evt in stream_cli_agent(
                    cli_agent="agy",
                    project_root=project_root,
                    target_note_path=target_note,
                    source_kind="slides",
                    book_slug="db-ch01",
                    book_title="第1章",
                    subject="数据库系统",
                    course="",
                    template_profile="cs_engineering",
                    chapter_id="ch01",
                    chapter_title="第1章",
                    chapter_pages="P1–P10",
                    chapter_dump_path=chapter_dump,
                    page_image_paths=[],
                    instruction="总结第一章",
                    registry=ActiveProcessRegistry(),
                    custom_prompt="测试",
                ):
                    evts.append(evt)
            elif runner_name == "subject":
                async for evt in stream_subject_cli_agent(
                    cli_agent="agy",
                    project_root=project_root,
                    subject="数据库系统",
                    template_profile="cs_engineering",
                    instruction="总结第一章",
                    subject_dir=subject_dir,
                    registry=ActiveProcessRegistry(),
                ):
                    evts.append(evt)
            else:
                async for evt in stream_thread_cli_agent(
                    cli_agent="agy",
                    project_root=project_root,
                    thread_id="thr_empty_guard",
                    user_message="总结第一章",
                    subject="数据库系统",
                    template_profile="cs_engineering",
                    subject_dir=subject_dir,
                    active_note_path=target_note,
                    registry=ActiveProcessRegistry(),
                ):
                    evts.append(evt)
            results[runner_name] = evts
        return results

    # Case B1: Real Probe 1 denied_actions + tool_info.error + exit 0 -> error event, NO done
    probe1_stdout = [
        json.dumps({"event": "init", "conversation_id": "conv-p1"}),
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": "conv-p1",
                    "step_index": 2,
                    "state": "ERROR",
                    "step_type": "tool",
                    "tool_name": "run_command",
                    "tool_info": {
                        "name": "run_command",
                        "parameters": {"CommandLine": "ls -la /tmp/obs"},
                        "error": {"type": "TOOL_ERROR", "message": "user denied permission to run command"},
                    },
                },
            }
        ),
        json.dumps(
            {
                "event": "result",
                "result": {
                    "conversation_id": "conv-p1",
                    "status": "SUCCESS",
                    "response": "",
                    "denied_actions": [{"action": "command", "display_name": "Bash"}],
                },
            }
        ),
    ]
    res_b1 = asyncio.run(_collect_all_runners(probe1_stdout, stderr_lines=["jetski: no output produced"]))
    for name, evts in res_b1.items():
        errs = [e for e in evts if e.event == "error"]
        assert len(errs) == 1, f"{name} expected 1 error, got {errs}"
        assert "Bash (command)" in errs[0].data["detail"]
        assert "user denied permission" in errs[0].data["detail"]
        assert not any(e.event == "done" for e in evts), f"{name} must not emit done"

    # Case B2: Tool step ERROR without denied_actions + empty SUCCESS result -> surfaces last_tool_error
    tool_only_stdout = [
        json.dumps({"event": "init", "conversation_id": "conv-p2"}),
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": "conv-p2",
                    "step_index": 1,
                    "state": "ERROR",
                    "step_type": "tool",
                    "tool_name": "run_command",
                    "tool_info": {
                        "name": "run_command",
                        "parameters": {"CommandLine": "ls -la /tmp/obs"},
                        "error": {"type": "TOOL_ERROR", "message": "command blocked by policy"},
                    },
                },
            }
        ),
        json.dumps(
            {
                "event": "result",
                "result": {"conversation_id": "conv-p2", "status": "SUCCESS", "response": ""},
            }
        ),
    ]
    res_b2 = asyncio.run(_collect_all_runners(tool_only_stdout))
    for name, evts in res_b2.items():
        errs = [e for e in evts if e.event == "error"]
        assert len(errs) == 1, f"{name} expected 1 error"
        assert "执行步骤失败导致对话中止" in errs[0].data["detail"]
        assert "command blocked by policy" in errs[0].data["detail"]
        assert not any(e.event == "done" for e in evts)

    # Case B3: Meaningful stderr only + empty stdout + exit 0 -> surfaces stderr
    res_b3 = asyncio.run(
        _collect_all_runners(
            [json.dumps({"event": "init", "conversation_id": "conv-p3"})],
            stderr_lines=["jetski: no output produced — command permission auto-denied"],
        )
    )
    for name, evts in res_b3.items():
        errs = [e for e in evts if e.event == "error"]
        assert len(errs) == 1, f"{name} expected 1 error"
        assert "command permission auto-denied" in errs[0].data["detail"]
        assert not any(e.event == "done" for e in evts)

    # Case B4: Completely silent exit 0 -> fallback error with CLI label & exit code
    res_b4 = asyncio.run(_collect_all_runners([]))
    for name, evts in res_b4.items():
        errs = [e for e in evts if e.event == "error"]
        assert len(errs) == 1, f"{name} expected 1 error"
        assert "Antigravity CLI" in errs[0].data["detail"]
        assert "exit 0" in errs[0].data["detail"]
        assert not any(e.event == "done" for e in evts)

    # Case A: Empty text BUT note updated on disk -> synthesizes Chinese summary & emits done cleanly
    disk_only_stdout = [
        json.dumps({"event": "init", "conversation_id": "conv-a"}),
        json.dumps(
            {
                "event": "result",
                "result": {"conversation_id": "conv-a", "status": "SUCCESS", "response": ""},
            }
        ),
    ]
    res_a = asyncio.run(_collect_all_runners(disk_only_stdout, write_note_during_run=True))
    for name, evts in res_a.items():
        assert not any(e.event == "error" for e in evts), f"{name} should succeed on disk write"
        done_evts = [e for e in evts if e.event == "done"]
        assert len(done_evts) == 1
        assert done_evts[0].data["note_updated_on_disk"] is True
        assert "第1章.md" in done_evts[0].data["text"]
        assert "画布已自动同步更新" in done_evts[0].data["text"]


def test_build_cli_command_golutra_parity_flags_for_all_four_clis(tmp_path: Path) -> None:
    """Verify all 4 CLIs match Golutra default_members unlimited-access flags cleanly."""
    proj_root = tmp_path / "repo"
    proj_root.mkdir()
    vault_dir = tmp_path / "Vault"
    vault_dir.mkdir()

    # 1. Claude Code (`--dangerously-skip-permissions`, no `--permission-mode acceptEdits`)
    claude_cmd = build_cli_command(
        "claude",
        project_root=proj_root,
        add_dirs=[vault_dir],
        session_id="claude-s1",
        model="sonnet",
    )
    assert claude_cmd[:6] == [
        "claude",
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
    ]
    assert "--dangerously-skip-permissions" in claude_cmd
    assert "--permission-mode" not in claude_cmd
    assert "acceptEdits" not in claude_cmd
    assert claude_cmd[claude_cmd.index("--model") + 1] == "sonnet"
    assert claude_cmd[claude_cmd.index("--add-dir") + 1] == str(vault_dir.resolve())
    assert claude_cmd[claude_cmd.index("--resume") + 1] == "claude-s1"

    # 2. Codex new (`codex exec --json --dangerously-bypass-approvals-and-sandbox`, no `-s workspace-write`)
    codex_new = build_cli_command(
        "codex",
        project_root=proj_root,
        add_dirs=[vault_dir],
        model="gpt-5.4",
    )
    assert codex_new[:4] == [
        "codex",
        "exec",
        "--json",
        "--dangerously-bypass-approvals-and-sandbox",
    ]
    assert "-s" not in codex_new
    assert "workspace-write" not in codex_new
    assert codex_new[codex_new.index("-C") + 1] == str(proj_root.resolve())
    assert codex_new[codex_new.index("-m") + 1] == "gpt-5.4"
    assert codex_new[codex_new.index("--add-dir") + 1] == str(vault_dir.resolve())
    assert "--skip-git-repo-check" in codex_new
    assert codex_new[-1] == "-"

    # 3. Codex resume (`codex exec resume --json --dangerously-bypass-approvals-and-sandbox`)
    codex_resume = build_cli_command(
        "codex",
        project_root=proj_root,
        session_id="codex-thr-1",
        model="gpt-5.4",
    )
    assert codex_resume[:5] == [
        "codex",
        "exec",
        "resume",
        "--json",
        "--dangerously-bypass-approvals-and-sandbox",
    ]
    assert "--skip-git-repo-check" in codex_resume
    assert codex_resume[codex_resume.index("-m") + 1] == "gpt-5.4"
    assert codex_resume[-2:] == ["codex-thr-1", "-"]

    # 4. Antigravity (`--mode auto --dangerously-skip-permissions`)
    agy_cmd = build_cli_command(
        "agy",
        project_root=proj_root,
        add_dirs=[vault_dir],
        session_id="agy-conv-1",
    )
    assert "--mode" in agy_cmd and agy_cmd[agy_cmd.index("--mode") + 1] == "auto"
    assert "--dangerously-skip-permissions" in agy_cmd

    # 5. Gemini (`--yolo`, no `--approval-mode auto_edit`)
    gemini_cmd = build_cli_command(
        "gemini",
        project_root=proj_root,
        session_id="gem-s1",
        model="gemini-2.5-pro",
    )
    assert gemini_cmd[:4] == ["gemini", "--output-format", "stream-json", "--yolo"]
    assert "--approval-mode" not in gemini_cmd
    assert "auto_edit" not in gemini_cmd
    assert gemini_cmd[gemini_cmd.index("--model") + 1] == "gemini-2.5-pro"
    assert gemini_cmd[gemini_cmd.index("--resume") + 1] == "gem-s1"


def test_session_dispatch_gate_fifo_dedup_eviction_and_error_release() -> None:
    """Verify SessionDispatchGate enforces FIFO per-session serialization, 128-ID dedup, and guaranteed release."""

    async def _exercise() -> None:
        gate = SessionDispatchGate()
        key = ("thread:thr_fifo", "chat")

        # 1. FIFO serialization on same session key + concurrency across different keys
        order: list[str] = []
        turn1_entered = asyncio.Event()
        turn1_release = asyncio.Event()

        async def _turn1() -> None:
            t1 = gate.reserve(key, "m1")
            assert not t1.duplicate and not t1.queued
            lease = await gate.acquire_ticket(t1)
            try:
                order.append("t1-start")
                turn1_entered.set()
                await turn1_release.wait()
                order.append("t1-end")
            finally:
                gate.release(lease)

        async def _turn2() -> None:
            t2 = gate.reserve(key, "m2")
            assert not t2.duplicate and t2.queued is True
            lease = await gate.acquire_ticket(t2)
            try:
                assert lease.waited is True
                order.append("t2-start")
                await asyncio.sleep(0.01)
                order.append("t2-end")
            finally:
                gate.release(lease)

        async def _turn3() -> None:
            t3 = gate.reserve(key, "m3")
            assert not t3.duplicate and t3.queued is True
            lease = await gate.acquire_ticket(t3)
            try:
                assert lease.waited is True
                order.append("t3-start")
                order.append("t3-end")
            finally:
                gate.release(lease)

        task1 = asyncio.create_task(_turn1())
        await turn1_entered.wait()

        # Duplicate of in-flight message ID is rejected immediately
        dup_inflight = gate.reserve(key, "m1")
        assert dup_inflight.duplicate is True

        # Different session key is NOT blocked while `key` is busy
        other_key = ("thread:thr_other", "chat")
        other_lease = await gate.acquire(other_key, "m1")
        assert not other_lease.duplicate and not other_lease.waited
        gate.release(other_lease)

        task2 = asyncio.create_task(_turn2())
        await asyncio.sleep(0)
        # Duplicate of queued message ID is also rejected immediately
        dup_queued = gate.reserve(key, "m2")
        assert dup_queued.duplicate is True

        task3 = asyncio.create_task(_turn3())
        await asyncio.sleep(0)
        assert gate.queued_count(key) == 2

        turn1_release.set()
        await asyncio.gather(task1, task2, task3)
        assert order == ["t1-start", "t1-end", "t2-start", "t2-end", "t3-start", "t3-end"]
        assert not gate.is_busy(key)
        assert gate.inflight_ids(key) == frozenset()

        # Duplicate of recently completed ID is rejected
        dup_recent = await gate.acquire(key, "m1")
        assert dup_recent.duplicate is True

        # Empty client_message_id never triggers deduplication
        empty1 = await gate.acquire(key, "")
        assert not empty1.duplicate
        gate.release(empty1)
        empty2 = await gate.acquire(key, "   ")
        assert not empty2.duplicate
        gate.release(empty2)

        # 2. Bounded recent window (DISPATCH_RECENT_LIMIT == 128) evicts oldest ID
        assert DISPATCH_RECENT_LIMIT == 128
        evict_key = ("thread:thr_evict", "chat")
        for idx in range(DISPATCH_RECENT_LIMIT):
            lease = await gate.acquire(evict_key, f"id-{idx}")
            assert not lease.duplicate
            gate.release(lease)
        assert gate.is_duplicate(evict_key, "id-0") is True

        # 129th ID evicts id-0
        lease_extra = await gate.acquire(evict_key, "id-128")
        assert not lease_extra.duplicate
        gate.release(lease_extra)
        assert len(gate.recent_ids(evict_key)) == DISPATCH_RECENT_LIMIT
        assert gate.is_duplicate(evict_key, "id-0") is False
        assert gate.is_duplicate(evict_key, "id-1") is True

        # 3. Guaranteed release on exception inside `turn()`
        err_key = ("thread:thr_err", "chat")
        with pytest.raises(RuntimeError, match="boom"):
            async with gate.turn(err_key, "err-1") as lease:
                assert not lease.duplicate
                raise RuntimeError("boom")
        assert not gate.is_busy(err_key)
        next_lease = await gate.acquire(err_key, "err-2")
        assert not next_lease.duplicate
        gate.release(next_lease)

    asyncio.run(_exercise())


def test_stream_thread_cli_agent_dispatch_gate_queue_dedup_and_cancel(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify stream_thread_cli_agent queues contended turns, skips duplicate IDs, and unblocks on /cancel."""
    monkeypatch.setattr(drivers_mod.shutil, "which", lambda _cmd: "/usr/local/bin/agy")

    async def _exercise() -> None:
        gate = SessionDispatchGate()
        registry = ActiveProcessRegistry()
        launches: list[str] = []
        turn1_started = asyncio.Event()
        turn1_script = (
            "import json, sys, time; "
            "_ = sys.stdin.read(); "
            "print(json.dumps({'event':'init','conversation_id':'c1'}), flush=True); "
            "time.sleep(30)"
        )
        turn2_script = (
            "import json, sys; "
            "_ = sys.stdin.read(); "
            "print(json.dumps({'event':'init','conversation_id':'c2'}), flush=True); "
            "print(json.dumps({'event':'result','result':{'status':'SUCCESS','response':'第二轮已完成'}}), flush=True)"
        )

        call_num = 0

        def _fake_cmd(cli_agent: str, **kwargs: Any) -> list[str]:
            nonlocal call_num
            call_num += 1
            launches.append(f"launch-{call_num}")
            return [sys.executable, "-c", turn1_script if call_num == 1 else turn2_script]

        monkeypatch.setattr(drivers_mod, "build_cli_command", _fake_cmd)

        turn1_events: list[Any] = []
        turn2_events: list[Any] = []

        async def _run_turn1() -> None:
            async for evt in stream_thread_cli_agent(
                cli_agent="agy",
                project_root=tmp_path,
                thread_id="thr_gate_test",
                user_message="第一轮长任务",
                registry=registry,
                client_message_id="msg-turn-1",
                dispatch_gate=gate,
            ):
                turn1_events.append(evt)
                if evt.event == "cli_meta" and evt.data.get("session_id") == "c1":
                    turn1_started.set()

        async def _run_turn2() -> None:
            async for evt in stream_thread_cli_agent(
                cli_agent="agy",
                project_root=tmp_path,
                thread_id="thr_gate_test",
                user_message="第二轮排队任务",
                registry=registry,
                client_message_id="msg-turn-2",
                dispatch_gate=gate,
            ):
                turn2_events.append(evt)

        t1 = asyncio.create_task(_run_turn1())
        await asyncio.wait_for(turn1_started.wait(), timeout=5.0)

        # Duplicate of in-flight msg-turn-1 is rejected without launching a subprocess
        dup_events = [
            evt
            async for evt in stream_thread_cli_agent(
                cli_agent="agy",
                project_root=tmp_path,
                thread_id="thr_gate_test",
                user_message="重复提交第一轮",
                registry=registry,
                client_message_id="msg-turn-1",
                dispatch_gate=gate,
            )
        ]
        assert len(dup_events) == 1
        assert dup_events[0].event == "error"
        assert dup_events[0].data.get("duplicate") is True
        assert len(launches) == 1

        # Start Turn 2 while Turn 1 is active -> queues cleanly and emits queued status
        t2 = asyncio.create_task(_run_turn2())
        await asyncio.sleep(0.05)
        assert any(
            e.event == "status" and "已进入队列等待" in str(e.data.get("label", ""))
            for e in turn2_events
        )
        assert len(launches) == 1

        # Cancel Turn 1 via ActiveProcessRegistry (/cancel equivalent) -> Turn 1 exits & Turn 2 runs cleanly!
        cancelled = await registry.cancel("thread:thr_gate_test", "chat", grace_seconds=1.0)
        assert cancelled is True

        await asyncio.wait_for(asyncio.gather(t1, t2), timeout=5.0)
        assert len(launches) == 2
        assert any(
            e.event == "error" and "已手动停止" in str(e.data.get("detail", ""))
            for e in turn1_events
        )
        done_t2 = [e for e in turn2_events if e.event == "done"]
        assert len(done_t2) == 1
        assert done_t2[0].data["text"] == "第二轮已完成"
        assert not gate.is_busy(("thread:thr_gate_test", "chat"))

    asyncio.run(_exercise())


def test_prompt_builders_and_templates_require_source_citations(tmp_path: Path) -> None:
    """Verify all prompt builders and discipline templates enforce the `## 引用资料` provenance section."""
    from ai_learning.agents.context_router import ContextPack
    from ai_learning.llm.client import SYSTEM_PROMPT
    from ai_learning.pdf_pipeline.extractor import BookMetadata, ChapterMeta

    proj_root = tmp_path / "repo"
    proj_root.mkdir()
    subject_dir = tmp_path / "Vault" / "AI复习笔记" / "数据库系统"
    subject_dir.mkdir(parents=True)
    target_note = subject_dir / "第1章-绪论.md"
    dump_path = proj_root / "data" / "books" / "db-ch01" / "chapters" / "ch01.md"

    precision_pack = ContextPack(
        mode="precision",
        matched_pages=[3, 4],
        total_pages=20,
        note_outline=["## 核心概念", "## 引用资料"],
        focused_note_excerpt="### 1. 数据模型",
        focused_source_context="## Page 3\n关系模型三要素",
        summary_label="精准定位 P3–P4",
    )

    # 1. build_cli_agent_prompt (normal, resumed, precision)
    cli_normal = build_cli_agent_prompt(
        target_note_path=target_note,
        source_kind="slides",
        book_slug="db-ch01",
        book_title="第1次课 绪论",
        subject="数据库系统",
        course="",
        template_profile="cs_engineering",
        chapter_id="ch01",
        chapter_title="第1次课 绪论",
        chapter_pages="Slide 1–24",
        chapter_dump_path=dump_path,
        page_image_paths=[],
        instruction="整理第一章复习笔记",
    )
    cli_resumed = build_cli_agent_prompt(
        target_note_path=target_note,
        source_kind="slides",
        book_slug="db-ch01",
        book_title="第1次课 绪论",
        subject="数据库系统",
        course="",
        template_profile="cs_engineering",
        chapter_id="ch01",
        chapter_title="第1次课 绪论",
        chapter_pages="Slide 1–24",
        chapter_dump_path=dump_path,
        page_image_paths=[],
        instruction="补充 B+ 树例题",
        resumed=True,
    )
    cli_precision = build_cli_agent_prompt(
        target_note_path=target_note,
        source_kind="slides",
        book_slug="db-ch01",
        book_title="第1次课 绪论",
        subject="数据库系统",
        course="",
        template_profile="cs_engineering",
        chapter_id="ch01",
        chapter_title="第1次课 绪论",
        chapter_pages="Slide 1–24",
        chapter_dump_path=dump_path,
        page_image_paths=[],
        instruction="解释关系模型三要素",
        context_pack=precision_pack,
    )
    for prompt in (cli_normal, cli_resumed, cli_precision):
        assert "## 引用资料" in prompt
        assert "引用资料" in prompt
        assert "导航与延伸" in prompt

    # 2. build_subject_chat_prompt (subject, resumed, general)
    subj_prompt = build_subject_chat_prompt(
        subject="数据库系统",
        template_profile="cs_engineering",
        instruction="整理第1、2次课知识点总结",
        subject_dir=subject_dir,
        existing_notes=["第1章-绪论.md"],
    )
    subj_resumed = build_subject_chat_prompt(
        subject="数据库系统",
        template_profile="cs_engineering",
        instruction="补充事务隔离级别对比",
        subject_dir=subject_dir,
        resumed=True,
    )
    general_prompt = build_subject_chat_prompt(
        subject="__general__",
        template_profile="stem_math",
        instruction="解释隐函数存在定理",
    )
    for prompt in (subj_prompt, subj_resumed, general_prompt):
        assert "## 引用资料" in prompt
        assert "严禁编造" in prompt or "绝不编造" in prompt

    # 3. build_thread_chat_prompt (course-catalog mode AND active-book mode)
    chapter = ChapterMeta(
        chapter_id="ch01",
        index=1,
        title="第一章 绪论",
        start_page=1,
        end_page=24,
        note_filename="第一章-绪论.md",
    )
    book = BookMetadata(
        slug="db-ch01",
        title="第一章 绪论",
        subject="数据库系统",
        template_profile="cs_engineering",
        source_kind="slides",
        source_pdf="/tmp/ch01.pdf",
        file_name="ch01.pdf",
        page_count=24,
        chapters=[chapter],
        created_at="2026-04-01T00:00:00Z",
        updated_at="2026-04-01T00:00:00Z",
    )
    catalog = {
        "subject": "数据库系统",
        "template_profile": "cs_engineering",
        "obsidian_subject_dir": str(subject_dir),
        "existing_notes": [{"filename": "第1章-绪论.md", "path": str(target_note)}],
        "materials": [
            {
                "slug": "db-ch01",
                "title": "第1次课 绪论",
                "source_kind": "slides",
                "page_count": 24,
                "chapters": [
                    {
                        "chapter_id": "ch01",
                        "title": "第1次课 绪论",
                        "dump_path": str(dump_path),
                        "note_path": str(target_note),
                        "has_note": True,
                    }
                ],
            }
        ],
    }

    thread_catalog = build_thread_chat_prompt(
        user_message="结合第1次课和第2次课撰写第一章知识点总结",
        subject="数据库系统",
        template_profile="cs_engineering",
        subject_dir=subject_dir,
        course_catalog=catalog,
    )
    thread_catalog_resumed = build_thread_chat_prompt(
        user_message="解释三级模式结构",
        subject="数据库系统",
        template_profile="cs_engineering",
        subject_dir=subject_dir,
        course_catalog=catalog,
        resumed=True,
    )
    thread_active_book = build_thread_chat_prompt(
        user_message="更新当前章节笔记",
        subject="数据库系统",
        template_profile="cs_engineering",
        subject_dir=subject_dir,
        active_book=book,
        active_chapter=chapter,
        active_note_path=target_note,
        chapter_dump_path=dump_path,
        course_catalog=catalog,
    )
    thread_active_precision = build_thread_chat_prompt(
        user_message="精简第 3 页概念",
        subject="数据库系统",
        template_profile="cs_engineering",
        subject_dir=subject_dir,
        active_book=book,
        active_chapter=chapter,
        active_note_path=target_note,
        chapter_dump_path=dump_path,
        context_pack=precision_pack,
    )
    for prompt in (
        thread_catalog,
        thread_catalog_resumed,
        thread_active_book,
        thread_active_precision,
    ):
        assert "## 引用资料" in prompt
        assert "导航与延伸" in prompt
        assert "严禁编造" in prompt or "绝不编造" in prompt

    # 4. LLM API system prompt & all 3 discipline templates place `## 引用资料` before `## 导航与延伸`
    assert "## 引用资料" in SYSTEM_PROMPT
    repo_root = Path(__file__).resolve().parents[1]
    templates_dir = repo_root / ".agents" / "skills" / "pdf-review-notes" / "references" / "templates"
    for tpl_name in ("cs_engineering.md", "stem_math.md", "concept_memory.md"):
        content = (templates_dir / tpl_name).read_text(encoding="utf-8")
        cite_idx = content.index("## 引用资料")
        nav_idx = content.index("## 导航与延伸")
        notes_idx = content.index("## 个人批注与错题补充")
        assert cite_idx < nav_idx < notes_idx, f"{tpl_name} section ordering mismatch"


def test_skill_docs_templates_and_prompt_builders_enforce_readability_logic_hierarchy(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify Skill docs, templates, AGENTS.md, and all prompt builders enforce 知识点总结框架."""
    from ai_learning.agents.context_router import ContextPack
    from ai_learning.agents.drivers import stream_subject_llm_chat, stream_thread_llm_chat
    from ai_learning.jobs.queue import _build_default_merge_prompt
    from ai_learning.llm.client import SYSTEM_PROMPT
    from ai_learning.notes import manager as notes_manager_mod
    from ai_learning.notes.manager import (
        build_merge_supplement_prompt,
        build_terminal_skill_prompt,
    )
    from ai_learning.pdf_pipeline.extractor import (
        BookMetadata,
        ChapterMeta,
        SupplementSource,
    )

    required_terms = (
        "知识点总结框架",
        "层次性",
        "逻辑性",
        "可读性",
        "数字编号",
        "为什么",
        "散文过渡废话",
        "对比矩阵表",
        "克制加粗",
        "严禁满篇加粗",
        "PPT 没讲的不写",
        "5–10 行",
    )
    forbidden_directives = (
        # Outdated inline page/slide citation directives
        "用 `(Slide N)` 标注出处",
        "标注原书页码出处",
        "标注 `(Slide N)` 溯源",
        "标注 `(P12)` 页码溯源",
        "标注 `(P12)` 原页溯源",
        "标注 `(补充·P N)`",
        "精确 `(Slide N)` 溯源",
        # Outdated essay/blog-style narrative directives
        "Why（动机痛点）→ What",
        "Why → What → How",
        "Why（痛点动机）→ What",
        "Trade-off → Apply",
        "模块过渡句",
        "简明过渡句",
        "衔接过渡句",
        "总—分—总",
        "倒金字塔",
        # Outdated bolding phrasing that encouraged over-bolding
        "关键词加粗前置",
        # Contradictory rules eliminated in Skill cleanup
        "每个知识点内部按固定结构化维度展开",
        "各知识点按「定义/本质 → 分类/构成 → 核心规则/原理/公式 → 优缺点与适用边界」",
        "非核心拓展：",
    )

    def _assert_enforces_outline_standard(text: str, label: str) -> None:
        assert "一题一义" in text and "禁止给原标题追加关键词" in text, label
        assert "禁止自造术语" in text, label
        for term in required_terms:
            assert term in text, f"{label} missing '{term}'"
        assert "严禁" in text and "页码" in text, f"{label} missing no-inline-page-number prohibition"
        assert "表格" in text and "不加粗" in text, f"{label} missing table bold-restraint rule"
        assert "## 引用资料" in text, f"{label} missing end-of-note `## 引用资料` rule"
        for bad in forbidden_directives:
            assert bad not in text, f"{label} still contains outdated/contradictory directive '{bad}'"

    # 1. Single source of truth in note-template.md + lean reference pointers in sibling docs
    repo_root = Path(__file__).resolve().parents[1]
    skill_root = repo_root / ".agents" / "skills" / "pdf-review-notes"
    note_tpl_text = (skill_root / "references" / "note-template.md").read_text(encoding="utf-8")
    _assert_enforces_outline_standard(note_tpl_text, "note-template.md")

    for label, path in (
        ("SKILL.md", skill_root / "SKILL.md"),
        ("adaptive-modes.md", skill_root / "references" / "adaptive-modes.md"),
        ("AGENTS.md", repo_root / "AGENTS.md"),
    ):
        text = path.read_text(encoding="utf-8")
        assert "note-template.md" in text, f"{label} should point to single-source note-template.md"
        assert "PPT 没讲" in text, f"{label} missing PPT scope boundary"
        assert "## 引用资料" in text, f"{label} missing end-of-note `## 引用资料` rule"
        for bad in forbidden_directives:
            assert bad not in text, f"{label} still contains outdated/contradictory directive '{bad}'"

    import re as _re

    for tpl_name in ("cs_engineering.md", "stem_math.md", "concept_memory.md"):
        tpl_text = (skill_root / "references" / "templates" / tpl_name).read_text(encoding="utf-8")
        assert "note-template.md" in tpl_text, f"{tpl_name} should reference single-source note-template.md"
        for bad in forbidden_directives:
            assert bad not in tpl_text, f"{tpl_name} still contains outdated/contradictory directive '{bad}'"
        code_fence_idx = tpl_text.index("```markdown")
        # Inside the markdown template skeleton (before `## 引用资料`):
        skeleton = tpl_text[code_fence_idx:]
        body_before_refs = skeleton[: skeleton.index("## 引用资料")]
        # Verify ZERO inline page/slide citation markers
        assert not _re.search(r"\(P\d+|\(Slide\s*\d+|对应原书\s*P", body_before_refs), (
            f"{tpl_name} skeleton body still contains inline page/slide citation markers"
        )
        # Verify pure-noun numbered outline (`## 1.` + `### 1.1` + `## 2.` + `### 2.1`), `★`, no contradictory non-core extension
        assert _re.search(r"^## 1\.\s+\S+", body_before_refs, _re.MULTILINE), (
            f"{tpl_name} skeleton missing numbered H2 `## 1. ...`"
        )
        assert _re.search(r"^### 1\.1\s+\S+", body_before_refs, _re.MULTILINE), (
            f"{tpl_name} skeleton missing numbered H3 `### 1.1 ...`"
        )
        assert "★" in body_before_refs, f"{tpl_name} skeleton missing `★` key focus marker"
        assert "非核心拓展" not in body_before_refs, f"{tpl_name} skeleton should not encourage out-of-scope extensions"
        # Verify ZERO blog-style question or lyrical headings inside skeleton
        assert not _re.search(
            r"^#{2,3}\s+.*(?:为什么|如何理解|从\s*\S+\s*到\s*\S+|？|\?)",
            body_before_refs,
            _re.MULTILINE,
        ), f"{tpl_name} skeleton contains blog-style question/lyrical heading"
        numbered = _re.findall(r"^#{2,3} [0-9.]+ (.+)$", body_before_refs, _re.MULTILINE)
        assert all(not _re.search(r"[、：/]|与", heading) for heading in numbered), tpl_name
        # Verify template table rows do not over-bold cells
        table_lines = [ln for ln in body_before_refs.splitlines() if ln.lstrip().startswith("|")]
        assert table_lines, f"{tpl_name} skeleton missing comparison table"
        assert all("**" not in ln for ln in table_lines), (
            f"{tpl_name} skeleton table rows should not bold cells"
        )

    # 2. Backend prompt builders
    proj_root = tmp_path / "repo"
    proj_root.mkdir()
    subject_dir = tmp_path / "Vault" / "AI复习笔记" / "数据库系统"
    subject_dir.mkdir(parents=True)
    target_note = subject_dir / "第1章-绪论.md"
    dump_path = proj_root / "data" / "books" / "db-ch01" / "chapters" / "ch01.md"

    precision_pack = ContextPack(
        mode="precision",
        matched_pages=[3, 4],
        total_pages=20,
        note_outline=["## 核心概念", "## 引用资料"],
        focused_note_excerpt="### 1. 数据模型",
        focused_source_context="## Page 3\n关系模型三要素",
        summary_label="精准定位 P3–P4",
    )

    chapter = ChapterMeta(
        chapter_id="ch01",
        index=1,
        title="第一章 绪论",
        start_page=1,
        end_page=24,
        note_filename="第一章-绪论.md",
    )
    book = BookMetadata(
        slug="db-ch01",
        title="第一章 绪论",
        subject="数据库系统",
        template_profile="cs_engineering",
        source_kind="slides",
        source_pdf="/tmp/ch01.pdf",
        file_name="ch01.pdf",
        page_count=24,
        chapters=[chapter],
        created_at="2026-04-01T00:00:00Z",
        updated_at="2026-04-01T00:00:00Z",
    )
    supplement = SupplementSource(
        supplement_id="sup01",
        title="第1章习题课补充",
        file_name="ex01.pptx",
        source_kind="slides",
        chapter_id="ch01",
        page_count=12,
        dump_rel="supplements/sup01/content.md",
        json_rel="supplements/sup01/content.json",
        added_at="2026-04-02T00:00:00Z",
    )
    catalog = {
        "subject": "数据库系统",
        "template_profile": "cs_engineering",
        "obsidian_subject_dir": str(subject_dir),
        "existing_notes": [{"filename": "第1章-绪论.md", "path": str(target_note)}],
        "materials": [],
    }
    extra_refs = [{"title": "第2次课 关系模型", "dump_path": str(dump_path)}]

    prompt_cases: list[tuple[str, str]] = [
        (
            "build_cli_agent_prompt(normal)",
            build_cli_agent_prompt(
                target_note_path=target_note,
                source_kind="slides",
                book_slug="db-ch01",
                book_title="第1次课 绪论",
                subject="数据库系统",
                course="",
                template_profile="cs_engineering",
                chapter_id="ch01",
                chapter_title="第1次课 绪论",
                chapter_pages="Slide 1–24",
                chapter_dump_path=dump_path,
                page_image_paths=[],
                instruction="整理第一章复习笔记",
            ),
        ),
        (
            "build_cli_agent_prompt(resumed)",
            build_cli_agent_prompt(
                target_note_path=target_note,
                source_kind="slides",
                book_slug="db-ch01",
                book_title="第1次课 绪论",
                subject="数据库系统",
                course="",
                template_profile="cs_engineering",
                chapter_id="ch01",
                chapter_title="第1次课 绪论",
                chapter_pages="Slide 1–24",
                chapter_dump_path=dump_path,
                page_image_paths=[],
                instruction="补充例题",
                resumed=True,
            ),
        ),
        (
            "build_cli_agent_prompt(precision)",
            build_cli_agent_prompt(
                target_note_path=target_note,
                source_kind="slides",
                book_slug="db-ch01",
                book_title="第1次课 绪论",
                subject="数据库系统",
                course="",
                template_profile="cs_engineering",
                chapter_id="ch01",
                chapter_title="第1次课 绪论",
                chapter_pages="Slide 1–24",
                chapter_dump_path=dump_path,
                page_image_paths=[],
                instruction="解释关系模型三要素",
                context_pack=precision_pack,
            ),
        ),
        (
            "build_subject_chat_prompt(subject)",
            build_subject_chat_prompt(
                subject="数据库系统",
                template_profile="cs_engineering",
                instruction="整理知识点",
                subject_dir=subject_dir,
                existing_notes=["第1章-绪论.md"],
            ),
        ),
        (
            "build_subject_chat_prompt(subject,resumed)",
            build_subject_chat_prompt(
                subject="数据库系统",
                template_profile="cs_engineering",
                instruction="补充对比表",
                subject_dir=subject_dir,
                resumed=True,
            ),
        ),
        (
            "build_subject_chat_prompt(general)",
            build_subject_chat_prompt(
                subject="__general__",
                template_profile="stem_math",
                instruction="解释拉格朗日中值定理",
            ),
        ),
        (
            "build_subject_chat_prompt(general,resumed)",
            build_subject_chat_prompt(
                subject="__general__",
                template_profile="stem_math",
                instruction="再举一个反例",
                resumed=True,
            ),
        ),
        (
            "build_thread_chat_prompt(catalog)",
            build_thread_chat_prompt(
                user_message="总结第一章",
                subject="数据库系统",
                template_profile="cs_engineering",
                subject_dir=subject_dir,
                course_catalog=catalog,
            ),
        ),
        (
            "build_thread_chat_prompt(catalog,resumed)",
            build_thread_chat_prompt(
                user_message="展开三级模式",
                subject="数据库系统",
                template_profile="cs_engineering",
                subject_dir=subject_dir,
                course_catalog=catalog,
                resumed=True,
            ),
        ),
        (
            "build_thread_chat_prompt(active_book)",
            build_thread_chat_prompt(
                user_message="更新本章笔记",
                subject="数据库系统",
                template_profile="cs_engineering",
                subject_dir=subject_dir,
                active_book=book,
                active_chapter=chapter,
                active_note_path=target_note,
                chapter_dump_path=dump_path,
                course_catalog=catalog,
            ),
        ),
        (
            "build_thread_chat_prompt(active_precision)",
            build_thread_chat_prompt(
                user_message="精简概念段落",
                subject="数据库系统",
                template_profile="cs_engineering",
                subject_dir=subject_dir,
                active_book=book,
                active_chapter=chapter,
                active_note_path=target_note,
                chapter_dump_path=dump_path,
                context_pack=precision_pack,
            ),
        ),
        (
            "build_thread_chat_prompt(extra_refs)",
            build_thread_chat_prompt(
                user_message="对比两份课件",
                extra_context_items=extra_refs,
            ),
        ),
        (
            "build_thread_chat_prompt(extra_refs,resumed)",
            build_thread_chat_prompt(
                user_message="继续对比",
                extra_context_items=extra_refs,
                resumed=True,
            ),
        ),
        (
            "build_thread_chat_prompt(free_chat)",
            build_thread_chat_prompt(user_message="什么是 CAP 定理？"),
        ),
        (
            "build_thread_chat_prompt(free_chat,resumed)",
            build_thread_chat_prompt(user_message="举例说明", resumed=True),
        ),
        ("llm.client.SYSTEM_PROMPT", SYSTEM_PROMPT),
        (
            "build_terminal_skill_prompt",
            build_terminal_skill_prompt(book=book, chapter=chapter, instruction="整理完整笔记"),
        ),
        (
            "build_merge_supplement_prompt",
            build_merge_supplement_prompt(
                book=book,
                chapter=chapter,
                supplement=supplement,
                target_note_path=target_note,
                existing_note="# 第一章 绪论\n",
            ),
        ),
    ]

    for label, prompt_text in prompt_cases:
        _assert_enforces_outline_standard(prompt_text, label)

    # Fallback path of `_build_default_merge_prompt` when manager builder is absent
    with monkeypatch.context() as mp:
        mp.setattr(notes_manager_mod, "build_merge_supplement_prompt", None)
        fallback_merge_prompt = _build_default_merge_prompt(
            book=book,
            chapter=chapter,
            supplement=supplement,
            target_note_path=target_note,
            existing_note="# 第一章 绪论\n",
            books_dir=proj_root / "data" / "books",
        )
    _assert_enforces_outline_standard(fallback_merge_prompt, "_build_default_merge_prompt(fallback)")

    # 3. Streaming LLM system prompts (`stream_subject_llm_chat` & `stream_thread_llm_chat`)
    captured_system_prompts: list[str] = []

    class _FakeStream:
        def __aiter__(self) -> _FakeStream:
            return self

        async def __anext__(self) -> Any:
            raise StopAsyncIteration

    class _FakeCompletions:
        async def create(self, **kwargs: Any) -> _FakeStream:
            msgs = kwargs.get("messages") or []
            if msgs:
                captured_system_prompts.append(str(msgs[0].get("content") or ""))
            return _FakeStream()

    class _FakeAsyncOpenAI:
        def __init__(self, **kwargs: Any) -> None:
            self.chat = type("_Chat", (), {"completions": _FakeCompletions()})()

    import openai as openai_mod

    monkeypatch.setattr(openai_mod, "AsyncOpenAI", _FakeAsyncOpenAI)
    cfg = AppConfig(llm_model="fake-model", llm_api_key="fake-key")

    async def _collect_llm_system_prompts() -> None:
        async for _ in stream_subject_llm_chat(
            cfg=cfg,
            subject="数据库系统",
            template_profile="cs_engineering",
            history=[],
            user_message="梳理事务隔离级别",
        ):
            pass
        async for _ in stream_thread_llm_chat(
            cfg=cfg,
            user_message="梳理关系代数运算",
            history=[],
            subject="数据库系统",
            template_profile="cs_engineering",
        ):
            pass

    asyncio.run(_collect_llm_system_prompts())
    assert len(captured_system_prompts) == 2
    _assert_enforces_outline_standard(captured_system_prompts[0], "stream_subject_llm_chat")
    _assert_enforces_outline_standard(captured_system_prompts[1], "stream_thread_llm_chat")
