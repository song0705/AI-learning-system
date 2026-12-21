"""Multi-CLI driver registry, NDJSON message extractors, adaptive prompt builder,
and unified Golutra-style streaming runner for Claude Code, OpenAI Codex,
Antigravity CLI, and Gemini CLI.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import time
import tomllib
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

from ai_learning.agents.context_router import ContextPack, _tokenize_lexical, build_precision_context_pack
from ai_learning.agents.transport import (
    ActiveProcessRegistry,
    ChangeTracker,
    CliEvent,
    DirectoryChangeTracker,
    DispatchLease,
    SessionDispatchGate,
    active_processes,
    make_cli_meta_event,
    make_done_event,
    make_error_event,
    make_file_changed_event,
    make_status_event,
    make_token_event,
    make_tool_event,
    run_cli_subprocess,
    session_dispatch_gate,
    strip_ansi,
)
from ai_learning.config import AppConfig
from ai_learning.learning_harness import build_mode_prompt_overlay, normalize_thread_mode
from ai_learning.teaching import TEACHING_RULE, get_subject_supplement_path
from ai_learning.pdf_pipeline.extractor import (
    BookMetadata,
    ChapterMeta,
    PageContent,
    infer_template_profile,
    sanitize_filename,
)

logger = logging.getLogger(__name__)

# Cache probed CLI versions keyed by resolved executable path so `/api/clis` is fast.
_VERSION_CACHE: dict[str, str] = {}

# In-memory TTL cache for `agy models` output (300s for valid results, 15s for transient failures).
_AGY_MODELS_CACHE_TTL_SECONDS = 300.0
_AGY_MODELS_EMPTY_CACHE_TTL_SECONDS = 15.0
_AGY_MODELS_CACHE: dict[str, tuple[float, list[dict[str, str]]]] = {}

_GLOG_LINE_RE = re.compile(r"^[IWEF]\d{4}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+")
_CODEX_WARN_RE = re.compile(r"^WARNING:\s+proceeding,\s+even though", re.IGNORECASE)
_AGY_MODEL_ROW_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._:/-]{1,127})(?:\s{2,}|\t+)(.+)$")
_AGY_NOISE_PREFIXES: tuple[str, ...] = (
    "error:",
    "warning:",
    "warn:",
    "info:",
    "debug:",
    "fatal:",
    "failed to",
    "fetching ",
    "wraps:",
    "error types:",
    "usage:",
    "available models",
    "attached stack trace",
    "-- stack trace",
)
_AGY_SKIP_IDS: frozenset[str] = frozenset(
    {
        "id",
        "model",
        "models",
        "name",
        "slug",
        "error",
        "warning",
        "warn",
        "info",
        "debug",
        "fatal",
        "wraps",
        "usage",
    }
)

_CLAUDE_STANDARD_MODELS: tuple[dict[str, str], ...] = (
    {"id": "sonnet", "label": "Claude Sonnet"},
    {"id": "opus", "label": "Claude Opus"},
    {"id": "haiku", "label": "Claude Haiku"},
)
_CLAUDE_ALIAS_LABELS: dict[str, str] = {
    entry["id"]: entry["label"] for entry in _CLAUDE_STANDARD_MODELS
}

_GEMINI_STANDARD_MODELS: tuple[dict[str, str], ...] = (
    {"id": "gemini-2.5-pro", "label": "Gemini 2.5 Pro"},
    {"id": "gemini-2.5-flash", "label": "Gemini 2.5 Flash"},
    {"id": "gemini-2.0-flash", "label": "Gemini 2.0 Flash"},
)
_GEMINI_KNOWN_LABELS: dict[str, str] = {
    entry["id"]: entry["label"] for entry in _GEMINI_STANDARD_MODELS
}

_CLI_DEFAULT_MODEL_FALLBACK_LABELS: dict[str, str] = {
    "claude": "默认模型 (Claude 账号)",
    "codex": "默认模型 (Codex 本机)",
    "agy": "默认模型 (Antigravity)",
    "gemini": "默认模型 (Gemini CLI)",
}

CLI_DRIVER_SPECS: tuple[dict[str, Any], ...] = (
    {
        "id": "claude",
        "name": "Claude Code",
        "command": "claude",
        "supports_resume": True,
        "description": "本地 Claude Code CLI，支持读取课件/截图并直接按规范写入 Obsidian 笔记",
    },
    {
        "id": "codex",
        "name": "OpenAI Codex",
        "command": "codex",
        "supports_resume": True,
        "description": "本地 OpenAI Codex CLI，支持非交互式工作区分析与 Obsidian 笔记写入",
    },
    {
        "id": "agy",
        "name": "Antigravity CLI",
        "command": "agy",
        "supports_resume": True,
        "description": "本地 Antigravity CLI，支持多模态公式核对与仓库内置 Skill 协作",
    },
    {
        "id": "gemini",
        "name": "Gemini CLI",
        "command": "gemini",
        "supports_resume": True,
        "description": "本地 Gemini CLI，支持长上下文课件整理与流式笔记生成",
    },
)

LOCAL_CLI_IDS: frozenset[str] = frozenset(spec["id"] for spec in CLI_DRIVER_SPECS)

CLI_LABELS: dict[str, str] = {
    **{spec["id"]: spec["name"] for spec in CLI_DRIVER_SPECS},
    "llm_api": "云端 / Ollama API",
    "manual": "仅生成 Skill 指令（手动复制）",
}

SOURCE_KIND_LABELS: dict[str, str] = {
    "slides": "单章 PPT / 课件",
    "single_chapter": "单章讲义 / 论文 PDF",
    "textbook": "整本教材（多章节）",
}

_WORKBENCH_SAFETY_GUARD = (
    "**严禁修改工作台自身源码**：你在工作台内只负责读写 Obsidian 笔记目录与阅读 `data/books/` 资料，"
    "禁止修改本仓库的 `src/`、`web/`、`tests/`、`.agents/` 代码或配置文件（改动 `src/` 会立刻触发后端热重载并掐断当前对话流导致前端报 network error）；"
    "若发现工作台本身存在 Bug，仅在回复中向用户说明，绝不自行改动工作台源码。"
)

_WRITING_QUALITY_RULE = TEACHING_RULE + "\n" + _WORKBENCH_SAFETY_GUARD
_WRITING_QUALITY_COMPACT = TEACHING_RULE + "\n" + _WORKBENCH_SAFETY_GUARD


# ---------------------------------------------------------------------------
# CLI Detection & Selection
# ---------------------------------------------------------------------------


def _probe_cli_version(binary_path: str) -> str:
    """Safely probe `<binary> --version` with a short timeout and cache the result."""
    if binary_path in _VERSION_CACHE:
        return _VERSION_CACHE[binary_path]

    hint = ""
    try:
        proc = subprocess.run(
            [binary_path, "--version"],
            capture_output=True,
            text=True,
            timeout=2.0,
            check=False,
        )
        raw_out = (proc.stdout or "") + "\n" + (proc.stderr or "")
        for line in strip_ansi(raw_out).splitlines():
            clean = line.strip()
            if not clean or _CODEX_WARN_RE.match(clean) or _GLOG_LINE_RE.match(clean):
                continue
            if clean.lower().startswith("error:"):
                continue
            hint = clean[:48]
            break
    except (OSError, subprocess.SubprocessError):
        hint = ""

    _VERSION_CACHE[binary_path] = hint
    return hint


def _resolve_home_dir(home_dir: Path | None = None) -> Path | None:
    if home_dir is not None:
        return Path(home_dir)
    try:
        return Path.home()
    except (OSError, RuntimeError):
        return None


def _normalize_model_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", value.strip().lower())


def _read_json_file_safe(path: Path) -> Any:
    try:
        if not path.is_file():
            return None
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def _extract_string_model_value(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        for key in ("id", "slug", "name", "model", "default"):
            inner = value.get(key)
            if isinstance(inner, str) and inner.strip():
                return inner.strip()
    return ""


def parse_agy_models_output(raw: str) -> list[dict[str, str]]:
    """Parse two-column `agy models` output into `[{'id': ..., 'label': ...}]`.

    Strips ANSI escape sequences and CR spinner updates (e.g. `Fetching available models...`),
    and ignores blank, glog, stack-trace, table-header, and error lines.
    """
    if not raw:
        return []

    cleaned_raw = strip_ansi(raw).replace("\r\n", "\n")
    models: list[dict[str, str]] = []
    seen_ids: set[str] = set()

    for line in cleaned_raw.split("\n"):
        # Handle terminal CR spinner overwrites on the same line by scanning segments.
        segments = [seg.strip() for seg in line.split("\r") if seg.strip()]
        for seg in segments:
            # Strip optional leading active bullet markers (`* `, `• `, `✓ `, `→ `)
            candidate = re.sub(r"^[*•✓→]\s+", "", seg).strip()
            if not candidate:
                continue
            if _GLOG_LINE_RE.match(candidate) or _CODEX_WARN_RE.match(candidate):
                continue

            lower = candidate.lower()
            if any(lower.startswith(prefix) for prefix in _AGY_NOISE_PREFIXES):
                continue
            if "fetching available models" in lower:
                continue
            if candidate.startswith(("|", "(", "-", "[")):
                continue

            match = _AGY_MODEL_ROW_RE.match(candidate)
            if not match:
                continue

            model_id = match.group(1).strip()
            label = " ".join(match.group(2).strip().split())
            if not model_id or not label:
                continue
            if model_id.endswith(":"):
                continue
            if model_id.lower() in _AGY_SKIP_IDS:
                continue
            if set(model_id) <= {"-", "_", "="} or set(label) <= {"-", "_", "="}:
                continue
            if label.lower() in {"name", "label", "description", "display name", "title"}:
                continue

            key = model_id.lower()
            if key in seen_ids:
                continue
            seen_ids.add(key)
            models.append({"id": model_id, "label": label})

    return models


def inspect_agy_models(
    home_dir: Path | None = None,
    refresh: bool = False,
) -> tuple[str, list[dict[str, str]]]:
    """Discover Antigravity CLI default model and available models cleanly."""
    base_home = _resolve_home_dir(home_dir)
    raw_default = ""
    if base_home is not None:
        settings = _read_json_file_safe(base_home / ".gemini" / "antigravity-cli" / "settings.json")
        if isinstance(settings, dict):
            raw_default = _extract_string_model_value(
                settings.get("model") or settings.get("defaultModel")
            )

    use_cache = home_dir is None
    cache_key = "__default__"
    models: list[dict[str, str]] | None = None

    if use_cache and not refresh:
        cached = _AGY_MODELS_CACHE.get(cache_key)
        if cached is not None:
            cached_ts, cached_models = cached
            ttl = (
                _AGY_MODELS_CACHE_TTL_SECONDS
                if cached_models
                else _AGY_MODELS_EMPTY_CACHE_TTL_SECONDS
            )
            if (time.monotonic() - cached_ts) < ttl:
                models = [dict(m) for m in cached_models]

    if models is None:
        parsed_models: list[dict[str, str]] = []
        try:
            agy_bin = shutil.which("agy") or "agy"
            proc_env = os.environ.copy()
            proc_env["NO_COLOR"] = "1"
            proc_env["FORCE_COLOR"] = "0"
            proc = subprocess.run(
                [agy_bin, "models"],
                capture_output=True,
                text=True,
                timeout=8.0,
                check=False,
                env=proc_env,
            )
            parsed_models = parse_agy_models_output(proc.stdout or "")
            if not parsed_models and proc.stderr:
                parsed_models = parse_agy_models_output(proc.stderr)
        except (OSError, subprocess.SubprocessError):
            parsed_models = []

        if use_cache:
            _AGY_MODELS_CACHE[cache_key] = (
                time.monotonic(),
                [dict(m) for m in parsed_models],
            )
        models = parsed_models

    # Map display name (e.g. "Gemini 4 Neon (High)") cleanly to matching model ID.
    default_id = raw_default
    if raw_default and models:
        raw_lower = raw_default.lower()
        raw_norm = _normalize_model_key(raw_default)
        matched_id = ""
        for entry in models:
            if entry["id"].lower() == raw_lower:
                matched_id = entry["id"]
                break
        if not matched_id:
            for entry in models:
                if entry["label"].strip().lower() == raw_lower:
                    matched_id = entry["id"]
                    break
        if not matched_id and raw_norm:
            for entry in models:
                if (
                    _normalize_model_key(entry["id"]) == raw_norm
                    or _normalize_model_key(entry["label"]) == raw_norm
                ):
                    matched_id = entry["id"]
                    break
        if matched_id:
            default_id = matched_id
        else:
            models = [{"id": raw_default, "label": raw_default}, *models]
    elif raw_default and not models:
        models = [{"id": raw_default, "label": raw_default}]

    return default_id, models


def inspect_codex_models(
    home_dir: Path | None = None,
) -> tuple[str, list[dict[str, str]]]:
    """Read Codex CLI local default model from `~/.codex/config.toml` and cached slugs."""
    base_home = _resolve_home_dir(home_dir)
    default_model = ""
    reasoning_effort = ""

    if base_home is not None:
        config_toml_path = base_home / ".codex" / "config.toml"
        try:
            if config_toml_path.is_file():
                toml_data = tomllib.loads(config_toml_path.read_text(encoding="utf-8"))
                if isinstance(toml_data, dict):
                    default_model = _extract_string_model_value(toml_data.get("model"))
                    raw_effort = toml_data.get("model_reasoning_effort")
                    if isinstance(raw_effort, str):
                        reasoning_effort = raw_effort.strip()

                    profile_name = toml_data.get("profile")
                    profiles = toml_data.get("profiles")
                    if isinstance(profile_name, str) and isinstance(profiles, dict):
                        prof = profiles.get(profile_name)
                        if isinstance(prof, dict):
                            prof_model = _extract_string_model_value(prof.get("model"))
                            if prof_model:
                                default_model = prof_model
                            prof_effort = prof.get("model_reasoning_effort")
                            if isinstance(prof_effort, str) and prof_effort.strip():
                                reasoning_effort = prof_effort.strip()
        except (OSError, ValueError, tomllib.TOMLDecodeError):
            pass

    cached_entries: list[dict[str, str]] = []
    if base_home is not None:
        raw_cache = _read_json_file_safe(base_home / ".codex" / "models_cache.json")
        raw_items: list[Any] = []
        if isinstance(raw_cache, dict):
            candidate_list = raw_cache.get("models")
            if not isinstance(candidate_list, list):
                candidate_list = raw_cache.get("data")
            if isinstance(candidate_list, list):
                raw_items = candidate_list
        elif isinstance(raw_cache, list):
            raw_items = raw_cache

        seen_cached: set[str] = set()
        for item in raw_items:
            slug = ""
            label = ""
            visibility = ""
            if isinstance(item, str):
                slug = item.strip()
                label = slug
            elif isinstance(item, dict):
                slug = str(item.get("slug") or item.get("id") or "").strip()
                visibility = str(item.get("visibility") or "").strip().lower()
                label = (
                    str(
                        item.get("display_name")
                        or item.get("label")
                        or item.get("name")
                        or slug
                    ).strip()
                    or slug
                )
            if not slug:
                continue
            if visibility == "hide" and slug.lower() != default_model.lower():
                continue
            key = slug.lower()
            if key in seen_cached:
                continue
            seen_cached.add(key)
            cached_entries.append({"id": slug, "label": label})

    models: list[dict[str, str]] = []
    seen_out: set[str] = set()
    if default_model:
        matched_label = next(
            (e["label"] for e in cached_entries if e["id"].lower() == default_model.lower()),
            default_model,
        )
        if reasoning_effort and f"({reasoning_effort})" not in matched_label:
            default_label = f"{matched_label} ({reasoning_effort})"
        else:
            default_label = matched_label
        models.append({"id": default_model, "label": default_label})
        seen_out.add(default_model.lower())

    for entry in cached_entries:
        key = entry["id"].lower()
        if key in seen_out:
            continue
        seen_out.add(key)
        models.append(entry)
        if len(models) >= 16:
            break

    return default_model, models[:16]


def inspect_claude_models(
    home_dir: Path | None = None,
) -> tuple[str, list[dict[str, str]]]:
    """Read Claude Code configured default/available models alongside standard aliases."""
    base_home = _resolve_home_dir(home_dir)
    default_model = ""
    configured_entries: list[dict[str, str]] = []

    if base_home is not None:
        settings = _read_json_file_safe(base_home / ".claude" / "settings.json")
        if isinstance(settings, dict):
            default_model = _extract_string_model_value(settings.get("model"))
            if not default_model and isinstance(settings.get("env"), dict):
                default_model = _extract_string_model_value(
                    settings["env"].get("ANTHROPIC_MODEL")
                )

            raw_avail = settings.get("availableModels")
            if isinstance(raw_avail, list):
                for item in raw_avail:
                    if isinstance(item, str) and item.strip():
                        mid = item.strip()
                        label = _CLAUDE_ALIAS_LABELS.get(mid.lower(), mid)
                        configured_entries.append({"id": mid, "label": label})
                    elif isinstance(item, dict):
                        mid = _extract_string_model_value(
                            item.get("id") or item.get("model") or item.get("name")
                        )
                        if mid:
                            lbl = str(
                                item.get("label") or item.get("display_name") or ""
                            ).strip() or _CLAUDE_ALIAS_LABELS.get(mid.lower(), mid)
                            configured_entries.append({"id": mid, "label": lbl})

    if not default_model:
        default_model = os.environ.get("ANTHROPIC_MODEL", "").strip()

    models: list[dict[str, str]] = []
    seen_ids: set[str] = set()

    if default_model:
        matched_lbl = next(
            (e["label"] for e in configured_entries if e["id"].lower() == default_model.lower()),
            _CLAUDE_ALIAS_LABELS.get(default_model.lower(), default_model),
        )
        models.append({"id": default_model, "label": matched_lbl})
        seen_ids.add(default_model.lower())

    for entry in configured_entries:
        key = entry["id"].lower()
        if key not in seen_ids:
            seen_ids.add(key)
            models.append(entry)

    for std in _CLAUDE_STANDARD_MODELS:
        key = std["id"].lower()
        if key not in seen_ids:
            seen_ids.add(key)
            models.append(dict(std))

    return default_model, models


def inspect_gemini_models(
    home_dir: Path | None = None,
) -> tuple[str, list[dict[str, str]]]:
    """Read Gemini CLI configured default model alongside standard Gemini suggestions."""
    base_home = _resolve_home_dir(home_dir)
    default_model = ""

    if base_home is not None:
        settings = _read_json_file_safe(base_home / ".gemini" / "settings.json")
        if isinstance(settings, dict):
            default_model = _extract_string_model_value(settings.get("model"))

    if not default_model:
        default_model = os.environ.get("GEMINI_MODEL", "").strip()

    models: list[dict[str, str]] = []
    seen_ids: set[str] = set()

    if default_model:
        label = _GEMINI_KNOWN_LABELS.get(default_model.lower(), default_model)
        models.append({"id": default_model, "label": label})
        seen_ids.add(default_model.lower())

    for std in _GEMINI_STANDARD_MODELS:
        key = std["id"].lower()
        if key not in seen_ids:
            seen_ids.add(key)
            models.append(dict(std))

    return default_model, models


def _resolve_model_entry(
    candidate: str,
    available_models: list[dict[str, str]],
) -> tuple[str, str]:
    """Resolve a model ID or display name against `available_models`, returning `(model_id, label)`.

    Prefers exact ID match, then exact display-label match, then normalized-key match.
    Falls back cleanly to `(candidate, candidate)` when no known entry matches.
    """
    clean = (candidate or "").strip()
    if not clean:
        return "", ""
    if not available_models:
        return clean, clean

    lower = clean.lower()
    for entry in available_models:
        eid = (entry.get("id") or "").strip()
        if eid and eid.lower() == lower:
            elabel = (entry.get("label") or "").strip() or eid
            return eid, elabel

    for entry in available_models:
        elabel = (entry.get("label") or "").strip()
        if elabel and elabel.lower() == lower:
            eid = (entry.get("id") or "").strip() or clean
            return eid, elabel

    norm = _normalize_model_key(clean)
    if norm:
        for entry in available_models:
            eid = (entry.get("id") or "").strip()
            elabel = (entry.get("label") or "").strip()
            if (eid and _normalize_model_key(eid) == norm) or (
                elabel and _normalize_model_key(elabel) == norm
            ):
                resolved_id = eid or clean
                return resolved_id, elabel or resolved_id

    return clean, clean


def _find_model_label(model_id: str, available_models: list[dict[str, str]]) -> str:
    clean = (model_id or "").strip()
    if not clean:
        return ""
    resolved_id, resolved_label = _resolve_model_entry(clean, available_models)
    if resolved_label and (resolved_label != clean or resolved_id != clean):
        return resolved_label
    target = clean.lower()
    for entry in available_models:
        if entry.get("id", "").strip().lower() == target:
            return entry.get("label", "").strip() or clean
    return ""


def _inspect_driver_models(
    driver_id: str,
    *,
    refresh_models: bool = False,
    home_dir: Path | None = None,
) -> tuple[str, list[dict[str, str]]]:
    if driver_id == "agy":
        return inspect_agy_models(home_dir=home_dir, refresh=refresh_models)
    if driver_id == "codex":
        return inspect_codex_models(home_dir=home_dir)
    if driver_id == "claude":
        return inspect_claude_models(home_dir=home_dir)
    if driver_id == "gemini":
        return inspect_gemini_models(home_dir=home_dir)
    return "", []


def _format_driver_model_fields(
    driver_id: str,
    cfg: AppConfig | None = None,
    *,
    refresh_models: bool = False,
    home_dir: Path | None = None,
) -> dict[str, Any]:
    default_model, available_models = _inspect_driver_models(
        driver_id,
        refresh_models=refresh_models,
        home_dir=home_dir,
    )
    fallback_default_label = _CLI_DEFAULT_MODEL_FALLBACK_LABELS.get(
        driver_id, f"默认模型 ({driver_id})"
    )
    if default_model:
        default_model, resolved_default_label = _resolve_model_entry(
            default_model, available_models
        )
        default_model_label = resolved_default_label or default_model or fallback_default_label
    else:
        default_model_label = fallback_default_label

    override = ""
    if cfg is not None and isinstance(cfg.cli_models, dict):
        override = str(cfg.cli_models.get(driver_id, "") or "").strip()

    if override:
        selected_model, selected_model_label = _resolve_model_entry(
            override, available_models
        )
    else:
        selected_model = default_model
        selected_model_label = default_model_label

    return {
        "default_model": default_model,
        "default_model_label": default_model_label,
        "selected_model": selected_model,
        "selected_model_label": selected_model_label,
        "available_models": available_models,
        "supports_model_select": driver_id in LOCAL_CLI_IDS,
    }


def resolve_driver_model_info(
    driver_id: str,
    cfg: AppConfig | None = None,
    requested_model: str = "",
    *,
    refresh_models: bool = False,
) -> tuple[str, str, str]:
    """Resolve `(cli_model_flag, display_model, display_model_label)` for a single CLI invocation.

    - `cli_model_flag`: non-empty only when an explicit override was requested or saved in
      `cfg.cli_models`, so empty means omit `--model` / `-m` and follow the CLI's native default.
    - `display_model`: exact model ID to surface in UI/metadata (explicit override or local default).
    - `display_model_label`: human-readable label for UI trace bars & chat message captions.
    """
    agent = (driver_id or "").strip().lower()
    if agent == "llm_api":
        llm_model = cfg.llm_model.strip() if cfg is not None else ""
        return llm_model, llm_model, llm_model
    if agent not in LOCAL_CLI_IDS:
        return "", "", ""

    fields = _format_driver_model_fields(agent, cfg, refresh_models=refresh_models)
    available_models: list[dict[str, str]] = fields["available_models"]

    explicit = (requested_model or "").strip()
    if not explicit and cfg is not None and isinstance(cfg.cli_models, dict):
        explicit = str(cfg.cli_models.get(agent, "") or "").strip()

    if explicit:
        resolved_id, resolved_label = _resolve_model_entry(explicit, available_models)
        return resolved_id, resolved_id, resolved_label

    return "", str(fields["default_model"]), str(fields["default_model_label"])


def detect_available_clis(
    cfg: AppConfig | None = None,
    refresh_models: bool = False,
) -> list[dict[str, Any]]:
    """Detect installed local CLI agents, their detected/selected models, plus API & manual fallback."""
    drivers: list[dict[str, Any]] = []

    for spec in CLI_DRIVER_SPECS:
        resolved = shutil.which(spec["command"])
        installed = resolved is not None
        version_hint = _probe_cli_version(resolved) if resolved else ""
        model_fields = _format_driver_model_fields(
            spec["id"],
            cfg,
            refresh_models=refresh_models,
        )
        drivers.append(
            {
                "id": spec["id"],
                "name": spec["name"],
                "command": spec["command"],
                "installed": installed,
                "version_hint": version_hint,
                "supports_resume": spec["supports_resume"],
                "description": spec["description"],
                **model_fields,
            }
        )

    llm_configured = bool(
        cfg is not None
        and cfg.llm_model.strip()
        and (cfg.llm_base_url.strip() or cfg.llm_api_key.strip())
    )
    llm_model = cfg.llm_model.strip() if (cfg and llm_configured) else ""
    drivers.append(
        {
            "id": "llm_api",
            "name": "云端 / Ollama API",
            "command": "",
            "installed": llm_configured,
            "version_hint": llm_model,
            "supports_resume": False,
            "description": "使用已配置的 OpenAI 兼容 API 或本地 Ollama 模型流式生成",
            "default_model": llm_model,
            "default_model_label": llm_model or "未配置模型",
            "selected_model": llm_model,
            "selected_model_label": llm_model or "未配置模型",
            "available_models": ([{"id": llm_model, "label": llm_model}] if llm_model else []),
            "supports_model_select": False,
        }
    )

    drivers.append(
        {
            "id": "manual",
            "name": "仅生成 Skill 指令（手动复制）",
            "command": "",
            "installed": True,
            "version_hint": "",
            "supports_resume": False,
            "description": "不启动本地子进程，生成完整 Skill 协作指令供手动粘贴到任意终端",
            "default_model": "",
            "default_model_label": "手动粘贴到任意终端",
            "selected_model": "",
            "selected_model_label": "手动粘贴到任意终端",
            "available_models": [],
            "supports_model_select": False,
        }
    )
    return drivers


def resolve_effective_cli(
    requested_cli: str,
    cfg: AppConfig,
    *,
    legacy_mode: str = "auto",
) -> str:
    """Resolve the active execution driver from per-turn choice, legacy mode, and config."""
    req = (requested_cli or "").strip().lower()
    mode = (legacy_mode or "auto").strip().lower()

    if req in ("manual", "terminal"):
        return "manual"
    if req in ("llm_api", "llm"):
        return "llm_api"
    if req in LOCAL_CLI_IDS:
        return req

    # No explicit per-turn cli_agent (or "auto") -> respect legacy mode if explicitly set.
    if mode == "terminal":
        return "manual"
    if mode == "llm":
        return "llm_api"

    installed_map: dict[str, bool] = {
        spec["id"]: shutil.which(spec["command"]) is not None for spec in CLI_DRIVER_SPECS
    }
    installed_map["llm_api"] = bool(
        cfg.llm_model.strip() and (cfg.llm_base_url.strip() or cfg.llm_api_key.strip())
    )
    installed_map["manual"] = True

    configured_default = (getattr(cfg, "default_cli_agent", "auto") or "auto").strip().lower()
    if configured_default and configured_default != "auto":
        if configured_default == "manual":
            return "manual"
        if installed_map.get(configured_default):
            return configured_default

    for candidate in ("claude", "codex", "agy", "gemini", "llm_api"):
        if installed_map.get(candidate):
            return candidate
    return "manual"


# ---------------------------------------------------------------------------
# Tool Summary Helpers
# ---------------------------------------------------------------------------


def _truncate(text: str, max_len: int = 72) -> str:
    compact = " ".join(text.strip().split())
    if len(compact) <= max_len:
        return compact
    return compact[: max_len - 1] + "…"


def _extract_path_hint(tool_input: Any) -> str:
    if not isinstance(tool_input, dict):
        return ""
    for key in (
        "file_path",
        "path",
        "target_file",
        "TargetFile",
        "AbsolutePath",
        "absolute_path",
        "Path",
        "filename",
        "file",
    ):
        val = tool_input.get(key)
        if isinstance(val, str) and val.strip():
            return Path(val.strip()).name or val.strip()
    return ""


def _summarize_tool(tool_name: str, tool_input: Any = None) -> str:
    """Build a crisp Chinese summary for a tool call shown in the UI trace bar."""
    lower = (tool_name or "tool").strip().lower()
    path_hint = _extract_path_hint(tool_input)

    if lower in ("read", "read_file", "view_file", "cat", "open_file"):
        return f"读取 {path_hint}" if path_hint else "读取课件与参考文件"
    if lower in ("write", "write_file", "write_to_file", "create_file", "save_file"):
        return f"写入 {path_hint}" if path_hint else "写入 Obsidian 笔记"
    if lower in (
        "edit",
        "edit_file",
        "multiedit",
        "replace_file_content",
        "multi_replace_file_content",
        "patch",
        "apply_patch",
    ):
        return f"编辑 {path_hint}" if path_hint else "更新笔记内容"
    if lower in ("bash", "shell", "run_command", "command_execution", "exec", "terminal"):
        cmd = ""
        if isinstance(tool_input, dict):
            cmd = str(tool_input.get("command") or tool_input.get("CommandLine") or tool_input.get("cmd") or "")
        elif isinstance(tool_input, str):
            cmd = tool_input
        return f"执行命令: {_truncate(cmd, 56)}" if cmd.strip() else "执行终端命令"
    if lower in ("file_change", "file_changes"):
        if isinstance(tool_input, list) and tool_input:
            names: list[str] = []
            for entry in tool_input[:3]:
                if isinstance(entry, dict) and entry.get("path"):
                    names.append(Path(str(entry["path"])).name)
                elif isinstance(entry, str):
                    names.append(Path(entry).name)
            if names:
                return f"更新文件: {', '.join(names)}"
        return f"更新文件: {path_hint}" if path_hint else "更新工作区文件"
    if lower in ("glob", "grep", "grep_search", "find_by_name", "list_dir", "ls", "search"):
        return "检索工作区与笔记文件"
    if lower in ("web_search", "search_web", "webfetch"):
        return "检索参考资料"
    if path_hint:
        return f"{tool_name}: {path_hint}"
    return f"调用 {tool_name}"


def _normalize_tool_input(raw: Any) -> Any:
    if isinstance(raw, str):
        stripped = raw.strip()
        if stripped.startswith("{") or stripped.startswith("["):
            try:
                return json.loads(stripped)
            except json.JSONDecodeError:
                return raw
    return raw


_AGY_NON_TOOL_STEP_TYPES: frozenset[str] = frozenset(
    {
        "",
        "user_input",
        "agent_response",
        "thinking",
        "reasoning",
        "system",
        "error",
        "init",
        "result",
        "conversation",
        "turn",
        "model",
        "api",
        "auth",
    }
)


_AGY_ERROR_STEP_STATES: frozenset[str] = frozenset(
    {
        "ERROR",
        "FAILED",
        "CANCELED",
        "CANCELLED",
        "PERMISSION_DENIED",
        "DENIED",
        "ABORTED",
        "REJECTED",
    }
)
_AGY_FATAL_RESULT_STATUSES: frozenset[str] = frozenset(
    {
        "ERROR",
        "FAILED",
        "CANCELED",
        "CANCELLED",
        "PERMISSION_DENIED",
        "DENIED",
        "WAITING_FOR_USER",
        "ABORTED",
        "TIMEOUT",
        "TIMED_OUT",
    }
)


def _extract_error_text(value: Any, fallback: str) -> str:
    if isinstance(value, str) and value.strip():
        return value.strip()
    if isinstance(value, dict):
        for key in ("message", "detail", "error", "reason"):
            inner = value.get(key)
            if isinstance(inner, str) and inner.strip():
                return inner.strip()
            if isinstance(inner, dict):
                nested = _extract_error_text(inner, "")
                if nested:
                    return nested
    if isinstance(value, list):
        parts = [_extract_error_text(item, "") for item in value]
        joined = "; ".join(p for p in parts if p)
        if joined:
            return joined
    return fallback


def _compact_error_reason(raw: str, max_len: int = 240) -> str:
    """Keep tool/permission error reasons concise and readable for inline UI error cards."""
    cleaned = strip_ansi(raw or "").strip()
    if not cleaned:
        return ""
    kept_lines: list[str] = []
    for ln in cleaned.splitlines():
        s = ln.strip()
        if not s:
            continue
        if s.lower().startswith("do not attempt to circumvent"):
            break
        kept_lines.append(s)
    compact = " ".join(kept_lines) if kept_lines else " ".join(cleaned.split())
    if len(compact) > max_len:
        return compact[: max_len - 1] + "…"
    return compact


def _format_denied_actions(raw_denied: Any) -> list[str]:
    """Extract readable action labels from `agy` `result.denied_actions` or Claude `permission_denials`."""
    if not isinstance(raw_denied, list):
        return []
    labels: list[str] = []
    seen: set[str] = set()
    for item in raw_denied:
        label = ""
        if isinstance(item, str) and item.strip():
            label = item.strip()
        elif isinstance(item, dict):
            display = str(
                item.get("display_name") or item.get("tool_name") or item.get("tool") or ""
            ).strip()
            action = str(item.get("action") or item.get("permission") or "").strip()
            if display and action and display.lower() != action.lower():
                label = f"{display} ({action})"
            else:
                label = display or action
        if label and label not in seen:
            seen.add(label)
            labels.append(label)
    return labels


def _format_tool_error_record(
    tool_name: str,
    summary: str,
    error_reason: str,
    *,
    step_state: str = "",
) -> str:
    """Build a compact diagnostic string recorded in `state['last_tool_error']`."""
    short_reason = _compact_error_reason(error_reason)
    prefix = summary.strip() or f"调用 {tool_name}"
    if short_reason:
        return f"{prefix}（{tool_name}）失败：{short_reason}"
    if step_state:
        return f"{prefix}（{tool_name}）未完成（状态：{step_state}）"
    return f"{prefix}（{tool_name}）执行失败"


_IGNORED_RUNTIME_MODELS: frozenset[str] = frozenset(
    {"<synthetic>", "<unknown>", "<none>", "unknown", "none", "null"}
)


def _clean_runtime_model_value(value: Any) -> str:
    found = _extract_string_model_value(value)
    if not found:
        return ""
    lower = found.lower()
    if lower in _IGNORED_RUNTIME_MODELS or (lower.startswith("<") and lower.endswith(">")):
        return ""
    return found


def _extract_runtime_model(obj: dict[str, Any]) -> str:
    """Extract a resolved runtime model identifier from CLI NDJSON metadata when present."""
    for key in ("model", "model_id", "modelName", "model_name"):
        found = _clean_runtime_model_value(obj.get(key))
        if found:
            return found

    message = obj.get("message")
    if isinstance(message, dict):
        found = _clean_runtime_model_value(message.get("model") or message.get("model_id"))
        if found:
            return found

    inner_event = obj.get("event")
    if isinstance(inner_event, dict):
        found = _clean_runtime_model_value(inner_event.get("model"))
        if found:
            return found
        inner_msg = inner_event.get("message")
        if isinstance(inner_msg, dict):
            found = _clean_runtime_model_value(inner_msg.get("model"))
            if found:
                return found

    for nested_key in (
        "init",
        "step_update",
        "result",
        "item",
        "thread",
        "metadata",
        "session",
        "config",
    ):
        nested = obj.get(nested_key)
        if isinstance(nested, dict):
            found = _clean_runtime_model_value(nested.get("model") or nested.get("model_id"))
            if found:
                return found

    model_usage = obj.get("modelUsage")
    if isinstance(model_usage, dict) and model_usage:
        for k in model_usage:
            cleaned_k = _clean_runtime_model_value(k)
            if cleaned_k:
                return cleaned_k

    return ""


# ---------------------------------------------------------------------------
# Pure, Unit-Testable NDJSON Stream Extractors
# ---------------------------------------------------------------------------


def parse_claude_stream_line(
    line: str,
    *,
    state: dict[str, Any] | None = None,
) -> list[CliEvent]:
    """Parse a single NDJSON stdout line from `claude -p --output-format stream-json`."""
    cleaned = strip_ansi(line).strip()
    if not cleaned:
        return []

    try:
        obj = json.loads(cleaned)
    except json.JSONDecodeError:
        return []
    if not isinstance(obj, dict):
        return []

    events: list[CliEvent] = []
    evt_type = str(obj.get("type") or "")

    if evt_type == "system":
        subtype = str(obj.get("subtype") or "")
        if subtype == "api_retry":
            attempt = obj.get("attempt", "?")
            max_retries = obj.get("max_retries", "?")
            events.append(
                make_status_event(
                    "thinking",
                    f"Claude API 限流重试中 ({attempt}/{max_retries})…",
                )
            )
            return events

        session_id = obj.get("session_id")
        runtime_model = _extract_runtime_model(obj)
        sid = str(session_id) if session_id else (str(state.get("session_id")) if state and state.get("session_id") else None)
        if session_id or runtime_model:
            if state is not None:
                if sid:
                    state["session_id"] = sid
                if runtime_model:
                    state["model"] = runtime_model
            events.append(
                make_cli_meta_event(
                    cli="claude",
                    label=CLI_LABELS["claude"],
                    session_id=sid,
                    resumed=bool(subtype == "resume"),
                    model=runtime_model,
                )
            )
        events.append(make_status_event("thinking", "Claude Code 已就绪，正在分析课件内容…"))
        return events

    if evt_type == "stream_event":
        inner = obj.get("event")
        if not isinstance(inner, dict):
            return []
        inner_type = str(inner.get("type") or "")

        if inner_type == "message_start":
            if state is not None:
                state["streamed_in_turn"] = False
            runtime_model = _extract_runtime_model(obj)
            if runtime_model and (state is None or state.get("model") != runtime_model):
                if state is not None:
                    state["model"] = runtime_model
                events.append(
                    make_cli_meta_event(
                        cli="claude",
                        label=CLI_LABELS["claude"],
                        session_id=(str(state.get("session_id")) if state and state.get("session_id") else None),
                        resumed=False,
                        model=runtime_model,
                    )
                )
            return events

        if inner_type == "content_block_start":
            cb = inner.get("content_block")
            if isinstance(cb, dict):
                cb_type = str(cb.get("type") or "")
                if cb_type == "tool_use":
                    tool_name = str(cb.get("name") or "tool")
                    tool_id = str(cb.get("id") or "")
                    tool_input = cb.get("input")
                    summary = _summarize_tool(tool_name, tool_input)
                    if state is not None and tool_id:
                        tools_by_id = state.setdefault("tools_by_id", {})
                        tools_by_id[tool_id] = {
                            "tool": tool_name,
                            "summary": summary,
                            "had_input": bool(tool_input),
                        }
                    events.append(make_tool_event(tool_name, summary, status="running"))
                    events.append(make_status_event("tool", summary))
                elif cb_type == "thinking":
                    events.append(make_status_event("thinking", "Claude Code 正在深度推理…"))
            return events

        if inner_type == "content_block_delta":
            delta = inner.get("delta")
            if isinstance(delta, dict):
                delta_type = str(delta.get("type") or "")
                if delta_type == "text_delta":
                    text = delta.get("text")
                    if isinstance(text, str) and text:
                        if state is not None:
                            state["streamed_in_turn"] = True
                            state["any_text_emitted"] = True
                        events.append(make_token_event(text))
                elif delta_type == "thinking_delta":
                    if state is None or not state.get("thinking_announced"):
                        if state is not None:
                            state["thinking_announced"] = True
                        events.append(make_status_event("thinking", "Claude Code 正在推导知识点…"))
            return events

        return events

    if evt_type == "assistant":
        runtime_model = _extract_runtime_model(obj)
        if runtime_model and (state is None or state.get("model") != runtime_model):
            if state is not None:
                state["model"] = runtime_model
            events.append(
                make_cli_meta_event(
                    cli="claude",
                    label=CLI_LABELS["claude"],
                    session_id=(str(state.get("session_id")) if state and state.get("session_id") else None),
                    resumed=False,
                    model=runtime_model,
                )
            )
        message = obj.get("message")
        content = message.get("content") if isinstance(message, dict) else obj.get("content")
        if not isinstance(content, list):
            return events

        streamed_already = bool(state and state.get("streamed_in_turn"))
        for block in content:
            if not isinstance(block, dict):
                continue
            b_type = str(block.get("type") or "")
            if b_type == "tool_use":
                tool_name = str(block.get("name") or "tool")
                tool_id = str(block.get("id") or "")
                tool_input = block.get("input")
                summary = _summarize_tool(tool_name, tool_input)

                already_detailed = False
                if state is not None and tool_id:
                    tools_by_id = state.setdefault("tools_by_id", {})
                    prev = tools_by_id.get(tool_id)
                    if prev and prev.get("summary") == summary:
                        already_detailed = True
                    tools_by_id[tool_id] = {
                        "tool": tool_name,
                        "summary": summary,
                        "had_input": bool(tool_input),
                    }
                if not already_detailed:
                    events.append(make_tool_event(tool_name, summary, status="running"))
                    events.append(make_status_event("tool", summary))
            elif b_type == "text":
                text = block.get("text")
                if isinstance(text, str) and text and not streamed_already:
                    if state is not None:
                        state["any_text_emitted"] = True
                    events.append(make_token_event(text))
        if state is not None:
            state["streamed_in_turn"] = False
            state["thinking_announced"] = False
        return events

    if evt_type == "user":
        message = obj.get("message")
        content = message.get("content") if isinstance(message, dict) else obj.get("content")
        if not isinstance(content, list):
            return events
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_result":
                tool_id = str(block.get("tool_use_id") or "")
                meta = (state or {}).get("tools_by_id", {}).get(tool_id, {})
                tool_name = str(meta.get("tool") or "tool")
                summary = str(meta.get("summary") or "工具执行完成")
                if block.get("is_error") and state is not None:
                    err_txt = _extract_error_text(
                        block.get("content") or block.get("error"), ""
                    )
                    state["last_tool_error"] = _format_tool_error_record(
                        tool_name, summary, err_txt
                    )
                events.append(make_tool_event(tool_name, summary, status="done"))
        return events

    if evt_type == "result":
        if obj.get("is_error") or obj.get("subtype") == "error":
            if state is not None:
                state["result_failed"] = True
                state["result_succeeded"] = False
            detail = _extract_error_text(
                obj.get("result") or obj.get("error") or obj.get("errors"),
                "Claude Code 执行失败",
            )
            events.append(make_error_event(detail))
            return events

        if state is not None:
            state["result_failed"] = False
            state["result_succeeded"] = True

        session_id = obj.get("session_id")
        runtime_model = _extract_runtime_model(obj)
        sid_changed = bool(session_id) and (state is None or state.get("session_id") != str(session_id))
        model_changed = bool(runtime_model) and (state is None or state.get("model") != runtime_model)
        if sid_changed or model_changed:
            effective_sid = (
                str(session_id)
                if session_id
                else (str(state.get("session_id")) if state and state.get("session_id") else None)
            )
            effective_model = runtime_model or (str(state.get("model") or "") if state else "")
            if state is not None:
                if effective_sid:
                    state["session_id"] = effective_sid
                if effective_model:
                    state["model"] = effective_model
            events.append(
                make_cli_meta_event(
                    cli="claude",
                    label=CLI_LABELS["claude"],
                    session_id=effective_sid,
                    resumed=False,
                    model=effective_model,
                )
            )

        result_text = obj.get("result")
        has_result_text = isinstance(result_text, str) and bool(result_text.strip())
        denied_labels = _format_denied_actions(obj.get("permission_denials"))
        if denied_labels and state is not None:
            state["denied_actions"] = denied_labels
        if (
            denied_labels
            and not has_result_text
            and (state is None or not state.get("any_text_emitted"))
        ):
            denied_str = "、".join(denied_labels)
            last_err = str(state.get("last_tool_error") or "").strip() if state is not None else ""
            if last_err:
                detail = f"Claude Code 因权限被拒绝而中止（受限权限：{denied_str}）：{last_err}"
            else:
                detail = f"Claude Code 因权限被拒绝而中止（受限权限：{denied_str}），请重试或切换 CLI 引擎。"
            events.append(make_error_event(detail))
            return events

        if (
            has_result_text
            and isinstance(result_text, str)
            and (state is None or not state.get("any_text_emitted"))
        ):
            if state is not None:
                state["any_text_emitted"] = True
            events.append(make_token_event(result_text))
        return events

    if evt_type == "error":
        detail = _extract_error_text(obj.get("error") or obj.get("message"), "Claude Code 执行出错")
        events.append(make_error_event(detail))
        return events

    return events


def _extract_codex_item_text(item: dict[str, Any]) -> str:
    if isinstance(item.get("text"), str) and item["text"]:
        return item["text"]
    content = item.get("content")
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, dict):
                t = block.get("text")
                if isinstance(t, str) and t:
                    parts.append(t)
        return "".join(parts)
    if isinstance(content, str) and content:
        return content
    return ""


def parse_codex_stream_line(
    line: str,
    *,
    state: dict[str, Any] | None = None,
) -> list[CliEvent]:
    """Parse a single NDJSON stdout line from `codex exec --json` / `codex exec resume --json`."""
    cleaned = strip_ansi(line).strip()
    if not cleaned:
        return []

    try:
        obj = json.loads(cleaned)
    except json.JSONDecodeError:
        return []
    if not isinstance(obj, dict):
        return []

    events: list[CliEvent] = []
    evt_type = str(obj.get("type") or "")
    runtime_model = _extract_runtime_model(obj)

    if evt_type == "thread.started":
        thread_id = obj.get("thread_id") or obj.get("session_id")
        sid = str(thread_id) if thread_id else None
        if state is not None:
            if sid:
                state["session_id"] = sid
            if runtime_model:
                state["model"] = runtime_model
        events.append(
            make_cli_meta_event(
                cli="codex",
                label=CLI_LABELS["codex"],
                session_id=sid,
                resumed=False,
                model=runtime_model,
            )
        )
        events.append(make_status_event("thinking", "Codex 会话已连接，正在阅读课件与指令…"))
        return events

    if runtime_model and (state is None or state.get("model") != runtime_model):
        if state is not None:
            state["model"] = runtime_model
        events.append(
            make_cli_meta_event(
                cli="codex",
                label=CLI_LABELS["codex"],
                session_id=(str(state.get("session_id")) if state and state.get("session_id") else None),
                resumed=False,
                model=runtime_model,
            )
        )

    if evt_type == "turn.started":
        events.append(make_status_event("thinking", "Codex 正在分析章节结构并生成笔记…"))
        return events

    if evt_type in ("item.started", "item.updated", "item.completed"):
        item = obj.get("item")
        if not isinstance(item, dict):
            return []
        item_type = str(item.get("type") or "")
        item_id = str(item.get("id") or f"_anon_{item_type}")
        is_completed = evt_type == "item.completed"

        if item_type == "agent_message":
            delta_field = item.get("delta")
            full_text = _extract_codex_item_text(item)
            if state is not None:
                seen_texts: dict[str, str] = state.setdefault("item_texts", {})
                prev = seen_texts.get(item_id, "")
                if isinstance(delta_field, str) and delta_field:
                    seen_texts[item_id] = prev + delta_field
                    state["any_text_emitted"] = True
                    events.append(make_token_event(delta_field))
                elif full_text:
                    if full_text.startswith(prev):
                        incremental = full_text[len(prev) :]
                    elif full_text == prev:
                        incremental = ""
                    else:
                        incremental = full_text
                    seen_texts[item_id] = full_text
                    if incremental:
                        state["any_text_emitted"] = True
                        events.append(make_token_event(incremental))
            else:
                out = delta_field if isinstance(delta_field, str) and delta_field else full_text
                if out:
                    events.append(make_token_event(out))
            return events

        if item_type == "reasoning":
            preview = _extract_codex_item_text(item)
            label = f"Codex 思考中：{_truncate(preview, 44)}" if preview else "Codex 正在深度推理…"
            events.append(make_status_event("thinking", label))
            return events

        if item_type in ("command_execution", "file_change", "mcp_tool_call", "web_search"):
            if item_type == "command_execution":
                summary = _summarize_tool("command_execution", item.get("command"))
            elif item_type == "file_change":
                summary = _summarize_tool("file_change", item.get("changes") or item)
            elif item_type == "mcp_tool_call":
                tool_label = str(item.get("tool") or item.get("name") or "mcp_tool")
                summary = _summarize_tool(tool_label, item.get("arguments") or item.get("input"))
            else:
                query = str(item.get("query") or "")
                summary = f"搜索资料: {_truncate(query, 48)}" if query else "搜索参考资料"

            tool_status = "done" if is_completed else "running"
            if is_completed and state is not None:
                item_status = str(item.get("status") or "").lower()
                exit_code = item.get("exit_code")
                if item_status in ("failed", "error") or (
                    item_type == "command_execution"
                    and isinstance(exit_code, int)
                    and exit_code != 0
                ):
                    err_reason = _extract_error_text(
                        item.get("error") or item.get("aggregated_output"),
                        f"exit code {exit_code}" if exit_code is not None else item_status,
                    )
                    state["last_tool_error"] = _format_tool_error_record(
                        item_type, summary, err_reason
                    )
            events.append(make_tool_event(item_type, summary, status=tool_status))
            if not is_completed:
                events.append(make_status_event("tool", summary))
            return events

        return events

    if evt_type == "turn.completed":
        if state is not None:
            state["result_failed"] = False
            state["result_succeeded"] = True
        events.append(make_status_event("done", "Codex 回合已完成"))
        return events

    if evt_type in ("error", "turn.failed"):
        if evt_type == "turn.failed" and state is not None:
            state["result_failed"] = True
            state["result_succeeded"] = False
        detail = _extract_error_text(
            obj.get("error") or obj.get("message"),
            "OpenAI Codex 执行失败",
        )
        events.append(make_error_event(detail))
        return events

    return events


def parse_agy_stream_line(
    line: str,
    *,
    state: dict[str, Any] | None = None,
) -> list[CliEvent]:
    """Parse a stdout line from `agy --output-format stream-json`, with clean plain-text fallback."""
    clean_raw = strip_ansi(line).rstrip("\r")
    stripped = clean_raw.strip()
    if not stripped:
        return []

    try:
        obj = json.loads(stripped)
    except json.JSONDecodeError:
        # Filter internal glog diagnostics if any leak to stdout.
        if _GLOG_LINE_RE.match(stripped):
            return []
        if state is not None:
            state["any_text_emitted"] = True
        return [make_token_event(clean_raw)]

    if not isinstance(obj, dict):
        if state is not None:
            state["any_text_emitted"] = True
        return [make_token_event(str(obj))]

    events: list[CliEvent] = []

    # 1. Conversation / session & runtime model metadata (supports nested init / step_update / result)
    nested_init = obj.get("init") if isinstance(obj.get("init"), dict) else {}
    nested_su = obj.get("step_update") if isinstance(obj.get("step_update"), dict) else {}
    nested_res = obj.get("result") if isinstance(obj.get("result"), dict) else {}
    conv_id = (
        obj.get("conversation_id")
        or obj.get("session_id")
        or obj.get("thread_id")
        or nested_su.get("conversation_id")
        or nested_su.get("session_id")
        or nested_res.get("conversation_id")
        or nested_res.get("session_id")
        or nested_init.get("conversation_id")
    )
    runtime_model = _extract_runtime_model(obj)
    sid_changed = bool(conv_id) and (state is None or state.get("session_id") != str(conv_id))
    model_changed = bool(runtime_model) and (state is None or state.get("model") != runtime_model)
    cli_meta_emitted = False
    if sid_changed or model_changed:
        effective_sid = (
            str(conv_id)
            if conv_id
            else (str(state.get("session_id")) if state and state.get("session_id") else None)
        )
        effective_model = runtime_model or (str(state.get("model") or "") if state else "")
        if state is not None:
            if effective_sid:
                state["session_id"] = effective_sid
            if effective_model:
                state["model"] = effective_model
        events.append(
            make_cli_meta_event(
                cli="agy",
                label=CLI_LABELS["agy"],
                session_id=effective_sid,
                resumed=bool(obj.get("resumed", False)),
                model=effective_model,
            )
        )
        cli_meta_emitted = True

    evt_type = str(obj.get("type") or obj.get("event") or "").lower()

    # 2. Top-level errors & aborts
    if (
        evt_type in ("error", "failed", "permission_denied", "waiting_for_user", "canceled", "cancelled")
        or obj.get("is_error")
        or bool(obj.get("error"))
    ):
        top_fallbacks = {
            "permission_denied": "Antigravity CLI 权限被拒绝",
            "waiting_for_user": "Antigravity CLI 等待用户交互确认而中止",
            "canceled": "Antigravity CLI 执行被取消",
            "cancelled": "Antigravity CLI 执行被取消",
        }
        detail = _extract_error_text(
            obj.get("error") or obj.get("detail") or obj.get("message") or obj.get("result"),
            top_fallbacks.get(evt_type, "Antigravity CLI 执行失败"),
        )
        events.append(make_error_event(detail))
        return events

    # 2a. Native `agy --output-format stream-json` `init` event
    if evt_type == "init":
        if not cli_meta_emitted and (conv_id or runtime_model):
            effective_sid = (
                str(conv_id)
                if conv_id
                else (str(state.get("session_id")) if state and state.get("session_id") else None)
            )
            effective_model = runtime_model or (str(state.get("model") or "") if state else "")
            if state is not None:
                if effective_sid:
                    state["session_id"] = effective_sid
                if effective_model:
                    state["model"] = effective_model
            events.append(
                make_cli_meta_event(
                    cli="agy",
                    label=CLI_LABELS["agy"],
                    session_id=effective_sid,
                    resumed=bool(obj.get("resumed", False)),
                    model=effective_model,
                )
            )
        label = str(obj.get("label") or obj.get("message") or "Antigravity 已连接，正在思考…")
        events.append(make_status_event("thinking", label))
        return events

    # 2b. Native `agy --output-format stream-json` `step_update` event
    if evt_type == "step_update" and isinstance(obj.get("step_update"), dict):
        su = obj["step_update"]
        step_index = su.get("step_index")
        step_type = str(su.get("step_type") or "").lower()
        step_state = str(su.get("state") or su.get("status") or "").upper()

        tool_info = su.get("tool_info") if isinstance(su.get("tool_info"), dict) else {}
        step_error_obj = su.get("error") or tool_info.get("error")
        explicit_tool_name = str(
            su.get("tool_name")
            or tool_info.get("name")
            or tool_info.get("tool_name")
            or su.get("tool")
            or ""
        ).strip()
        raw_tool_input = (
            su.get("tool_input")
            or tool_info.get("parameters")
            or tool_info.get("input")
            or tool_info.get("args")
            or tool_info.get("arguments")
            or su.get("input")
            or su.get("args")
            or su.get("arguments")
            or su.get("parameters")
        )
        tool_input = _normalize_tool_input(raw_tool_input)
        prev_step_tool = (
            state.get("agy_step_tools", {}).get(step_index)
            if (state is not None and step_index is not None)
            else None
        )
        is_tool_step = bool(
            explicit_tool_name
            or tool_info
            or prev_step_tool
            or step_type in ("tool", "tool_call", "tool_use")
            or (
                step_type not in _AGY_NON_TOOL_STEP_TYPES
                and "think" not in step_type
                and "reason" not in step_type
                and "error" not in step_type
                and not step_type.startswith("agent_")
                and not step_type.startswith("user_")
            )
        )

        if step_state == "WAITING_FOR_USER":
            err_detail = _extract_error_text(
                step_error_obj or su.get("message") or tool_info.get("message"),
                "等待交互确认，但非交互模式无法应答",
            )
            if is_tool_step:
                tool_name = (
                    explicit_tool_name
                    or (
                        str(prev_step_tool.get("tool") or "")
                        if isinstance(prev_step_tool, dict)
                        else ""
                    )
                    or str(su.get("name") or step_type or "tool")
                ).strip() or "tool"
                base_summary = _summarize_tool(tool_name, tool_input)
                if (
                    not tool_input
                    and isinstance(prev_step_tool, dict)
                    and prev_step_tool.get("summary")
                ):
                    base_summary = str(prev_step_tool["summary"])
                if state is not None:
                    state["last_tool_error"] = _format_tool_error_record(
                        tool_name, base_summary, err_detail, step_state=step_state
                    )
                events.append(make_status_event("tool", f"{base_summary}（等待权限确认）"))
                return events
            events.append(make_error_event(err_detail))
            return events

        if bool(step_error_obj) or step_state in _AGY_ERROR_STEP_STATES:
            err_detail = _extract_error_text(
                step_error_obj
                or su.get("message")
                or tool_info.get("message")
                or su.get("text_delta")
                or su.get("text"),
                "",
            )
            if is_tool_step:
                # Intermediate tool step errors in `agy` may be recoverable (agent retries or tries
                # another tool/path on the next step). Emit a completed tool trace event so true
                # retries continue smoothly, AND persist the exact error in `state['last_tool_error']`
                # so an empty abort immediately surfaces the real root cause.
                tool_name = (
                    explicit_tool_name
                    or (
                        str(prev_step_tool.get("tool") or "")
                        if isinstance(prev_step_tool, dict)
                        else ""
                    )
                    or str(su.get("name") or step_type or "tool")
                ).strip() or "tool"
                raw_summary = _summarize_tool(tool_name, tool_input)
                if state is not None and step_index is not None:
                    step_tools = state.setdefault("agy_step_tools", {})
                    prev_tool = step_tools.get(step_index)
                    if tool_input:
                        base_summary = raw_summary
                        step_tools[step_index] = {"tool": tool_name, "summary": base_summary}
                    elif prev_tool and prev_tool.get("summary"):
                        base_summary = str(prev_tool["summary"])
                        tool_name = str(prev_tool.get("tool") or tool_name)
                    else:
                        base_summary = raw_summary
                        step_tools[step_index] = {"tool": tool_name, "summary": base_summary}

                    if err_detail or not state.get("last_tool_error"):
                        state["last_tool_error"] = _format_tool_error_record(
                            tool_name, base_summary, err_detail, step_state=step_state
                        )

                    seen_step_states: set[tuple[Any, str]] = state.setdefault(
                        "agy_step_states", set()
                    )
                    dedup_key = (step_index, f"ERROR:{step_state or 'ERROR'}")
                    if dedup_key in seen_step_states:
                        return events
                    seen_step_states.add(dedup_key)
                else:
                    base_summary = raw_summary
                    if state is not None:
                        state["last_tool_error"] = _format_tool_error_record(
                            tool_name, base_summary, err_detail, step_state=step_state
                        )

                retry_summary = (
                    base_summary
                    if base_summary.endswith("（已重试/跳过）")
                    else f"{base_summary}（已重试/跳过）"
                )
                events.append(make_tool_event(tool_name, retry_summary, status="done"))
                return events

            state_fallbacks = {
                "CANCELED": "Antigravity CLI 执行被取消",
                "CANCELLED": "Antigravity CLI 执行被取消",
                "PERMISSION_DENIED": "Antigravity CLI 权限被拒绝",
                "DENIED": "Antigravity CLI 权限被拒绝",
            }
            events.append(
                make_error_event(err_detail or state_fallbacks.get(step_state, "Antigravity CLI 执行失败"))
            )
            return events

        if step_type == "user_input":
            events.append(make_status_event("thinking", "Antigravity 正在阅读上下文与指令…"))
            return events

        raw_text_delta = su.get("text_delta")
        has_text_delta = isinstance(raw_text_delta, str) and bool(raw_text_delta)
        raw_thinking_delta = su.get("thinking_delta")
        has_thinking_delta = isinstance(raw_thinking_delta, str) and bool(raw_thinking_delta)

        if step_type == "agent_response" or has_text_delta:
            delta = (
                raw_text_delta
                if has_text_delta
                else (su.get("delta") or su.get("text"))
            )
            if isinstance(delta, str) and delta:
                if state is not None:
                    state["streamed_deltas"] = True
                    state["any_text_emitted"] = True
                events.append(make_token_event(delta))
                return events
            if has_thinking_delta:
                think_key = step_index if step_index is not None else "agent_thinking"
                announced_thinking = (
                    state.setdefault("agy_thinking_steps", set()) if state is not None else None
                )
                if announced_thinking is None or think_key not in announced_thinking:
                    if announced_thinking is not None:
                        announced_thinking.add(think_key)
                    events.append(make_status_event("thinking", "Antigravity 正在推理…"))
            return events

        if has_thinking_delta or "think" in step_type or "reason" in step_type:
            think_key = step_index if step_index is not None else (step_type or "thinking")
            announced_thinking = (
                state.setdefault("agy_thinking_steps", set()) if state is not None else None
            )
            if announced_thinking is None or think_key not in announced_thinking:
                if announced_thinking is not None:
                    announced_thinking.add(think_key)
                events.append(make_status_event("thinking", "Antigravity 正在推理…"))
            return events

        # Tool execution step inside `step_update` (e.g. read_file, write_file, view_file, run_command, tool)
        tool_name = (
            explicit_tool_name
            or (
                str(prev_step_tool.get("tool") or "")
                if isinstance(prev_step_tool, dict)
                else ""
            )
            or str(su.get("name") or step_type or "")
        ).strip()
        if not tool_name:
            return events

        is_done = step_state in ("DONE", "COMPLETED", "SUCCESS")
        tool_status = "done" if is_done else "running"

        raw_summary = _summarize_tool(tool_name, tool_input)
        if state is not None and step_index is not None:
            step_tools = state.setdefault("agy_step_tools", {})
            prev_tool = step_tools.get(step_index)
            if tool_input:
                summary = raw_summary
                step_tools[step_index] = {"tool": tool_name, "summary": summary}
            elif prev_tool and prev_tool.get("summary"):
                summary = str(prev_tool["summary"])
                tool_name = str(prev_tool.get("tool") or tool_name)
            else:
                summary = raw_summary
                step_tools[step_index] = {"tool": tool_name, "summary": summary}

            seen_step_states: set[tuple[Any, str]] = state.setdefault("agy_step_states", set())
            dedup_key = (step_index, step_state or tool_status)
            if dedup_key in seen_step_states:
                return events
            seen_step_states.add(dedup_key)
        else:
            summary = raw_summary

        events.append(make_tool_event(tool_name, summary, status=tool_status))
        if not is_done:
            events.append(make_status_event("tool", summary))
        return events

    # 2c. Native `agy --output-format stream-json` `result` object event
    if evt_type == "result" and isinstance(obj.get("result"), dict):
        res = obj["result"]
        res_status = str(res.get("status") or obj.get("status") or "").upper()
        denied_labels = _format_denied_actions(
            res.get("denied_actions") or obj.get("denied_actions")
        )
        if denied_labels and state is not None:
            state["denied_actions"] = denied_labels

        if res_status in _AGY_FATAL_RESULT_STATUSES or bool(res.get("error")):
            if state is not None:
                state["result_failed"] = True
                state["result_succeeded"] = False
            status_fallbacks = {
                "CANCELED": "Antigravity CLI 执行被取消",
                "CANCELLED": "Antigravity CLI 执行被取消",
                "PERMISSION_DENIED": "Antigravity CLI 权限被拒绝",
                "DENIED": "Antigravity CLI 权限被拒绝",
                "WAITING_FOR_USER": "Antigravity CLI 等待用户交互确认而中止",
                "TIMEOUT": "Antigravity CLI 执行超时",
                "TIMED_OUT": "Antigravity CLI 执行超时",
            }
            detail = _extract_error_text(
                res.get("error") or res.get("response") or res.get("message"),
                "",
            )
            if not detail and state is not None and state.get("last_tool_error"):
                detail = str(state["last_tool_error"])
            if not detail and denied_labels:
                detail = f"Antigravity CLI 权限被拒绝（受限权限：{'、'.join(denied_labels)}）"
            if not detail:
                detail = status_fallbacks.get(res_status, "Antigravity CLI 执行失败")
            events.append(make_error_event(detail))
            return events

        if state is not None:
            state["result_failed"] = False
            state["result_succeeded"] = True

        response_text = res.get("response") or res.get("text") or res.get("content")
        has_response_text = isinstance(response_text, str) and bool(response_text.strip())
        has_any_text = has_response_text or bool(state and state.get("any_text_emitted"))

        # Live probe finding: in headless mode, `agy` auto-denies unapproved tools (e.g. `command`
        # under `--mode accept-edits`), aborts the turn with `status: "SUCCESS"` + `response: ""`
        # + `denied_actions: [{"action": "command", "display_name": "Bash"}]`, and exits code 0.
        if denied_labels and not has_any_text:
            denied_str = "、".join(denied_labels)
            last_tool_err = (
                str(state.get("last_tool_error") or "").strip() if state is not None else ""
            )
            if last_tool_err:
                detail = (
                    f"Antigravity CLI 因无头模式权限被拒绝而中止（受限权限：{denied_str}）："
                    f"{last_tool_err}"
                )
            else:
                detail = (
                    f"Antigravity CLI 因无头模式权限被拒绝而中止（受限权限：{denied_str}），"
                    "请重试或切换 CLI 引擎。"
                )
            events.append(make_error_event(detail))
            return events

        if (
            has_response_text
            and isinstance(response_text, str)
            and (state is None or not state.get("any_text_emitted"))
        ):
            if state is not None:
                state["any_text_emitted"] = True
            events.append(make_token_event(response_text))
        return events

    # 3. Claude-style nested stream_event compatibility
    if evt_type == "stream_event" and isinstance(obj.get("event"), dict):
        inner = obj["event"]
        inner_type = str(inner.get("type") or "")
        if inner_type == "content_block_delta":
            delta = inner.get("delta")
            if isinstance(delta, dict) and isinstance(delta.get("text"), str) and delta["text"]:
                if state is not None:
                    state["any_text_emitted"] = True
                events.append(make_token_event(delta["text"]))
                return events
        if inner_type == "content_block_start":
            cb = inner.get("content_block")
            if isinstance(cb, dict) and cb.get("type") == "tool_use":
                tool_name = str(cb.get("name") or "tool")
                summary = _summarize_tool(tool_name, cb.get("input"))
                events.append(make_tool_event(tool_name, summary, status="running"))
                events.append(make_status_event("tool", summary))
                return events

    # 4. Tool events
    if evt_type in ("tool_use", "tool_call", "tool_start", "tool_result", "tool_end", "tool"):
        nested_tool = obj.get("tool_use") if isinstance(obj.get("tool_use"), dict) else {}
        nested_tool_info = obj.get("tool_info") if isinstance(obj.get("tool_info"), dict) else {}
        tool_name = str(
            obj.get("tool_name")
            or obj.get("tool")
            or nested_tool_info.get("name")
            or obj.get("name")
            or nested_tool.get("name")
            or "tool"
        )
        tool_input = _normalize_tool_input(
            obj.get("input")
            or nested_tool_info.get("parameters")
            or nested_tool_info.get("input")
            or obj.get("args")
            or obj.get("arguments")
            or obj.get("parameters")
            or nested_tool.get("input")
        )
        raw_status = str(obj.get("status") or "").lower()
        is_done = evt_type in ("tool_result", "tool_end") or raw_status in ("done", "completed", "success", "finished")
        summary = str(obj.get("summary") or "").strip() or _summarize_tool(tool_name, tool_input)
        events.append(make_tool_event(tool_name, summary, status="done" if is_done else "running"))
        if not is_done:
            events.append(make_status_event("tool", summary))
        return events

    # 5. Thinking / status phases
    if evt_type in ("thinking", "reasoning"):
        raw_label = obj.get("label") or obj.get("text") or obj.get("delta") or ""
        label = (
            f"Antigravity 思考中：{_truncate(str(raw_label), 44)}"
            if isinstance(raw_label, str) and raw_label.strip()
            else "Antigravity CLI 正在推理…"
        )
        events.append(make_status_event("thinking", label))
        return events

    if evt_type in ("status", "system"):
        label = str(obj.get("label") or obj.get("message") or "Antigravity CLI 已就绪…")
        phase_raw = str(obj.get("phase") or "thinking").lower()
        phase = phase_raw if phase_raw in ("starting", "thinking", "tool", "writing", "done") else "thinking"
        events.append(make_status_event(phase, label))  # type: ignore[arg-type]
        return events

    # 6. Structured assistant/message content blocks
    message_obj = obj.get("message")
    if isinstance(message_obj, dict) and isinstance(message_obj.get("content"), list):
        for block in message_obj["content"]:
            if not isinstance(block, dict):
                continue
            b_type = str(block.get("type") or "")
            if b_type in ("tool_use", "tool_call"):
                tool_name = str(block.get("name") or "tool")
                summary = _summarize_tool(tool_name, block.get("input"))
                events.append(make_tool_event(tool_name, summary, status="running"))
                events.append(make_status_event("tool", summary))
            elif b_type == "text" and isinstance(block.get("text"), str) and block["text"]:
                if state is None or not state.get("streamed_deltas"):
                    if state is not None:
                        state["any_text_emitted"] = True
                    events.append(make_token_event(block["text"]))
        return events

    # 7. Direct text / delta / content / result fields
    delta_val = obj.get("delta")
    if isinstance(delta_val, dict):
        delta_val = delta_val.get("text") or delta_val.get("content")
    if isinstance(delta_val, str) and delta_val:
        if state is not None:
            state["streamed_deltas"] = True
            state["any_text_emitted"] = True
        events.append(make_token_event(delta_val))
        return events

    for field in ("text", "content"):
        val = obj.get(field)
        if isinstance(val, str) and val:
            if evt_type == "result" and state is not None and state.get("any_text_emitted"):
                continue
            if state is not None:
                state["any_text_emitted"] = True
            events.append(make_token_event(val))
            return events
        if isinstance(val, list):
            for block in val:
                if isinstance(block, dict) and isinstance(block.get("text"), str) and block["text"]:
                    if state is not None:
                        state["any_text_emitted"] = True
                    events.append(make_token_event(block["text"]))
            if events:
                return events

    if isinstance(message_obj, str) and message_obj:
        if state is not None:
            state["any_text_emitted"] = True
        events.append(make_token_event(message_obj))
        return events

    result_val = obj.get("result")
    if isinstance(result_val, str) and result_val.strip():
        if state is None or not state.get("any_text_emitted"):
            if state is not None:
                state["any_text_emitted"] = True
            events.append(make_token_event(result_val))
        return events

    return events


def parse_gemini_stream_line(
    line: str,
    *,
    state: dict[str, Any] | None = None,
) -> list[CliEvent]:
    """Parse a stdout line from `gemini --output-format stream-json` with plain-text fallback."""
    clean_raw = strip_ansi(line).rstrip("\r")
    stripped = clean_raw.strip()
    if not stripped:
        return []

    try:
        obj = json.loads(stripped)
    except json.JSONDecodeError:
        if state is not None:
            state["any_text_emitted"] = True
        return [make_token_event(clean_raw)]

    if not isinstance(obj, dict):
        return []

    events: list[CliEvent] = []
    evt_type = str(obj.get("type") or "").lower()
    runtime_model = _extract_runtime_model(obj)

    if evt_type == "init":
        sid = obj.get("session_id")
        if sid or runtime_model:
            sid_str = (
                str(sid)
                if sid
                else (str(state.get("session_id")) if state and state.get("session_id") else None)
            )
            if state is not None:
                if sid_str:
                    state["session_id"] = sid_str
                if runtime_model:
                    state["model"] = runtime_model
            events.append(
                make_cli_meta_event(
                    cli="gemini",
                    label=CLI_LABELS["gemini"],
                    session_id=sid_str,
                    resumed=bool(obj.get("resumed", False)),
                    model=runtime_model,
                )
            )
        events.append(make_status_event("thinking", "Gemini CLI 已启动，正在阅读课件…"))
        return events

    if runtime_model and (state is None or state.get("model") != runtime_model):
        if state is not None:
            state["model"] = runtime_model
        events.append(
            make_cli_meta_event(
                cli="gemini",
                label=CLI_LABELS["gemini"],
                session_id=(str(state.get("session_id")) if state and state.get("session_id") else None),
                resumed=False,
                model=runtime_model,
            )
        )

    if evt_type == "message":
        role = str(obj.get("role") or "assistant").lower()
        if role == "assistant":
            content = obj.get("content") or obj.get("text") or ""
            if isinstance(content, str) and content:
                if state is not None:
                    state["any_text_emitted"] = True
                events.append(make_token_event(content))
        return events

    if evt_type in ("tool_use", "tool_call"):
        tool_name = str(obj.get("tool_name") or obj.get("name") or "tool")
        summary = _summarize_tool(tool_name, obj.get("parameters") or obj.get("input"))
        events.append(make_tool_event(tool_name, summary, status="running"))
        events.append(make_status_event("tool", summary))
        return events

    if evt_type == "tool_result":
        tool_name = str(obj.get("tool_name") or obj.get("name") or "tool")
        summary = _summarize_tool(tool_name, obj.get("parameters"))
        if (
            state is not None
            and (
                str(obj.get("status") or "").lower() in ("error", "failed")
                or bool(obj.get("error"))
            )
        ):
            err_txt = _extract_error_text(obj.get("error") or obj.get("output"), "")
            state["last_tool_error"] = _format_tool_error_record(tool_name, summary, err_txt)
        events.append(make_tool_event(tool_name, summary, status="done"))
        return events

    if evt_type == "result":
        if str(obj.get("status") or "").lower() == "error" or obj.get("is_error"):
            if state is not None:
                state["result_failed"] = True
                state["result_succeeded"] = False
            detail = _extract_error_text(obj.get("error") or obj.get("message"), "Gemini CLI 执行失败")
            events.append(make_error_event(detail))
            return events
        if state is not None:
            state["result_failed"] = False
            state["result_succeeded"] = True
        response_text = obj.get("response") or obj.get("result")
        if isinstance(response_text, str) and response_text.strip():
            if state is None or not state.get("any_text_emitted"):
                if state is not None:
                    state["any_text_emitted"] = True
                events.append(make_token_event(response_text))
        return events

    if evt_type == "error":
        detail = _extract_error_text(obj.get("error") or obj.get("message"), "Gemini CLI 执行出错")
        events.append(make_error_event(detail))
        return events

    return events


StreamParserFn = Callable[..., list[CliEvent]]

DRIVER_PARSERS: dict[str, StreamParserFn] = {
    "claude": parse_claude_stream_line,
    "codex": parse_codex_stream_line,
    "agy": parse_agy_stream_line,
    "gemini": parse_gemini_stream_line,
}


# ---------------------------------------------------------------------------
# Command & Adaptive Prompt Builders
# ---------------------------------------------------------------------------


def build_cli_command(
    cli_agent: str,
    *,
    project_root: Path,
    add_dirs: list[Path] | None = None,
    session_id: str | None = None,
    model: str = "",
) -> list[str]:
    """Construct the exact non-interactive streaming command for a supported local CLI."""
    agent = cli_agent.strip().lower()
    clean_model = (model or "").strip()
    resolved_root = project_root.resolve()

    resolved_candidates: list[Path] = []
    seen_paths: set[Path] = set()
    for d in add_dirs or []:
        try:
            rd = d.expanduser().resolve()
        except OSError:
            rd = d
        if rd == resolved_root or rd.is_relative_to(resolved_root):
            continue
        if rd in seen_paths:
            continue
        seen_paths.add(rd)
        resolved_candidates.append(rd)

    # Deduplicate nested add_dirs cleanly: keep only top-most unique roots.
    top_roots: list[Path] = []
    for cand in resolved_candidates:
        if any(cand.is_relative_to(existing) for existing in top_roots):
            continue
        top_roots = [existing for existing in top_roots if not existing.is_relative_to(cand)]
        top_roots.append(cand)

    clean_add_dirs: list[str] = [str(p) for p in top_roots]

    if agent == "claude":
        # Aligned with Golutra's `default_members/claude.rs` (`--dangerously-skip-permissions`)
        # so headless `-p --output-format stream-json` turns never stall on permission prompts.
        cmd = [
            "claude",
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--dangerously-skip-permissions",
        ]
        if clean_model:
            cmd.extend(["--model", clean_model])
        for d in clean_add_dirs:
            cmd.extend(["--add-dir", d])
        if session_id:
            cmd.extend(["--resume", session_id])
        return cmd

    if agent == "codex":
        # Aligned with Golutra's `default_members/codex.rs` (`--dangerously-bypass-approvals-and-sandbox`)
        # and verified against `codex exec --help` & `codex exec resume --help`.
        if session_id:
            cmd = [
                "codex",
                "exec",
                "resume",
                "--json",
                "--dangerously-bypass-approvals-and-sandbox",
                "--skip-git-repo-check",
            ]
            if clean_model:
                cmd.extend(["-m", clean_model])
            cmd.extend([session_id, "-"])
            return cmd
        cmd = [
            "codex",
            "exec",
            "--json",
            "--dangerously-bypass-approvals-and-sandbox",
            "-C",
            str(resolved_root),
        ]
        if clean_model:
            cmd.extend(["-m", clean_model])
        for d in clean_add_dirs:
            cmd.extend(["--add-dir", d])
        cmd.extend(["--skip-git-repo-check", "-"])
        return cmd

    if agent == "agy":
        # Note: `agy` reads prompt from stdin when piped (avoid bare `--print` which consumes next flag!).
        # Empirical probe verified that in headless piped mode, `--mode accept-edits` runs under
        # `permission_mode: "request-review"` and auto-denies `run_command` (even harmless `ls` or
        # `uv run study ...`), causing `agy` to abort immediately with `response: ""`,
        # `denied_actions: [{"action": "command", "display_name": "Bash"}]`, and exit code 0.
        # `--mode auto --dangerously-skip-permissions` sets `permission_mode: "always-proceed"` so
        # headless runs execute tool steps and Obsidian note writes reliably without stalling.
        cmd = [
            "agy",
            "--output-format",
            "stream-json",
            "--mode",
            "auto",
            "--dangerously-skip-permissions",
        ]
        if clean_model:
            cmd.extend(["--model", clean_model])
        for d in clean_add_dirs:
            cmd.extend(["--add-dir", d])
        if session_id:
            cmd.extend(["--conversation", session_id])
        return cmd

    if agent == "gemini":
        # Aligned with Golutra's `default_members/gemini.rs` (`--yolo`).
        cmd = [
            "gemini",
            "--output-format",
            "stream-json",
            "--yolo",
        ]
        if clean_model:
            cmd.extend(["--model", clean_model])
        if session_id:
            cmd.extend(["--resume", session_id])
        return cmd

    raise ValueError(f"Unsupported local CLI agent: {cli_agent}")


def build_cli_agent_prompt(
    *,
    target_note_path: Path,
    source_kind: str,
    book_slug: str,
    book_title: str,
    subject: str,
    course: str,
    template_profile: str,
    chapter_id: str,
    chapter_title: str,
    chapter_pages: str,
    chapter_dump_path: Path,
    page_image_paths: list[Path],
    instruction: str,
    selected_text: str = "",
    resumed: bool = False,
    context_pack: ContextPack | None = None,
) -> str:
    """Build the adaptive Obsidian review-note prompt delivered to the local CLI over stdin."""
    subject_name = (subject or "").strip() or "未分类"
    course_name = (course or "").strip()
    kind_label = SOURCE_KIND_LABELS.get(source_kind, SOURCE_KIND_LABELS["textbook"])
    template_path = f".agents/skills/pdf-review-notes/references/templates/{template_profile}.md"

    # Precision surgical mode: embed only focused 1–3 pages + note outline + local section.
    if context_pack is not None and context_pack.mode == "precision":
        lines: list[str] = [
            f"当前进入 **精准上下文模式**（{context_pack.summary_label}）：",
            "无需重读整章原文，请直接针对目标段落最小化精准修改或解答，保留其余已满意段落与手写批注区不动。",
            "",
            "## 目标文件与基础信息",
            f"- 资料：`{book_title}`（slug: `{book_slug}` · {kind_label}）",
            f"- 所属学科：`{subject_name}`" + (f" · 细分专题：`{course_name}`" if course_name else ""),
            f"- 当前章节：`{chapter_id}` — {chapter_title} ({chapter_pages})",
            f"- **目标 Obsidian 笔记路径**：`{target_note_path}`",
            "- 无损保护规范：保留已有 `mastery` 状态及文末 `## 个人批注与错题补充`（`<!-- user-notes:start -->` ... `<!-- user-notes:end -->`）中的手写内容。",
            f"- {_WRITING_QUALITY_COMPACT}",
        ]

        if context_pack.note_outline:
            lines.append("")
            lines.append("## 当前笔记目录大纲")
            for heading in context_pack.note_outline:
                lines.append(f"- {heading}")

        if context_pack.focused_note_excerpt.strip():
            lines.extend(
                [
                    "",
                    "## 目标笔记局部上下文",
                    "```markdown",
                    context_pack.focused_note_excerpt.strip(),
                    "```",
                ]
            )

        if context_pack.focused_source_context.strip():
            lines.extend(
                [
                    "",
                    "## 已精准定位的相关原文页（已内联，无需重读整章）",
                    context_pack.focused_source_context.strip(),
                ]
            )

        if page_image_paths:
            lines.append("")
            lines.append("## 相关原页高清截图（仅需核对公式/图示时查看）")
            for p in page_image_paths[:6]:
                lines.append(f"- `{p}`")

        if selected_text.strip():
            lines.extend(
                [
                    "",
                    "## 用户选中的笔记片段",
                    "```markdown",
                    selected_text.strip(),
                    "```",
                ]
            )

        lines.extend(
            [
                "",
                "## 用户指令",
                instruction.strip(),
                "",
                "## 精准执行要求",
                f"1. 如需修改/补充笔记，请直接对 `{target_note_path}` 做**最小化精准编辑**，不要重写未涉及的已满意段落；同时确保笔记知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料` 小节，据实列出所有实际查阅并引用的资料标题（`《...》`）、页码/Slide 范围及交叉引用笔记（`[[...]]`），严禁编造未读取的文件。",
                "2. 如用户只是提问或求解释，直接基于上方已定位原文清晰作答，无需改动文件，并在回答末尾附一段简明的 **`引用资料`** 清单（注明引用的课件/章节/笔记与具体页码）。",
                "3. 工具偏好：上方已提供目标笔记与课件路径，请优先使用直接文件工具（`read_file` / `write_file` / `edit_file`），无需为确认目录而执行 `ls` 等外部终端命令。",
                "4. 完成后简明汇报修改位置或核心结论。",
            ]
        )
        return "\n".join(lines)

    if source_kind == "slides":
        adaptive_rule = (
            "本资料为 **单章 PPT / 课件**（`slides`）：严禁按页流水账（不要写“第1页…第2页…”）！"
            "请将碎片化幻灯片要点、讲者备注（`[讲者备注]`）与图示按「知识点总结框架」融合为纯名词数字编号的知识体系，"
            "补全 PPT 跳过的推导过程，保持正文零页码干扰（所有来源统一汇总在文末 `## 引用资料`），直接输出单篇精炼笔记至目标路径。"
        )
    elif source_kind == "single_chapter":
        adaptive_rule = (
            "本资料为 **单章讲义 / 论文 PDF**（`single_chapter`）：请按学科模板提炼单篇结构化精读复习笔记，"
            "直接写入目标路径（无需多余单书目录结构）。"
        )
    else:
        adaptive_rule = (
            "本资料为 **整本教材**（`textbook`）：请按学科模板拆解本章定理/算法/例题与折叠自测题，"
            "写入目标章节笔记路径。"
        )

    lines: list[str] = []
    if resumed:
        lines.extend(
            [
                "继续当前章节的 Obsidian 复习笔记协作任务：",
                f"- 目标 Obsidian 笔记文件（直接修改此文件）：`{target_note_path}`",
                f"- 章节原文路径：`{chapter_dump_path}`",
                f"- {_WRITING_QUALITY_COMPACT}",
            ]
        )
    else:
        lines.extend(
            [
                "你正在协助用户在本地 AI 复习工作台整理 Obsidian 复习笔记，请严格遵循仓库内置 Skill：",
                "- Skill 主规范：`.agents/skills/pdf-review-notes/SKILL.md`",
                "- 自适应资料模式：`.agents/skills/pdf-review-notes/references/adaptive-modes.md`",
                f"- 学科专用模板：`{template_path}`",
                "",
                "## 当前任务上下文",
                f"- 资料标题：`{book_title}`（slug: `{book_slug}`）",
                f"- 资料类型：{kind_label}（`{source_kind}`）",
                f"- 所属学科：`{subject_name}`" + (f" · 细分专题：`{course_name}`" if course_name else ""),
                f"- 当前章节：`{chapter_id}` — {chapter_title} ({chapter_pages})",
                f"- 章节原文/OCR 转储路径：`{chapter_dump_path}`（也可运行 `uv run study chapter {book_slug} {chapter_id}` 查看）",
                f"- **目标 Obsidian 笔记路径（必须直接写入或更新此文件）**：`{target_note_path}`",
                f"- 模式要求：{adaptive_rule}",
                f"- {_WRITING_QUALITY_RULE}",
                "- 引用资料规范：笔记知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）必须包含 `## 引用资料` 小节，据实列出实际查阅并引用的资料标题（`《...》`）、类型、页码/Slide 范围、核对过的截图及交叉引用笔记（`[[...]]`）；严禁编造未读取的文件。",
                "- 无损保护规范：如果目标笔记已存在，请务必保留用户已有的 `mastery` 状态以及文末 `## 个人批注与错题补充`（`<!-- user-notes:start -->` ... `<!-- user-notes:end -->`）中的手写内容；新生成笔记末尾必须包含该批注区块。",
            ]
        )

    if page_image_paths:
        preview_paths = [str(p) for p in page_image_paths[:12]]
        extra_note = f"（共 {len(page_image_paths)} 张，仅列前 12 张）" if len(page_image_paths) > 12 else ""
        lines.append(f"- 重点原页高清截图（核对公式/图表）{extra_note}：")
        for p in preview_paths:
            lines.append(f"  - `{p}`")

    if selected_text.strip():
        lines.extend(
            [
                "",
                "## 用户选中的笔记片段",
                "```markdown",
                selected_text.strip(),
                "```",
            ]
        )

    lines.extend(
        [
            "",
            "## 用户指令",
            instruction.strip(),
            "",
            "## 输出要求",
            f"1. 如果用户要求生成、重写、补全或修改笔记，请**直接编辑写入** `{target_note_path}`（不要只在聊天里贴整篇 Markdown 而不写文件），并必须在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料` 小节，据实列出每份实际引用的资料标题（`《...》`）、页码/Slide 范围及交叉引用 Obsidian 笔记（`[[...]]`），严禁编造未读取的文件。",
            "2. 如果用户只是提问或请教某个概念/推导，直接用清晰中文解答即可，无需改动文件，并在回答末尾附一段简明的 **`引用资料`** 清单，写明本次引用的课件/章节/笔记及具体页码。",
            "3. 工具偏好：目标 Obsidian 笔记与课件原文路径均已给出，请优先使用直接文件工具（`read_file` / `write_file` / `edit_file`），无需为探测外部 Obsidian 目录而额外执行 `ls` 等终端命令。",
            "4. 完成后用简洁的中文向用户汇报你做了哪些核心梳理或修改要点。",
        ]
    )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Unified Golutra-Style Streaming Executor
# ---------------------------------------------------------------------------


def _extract_meaningful_stderr(stderr_lines: list[str], max_lines: int = 6) -> str:
    meaningful = [
        ln
        for ln in stderr_lines
        if ln and not _CODEX_WARN_RE.match(ln) and not _GLOG_LINE_RE.match(ln)
    ]
    return "\n".join(meaningful[-max_lines:]).strip()


def _format_stderr_error(
    cli_label: str,
    returncode: int,
    stderr_lines: list[str],
    *,
    last_tool_error: str = "",
) -> str:
    tail = _extract_meaningful_stderr(stderr_lines)
    if tail:
        return f"{cli_label} 退出异常 (code {returncode})：{tail}"
    clean_tool_err = (last_tool_error or "").strip()
    if clean_tool_err:
        return f"{cli_label} 退出异常 (code {returncode})：{clean_tool_err}"
    return f"{cli_label} 退出异常 (code {returncode})，请检查本地 CLI 登录状态与权限。"


def _synthesize_disk_update_summary(cli_label: str, changed_filenames: list[str]) -> str:
    unique_files = [f.strip() for f in dict.fromkeys(changed_filenames) if f and f.strip()]
    if unique_files:
        files_str = "、".join(f"`{name}`" for name in unique_files)
        return f"已完成并写入笔记：{files_str}，画布已自动同步更新。"
    return f"已完成并写入 Obsidian 笔记（{cli_label}），画布已自动同步更新。"


def _build_empty_exit_error_detail(
    *,
    cli_label: str,
    returncode: int,
    pending_errors: list[CliEvent],
    parser_state: dict[str, Any],
    stderr_lines: list[str],
) -> str:
    if pending_errors:
        detail = str(pending_errors[-1].data.get("detail") or "").strip()
        if detail:
            return detail

    last_tool_err = str(parser_state.get("last_tool_error") or "").strip()
    if last_tool_err:
        return f"执行步骤失败导致对话中止：{last_tool_err}"

    stderr_tail = _extract_meaningful_stderr(stderr_lines)
    if stderr_tail:
        return f"{cli_label} 未返回正文内容且未写入笔记（exit {returncode}）：{stderr_tail}"

    return (
        f"{cli_label} 已退出（exit {returncode}），但未返回任何正文内容也未写入笔记文件，"
        "请点击重试或切换 CLI 引擎。"
    )


def _capture_pre_write_snapshot(
    books_dir: Path | None,
    book_slug: str,
    target_note_path: Path,
    reason: str,
) -> str | None:
    """Create (or resolve deduped) pre-write note snapshot before a CLI mutates an existing note."""
    if books_dir is None or not target_note_path.is_file():
        return None
    try:
        existing_content = target_note_path.read_text(encoding="utf-8")
    except OSError:
        return None
    if not existing_content.strip():
        return None

    try:
        from ai_learning.notes.snapshots import create_note_snapshot, list_note_snapshots
    except ImportError:
        return None

    try:
        snap = create_note_snapshot(
            books_dir=books_dir,
            slug=book_slug,
            filename=target_note_path.name,
            content=existing_content,
            reason=reason,
        )
        if snap is not None:
            return snap.snapshot_id

        # If identical content was already snapshotted as the latest entry, reuse its ID so UI undo stays available.
        digest = hashlib.sha256(existing_content.encode("utf-8")).hexdigest()
        existing_snaps = list_note_snapshots(books_dir, book_slug, target_note_path.name)
        if existing_snaps and existing_snaps[0].sha256 == digest:
            return existing_snaps[0].snapshot_id
    except Exception:
        logger.warning(
            "Pre-write snapshot capture failed for %s/%s",
            book_slug,
            target_note_path.name,
            exc_info=True,
        )
    return None


def _auto_build_context_pack(
    *,
    books_dir: Path | None,
    book_slug: str,
    chapter_id: str,
    target_note_path: Path,
    instruction: str,
    selected_text: str,
) -> ContextPack | None:
    """Automatically build a `ContextPack` from disk metadata when not explicitly supplied."""
    if books_dir is None:
        return None
    try:
        from ai_learning.notes.manager import get_book_meta, get_chapter_content

        book_meta = get_book_meta(books_dir, book_slug)
        chapter_content = get_chapter_content(books_dir, book_slug, chapter_id)
    except Exception:
        return None

    current_note = ""
    if target_note_path.is_file():
        try:
            current_note = target_note_path.read_text(encoding="utf-8")
        except OSError:
            current_note = ""

    supplement_pages: dict[str, list[Any]] = {}
    supplements = getattr(book_meta, "supplements", None) or []
    if supplements:
        try:
            from ai_learning.notes.manager import get_supplement_pages  # type: ignore[attr-defined]

            for sup in supplements:
                sup_ch = getattr(sup, "target_chapter_id", "") or ""
                if sup_ch and sup_ch != chapter_id:
                    continue
                sup_id = getattr(sup, "supplement_id", "")
                if not sup_id:
                    continue
                try:
                    pages = get_supplement_pages(books_dir, book_slug, sup_id)
                    if pages:
                        supplement_pages[sup_id] = pages
                except Exception:
                    continue
        except ImportError:
            pass

    return build_precision_context_pack(
        book=book_meta,
        chapter=chapter_content.chapter,
        pages=chapter_content.pages,
        current_note=current_note,
        user_message=instruction,
        selected_text=selected_text,
        supplement_pages=supplement_pages or None,
    )


async def _run_gated_cli_stream(
    *,
    dispatch_key: tuple[str, str],
    client_message_id: str,
    dispatch_gate: SessionDispatchGate | None,
    factory: Callable[[], AsyncIterator[CliEvent]],
) -> AsyncIterator[CliEvent]:
    """Run an inner CLI event stream behind `SessionDispatchGate` with FIFO queueing,
    message-ID deduplication, and guaranteed release on error or cancellation.
    """
    gate = dispatch_gate if dispatch_gate is not None else session_dispatch_gate
    ticket = gate.reserve(dispatch_key, client_message_id)
    if ticket.duplicate:
        yield make_error_event(
            f"检测到重复消息请求（{ticket.client_message_id}），已跳过重复执行。",
            duplicate=True,
            client_message_id=ticket.client_message_id,
        )
        return

    lease: DispatchLease | None = None
    inner: AsyncIterator[CliEvent] | None = None
    try:
        if ticket.queued:
            yield make_status_event("starting", "当前会话正在执行上一轮任务，已进入队列等待…")
        lease = await gate.acquire_ticket(ticket)
        inner = factory()
        async for evt in inner:
            yield evt
    finally:
        try:
            if inner is not None:
                aclose = getattr(inner, "aclose", None)
                if callable(aclose):
                    await aclose()
        finally:
            if lease is not None:
                gate.release(lease)
            else:
                gate.cancel_ticket(ticket)


async def stream_cli_agent(
    *,
    cli_agent: str,
    project_root: Path,
    target_note_path: Path,
    source_kind: str,
    book_slug: str,
    book_title: str,
    subject: str,
    course: str,
    template_profile: str,
    chapter_id: str,
    chapter_title: str,
    chapter_pages: str,
    chapter_dump_path: Path,
    page_image_paths: list[Path],
    instruction: str,
    selected_text: str = "",
    session_id: str | None = None,
    extra_dirs: list[Path] | None = None,
    registry: ActiveProcessRegistry | None = None,
    context_pack: ContextPack | None = None,
    books_dir: Path | None = None,
    custom_prompt: str | None = None,
    snapshot_reason: str | None = None,
    cli_model: str = "",
    display_model: str = "",
    display_model_label: str = "",
    client_message_id: str = "",
    dispatch_gate: SessionDispatchGate | None = None,
) -> AsyncIterator[CliEvent]:
    """Run a local CLI agent subprocess and yield normalized Golutra-style `CliEvent`s."""
    agent = cli_agent.strip().lower()
    if agent not in LOCAL_CLI_IDS:
        yield make_error_event(f"不支持的本地 CLI 引擎：{cli_agent}")
        return

    driver_label = CLI_LABELS.get(agent, agent)
    if shutil.which(agent) is None:
        yield make_error_event(
            f"未在系统 PATH 中检测到 `{agent}`，请先安装 {driver_label} 或切换到其他可用引擎。"
        )
        return

    async for evt in _run_gated_cli_stream(
        dispatch_key=(book_slug, chapter_id),
        client_message_id=client_message_id,
        dispatch_gate=dispatch_gate,
        factory=lambda: _stream_cli_agent_body(
            agent=agent,
            driver_label=driver_label,
            project_root=project_root,
            target_note_path=target_note_path,
            source_kind=source_kind,
            book_slug=book_slug,
            book_title=book_title,
            subject=subject,
            course=course,
            template_profile=template_profile,
            chapter_id=chapter_id,
            chapter_title=chapter_title,
            chapter_pages=chapter_pages,
            chapter_dump_path=chapter_dump_path,
            page_image_paths=page_image_paths,
            instruction=instruction,
            selected_text=selected_text,
            session_id=session_id,
            extra_dirs=extra_dirs,
            registry=registry,
            context_pack=context_pack,
            books_dir=books_dir,
            custom_prompt=custom_prompt,
            snapshot_reason=snapshot_reason,
            cli_model=cli_model,
            display_model=display_model,
            display_model_label=display_model_label,
        ),
    ):
        yield evt


async def _stream_cli_agent_body(
    *,
    agent: str,
    driver_label: str,
    project_root: Path,
    target_note_path: Path,
    source_kind: str,
    book_slug: str,
    book_title: str,
    subject: str,
    course: str,
    template_profile: str,
    chapter_id: str,
    chapter_title: str,
    chapter_pages: str,
    chapter_dump_path: Path,
    page_image_paths: list[Path],
    instruction: str,
    selected_text: str = "",
    session_id: str | None = None,
    extra_dirs: list[Path] | None = None,
    registry: ActiveProcessRegistry | None = None,
    context_pack: ContextPack | None = None,
    books_dir: Path | None = None,
    custom_prompt: str | None = None,
    snapshot_reason: str | None = None,
    cli_model: str = "",
    display_model: str = "",
    display_model_label: str = "",
) -> AsyncIterator[CliEvent]:
    parser = DRIVER_PARSERS[agent]

    # Ensure target parent directory exists before snapshotting & running CLI.
    try:
        target_note_path.parent.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        yield make_error_event(f"无法创建目标笔记目录 `{target_note_path.parent}`：{exc}")
        return

    # Pre-write safety snapshot before CLI modifies an existing note
    snapshot_id = _capture_pre_write_snapshot(
        books_dir=books_dir,
        book_slug=book_slug,
        target_note_path=target_note_path,
        reason=snapshot_reason or f"before_cli:{agent}",
    )

    # Precision Context Routing (unless a caller provided an explicit custom_prompt)
    resolved_pack = context_pack
    if resolved_pack is None and custom_prompt is None and books_dir is not None:
        resolved_pack = _auto_build_context_pack(
            books_dir=books_dir,
            book_slug=book_slug,
            chapter_id=chapter_id,
            target_note_path=target_note_path,
            instruction=instruction,
            selected_text=selected_text,
        )

    effective_page_images = list(page_image_paths)
    if (
        resolved_pack is not None
        and resolved_pack.mode == "precision"
        and resolved_pack.focused_page_images
        and books_dir is not None
    ):
        book_root = books_dir / book_slug
        focused_paths: list[Path] = []
        for rel_img in resolved_pack.focused_page_images:
            cand = book_root / rel_img
            if cand.is_file():
                focused_paths.append(cand)
        effective_page_images = focused_paths
    elif resolved_pack is not None and resolved_pack.mode == "precision":
        effective_page_images = []

    tracker = ChangeTracker(target_note_path)

    dirs_to_allow: list[Path] = [target_note_path.parent]
    if extra_dirs:
        dirs_to_allow.extend(extra_dirs)

    requested_model = (cli_model or "").strip()
    active_model = requested_model or (display_model or "").strip()
    active_model_label = (display_model_label or "").strip() or active_model

    cmd = build_cli_command(
        agent,
        project_root=project_root,
        add_dirs=dirs_to_allow,
        session_id=session_id,
        model=requested_model,
    )

    if custom_prompt is not None:
        prompt = custom_prompt
    else:
        prompt = build_cli_agent_prompt(
            target_note_path=target_note_path,
            source_kind=source_kind,
            book_slug=book_slug,
            book_title=book_title,
            subject=subject,
            course=course,
            template_profile=template_profile,
            chapter_id=chapter_id,
            chapter_title=chapter_title,
            chapter_pages=chapter_pages,
            chapter_dump_path=chapter_dump_path,
            page_image_paths=effective_page_images,
            instruction=instruction,
            selected_text=selected_text,
            resumed=bool(session_id),
            context_pack=resolved_pack,
        )

    proc_registry = registry if registry is not None else active_processes
    parser_state: dict[str, Any] = {}
    if session_id:
        parser_state["session_id"] = session_id

    captured_session_id: str | None = session_id
    text_chunks: list[str] = []
    stderr_lines: list[str] = []
    had_error = False
    yielded_error = False
    pending_errors: list[CliEvent] = []
    note_updated_on_disk = False
    returncode: int = 0
    context_pack_meta = resolved_pack.to_meta_dict() if resolved_pack is not None else None

    def _enrich_cli_meta(evt: CliEvent) -> CliEvent:
        nonlocal active_model, active_model_label
        runtime_m = str(evt.data.get("model") or evt.data.get("cli_model") or "").strip()
        runtime_lbl = str(
            evt.data.get("model_label") or evt.data.get("cli_model_label") or ""
        ).strip()
        if runtime_m:
            if runtime_m.lower() != active_model.lower():
                active_model = runtime_m
                active_model_label = runtime_lbl or runtime_m
            elif runtime_lbl and not active_model_label:
                active_model_label = runtime_lbl
        evt.data["model"] = active_model
        evt.data["model_label"] = active_model_label or active_model
        evt.data["cli_model"] = active_model
        evt.data["cli_model_label"] = active_model_label or active_model
        if context_pack_meta is not None:
            evt.data["context_pack"] = context_pack_meta
        if snapshot_id is not None:
            evt.data["snapshot_id"] = snapshot_id
        return evt

    yield _enrich_cli_meta(
        make_cli_meta_event(
            cli=agent,
            label=driver_label,
            session_id=captured_session_id,
            resumed=bool(session_id),
            model=active_model,
            model_label=active_model_label,
        )
    )
    starting_msg = (
        f"正在启动 {driver_label} · {active_model_label}…"
        if active_model_label
        else f"正在启动 {driver_label}…"
    )
    yield make_status_event("starting", starting_msg)

    try:
        async for stream_kind, payload in run_cli_subprocess(
            cmd,
            prompt_stdin=prompt,
            cwd=project_root,
            registry=proc_registry,
            registry_key=(book_slug, chapter_id),
        ):
            if stream_kind == "stderr":
                cleaned_err = strip_ansi(str(payload)).strip()
                if cleaned_err:
                    stderr_lines.append(cleaned_err)
                    if len(stderr_lines) > 50:
                        del stderr_lines[:-50]
                continue

            if stream_kind == "stdout":
                parsed_events = parser(str(payload), state=parser_state)
                for evt in parsed_events:
                    if evt.event == "cli_meta":
                        if evt.data.get("session_id"):
                            captured_session_id = str(evt.data["session_id"])
                        evt = _enrich_cli_meta(evt)
                    elif evt.event == "token":
                        delta = str(evt.data.get("delta") or "")
                        if delta:
                            text_chunks.append(delta)
                    elif evt.event == "error":
                        had_error = True
                        if parser_state.get("result_failed"):
                            yielded_error = True
                            yield evt
                        else:
                            pending_errors.append(evt)
                        continue

                    yield evt

                    # Mid-run deterministic check whenever a tool completes!
                    if evt.event == "tool_event" and evt.data.get("status") == "done":
                        changed, fresh_content = tracker.check()
                        if changed and fresh_content is not None:
                            note_updated_on_disk = True
                            fc_evt = make_file_changed_event(
                                path=target_note_path,
                                filename=target_note_path.name,
                                content=fresh_content,
                            )
                            if snapshot_id is not None:
                                fc_evt.data["snapshot_id"] = snapshot_id
                            yield fc_evt
                continue

            if stream_kind == "exit":
                returncode = int(payload)
    except Exception as exc:
        yield make_error_event(f"启动 {driver_label} 失败：{exc}")
        return

    # Final post-run deterministic disk check!
    changed_final, fresh_final = tracker.check()
    if changed_final and fresh_final is not None:
        note_updated_on_disk = True
        fc_final_evt = make_file_changed_event(
            path=target_note_path,
            filename=target_note_path.name,
            content=fresh_final,
        )
        if snapshot_id is not None:
            fc_final_evt.data["snapshot_id"] = snapshot_id
        yield fc_final_evt
    elif tracker.has_changed_since_start():
        note_updated_on_disk = True

    if proc_registry.was_cancelled(book_slug, chapter_id):
        yield make_error_event(f"已手动停止 {driver_label} 生成。")
        return

    final_text = "".join(text_chunks).strip()
    result_failed = bool(parser_state.get("result_failed"))
    recovered_from_error = (
        returncode == 0
        and not result_failed
        and (bool(final_text) or note_updated_on_disk)
    )

    if had_error and not recovered_from_error:
        if not yielded_error:
            if pending_errors:
                yield pending_errors[-1]
            else:
                yield make_error_event(
                    _build_empty_exit_error_detail(
                        cli_label=driver_label,
                        returncode=returncode,
                        pending_errors=pending_errors,
                        parser_state=parser_state,
                        stderr_lines=stderr_lines,
                    )
                )
        return

    if returncode != 0:
        yield make_error_event(
            _format_stderr_error(
                driver_label,
                returncode,
                stderr_lines,
                last_tool_error=str(parser_state.get("last_tool_error") or ""),
            )
        )
        return

    if not final_text:
        if note_updated_on_disk:
            final_text = _synthesize_disk_update_summary(driver_label, [target_note_path.name])
        else:
            yield make_error_event(
                _build_empty_exit_error_detail(
                    cli_label=driver_label,
                    returncode=returncode,
                    pending_errors=pending_errors,
                    parser_state=parser_state,
                    stderr_lines=stderr_lines,
                )
            )
            return

    yield make_status_event("done", f"{driver_label} 执行完成")
    done_evt = make_done_event(
        text=final_text,
        session_id=captured_session_id,
        note_updated_on_disk=note_updated_on_disk,
        model=active_model,
        model_label=active_model_label,
    )
    if snapshot_id is not None:
        done_evt.data["snapshot_id"] = snapshot_id
    if context_pack_meta is not None:
        done_evt.data["context_pack"] = context_pack_meta
    yield done_evt


# ---------------------------------------------------------------------------
# Subject-Level & General Free Chat (Zero-Upload Q&A + Direct Obsidian Notes)
# ---------------------------------------------------------------------------

_SUBJECT_DISCIPLINE_LABELS: dict[str, tuple[str, str]] = {
    "stem_math": (
        "数理推导类（stem_math）",
        "侧重严格定义、定理条件与证明逻辑、完整 LaTeX 公式推导、符号物理/几何含义与典型计算/证明题拆解。",
    ),
    "cs_engineering": (
        "计算机与工程类（cs_engineering）",
        "按主题选用数据实例、结构图、时序图或状态快照、核心算法/协议与伪代码/SQL、复杂度分析、设计权衡（Trade-offs）对比表以及工程实践常见坑点。",
    ),
    "concept_memory": (
        "概念记忆类（concept_memory）",
        "侧重核心概念精确定义、易混淆概念辨析对比表、知识树/因果链 Mermaid 图、记忆口诀与经典案例分析。",
    ),
}


def build_subject_chat_prompt(
    *,
    subject: str,
    template_profile: str,
    instruction: str,
    subject_dir: Path | None = None,
    active_note_filename: str = "",
    active_note_content: str = "",
    existing_notes: list[str] | None = None,
    selected_text: str = "",
    resumed: bool = False,
) -> str:
    """Build a subject-scoped (or `__general__`) free-chat prompt for local CLI agents."""
    clean_subject = (subject or "").strip()
    is_general = not clean_subject or clean_subject == "__general__"
    template_path = f".agents/skills/pdf-review-notes/references/templates/{template_profile}.md"
    profile_label, profile_focus = _SUBJECT_DISCIPLINE_LABELS.get(
        template_profile, _SUBJECT_DISCIPLINE_LABELS["stem_math"]
    )

    lines: list[str] = []

    if is_general:
        if resumed:
            lines.extend(
                [
                    "继续当前自由学习对话（通用答疑模式）：",
                    f"- {_WRITING_QUALITY_COMPACT}",
                    "- 如回答引用了用户提供的资料或笔记，请在回答末尾附简明 **`引用资料`** 清单（绝不编造未读取的文件）；如应要求写入笔记，知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）须包含 `## 引用资料`。",
                ]
            )
        else:
            lines.extend(
                [
                    "你是一位精通多学科教学与费曼学习法的本地 AI 学习助教，正在与用户进行自由学习对话。",
                    f"- {_WRITING_QUALITY_COMPACT}",
                    "- 回答概念理解、公式推导、习题拆解或知识框架梳理问题时，请直接用结构清晰的中文解答。",
                    "- 数学公式请严格使用标准 LaTeX（行内 `$...$`，独立公式 `$$...$$`），复杂机制可附带 Mermaid 图或对比表。",
                    "- 如回答中引用了用户提供的课件、章节或已有笔记，请在回答末尾附简明 **`引用资料`** 清单注明出处与页码（严禁编造未读取的文件）；如应明确要求撰写笔记，须在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料`。",
                    "- 当前未指定具体 Obsidian 学科目录，除非用户明确指定文件路径，否则直接对话解答即可，无需写入文件。",
                ]
            )
    else:
        safe_tag_subject = sanitize_filename(clean_subject, fallback="未分类")
        nested_tag = f"AI复习笔记/{safe_tag_subject}"

        if resumed:
            lines.extend(
                [
                    f"继续「{clean_subject}」学科目录的 AI 学习与 Obsidian 笔记协作对话：",
                    f"- 所属学科：`{clean_subject}`（模板：`{template_path}`）",
                    f"- {_WRITING_QUALITY_COMPACT}",
                    "- 引用资料要求：撰写或更新笔记时，知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）必须包含 `## 引用资料` 小节，据实列出每份实际读取的资料标题（`《...》`）、页码/Slide 范围及交叉引用笔记（`[[...]]`），严禁编造未读取的文件；直接对话答疑时如引用了资料/笔记，也在回答末尾附简明 **`引用资料`** 清单。",
                ]
            )
            if subject_dir is not None:
                lines.append(f"- Obsidian 学科目录：`{subject_dir}`")
            if active_note_filename.strip():
                lines.append(f"- 当前右侧画布打开的笔记：`{active_note_filename.strip()}`")
        else:
            lines.extend(
                [
                    f"你正在本地 AI 复习工作台的「{clean_subject}」学科目录中协助用户学习与整理 Obsidian 笔记。",
                    "",
                    "## 学科上下文",
                    f"- 所属学科：`{clean_subject}`",
                    f"- 学科风格模板：{profile_label} — {profile_focus}",
                    f"- 学科模板规范路径：`{template_path}`（主 Skill：`.agents/skills/pdf-review-notes/SKILL.md`）",
                ]
            )
            if subject_dir is not None:
                lines.append(f"- **Obsidian 学科目录（写笔记时直接落盘到此目录）**：`{subject_dir}`")
            if existing_notes:
                preview = ", ".join(f"`{name}`" for name in existing_notes[:20])
                extra = f"（共 {len(existing_notes)} 篇）" if len(existing_notes) > 20 else ""
                lines.append(f"- 该学科目录已有笔记{extra}：{preview}")
            if active_note_filename.strip():
                lines.append(f"- 当前右侧画布打开的笔记：`{active_note_filename.strip()}`")

            lines.extend(
                [
                    "",
                    "## 协作规则（重要）",
                    "1. **纯概念问答 / 刷题答疑 / 框架讲解**：如果用户只是提问、要求通俗讲解某个概念、推导公式或出练习题，请直接用清晰的中文、标准 LaTeX 公式（`$...$` / `$$...$$`）与结构化要点作答，**不要随意创建或改动磁盘文件**；如回答引用了课程课件、章节或已有 Obsidian 笔记，务必在回答末尾附一段简明的 **`引用资料`** 清单注明引用文件与页码/Slide 范围（严禁编造未读取的资料）。",
                    "2. **新建或更新专题笔记写入 Obsidian**：仅当用户明确要求“写一篇复习笔记”“新建专题笔记”“整理并保存到 Obsidian”或修改当前笔记时：",
                ]
            )
            if subject_dir is not None:
                lines.append(
                    f"   - 请直接写入 `{subject_dir}/<清晰中文专题名>.md`（或更新指定笔记 `{subject_dir}/{active_note_filename.strip() or '<笔记名>.md'}`）。"
                )
            lines.extend(
                [
                    f"   - 严格遵循学科模板 `{template_path}`，包含规范 YAML Frontmatter（`title`、`subject: \"{clean_subject}\"`、`source_kind: single_chapter`、`template_profile: {template_profile}`、`mastery: 待复习`、`tags: [AI复习笔记, {nested_tag}]`、`updated`）。",
                    "   - 知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）**必须包含 `## 引用资料` 小节**，据实列出本次实际查阅并引用的每份资料标题（`《...》`）、页码/Slide 范围（跨多讲综合须逐一列明各讲及对应范围）及交叉引用 Obsidian 笔记（`[[...]]`），严禁编造未读取的文件。",
                    "   - 文末必须保留个人批注区（`## 个人批注与错题补充` 及 `<!-- user-notes:start -->` ... `<!-- user-notes:end -->`），若修改已有笔记则务必无损保留用户原有的 `mastery` 与手写批注。",
                    "   - 工具偏好：上方已列出该学科目录中现有的 Obsidian 笔记清单，请优先使用直接文件工具（`read_file` / `write_file` / `edit_file`）读写目标文件，无需为确认目录而执行 `ls` 等外部终端命令。",
                    "   - 写完文件后，用简洁中文汇报创建/更新的文件名与核心结构，右侧画布会自动打开并热刷新。",
                    f"3. {_WRITING_QUALITY_RULE}",
                ]
            )

    if active_note_content.strip() and not resumed:
        excerpt = active_note_content.strip()
        if len(excerpt) > 8000:
            excerpt = excerpt[:8000] + "\n...（笔记较长，如需全文可直接读取磁盘文件）"
        lines.extend(
            [
                "",
                f"## 当前画布笔记内容参考（`{active_note_filename.strip() or '当前笔记'}`）",
                "```markdown",
                excerpt,
                "```",
            ]
        )

    if selected_text.strip():
        lines.extend(
            [
                "",
                "## 用户选中的片段",
                "```markdown",
                selected_text.strip(),
                "```",
            ]
        )

    lines.extend(
        [
            "",
            "## 用户问题 / 指令",
            instruction.strip(),
        ]
    )
    return "\n".join(lines)


def build_subject_manual_prompt(
    *,
    subject: str,
    template_profile: str,
    instruction: str,
    subject_dir: Path | None = None,
    active_note_filename: str = "",
    active_note_content: str = "",
    existing_notes: list[str] | None = None,
    selected_text: str = "",
) -> str:
    """Build a copy-ready prompt for manual terminal AI collaboration in subject/general chat."""
    return build_subject_chat_prompt(
        subject=subject,
        template_profile=template_profile,
        instruction=instruction,
        subject_dir=subject_dir,
        active_note_filename=active_note_filename,
        active_note_content=active_note_content,
        existing_notes=existing_notes,
        selected_text=selected_text,
        resumed=False,
    )


async def stream_subject_llm_chat(
    *,
    cfg: AppConfig,
    subject: str,
    template_profile: str,
    history: list[dict[str, Any]],
    user_message: str,
    selected_text: str = "",
    active_note_filename: str = "",
    active_note_content: str = "",
    existing_notes: list[str] | None = None,
) -> AsyncIterator[str]:
    """Stream tokens from an OpenAI-compatible API for subject-level or `__general__` free chat."""
    from openai import AsyncOpenAI

    api_key = cfg.llm_api_key.strip() or "ollama"
    base_url = cfg.llm_base_url.strip() or None
    model = cfg.llm_model.strip()
    if not model:
        raise ValueError("尚未配置 LLM_MODEL，请在设置中填写模型或切换到本地终端 CLI 模式。")

    clean_subject = (subject or "").strip()
    is_general = not clean_subject or clean_subject == "__general__"
    profile_label, profile_focus = _SUBJECT_DISCIPLINE_LABELS.get(
        template_profile, _SUBJECT_DISCIPLINE_LABELS["stem_math"]
    )

    system_lines = [
        "你是一位精通多学科教学与费曼学习法的 AI 学习与复习笔记助教。",
        "- 回答问题时语言清晰精炼，数学公式严格使用标准 LaTeX（行内 `$...$`，独立公式 `$$...$$`），复杂结构可用 Mermaid 图与对比表辅助说明。",
        f"- {_WRITING_QUALITY_RULE}",
        "- 如果用户只是提问、探讨概念或刷题答疑，直接清晰作答即可；若回答引用了当前笔记或课程资料，请在回答末尾附一段简明的 **`引用资料`** 清单（注明引用的课件/章节/笔记及页码，严禁编造未读取的文件）。",
    ]
    if is_general:
        system_lines.append("- 当前处于「自由学习对话」模式，可自由回答任意学科问题。")
    else:
        safe_tag = sanitize_filename(clean_subject, fallback="未分类")
        system_lines.extend(
            [
                f"- 当前所属学科：`{clean_subject}`（模板风格：{profile_label} — {profile_focus}）。",
                f"- 如果用户明确要求撰写一篇可保存到 Obsidian 的完整复习笔记，请把完整 Markdown（含 YAML Frontmatter：`title`、`subject: \"{clean_subject}\"`、`mastery: 待复习`、`tags: [AI复习笔记, AI复习笔记/{safe_tag}]`，知识点末尾紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前必须包含 `## 引用资料` 小节据实列出实际引用的资料标题 `《...》`、页码/Slide 范围与 `[[...]]` 关联笔记且严禁编造未读来源，以及文末 `## 个人批注与错题补充` 的 `<!-- user-notes:start -->` ... `<!-- user-notes:end -->` 标记）包裹在 ` ```canvas ... ``` ` 代码块中。",
            ]
        )

    context_lines: list[str] = []
    if existing_notes:
        context_lines.append(
            f"当前学科目录已有笔记：{', '.join(existing_notes[:20])}"
        )
    if active_note_content.strip():
        excerpt = active_note_content.strip()[:10000]
        context_lines.extend(
            [
                f"### 右侧画布当前笔记（{active_note_filename.strip() or '当前笔记'}）",
                excerpt,
            ]
        )

    messages: list[dict[str, str]] = [{"role": "system", "content": "\n".join(system_lines)}]
    if context_lines:
        messages.append({"role": "system", "content": "\n\n".join(context_lines)})

    for msg in history[-10:]:
        role = msg.get("role")
        content = str(msg.get("content", "")).strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})

    final_user = user_message.strip()
    if selected_text.strip():
        final_user = (
            f"【我选中了右侧笔记中的这段内容】\n> {selected_text.strip()}\n\n"
            f"【我的问题/指令】\n{final_user}"
        )
    messages.append({"role": "user", "content": final_user})

    client = AsyncOpenAI(api_key=api_key, base_url=base_url)
    stream = await client.chat.completions.create(
        model=model,
        messages=messages,  # type: ignore[arg-type]
        stream=True,
        temperature=0.3,
    )
    async for chunk in stream:
        if not chunk.choices:
            continue
        delta = chunk.choices[0].delta
        if delta and delta.content:
            yield delta.content


async def stream_subject_cli_agent(
    *,
    cli_agent: str,
    project_root: Path,
    subject: str,
    template_profile: str,
    instruction: str,
    subject_dir: Path | None = None,
    active_note_filename: str = "",
    active_note_content: str = "",
    existing_notes: list[str] | None = None,
    selected_text: str = "",
    session_id: str | None = None,
    extra_dirs: list[Path] | None = None,
    registry: ActiveProcessRegistry | None = None,
    registry_key: tuple[str, str] | None = None,
    cli_model: str = "",
    display_model: str = "",
    display_model_label: str = "",
    client_message_id: str = "",
    dispatch_gate: SessionDispatchGate | None = None,
) -> AsyncIterator[CliEvent]:
    """Run a local CLI agent for subject-level or `__general__` free chat with directory tracking."""
    agent = cli_agent.strip().lower()
    if agent not in LOCAL_CLI_IDS:
        yield make_error_event(f"不支持的本地 CLI 引擎：{cli_agent}")
        return

    driver_label = CLI_LABELS.get(agent, agent)
    if shutil.which(agent) is None:
        yield make_error_event(
            f"未在系统 PATH 中检测到 `{agent}`，请先安装 {driver_label} 或切换到其他可用引擎。"
        )
        return

    effective_key = registry_key if registry_key is not None else (f"subject:{subject}", "chat")
    async for evt in _run_gated_cli_stream(
        dispatch_key=effective_key,
        client_message_id=client_message_id,
        dispatch_gate=dispatch_gate,
        factory=lambda: _stream_subject_cli_agent_body(
            agent=agent,
            driver_label=driver_label,
            project_root=project_root,
            subject=subject,
            template_profile=template_profile,
            instruction=instruction,
            subject_dir=subject_dir,
            active_note_filename=active_note_filename,
            active_note_content=active_note_content,
            existing_notes=existing_notes,
            selected_text=selected_text,
            session_id=session_id,
            extra_dirs=extra_dirs,
            registry=registry,
            effective_key=effective_key,
            cli_model=cli_model,
            display_model=display_model,
            display_model_label=display_model_label,
        ),
    ):
        yield evt


async def _stream_subject_cli_agent_body(
    *,
    agent: str,
    driver_label: str,
    project_root: Path,
    subject: str,
    template_profile: str,
    instruction: str,
    subject_dir: Path | None = None,
    active_note_filename: str = "",
    active_note_content: str = "",
    existing_notes: list[str] | None = None,
    selected_text: str = "",
    session_id: str | None = None,
    extra_dirs: list[Path] | None = None,
    registry: ActiveProcessRegistry | None = None,
    effective_key: tuple[str, str],
    cli_model: str = "",
    display_model: str = "",
    display_model_label: str = "",
) -> AsyncIterator[CliEvent]:
    parser = DRIVER_PARSERS[agent]

    if subject_dir is not None:
        try:
            subject_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            yield make_error_event(f"无法访问学科目录 `{subject_dir}`：{exc}")
            return

    tracker = DirectoryChangeTracker(subject_dir)

    dirs_to_allow: list[Path] = []
    if subject_dir is not None:
        dirs_to_allow.append(subject_dir)
    if extra_dirs:
        dirs_to_allow.extend(extra_dirs)

    requested_model = (cli_model or "").strip()
    active_model = requested_model or (display_model or "").strip()
    active_model_label = (display_model_label or "").strip() or active_model

    cmd = build_cli_command(
        agent,
        project_root=project_root,
        add_dirs=dirs_to_allow,
        session_id=session_id,
        model=requested_model,
    )

    prompt = build_subject_chat_prompt(
        subject=subject,
        template_profile=template_profile,
        instruction=instruction,
        subject_dir=subject_dir,
        active_note_filename=active_note_filename,
        active_note_content=active_note_content,
        existing_notes=existing_notes,
        selected_text=selected_text,
        resumed=bool(session_id),
    )

    proc_registry = registry if registry is not None else active_processes
    parser_state: dict[str, Any] = {}
    if session_id:
        parser_state["session_id"] = session_id

    captured_session_id: str | None = session_id
    text_chunks: list[str] = []
    stderr_lines: list[str] = []
    changed_filenames: list[str] = []
    had_error = False
    yielded_error = False
    pending_errors: list[CliEvent] = []
    note_updated_on_disk = False
    returncode: int = 0

    def _enrich_subject_meta(evt: CliEvent) -> CliEvent:
        nonlocal active_model, active_model_label
        runtime_m = str(evt.data.get("model") or evt.data.get("cli_model") or "").strip()
        runtime_lbl = str(
            evt.data.get("model_label") or evt.data.get("cli_model_label") or ""
        ).strip()
        if runtime_m:
            if runtime_m.lower() != active_model.lower():
                active_model = runtime_m
                active_model_label = runtime_lbl or runtime_m
            elif runtime_lbl and not active_model_label:
                active_model_label = runtime_lbl
        evt.data["model"] = active_model
        evt.data["model_label"] = active_model_label or active_model
        evt.data["cli_model"] = active_model
        evt.data["cli_model_label"] = active_model_label or active_model
        return evt

    yield _enrich_subject_meta(
        make_cli_meta_event(
            cli=agent,
            label=driver_label,
            session_id=captured_session_id,
            resumed=bool(session_id),
            model=active_model,
            model_label=active_model_label,
        )
    )
    starting_msg = (
        f"正在启动 {driver_label} · {active_model_label}…"
        if active_model_label
        else f"正在启动 {driver_label}…"
    )
    yield make_status_event("starting", starting_msg)

    try:
        async for stream_kind, payload in run_cli_subprocess(
            cmd,
            prompt_stdin=prompt,
            cwd=project_root,
            registry=proc_registry,
            registry_key=effective_key,
        ):
            if stream_kind == "stderr":
                cleaned_err = strip_ansi(str(payload)).strip()
                if cleaned_err:
                    stderr_lines.append(cleaned_err)
                    if len(stderr_lines) > 50:
                        del stderr_lines[:-50]
                continue

            if stream_kind == "stdout":
                parsed_events = parser(str(payload), state=parser_state)
                for evt in parsed_events:
                    if evt.event == "cli_meta":
                        if evt.data.get("session_id"):
                            captured_session_id = str(evt.data["session_id"])
                        evt = _enrich_subject_meta(evt)
                    elif evt.event == "token":
                        delta = str(evt.data.get("delta") or "")
                        if delta:
                            text_chunks.append(delta)
                    elif evt.event == "error":
                        had_error = True
                        if parser_state.get("result_failed"):
                            yielded_error = True
                            yield evt
                        else:
                            pending_errors.append(evt)
                        continue

                    yield evt

                    # Mid-run deterministic directory scan whenever a tool completes!
                    if evt.event == "tool_event" and evt.data.get("status") == "done":
                        for changed_path, fresh_content in tracker.check():
                            note_updated_on_disk = True
                            changed_filenames.append(changed_path.name)
                            yield make_file_changed_event(
                                path=changed_path,
                                filename=changed_path.name,
                                content=fresh_content,
                                subject=subject,
                            )
                continue

            if stream_kind == "exit":
                returncode = int(payload)
    except Exception as exc:
        yield make_error_event(f"启动 {driver_label} 失败：{exc}")
        return

    # Final post-run deterministic directory scan!
    for changed_path, fresh_content in tracker.check():
        note_updated_on_disk = True
        changed_filenames.append(changed_path.name)
        yield make_file_changed_event(
            path=changed_path,
            filename=changed_path.name,
            content=fresh_content,
            subject=subject,
        )
    if not note_updated_on_disk and tracker.has_changed_since_start():
        note_updated_on_disk = True

    if proc_registry.was_cancelled(effective_key[0], effective_key[1]):
        yield make_error_event(f"已手动停止 {driver_label} 生成。")
        return

    final_text = "".join(text_chunks).strip()
    result_failed = bool(parser_state.get("result_failed"))
    recovered_from_error = (
        returncode == 0
        and not result_failed
        and (bool(final_text) or note_updated_on_disk)
    )

    if had_error and not recovered_from_error:
        if not yielded_error:
            if pending_errors:
                yield pending_errors[-1]
            else:
                yield make_error_event(
                    _build_empty_exit_error_detail(
                        cli_label=driver_label,
                        returncode=returncode,
                        pending_errors=pending_errors,
                        parser_state=parser_state,
                        stderr_lines=stderr_lines,
                    )
                )
        return

    if returncode != 0:
        yield make_error_event(
            _format_stderr_error(
                driver_label,
                returncode,
                stderr_lines,
                last_tool_error=str(parser_state.get("last_tool_error") or ""),
            )
        )
        return

    if not final_text:
        if note_updated_on_disk:
            final_text = _synthesize_disk_update_summary(driver_label, changed_filenames)
        else:
            yield make_error_event(
                _build_empty_exit_error_detail(
                    cli_label=driver_label,
                    returncode=returncode,
                    pending_errors=pending_errors,
                    parser_state=parser_state,
                    stderr_lines=stderr_lines,
                )
            )
            return

    yield make_status_event("done", f"{driver_label} 执行完成")
    done_evt = make_done_event(
        text=final_text,
        session_id=captured_session_id,
        note_updated_on_disk=note_updated_on_disk,
        model=active_model,
        model_label=active_model_label,
    )
    if changed_filenames:
        done_evt.data["changed_files"] = list(dict.fromkeys(changed_filenames))
    yield done_evt


async def stream_side_chat_cli_agent(
    *,
    cli_agent: str,
    project_root: Path,
    prompt: str,
    cli_model: str = "",
    subject: str = "",
    registry: ActiveProcessRegistry | None = None,
) -> AsyncIterator[CliEvent]:
    """Run a lightweight stateless read-only CLI clarification turn for Side-Chat."""
    agent = cli_agent.strip().lower()
    if agent not in DRIVER_PARSERS:
        yield make_error_event(f"不支持的 CLI 引擎：{cli_agent}")
        return

    driver_label = CLI_LABELS.get(agent, agent)
    parser = DRIVER_PARSERS[agent]
    proc_registry = registry if registry is not None else active_processes
    cmd, stdin_text, clean_env = build_cli_command(
        agent,
        prompt,
        project_root,
        cli_model=cli_model,
    )

    parser_state: dict[str, Any] = {}
    text_chunks: list[str] = []
    stderr_lines: list[str] = []
    pending_errors: list[str] = []
    returncode = 0
    cancelled = False

    async for item_type, payload in run_cli_subprocess(
        cmd,
        cwd=project_root,
        env=clean_env,
        stdin_text=stdin_text,
        registry=proc_registry,
        book_slug=f"side:{subject or 'general'}",
        chapter_id="side_chat",
    ):
        if item_type == "stdout_line":
            events = parser(str(payload), parser_state)
            for evt in events:
                if evt.event == "token":
                    delta = str(evt.data.get("delta") or "")
                    if delta:
                        text_chunks.append(delta)
                        yield evt
                elif evt.event == "error":
                    detail = str(evt.data.get("detail") or "").strip()
                    if detail:
                        pending_errors.append(detail)
        elif item_type == "stderr_line":
            line = str(payload).strip()
            if line:
                stderr_lines.append(line)
        elif item_type == "cancelled":
            cancelled = True
            yield make_error_event("旁路提问已中止。")
            return
        elif item_type == "exit":
            returncode = int(payload) if isinstance(payload, int) else 0

    if cancelled:
        return

    final_text = "".join(text_chunks).strip()
    if not final_text:
        fallback = str(parser_state.get("result_text") or "").strip()
        if fallback:
            final_text = fallback
            yield make_token_event(final_text)

    if returncode != 0 and not final_text:
        yield make_error_event(
            _format_stderr_error(driver_label, returncode, stderr_lines)
        )
        return

    if not final_text:
        yield make_error_event(
            _build_empty_exit_error_detail(
                cli_label=driver_label,
                returncode=returncode,
                pending_errors=pending_errors,
                parser_state=parser_state,
                stderr_lines=stderr_lines,
            )
        )
        return

    yield make_done_event(text=final_text)


# ---------------------------------------------------------------------------
# File-Independent Thread Chat (Dynamic Per-Turn Context + Multi-File Refs)
# ---------------------------------------------------------------------------


def _resolve_thread_effective_subject(
    subject: str,
    active_book: BookMetadata | None,
) -> str:
    clean = (subject or "").strip()
    if clean == "__general__":
        clean = ""
    if not clean and active_book is not None:
        clean = (getattr(active_book, "subject", "") or "").strip()
    return clean


def _resolve_thread_template_profile(
    template_profile: str,
    subject: str,
    active_book: BookMetadata | None,
) -> str:
    clean_tpl = (template_profile or "").strip()
    if clean_tpl in _SUBJECT_DISCIPLINE_LABELS:
        return clean_tpl
    if active_book is not None:
        book_tpl = str(getattr(active_book, "template_profile", "") or "").strip()
        if book_tpl in _SUBJECT_DISCIPLINE_LABELS:
            return book_tpl
    if subject:
        return infer_template_profile(subject)
    return "stem_math"


def _format_extra_context_section(
    extra_context_items: list[dict[str, str]] | None,
) -> list[str]:
    if not extra_context_items:
        return []
    lines: list[str] = [
        "",
        "## 本轮额外引用的参考资料（跨文件上下文）",
        "用户在本次对话中同时引用了以下资料，请结合这些资料进行跨课件对比、知识串联或综合解答：",
    ]
    idx = 0
    for item in extra_context_items:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or item.get("label") or "").strip()
        dump_path = str(item.get("dump_path") or "").strip()
        note_path = str(item.get("note_path") or "").strip()
        pages_dir = str(item.get("pages_dir") or "").strip()
        ref_slug = str(item.get("book_slug") or "").strip()
        ref_chapter = str(item.get("chapter_id") or "").strip()
        ref_subject = str(item.get("subject") or "").strip()
        if not any((title, dump_path, note_path, pages_dir)):
            continue
        idx += 1
        meta_bits: list[str] = []
        if ref_slug:
            meta_bits.append(f"slug: `{ref_slug}`" + (f" / `{ref_chapter}`" if ref_chapter else ""))
        if ref_subject:
            meta_bits.append(f"学科: `{ref_subject}`")
        header = f"{idx}. **{title or ref_slug or '参考资料'}**"
        if meta_bits:
            header += f"（{' · '.join(meta_bits)}）"
        lines.append(header)
        if dump_path:
            lines.append(f"   - 解析原文路径：`{dump_path}`")
        if note_path:
            lines.append(f"   - Obsidian 笔记路径：`{note_path}`")
        if pages_dir:
            lines.append(f"   - 原页截图目录：`{pages_dir}`")
    return lines if idx > 0 else []


def _collect_book_page_images(
    books_dir: Path | None,
    active_book: BookMetadata | None,
    active_chapter: ChapterMeta | None,
) -> list[Path]:
    if books_dir is None or active_book is None or active_chapter is None:
        return []
    pages_dir = books_dir / active_book.slug / "pages"
    priority_nums = sorted(
        set(
            list(getattr(active_chapter, "formula_heavy_pages", []) or [])
            + list(getattr(active_chapter, "scanned_pages", []) or [])
        )
    )
    images: list[Path] = []
    seen: set[Path] = set()
    for pnum in priority_nums:
        cand = pages_dir / f"page_{pnum:04d}.png"
        if cand.is_file() and cand not in seen:
            seen.add(cand)
            images.append(cand)
    for rel_img in getattr(active_chapter, "page_images", []) or []:
        cand = books_dir / active_book.slug / rel_img
        if cand.is_file() and cand not in seen:
            seen.add(cand)
            images.append(cand)
    return images


def _format_course_catalog_section(
    course_catalog: dict[str, Any] | None,
    *,
    active_slug: str = "",
    active_chapter_id: str = "",
    excerpts_only: bool = False,
) -> list[str]:
    """Render the active course workspace catalog so the AI can autonomously browse all materials & notes."""
    if not isinstance(course_catalog, dict):
        return []
    subj = str(course_catalog.get("subject") or "").strip()
    if not subj or subj == "__general__":
        return []

    tpl_profile = str(course_catalog.get("template_profile") or "").strip() or infer_template_profile(subj)
    tpl_path = str(course_catalog.get("template_path") or "").strip() or (
        f".agents/skills/pdf-review-notes/references/templates/{tpl_profile}.md"
    )
    profile_label, profile_focus = _SUBJECT_DISCIPLINE_LABELS.get(
        tpl_profile, _SUBJECT_DISCIPLINE_LABELS["stem_math"]
    )
    obsidian_dir = str(course_catalog.get("obsidian_subject_dir") or "").strip()
    materials = course_catalog.get("materials") if isinstance(course_catalog.get("materials"), list) else []
    existing_notes = (
        course_catalog.get("existing_notes")
        if isinstance(course_catalog.get("existing_notes"), list)
        else []
    )

    lines: list[str] = [
        "",
        "## 当前课程知识库（可自由翻阅）",
        f"- 所属课程/学科：`{subj}`",
        f"- 学科风格模板：{profile_label} — {profile_focus}",
        f"- 学科模板规范路径：`{tpl_path}`（写作总纲：`.agents/skills/pdf-review-notes/references/note-template.md`；可视化规范：`.agents/skills/pdf-review-notes/references/interactive-diagrams.md`）",
    ]
    subj_supplement = get_subject_supplement_path(subj)
    if subj_supplement:
        lines.append(f"- 学科专题补充规范：`{subj_supplement}`")
    if obsidian_dir:
        lines.append(f"- **Obsidian 学科目录（笔记读写根目录）**：`{obsidian_dir}`")

    if existing_notes:
        lines.append(f"- 该课程已有 Obsidian 笔记（共 {len(existing_notes)} 篇）：")
        for note_item in existing_notes[:40]:
            if isinstance(note_item, dict):
                fname = str(note_item.get("filename") or "").strip()
                npath = str(note_item.get("path") or "").strip()
                if fname and npath:
                    lines.append(f"  - `{fname}` → `{npath}`")
                elif fname:
                    lines.append(f"  - `{fname}`")
            elif isinstance(note_item, str) and note_item.strip():
                lines.append(f"  - `{note_item.strip()}`")
        if len(existing_notes) > 40:
            lines.append(f"  - …（其余 {len(existing_notes) - 40} 篇可直接列出目录 `{obsidian_dir}` 查看）")
    elif obsidian_dir:
        lines.append("- 该课程已有 Obsidian 笔记：暂无（可按需新建专题或章节笔记至上方目录）")

    if materials:
        lines.append(f"- 该课程全部已解析课件/教材清单（共 {len(materials)} 份，按课次/章节排序，可按需自主读取）：")
        for idx, mat in enumerate(materials, start=1):
            if not isinstance(mat, dict):
                continue
            m_title = str(mat.get("title") or mat.get("slug") or f"资料 {idx}").strip()
            m_slug = str(mat.get("slug") or "").strip()
            m_kind = str(mat.get("source_kind") or "textbook").strip()
            m_kind_label = SOURCE_KIND_LABELS.get(m_kind, m_kind)
            m_pages = mat.get("page_count")
            pages_hint = f" · {m_pages} 页" if isinstance(m_pages, int) and m_pages > 0 else ""
            focus_tag = " **[当前画布聚焦]**" if active_slug and m_slug == active_slug else ""
            lines.append(
                f"  {idx}. **{m_title}**（slug: `{m_slug}` · {m_kind_label}{pages_hint}）{focus_tag}"
            )
            chapters = mat.get("chapters") if isinstance(mat.get("chapters"), list) else []
            for ch in chapters:
                if not isinstance(ch, dict):
                    continue
                ch_id = str(ch.get("chapter_id") or "").strip()
                ch_title = str(ch.get("title") or "").strip()
                dump_p = str(ch.get("dump_path") or "").strip()
                pages_d = str(ch.get("pages_dir") or "").strip()
                note_p = str(ch.get("note_path") or "").strip()
                has_note = bool(ch.get("has_note"))
                status_str = "已生成" if has_note else "未生成"
                ch_focus = (
                    " [聚焦章节]"
                    if active_slug and m_slug == active_slug and active_chapter_id and ch_id == active_chapter_id
                    else ""
                )
                bits: list[str] = []
                if dump_p:
                    bits.append(f"原文: `{dump_p}`")
                if pages_d:
                    bits.append(f"截图: `{pages_d}`")
                if note_p:
                    bits.append(f"笔记: `{note_p}` [{status_str}]")
                label_part = f"`{ch_id}`" + (f" {ch_title}" if ch_title and ch_title != m_title else "")
                lines.append(f"     - {label_part}{ch_focus} | {' | '.join(bits)}")
            supplements = mat.get("supplements") if isinstance(mat.get("supplements"), list) else []
            for sup in supplements:
                if not isinstance(sup, dict):
                    continue
                sup_title = str(sup.get("title") or sup.get("supplement_id") or "补充资料").strip()
                sup_dump = str(sup.get("dump_path") or "").strip()
                if sup_dump:
                    sup_kind = "补充 PPT 课件" if sup.get("source_kind") == "slides" else "补充资料"
                    lines.append(f"     - {sup_kind}：{sup_title} | 原文: `{sup_dump}`")
    else:
        lines.append("- 该课程暂未上传解析的 PDF/PPT 课件（可基于学科知识与已有 Obsidian 笔记自由答疑或撰写专题笔记）。")

    if excerpts_only:
        lines[1] = "## 当前课程资料目录"
        lines.append("云端仅能依据实际提供的内容回答。目录和文件路径不代表已读原文，摘录可能不完整。")
        return lines

    target_dir_hint = f"`{obsidian_dir}`" if obsidian_dir else "当前 Obsidian 学科目录"
    lines.extend(
        [
            "",
            f"> **自主翻阅授权（重要）**：你拥有当前课程《{subj}》下全部课件原文、原页截图与 Obsidian 笔记的自由翻阅权限。"
            f"无论用户提问具体某章（如「帮我撰写第一章知识点总结」）、跨多份课件对比复习、还是查漏补缺，"
            f"请**主动根据上方课程资料清单找到相关课件，直接读取对应 `chapters/*.md` 原文与必要的 `pages/page_XXXX.png` 核对公式图表**，"
            f"然后直接给出高质量回答或将笔记写入 {target_dir_hint} 下（遵循学科模板 `{tpl_path}`，知识点末尾紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前必须包含 `## 引用资料` 据实列出每份实际读取的资料 `《...》`、页码/Slide 范围及 `[[...]]` 笔记，跨多讲综合须逐一列明各讲及范围且绝不编造未读文件；保留 `mastery` 状态与文末 `## 个人批注与错题补充` 手写批注区；纯问答回复也在末尾附简明 **`引用资料`** 清单）。"
            "绝不要反问用户“请提供课程名或粘贴原文”！",
            "- **工具偏好提示**：上方已完整列出当前课程已有的 Obsidian 笔记与课件路径，请优先使用直接文件工具（`read_file` / `write_file` / `edit_file`）读取或写入目标文件，无需为确认目录内容而执行 `ls` 等外部终端命令。",
            f"- {_WORKBENCH_SAFETY_GUARD}",
        ]
    )
    return lines


_FOLLOW_UP_RULE = (
    "本轮若是简短回复（如 A、选 1、继续），先对照上一轮的选项、待确认事项和原任务。"
    "含义唯一时直接承接，仍有歧义时只追问未确定的部分。历史消息仅作背景，不要重新执行旧指令。"
)


def _history_excerpt(text: str, limit: int, question: str) -> str:
    """Keep the opening, the selected option if present, and the final instructions."""
    if len(text) <= limit:
        return text
    gap = "\n…（历史节选）…\n"
    choice = re.fullmatch(r"\s*(?:选(?:择)?\s*)?([a-zA-Z]|\d{1,3})[。.!！]?\s*", question)
    if choice:
        label = re.escape(choice.group(1))
        matches = list(re.finditer(
            rf"^[ \t>*#|+\-]*(?:选项|方案)?[ \t*]*{label}(?=[*、.:：）)（(\s|])",
            text, re.I | re.M,
        ))
        if matches:
            pos = matches[-1].start()
            size = (limit - 2 * len(gap)) // 3
            start = max(size, min(pos - size // 4, len(text) - 2 * size))
            return gap.join((text[:size], text[start:start + size], text[-size:]))
    head = (limit - len(gap)) // 3
    return text[:head] + gap + text[-(limit - len(gap) - head):]


def _thread_history(
    history: list[dict[str, Any]], question: str,
) -> tuple[list[dict[str, str]], bool]:
    """Prefer recent turns, without depending on a native CLI session's memory."""
    remaining = 24000
    result = []
    partial = False
    for msg in reversed(history):
        # Manual-mode cards are UI instructions, not model replies.
        if msg.get("terminal_prompt") or msg.get("cli_agent") == "manual":
            continue
        role = msg.get("role")
        text = str(msg.get("content") or "").strip()
        if role not in ("user", "assistant") or not text:
            continue
        if remaining < 512 or len(result) >= 10:
            partial = True
            break
        limit = min(remaining, 12000 if not result else 6000)
        excerpt = _history_excerpt(text, limit, question)
        partial |= len(excerpt) < len(text)
        result.append({"role": role, "content": excerpt})
        remaining -= len(excerpt)
    return list(reversed(result)), partial


def build_thread_chat_prompt(
    *,
    user_message: str,
    selected_text: str = "",
    subject: str = "",
    template_profile: str = "",
    subject_dir: Path | None = None,
    existing_notes: list[str] | None = None,
    active_book: BookMetadata | None = None,
    active_chapter: ChapterMeta | None = None,
    active_pages: list[PageContent] | None = None,
    active_note_content: str = "",
    active_note_path: Path | None = None,
    chapter_dump_path: Path | None = None,
    page_image_paths: list[Path] | None = None,
    extra_context_items: list[dict[str, str]] | None = None,
    context_pack: ContextPack | None = None,
    course_catalog: dict[str, Any] | None = None,
    resumed: bool = False,
    thread_id: str = "",
    history: list[dict[str, Any]] | None = None,
    mode: str = "chat",
    learning_plan: dict[str, Any] | None = None,
    recent_answers: list[dict[str, Any]] | None = None,
    teach_phase: str | None = None,
    probe_summary: dict[str, Any] | None = None,
    memory_prompt_block: str = "",
) -> str:
    """Build a dynamic per-turn prompt for a file-independent conversation thread.

    Always includes the active course workspace catalog whenever a course/subject is active
    (regardless of whether a single file is pinned), plus the active turn's focused document
    and any extra cross-file references, even when resuming an existing CLI session.
    """
    del active_pages

    catalog_subject = (
        str(course_catalog.get("subject") or "").strip()
        if isinstance(course_catalog, dict)
        else ""
    )
    effective_subject = _resolve_thread_effective_subject(
        subject or catalog_subject, active_book
    )
    effective_template = _resolve_thread_template_profile(
        template_profile
        or (
            str(course_catalog.get("template_profile") or "").strip()
            if isinstance(course_catalog, dict)
            else ""
        ),
        effective_subject,
        active_book,
    )
    template_path = f".agents/skills/pdf-review-notes/references/templates/{effective_template}.md"
    profile_label, profile_focus = _SUBJECT_DISCIPLINE_LABELS.get(
        effective_template, _SUBJECT_DISCIPLINE_LABELS["stem_math"]
    )
    has_active_book = active_book is not None and active_chapter is not None
    has_extra_refs = bool(extra_context_items)
    has_course_catalog = bool(
        isinstance(course_catalog, dict)
        and str(course_catalog.get("subject") or "").strip()
        and str(course_catalog.get("subject") or "").strip() != "__general__"
    )
    effective_subject_dir = subject_dir
    if effective_subject_dir is None and has_course_catalog and isinstance(course_catalog, dict):
        raw_obs_dir = str(course_catalog.get("obsidian_subject_dir") or "").strip()
        if raw_obs_dir:
            effective_subject_dir = Path(raw_obs_dir)

    lines: list[str] = []

    if has_active_book:
        assert active_book is not None and active_chapter is not None
        source_kind = str(getattr(active_book, "source_kind", "textbook") or "textbook")
        if source_kind not in SOURCE_KIND_LABELS:
            source_kind = "textbook"
        kind_label = SOURCE_KIND_LABELS[source_kind]
        subject_label = effective_subject or "未分类"
        course_name = (getattr(active_book, "course", "") or "").strip()
        chapter_pages = f"P{active_chapter.start_page}–P{active_chapter.end_page}"
        resolved_dump = (
            str(chapter_dump_path)
            if chapter_dump_path is not None
            else f"data/books/{active_book.slug}/chapters/{active_chapter.chapter_id}.md"
        )
        imgs = list(page_image_paths or [])

        if source_kind == "slides":
            adaptive_rule = (
                "本资料为 **单章 PPT / 课件**（`slides`）：严禁按页流水账（不要写“第1页…第2页…”）！"
                "请将碎片化幻灯片要点、讲者备注（`[讲者备注]`）与图示融合为连贯的知识体系，"
                "补全 PPT 跳过的推导过程与逻辑桥接，保持正文零页码干扰（所有来源统一汇总在文末 `## 引用资料`），直接输出单篇精炼笔记至目标路径。"
            )
        elif source_kind == "single_chapter":
            adaptive_rule = (
                "本资料为 **单章讲义 / 论文 PDF**（`single_chapter`）：请按学科模板提炼单篇结构化精读复习笔记，"
                "直接写入目标路径（无需多余单书目录结构）。"
            )
        else:
            adaptive_rule = (
                "本资料为 **整本教材**（`textbook`）：请按学科模板拆解本章定理/算法/例题与折叠自测题，"
                "写入目标章节笔记路径。"
            )

        if resumed:
            lines.append(
                "继续当前独立学习对话（注意：用户可能已切换当前画布聚焦文档或新增了跨资料引用，请以本轮挂载的聚焦文档及下方课程知识库为准）："
            )
        else:
            lines.extend(
                [
                    "你正在本地 AI 复习工作台的独立对话中协助用户学习并整理 Obsidian 复习笔记，请严格遵循仓库内置 Skill：",
                    "- Skill 主规范：`.agents/skills/pdf-review-notes/SKILL.md`",
                    "- 自适应资料模式：`.agents/skills/pdf-review-notes/references/adaptive-modes.md`",
                    f"- 学科专用模板：`{template_path}`（{profile_label}）",
                ]
            )

        if context_pack is not None and context_pack.mode == "precision":
            lines.extend(
                [
                    "",
                    f"## 当前画布聚焦文档（精准上下文模式 · {context_pack.summary_label}）",
                    f"- 资料标题：`{active_book.title}`（slug: `{active_book.slug}` · {kind_label}）",
                    f"- 所属学科：`{subject_label}`"
                    + (f" · 细分专题：`{course_name}`" if course_name else ""),
                    f"- 当前章节：`{active_chapter.chapter_id}` — {active_chapter.title} ({chapter_pages})",
                    f"- 章节原文/OCR 路径：`{resolved_dump}`",
                ]
            )
            if active_note_path is not None:
                lines.append(f"- **目标 Obsidian 笔记路径**：`{active_note_path}`")
            if effective_subject_dir is not None:
                lines.append(f"- Obsidian 学科目录：`{effective_subject_dir}`")
            lines.append(
                "- 引用资料规范：写/改笔记时必须在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料` 小节，据实列出实际引用的资料标题（`《...》`）、页码/Slide 范围及 `[[...]]` 笔记，严禁编造未读取的文件；直接答疑时也在回答末尾附简明 **`引用资料`** 清单。"
            )
            lines.append(
                "- 无损保护规范：保留已有 `mastery` 状态及文末 `## 个人批注与错题补充`（`<!-- user-notes:start -->` ... `<!-- user-notes:end -->`）中的手写内容。"
            )
            lines.append(f"- {_WRITING_QUALITY_COMPACT}")

            if context_pack.note_outline:
                lines.append("")
                lines.append("### 当前笔记目录大纲")
                for heading in context_pack.note_outline:
                    lines.append(f"- {heading}")

            if context_pack.focused_note_excerpt.strip():
                lines.extend(
                    [
                        "",
                        "### 目标笔记局部上下文",
                        "```markdown",
                        context_pack.focused_note_excerpt.strip(),
                        "```",
                    ]
                )

            if context_pack.focused_source_context.strip():
                lines.extend(
                    [
                        "",
                        "### 已精准定位的相关原文页（已内联，无需重读整章）",
                        context_pack.focused_source_context.strip(),
                    ]
                )

            if imgs:
                lines.append("")
                lines.append("### 相关原页高清截图（仅需核对公式/图示时查看）")
                for p in imgs[:6]:
                    lines.append(f"- `{p}`")
        else:
            lines.extend(
                [
                    "",
                    "## 当前画布聚焦文档",
                    f"- 资料标题：`{active_book.title}`（slug: `{active_book.slug}`）",
                    f"- 资料类型：{kind_label}（`{source_kind}`）",
                    f"- 所属学科：`{subject_label}`"
                    + (f" · 细分专题：`{course_name}`" if course_name else ""),
                    f"- 当前章节：`{active_chapter.chapter_id}` — {active_chapter.title} ({chapter_pages})",
                    f"- 章节原文/OCR 转储路径：`{resolved_dump}`（也可运行 `uv run study chapter {active_book.slug} {active_chapter.chapter_id}` 查看）",
                ]
            )
            if active_note_path is not None:
                lines.append(
                    f"- **目标 Obsidian 笔记路径（写笔记时直接写入或更新此文件）**：`{active_note_path}`"
                )
            if effective_subject_dir is not None:
                lines.append(f"- Obsidian 学科目录：`{effective_subject_dir}`")
            lines.append(f"- 模式要求：{adaptive_rule}")
            lines.append(f"- {_WRITING_QUALITY_COMPACT if resumed else _WRITING_QUALITY_RULE}")
            lines.append(
                "- 引用资料规范：写/改笔记时必须在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料` 小节，据实列出每份实际读取的资料标题（`《...》`）、页码/Slide 范围、核对过的截图及交叉引用笔记（`[[...]]`），严禁编造未读取的文件；直接答疑时也在回答末尾附简明 **`引用资料`** 清单。"
            )
            lines.append(
                "- 无损保护规范：如果目标笔记已存在，请务必保留用户已有的 `mastery` 状态以及文末 `## 个人批注与错题补充`（`<!-- user-notes:start -->` ... `<!-- user-notes:end -->`）中的手写内容；新生成笔记末尾必须包含该批注区块。"
            )
            if imgs:
                preview_paths = [str(p) for p in imgs[:12]]
                extra_note = f"（共 {len(imgs)} 张，仅列前 12 张）" if len(imgs) > 12 else ""
                lines.append(f"- 重点原页高清截图（核对公式/图表）{extra_note}：")
                for p in preview_paths:
                    lines.append(f"  - `{p}`")

        if has_course_catalog:
            lines.extend(
                _format_course_catalog_section(
                    course_catalog,
                    active_slug=active_book.slug,
                    active_chapter_id=active_chapter.chapter_id,
                )
            )

    elif effective_subject or active_note_path is not None:
        safe_tag_subject = sanitize_filename(effective_subject or "未分类", fallback="未分类")
        nested_tag = f"AI复习笔记/{safe_tag_subject}"
        if resumed:
            lines.extend(
                [
                    f"继续当前独立学习对话（本轮未锁定单一聚焦课件，你依然拥有课程「{effective_subject or '当前学科'}」知识库的自由翻阅权限，请以本轮挂载的课程知识库与上下文为准）：",
                    f"- {_WRITING_QUALITY_COMPACT}",
                ]
            )
        else:
            lines.append(
                f"你正在本地 AI 复习工作台的独立对话中协助用户学习「{effective_subject or '通用'}」课程并整理 Obsidian 复习笔记（本轮未锁定单一聚焦课件，可自由翻阅本课程全部课件与笔记）："
            )

        if has_course_catalog:
            lines.extend(_format_course_catalog_section(course_catalog))
            if active_note_path is not None:
                lines.extend(["", f"- **当前画布打开的笔记路径**：`{active_note_path}`"])
        else:
            lines.extend(
                [
                    "",
                    "## 本轮学科与文档上下文",
                    f"- 所属学科：`{effective_subject or '未分类'}`",
                    f"- 学科风格模板：{profile_label} — {profile_focus}",
                    f"- 学科模板规范路径：`{template_path}`（主 Skill：`.agents/skills/pdf-review-notes/SKILL.md`）",
                ]
            )
            if effective_subject_dir is not None:
                lines.append(
                    f"- **Obsidian 学科目录（写笔记时直接落盘到此目录）**：`{effective_subject_dir}`"
                )
            if existing_notes:
                preview = ", ".join(f"`{name}`" for name in existing_notes[:20])
                extra = f"（共 {len(existing_notes)} 篇）" if len(existing_notes) > 20 else ""
                lines.append(f"- 该学科目录已有笔记{extra}：{preview}")
            if active_note_path is not None:
                lines.append(f"- **当前画布打开的笔记路径**：`{active_note_path}`")

        if not resumed:
            lines.extend(
                [
                    "",
                    "## 协作规则",
                    "1. **纯概念问答 / 跨课件复习 / 查漏补缺**：请主动根据课程知识库翻阅相关 `chapters/*.md` 原文与必要截图，直接用清晰的中文、标准 LaTeX 公式（`$...$` / `$$...$$`）与结构化要点作答；如用户仅提问则**不要随意改动磁盘文件**，并在回答末尾附一段简明的 **`引用资料`** 清单注明本次引用的课件/章节/笔记及具体页码（严禁编造未读取的资料）。",
                    "2. **新建或更新专题/章节总结笔记写入 Obsidian**：当用户要求撰写、总结或更新笔记时：",
                ]
            )
            if active_note_path is not None:
                lines.append(
                    f"   - 若修改当前笔记，直接编辑 `{active_note_path}`；若新建章节/专题总结笔记，直接写入 `{effective_subject_dir or active_note_path.parent}/<清晰中文专题名>.md`。"
                )
            elif effective_subject_dir is not None:
                lines.append(f"   - 直接写入 `{effective_subject_dir}/<清晰中文专题名>.md`。")
            lines.extend(
                [
                    f"   - 遵循 `{template_path}` 规范，包含 YAML Frontmatter（`title`、`subject: \"{effective_subject or '未分类'}\"`、`source_kind: single_chapter`、`template_profile: {effective_template}`、`mastery: 待复习`、`tags: [AI复习笔记, {nested_tag}]`、`updated`）、知识点末尾紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前的 `## 引用资料` 小节（据实列出每份实际查阅的资料 `《...》`、页码/Slide 范围——跨多讲综合须逐一列明各讲及范围——及 `[[...]]` 关联笔记，严禁编造未读文件），以及文末 `## 个人批注与错题补充`（`<!-- user-notes:start -->` ... `<!-- user-notes:end -->`）。",
                    f"3. {_WRITING_QUALITY_RULE}",
                ]
            )

        if active_note_content.strip():
            excerpt = active_note_content.strip()
            if len(excerpt) > 8000:
                excerpt = excerpt[:8000] + "\n...（笔记较长，如需全文可直接读取磁盘文件）"
            note_label = active_note_path.name if active_note_path is not None else "当前笔记"
            lines.extend(
                [
                    "",
                    f"## 当前画布笔记内容参考（`{note_label}`）",
                    "```markdown",
                    excerpt,
                    "```",
                ]
            )
    else:
        if has_extra_refs:
            if resumed:
                lines.extend(
                    [
                        "继续当前独立学习对话（本轮未绑定当前画布文档，但附加了下方跨文件引用资料，请结合这些资料作答）：",
                        f"- {_WRITING_QUALITY_COMPACT}",
                        "- 回答末尾请附简明 **`引用资料`** 清单注明实际引用的参考资料/笔记及页码（绝不编造未读文件）；若应明确要求写/改笔记，知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）须包含 `## 引用资料`。",
                    ]
                )
            else:
                lines.extend(
                    [
                        "你是一位精通多学科教学与费曼学习法的本地 AI 学习助教，正在独立对话中结合用户引用的多份参考资料协助学习。",
                        f"- {_WRITING_QUALITY_COMPACT}",
                        "- 请基于下方引用的资料原文/笔记与你的知识，用结构清晰的中文解答，数学公式严格使用标准 LaTeX（`$...$` / `$$...$$`）。",
                        "- 回答末尾请附一段简明的 **`引用资料`** 清单，写明本次实际引用的课件/章节/笔记与页码（严禁编造未读取的文件）；如应明确要求写入笔记，必须在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料`。",
                        "- 除非用户明确要求修改指定笔记文件，否则直接对话解答即可，不要随意改动磁盘文件。",
                    ]
                )
        elif resumed:
            lines.extend(
                [
                    "继续当前独立学习对话（本轮未绑定任何课件、笔记或学科目录，属于纯自由学习问答模式）：",
                    f"- {_WRITING_QUALITY_COMPACT}",
                    "- 请直接基于对话历史与你的知识用清晰中文解答（数学公式使用标准 LaTeX `$...$` / `$$...$$`），无需读写磁盘文件。",
                ]
            )
        else:
            lines.extend(
                [
                    "你是一位精通多学科教学与费曼学习法的本地 AI 学习助教，正在与用户进行不绑定任何特定文件的自由学习对话。",
                    f"- {_WRITING_QUALITY_COMPACT}",
                    "- 回答概念理解、公式推导、习题拆解或知识框架梳理问题时，请直接用结构清晰的中文解答。",
                    "- 数学公式请严格使用标准 LaTeX（行内 `$...$`，独立公式 `$$...$$`），复杂机制可附带 Mermaid 图或对比表。",
                    "- 本轮未挂载具体课件或 Obsidian 学科目录，除非用户明确指定文件路径，否则直接对话解答即可，无需改动磁盘文件。",
                ]
            )

    if has_extra_refs:
        lines.extend(_format_extra_context_section(extra_context_items))

    recent, partial = _thread_history(history or [], user_message)
    if recent:
        lines.extend(["", "## 本对话近期记录", _FOLLOW_UP_RULE, json.dumps(recent, ensure_ascii=False)])
        if partial and re.fullmatch(r"thr_[a-zA-Z0-9_-]{1,76}", thread_id):
            lines.append(
                f"历史有节选。若承接任务所需信息缺失，先从当前工作区 data/threads/{thread_id}.json "
                "只读查阅本对话 messages 中相关轮次的 role 和 content，不读取其他对话。"
            )

    if selected_text.strip():
        lines.extend(
            [
                "",
                "## 用户选中的笔记片段",
                "```markdown",
                selected_text.strip(),
                "```",
            ]
        )

    lines.extend(
        [
            "",
            "## 用户问题 / 指令",
            user_message.strip(),
        ]
    )

    mode_overlay = build_mode_prompt_overlay(
        mode,
        learning_plan=learning_plan,
        recent_answers=recent_answers,
        teach_phase=teach_phase,
        probe_summary=probe_summary,
        memory_prompt_block=memory_prompt_block,
    )
    if mode_overlay:
        lines.extend(["", mode_overlay])

    if has_active_book and active_note_path is not None:
        lines.extend(
            [
                "",
                "## 输出要求",
                f"1. 如果用户要求生成、重写、补全或修改聚焦笔记，请**直接编辑写入** `{active_note_path}`（精准上下文模式下请做最小化精准编辑，切勿破坏已有手写批注）；若要求跨课件新建专题总结笔记，可直接写入 `{effective_subject_dir or active_note_path.parent}/<清晰中文专题名>.md`。所有新建或更新的笔记**必须在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料` 小节**，据实列出每份实际查阅的资料标题（`《...》`）、页码/Slide 范围（跨多讲综合须逐一列明各讲及范围）及交叉引用笔记（`[[...]]`），严禁编造未读取的文件。",
                "2. 如果用户只是提问、跨课件对比或请教概念/推导，可自主查阅本课程知识库并直接用清晰中文解答，无需改动文件，并在回答末尾附一段简明的 **`引用资料`** 清单（注明引用的课件/章节/笔记及具体页码）。",
                "3. 工具偏好：上方已列出当前课程已有 Obsidian 笔记与目标路径，请优先使用直接文件工具（`read_file` / `write_file` / `edit_file`），避免不必要的 `ls` 外部终端命令。",
                "4. 完成后用简洁的中文汇报修改要点或核心结论。",
            ]
        )
    elif effective_subject_dir is not None or active_note_path is not None:
        target_hint = str(active_note_path or effective_subject_dir)
        lines.extend(
            [
                "",
                "## 输出要求",
                f"1. 若用户提问复习、对比或查漏补缺，请主动查阅上方课程知识库相关原文后清晰作答（无需改动文件），并在回答末尾附一段简明的 **`引用资料`** 清单注明实际引用的课件/章节/笔记与页码。",
                f"2. 若用户要求撰写/更新笔记（如章节总结或专题笔记），请主动读取相关课件原文并直接写入 `{target_hint}` 对应文件，并**必须在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料` 小节**，据实列出每份实际引用的资料标题（`《...》`）、页码/Slide 范围（跨多讲综合须逐一列明各讲及范围）及交叉引用 Obsidian 笔记（`[[...]]`），严禁编造未读取的文件。",
                "3. 工具偏好：上方已列出当前课程已有 Obsidian 笔记与目标目录，请优先使用直接文件工具（`read_file` / `write_file` / `edit_file`），避免不必要的 `ls` 外部终端命令。",
                "4. 完成后用简洁的中文汇报核心结论或写入的文件路径与结构。",
            ]
        )
    elif has_active_book:
        lines.extend(
            [
                "",
                "## 输出要求",
                "1. 若生成或更新复习笔记，**必须在知识点末尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）包含 `## 引用资料` 小节**，据实列出每份实际引用的资料标题（`《...》`）、页码/Slide 范围及交叉引用笔记（`[[...]]`），严禁编造未读取的文件。",
                "2. 若仅在对话中答疑或讲解概念，请在回答末尾附一段简明的 **`引用资料`** 清单，注明引用的课件/章节/笔记及页码。",
            ]
        )

    return "\n".join(lines)


def build_thread_manual_prompt(
    *,
    user_message: str,
    selected_text: str = "",
    subject: str = "",
    template_profile: str = "",
    subject_dir: Path | None = None,
    existing_notes: list[str] | None = None,
    active_book: BookMetadata | None = None,
    active_chapter: ChapterMeta | None = None,
    active_pages: list[PageContent] | None = None,
    active_note_content: str = "",
    active_note_path: Path | None = None,
    chapter_dump_path: Path | None = None,
    page_image_paths: list[Path] | None = None,
    extra_context_items: list[dict[str, str]] | None = None,
    context_pack: ContextPack | None = None,
    course_catalog: dict[str, Any] | None = None,
    thread_id: str = "",
    history: list[dict[str, Any]] | None = None,
    mode: str = "chat",
    learning_plan: dict[str, Any] | None = None,
    recent_answers: list[dict[str, Any]] | None = None,
    teach_phase: str | None = None,
    probe_summary: dict[str, Any] | None = None,
    memory_prompt_block: str = "",
) -> str:
    """Build a copy-ready prompt for manual terminal AI collaboration in a file-independent thread."""
    return build_thread_chat_prompt(
        user_message=user_message,
        selected_text=selected_text,
        subject=subject,
        template_profile=template_profile,
        subject_dir=subject_dir,
        existing_notes=existing_notes,
        active_book=active_book,
        active_chapter=active_chapter,
        active_pages=active_pages,
        active_note_content=active_note_content,
        active_note_path=active_note_path,
        chapter_dump_path=chapter_dump_path,
        page_image_paths=page_image_paths,
        extra_context_items=extra_context_items,
        context_pack=context_pack,
        course_catalog=course_catalog,
        resumed=False,
        thread_id=thread_id,
        history=history,
        mode=mode,
        learning_plan=learning_plan,
        recent_answers=recent_answers,
        teach_phase=teach_phase,
        probe_summary=probe_summary,
        memory_prompt_block=memory_prompt_block,
    )


def _course_excerpt(text: str, limit: int, question: str) -> str:
    """Keep both ends and a relevant interior passage, marking all omissions."""
    if len(text) <= limit:
        return text
    gap = "\n…（节选，部分内容未提供）…\n"
    size = (limit - 2 * len(gap)) // 3
    terms = _tokenize_lexical(question)
    lower = text.lower()
    matches = (lower.find(t, size) for group in terms for t in sorted(group)[:20])
    center = next((pos for pos in matches if size <= pos < len(text) - size), len(text) // 2)
    start = max(size, min(center - size // 2, len(text) - 2 * size))
    return gap.join((text[:size], text[start:start + size], text[-size:]))


def _course_excerpts(materials: list[dict[str, Any]], question: str, root: Path | None) -> str:
    """Prefer relevant slides, sharing the existing 12k budget across lectures."""
    terms = _tokenize_lexical(question)
    candidates = []
    for mat in materials:
        for entry in [*mat.get("chapters", []), *mat.get("supplements", [])]:
            raw = entry.get("dump_path")
            if not raw:
                continue
            path = (root or Path.cwd()) / raw
            if not path.is_file():
                continue
            label = " · ".join(dict.fromkeys(filter(None, [mat.get("title"), entry.get("title")])))
            tokens = _tokenize_lexical(label)
            score = sum(len(a & b) for a, b in zip(terms, tokens))
            slides = entry.get("source_kind", mat.get("source_kind")) == "slides"
            candidates.append((score, slides, label, path))
    whole_course = re.search(r"全课|整门|这门课|全学期|所有课件|全部课件|期末总复习|各讲", question)
    if whole_course:
        candidates.sort(key=lambda c: c[1], reverse=True)
    else:
        candidates.sort(key=lambda c: (c[0] > 0, c[1], c[0]), reverse=True)
    if not whole_course and candidates and candidates[0][0] > 0:
        candidates = [c for c in candidates if c[0] > 0]
    picked = candidates[:12]
    if len(candidates) > 12 and (whole_course or not candidates[0][0]):
        slides = [c for c in candidates if c[1]]
        pool = slides if len(slides) >= 12 else candidates
        picked = [pool[round(i * (len(pool) - 1) / 11)] for i in range(12)]
    parts = []
    budget = 12000
    for i, (_, slides, title, path) in enumerate(picked):
        try:
            text = path.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeError):
            continue
        if text:
            excerpt = _course_excerpt(text, budget // (len(picked) - i), question)
            budget -= len(excerpt)
            kind = "PPT 课件" if slides else "课程资料"
            parts.append(f"#### {kind}摘录：{title}\n{excerpt}")
    return "\n\n".join(parts)


async def stream_thread_llm_chat(
    *,
    cfg: AppConfig,
    thread_id: str = "",
    user_message: str,
    screenshots: list[str] | None = None,
    history: list[dict[str, Any]],
    selected_text: str = "",
    subject: str = "",
    template_profile: str = "",
    existing_notes: list[str] | None = None,
    active_book: BookMetadata | None = None,
    active_chapter: ChapterMeta | None = None,
    active_pages: list[PageContent] | None = None,
    active_note_content: str = "",
    active_note_path: Path | None = None,
    chapter_dump_path: Path | None = None,
    extra_context_items: list[dict[str, str]] | None = None,
    context_pack: ContextPack | None = None,
    course_catalog: dict[str, Any] | None = None,
    project_root: Path | None = None,
    mode: str = "chat",
    learning_plan: dict[str, Any] | None = None,
    recent_answers: list[dict[str, Any]] | None = None,
    teach_phase: str | None = None,
    probe_summary: dict[str, Any] | None = None,
    memory_prompt_block: str = "",
) -> AsyncIterator[str]:
    """Stream tokens from an OpenAI-compatible API for a dynamic-context conversation thread."""
    del thread_id
    from openai import AsyncOpenAI

    api_key = cfg.llm_api_key.strip() or "ollama"
    base_url = cfg.llm_base_url.strip() or None
    model = cfg.llm_model.strip()
    if not model:
        raise ValueError("尚未配置 LLM_MODEL，请在设置中填写模型或切换到本地终端 CLI 模式。")

    catalog_subject = (
        str(course_catalog.get("subject") or "").strip()
        if isinstance(course_catalog, dict)
        else ""
    )
    effective_subject = _resolve_thread_effective_subject(
        subject or catalog_subject, active_book
    )
    effective_template = _resolve_thread_template_profile(
        template_profile, effective_subject, active_book
    )
    profile_label, profile_focus = _SUBJECT_DISCIPLINE_LABELS.get(
        effective_template, _SUBJECT_DISCIPLINE_LABELS["stem_math"]
    )

    system_lines = [
        "你是一位精通多学科教学与费曼学习法的 AI 学习与复习笔记助教，正在支持跨文件动态挂载上下文的独立对话中协助用户。",
        "- 回答问题时语言清晰精炼，数学公式严格使用标准 LaTeX（行内 `$...$`，独立公式 `$$...$$`），复杂机制可附带 Mermaid 图或对比表。",
        f"- {_WRITING_QUALITY_RULE}",
        "- 如果用户只是提问、探讨概念或对比多份课件，直接清晰作答即可；若回答引用了课件、章节或已有笔记，请在回答末尾附一段简明的 **`引用资料`** 清单（注明引用的课件/章节/笔记及页码，严禁编造未读取的文件）。",
    ]
    mode_overlay = build_mode_prompt_overlay(
        mode,
        learning_plan=learning_plan,
        recent_answers=recent_answers,
        teach_phase=teach_phase,
        probe_summary=probe_summary,
        memory_prompt_block=memory_prompt_block,
    )
    if mode_overlay:
        system_lines.append("")
        system_lines.append(mode_overlay)

    if effective_subject:
        safe_tag = sanitize_filename(effective_subject, fallback="未分类")
        system_lines.extend(
            [
                f"- 当前所属学科：`{effective_subject}`（模板风格：{profile_label} — {profile_focus}）。",
                f"- 如用户明确要求生成或更新可保存至 Obsidian 的完整复习笔记，请将完整 Markdown（含 YAML Frontmatter：`title`、`subject: \"{effective_subject}\"`、`mastery: 待复习`、`tags: [AI复习笔记, AI复习笔记/{safe_tag}]`，知识点末尾紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前必须包含 `## 引用资料` 小节据实列出实际引用的每份资料标题 `《...》`、页码/Slide 范围与 `[[...]]` 关联笔记且严禁编造未读来源，以及文末 `## 个人批注与错题补充` 的 `<!-- user-notes:start -->` ... `<!-- user-notes:end -->` 标记）包裹在 ` ```canvas ... ``` ` 代码块中。",
            ]
        )
    else:
        system_lines.append("- 当前处于自由学习对话模式，可自由回答任意学科问题。")

    context_blocks: list[str] = []
    if active_book is not None and active_chapter is not None:
        ch_pages = f"P{active_chapter.start_page}–P{active_chapter.end_page}"
        source_text = ""
        if (
            context_pack is not None
            and context_pack.mode == "precision"
            and context_pack.focused_source_context.strip()
        ):
            source_text = context_pack.focused_source_context.strip()
        elif chapter_dump_path is not None and chapter_dump_path.is_file():
            try:
                source_text = chapter_dump_path.read_text(encoding="utf-8")
            except OSError:
                source_text = ""
        elif active_pages:
            source_text = "\n\n".join(
                f"## Page {p.page}\n{p.combined_text}" for p in active_pages
            )
        if len(source_text) > 22000:
            half = 11000
            source_text = (
                source_text[:half]
                + f"\n\n...（中间省略 {len(source_text) - 22000} 字符）...\n\n"
                + source_text[-half:]
            )
        context_blocks.append(
            "\n".join(
                [
                    f"### 本轮关联主文档：《{active_book.title}》 — {active_chapter.title} ({ch_pages})",
                    source_text or "（无原文提取文本）",
                ]
            )
        )

    if active_note_content.strip():
        note_name = active_note_path.name if active_note_path is not None else "当前笔记"
        context_blocks.append(
            f"### 当前画布笔记（{note_name}）\n{active_note_content.strip()[:12000]}"
        )

    if extra_context_items:
        ref_sections: list[str] = ["### 本轮额外引用的参考资料"]
        for idx, item in enumerate(extra_context_items, start=1):
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or item.get("label") or f"参考资料 {idx}").strip()
            snippet = ""
            for key in ("dump_path", "note_path"):
                raw_p = str(item.get(key) or "").strip()
                if not raw_p:
                    continue
                try:
                    p = Path(raw_p)
                    if p.is_file():
                        snippet = _course_excerpt(p.read_text(encoding="utf-8").strip(), 4500, user_message)
                        if snippet:
                            break
                except OSError:
                    continue
            if snippet:
                ref_sections.append(f"#### {idx}. {title}\n{snippet}")
            else:
                ref_sections.append(f"#### {idx}. {title}")
        if len(ref_sections) > 1:
            context_blocks.append("\n\n".join(ref_sections))

    if course_catalog and isinstance(course_catalog, dict):
        cat_lines = _format_course_catalog_section(
            course_catalog,
            excerpts_only=True,
            active_slug=(active_book.slug if active_book is not None else ""),
            active_chapter_id=(active_chapter.chapter_id if active_chapter is not None else ""),
        )
        if cat_lines:
            context_blocks.append("\n".join(cat_lines).strip())
        # When no single active book is pinned, inline brief excerpts of the best-matching course materials for API LLMs
        if active_book is None and isinstance(course_catalog.get("materials"), list):
            excerpts = await asyncio.to_thread(
                _course_excerpts, course_catalog["materials"], user_message, project_root
            )
            if excerpts:
                context_blocks.append(excerpts)
    elif existing_notes and effective_subject:
        context_blocks.append(f"当前学科目录已有笔记：{', '.join(existing_notes[:20])}")

    messages: list[dict[str, Any]] = [{"role": "system", "content": "\n".join(system_lines)}]
    if context_blocks:
        messages.append({"role": "system", "content": "\n\n".join(context_blocks)})

    if history:
        messages.append({"role": "system", "content": _FOLLOW_UP_RULE})
    for msg in history[-10:]:
        role = msg.get("role")
        content = str(msg.get("content", "")).strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})

    final_user = user_message.strip()
    if selected_text.strip():
        final_user = (
            f"【我选中了右侧笔记中的这段内容】\n> {selected_text.strip()}\n\n"
            f"【我的问题/指令】\n{final_user}"
        )
    if screenshots:
        parts = [{"type": "text", "text": final_user}]
        parts.extend({"type": "image_url", "image_url": {"url": url}} for url in screenshots)
        messages.append({"role": "user", "content": parts})
    else:
        messages.append({"role": "user", "content": final_user})

    client = AsyncOpenAI(api_key=api_key, base_url=base_url)
    stream = await client.chat.completions.create(
        model=model,
        messages=messages,  # type: ignore[arg-type]
        stream=True,
        temperature=0.3,
    )
    async for chunk in stream:
        if not chunk.choices:
            continue
        delta = chunk.choices[0].delta
        if delta and delta.content:
            yield delta.content


async def stream_thread_cli_agent(
    *,
    cli_agent: str,
    project_root: Path,
    thread_id: str,
    user_message: str,
    screenshot_paths: list[Path] | None = None,
    selected_text: str = "",
    session_id: str | None = None,
    cli_model: str = "",
    display_model: str = "",
    display_model_label: str = "",
    history: list[dict[str, Any]] | None = None,
    subject: str = "",
    template_profile: str = "",
    subject_dir: Path | None = None,
    existing_notes: list[str] | None = None,
    active_book: BookMetadata | None = None,
    active_chapter: ChapterMeta | None = None,
    active_pages: list[PageContent] | None = None,
    active_note_content: str = "",
    active_note_path: Path | None = None,
    chapter_dump_path: Path | None = None,
    page_image_paths: list[Path] | None = None,
    extra_context_items: list[dict[str, str]] | None = None,
    extra_dirs: list[Path] | None = None,
    books_dir: Path | None = None,
    supplement_pages: dict[str, list[PageContent]] | None = None,
    context_pack: ContextPack | None = None,
    course_catalog: dict[str, Any] | None = None,
    registry: ActiveProcessRegistry | None = None,
    snapshot_reason: str | None = None,
    client_message_id: str = "",
    dispatch_gate: SessionDispatchGate | None = None,
    mode: str = "chat",
    learning_plan: dict[str, Any] | None = None,
    recent_answers: list[dict[str, Any]] | None = None,
    teach_phase: str | None = None,
    probe_summary: dict[str, Any] | None = None,
    memory_prompt_block: str = "",
) -> AsyncIterator[CliEvent]:
    """Run a local CLI agent subprocess for a file-independent thread with dynamic per-turn context.

    Tracks BOTH `ChangeTracker(active_note_path)` (if an active note is attached) AND
    `DirectoryChangeTracker(subject_dir)` (if an Obsidian subject folder is active), takes a
    pre-write snapshot before modifying an existing book note, and registers the subprocess under
    `(f"thread:{thread_id}", "chat")` so cancellation never collides with legacy routes.
    """
    agent = cli_agent.strip().lower()
    if agent not in LOCAL_CLI_IDS:
        yield make_error_event(f"不支持的本地 CLI 引擎：{cli_agent}")
        return

    driver_label = CLI_LABELS.get(agent, agent)
    if shutil.which(agent) is None:
        yield make_error_event(
            f"未在系统 PATH 中检测到 `{agent}`，请先安装 {driver_label} 或切换到其他可用引擎。"
        )
        return

    effective_key = (f"thread:{thread_id}", "chat")
    async for evt in _run_gated_cli_stream(
        dispatch_key=effective_key,
        client_message_id=client_message_id,
        dispatch_gate=dispatch_gate,
        factory=lambda: _stream_thread_cli_agent_body(
            agent=agent,
            driver_label=driver_label,
            project_root=project_root,
            thread_id=thread_id,
            effective_key=effective_key,
            history=history,
            screenshot_paths=screenshot_paths,
            user_message=user_message,
            selected_text=selected_text,
            session_id=session_id,
            cli_model=cli_model,
            display_model=display_model,
            display_model_label=display_model_label,
            subject=subject,
            template_profile=template_profile,
            subject_dir=subject_dir,
            existing_notes=existing_notes,
            active_book=active_book,
            active_chapter=active_chapter,
            active_pages=active_pages,
            active_note_content=active_note_content,
            active_note_path=active_note_path,
            chapter_dump_path=chapter_dump_path,
            page_image_paths=page_image_paths,
            extra_context_items=extra_context_items,
            extra_dirs=extra_dirs,
            books_dir=books_dir,
            supplement_pages=supplement_pages,
            context_pack=context_pack,
            course_catalog=course_catalog,
            registry=registry,
            snapshot_reason=snapshot_reason,
            mode=normalize_thread_mode(mode),
            learning_plan=learning_plan,
            recent_answers=recent_answers,
            teach_phase=teach_phase,
            probe_summary=probe_summary,
            memory_prompt_block=memory_prompt_block,
        ),
    ):
        yield evt


async def _stream_thread_cli_agent_body(
    *,
    agent: str,
    driver_label: str,
    project_root: Path,
    thread_id: str,
    effective_key: tuple[str, str],
    history: list[dict[str, Any]] | None,
    user_message: str,
    screenshot_paths: list[Path] | None = None,
    selected_text: str = "",
    session_id: str | None = None,
    cli_model: str = "",
    display_model: str = "",
    display_model_label: str = "",
    subject: str = "",
    template_profile: str = "",
    subject_dir: Path | None = None,
    existing_notes: list[str] | None = None,
    active_book: BookMetadata | None = None,
    active_chapter: ChapterMeta | None = None,
    active_pages: list[PageContent] | None = None,
    active_note_content: str = "",
    active_note_path: Path | None = None,
    chapter_dump_path: Path | None = None,
    page_image_paths: list[Path] | None = None,
    extra_context_items: list[dict[str, str]] | None = None,
    extra_dirs: list[Path] | None = None,
    books_dir: Path | None = None,
    supplement_pages: dict[str, list[PageContent]] | None = None,
    context_pack: ContextPack | None = None,
    course_catalog: dict[str, Any] | None = None,
    registry: ActiveProcessRegistry | None = None,
    snapshot_reason: str | None = None,
    mode: str = "chat",
    learning_plan: dict[str, Any] | None = None,
    recent_answers: list[dict[str, Any]] | None = None,
    teach_phase: str | None = None,
    probe_summary: dict[str, Any] | None = None,
    memory_prompt_block: str = "",
) -> AsyncIterator[CliEvent]:
    parser = DRIVER_PARSERS[agent]

    catalog_subject = (
        str(course_catalog.get("subject") or "").strip()
        if isinstance(course_catalog, dict)
        else ""
    )
    effective_subject = _resolve_thread_effective_subject(
        subject or catalog_subject, active_book
    )
    effective_template = _resolve_thread_template_profile(
        template_profile, effective_subject, active_book
    )
    if subject_dir is None and isinstance(course_catalog, dict):
        raw_obs_dir = str(course_catalog.get("obsidian_subject_dir") or "").strip()
        if raw_obs_dir:
            subject_dir = Path(raw_obs_dir)

    # Ensure writable target directories exist before snapshotting / tracking.
    if active_note_path is not None:
        try:
            active_note_path.parent.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            yield make_error_event(f"无法创建目标笔记目录 `{active_note_path.parent}`：{exc}")
            return
    if subject_dir is not None:
        try:
            subject_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            yield make_error_event(f"无法访问学科目录 `{subject_dir}`：{exc}")
            return

    # Pre-write auto-snapshot before CLI modifies an existing book note.
    snapshot_id: str | None = None
    if active_book is not None and active_note_path is not None and books_dir is not None:
        snapshot_id = _capture_pre_write_snapshot(
            books_dir=books_dir,
            book_slug=active_book.slug,
            target_note_path=active_note_path,
            reason=snapshot_reason or f"before_cli:{agent}",
        )

    # Resolve precision context pack when active_book & active_chapter are attached.
    resolved_pack = context_pack
    if resolved_pack is None and active_book is not None and active_chapter is not None:
        pages_for_pack = active_pages
        if pages_for_pack is None and books_dir is not None:
            try:
                from ai_learning.notes.manager import get_chapter_content

                pages_for_pack = get_chapter_content(
                    books_dir, active_book.slug, active_chapter.chapter_id
                ).pages
            except Exception:
                pages_for_pack = []
        note_for_pack = active_note_content
        if not note_for_pack and active_note_path is not None and active_note_path.is_file():
            try:
                note_for_pack = active_note_path.read_text(encoding="utf-8")
            except OSError:
                note_for_pack = ""
        resolved_pack = build_precision_context_pack(
            book=active_book,
            chapter=active_chapter,
            pages=list(pages_for_pack or []),
            current_note=note_for_pack,
            user_message=user_message,
            selected_text=selected_text,
            supplement_pages=supplement_pages or None,
        )

    resolved_dump_path = chapter_dump_path
    if (
        resolved_dump_path is None
        and books_dir is not None
        and active_book is not None
        and active_chapter is not None
    ):
        resolved_dump_path = (
            books_dir / active_book.slug / "chapters" / f"{active_chapter.chapter_id}.md"
        )

    base_images = (
        list(page_image_paths)
        if page_image_paths is not None
        else _collect_book_page_images(books_dir, active_book, active_chapter)
    )
    effective_page_images = list(base_images)
    if (
        resolved_pack is not None
        and resolved_pack.mode == "precision"
        and resolved_pack.focused_page_images
        and books_dir is not None
        and active_book is not None
    ):
        book_root = books_dir / active_book.slug
        focused_paths: list[Path] = []
        for rel_img in resolved_pack.focused_page_images:
            cand = book_root / rel_img
            if cand.is_file():
                focused_paths.append(cand)
        effective_page_images = focused_paths
    elif resolved_pack is not None and resolved_pack.mode == "precision":
        effective_page_images = []

    # Dual deterministic change tracking: active note file + subject folder (+ extra referenced notes)
    file_tracker = ChangeTracker(active_note_path) if active_note_path is not None else None
    dir_tracker = DirectoryChangeTracker(subject_dir) if subject_dir is not None else None
    active_resolved: Path | None = None
    if active_note_path is not None:
        try:
            active_resolved = active_note_path.resolve()
        except OSError:
            active_resolved = active_note_path

    subject_dir_resolved: Path | None = None
    if subject_dir is not None:
        try:
            subject_dir_resolved = subject_dir.resolve()
        except OSError:
            subject_dir_resolved = subject_dir

    extra_note_meta: dict[Path, tuple[str, str]] = {}
    extra_file_trackers: list[tuple[ChangeTracker, str, str]] = []
    seen_extra_paths: set[Path] = set()
    for item in extra_context_items or []:
        if not isinstance(item, dict):
            continue
        raw_np = str(item.get("note_path") or "").strip()
        if not raw_np:
            continue
        np = Path(raw_np)
        try:
            np_res = np.resolve()
        except OSError:
            np_res = np
        ref_slug = str(item.get("book_slug") or "").strip()
        ref_subj = str(item.get("subject") or "").strip() or effective_subject
        extra_note_meta[np_res] = (ref_slug, ref_subj)
        if active_resolved is not None and np_res == active_resolved:
            continue
        if subject_dir_resolved is not None and np_res.parent == subject_dir_resolved:
            continue
        if np_res not in seen_extra_paths:
            seen_extra_paths.add(np_res)
            extra_file_trackers.append((ChangeTracker(np), ref_slug, ref_subj))

    def _collect_file_changes() -> list[CliEvent]:
        emitted_paths: set[Path] = set()
        out_events: list[CliEvent] = []

        if file_tracker is not None and active_note_path is not None:
            changed, fresh_content = file_tracker.check()
            if changed and fresh_content is not None:
                key_p = active_resolved or active_note_path
                emitted_paths.add(key_p)
                fc_evt = make_file_changed_event(
                    path=active_note_path,
                    filename=active_note_path.name,
                    content=fresh_content,
                    subject=effective_subject,
                )
                fc_evt.data["book_slug"] = active_book.slug if active_book is not None else ""
                fc_evt.data["snapshot_id"] = snapshot_id
                out_events.append(fc_evt)

        if dir_tracker is not None:
            for changed_path, fresh_content in dir_tracker.check():
                try:
                    resolved_p = changed_path.resolve()
                except OSError:
                    resolved_p = changed_path
                if resolved_p in emitted_paths:
                    continue
                emitted_paths.add(resolved_p)
                is_active = active_resolved is not None and resolved_p == active_resolved
                mapped_slug, mapped_subj = extra_note_meta.get(resolved_p, ("", effective_subject))
                evt_slug = (
                    active_book.slug
                    if (is_active and active_book is not None)
                    else mapped_slug
                )
                fc_evt = make_file_changed_event(
                    path=changed_path,
                    filename=changed_path.name,
                    content=fresh_content,
                    subject=mapped_subj or effective_subject,
                )
                fc_evt.data["book_slug"] = evt_slug
                fc_evt.data["snapshot_id"] = snapshot_id if is_active else None
                out_events.append(fc_evt)

        for extra_tracker, ref_slug, ref_subj in extra_file_trackers:
            changed, fresh_content = extra_tracker.check()
            if changed and fresh_content is not None:
                tp = extra_tracker.target_path
                try:
                    resolved_p = tp.resolve()
                except OSError:
                    resolved_p = tp
                if resolved_p in emitted_paths:
                    continue
                emitted_paths.add(resolved_p)
                fc_evt = make_file_changed_event(
                    path=tp,
                    filename=tp.name,
                    content=fresh_content,
                    subject=ref_subj,
                )
                fc_evt.data["book_slug"] = ref_slug
                fc_evt.data["snapshot_id"] = None
                out_events.append(fc_evt)

        return out_events

    dirs_to_allow: list[Path] = []
    if active_note_path is not None:
        dirs_to_allow.append(active_note_path.parent)
    if subject_dir is not None:
        dirs_to_allow.append(subject_dir)
    if extra_dirs:
        dirs_to_allow.extend(extra_dirs)

    requested_model = (cli_model or "").strip()
    active_model = requested_model or (display_model or "").strip()
    active_model_label = (display_model_label or "").strip() or active_model

    cmd = build_cli_command(
        agent,
        project_root=project_root,
        add_dirs=dirs_to_allow,
        session_id=session_id,
        model=requested_model,
    )

    if screenshot_paths:
        if agent == "codex":
            pos = 3 if session_id else 2  # codex exec [resume]
            cmd[pos:pos] = [
                arg for path in screenshot_paths for arg in ("--image", str(path))
            ]
        else:
            user_message += "\n\n请用读图工具查阅本轮临时截图（不要复制到资料库或笔记）：\n" + "\n".join(
                str(path) for path in screenshot_paths
            )

    prompt = build_thread_chat_prompt(
        user_message=user_message,
        selected_text=selected_text,
        subject=effective_subject,
        template_profile=effective_template,
        subject_dir=subject_dir,
        existing_notes=existing_notes,
        active_book=active_book,
        active_chapter=active_chapter,
        active_pages=active_pages,
        active_note_content=active_note_content,
        active_note_path=active_note_path,
        chapter_dump_path=resolved_dump_path,
        page_image_paths=effective_page_images,
        extra_context_items=extra_context_items,
        context_pack=resolved_pack,
        course_catalog=course_catalog,
        resumed=bool(session_id),
        thread_id=thread_id,
        history=history,
        mode=mode,
        learning_plan=learning_plan,
        recent_answers=recent_answers,
        teach_phase=teach_phase,
        probe_summary=probe_summary,
        memory_prompt_block=memory_prompt_block,
    )

    proc_registry = registry if registry is not None else active_processes
    parser_state: dict[str, Any] = {}
    if session_id:
        parser_state["session_id"] = session_id

    captured_session_id: str | None = session_id
    text_chunks: list[str] = []
    stderr_lines: list[str] = []
    changed_filenames: list[str] = []
    had_error = False
    yielded_error = False
    pending_errors: list[CliEvent] = []
    note_updated_on_disk = False
    returncode: int = 0
    context_pack_meta = resolved_pack.to_meta_dict() if resolved_pack is not None else None

    def _enrich_thread_meta(evt: CliEvent) -> CliEvent:
        nonlocal active_model, active_model_label
        runtime_m = str(evt.data.get("model") or evt.data.get("cli_model") or "").strip()
        runtime_lbl = str(
            evt.data.get("model_label") or evt.data.get("cli_model_label") or ""
        ).strip()
        if runtime_m:
            if runtime_m.lower() != active_model.lower():
                active_model = runtime_m
                active_model_label = runtime_lbl or runtime_m
            elif runtime_lbl and not active_model_label:
                active_model_label = runtime_lbl
        evt.data["model"] = active_model
        evt.data["model_label"] = active_model_label or active_model
        evt.data["cli_model"] = active_model
        evt.data["cli_model_label"] = active_model_label or active_model
        if context_pack_meta is not None:
            evt.data["context_pack"] = context_pack_meta
        if snapshot_id is not None:
            evt.data["snapshot_id"] = snapshot_id
        return evt

    yield _enrich_thread_meta(
        make_cli_meta_event(
            cli=agent,
            label=driver_label,
            session_id=captured_session_id,
            resumed=bool(session_id),
            model=active_model,
            model_label=active_model_label,
        )
    )
    starting_msg = (
        f"正在启动 {driver_label} · {active_model_label}…"
        if active_model_label
        else f"正在启动 {driver_label}…"
    )
    yield make_status_event("starting", starting_msg)

    try:
        async for stream_kind, payload in run_cli_subprocess(
            cmd,
            prompt_stdin=prompt,
            cwd=project_root,
            registry=proc_registry,
            registry_key=effective_key,
        ):
            if stream_kind == "stderr":
                cleaned_err = strip_ansi(str(payload)).strip()
                if cleaned_err:
                    stderr_lines.append(cleaned_err)
                    if len(stderr_lines) > 50:
                        del stderr_lines[:-50]
                continue

            if stream_kind == "stdout":
                parsed_events = parser(str(payload), state=parser_state)
                for evt in parsed_events:
                    if evt.event == "cli_meta":
                        if evt.data.get("session_id"):
                            captured_session_id = str(evt.data["session_id"])
                        evt = _enrich_thread_meta(evt)
                    elif evt.event == "token":
                        delta = str(evt.data.get("delta") or "")
                        if delta:
                            text_chunks.append(delta)
                    elif evt.event == "error":
                        had_error = True
                        if parser_state.get("result_failed"):
                            yielded_error = True
                            yield evt
                        else:
                            pending_errors.append(evt)
                        continue

                    yield evt

                    # Mid-run deterministic check whenever a tool completes!
                    if evt.event == "tool_event" and evt.data.get("status") == "done":
                        for fc_evt in _collect_file_changes():
                            note_updated_on_disk = True
                            fname = str(fc_evt.data.get("filename") or "").strip()
                            if fname:
                                changed_filenames.append(fname)
                            yield fc_evt
                continue

            if stream_kind == "exit":
                returncode = int(payload)
    except Exception as exc:
        yield make_error_event(f"启动 {driver_label} 失败：{exc}")
        return

    # Final post-run deterministic check across active note + subject dir + extra refs!
    for fc_evt in _collect_file_changes():
        note_updated_on_disk = True
        fname = str(fc_evt.data.get("filename") or "").strip()
        if fname:
            changed_filenames.append(fname)
        yield fc_evt

    if not note_updated_on_disk:
        if (file_tracker is not None and file_tracker.has_changed_since_start()) or (
            dir_tracker is not None and dir_tracker.has_changed_since_start()
        ):
            note_updated_on_disk = True

    if proc_registry.was_cancelled(effective_key[0], effective_key[1]):
        yield make_error_event(f"已手动停止 {driver_label} 生成。")
        return

    final_text = "".join(text_chunks).strip()
    result_failed = bool(parser_state.get("result_failed"))
    recovered_from_error = (
        returncode == 0
        and not result_failed
        and (bool(final_text) or note_updated_on_disk)
    )

    if had_error and not recovered_from_error:
        if not yielded_error:
            if pending_errors:
                yield pending_errors[-1]
            else:
                yield make_error_event(
                    _build_empty_exit_error_detail(
                        cli_label=driver_label,
                        returncode=returncode,
                        pending_errors=pending_errors,
                        parser_state=parser_state,
                        stderr_lines=stderr_lines,
                    )
                )
        return

    if returncode != 0:
        yield make_error_event(
            _format_stderr_error(
                driver_label,
                returncode,
                stderr_lines,
                last_tool_error=str(parser_state.get("last_tool_error") or ""),
            )
        )
        return

    if not final_text:
        if note_updated_on_disk:
            fallback_names = list(changed_filenames)
            if (
                not fallback_names
                and active_note_path is not None
                and file_tracker is not None
                and file_tracker.has_changed_since_start()
            ):
                fallback_names.append(active_note_path.name)
            final_text = _synthesize_disk_update_summary(driver_label, fallback_names)
        else:
            yield make_error_event(
                _build_empty_exit_error_detail(
                    cli_label=driver_label,
                    returncode=returncode,
                    pending_errors=pending_errors,
                    parser_state=parser_state,
                    stderr_lines=stderr_lines,
                )
            )
            return

    yield make_status_event("done", f"{driver_label} 执行完成")
    done_evt = make_done_event(
        text=final_text,
        session_id=captured_session_id,
        note_updated_on_disk=note_updated_on_disk,
        model=active_model,
        model_label=active_model_label,
    )
    if snapshot_id is not None:
        done_evt.data["snapshot_id"] = snapshot_id
    if context_pack_meta is not None:
        done_evt.data["context_pack"] = context_pack_meta
    if changed_filenames:
        done_evt.data["changed_files"] = list(dict.fromkeys(changed_filenames))
    yield done_evt


async def stream_side_chat_cli_agent(
    *,
    cli_agent: str,
    project_root: Path,
    prompt: str,
    cli_model: str = "",
    subject: str = "",
    registry: ActiveProcessRegistry | None = None,
) -> AsyncIterator[CliEvent]:
    """Run a lightweight stateless read-only CLI clarification turn for Side-Chat."""
    agent = cli_agent.strip().lower()
    if agent not in DRIVER_PARSERS:
        yield make_error_event(f"不支持的 CLI 引擎：{cli_agent}")
        return

    driver_label = CLI_LABELS.get(agent, agent)
    parser = DRIVER_PARSERS[agent]
    proc_registry = registry if registry is not None else active_processes
    cmd, stdin_text, clean_env = build_cli_command(
        agent,
        prompt,
        project_root,
        cli_model=cli_model,
    )

    parser_state: dict[str, Any] = {}
    text_chunks: list[str] = []
    stderr_lines: list[str] = []
    pending_errors: list[str] = []
    returncode = 0
    cancelled = False

    async for item_type, payload in run_cli_subprocess(
        cmd,
        cwd=project_root,
        env=clean_env,
        stdin_text=stdin_text,
        registry=proc_registry,
        book_slug=f"side:{subject or 'general'}",
        chapter_id="side_chat",
    ):
        if item_type == "stdout_line":
            events = parser(str(payload), parser_state)
            for evt in events:
                if evt.event == "token":
                    delta = str(evt.data.get("delta") or "")
                    if delta:
                        text_chunks.append(delta)
                        yield evt
                elif evt.event == "error":
                    detail = str(evt.data.get("detail") or "").strip()
                    if detail:
                        pending_errors.append(detail)
        elif item_type == "stderr_line":
            line = str(payload).strip()
            if line:
                stderr_lines.append(line)
        elif item_type == "cancelled":
            cancelled = True
            yield make_error_event("旁路提问已中止。")
            return
        elif item_type == "exit":
            returncode = int(payload) if isinstance(payload, int) else 0

    if cancelled:
        return

    final_text = "".join(text_chunks).strip()
    if not final_text:
        fallback = str(parser_state.get("result_text") or "").strip()
        if fallback:
            final_text = fallback
            yield make_token_event(final_text)

    if returncode != 0 and not final_text:
        yield make_error_event(
            _format_stderr_error(driver_label, returncode, stderr_lines)
        )
        return

    if not final_text:
        yield make_error_event(
            _build_empty_exit_error_detail(
                cli_label=driver_label,
                returncode=returncode,
                pending_errors=pending_errors,
                parser_state=parser_state,
                stderr_lines=stderr_lines,
            )
        )
        return

    yield make_done_event(text=final_text)
