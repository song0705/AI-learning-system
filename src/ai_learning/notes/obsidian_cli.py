"""Wrapper around the official Obsidian CLI (`/opt/homebrew/bin/obsidian`).

All subprocess invocations degrade gracefully when the CLI is not installed,
Obsidian desktop is not running, or host IPC is unavailable (e.g. sandboxed runs).
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

from ai_learning.config import AppConfig

_CLI_TIMEOUT_SECONDS = 5.0
_OPEN_TIMEOUT_SECONDS = 8.0

_IPC_ERROR_MARKERS: tuple[str, ...] = (
    "unable to find obsidian",
    "please make sure obsidian is running",
    "obsidian is not running",
    "failed to connect",
    "could not connect",
    "cannot connect",
    "vault not found",
    "no vault found",
)

_WHITESPACE_PATH_RE = re.compile(r"^(.+?)\s{2,}(/.*|[A-Za-z]:\\.*)$")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def is_obsidian_cli_installed() -> bool:
    """Return True if the official `obsidian` CLI binary is available on PATH."""
    return shutil.which("obsidian") is not None


def _clean_output(raw: str) -> str:
    return raw.replace("\r\n", "\n").replace("\r", "\n").strip()


def _looks_like_cli_error(text: str) -> bool:
    low = text.lower()
    if any(marker in low for marker in _IPC_ERROR_MARKERS):
        return True
    first_line = low.splitlines()[0].strip() if low.splitlines() else ""
    if first_line.startswith(("error:", "err:", "fatal:")):
        return True
    return False


def _run_obsidian_cmd(
    args: list[str],
    timeout: float = _CLI_TIMEOUT_SECONDS,
) -> tuple[bool, str, str]:
    """Execute `obsidian <args>` safely without raising on timeout or IPC errors."""
    exe = shutil.which("obsidian")
    if not exe:
        return False, "", "未检测到 Obsidian CLI (`obsidian`)，请先在 Obsidian 设置中启用 CLI。"

    try:
        proc = subprocess.run(
            [exe, *args],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False, "", "调用 Obsidian CLI 超时，请确认 Obsidian 桌面端已启动并响应。"
    except OSError as exc:
        return False, "", f"执行 Obsidian CLI 失败：{exc}"

    stdout = _clean_output(proc.stdout or "")
    stderr = _clean_output(proc.stderr or "")

    if proc.returncode != 0:
        return False, stdout, stderr or stdout or f"Obsidian CLI 退出码 {proc.returncode}"
    if stdout and _looks_like_cli_error(stdout):
        return False, "", stdout
    if stderr and not stdout and _looks_like_cli_error(stderr):
        return False, "", stderr
    return True, stdout, stderr


def list_obsidian_vaults() -> list[dict[str, str]]:
    """Run `obsidian vaults verbose` and return `[{'name': ..., 'path': ...}]`."""
    ok, stdout, _stderr = _run_obsidian_cmd(["vaults", "verbose"])
    if not ok or not stdout:
        return []

    vaults: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for raw_line in stdout.splitlines():
        line = raw_line.strip()
        if not line or _looks_like_cli_error(line):
            continue

        name = ""
        path = ""
        if "\t" in line:
            parts = line.split("\t", 1)
            name = parts[0].strip()
            path = parts[1].strip()
        else:
            match = _WHITESPACE_PATH_RE.match(line)
            if match:
                name = match.group(1).strip()
                path = match.group(2).strip()

        if name and path:
            key = (name, path)
            if key not in seen:
                seen.add(key)
                vaults.append({"name": name, "path": path})

    return vaults


def _extract_info_value(stdout: str, key: str) -> str:
    """Parse single-value output from `obsidian vault info=<key>` cleanly."""
    for raw_line in stdout.splitlines():
        line = raw_line.strip()
        if not line or _looks_like_cli_error(line):
            continue
        low = line.lower()
        for prefix in (f"{key}\t", f"{key}:"):
            if low.startswith(prefix):
                return line[len(prefix) :].strip()
        return line
    return ""


def get_active_obsidian_vault() -> dict[str, str] | None:
    """Return active Obsidian vault `{'name': ..., 'path': ...}` or fallback to first vault."""
    ok_name, out_name, _ = _run_obsidian_cmd(["vault", "info=name"])
    ok_path, out_path, _ = _run_obsidian_cmd(["vault", "info=path"])

    if ok_name and ok_path:
        name = _extract_info_value(out_name, "name")
        path = _extract_info_value(out_path, "path")
        if name and path:
            return {"name": name, "path": path}

    vaults = list_obsidian_vaults()
    if vaults:
        return vaults[0]
    return None


def list_obsidian_folders(vault_name: str = "") -> list[str]:
    """Run `obsidian [vault=<name>] folders` and return normalized folder paths."""
    args: list[str] = []
    clean_vault = vault_name.strip()
    if clean_vault:
        args.append(f"vault={clean_vault}")
    args.append("folders")

    ok, stdout, _stderr = _run_obsidian_cmd(args)
    if not ok or not stdout:
        return []

    folders: list[str] = []
    seen: set[str] = set()
    for raw_line in stdout.splitlines():
        folder = raw_line.strip().strip("/")
        if not folder or _looks_like_cli_error(folder):
            continue
        if folder not in seen:
            seen.add(folder)
            folders.append(folder)
    return folders


def build_obsidian_open_uri(
    rel_path: str,
    vault_name: str = "",
    vault_path: str | Path | None = None,
) -> str:
    """Build an `obsidian://open?...` URI that launches Obsidian if closed and opens the note."""
    clean_rel = rel_path.strip().replace("\\", "/").lstrip("/")
    if not clean_rel:
        return ""

    clean_vault = vault_name.strip()
    if clean_vault:
        return (
            f"obsidian://open?vault={quote(clean_vault, safe='')}"
            f"&file={quote(clean_rel, safe='/')}"
        )

    if vault_path is not None:
        raw_vault_path = str(vault_path).strip()
        if raw_vault_path:
            abs_file = Path(raw_vault_path).expanduser().resolve() / clean_rel
            return f"obsidian://open?path={quote(str(abs_file), safe='/')}"

    return ""


def _open_uri_with_os(
    uri: str,
    timeout: float = _OPEN_TIMEOUT_SECONDS,
) -> tuple[bool, str]:
    """Open an `obsidian://` URI via the host OS handler (auto-launches Obsidian if closed)."""
    clean_uri = uri.strip()
    if not clean_uri:
        return False, "未生成有效的 Obsidian URI。"

    if sys.platform == "darwin":
        cmd = ["open", clean_uri]
    elif sys.platform.startswith("linux"):
        if not shutil.which("xdg-open"):
            return False, "未检测到 xdg-open，无法通过 obsidian:// 协议启动 Obsidian。"
        cmd = ["xdg-open", clean_uri]
    elif os.name == "nt":
        startfile = getattr(os, "startfile", None)
        if startfile is None:
            return False, "当前系统不支持 os.startfile，无法通过 obsidian:// 协议启动 Obsidian。"
        try:
            startfile(clean_uri)
        except OSError as exc:
            return False, f"调用系统打开 Obsidian 协议失败：{exc}"
        return True, "已通过系统协议打开 Obsidian。"
    else:
        return False, f"当前操作系统（{sys.platform}）暂不支持通过 obsidian:// 协议启动 Obsidian。"

    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False, "调用系统启动 Obsidian 超时，请手动启动 Obsidian 后重试。"
    except OSError as exc:
        return False, f"调用系统启动 Obsidian 失败：{exc}"

    stdout = _clean_output(proc.stdout or "")
    stderr = _clean_output(proc.stderr or "")
    if proc.returncode == 0:
        return True, stdout or "已通过系统协议打开 Obsidian。"
    err_detail = stderr or stdout or f"退出码 {proc.returncode}"
    return False, f"系统未能唤醒 Obsidian（{err_detail}）"


def _format_open_failure_detail(
    cli_error: str,
    uri_detail: str,
    *,
    cli_installed: bool,
) -> str:
    """Build a friendly Chinese error message without leaking raw unhelpful CLI IPC English."""
    clean_cli = cli_error.strip()
    clean_uri = uri_detail.strip()

    if not cli_installed:
        if clean_uri:
            return (
                f"无法在 Obsidian 中打开笔记：未检测到 Obsidian CLI，"
                f"且通过 obsidian:// 协议唤醒失败（{clean_uri}）。"
                "请确认已安装 Obsidian 桌面端后重试。"
            )
        return (
            "无法在 Obsidian 中打开笔记：未检测到 Obsidian CLI，"
            "且缺少 Vault 名称或路径，无法通过 obsidian:// 协议唤醒。"
            "请确认已安装 Obsidian 桌面端并连接 Vault 后重试。"
        )

    if clean_cli and any(marker in clean_cli.lower() for marker in _IPC_ERROR_MARKERS):
        if clean_uri:
            return (
                f"无法在 Obsidian 中打开笔记：未检测到运行中的 Obsidian 桌面端，"
                f"且通过 obsidian:// 协议唤醒失败（{clean_uri}）。"
                "请确认已安装并启动 Obsidian 桌面端后重试。"
            )
        return (
            "无法在 Obsidian 中打开笔记：未检测到运行中的 Obsidian 桌面端，"
            "且缺少 Vault 名称或路径，无法通过 obsidian:// 协议唤醒。"
            "请先启动 Obsidian 桌面端或重新连接 Vault 后重试。"
        )

    if clean_cli and _CJK_RE.search(clean_cli):
        if clean_uri:
            return (
                f"{clean_cli} 同时通过 obsidian:// 协议唤醒失败（{clean_uri}），"
                "请确认已安装并启动 Obsidian 桌面端后重试。"
            )
        return clean_cli

    if clean_uri:
        return (
            f"无法在 Obsidian 中打开笔记：Obsidian CLI 调用失败，"
            f"且通过 obsidian:// 协议唤醒失败（{clean_uri}）。"
            "请确认已安装并启动 Obsidian 桌面端后重试。"
        )

    if clean_cli:
        return (
            f"无法在 Obsidian 中打开笔记（{clean_cli}），"
            "请确认 Obsidian 桌面端已安装并启动后重试。"
        )

    return "无法在 Obsidian 中打开笔记，请确认 Obsidian 桌面端已安装并启动后重试。"


def open_in_obsidian(
    rel_path: str,
    vault_name: str = "",
    vault_path: str | Path | None = None,
) -> tuple[bool, str]:
    """Open a vault-relative Markdown file in Obsidian via CLI with `obsidian://` URI fallback."""
    clean_rel = rel_path.strip().replace("\\", "/").lstrip("/")
    if not clean_rel:
        return False, "未提供有效的 Obsidian 笔记相对路径。"

    clean_vault = vault_name.strip()
    cli_installed = is_obsidian_cli_installed()
    cli_error = ""

    if cli_installed:
        args: list[str] = []
        if clean_vault:
            args.append(f"vault={clean_vault}")
        args.extend(["open", f"path={clean_rel}"])

        ok, stdout, stderr = _run_obsidian_cmd(args, timeout=_OPEN_TIMEOUT_SECONDS)
        if ok:
            return True, stdout or f"已在 Obsidian 中打开：{clean_rel}"
        cli_error = stderr or stdout

    uri = build_obsidian_open_uri(clean_rel, vault_name=clean_vault, vault_path=vault_path)
    uri_detail = ""
    if uri:
        uri_ok, uri_detail = _open_uri_with_os(uri, timeout=_OPEN_TIMEOUT_SECONDS)
        if uri_ok:
            return True, f"已通过 Obsidian 协议唤醒并打开：{clean_rel}"

    return False, _format_open_failure_detail(
        cli_error,
        uri_detail,
        cli_installed=cli_installed,
    )


def _scan_local_vault_folders(vault_path: Path, max_depth: int = 2) -> list[str]:
    """Fallback filesystem scan for vault folders when Obsidian IPC is unreachable."""
    folders: list[str] = []
    if not vault_path.exists() or not vault_path.is_dir():
        return folders

    def _walk(cur: Path, depth: int) -> None:
        if depth > max_depth:
            return
        try:
            children = sorted(cur.iterdir())
        except OSError:
            return
        for child in children:
            if not child.is_dir() or child.name.startswith(".") or child.name == "assets":
                continue
            rel = child.relative_to(vault_path).as_posix()
            folders.append(rel)
            _walk(child, depth + 1)

    _walk(vault_path, 1)
    return folders


def get_obsidian_status(cfg: AppConfig) -> dict[str, object]:
    """Return unified Obsidian CLI, running status, vault list, and local connection status."""
    cli_available = is_obsidian_cli_installed()
    vaults: list[dict[str, str]] = []
    active_vault: dict[str, str] | None = None

    if cli_available:
        vaults = list_obsidian_vaults()
        active_vault = get_active_obsidian_vault()
        if active_vault and not vaults:
            vaults = [active_vault]

    obsidian_running = bool(vaults or active_vault)

    vault_dir = (
        Path(cfg.obsidian_vault_path).expanduser()
        if cfg.obsidian_vault_path.strip()
        else None
    )
    try:
        connected = bool(vault_dir and vault_dir.exists() and vault_dir.is_dir())
    except OSError:
        connected = False

    folders: list[str] = []
    if obsidian_running:
        target_vault_name = cfg.obsidian_vault_name.strip() or (
            active_vault["name"] if active_vault else ""
        )
        folders = list_obsidian_folders(vault_name=target_vault_name)

    if not folders and connected and vault_dir is not None:
        folders = _scan_local_vault_folders(vault_dir.resolve())

    return {
        "cli_available": cli_available,
        "obsidian_running": obsidian_running,
        "vaults": vaults,
        "active_vault": active_vault,
        "configured_vault_path": cfg.obsidian_vault_path,
        "configured_vault_name": cfg.obsidian_vault_name,
        "configured_subdir": cfg.obsidian_subdir,
        "storage_mode": cfg.storage_mode,
        "connected": connected,
        "folders": folders,
    }
