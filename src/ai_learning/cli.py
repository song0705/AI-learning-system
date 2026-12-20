"""Unified CLI (`uv run study`) designed for both humans and cross-terminal AI agents."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Literal, Optional

import typer
from rich.console import Console
from rich.table import Table

from ai_learning.agents.drivers import detect_available_clis
from ai_learning.config import get_paths, load_config, public_config_view, save_config
from ai_learning.notes.manager import (
    SOURCE_KIND_LABELS,
    get_book_meta,
    get_chapter_content,
    get_chapter_markdown_dump,
    get_source_kind,
    is_obsidian_direct_active,
    list_books,
    resolve_obsidian_relative_path,
    save_note,
    sync_book_assets_to_notes,
    update_book_taxonomy,
)
from ai_learning.notes.obsidian import (
    TEMPLATE_LABELS,
    build_moc,
    ensure_obsidian_root_initialized,
    refresh_obsidian_mocs,
    sync_to_obsidian,
)
from ai_learning.notes.obsidian_cli import (
    get_active_obsidian_vault,
    get_obsidian_status,
    open_in_obsidian,
)
from ai_learning.notes.snapshots import list_note_snapshots, rollback_note_snapshot
from ai_learning.pdf_pipeline.append import append_material_to_book
from ai_learning.pdf_pipeline.extractor import extract_book
from ai_learning.pdf_pipeline.inspector import SourceKindOption, inspect_material
from ai_learning.pdf_pipeline.matcher import find_merge_target
from ai_learning.pdf_pipeline.merge_ops import (
    merge_books_into_target,
    split_supplement_to_book,
)

app = typer.Typer(
    name="study",
    help="AI 复习笔记本地工具链：PDF/PPTX 解析、离线 OCR、Obsidian CLI 直连与多终端 Canvas 工作台。",
    no_args_is_help=True,
)
obsidian_app = typer.Typer(
    name="obsidian",
    help="通过官方 Obsidian CLI 检测、直连仓库并在 Obsidian 中打开笔记。",
    no_args_is_help=True,
)
app.add_typer(obsidian_app, name="obsidian")

console = Console(stderr=True)


@app.command("agents")
def cmd_agents(
    as_json: bool = typer.Option(False, "--json", help="以 JSON 格式输出检测结果"),
    refresh: bool = typer.Option(False, "--refresh", help="强制刷新本机 CLI 可用模型列表"),
) -> None:
    """检测本机可用的本地 AI 终端 CLI（claude / codex / agy / gemini）及当前模型。"""
    cfg = load_config()
    clis = detect_available_clis(cfg, refresh_models=refresh)
    payload = {
        "default_cli": cfg.default_cli_agent,
        "cli_models": dict(cfg.cli_models),
        "clis": clis,
    }
    if as_json:
        typer.echo(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    table = Table(title=f"可用 AI 引擎（默认：{cfg.default_cli_agent}）")
    table.add_column("ID", style="cyan")
    table.add_column("名称")
    table.add_column("命令")
    table.add_column("状态")
    table.add_column("当前模型", style="green")
    table.add_column("版本")
    table.add_column("多轮恢复")
    for item in clis:
        status = "[green]已安装[/green]" if item["installed"] else "[dim]未检测到[/dim]"
        if item["id"] == "llm_api":
            status = "[green]已配置[/green]" if item["installed"] else "[dim]未配置[/dim]"
        elif item["id"] == "manual":
            status = "[green]可用[/green]"
        model_display = (
            "—"
            if item["id"] == "manual"
            else str(
                item.get("selected_model_label")
                or item.get("selected_model")
                or item.get("default_model_label")
                or "—"
            )
        )
        table.add_row(
            str(item["id"]),
            str(item["name"]),
            str(item["command"] or "—"),
            status,
            model_display,
            str(item.get("version_hint") or "—"),
            "✅" if item.get("supports_resume") else "—",
        )
    console.print(table)


@obsidian_app.command("status")
def cmd_obsidian_status(
    as_json: bool = typer.Option(False, "--json", help="以 JSON 格式输出状态"),
) -> None:
    """查看官方 Obsidian CLI 可用性、运行中 Vault 列表与当前直连状态。"""
    cfg = load_config()
    status = get_obsidian_status(cfg)
    if as_json:
        typer.echo(json.dumps(status, ensure_ascii=False, indent=2))
        return

    console.print(
        f"Obsidian CLI: {'[green]已安装[/green]' if status['cli_available'] else '[yellow]未安装[/yellow]'} | "
        f"桌面端 IPC: {'[green]运行中[/green]' if status['obsidian_running'] else '[dim]未响应[/dim]'} | "
        f"当前连接: {'[green]已直连[/green]' if status['connected'] else '[yellow]未连接[/yellow]'}"
    )
    console.print(
        f"存储模式: [bold]{status['storage_mode']}[/bold] | "
        f"Vault: [cyan]{status['configured_vault_name'] or '—'}[/cyan] ({status['configured_vault_path'] or '未配置'}) | "
        f"子目录: {status['configured_subdir'] or '(根目录)'}"
    )
    vaults = status.get("vaults") or []
    if isinstance(vaults, list) and vaults:
        table = Table(title="检测到的 Obsidian Vault")
        table.add_column("名称", style="cyan")
        table.add_column("路径")
        for v in vaults:
            if isinstance(v, dict):
                table.add_row(str(v.get("name", "")), str(v.get("path", "")))
        console.print(table)


@obsidian_app.command("connect")
def cmd_obsidian_connect(
    vault: Optional[Path] = typer.Option(
        None, "--vault", "-v", help="显式指定 Obsidian Vault 本地目录路径（省略则自动检测活跃仓库）"
    ),
    vault_name: Optional[str] = typer.Option(
        None, "--vault-name", help="Obsidian Vault 名称（默认自动检测或取目录名）"
    ),
    subdir: Optional[str] = typer.Option(
        None, "--subdir", help="Vault 内的复习笔记根目录（默认 AI复习笔记）"
    ),
    as_json: bool = typer.Option(True, "--json/--pretty", help="以 JSON 输出连接结果"),
) -> None:
    """通过官方 Obsidian CLI 自动检测或手动指定路径，一键直连并初始化复习笔记根目录。"""
    cfg = load_config()
    resolved_path_str = str(vault.expanduser()) if vault is not None else ""
    resolved_name = (vault_name or "").strip()

    if not resolved_path_str:
        active = get_active_obsidian_vault()
        if active:
            resolved_path_str = active["path"]
            if not resolved_name:
                resolved_name = active["name"]
        elif cfg.obsidian_vault_path.strip():
            resolved_path_str = cfg.obsidian_vault_path.strip()
            if not resolved_name:
                resolved_name = cfg.obsidian_vault_name.strip()
        else:
            console.print(
                "[red]未能通过 Obsidian CLI 自动检测到运行中的仓库。[/red]\n"
                "请先启动 Obsidian 桌面端，或显式传入路径：\n"
                "  [bold]uv run study obsidian connect --vault /path/to/ObsidianVault[/bold]"
            )
            raise typer.Exit(code=1)

    vault_dir = Path(resolved_path_str).expanduser().resolve()
    if not vault_dir.exists() or not vault_dir.is_dir():
        console.print(f"[red]Obsidian Vault 目录不存在：{vault_dir}[/red]")
        raise typer.Exit(code=1)

    cfg.obsidian_vault_path = str(vault_dir)
    cfg.obsidian_vault_name = resolved_name or vault_dir.name
    if subdir is not None:
        cfg.obsidian_subdir = subdir.strip()
    elif not cfg.obsidian_subdir.strip():
        cfg.obsidian_subdir = "AI复习笔记"
    cfg.storage_mode = "obsidian_direct"
    cfg.auto_sync_obsidian = True
    save_config(cfg)

    shelf_root = ensure_obsidian_root_initialized(vault_dir, cfg.obsidian_subdir)
    status = get_obsidian_status(cfg)
    result = {
        "connected": True,
        "vault_path": str(vault_dir),
        "vault_name": cfg.obsidian_vault_name,
        "shelf_root": str(shelf_root),
        "status": status,
        "config": public_config_view(cfg),
    }
    if as_json:
        typer.echo(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        console.print(
            f"[bold green]已直连 Obsidian Vault[/bold green]：{cfg.obsidian_vault_name} → {shelf_root}"
        )


@obsidian_app.command("open")
def cmd_obsidian_open(
    book: str = typer.Argument(..., help="教材或课件 slug"),
    filename: str = typer.Argument(..., help="笔记文件名，例如 01-第1章.md 或 第3章-事务.md"),
) -> None:
    """在本地 Obsidian 桌面端直接打开指定复习笔记。"""
    paths = get_paths()
    cfg = load_config()
    try:
        get_book_meta(paths["books_dir"], book)
    except FileNotFoundError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc

    rel_path = resolve_obsidian_relative_path(paths["books_dir"], book, filename, cfg)
    if not rel_path:
        console.print("[red]尚未连接有效的 Obsidian Vault，请先运行 `uv run study obsidian connect`。[/red]")
        raise typer.Exit(code=1)

    opened, detail = open_in_obsidian(rel_path, vault_name=cfg.obsidian_vault_name)
    typer.echo(
        json.dumps(
            {"opened": opened, "path": rel_path, "detail": detail},
            ensure_ascii=False,
            indent=2,
        )
    )
    if not opened:
        raise typer.Exit(code=1)


@app.command("inspect")
def cmd_inspect(
    material: Path = typer.Argument(..., help="待检测的 PDF 或 PPTX 文件路径"),
    max_pages_per_chunk: int = typer.Option(15, "--chunk-pages", help="无目录时每章默认页数"),
    toc_level: Optional[int] = typer.Option(None, "--toc-level", help="强制指定目录切分层级"),
    as_json: bool = typer.Option(True, "--json/--pretty", help="以 JSON 输出（默认适合 Agent 解析）"),
) -> None:
    """体检 PDF / PPTX：自动判定资料形态（slides/single_chapter/textbook）、目录、扫描页与公式密集页。"""
    report = inspect_material(
        material, max_pages_per_chunk=max_pages_per_chunk, toc_level=toc_level
    )
    if as_json:
        typer.echo(report.model_dump_json(indent=2))
        return

    kind_label = SOURCE_KIND_LABELS.get(report.source_kind, report.source_kind)
    console.print(
        f"[bold cyan]{report.title}[/bold cyan] ({report.file_name}, {report.page_count} 页 · {kind_label})"
    )
    console.print(
        f"资料形态: [bold]{report.source_kind}[/bold] | "
        f"目录: {'有' if report.has_toc else '无'} | "
        f"扫描页: {len(report.scanned_pages)} ({report.scanned_ratio:.0%}) | "
        f"公式/图表密集页: {len(report.formula_heavy_pages)} | "
        f"建议 OCR 模式: [bold]{report.recommended_ocr_mode}[/bold]"
    )
    table = Table(title="建议章节划分")
    table.add_column("ID")
    table.add_column("章节标题")
    table.add_column("页码")
    table.add_column("依据")
    for ch in report.proposed_chapters:
        table.add_row(ch.chapter_id, ch.title, f"P{ch.start_page}-{ch.end_page}", ch.source)
    console.print(table)


@app.command("parse")
def cmd_parse(
    material: Path = typer.Argument(
        ...,
        help="待解析的学习资料文件路径（支持 .pdf/.pptx/.md/.docx/.txt/.ipynb/.html/.tex/.rst/.csv 及图片）",
    ),
    book: Optional[str] = typer.Option(None, "--book", "-b", help="自定义资料 slug 目录名"),
    title: Optional[str] = typer.Option(None, "--title", "-t", help="自定义资料标题"),
    subject: str = typer.Option(
        "未分类", "--subject", "-s", help="具体学科名称（如 数据库系统、线性代数、操作系统）"
    ),
    course: str = typer.Option(
        "", "--course", "-c", help="细分专题（可选，如 考研强化、期末冲刺；默认留空）"
    ),
    kind: SourceKindOption = typer.Option(
        "auto",
        "--kind",
        help="资料类型：auto(自动识别) / slides(单章PPT课件) / single_chapter(单章讲义) / textbook(整本教材)",
    ),
    template: Optional[Literal["stem_math", "cs_engineering", "concept_memory"]] = typer.Option(
        None,
        "--template",
        help="笔记模板：stem_math(数理推导) / cs_engineering(计算机工程) / concept_memory(概念记忆)，留空自动推断",
    ),
    ocr: Literal["auto", "always", "off"] = typer.Option(
        "auto", "--ocr", help="OCR 模式：auto(扫描/低文本页自动OCR) / always / off"
    ),
    ocr_backend: Literal["auto", "rapidocr", "tesseract"] = typer.Option(
        "auto", "--ocr-backend", help="离线 OCR 引擎"
    ),
    render_pages: bool = typer.Option(
        True, "--render-pages/--no-render-pages", help="渲染每页高清 PNG 供多模态核对公式"
    ),
    dpi: int = typer.Option(160, "--dpi", help="页面 PNG 渲染 DPI"),
    extract_images: bool = typer.Option(
        True, "--extract-images/--no-extract-images", help="自动提取内嵌插图到 assets/"
    ),
    chunk_pages: int = typer.Option(15, "--chunk-pages", help="无目录时每章默认页数"),
    toc_level: Optional[int] = typer.Option(None, "--toc-level", help="强制指定 TOC 切分层级"),
    copy_pdf: bool = typer.Option(
        False,
        "--copy-pdf",
        help="拷贝原文件到 data/books/<slug>/（默认创建零拷贝软链接）",
    ),
    smart_merge: bool = typer.Option(
        False,
        "--smart-merge/--no-smart-merge",
        help="自动检测同具体学科下是否已有同主题笔记；命中时自动作为补充资料挂载融合（默认关闭以保持脚本确定性）",
    ),
) -> None:
    """解析 PDF / PPTX：自适应切分章节、提取讲者备注与表格、离线 OCR、提取插图并渲染高清页面 PNG。"""
    paths = get_paths()
    cfg = load_config()

    def _progress(cur: int, total: int, msg: str) -> None:
        if cur == 1 or cur == total or cur % 5 == 0:
            console.print(f"[dim][{cur}/{total}] {msg}[/dim]")

    active_local_notes_dir = None if is_obsidian_direct_active(cfg) else paths["notes_dir"]

    if smart_merge:
        decision = find_merge_target(
            file_path=material,
            subject=subject,
            course=course,
            books_dir=paths["books_dir"],
            notes_dir=paths["notes_dir"],
            cfg=cfg,
            explicit_title=title or "",
        )
        if decision.should_merge and decision.target_slug:
            console.print(f"[cyan]智能识别同主题笔记[/cyan]：{decision.reason}")
            try:
                merged_meta, supplement = append_material_to_book(
                    file_path=material,
                    books_dir=paths["books_dir"],
                    notes_dir=active_local_notes_dir,
                    slug=decision.target_slug,
                    target_chapter_id=decision.target_chapter_id,
                    title=title,
                    ocr_mode=ocr,
                    ocr_backend=ocr_backend,
                    render_pages=render_pages,
                    render_dpi=dpi,
                    extract_images=extract_images,
                    copy_source_pdf=copy_pdf,
                    link_source=not copy_pdf,
                    progress_cb=_progress,
                    cfg=cfg,
                )
            except (FileNotFoundError, ValueError) as exc:
                console.print(f"[red]{exc}[/red]")
                raise typer.Exit(code=1) from exc

            sync_book_assets_to_notes(
                paths["books_dir"], paths["notes_dir"], merged_meta.slug, cfg=cfg
            )
            typer.echo(
                json.dumps(
                    {
                        "resolution": "auto_merged",
                        "match": decision.model_dump(mode="json"),
                        "book_slug": merged_meta.slug,
                        "target_chapter_id": supplement.target_chapter_id,
                        "supplement": supplement.model_dump(mode="json"),
                        "supplements_count": len(merged_meta.supplements),
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
            return
        console.print(f"[dim]{decision.reason}[/dim]")

    meta = extract_book(
        pdf_path=material,
        books_dir=paths["books_dir"],
        notes_dir=active_local_notes_dir,
        book_slug=book,
        book_title=title,
        subject=subject,
        course=course,
        template_profile=template,
        ocr_mode=ocr,
        ocr_backend=ocr_backend,
        render_pages=render_pages,
        render_dpi=dpi,
        extract_images=extract_images,
        max_pages_per_chunk=chunk_pages,
        toc_level=toc_level,
        copy_source_pdf=copy_pdf,
        link_source=not copy_pdf,
        progress_cb=_progress,
        source_kind=kind,
        cfg=cfg,
    )
    sync_book_assets_to_notes(paths["books_dir"], paths["notes_dir"], meta.slug, cfg=cfg)
    if is_obsidian_direct_active(cfg):
        refresh_obsidian_mocs(
            paths["books_dir"],
            paths["notes_dir"],
            meta.slug,
            cfg=cfg,
            rebuild_book_moc=(get_source_kind(meta) == "textbook"),
        )
    typer.echo(meta.model_dump_json(indent=2))


@app.command("append")
def cmd_append(
    book: str = typer.Argument(..., help="已有主资料的 slug（可通过 `uv run study list` 查看）"),
    file: Path = typer.Argument(
        ...,
        help="待追加的补充资料文件路径（支持 .pdf/.pptx/.md/.docx/.txt/.ipynb/.html/.tex/.rst/.csv 及图片）",
    ),
    chapter: str = typer.Option("ch01", "--chapter", "-c", help="目标融合章节 ID（默认 ch01）"),
    title: Optional[str] = typer.Option(None, "--title", "-t", help="自定义补充资料标题"),
    ocr: Literal["auto", "always", "off"] = typer.Option(
        "auto", "--ocr", help="OCR 模式：auto(扫描/低文本页自动OCR) / always / off"
    ),
    ocr_backend: Literal["auto", "rapidocr", "tesseract"] = typer.Option(
        "auto", "--ocr-backend", help="离线 OCR 引擎"
    ),
    render_pages: bool = typer.Option(
        True, "--render-pages/--no-render-pages", help="渲染补充资料每页高清 PNG 供对照与公式核对"
    ),
    dpi: int = typer.Option(160, "--dpi", help="页面 PNG 渲染 DPI"),
    extract_images: bool = typer.Option(
        True, "--extract-images/--no-extract-images", help="自动提取防冲突命名的补充插图到 assets/"
    ),
    copy_pdf: bool = typer.Option(
        False,
        "--copy-pdf",
        help="拷贝补充原文件到 data/books/<slug>/supplements/（默认创建零拷贝软链接）",
    ),
) -> None:
    """向已有课件/教材追加补充资料（习题课 PPT、复习提纲 PDF 等），不覆盖现有笔记。"""
    paths = get_paths()
    cfg = load_config()

    def _progress(cur: int, total: int, msg: str) -> None:
        if cur == 1 or cur == total or cur % 5 == 0:
            console.print(f"[dim][{cur}/{total}] {msg}[/dim]")

    active_local_notes_dir = None if is_obsidian_direct_active(cfg) else paths["notes_dir"]
    try:
        meta, supplement = append_material_to_book(
            file_path=file,
            books_dir=paths["books_dir"],
            notes_dir=active_local_notes_dir,
            slug=book,
            target_chapter_id=chapter,
            title=title,
            ocr_mode=ocr,
            ocr_backend=ocr_backend,
            render_pages=render_pages,
            render_dpi=dpi,
            extract_images=extract_images,
            copy_source_pdf=copy_pdf,
            link_source=not copy_pdf,
            progress_cb=_progress,
            cfg=cfg,
        )
    except (FileNotFoundError, ValueError) as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc

    sync_book_assets_to_notes(paths["books_dir"], paths["notes_dir"], meta.slug, cfg=cfg)
    typer.echo(
        json.dumps(
            {
                "book_slug": meta.slug,
                "supplement": supplement.model_dump(mode="json"),
                "supplements_count": len(meta.supplements),
            },
            ensure_ascii=False,
            indent=2,
        )
    )


@app.command("merge")
def cmd_merge(
    target_slug: str = typer.Argument(..., help="作为主笔记保留的目标资料 slug"),
    source_slugs: list[str] = typer.Argument(..., help="待合并进目标资料的一个或多个源资料 slug"),
    title: Optional[str] = typer.Option(None, "--title", "-t", help="可选：合并后的新笔记标题"),
) -> None:
    """手动将多个已解析的独立课件/资料合并到同一份目标资料的补充列表中。"""
    paths = get_paths()
    cfg = load_config()
    try:
        meta = merge_books_into_target(
            books_dir=paths["books_dir"],
            notes_dir=paths["notes_dir"],
            target_slug=target_slug,
            source_slugs=source_slugs,
            merged_title=title,
            cfg=cfg,
        )
    except (FileNotFoundError, ValueError) as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc
    typer.echo(meta.model_dump_json(indent=2))


@app.command("split")
def cmd_split(
    book: str = typer.Argument(..., help="包含该补充资料的父资料 slug"),
    supplement_id: str = typer.Argument(..., help="待拆出的补充资料 ID，例如 sup01"),
) -> None:
    """将某份已合并/追加的补充资料拆出为独立的课件/笔记条目。"""
    paths = get_paths()
    cfg = load_config()
    try:
        parent_meta, new_meta = split_supplement_to_book(
            books_dir=paths["books_dir"],
            notes_dir=paths["notes_dir"],
            slug=book,
            supplement_id=supplement_id,
            cfg=cfg,
        )
    except (FileNotFoundError, ValueError) as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc
    typer.echo(
        json.dumps(
            {
                "parent_book": parent_meta.model_dump(mode="json"),
                "new_book": new_meta.model_dump(mode="json"),
            },
            ensure_ascii=False,
            indent=2,
        )
    )


@app.command("history")
def cmd_history(
    book: str = typer.Argument(..., help="教材或课件 slug"),
    filename: str = typer.Argument(..., help="笔记文件名，例如 第3章-事务与并发控制.md"),
    as_json: bool = typer.Option(False, "--json", help="以 JSON 格式输出快照列表"),
) -> None:
    """查看指定笔记的写前自动历史快照列表（按时间倒序）。"""
    paths = get_paths()
    try:
        get_book_meta(paths["books_dir"], book)
    except FileNotFoundError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc

    safe_name = Path(filename).name
    if safe_name and not safe_name.endswith(".md"):
        safe_name += ".md"

    snaps = list_note_snapshots(paths["books_dir"], book, safe_name)
    if as_json:
        typer.echo(
            json.dumps(
                {
                    "book": book,
                    "filename": safe_name,
                    "snapshots": [s.model_dump(mode="json") for s in snaps],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return

    if not snaps:
        console.print(f"[dim]笔记 `{book}/{safe_name}` 暂无历史快照。[/dim]")
        return

    table = Table(title=f"历史快照 — {book}/{safe_name}")
    table.add_column("Snapshot ID", style="cyan")
    table.add_column("触发原因")
    table.add_column("字符数", justify="right")
    table.add_column("变化量", justify="right")
    table.add_column("创建时间")
    for s in snaps:
        delta_str = f"+{s.delta_chars}" if s.delta_chars > 0 else str(s.delta_chars)
        table.add_row(
            s.snapshot_id,
            s.reason,
            str(s.char_count),
            delta_str,
            s.created_at,
        )
    console.print(table)


@app.command("rollback")
def cmd_rollback(
    book: str = typer.Argument(..., help="教材或课件 slug"),
    filename: str = typer.Argument(..., help="笔记文件名，例如 第3章-事务与并发控制.md"),
    snapshot_id: str = typer.Argument(..., help="待恢复的历史快照 ID（可通过 `uv run study history` 查看）"),
) -> None:
    """一键无损回滚笔记至指定历史快照（回滚前会自动保存 before_rollback 安全快照）。"""
    paths = get_paths()
    cfg = load_config()
    try:
        get_book_meta(paths["books_dir"], book)
    except FileNotFoundError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc

    safe_name = Path(filename).name
    if safe_name and not safe_name.endswith(".md"):
        safe_name += ".md"

    try:
        restored_note, restored_meta = rollback_note_snapshot(
            books_dir=paths["books_dir"],
            notes_dir=paths["notes_dir"],
            slug=book,
            filename=safe_name,
            snapshot_id=snapshot_id,
            cfg=cfg,
        )
    except FileNotFoundError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc

    typer.echo(
        json.dumps(
            {
                "note": restored_note.model_dump(mode="json"),
                "restored_snapshot_id": restored_meta.snapshot_id,
            },
            ensure_ascii=False,
            indent=2,
            default=str,
        )
    )


@app.command("set-subject")
def cmd_set_subject(
    book: str = typer.Argument(..., help="教材或课件 slug（可通过 `uv run study list` 查看）"),
    subject: Optional[str] = typer.Option(
        None, "--subject", "-s", help="设置具体学科名称（如 数据库系统、线性代数、操作系统）"
    ),
    course: Optional[str] = typer.Option(
        None, "--course", "-c", help="设置细分专题（可选，如 考研强化；传空字符串可清空）"
    ),
    template: Optional[Literal["stem_math", "cs_engineering", "concept_memory"]] = typer.Option(
        None,
        "--template",
        help="笔记模板：stem_math / cs_engineering / concept_memory",
    ),
    title: Optional[str] = typer.Option(None, "--title", "-t", help="更新资料标题"),
) -> None:
    """设置或更新已解析资料的具体学科、细分专题、笔记模板或标题。"""
    paths = get_paths()
    cfg = load_config()
    try:
        meta = update_book_taxonomy(
            books_dir=paths["books_dir"],
            slug=book,
            title=title,
            subject=subject,
            course=course,
            template_profile=template,
        )
    except FileNotFoundError as exc:
        console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1) from exc

    if is_obsidian_direct_active(cfg):
        refresh_obsidian_mocs(
            paths["books_dir"],
            paths["notes_dir"],
            book,
            cfg=cfg,
            rebuild_book_moc=(get_source_kind(meta) == "textbook"),
        )
    elif (paths["notes_dir"] / book / "00-总览-MOC.md").exists():
        build_moc(paths["books_dir"], paths["notes_dir"], book, cfg=cfg)

    typer.echo(meta.model_dump_json(indent=2))


@app.command("list")
def cmd_list(
    as_json: bool = typer.Option(False, "--json", help="以 JSON 格式输出"),
) -> None:
    """列出工作区中已解析的所有课件与教材及笔记进度。"""
    paths = get_paths()
    cfg = load_config()
    books = list_books(paths["books_dir"], paths["notes_dir"], cfg=cfg)
    if as_json:
        typer.echo(json.dumps([b.model_dump() for b in books], ensure_ascii=False, indent=2))
        return

    if not books:
        console.print("暂无已解析资料。请先运行：[bold]uv run study parse <pdf或pptx路径>[/bold]")
        return

    table = Table(title="已解析资料列表")
    table.add_column("Slug", style="cyan")
    table.add_column("标题")
    table.add_column("形态")
    table.add_column("学科/专题")
    table.add_column("模板")
    table.add_column("页数", justify="right")
    table.add_column("OCR页", justify="right")
    table.add_column("笔记进度", justify="right")
    table.add_column("MOC")
    for b in books:
        taxonomy = f"{b.subject} / {b.course}" if b.course else b.subject
        tpl_label = TEMPLATE_LABELS.get(b.template_profile, b.template_profile)
        kind_label = SOURCE_KIND_LABELS.get(b.source_kind, b.source_kind)
        table.add_row(
            b.slug,
            b.title,
            kind_label,
            taxonomy,
            tpl_label,
            str(b.page_count),
            str(b.ocr_pages_count),
            f"{b.notes_completed}/{b.chapters_total}",
            "✅" if b.has_moc else "—",
        )
    console.print(table)


@app.command("chapter")
def cmd_chapter(
    book: str = typer.Argument(..., help="教材或课件 slug（可通过 `uv run study list` 查看）"),
    chapter_id: str = typer.Argument(..., help="章节 ID，例如 ch01"),
    as_json: bool = typer.Option(False, "--json", help="输出结构化 JSON 而非 Markdown 文本"),
) -> None:
    """读取指定章节/课件的提取文本、讲者备注、OCR 结果、插图清单与原页 PNG 路径。"""
    paths = get_paths()
    if as_json:
        content = get_chapter_content(paths["books_dir"], book, chapter_id)
        typer.echo(content.model_dump_json(indent=2))
    else:
        typer.echo(get_chapter_markdown_dump(paths["books_dir"], book, chapter_id))


@app.command("save-note")
def cmd_save_note(
    book: str = typer.Argument(..., help="教材或课件 slug"),
    filename: str = typer.Argument(..., help="笔记文件名，例如 01-第1章-极限.md"),
    from_file: Optional[Path] = typer.Option(None, "--from-file", "-f", help="从指定文件读取内容；省略则从 stdin 读取"),
    sync: bool = typer.Option(False, "--sync", help="保存后自动同步到配置的 Obsidian Vault"),
) -> None:
    """保存章节复习笔记（Obsidian 直连模式下直写 Vault 并自动刷新学科 MOC 与 Dashboard）。"""
    paths = get_paths()
    cfg = load_config()
    if from_file is not None:
        content = from_file.read_text(encoding="utf-8")
    else:
        content = sys.stdin.read()

    doc = save_note(
        paths["notes_dir"],
        book,
        filename,
        content,
        books_dir=paths["books_dir"],
        cfg=cfg,
    )
    result: dict[str, object] = {"note": doc.model_dump(mode="json")}

    if not is_obsidian_direct_active(cfg) and (sync or cfg.auto_sync_obsidian) and cfg.obsidian_vault_path.strip():
        sync_res = sync_to_obsidian(
            books_dir=paths["books_dir"],
            notes_dir=paths["notes_dir"],
            slug=book,
            vault_path=Path(cfg.obsidian_vault_path),
            subdir=cfg.obsidian_subdir,
        )
        result["obsidian_sync"] = sync_res.model_dump(mode="json")

    typer.echo(json.dumps(result, ensure_ascii=False, indent=2, default=str))


@app.command("build-moc")
def cmd_build_moc(
    book: str = typer.Argument(..., help="教材 slug"),
) -> None:
    """生成或刷新教材的 Obsidian 总览索引页 `00-总览-MOC.md`（单章模式刷新学科 MOC）。"""
    paths = get_paths()
    cfg = load_config()
    moc_path = build_moc(paths["books_dir"], paths["notes_dir"], book, cfg=cfg)
    typer.echo(json.dumps({"book": book, "moc_path": str(moc_path)}, ensure_ascii=False, indent=2))


@app.command("sync-obsidian")
def cmd_sync_obsidian(
    book: str = typer.Argument(..., help="教材或课件 slug"),
    vault: Optional[Path] = typer.Option(None, "--vault", "-v", help="Obsidian Vault 本地路径（默认读取配置）"),
    subdir: Optional[str] = typer.Option(None, "--subdir", help="Vault 内的子目录名"),
    rebuild_moc: bool = typer.Option(True, "--rebuild-moc/--no-rebuild-moc", help="同步前自动刷新 MOC 总览"),
    preserve_user_edits: bool = typer.Option(
        True,
        "--preserve-user-edits/--overwrite",
        help="保留 Obsidian 中手写批注与掌握度状态（默认开启；传 --overwrite 强制覆盖）",
    ),
) -> None:
    """一键将本地笔记、分级 MOC 索引与插图同步至 Obsidian 本地 Vault。"""
    paths = get_paths()
    cfg = load_config()
    resolved_vault = vault or (Path(cfg.obsidian_vault_path) if cfg.obsidian_vault_path.strip() else None)
    if resolved_vault is None:
        console.print(
            "[red]未指定 Obsidian Vault 路径。[/red]\n"
            "请传入 `--vault /path/to/your/ObsidianVault`，或先运行：\n"
            "  [bold]uv run study obsidian connect[/bold]"
        )
        raise typer.Exit(code=1)

    res = sync_to_obsidian(
        books_dir=paths["books_dir"],
        notes_dir=paths["notes_dir"],
        slug=book,
        vault_path=resolved_vault,
        subdir=subdir if subdir is not None else cfg.obsidian_subdir,
        rebuild_moc=rebuild_moc,
        preserve_user_edits=preserve_user_edits,
    )
    typer.echo(res.model_dump_json(indent=2))


@app.command("config")
def cmd_config(
    vault: Optional[str] = typer.Option(None, "--vault", help="设置默认 Obsidian Vault 路径"),
    vault_name: Optional[str] = typer.Option(None, "--vault-name", help="设置 Obsidian Vault 名称"),
    subdir: Optional[str] = typer.Option(None, "--subdir", help="设置 Obsidian 同步子目录"),
    storage_mode: Optional[Literal["obsidian_direct", "local_workspace"]] = typer.Option(
        None, "--storage-mode", help="存储模式：obsidian_direct / local_workspace"
    ),
    default_cli: Optional[str] = typer.Option(
        None, "--default-cli", help="默认终端 CLI 引擎（auto/claude/codex/agy/gemini/llm_api/manual）"
    ),
    auto_sync: Optional[bool] = typer.Option(None, "--auto-sync/--no-auto-sync", help="保存笔记时自动同步 Obsidian"),
    llm_base_url: Optional[str] = typer.Option(None, "--llm-base-url", help="可选：OpenAI 兼容 API Base URL"),
    llm_model: Optional[str] = typer.Option(None, "--llm-model", help="可选：Web 端流式对话模型名称"),
    ocr_mode: Optional[Literal["auto", "always", "off"]] = typer.Option(None, "--ocr-mode", help="默认 OCR 模式"),
) -> None:
    """查看或更新本地配置（持久化在 `.study-config.json`）。"""
    cfg = load_config()
    changed = False
    if vault is not None:
        cfg.obsidian_vault_path = vault
        changed = True
    if vault_name is not None:
        cfg.obsidian_vault_name = vault_name
        changed = True
    if subdir is not None:
        cfg.obsidian_subdir = subdir
        changed = True
    if storage_mode is not None:
        cfg.storage_mode = storage_mode
        changed = True
    if default_cli is not None:
        cfg.default_cli_agent = default_cli.strip() or "auto"
        changed = True
    if auto_sync is not None:
        cfg.auto_sync_obsidian = auto_sync
        changed = True
    if llm_base_url is not None:
        cfg.llm_base_url = llm_base_url
        changed = True
    if llm_model is not None:
        cfg.llm_model = llm_model
        changed = True
    if ocr_mode is not None:
        cfg.default_ocr_mode = ocr_mode
        changed = True

    if changed:
        save_config(cfg)
    typer.echo(json.dumps(public_config_view(cfg), ensure_ascii=False, indent=2))


@app.command("serve")
def cmd_serve(
    host: str = typer.Option("127.0.0.1", "--host", help="监听地址"),
    port: int = typer.Option(8000, "--port", "-p", help="监听端口"),
    reload: bool = typer.Option(False, "--reload", help="开发模式自动重载"),
) -> None:
    """启动本地 ChatGPT + Canvas 分屏复习工作台。"""
    import uvicorn

    console.print(f"[bold green]AI 复习笔记工作台启动中[/bold green] → http://{host}:{port}")
    reload_dirs = [str(Path(__file__).resolve().parent)] if reload else None
    uvicorn.run(
        "ai_learning.web.app:app",
        host=host,
        port=port,
        reload=reload,
        reload_dirs=reload_dirs,
        timeout_graceful_shutdown=2,
    )


def main() -> None:
    app()


if __name__ == "__main__":
    main()
