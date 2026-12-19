"""Unit and API tests for CLI model discovery, persistence, flag forwarding, and runtime extraction."""

from __future__ import annotations

import importlib
import json
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_learning.agents.drivers import (
    build_cli_command,
    detect_available_clis,
    inspect_agy_models,
    inspect_claude_models,
    inspect_codex_models,
    inspect_gemini_models,
    parse_agy_models_output,
    parse_agy_stream_line,
    parse_claude_stream_line,
    parse_codex_stream_line,
    parse_gemini_stream_line,
    resolve_driver_model_info,
)
from ai_learning.config import AppConfig
from ai_learning.web.app import create_app


# ---------------------------------------------------------------------------
# 1. `parse_agy_models_output`
# ---------------------------------------------------------------------------


def test_parse_agy_models_output_handles_ansi_spinner_and_ignores_noise() -> None:
    raw = (
        "\x1b[?25l⠋ Fetching available models...\r"
        "⠙ Fetching available models...\r"
        "\x1b[2K\x1b[?25h"
        "I0410 10:22:01.123456 9981 main.cc:42] diagnostic glog line\n"
        "Available models:\n"
        "ID                             NAME\n"
        "-----------------------------  -----------------------------\n"
        "  * gemini-4-neon-high         Gemini 4 Neon (High)\n"
        "gemini-4-neon-xhigh            Gemini 4 Neon (Extra High)\n"
        "claude-sonnet-4-6\t\tClaude Sonnet 4.6\n"
        "GEMINI-4-NEON-HIGH             Duplicate Should Be Ignored\n"
        "WARNING: proceeding, even though sandbox is enabled\n"
        "Error: transient network glitch\n"
        "Failed to load optional provider\n"
        "Usage: agy models [flags]\n"
        "   -- stack trace --\n"
        "(1) attached stack trace\n"
        "| table | border | noise\n"
        "model:                         Should Ignore Colon Id\n"
    )

    parsed = parse_agy_models_output(raw)
    assert parsed == [
        {"id": "gemini-4-neon-high", "label": "Gemini 4 Neon (High)"},
        {"id": "gemini-4-neon-xhigh", "label": "Gemini 4 Neon (Extra High)"},
        {"id": "claude-sonnet-4-6", "label": "Claude Sonnet 4.6"},
    ]
    assert parse_agy_models_output("") == []


# ---------------------------------------------------------------------------
# 2. `inspect_codex_models`
# ---------------------------------------------------------------------------


def test_inspect_codex_models_reads_config_toml_and_models_cache(tmp_path: Path) -> None:
    codex_dir = tmp_path / ".codex"
    codex_dir.mkdir(parents=True)

    (codex_dir / "config.toml").write_text(
        'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "xhigh"\n',
        encoding="utf-8",
    )

    cache_models: list[dict[str, Any]] = [
        {"slug": "gpt-6.2-astra", "display_name": "GPT-6.2 Astra"},
        {"slug": "gpt-6.2-sol", "display_name": "gpt-6.2-sol"},
        {"slug": "secret-internal", "display_name": "Hidden Model", "visibility": "hide"},
    ]
    for idx in range(20):
        cache_models.append({"slug": f"gpt-extra-{idx:02d}", "display_name": f"GPT Extra {idx:02d}"})

    (codex_dir / "models_cache.json").write_text(
        json.dumps({"models": cache_models}, ensure_ascii=False),
        encoding="utf-8",
    )

    default_model, available = inspect_codex_models(home_dir=tmp_path)

    assert default_model == "gpt-6.2-sol"
    # Capped at 16 entries, default placed first with reasoning effort appended cleanly
    assert len(available) == 16
    assert available[0] == {"id": "gpt-6.2-sol", "label": "gpt-6.2-sol (xhigh)"}
    assert available[1] == {"id": "gpt-6.2-astra", "label": "GPT-6.2 Astra"}
    assert all(m["id"] != "secret-internal" for m in available)


def test_inspect_codex_models_profile_override_and_missing_files(tmp_path: Path) -> None:
    # Missing directory degrades cleanly
    assert inspect_codex_models(home_dir=tmp_path) == ("", [])

    codex_dir = tmp_path / ".codex"
    codex_dir.mkdir(parents=True)
    (codex_dir / "config.toml").write_text(
        'model = "gpt-6.1"\n'
        'profile = "deep"\n'
        "[profiles.deep]\n"
        'model = "gpt-6.2-sol"\n'
        'model_reasoning_effort = "high"\n',
        encoding="utf-8",
    )

    default_model, available = inspect_codex_models(home_dir=tmp_path)
    assert default_model == "gpt-6.2-sol"
    assert available == [{"id": "gpt-6.2-sol", "label": "gpt-6.2-sol (high)"}]


# ---------------------------------------------------------------------------
# 3. `inspect_claude_models`
# ---------------------------------------------------------------------------


def test_inspect_claude_models_reads_settings_and_appends_standard_aliases(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ANTHROPIC_MODEL", raising=False)

    claude_dir = tmp_path / ".claude"
    claude_dir.mkdir(parents=True)
    (claude_dir / "settings.json").write_text(
        json.dumps(
            {
                "model": "claude-sonnet-4-6",
                "availableModels": [
                    "claude-sonnet-4-6",
                    {"id": "claude-opus-4-6", "label": "Claude Opus 4.6"},
                    "sonnet",
                ],
            }
        ),
        encoding="utf-8",
    )

    default_model, available = inspect_claude_models(home_dir=tmp_path)
    assert default_model == "claude-sonnet-4-6"
    ids = [m["id"] for m in available]
    assert ids[0] == "claude-sonnet-4-6"
    assert "claude-opus-4-6" in ids
    assert {"sonnet", "opus", "haiku"}.issubset(set(ids))
    # No duplicate entries for claude-sonnet-4-6 or sonnet
    assert len(ids) == len(set(i.lower() for i in ids))
    by_id = {m["id"]: m["label"] for m in available}
    assert by_id["claude-opus-4-6"] == "Claude Opus 4.6"
    assert by_id["sonnet"] == "Claude Sonnet"
    assert by_id["opus"] == "Claude Opus"
    assert by_id["haiku"] == "Claude Haiku"


def test_inspect_claude_models_env_fallback_and_account_default(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ANTHROPIC_MODEL", raising=False)
    default_empty, avail_empty = inspect_claude_models(home_dir=tmp_path)
    assert default_empty == ""
    assert [m["id"] for m in avail_empty] == ["sonnet", "opus", "haiku"]

    monkeypatch.setenv("ANTHROPIC_MODEL", "opus")
    default_env, avail_env = inspect_claude_models(home_dir=tmp_path)
    assert default_env == "opus"
    assert avail_env[0] == {"id": "opus", "label": "Claude Opus"}


# ---------------------------------------------------------------------------
# 4. `inspect_agy_models` & `inspect_gemini_models`
# ---------------------------------------------------------------------------


def test_inspect_agy_models_maps_display_name_to_id_and_populates_list(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    agy_dir = tmp_path / ".gemini" / "antigravity-cli"
    agy_dir.mkdir(parents=True)
    (agy_dir / "settings.json").write_text(
        json.dumps({"model": "Gemini 4 Neon (High)"}),
        encoding="utf-8",
    )

    drivers_mod = importlib.import_module("ai_learning.agents.drivers")

    fake_stdout = (
        "\x1b[?25l⠋ Fetching available models...\r\x1b[2K"
        "gemini-4-neon-high             Gemini 4 Neon (High)\n"
        "gemini-4-neon-xhigh            Gemini 4 Neon (Extra High)\n"
        "claude-sonnet-4-6              Claude Sonnet 4.6\n"
    )

    def _fake_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        assert cmd[-1] == "models"
        return SimpleNamespace(stdout=fake_stdout, stderr="", returncode=0)

    monkeypatch.setattr(drivers_mod.shutil, "which", lambda name: "/usr/local/bin/agy" if name == "agy" else None)
    monkeypatch.setattr(drivers_mod.subprocess, "run", _fake_run)

    default_id, available = inspect_agy_models(home_dir=tmp_path, refresh=True)
    assert default_id == "gemini-4-neon-high"
    assert available == [
        {"id": "gemini-4-neon-high", "label": "Gemini 4 Neon (High)"},
        {"id": "gemini-4-neon-xhigh", "label": "Gemini 4 Neon (Extra High)"},
        {"id": "claude-sonnet-4-6", "label": "Claude Sonnet 4.6"},
    ]


def test_inspect_agy_models_degrades_gracefully_on_subprocess_error(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    agy_dir = tmp_path / ".gemini" / "antigravity-cli"
    agy_dir.mkdir(parents=True)
    (agy_dir / "settings.json").write_text(
        json.dumps({"defaultModel": "Gemini 4 Neon (High)"}),
        encoding="utf-8",
    )

    drivers_mod = importlib.import_module("ai_learning.agents.drivers")

    def _fail_run(*args: Any, **kwargs: Any) -> Any:
        raise subprocess.TimeoutExpired(cmd=["agy", "models"], timeout=8.0)

    monkeypatch.setattr(drivers_mod.subprocess, "run", _fail_run)

    default_id, available = inspect_agy_models(home_dir=tmp_path, refresh=True)
    assert default_id == "Gemini 4 Neon (High)"
    assert available == [{"id": "Gemini 4 Neon (High)", "label": "Gemini 4 Neon (High)"}]


def test_inspect_gemini_models_reads_settings_and_suggestions(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    gemini_dir = tmp_path / ".gemini"
    gemini_dir.mkdir(parents=True)
    (gemini_dir / "settings.json").write_text(
        json.dumps({"model": "gemini-2.5-pro"}),
        encoding="utf-8",
    )

    default_model, available = inspect_gemini_models(home_dir=tmp_path)
    assert default_model == "gemini-2.5-pro"
    assert available[0] == {"id": "gemini-2.5-pro", "label": "Gemini 2.5 Pro"}
    assert "gemini-2.5-flash" in [m["id"] for m in available]


# ---------------------------------------------------------------------------
# 5. Command Builders (`--model` / `-m` forwarding vs omission)
# ---------------------------------------------------------------------------


def test_build_cli_command_forwards_or_omits_model_flag_for_all_clis(tmp_path: Path) -> None:
    proj_root = tmp_path / "repo"
    proj_root.mkdir()
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir()

    # Claude
    claude_with = build_cli_command(
        "claude", project_root=proj_root, add_dirs=[vault_dir], model="claude-sonnet-4-6"
    )
    assert "--model" in claude_with
    assert claude_with[claude_with.index("--model") + 1] == "claude-sonnet-4-6"

    claude_empty = build_cli_command("claude", project_root=proj_root, model="   ")
    assert "--model" not in claude_empty

    # Codex (new exec)
    codex_with = build_cli_command(
        "codex", project_root=proj_root, add_dirs=[vault_dir], model="gpt-6.2-sol"
    )
    assert "-m" in codex_with
    assert codex_with[codex_with.index("-m") + 1] == "gpt-6.2-sol"
    assert codex_with[-1] == "-"

    codex_empty = build_cli_command("codex", project_root=proj_root, model="")
    assert "-m" not in codex_empty

    # Codex (resume)
    codex_resume_with = build_cli_command(
        "codex", project_root=proj_root, session_id="thr_xyz", model="gpt-6.2-astra"
    )
    assert codex_resume_with[:3] == ["codex", "exec", "resume"]
    assert "-m" in codex_resume_with
    assert codex_resume_with[codex_resume_with.index("-m") + 1] == "gpt-6.2-astra"
    assert codex_resume_with[-2:] == ["thr_xyz", "-"]

    codex_resume_empty = build_cli_command(
        "codex", project_root=proj_root, session_id="thr_xyz", model=""
    )
    assert "-m" not in codex_resume_empty

    # Antigravity (agy)
    agy_with = build_cli_command(
        "agy", project_root=proj_root, add_dirs=[vault_dir], model="gemini-4-neon-xhigh"
    )
    assert "--model" in agy_with
    assert agy_with[agy_with.index("--model") + 1] == "gemini-4-neon-xhigh"

    agy_empty = build_cli_command("agy", project_root=proj_root, model="")
    assert "--model" not in agy_empty

    # Gemini
    gemini_with = build_cli_command("gemini", project_root=proj_root, model="gemini-2.5-pro")
    assert "--model" in gemini_with
    assert gemini_with[gemini_with.index("--model") + 1] == "gemini-2.5-pro"

    gemini_empty = build_cli_command("gemini", project_root=proj_root, model="")
    assert "--model" not in gemini_empty


# ---------------------------------------------------------------------------
# 6. Runtime NDJSON Model Extraction
# ---------------------------------------------------------------------------


def test_runtime_ndjson_extracts_model_into_cli_meta_events() -> None:
    # 1. Claude system init event
    claude_state: dict[str, Any] = {}
    claude_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "system",
                "subtype": "init",
                "session_id": "claude-sess-m1",
                "model": "claude-sonnet-4-6",
            }
        ),
        state=claude_state,
    )
    meta_evts = [e for e in claude_evts if e.event == "cli_meta"]
    assert len(meta_evts) == 1
    assert meta_evts[0].data["cli"] == "claude"
    assert meta_evts[0].data["session_id"] == "claude-sess-m1"
    assert meta_evts[0].data["model"] == "claude-sonnet-4-6"
    assert meta_evts[0].data["cli_model"] == "claude-sonnet-4-6"
    assert claude_state["model"] == "claude-sonnet-4-6"

    # Claude message_start with a different model updates cli_meta
    msg_start_evts = parse_claude_stream_line(
        json.dumps(
            {
                "type": "stream_event",
                "event": {
                    "type": "message_start",
                    "message": {"model": "claude-opus-4-6"},
                },
            }
        ),
        state=claude_state,
    )
    assert any(
        e.event == "cli_meta" and e.data["model"] == "claude-opus-4-6"
        for e in msg_start_evts
    )

    # 2. Codex thread.started with model
    codex_state: dict[str, Any] = {}
    codex_evts = parse_codex_stream_line(
        json.dumps({"type": "thread.started", "thread_id": "thr_99", "model": "gpt-6.2-sol"}),
        state=codex_state,
    )
    assert any(
        e.event == "cli_meta"
        and e.data["cli"] == "codex"
        and e.data["model"] == "gpt-6.2-sol"
        and e.data["session_id"] == "thr_99"
        for e in codex_evts
    )

    # 3. Agy NDJSON with model
    agy_state: dict[str, Any] = {}
    agy_evts = parse_agy_stream_line(
        json.dumps(
            {
                "conversation_id": "agy-c1",
                "model": "gemini-4-neon-high",
                "delta": "推导完成",
            }
        ),
        state=agy_state,
    )
    assert any(
        e.event == "cli_meta"
        and e.data["cli"] == "agy"
        and e.data["model"] == "gemini-4-neon-high"
        for e in agy_evts
    )

    # 4. Gemini init with model
    gem_state: dict[str, Any] = {}
    gem_evts = parse_gemini_stream_line(
        json.dumps({"type": "init", "session_id": "gem-1", "model": "gemini-2.5-pro"}),
        state=gem_state,
    )
    assert any(
        e.event == "cli_meta"
        and e.data["cli"] == "gemini"
        and e.data["model"] == "gemini-2.5-pro"
        for e in gem_evts
    )


# ---------------------------------------------------------------------------
# 7. Isolated API Tests: `GET /api/clis` & `PUT /api/config` (`cli_models`)
# ---------------------------------------------------------------------------


@pytest.fixture
def isolated_cli_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[TestClient, Path]:
    project_root = tmp_path / "workspace"
    (project_root / "data" / "books").mkdir(parents=True, exist_ok=True)
    (project_root / "notes").mkdir(parents=True, exist_ok=True)

    fake_home = tmp_path / "home"
    (fake_home / ".codex").mkdir(parents=True)
    (fake_home / ".codex" / "config.toml").write_text(
        'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "xhigh"\n',
        encoding="utf-8",
    )
    (fake_home / ".codex" / "models_cache.json").write_text(
        json.dumps(
            {
                "models": [
                    {"slug": "gpt-6.2-sol", "display_name": "gpt-6.2-sol"},
                    {"slug": "gpt-6.2-astra", "display_name": "GPT-6.2 Astra"},
                ]
            }
        ),
        encoding="utf-8",
    )

    (fake_home / ".claude").mkdir(parents=True)
    (fake_home / ".claude" / "settings.json").write_text(
        json.dumps({"model": "sonnet", "availableModels": ["sonnet", "opus"]}),
        encoding="utf-8",
    )

    (fake_home / ".gemini" / "antigravity-cli").mkdir(parents=True)
    (fake_home / ".gemini" / "antigravity-cli" / "settings.json").write_text(
        json.dumps({"model": "Gemini 4 Neon (High)"}),
        encoding="utf-8",
    )

    monkeypatch.setenv("STUDY_PROJECT_ROOT", str(project_root))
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
        "ANTHROPIC_MODEL",
        "GEMINI_MODEL",
    ):
        monkeypatch.delenv(var, raising=False)

    drivers_mod = importlib.import_module("ai_learning.agents.drivers")
    monkeypatch.setattr(drivers_mod, "_resolve_home_dir", lambda home_dir=None: Path(home_dir) if home_dir is not None else fake_home)
    monkeypatch.setattr(drivers_mod, "_AGY_MODELS_CACHE", {})

    fake_agy_stdout = (
        "gemini-4-neon-high             Gemini 4 Neon (High)\n"
        "gemini-4-neon-xhigh            Gemini 4 Neon (Extra High)\n"
    )

    def _fake_run(cmd: list[str], **kwargs: Any) -> SimpleNamespace:
        if cmd and cmd[-1] == "models":
            return SimpleNamespace(stdout=fake_agy_stdout, stderr="", returncode=0)
        return SimpleNamespace(stdout="1.0.0\n", stderr="", returncode=0)

    monkeypatch.setattr(
        drivers_mod.shutil,
        "which",
        lambda name: f"/usr/local/bin/{name}" if name in {"claude", "codex", "agy"} else None,
    )
    monkeypatch.setattr(drivers_mod.subprocess, "run", _fake_run)

    with TestClient(create_app()) as client:
        yield client, project_root


def test_api_clis_and_config_cli_models_persistence(
    isolated_cli_client: tuple[TestClient, Path],
) -> None:
    client, project_root = isolated_cli_client

    # 1. Initial GET /api/clis reflects detected local defaults & available lists
    resp = client.get("/api/clis")
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["cli_models"] == {}

    by_id = {c["id"]: c for c in payload["clis"]}
    codex = by_id["codex"]
    assert codex["default_model"] == "gpt-6.2-sol"
    assert codex["default_model_label"] == "gpt-6.2-sol (xhigh)"
    assert codex["selected_model"] == "gpt-6.2-sol"
    assert codex["selected_model_label"] == "gpt-6.2-sol (xhigh)"
    assert codex["supports_model_select"] is True
    assert [m["id"] for m in codex["available_models"]] == ["gpt-6.2-sol", "gpt-6.2-astra"]

    agy = by_id["agy"]
    assert agy["default_model"] == "gemini-4-neon-high"
    assert agy["default_model_label"] == "Gemini 4 Neon (High)"
    assert agy["selected_model"] == "gemini-4-neon-high"
    assert len(agy["available_models"]) == 2

    claude = by_id["claude"]
    assert claude["default_model"] == "sonnet"
    assert claude["default_model_label"] == "Claude Sonnet"
    assert {"sonnet", "opus", "haiku"}.issubset({m["id"] for m in claude["available_models"]})

    assert by_id["manual"]["supports_model_select"] is False
    assert by_id["llm_api"]["supports_model_select"] is False

    # 2. PUT /api/config persists cli_models override for codex
    put_resp = client.put("/api/config", json={"cli_models": {"codex": "gpt-6.2-astra"}})
    assert put_resp.status_code == 200
    assert put_resp.json()["cli_models"] == {"codex": "gpt-6.2-astra"}

    # Persisted on disk in isolated workspace
    saved_cfg = json.loads((project_root / ".study-config.json").read_text(encoding="utf-8"))
    assert saved_cfg["cli_models"] == {"codex": "gpt-6.2-astra"}

    # Reflected in GET /api/config
    cfg_resp = client.get("/api/config")
    assert cfg_resp.status_code == 200
    assert cfg_resp.json()["cli_models"] == {"codex": "gpt-6.2-astra"}

    # Reflected in GET /api/clis (and refresh=true works cleanly)
    clis_after = client.get("/api/clis?refresh=true")
    assert clis_after.status_code == 200
    after_data = clis_after.json()
    assert after_data["cli_models"] == {"codex": "gpt-6.2-astra"}
    codex_after = {c["id"]: c for c in after_data["clis"]}["codex"]
    assert codex_after["default_model"] == "gpt-6.2-sol"
    assert codex_after["selected_model"] == "gpt-6.2-astra"
    assert codex_after["selected_model_label"] == "GPT-6.2 Astra"

    # 3. Merging another CLI model preserves codex, and empty string resets codex back to local default
    put_merge = client.put("/api/config", json={"cli_models": {"claude": "opus"}})
    assert put_merge.status_code == 200
    assert put_merge.json()["cli_models"] == {"codex": "gpt-6.2-astra", "claude": "opus"}

    put_reset = client.put("/api/config", json={"cli_models": {"codex": ""}})
    assert put_reset.status_code == 200
    assert put_reset.json()["cli_models"] == {"claude": "opus"}

    codex_reset = {c["id"]: c for c in client.get("/api/clis").json()["clis"]}["codex"]
    assert codex_reset["selected_model"] == "gpt-6.2-sol"
    assert codex_reset["selected_model_label"] == "gpt-6.2-sol (xhigh)"

    # 4. resolve_driver_model_info omits CLI flag when following default, forwards when overridden
    cfg_default = AppConfig(cli_models={})
    flag_def, disp_def, lbl_def = resolve_driver_model_info("codex", cfg_default)
    assert flag_def == ""
    assert disp_def == "gpt-6.2-sol"
    assert lbl_def == "gpt-6.2-sol (xhigh)"

    cfg_override = AppConfig(cli_models={"codex": "gpt-6.2-astra"})
    flag_ovr, disp_ovr, lbl_ovr = resolve_driver_model_info("codex", cfg_override)
    assert flag_ovr == "gpt-6.2-astra"
    assert disp_ovr == "gpt-6.2-astra"
    assert lbl_ovr == "GPT-6.2 Astra"

    # Explicit per-turn requested_model overrides saved config
    flag_req, disp_req, lbl_req = resolve_driver_model_info(
        "agy", cfg_override, requested_model="gemini-4-neon-xhigh"
    )
    assert flag_req == "gemini-4-neon-xhigh"
    assert disp_req == "gemini-4-neon-xhigh"
    assert lbl_req == "Gemini 4 Neon (Extra High)"


def test_detect_available_clis_respects_cli_models_override(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    drivers_mod = importlib.import_module("ai_learning.agents.drivers")
    monkeypatch.setattr(
        drivers_mod,
        "inspect_codex_models",
        lambda home_dir=None: (
            "gpt-6.2-sol",
            [
                {"id": "gpt-6.2-sol", "label": "gpt-6.2-sol (xhigh)"},
                {"id": "gpt-6.2-astra", "label": "GPT-6.2 Astra"},
            ],
        ),
    )
    monkeypatch.setattr(
        drivers_mod,
        "inspect_agy_models",
        lambda home_dir=None, refresh=False: ("", []),
    )
    monkeypatch.setattr(
        drivers_mod,
        "inspect_claude_models",
        lambda home_dir=None: ("", [{"id": "sonnet", "label": "Claude Sonnet"}]),
    )
    monkeypatch.setattr(
        drivers_mod,
        "inspect_gemini_models",
        lambda home_dir=None: ("", []),
    )

    cfg = AppConfig(cli_models={"codex": "custom-model-v9"})
    by_id = {d["id"]: d for d in detect_available_clis(cfg)}
    assert by_id["codex"]["selected_model"] == "custom-model-v9"
    assert by_id["codex"]["selected_model_label"] == "custom-model-v9"
    assert by_id["codex"]["default_model"] == "gpt-6.2-sol"
