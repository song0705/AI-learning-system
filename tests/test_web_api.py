"""End-to-end FastAPI TestClient suite covering all Workbench REST, SSE, and SPA endpoints."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_learning.config import get_project_root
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


def test_health_and_config_lifecycle(client: TestClient, fake_obsidian_vault: Path) -> None:
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "version": "0.1.0"}

    # Initial config (unconfigured)
    cfg = client.get("/api/config").json()
    assert cfg["obsidian_vault_path"] == ""
    assert cfg["obsidian_vault_name"] == ""
    assert cfg["storage_mode"] == "obsidian_direct"
    assert cfg["default_cli_agent"] == "auto"
    assert cfg["vault_exists"] is False
    assert cfg["obsidian_connected"] is False
    assert cfg["is_obsidian_vault"] is False
    assert cfg["llm_configured"] is False
    assert cfg["llm_has_key"] is False

    # Partial update: set vault + CLI agent + LLM credentials
    upd = client.put(
        "/api/config",
        json={
            "obsidian_vault_path": str(fake_obsidian_vault),
            "obsidian_vault_name": "MockVault",
            "obsidian_subdir": "AI测试笔记",
            "storage_mode": "obsidian_direct",
            "default_cli_agent": "claude",
            "auto_sync_obsidian": True,
            "llm_base_url": "https://api.example.com/v1",
            "llm_model": "gpt-test",
            "llm_api_key": "sk-test-secret-123456",
            "default_ocr_mode": "auto",
            "render_dpi": 150,
        },
    )
    assert upd.status_code == 200
    data = upd.json()
    assert data["obsidian_vault_path"] == str(fake_obsidian_vault)
    assert data["obsidian_vault_name"] == "MockVault"
    assert data["obsidian_subdir"] == "AI测试笔记"
    assert data["storage_mode"] == "obsidian_direct"
    assert data["default_cli_agent"] == "claude"
    assert data["auto_sync_obsidian"] is True
    assert data["vault_exists"] is True
    assert data["obsidian_connected"] is True
    assert data["is_obsidian_vault"] is True
    assert data["llm_has_key"] is True
    assert data["llm_configured"] is True
    assert data["llm_api_key_masked"] == "sk-t...3456"
    assert data["render_dpi"] == 150

    # Empty api_key string must NOT erase saved key
    keep = client.put("/api/config", json={"llm_api_key": "   ", "render_dpi": 160})
    assert keep.status_code == 200
    assert keep.json()["llm_has_key"] is True
    assert keep.json()["render_dpi"] == 160

    # Explicit clear_api_key clears it
    cleared = client.put(
        "/api/config",
        json={"clear_api_key": True, "llm_base_url": "", "llm_model": ""},
    )
    assert cleared.status_code == 200
    assert cleared.json()["llm_has_key"] is False
    assert cleared.json()["llm_api_key_masked"] == ""
    assert cleared.json()["llm_configured"] is False


def test_upload_validation_rejects_invalid_files(
    client: TestClient,
    fake_obsidian_vault: Path,
) -> None:
    # Connect vault first so file-format validation runs after passing the Obsidian-first gate
    conn = client.post(
        "/api/obsidian/connect",
        json={"vault_path": str(fake_obsidian_vault), "subdir": "AI复习笔记"},
    )
    assert conn.status_code == 200

    non_pdf = client.post(
        "/api/books/upload",
        files={"file": ("notes.txt", b"hello world", "text/plain")},
    )
    assert non_pdf.status_code == 400
    assert "PDF" in non_pdf.json()["detail"] or "PPT" in non_pdf.json()["detail"]

    empty_pdf = client.post(
        "/api/books/upload",
        files={"file": ("empty.pdf", b"", "application/pdf")},
    )
    assert empty_pdf.status_code == 400
    assert "空" in empty_pdf.json()["detail"]

    corrupt_pdf = client.post(
        "/api/books/upload",
        files={"file": ("fake.pdf", b"NOT-A-PDF", "application/pdf")},
    )
    assert corrupt_pdf.status_code == 400
    assert "PDF" in corrupt_pdf.json()["detail"]

    corrupt_pptx = client.post(
        "/api/books/upload",
        files={"file": ("fake.pptx", b"NOT-A-ZIP", "application/octet-stream")},
    )
    assert corrupt_pptx.status_code == 400
    assert "PPTX" in corrupt_pptx.json()["detail"]


def test_obsidian_first_gate_connect_clis_pptx_upload_and_cli_sse_flow(
    client: TestClient,
    isolated_env: Path,
    synthetic_pptx: Path,
    fake_obsidian_vault: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify Obsidian-first upload gate, /api/clis, /api/obsidian/*, .pptx direct write, and Golutra CLI SSE."""
    from ai_learning.agents.transport import (
        make_cli_meta_event,
        make_done_event,
        make_file_changed_event,
        make_status_event,
        make_token_event,
        make_tool_event,
    )
    import importlib

    web_app_module = importlib.import_module("ai_learning.web.app")

    # 1. GET /api/clis & GET /api/obsidian/status (initially unconnected)
    clis_resp = client.get("/api/clis")
    assert clis_resp.status_code == 200
    clis_data = clis_resp.json()
    assert "default_cli" in clis_data
    cli_ids = {c["id"] for c in clis_data["clis"]}
    assert {"claude", "codex", "agy", "gemini", "llm_api", "manual"}.issubset(cli_ids)

    status_before = client.get("/api/obsidian/status")
    assert status_before.status_code == 200
    st0 = status_before.json()
    assert st0["storage_mode"] == "obsidian_direct"
    assert st0["connected"] is False

    # 2. Obsidian-first upload gate MUST block upload with 400 before vault is connected!
    with synthetic_pptx.open("rb") as fh:
        blocked = client.post(
            "/api/books/upload",
            files={"file": ("第3章-事务与并发控制.pptx", fh, "application/octet-stream")},
            data={"subject": "数据库系统", "ocr_mode": "off", "render_pages": "false"},
        )
    assert blocked.status_code == 400
    assert "请先连接 Obsidian" in blocked.json()["detail"]

    # Auto-detect gracefully returns 400 when Obsidian desktop is not running
    monkeypatch.setattr(web_app_module, "get_active_obsidian_vault", lambda: None)
    auto_fail = client.post("/api/obsidian/connect", json={"auto_detect": True})
    assert auto_fail.status_code == 400
    assert "未能通过 Obsidian CLI" in auto_fail.json()["detail"]

    # 3. Connect to temporary mock Obsidian vault via POST /api/obsidian/connect
    conn_resp = client.post(
        "/api/obsidian/connect",
        json={
            "vault_path": str(fake_obsidian_vault),
            "vault_name": "MockStudyVault",
            "subdir": "AI复习笔记",
        },
    )
    assert conn_resp.status_code == 200, conn_resp.text
    conn_data = conn_resp.json()
    assert conn_data["status"]["connected"] is True
    assert conn_data["status"]["configured_vault_name"] == "MockStudyVault"
    assert conn_data["config"]["obsidian_connected"] is True
    assert conn_data["config"]["storage_mode"] == "obsidian_direct"
    assert (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").exists()

    # 4. Upload real .pptx once connected -> succeeds & routes straight into <vault>/AI复习笔记/数据库系统/
    with synthetic_pptx.open("rb") as fh:
        upload_resp = client.post(
            "/api/books/upload",
            files={"file": ("第3章-事务与并发控制.pptx", fh, "application/octet-stream")},
            data={
                "subject": "数据库系统",
                "source_kind": "auto",
                "ocr_mode": "off",
                "render_pages": "false",
            },
        )
    assert upload_resp.status_code == 200, upload_resp.text
    book = upload_resp.json()["book"]
    slug = book["slug"]
    assert book["source_kind"] == "slides"
    assert book["subject"] == "数据库系统"
    assert book["template_profile"] == "cs_engineering"
    assert book["chapters_total"] == 1
    assert book["has_moc"] is False
    assert book["obsidian_rel_dir"] == "AI复习笔记/数据库系统"
    note_filename = book["chapters"][0]["note_filename"]
    assert note_filename == "第3章-事务与并发控制.md"

    # Verify extracted figure was mirrored into Obsidian subject assets/
    assert len(book["chapters"][0]["figures"]) == 1
    fig_rel = book["chapters"][0]["figures"][0]
    assert (fake_obsidian_vault / "AI复习笔记" / "数据库系统" / fig_rel).exists()

    # 5. Direct Obsidian write via PUT /api/books/{slug}/notes/{filename} + MOC cascade
    direct_md = (
        "---\n"
        'title: "第3章 事务与并发控制"\n'
        'subject: "数据库系统"\n'
        "source_kind: slides\n"
        "mastery: 待复习\n"
        "tags:\n"
        "  - AI复习笔记/数据库系统\n"
        "---\n\n"
        "# 第3章 事务与并发控制\n\n"
        "涵盖 ACID、WAL、MVCC 与严格 2PL（Slide 1–2）。\n"
    )
    put_resp = client.put(f"/api/books/{slug}/notes/{note_filename}", json={"content": direct_md})
    assert put_resp.status_code == 200, put_resp.text
    put_data = put_resp.json()
    assert put_data["note"]["exists"] is True
    assert put_data["obsidian_sync"] is not None

    vault_subject_dir = fake_obsidian_vault / "AI复习笔记" / "数据库系统"
    direct_note_file = vault_subject_dir / note_filename
    assert direct_note_file.exists()
    assert not (vault_subject_dir / slug).exists()
    assert not (vault_subject_dir / "00-总览-MOC.md").exists()

    subj_moc_text = (vault_subject_dir / "00-数据库系统-MOC.md").read_text(encoding="utf-8")
    assert "[[第3章-事务与并发控制|第3章 事务与并发控制]]" in subj_moc_text
    dash_text = (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").read_text(
        encoding="utf-8"
    )
    assert "[[数据库系统/第3章-事务与并发控制|第3章 事务与并发控制]]" in dash_text

    # 6. POST /api/obsidian/open resolves exact vault-relative path cleanly
    monkeypatch.setattr(
        web_app_module,
        "open_in_obsidian",
        lambda rel_path, vault_name="": (True, f"Opened {rel_path} in {vault_name}"),
    )
    open_resp = client.post(
        "/api/obsidian/open",
        json={"book_slug": slug, "filename": note_filename},
    )
    assert open_resp.status_code == 200
    assert open_resp.json()["opened"] is True
    assert open_resp.json()["path"] == f"AI复习笔记/数据库系统/{note_filename}"

    # 7. Golutra-style CLI SSE stream + session persistence + post-write MOC refresh
    async def _fake_stream_cli_agent(**kwargs: Any):
        target_path: Path = kwargs["target_note_path"]
        updated_md = direct_md + "\n## 补充自测\n> [!question]- 为什么需要 Strict 2PL？\n> 防止级联回滚。\n"
        target_path.write_text(updated_md, encoding="utf-8")
        yield make_cli_meta_event("claude", "Claude Code", session_id="cli-sess-999", resumed=False)
        yield make_status_event("thinking", "正在分析 PPT 课件…")
        yield make_tool_event("Write", f"写入 {target_path.name}", status="running")
        yield make_tool_event("Write", f"写入 {target_path.name}", status="done")
        yield make_file_changed_event(target_path, target_path.name, updated_md)
        yield make_token_event("已融合 PPT 并直接更新 Obsidian 笔记。")
        yield make_done_event(
            text="已融合 PPT 并直接更新 Obsidian 笔记。",
            session_id="cli-sess-999",
            note_updated_on_disk=True,
        )

    monkeypatch.setattr(web_app_module, "stream_cli_agent", _fake_stream_cli_agent)
    cli_chat = client.post(
        f"/api/books/{slug}/chapters/ch01/chat",
        json={"message": "补充自测题", "cli_agent": "claude"},
    )
    assert cli_chat.status_code == 200
    events = _parse_sse(cli_chat.text)
    ev_names = [name for name, _ in events]
    assert ev_names == ["cli_meta", "status", "tool_event", "tool_event", "file_changed", "token", "done"]
    done_ev = events[-1][1]
    assert done_ev["session_id"] == "cli-sess-999"
    assert done_ev["note_updated_on_disk"] is True
    assert done_ev["message"]["cli_agent"] == "claude"
    assert len(done_ev["message"]["tool_events"]) == 2

    sessions_file = isolated_env / "data" / "books" / slug / "chats" / "ch01.sessions.json"
    assert json.loads(sessions_file.read_text(encoding="utf-8")) == {"claude": "cli-sess-999"}

    # 8. Cancel endpoint returns cleanly when idle
    cancel_resp = client.post(f"/api/books/{slug}/chapters/ch01/chat/cancel")
    assert cancel_resp.status_code == 200
    assert cancel_resp.json() == {"cancelled": False}


def test_full_book_chapter_notes_moc_obsidian_chat_and_media_flow(
    client: TestClient,
    isolated_env: Path,
    synthetic_stem_pdf: Path,
    fake_obsidian_vault: Path,
) -> None:
    # Exercise local_workspace mode -> later connect/sync Obsidian flow cleanly
    assert client.put("/api/config", json={"storage_mode": "local_workspace"}).status_code == 200

    # 1. Empty books list initially
    assert client.get("/api/books").json() == {"books": []}

    # 2. Upload synthetic STEM PDF (with RapidOCR auto + rendered pages)
    with synthetic_stem_pdf.open("rb") as fh:
        upload_resp = client.post(
            "/api/books/upload",
            files={"file": ("stem_sample.pdf", fh, "application/pdf")},
            data={
                "ocr_mode": "auto",
                "render_pages": "true",
                "chunk_pages": "15",
                "title": "高等数学与线性代数实战",
            },
        )
    assert upload_resp.status_code == 200, upload_resp.text
    book = upload_resp.json()["book"]
    slug = book["slug"]
    assert book["title"] == "高等数学与线性代数实战"
    assert book["page_count"] == 2
    assert book["ocr_pages_count"] == 1
    assert book["has_toc"] is True
    assert book["has_moc"] is True
    assert book["chapters_total"] == 2
    assert len(book["chapters"]) == 2

    ch01 = book["chapters"][0]
    ch02 = book["chapters"][1]
    assert ch01["chapter_id"] == "ch01"
    assert ch02["chapter_id"] == "ch02"

    # 3. GET /api/books & GET /api/books/{slug}
    books_resp = client.get("/api/books")
    assert books_resp.status_code == 200
    assert len(books_resp.json()["books"]) == 1
    assert books_resp.json()["books"][0]["slug"] == slug

    single_resp = client.get(f"/api/books/{slug}")
    assert single_resp.status_code == 200
    assert single_resp.json()["book"]["slug"] == slug
    assert client.get("/api/books/nonexistent-slug").status_code == 404

    # 4. GET /api/books/{slug}/chapters/{id}
    ch_resp = client.get(f"/api/books/{slug}/chapters/ch01")
    assert ch_resp.status_code == 200
    ch_data = ch_resp.json()
    assert ch_data["chapter"]["book_slug"] == slug
    assert ch_data["chapter"]["chapter"]["chapter_id"] == "ch01"
    assert ch_data["note"]["exists"] is False
    assert ch_data["chat_history"] == []
    assert client.get(f"/api/books/{slug}/chapters/ch99").status_code == 404

    # Verify scanned page 2 OCR came through chapter 2
    ch2_resp = client.get(f"/api/books/{slug}/chapters/ch02")
    assert ch2_resp.status_code == 200
    p2_ocr = ch2_resp.json()["chapter"]["pages"][0]["ocr_text"]
    assert "linear" in p2_ocr.lower() and "eigenvalues" in p2_ocr.lower()

    # 5. Notes GET/PUT & auto-sync check
    note_filename = ch01["note_filename"]
    note_markdown = (
        "---\n"
        'title: "第1章 微积分与极限"\n'
        "mastery: 待复习\n"
        "concepts:\n"
        "  - 极限\n"
        "  - 定积分\n"
        "---\n\n"
        "# 第1章 微积分与极限\n\n"
        "$$\\int_a^b f(x)\\,dx = F(b) - F(a)$$\n\n"
        "![[assets/p001_fig01.png]]\n"
    )
    put_resp = client.put(
        f"/api/books/{slug}/notes/{note_filename}",
        json={"content": note_markdown},
    )
    assert put_resp.status_code == 200
    put_data = put_resp.json()
    assert put_data["note"]["exists"] is True
    assert put_data["note"]["frontmatter"]["mastery"] == "待复习"
    assert put_data["obsidian_sync"] is None  # auto_sync not enabled yet

    get_note_resp = client.get(f"/api/books/{slug}/notes/{note_filename}")
    assert get_note_resp.status_code == 200
    assert "\\int_a^b" in get_note_resp.json()["note"]["content"]

    notes_list = client.get(f"/api/books/{slug}/notes").json()["notes"]
    filenames = {item["filename"] for item in notes_list}
    assert note_filename in filenames
    assert "00-总览-MOC.md" in filenames

    # 6. POST /api/books/{slug}/moc
    moc_resp = client.post(f"/api/books/{slug}/moc")
    assert moc_resp.status_code == 200
    moc_note = moc_resp.json()["note"]
    assert moc_note["filename"] == "00-总览-MOC.md"
    assert moc_note["exists"] is True
    assert "[[定积分]]" in moc_note["content"]
    assert moc_note["frontmatter"]["chapters_completed"] == 1

    # 7. POST /api/books/{slug}/sync-obsidian (400 unconfigured -> 200 with vault)
    unconfigured_sync = client.post(f"/api/books/{slug}/sync-obsidian")
    assert unconfigured_sync.status_code == 400

    bad_vault_sync = client.post(
        f"/api/books/{slug}/sync-obsidian",
        json={"vault_path": str(isolated_env / "missing_vault")},
    )
    assert bad_vault_sync.status_code == 400

    # Configure vault + auto_sync and verify explicit sync + auto-sync on note PUT
    client.put(
        "/api/config",
        json={
            "obsidian_vault_path": str(fake_obsidian_vault),
            "obsidian_subdir": "AI复习笔记",
            "auto_sync_obsidian": True,
        },
    )
    sync_resp = client.post(f"/api/books/{slug}/sync-obsidian")
    assert sync_resp.status_code == 200
    sync_data = sync_resp.json()["sync"]
    assert note_filename in sync_data["copied_notes"]
    assert "00-总览-MOC.md" in sync_data["copied_notes"]
    assert "assets/p001_fig01.png" in sync_data["copied_assets"]
    assert sync_data["subject"] == "未分类"
    assert sync_data["preserved_notes"] == []
    assert Path(sync_data["subject_moc_path"]) == (
        fake_obsidian_vault / "AI复习笔记" / "未分类" / "00-未分类-MOC.md"
    ).resolve()
    assert Path(sync_data["dashboard_path"]) == (
        fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md"
    ).resolve()
    assert (fake_obsidian_vault / "AI复习笔记" / "未分类" / slug / note_filename).exists()
    assert (fake_obsidian_vault / "AI复习笔记" / "未分类" / "00-未分类-MOC.md").exists()
    assert (fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md").exists()

    # Auto-sync triggers on note PUT
    auto_put = client.put(
        f"/api/books/{slug}/notes/{note_filename}",
        json={"content": note_markdown + "\n> [!tip] 已自动同步\n"},
    )
    assert auto_put.status_code == 200
    assert auto_put.json()["obsidian_sync"] is not None

    # 8. POST /api/books/{slug}/chapters/{id}/chat (Terminal Skill Collaboration Mode SSE)
    chat_resp = client.post(
        f"/api/books/{slug}/chapters/ch01/chat",
        json={
            "message": "请为本章补充 3 道折叠自测题",
            "selected_text": "∫_a^b f(x) dx",
            "mode": "terminal",
        },
    )
    assert chat_resp.status_code == 200
    assert "text/event-stream" in chat_resp.headers["content-type"]

    sse_events = _parse_sse(chat_resp.text)
    event_names = [name for name, _ in sse_events]
    assert event_names == ["terminal_prompt", "done"]

    tp_payload = sse_events[0][1]
    assert f"uv run study chapter {slug} ch01" in tp_payload["prompt"]
    assert "∫_a^b f(x) dx" in tp_payload["prompt"]
    assert tp_payload["message"]["role"] == "assistant"
    assert tp_payload["message"]["terminal_prompt"] == tp_payload["prompt"]

    done_payload = sse_events[1][1]
    assert done_payload["canvas_markdown"] is None
    assert done_payload["message"]["id"] == tp_payload["message"]["id"]

    # Chat history persisted and then cleared via DELETE
    ch_after_chat = client.get(f"/api/books/{slug}/chapters/ch01").json()
    assert len(ch_after_chat["chat_history"]) == 2
    assert ch_after_chat["chat_history"][0]["role"] == "user"
    assert ch_after_chat["chat_history"][1]["role"] == "assistant"

    clear_resp = client.delete(f"/api/books/{slug}/chapters/ch01/chat")
    assert clear_resp.status_code == 200
    assert clear_resp.json() == {"cleared": True}
    assert client.get(f"/api/books/{slug}/chapters/ch01").json()["chat_history"] == []

    # 9. Rendered PDF pages & extracted assets endpoints
    page_img = client.get(f"/api/books/{slug}/pages/page_0001.png")
    assert page_img.status_code == 200
    assert page_img.content.startswith(b"\x89PNG\r\n\x1a\n")
    assert client.get(f"/api/books/{slug}/pages/page_9999.png").status_code == 404

    asset_img = client.get(f"/api/books/{slug}/assets/p001_fig01.png")
    assert asset_img.status_code == 200
    assert asset_img.content.startswith(b"\x89PNG\r\n\x1a\n")
    assert client.get(f"/api/books/{slug}/assets/missing.png").status_code == 404

    # Fallback asset lookup from notes/<slug>/assets when not in data/books/<slug>/assets
    extra_asset = isolated_env / "notes" / slug / "assets" / "custom_diagram.png"
    extra_asset.write_bytes(asset_img.content)
    fallback_resp = client.get(f"/api/books/{slug}/assets/custom_diagram.png")
    assert fallback_resp.status_code == 200
    assert fallback_resp.content.startswith(b"\x89PNG\r\n\x1a\n")

    # 10. DELETE /api/books/{slug}
    del_resp = client.delete(f"/api/books/{slug}", params={"delete_notes": "true"})
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "slug": slug}
    assert not (isolated_env / "data" / "books" / slug).exists()
    assert not (isolated_env / "notes" / slug).exists()
    assert client.get(f"/api/books/{slug}").status_code == 404


def test_taxonomy_upload_patch_and_hierarchical_preserved_sync(
    client: TestClient,
    synthetic_stem_pdf: Path,
    fake_obsidian_vault: Path,
) -> None:
    """Verify /api/taxonomy, upload with subject/course, PATCH /api/books/{slug}, and safe Obsidian sync."""
    # Exercise local_workspace -> sync-obsidian preservation flow
    assert client.put("/api/config", json={"storage_mode": "local_workspace"}).status_code == 200

    # 1. GET /api/taxonomy returns concrete subjects and 3 discipline templates
    tax_resp = client.get("/api/taxonomy")
    assert tax_resp.status_code == 200
    tax = tax_resp.json()
    assert "数据库系统" in tax["subjects"]
    assert "线性代数" in tax["subjects"]
    assert "高等数学" in tax["subjects"]
    assert "未分类" in tax["subjects"]
    tpl_ids = {t["id"] for t in tax["templates"]}
    assert tpl_ids == {"stem_math", "cs_engineering", "concept_memory"}
    assert all(t.get("label") and t.get("desc") for t in tax["templates"])

    # 2. POST /api/books/upload with concrete subject & optional sub-topic (auto-infers cs_engineering)
    with synthetic_stem_pdf.open("rb") as fh:
        upload_resp = client.post(
            "/api/books/upload",
            files={"file": ("db_book.pdf", fh, "application/pdf")},
            data={
                "ocr_mode": "off",
                "render_pages": "false",
                "title": "数据库系统概念",
                "subject": "数据库系统",
                "course": "期末冲刺",
                "template_profile": "",
            },
        )
    assert upload_resp.status_code == 200, upload_resp.text
    book = upload_resp.json()["book"]
    slug = book["slug"]
    assert book["subject"] == "数据库系统"
    assert book["course"] == "期末冲刺"
    assert book["template_profile"] == "cs_engineering"

    # 3. PATCH /api/books/{slug} updates subject/course/template_profile and refreshes MOC
    bad_tpl = client.patch(f"/api/books/{slug}", json={"template_profile": "unknown_tpl"})
    assert bad_tpl.status_code == 400
    assert client.patch("/api/books/no-such-book", json={"subject": "线性代数"}).status_code == 404

    patch_resp = client.patch(
        f"/api/books/{slug}",
        json={
            "title": "线性代数精讲",
            "subject": "线性代数",
            "course": "",
            "template_profile": "stem_math",
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    patched_book = patch_resp.json()["book"]
    assert patched_book["title"] == "线性代数精讲"
    assert patched_book["subject"] == "线性代数"
    assert patched_book["course"] == ""
    assert patched_book["template_profile"] == "stem_math"

    moc_after_patch = client.get(f"/api/books/{slug}/notes/00-总览-MOC.md").json()["note"]
    assert moc_after_patch["frontmatter"]["subject"] == "线性代数"
    assert moc_after_patch["frontmatter"]["course"] == ""
    assert moc_after_patch["frontmatter"]["template_profile"] == "stem_math"

    # 4. Save chapter note, sync to Obsidian, simulate Obsidian handwritten edit, and re-sync
    note_filename = patched_book["chapters"][0]["note_filename"]
    note_v1 = (
        "---\n"
        'title: "第1章 矩阵与特征值"\n'
        'subject: "线性代数"\n'
        "mastery: 待复习\n"
        "---\n\n"
        "# 第1章 矩阵与特征值\n\n"
        "AI v1 内容：特征方程 $\\det(A - \\lambda I) = 0$。\n\n"
        "## 个人批注与错题补充\n\n"
        "<!-- user-notes:start -->\n"
        "> [!todo] 再次同步时将自动保留此区块。\n"
        "<!-- user-notes:end -->\n"
    )
    assert client.put(f"/api/books/{slug}/notes/{note_filename}", json={"content": note_v1}).status_code == 200

    client.put(
        "/api/config",
        json={
            "obsidian_vault_path": str(fake_obsidian_vault),
            "obsidian_subdir": "AI复习笔记",
            "auto_sync_obsidian": False,
        },
    )

    sync1 = client.post(f"/api/books/{slug}/sync-obsidian")
    assert sync1.status_code == 200, sync1.text
    s1 = sync1.json()["sync"]
    assert s1["subject"] == "线性代数"
    assert s1["course"] == ""
    assert s1["preserved_notes"] == []
    assert Path(s1["target_dir"]) == (fake_obsidian_vault / "AI复习笔记" / "线性代数" / slug).resolve()
    assert Path(s1["subject_moc_path"]) == (
        fake_obsidian_vault / "AI复习笔记" / "线性代数" / "00-线性代数-MOC.md"
    ).resolve()
    assert Path(s1["dashboard_path"]) == (
        fake_obsidian_vault / "AI复习笔记" / "00-学习总览-Dashboard.md"
    ).resolve()

    # User edits synced note directly inside Obsidian Vault
    vault_note = Path(s1["target_dir"]) / note_filename
    vault_note.write_text(
        note_v1.replace("mastery: 待复习", "mastery: 已掌握").replace(
            "> [!todo] 再次同步时将自动保留此区块。",
            "- 我的批注：实对称矩阵必可正交对角化！",
        ),
        encoding="utf-8",
    )

    # AI updates local note and user clicks sync again
    note_v2 = note_v1.replace("AI v1 内容", "AI v2 深化内容")
    assert client.put(f"/api/books/{slug}/notes/{note_filename}", json={"content": note_v2}).status_code == 200

    sync2 = client.post(
        f"/api/books/{slug}/sync-obsidian",
        json={"preserve_user_edits": True},
    )
    assert sync2.status_code == 200, sync2.text
    s2 = sync2.json()["sync"]
    assert s2["preserved_notes"] == [note_filename]
    assert Path(s2["subject_moc_path"]).exists()
    assert Path(s2["dashboard_path"]).exists()

    final_vault_text = vault_note.read_text(encoding="utf-8")
    assert "AI v2 深化内容" in final_vault_text
    assert "mastery: 已掌握" in final_vault_text
    assert "实对称矩阵必可正交对角化" in final_vault_text


def test_static_spa_serving_and_api_404(client: TestClient, isolated_env: Path) -> None:
    # Build a minimal SPA bundle in isolated web/dist
    dist_dir = isolated_env / "web" / "dist"
    (dist_dir / "assets").mkdir(parents=True, exist_ok=True)
    (dist_dir / "index.html").write_text(
        "<!doctype html><html><body><div id='root'>SPA</div></body></html>",
        encoding="utf-8",
    )
    (dist_dir / "assets" / "bundle.js").write_text("console.log('ok');", encoding="utf-8")

    root_resp = client.get("/")
    assert root_resp.status_code == 200
    assert "<div id='root'>SPA</div>" in root_resp.text

    js_resp = client.get("/assets/bundle.js")
    assert js_resp.status_code == 200
    assert "console.log('ok');" in js_resp.text

    # Client-side SPA route falls back to index.html
    spa_route = client.get("/books/calculus/ch01")
    assert spa_route.status_code == 200
    assert "<div id='root'>SPA</div>" in spa_route.text

    # Missing static assets and unknown API routes return 404
    assert client.get("/assets/does-not-exist.js").status_code == 404
    assert client.get("/api/does-not-exist").status_code == 404


def test_real_built_frontend_spa_is_served() -> None:
    """Verify the actual built Vite bundle in `web/dist` is served cleanly at `/`."""
    real_dist = get_project_root() / "web" / "dist" / "index.html"
    assert real_dist.is_file(), f"Expected built frontend bundle at {real_dist}"

    with TestClient(create_app()) as real_client:
        resp = real_client.get("/")
        assert resp.status_code == 200
        assert "<!doctype html>" in resp.text.lower() or "<html" in resp.text.lower()
        assert 'id="root"' in resp.text


def test_cmd_serve_configures_graceful_shutdown_and_reload_dirs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify `study serve` sets `timeout_graceful_shutdown=2` and scopes `reload_dirs` to `src/ai_learning`."""
    import uvicorn

    import ai_learning
    from ai_learning.cli import cmd_serve

    recorded: list[tuple[tuple[Any, ...], dict[str, Any]]] = []

    def _fake_run(*args: Any, **kwargs: Any) -> None:
        recorded.append((args, kwargs))

    monkeypatch.setattr(uvicorn, "run", _fake_run)
    expected_pkg_dir = str(Path(ai_learning.__file__).resolve().parent)

    cmd_serve(host="127.0.0.1", port=8143, reload=True)
    cmd_serve(host="0.0.0.0", port=8000, reload=False)

    assert len(recorded) == 2

    args_reload, kwargs_reload = recorded[0]
    assert args_reload == ("ai_learning.web.app:app",)
    assert kwargs_reload["host"] == "127.0.0.1"
    assert kwargs_reload["port"] == 8143
    assert kwargs_reload["reload"] is True
    assert kwargs_reload["timeout_graceful_shutdown"] == 2
    assert kwargs_reload["reload_dirs"] == [expected_pkg_dir]

    args_prod, kwargs_prod = recorded[1]
    assert args_prod == ("ai_learning.web.app:app",)
    assert kwargs_prod["host"] == "0.0.0.0"
    assert kwargs_prod["port"] == 8000
    assert kwargs_prod["reload"] is False
    assert kwargs_prod["timeout_graceful_shutdown"] == 2
    assert kwargs_prod["reload_dirs"] is None


def test_uvicorn_exit_hook_unblocks_sse_stream_immediately(isolated_env: Path) -> None:
    """Verify Uvicorn `handle_exit` sets `shutdown_event` and closes `/api/events` SSE in < 0.5s with 0 leaked tasks."""
    import asyncio
    import importlib
    import signal
    import time

    import uvicorn

    web_app = importlib.import_module("ai_learning.web.app")

    class _DummyRequest:
        def __init__(self, application: Any) -> None:
            self.app = application

        async def is_disconnected(self) -> bool:
            return False

    async def _exercise() -> None:
        # Calling the installer repeatedly must remain idempotent.
        web_app._install_uvicorn_exit_hook()
        wrapped_before = uvicorn.Server.handle_exit
        web_app._install_uvicorn_exit_hook()
        assert uvicorn.Server.handle_exit is wrapped_before

        application = create_app()
        notes_dir = isolated_env / "notes"
        books_dir = isolated_env / "data" / "books"
        loop = asyncio.get_running_loop()

        async with web_app._lifespan(application):
            shutdown_event = application.state.shutdown_event
            assert not shutdown_event.is_set()
            assert (loop, shutdown_event) in web_app._ACTIVE_SHUTDOWN_EVENTS

            stream = web_app._multiplex_sse_events(
                _DummyRequest(application),  # type: ignore[arg-type]
                notes_dir,
                books_dir,
                application.state.job_manager,
            )
            first_chunk = await stream.__anext__()
            assert first_chunk == ": connected\n\n"

            remaining_chunks: list[str] = []

            async def _drain() -> None:
                async for chunk in stream:
                    remaining_chunks.append(chunk)

            consumer_task = asyncio.create_task(_drain())
            # Allow awatch + _pump_jobs + out_queue waiters to fully settle into waiting state.
            await asyncio.sleep(0.08)

            dummy_server = uvicorn.Server(uvicorn.Config(application))
            t0 = time.monotonic()
            dummy_server.handle_exit(signal.SIGTERM, None)

            await asyncio.wait_for(consumer_task, timeout=0.5)
            elapsed = time.monotonic() - t0

            assert dummy_server.should_exit is True
            assert shutdown_event.is_set() is True
            assert elapsed < 0.5, f"SSE stream took too long to close after handle_exit: {elapsed:.3f}s"

            # Verify zero stray background tasks remain on the event loop.
            current = asyncio.current_task()
            pending = [t for t in asyncio.all_tasks() if t is not current and not t.done()]
            assert pending == [], f"Unexpected pending tasks after SSE shutdown: {pending}"

        assert (loop, shutdown_event) not in web_app._ACTIVE_SHUTDOWN_EVENTS

    asyncio.run(_exercise())
