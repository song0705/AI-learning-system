"""Configuration management for AI Learning System."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from pydantic import BaseModel, Field


class AppConfig(BaseModel):
    """Runtime settings persisted in `.study-config.json` with `.env` defaults."""

    obsidian_vault_path: str = Field(default="", description="Absolute path to local Obsidian vault")
    obsidian_vault_name: str = Field(default="", description="Obsidian vault name for Obsidian CLI")
    obsidian_subdir: str = Field(default="AI复习笔记", description="Subfolder inside the Obsidian vault")
    storage_mode: Literal["obsidian_direct", "local_workspace"] = Field(
        default="obsidian_direct",
        description="Storage mode: write directly into Obsidian vault or local workspace",
    )
    auto_sync_obsidian: bool = Field(default=False, description="Auto-sync note saves to Obsidian vault")
    default_cli_agent: str = Field(
        default="auto",
        description="Default local CLI agent driver (auto/claude/codex/agy/gemini/llm_api/manual)",
    )
    cli_models: dict[str, str] = Field(
        default_factory=dict,
        description="Per-CLI selected model overrides (empty/absent means follow CLI local default)",
    )
    llm_base_url: str = Field(default="", description="OpenAI-compatible base URL")
    llm_api_key: str = Field(default="", description="API key for optional Web UI streaming chat")
    llm_model: str = Field(default="", description="Model name for Web UI streaming chat")
    default_ocr_mode: Literal["auto", "always", "off"] = Field(default="auto")
    render_dpi: int = Field(default=160, ge=72, le=300)


def get_project_root(start: Path | None = None) -> Path:
    """Locate the repository root containing `pyproject.toml`."""
    env_root = os.environ.get("STUDY_PROJECT_ROOT")
    if env_root:
        return Path(env_root).expanduser().resolve()

    cur = (start or Path.cwd()).resolve()
    for candidate in (cur, *cur.parents):
        if (candidate / "pyproject.toml").exists():
            return candidate
    # Fallback relative to this source file (`src/ai_learning/config.py`)
    pkg_root = Path(__file__).resolve().parents[2]
    if (pkg_root / "pyproject.toml").exists():
        return pkg_root
    return cur


def get_paths(project_root: Path | None = None) -> dict[str, Path]:
    """Return canonical workspace paths."""
    root = get_project_root(project_root)
    return {
        "root": root,
        "books_dir": root / "data" / "books",
        "notes_dir": root / "notes",
        "config_file": root / ".study-config.json",
        "web_dist_dir": root / "web" / "dist",
    }


def load_config(project_root: Path | None = None) -> AppConfig:
    """Load config from `.env` + environment variables, overlaid with `.study-config.json`."""
    paths = get_paths(project_root)
    env_file = paths["root"] / ".env"
    if env_file.exists():
        load_dotenv(env_file, override=False)

    raw_storage_mode = os.environ.get("STORAGE_MODE", "").strip()
    storage_mode = (
        raw_storage_mode
        if raw_storage_mode in ("obsidian_direct", "local_workspace")
        else "obsidian_direct"
    )

    data: dict[str, object] = {
        "obsidian_vault_path": os.environ.get("OBSIDIAN_VAULT_PATH", ""),
        "obsidian_vault_name": os.environ.get("OBSIDIAN_VAULT_NAME", ""),
        "obsidian_subdir": os.environ.get("OBSIDIAN_SUBDIR", "AI复习笔记") or "AI复习笔记",
        "storage_mode": storage_mode,
        "auto_sync_obsidian": os.environ.get("AUTO_SYNC_OBSIDIAN", "").lower() in {"1", "true", "yes"},
        "default_cli_agent": os.environ.get("DEFAULT_CLI_AGENT", "auto") or "auto",
        "llm_base_url": os.environ.get("LLM_BASE_URL", ""),
        "llm_api_key": os.environ.get("LLM_API_KEY", ""),
        "llm_model": os.environ.get("LLM_MODEL", ""),
    }

    cfg_file = paths["config_file"]
    if cfg_file.exists():
        try:
            saved = json.loads(cfg_file.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                data.update({k: v for k, v in saved.items() if v is not None})
        except (json.JSONDecodeError, OSError):
            pass

    return AppConfig.model_validate(data)


def save_config(cfg: AppConfig, project_root: Path | None = None) -> AppConfig:
    """Persist config changes to `.study-config.json`."""
    paths = get_paths(project_root)
    paths["config_file"].write_text(
        json.dumps(cfg.model_dump(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return cfg


def public_config_view(cfg: AppConfig) -> dict[str, object]:
    """Return a frontend-safe config dictionary with masked API key and vault validation."""
    vault = Path(cfg.obsidian_vault_path).expanduser() if cfg.obsidian_vault_path.strip() else None
    try:
        vault_exists = bool(vault and vault.exists() and vault.is_dir())
        is_obsidian_vault = bool(vault_exists and (vault / ".obsidian").exists()) if vault else False
    except OSError:
        vault_exists = False
        is_obsidian_vault = False

    key = cfg.llm_api_key.strip()
    masked_key = f"{key[:4]}...{key[-4:]}" if len(key) > 10 else ("***" if key else "")
    llm_configured = bool(cfg.llm_model.strip() and (cfg.llm_base_url.strip() or key))

    return {
        "obsidian_vault_path": cfg.obsidian_vault_path,
        "obsidian_vault_name": cfg.obsidian_vault_name,
        "obsidian_subdir": cfg.obsidian_subdir,
        "storage_mode": cfg.storage_mode,
        "auto_sync_obsidian": cfg.auto_sync_obsidian,
        "default_cli_agent": cfg.default_cli_agent,
        "cli_models": dict(cfg.cli_models),
        "vault_exists": vault_exists,
        "obsidian_connected": vault_exists,
        "is_obsidian_vault": is_obsidian_vault,
        "llm_base_url": cfg.llm_base_url,
        "llm_model": cfg.llm_model,
        "llm_api_key_masked": masked_key,
        "llm_has_key": bool(key),
        "llm_configured": llm_configured,
        "default_ocr_mode": cfg.default_ocr_mode,
        "render_dpi": cfg.render_dpi,
    }
