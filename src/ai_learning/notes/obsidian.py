"""Generate cascading Obsidian MOC pages and safely sync notes/assets to Obsidian vaults."""

from __future__ import annotations

import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from ai_learning.config import AppConfig
from ai_learning.notes.manager import (
    FRONTMATTER_RE,
    get_book_meta,
    get_source_kind,
    is_obsidian_direct_active,
    parse_frontmatter,
    resolve_book_notes_dir,
    sync_book_assets_to_notes,
)
from ai_learning.pdf_pipeline.extractor import (
    BookMetadata,
    create_symlink_or_copy,
    sanitize_filename,
)

WIKILINK_RE = re.compile(r"\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]")
H2_RE = re.compile(r"^##\s+(.+)$", re.MULTILINE)
MASTERY_LINE_RE = re.compile(r"^([ \t]*mastery[ \t]*:)[ \t]*.*$", re.MULTILINE)
USER_NOTES_MARKER_RE = re.compile(
    r"<!--\s*user-notes:start\s*-->(.*?)<!--\s*user-notes:end\s*-->",
    re.DOTALL | re.IGNORECASE,
)
USER_NOTES_HEADING_RE = re.compile(
    r"(^##[ \t]+个人批注与错题补充[ \t]*\r?\n?)(.*?)(?=^##[ \t]+|\Z)",
    re.MULTILINE | re.DOTALL,
)
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_CALLOUT_HEADER_RE = re.compile(
    r"^>\s*\[!(?:todo|note|tip|info)\][+-]?\s*(?:个人批注|个人批注区|批注区|错题补充)?\s*$",
    re.IGNORECASE,
)
_CHAPTER_PREFIX_RE = re.compile(r"^\d{2}-")
_PLACEHOLDER_PHRASES: tuple[str, ...] = (
    "再次同步时将自动保留此区块",
    "再次同步时会自动保留此区块",
    "再次同步时将自动保留",
    "同步时将自动保留此区块",
)

TEMPLATE_LABELS: dict[str, str] = {
    "stem_math": "数理推导类",
    "cs_engineering": "计算机与工程类",
    "concept_memory": "概念记忆类",
}


class ObsidianSyncResult(BaseModel):
    book_slug: str
    book_title: str
    subject: str = "未分类"
    course: str = ""
    template_profile: str = "stem_math"
    vault_path: str
    target_dir: str
    copied_notes: list[str] = Field(default_factory=list)
    preserved_notes: list[str] = Field(default_factory=list)
    copied_assets: list[str] = Field(default_factory=list)
    subject_moc_path: str = ""
    dashboard_path: str = ""
    shelf_index_path: str
    synced_at: str


def _yaml_quoted(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ").replace("\r", " ")
    return f'"{escaped}"'


def _format_yaml_scalar(value: str) -> str:
    clean = value.replace("\r", " ").replace("\n", " ").strip()
    if not clean or any(ch in clean for ch in (":", "#", '"', "'", "[", "]", "{", "}", "\t")):
        return _yaml_quoted(clean)
    return clean


def _update_frontmatter_mastery(markdown: str, mastery_value: str) -> str:
    """Safely update (or insert) the `mastery:` scalar in YAML frontmatter without corrupting YAML."""
    formatted = _format_yaml_scalar(mastery_value)
    match = FRONTMATTER_RE.match(markdown)
    if not match:
        return f"---\nmastery: {formatted}\n---\n\n{markdown.lstrip()}"

    raw_yaml = match.group(1)
    if MASTERY_LINE_RE.search(raw_yaml):
        new_yaml = MASTERY_LINE_RE.sub(
            lambda m: f"{m.group(1)} {formatted}",
            raw_yaml,
            count=1,
        )
    else:
        sep = "\n" if raw_yaml and not raw_yaml.endswith("\n") else ""
        new_yaml = f"{raw_yaml}{sep}mastery: {formatted}"

    rest = markdown[match.end() :]
    return f"---\n{new_yaml}\n---\n{rest}"


def _is_placeholder_only(text: str) -> bool:
    """Return True if a user-notes block is empty or only contains default template placeholder text."""
    cleaned = _HTML_COMMENT_RE.sub("", text)
    lines = [ln.strip() for ln in cleaned.splitlines() if ln.strip() and ln.strip() != ">"]
    if not lines:
        return True

    kept: list[str] = []
    idx = 0
    while idx < len(lines):
        line = lines[idx]
        if any(phrase in line for phrase in _PLACEHOLDER_PHRASES):
            idx += 1
            continue
        if (
            _CALLOUT_HEADER_RE.match(line)
            and idx + 1 < len(lines)
            and any(phrase in lines[idx + 1] for phrase in _PLACEHOLDER_PHRASES)
        ):
            idx += 2
            continue
        kept.append(line)
        idx += 1
    return len(kept) == 0


def _extract_existing_user_notes(existing_vault_md: str) -> str | None:
    """Extract user-authored handwritten notes from an existing Obsidian vault note."""
    marker_match = USER_NOTES_MARKER_RE.search(existing_vault_md)
    if marker_match:
        inner = marker_match.group(1).strip()
        if inner and not _is_placeholder_only(inner):
            return inner

    heading_match = USER_NOTES_HEADING_RE.search(existing_vault_md)
    if heading_match:
        section_body = heading_match.group(2)
        stripped_body = _HTML_COMMENT_RE.sub("", section_body).strip()
        if stripped_body and not _is_placeholder_only(stripped_body):
            return stripped_body

    return None


def merge_with_existing_vault_note(
    incoming_md: str,
    existing_vault_md: str,
) -> tuple[str, bool]:
    """Merge incoming AI-generated Markdown with user's existing Obsidian mastery & handwritten notes.

    Returns `(merged_markdown, did_preserve)`.
    """
    merged = incoming_md
    did_preserve = False

    existing_fm, _ = parse_frontmatter(existing_vault_md)
    incoming_fm, _ = parse_frontmatter(incoming_md)

    existing_mastery = str(existing_fm.get("mastery") or "").strip()
    incoming_mastery = str(incoming_fm.get("mastery") or "").strip()
    if existing_mastery and existing_mastery != "待复习" and existing_mastery != incoming_mastery:
        merged = _update_frontmatter_mastery(merged, existing_mastery)
        did_preserve = True

    user_notes = _extract_existing_user_notes(existing_vault_md)
    if user_notes is not None:
        wrapped = f"<!-- user-notes:start -->\n{user_notes}\n<!-- user-notes:end -->"
        if USER_NOTES_MARKER_RE.search(merged):
            merged = USER_NOTES_MARKER_RE.sub(lambda _m: wrapped, merged, count=1)
        elif USER_NOTES_HEADING_RE.search(merged):
            def _replace_section(match: re.Match[str]) -> str:
                heading = match.group(1).rstrip("\r\n")
                suffix = "\n\n" if match.end() < len(merged) else "\n"
                return f"{heading}\n\n{wrapped}{suffix}"

            merged = USER_NOTES_HEADING_RE.sub(_replace_section, merged, count=1)
        else:
            merged = f"{merged.rstrip()}\n\n## 个人批注与错题补充\n\n{wrapped}\n"
        did_preserve = True

    if did_preserve:
        merged = merged.rstrip() + "\n"
    return merged, did_preserve


def _extract_concepts(markdown: str, fm: dict[str, Any]) -> list[str]:
    concepts: list[str] = []
    fm_concepts = fm.get("concepts") or fm.get("key_concepts") or []
    if isinstance(fm_concepts, list):
        concepts.extend(str(c).strip() for c in fm_concepts if str(c).strip())
    for match in WIKILINK_RE.findall(markdown):
        target = match.strip()
        if (
            not target
            or target.startswith("assets/")
            or target.startswith("00-总览")
            or target.startswith("00-学习总览")
            or target.endswith("-MOC")
        ):
            continue
        if target not in concepts:
            concepts.append(target)
    return concepts[:12]


def _book_taxonomy_parts(subject: str, course: str) -> tuple[str, str, str, str]:
    """Return `(subject_name, subject_folder, course_name, course_folder)`."""
    subject_name = (subject or "").strip() or "未分类"
    subject_folder = sanitize_filename(subject_name, fallback="未分类")
    course_name = (course or "").strip()
    course_folder = sanitize_filename(course_name, fallback="") if course_name else ""
    return subject_name, subject_folder, course_name, course_folder


def _write_book_moc(meta: BookMetadata, book_notes_dir: Path) -> Path:
    """Write `00-总览-MOC.md` inside `book_notes_dir` for a multi-chapter textbook."""
    book_notes_dir.mkdir(parents=True, exist_ok=True)
    subject_name, subject_folder, course_name, course_folder = _book_taxonomy_parts(
        meta.subject, meta.course
    )
    nested_tag = (
        f"AI复习笔记/{subject_folder}/{course_folder}"
        if course_folder
        else f"AI复习笔记/{subject_folder}"
    )
    template_label = TEMPLATE_LABELS.get(meta.template_profile, meta.template_profile)

    now_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    completed_count = 0
    rows: list[str] = []
    all_concepts: list[tuple[str, str]] = []  # (concept, chapter_stem)

    for ch in meta.chapters:
        note_path = book_notes_dir / ch.note_filename
        note_stem = Path(ch.note_filename).stem
        if note_path.exists() and note_path.stat().st_size > 0:
            completed_count += 1
            raw = note_path.read_text(encoding="utf-8")
            fm, body = parse_frontmatter(raw)
            mastery = str(fm.get("mastery", "待复习"))
            headings = [
                h.strip()
                for h in H2_RE.findall(body)
                if h.strip() not in {"个人批注与错题补充", "导航与延伸", "引用资料"}
            ][:3]
            highlights = " / ".join(headings) if headings else "已生成笔记"
            for c in _extract_concepts(raw, fm):
                all_concepts.append((c, note_stem))
            status_badge = f"✅ {mastery}"
        else:
            status_badge = "⬜ 待生成"
            highlights = "_尚未生成_"

        ocr_mark = f" · OCR:{len(ch.scanned_pages)}页" if ch.scanned_pages else ""
        rows.append(
            f"| {ch.index:02d} | [[{note_stem}\\|{ch.title}]] | P{ch.start_page}–{ch.end_page}{ocr_mark} | {status_badge} | {highlights} |"
        )

    # Deduplicate concepts preserving order
    seen_concepts: set[str] = set()
    concept_lines: list[str] = []
    for concept, ch_stem in all_concepts:
        if concept not in seen_concepts:
            seen_concepts.add(concept)
            concept_lines.append(f"- [[{concept}]]（见 [[{ch_stem}]]）")

    breadcrumb = f"[[00-学习总览-Dashboard]] / [[00-{subject_folder}-MOC]]"
    if course_name:
        breadcrumb += f" / `{course_name}`"

    subject_line = f"> - **所属学科**：`{subject_name}`"
    if course_name:
        subject_line += f" · **细分专题**：`{course_name}`"
    subject_line += f" · **笔记模板**：`{template_label}`"

    lines = [
        "---",
        "type: moc",
        f"title: {_yaml_quoted(f'{meta.title} — 复习总览')}",
        f"book_title: {_yaml_quoted(meta.title)}",
        f"book_slug: {_yaml_quoted(meta.slug)}",
        f"subject: {_yaml_quoted(subject_name)}",
        f"course: {_yaml_quoted(course_name)}",
        f"template_profile: {meta.template_profile}",
        f"source_pdf: {_yaml_quoted(meta.file_name)}",
        f"pages: {meta.page_count}",
        f"chapters_completed: {completed_count}",
        f"chapters_total: {len(meta.chapters)}",
        f"updated: {now_date}",
        "tags:",
        "  - AI复习笔记",
        f"  - {nested_tag}",
        "  - MOC",
        "---",
        "",
        f"# {meta.title} — 复习总览 (MOC)",
        "",
        f"> 导航：{breadcrumb}",
        "",
        "> [!summary] 教材档案",
        subject_line,
        f"> - **源文件**：`{meta.file_name}`（共 **{meta.page_count}** 页）",
        f"> - **笔记进度**：**{completed_count} / {len(meta.chapters)}** 章已完成",
        f"> - **OCR 识别页**：{len(meta.ocr_pages)} 页 · **公式/图表密集页**：{len(meta.formula_heavy_pages)} 页",
        f"> - **最近更新**：{now_date}",
        "",
        "## 章节导航与复习进度",
        "",
        "| 序号 | 章节笔记 | 页码范围 | 掌握状态 | 核心要点 |",
        "| :---: | :--- | :---: | :---: | :--- |",
        *rows,
        "",
        "## 核心概念索引",
        "",
    ]

    if concept_lines:
        lines.extend(concept_lines[:40])
    else:
        lines.append("_生成章节笔记并添加 `[[核心概念]]` 双链或 frontmatter `concepts` 后，此处将自动汇总。_")

    lines.extend(
        [
            "",
            "> [!tip] 复习工作流建议",
            "> 1. 点击任意章节双链进入精读，优先展开各章末尾的 `> [!question]-` 折叠自测题做主动回忆。",
            "> 2. 复习完一章后，可在 Obsidian 中将 Frontmatter 的 `mastery` 改为 `已掌握` 或 `需二刷`，并在 `## 个人批注与错题补充` 区块记录手写心得；再次同步时会自动保留。",
            "> 3. 回到终端运行 `uv run study sync-obsidian " + meta.slug + "` 即可同步并刷新三级总览索引。",
            "",
        ]
    )

    moc_path = book_notes_dir / "00-总览-MOC.md"
    moc_path.write_text("\n".join(lines), encoding="utf-8")
    return moc_path


def build_moc(
    books_dir: Path,
    notes_dir: Path,
    slug: str,
    cfg: AppConfig | None = None,
) -> Path:
    """Build or refresh `00-总览-MOC.md` (or Subject MOC for slides/single_chapter in direct mode)."""
    meta = get_book_meta(books_dir, slug)
    book_notes_dir = resolve_book_notes_dir(books_dir, notes_dir, slug, cfg=cfg)
    book_notes_dir.mkdir(parents=True, exist_ok=True)
    sync_book_assets_to_notes(books_dir, notes_dir, slug, cfg=cfg)

    source_kind = get_source_kind(meta)
    if source_kind in ("slides", "single_chapter") and is_obsidian_direct_active(cfg):
        assert cfg is not None
        vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
        clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
        shelf_root = vault / clean_subdir if clean_subdir else vault
        subject_name, subject_folder, _course_name, _course_folder = _book_taxonomy_parts(
            meta.subject, meta.course
        )
        subject_dir = shelf_root / subject_folder
        subject_dir.mkdir(parents=True, exist_ok=True)
        subject_moc = _update_subject_moc(subject_dir, subject_name, subject_folder)
        _update_dashboard_moc(shelf_root)
        return subject_moc

    return _write_book_moc(meta, book_notes_dir)


def _clean_book_title_from_moc(moc_path: Path, fallback_slug: str) -> tuple[str, dict[str, Any]]:
    if not moc_path.exists():
        return fallback_slug, {}
    fm, _ = parse_frontmatter(moc_path.read_text(encoding="utf-8"))
    raw_title = str(fm.get("book_title") or fm.get("title") or "").strip()
    if raw_title.endswith(" — 复习总览"):
        raw_title = raw_title[: -len(" — 复习总览")].strip()
    return raw_title or fallback_slug, fm


def _parse_direct_note_entry(
    note_path: Path,
    rel_stem: str,
    course: str = "",
) -> dict[str, Any]:
    try:
        raw = note_path.read_text(encoding="utf-8")
        fm, _ = parse_frontmatter(raw)
    except OSError:
        fm = {}
    title = str(fm.get("title") or note_path.stem).strip() or note_path.stem
    source_kind = str(fm.get("source_kind") or "").strip()
    mastery = str(fm.get("mastery") or "").strip()
    resolved_course = course or str(fm.get("course") or "").strip()
    return {
        "filename": note_path.name,
        "stem": note_path.stem,
        "rel_stem": rel_stem,
        "title": title,
        "course": resolved_course,
        "source_kind": source_kind,
        "mastery": mastery,
    }


def _scan_subject_entries(subject_dir: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Scan both textbook folders (`<book>/`, `<course>/<book>/`) and direct notes (`<title>.md`, `<course>/<title>.md`)."""
    books: list[dict[str, Any]] = []
    direct_notes: list[dict[str, Any]] = []
    if not subject_dir.exists() or not subject_dir.is_dir():
        return books, direct_notes

    # 1) Direct single-chapter / slide notes sitting right inside `<subject>/`
    for md_file in sorted(subject_dir.glob("*.md")):
        if md_file.name.startswith("00-") or md_file.name.startswith("."):
            continue
        direct_notes.append(_parse_direct_note_entry(md_file, rel_stem=md_file.stem, course=""))

    # 2) Subdirectories: either `<book>/` or `<course>/` (holding `<book>/` and/or direct `.md` notes)
    for child in sorted(subject_dir.iterdir()):
        if not child.is_dir() or child.name.startswith(".") or child.name == "assets":
            continue

        direct_moc = child / "00-总览-MOC.md"
        child_md = [
            p
            for p in sorted(child.glob("*.md"))
            if not p.name.startswith("00-") and not p.name.startswith(".")
        ]

        # Explicit textbook folder (`<subject>/<book>/00-总览-MOC.md`)
        if direct_moc.exists():
            title, fm = _clean_book_title_from_moc(direct_moc, child.name)
            books.append(
                {
                    "slug": child.name,
                    "title": title,
                    "course": "",
                    "rel_dir": child.name,
                    "has_moc": True,
                    "note_count": len(child_md),
                    "chapters_total": int(fm.get("chapters_total") or len(child_md)),
                }
            )
            continue

        # Check 2-level `<course>/<book>/` subdirectories
        grandchild_books: list[dict[str, Any]] = []
        for grandchild in sorted(child.iterdir()):
            if not grandchild.is_dir() or grandchild.name.startswith(".") or grandchild.name == "assets":
                continue
            sub_moc = grandchild / "00-总览-MOC.md"
            sub_notes = [
                p
                for p in sorted(grandchild.glob("*.md"))
                if not p.name.startswith("00-") and not p.name.startswith(".")
            ]
            if sub_moc.exists() or sub_notes:
                title, fm = _clean_book_title_from_moc(sub_moc, grandchild.name)
                course_label = str(fm.get("course") or "").strip() or child.name
                grandchild_books.append(
                    {
                        "slug": grandchild.name,
                        "title": title,
                        "course": course_label,
                        "rel_dir": f"{child.name}/{grandchild.name}",
                        "has_moc": sub_moc.exists(),
                        "note_count": len(sub_notes),
                        "chapters_total": int(fm.get("chapters_total") or len(sub_notes)),
                    }
                )

        if grandchild_books:
            books.extend(grandchild_books)
            inferred_course = str(grandchild_books[0]["course"] or child.name)
            for md_file in child_md:
                direct_notes.append(
                    _parse_direct_note_entry(
                        md_file,
                        rel_stem=f"{child.name}/{md_file.stem}",
                        course=inferred_course,
                    )
                )
            continue

        # Subfolder with `.md` files only (no `00-总览-MOC.md` and no grandchild book folders)
        if child_md:
            is_course_direct_notes = False
            is_legacy_textbook = False
            for md_file in child_md:
                try:
                    fm, _ = parse_frontmatter(md_file.read_text(encoding="utf-8"))
                except OSError:
                    fm = {}
                fm_kind = str(fm.get("source_kind") or "").strip()
                fm_course = str(fm.get("course") or "").strip()
                fm_slug = str(fm.get("book_slug") or "").strip()
                if fm_kind in ("slides", "single_chapter") or (
                    fm_course and sanitize_filename(fm_course, fallback=fm_course) == child.name
                ):
                    is_course_direct_notes = True
                    break
                if (fm_slug and fm_slug == child.name) or _CHAPTER_PREFIX_RE.match(md_file.name):
                    is_legacy_textbook = True

            if is_course_direct_notes or not is_legacy_textbook:
                for md_file in child_md:
                    direct_notes.append(
                        _parse_direct_note_entry(
                            md_file,
                            rel_stem=f"{child.name}/{md_file.stem}",
                            course=child.name,
                        )
                    )
            else:
                books.append(
                    {
                        "slug": child.name,
                        "title": child.name,
                        "course": "",
                        "rel_dir": child.name,
                        "has_moc": False,
                        "note_count": len(child_md),
                        "chapters_total": len(child_md),
                    }
                )

    return books, direct_notes


def _scan_subject_books(subject_dir: Path) -> list[dict[str, Any]]:
    """Scan both 1-level `<book>/` and 2-level `<course>/<book>/` textbook folders inside a subject folder."""
    books, _ = _scan_subject_entries(subject_dir)
    return books


def _direct_note_kind_label(source_kind: str) -> str:
    if source_kind == "slides":
        return "课件 PPT"
    if source_kind == "single_chapter":
        return "单章讲义"
    return "单章笔记"


def _update_subject_moc(subject_dir: Path, subject_name: str, subject_folder: str) -> Path:
    """Generate `<shelf_root>/<subject_folder>/00-<subject_folder>-MOC.md`."""
    now_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    books, direct_notes = _scan_subject_entries(subject_dir)
    total_notes = sum(int(b["note_count"]) for b in books) + len(direct_notes)

    direct_books = [b for b in books if not b["course"]]
    direct_single_notes = [n for n in direct_notes if not n["course"]]

    course_book_groups: dict[str, list[dict[str, Any]]] = {}
    for b in books:
        if b["course"]:
            course_book_groups.setdefault(str(b["course"]), []).append(b)

    course_note_groups: dict[str, list[dict[str, Any]]] = {}
    for n in direct_notes:
        if n["course"]:
            course_note_groups.setdefault(str(n["course"]), []).append(n)

    all_courses = sorted(set(course_book_groups) | set(course_note_groups))

    def _format_book_item(book: dict[str, Any]) -> str:
        rel_dir = book["rel_dir"]
        title = book["title"]
        count = book["note_count"]
        if book["has_moc"]:
            return f"- [[{rel_dir}/00-总览-MOC|{title}]]（共 {count} 篇章节笔记）"
        return f"- **{title}**（共 {count} 篇章节笔记）"

    def _format_direct_note_item(note: dict[str, Any]) -> str:
        kind_label = _direct_note_kind_label(str(note.get("source_kind") or ""))
        mastery = str(note.get("mastery") or "").strip()
        meta_badge = f"{kind_label} · {mastery}" if mastery else kind_label
        return f"- [[{note['rel_stem']}|{note['title']}]]（{meta_badge}）"

    body_sections: list[str] = []
    if direct_single_notes:
        body_sections.append("## 课件与单章笔记")
        body_sections.append("")
        body_sections.extend(_format_direct_note_item(n) for n in direct_single_notes)
        body_sections.append("")

    if direct_books:
        body_sections.append("## 教材列表")
        body_sections.append("")
        body_sections.extend(_format_book_item(b) for b in direct_books)
        body_sections.append("")

    if all_courses:
        if not direct_books and not direct_single_notes:
            body_sections.append("## 细分专题与资料")
            body_sections.append("")
        for course_label in all_courses:
            body_sections.append(f"### {course_label}")
            body_sections.append("")
            for n in course_note_groups.get(course_label, []):
                body_sections.append(_format_direct_note_item(n))
            for b in course_book_groups.get(course_label, []):
                body_sections.append(_format_book_item(b))
            body_sections.append("")

    if not body_sections:
        body_sections = ["## 教材列表", "", "_暂无已同步教材或课件_", ""]

    summary_items_line = f"> - **已同步教材**：**{len(books)}** 本"
    if direct_notes:
        summary_items_line += f" · **课件/单章笔记**：**{len(direct_notes)}** 篇"

    lines = [
        "---",
        "type: subject-moc",
        f"title: {_yaml_quoted(f'{subject_name} — 学科总览')}",
        f"subject: {_yaml_quoted(subject_name)}",
        f"books_count: {len(books)}",
        f"single_notes_count: {len(direct_notes)}",
        f"notes_count: {total_notes}",
        f"updated: {now_date}",
        "tags:",
        "  - AI复习笔记",
        f"  - AI复习笔记/{subject_folder}",
        "  - 学科MOC",
        "---",
        "",
        f"# {subject_name} — 学科复习总览 (MOC)",
        "",
        "> 返回总览：[[00-学习总览-Dashboard]]",
        "",
        "> [!summary] 学科概览",
        summary_items_line,
        f"> - **章节复习笔记**：**{total_notes}** 篇",
        f"> - **最近更新**：{now_date}",
        "",
        *body_sections,
    ]

    moc_path = subject_dir / f"00-{subject_folder}-MOC.md"
    moc_path.write_text("\n".join(lines), encoding="utf-8")
    return moc_path


def _update_dashboard_moc(shelf_root: Path) -> Path:
    """Generate `<shelf_root>/00-学习总览-Dashboard.md` summarizing all subjects, textbooks, and slide notes."""
    now_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    subject_entries: list[dict[str, Any]] = []

    for child in sorted(shelf_root.iterdir()):
        if not child.is_dir() or child.name.startswith(".") or child.name == "assets":
            continue

        subject_moc = child / f"00-{child.name}-MOC.md"
        books, direct_notes = _scan_subject_entries(child)
        if not subject_moc.exists() and not books and not direct_notes:
            continue

        subject_label = child.name
        if subject_moc.exists():
            fm, _ = parse_frontmatter(subject_moc.read_text(encoding="utf-8"))
            subject_label = str(fm.get("subject") or "").strip() or child.name

        notes_count = sum(int(b["note_count"]) for b in books) + len(direct_notes)
        subject_entries.append(
            {
                "folder": child.name,
                "label": subject_label,
                "books": books,
                "direct_notes": direct_notes,
                "books_count": len(books),
                "single_notes_count": len(direct_notes),
                "notes_count": notes_count,
            }
        )

    total_books = sum(int(s["books_count"]) for s in subject_entries)
    total_single_notes = sum(int(s["single_notes_count"]) for s in subject_entries)
    total_notes = sum(int(s["notes_count"]) for s in subject_entries)

    table_rows: list[str] = []
    grouped_lines: list[str] = []

    for entry in subject_entries:
        folder = entry["folder"]
        label = entry["label"]
        moc_target = f"{folder}/00-{folder}-MOC"
        table_rows.append(
            f"| [[{moc_target}\\|{label}]] | {entry['books_count']} | {entry['notes_count']} |"
        )

        grouped_lines.append(f"### [[{moc_target}|{label}]]")
        grouped_lines.append("")
        has_any = False
        for n in entry["direct_notes"]:
            has_any = True
            course_prefix = f"[{n['course']}] " if n["course"] else ""
            kind_label = _direct_note_kind_label(str(n.get("source_kind") or ""))
            grouped_lines.append(
                f"- {course_prefix}[[{folder}/{n['rel_stem']}|{n['title']}]]（{kind_label}）"
            )
        for b in entry["books"]:
            has_any = True
            course_prefix = f"[{b['course']}] " if b["course"] else ""
            rel_moc = f"{folder}/{b['rel_dir']}/00-总览-MOC"
            if b["has_moc"]:
                grouped_lines.append(
                    f"- {course_prefix}[[{rel_moc}|{b['title']}]]（共 {b['note_count']} 篇章节笔记）"
                )
            else:
                grouped_lines.append(
                    f"- {course_prefix}**{b['title']}**（共 {b['note_count']} 篇章节笔记）"
                )
        if not has_any:
            grouped_lines.append("_暂无已同步教材或课件_")
        grouped_lines.append("")

    summary_counts = f"共涵盖 **{len(subject_entries)}** 个学科、**{total_books}** 本教材"
    if total_single_notes:
        summary_counts += f"、**{total_single_notes}** 篇单章/课件笔记"
    summary_counts += f"（总计 **{total_notes}** 篇复习笔记，最近更新：{now_date}）。"

    lines = [
        "---",
        "type: dashboard",
        'title: "AI 学习总览 Dashboard"',
        f"subjects_count: {len(subject_entries)}",
        f"books_count: {total_books}",
        f"single_notes_count: {total_single_notes}",
        f"notes_count: {total_notes}",
        f"updated: {now_date}",
        "tags:",
        "  - AI复习笔记",
        "  - 学习总览",
        "---",
        "",
        "# AI 学习总览 (Dashboard)",
        "",
        "> [!info] 自动维护的学科知识库总入口",
        f"> {summary_counts}",
        "> 每次写入或同步笔记时会自动刷新三级 MOC，并无损保留你在 Obsidian 中记录的 `mastery` 状态与 `## 个人批注与错题补充`。",
        "",
        "## 学科总览表",
        "",
        "| 学科 | 教材数 | 章节笔记数 |",
        "| :--- | :---: | :---: |",
        *(table_rows or ["| _暂无学科_ | 0 | 0 |"]),
        "",
        "## 各学科教材与课件导航",
        "",
        *(grouped_lines or ["_暂无已同步教材或课件_", ""]),
    ]

    dashboard_path = shelf_root / "00-学习总览-Dashboard.md"
    dashboard_path.write_text("\n".join(lines), encoding="utf-8")
    return dashboard_path


def ensure_obsidian_root_initialized(
    vault_path: Path,
    subdir: str = "AI复习笔记",
) -> Path:
    """Create `<vault>/<subdir>/` and initialize `00-学习总览-Dashboard.md` if missing without touching other files."""
    resolved_vault = vault_path.expanduser().resolve()
    if not resolved_vault.exists() or not resolved_vault.is_dir():
        raise FileNotFoundError(f"Obsidian vault directory does not exist: {resolved_vault}")

    clean_subdir = subdir.strip().strip("/\\")
    shelf_root = resolved_vault / clean_subdir if clean_subdir else resolved_vault
    shelf_root.mkdir(parents=True, exist_ok=True)

    dashboard_path = shelf_root / "00-学习总览-Dashboard.md"
    if not dashboard_path.exists():
        _update_dashboard_moc(shelf_root)
    return shelf_root


def create_subject_directory(
    vault_path: Path,
    subdir: str,
    subject_name: str,
) -> dict[str, Any]:
    """Create `<vault>/<subdir>/<safe_subject>/`, ensure its Subject MOC exists, and refresh Dashboard."""
    resolved_vault = vault_path.expanduser().resolve()
    if not resolved_vault.exists() or not resolved_vault.is_dir():
        raise FileNotFoundError(f"Obsidian vault directory does not exist: {resolved_vault}")

    raw_name = (subject_name or "").strip()
    if (
        not raw_name
        or raw_name in {".", "..", "__general__"}
        or raw_name.startswith(".")
        or raw_name.lower() == "assets"
    ):
        raise ValueError("学科名称无效，请输入有效的学科名称（如 数据库系统、操作系统、线性代数）。")

    safe_name = sanitize_filename(raw_name, fallback="")
    if (
        not safe_name
        or safe_name in {".", "..", "__general__"}
        or safe_name.startswith(".")
        or safe_name.lower() == "assets"
    ):
        raise ValueError("学科名称包含非法字符，请输入有效的学科名称。")

    clean_subdir = (subdir or "").strip().strip("/\\")
    shelf_root = resolved_vault / clean_subdir if clean_subdir else resolved_vault
    shelf_root.mkdir(parents=True, exist_ok=True)

    subject_dir = (shelf_root / safe_name).resolve()
    if not subject_dir.is_relative_to(shelf_root.resolve()):
        raise ValueError("无效的学科目录路径。")

    existed = subject_dir.exists()
    subject_dir.mkdir(parents=True, exist_ok=True)

    moc_path = subject_dir / f"00-{safe_name}-MOC.md"
    if not moc_path.exists() or moc_path.stat().st_size == 0:
        moc_path = _update_subject_moc(subject_dir, safe_name, safe_name)

    dashboard_path = _update_dashboard_moc(shelf_root)
    rel_dir = f"{clean_subdir}/{safe_name}" if clean_subdir else safe_name
    return {
        "name": safe_name,
        "rel_dir": rel_dir,
        "subject_dir": str(subject_dir),
        "moc_filename": moc_path.name,
        "moc_path": str(moc_path),
        "dashboard_path": str(dashboard_path),
        "created": not existed,
    }


def refresh_subject_mocs(
    vault_path: Path,
    subdir: str,
    subject_name: str,
    *,
    rebuild_subject_moc: bool = True,
) -> dict[str, str]:
    """Refresh Subject MOC and Dashboard inside an Obsidian vault for a concrete subject."""
    resolved_vault = vault_path.expanduser().resolve()
    if not resolved_vault.exists() or not resolved_vault.is_dir():
        return {}

    clean_subdir = (subdir or "").strip().strip("/\\")
    shelf_root = resolved_vault / clean_subdir if clean_subdir else resolved_vault
    shelf_root.mkdir(parents=True, exist_ok=True)

    raw_name = (subject_name or "").strip()
    if (
        not raw_name
        or raw_name in {".", "..", "__general__"}
        or "/" in raw_name
        or "\\" in raw_name
        or "\x00" in raw_name
        or raw_name.startswith(".")
        or raw_name.lower() == "assets"
    ):
        return {}

    shelf_resolved = shelf_root.resolve()
    direct_candidate = (shelf_resolved / raw_name).resolve()
    if direct_candidate.is_relative_to(shelf_resolved) and direct_candidate.is_dir():
        safe_name = raw_name
        subject_dir = direct_candidate
    else:
        safe_name = sanitize_filename(raw_name, fallback="")
        if (
            not safe_name
            or safe_name in {".", "..", "__general__"}
            or safe_name.startswith(".")
            or safe_name.lower() == "assets"
        ):
            return {}
        subject_dir = (shelf_resolved / safe_name).resolve()
        if not subject_dir.is_relative_to(shelf_resolved):
            return {}
    subject_dir.mkdir(parents=True, exist_ok=True)

    result: dict[str, str] = {}
    moc_path = subject_dir / f"00-{safe_name}-MOC.md"
    if rebuild_subject_moc or not moc_path.exists():
        moc_path = _update_subject_moc(subject_dir, safe_name, safe_name)
    result["subject_moc_path"] = str(moc_path)

    dashboard = _update_dashboard_moc(shelf_root)
    result["dashboard_path"] = str(dashboard)
    return result


def refresh_obsidian_mocs(
    books_dir: Path,
    notes_dir: Path,
    slug: str,
    cfg: AppConfig,
    rebuild_book_moc: bool = True,
) -> dict[str, str]:
    """Refresh Book MOC (for textbooks), Subject MOC, and Dashboard directly inside a connected Obsidian vault."""
    if not is_obsidian_direct_active(cfg):
        return {}

    meta = get_book_meta(books_dir, slug)
    vault = Path(cfg.obsidian_vault_path).expanduser().resolve()
    clean_subdir = cfg.obsidian_subdir.strip().strip("/\\")
    shelf_root = vault / clean_subdir if clean_subdir else vault
    subject_name, subject_folder, _course_name, _course_folder = _book_taxonomy_parts(
        meta.subject, meta.course
    )
    subject_dir = shelf_root / subject_folder
    subject_dir.mkdir(parents=True, exist_ok=True)

    result: dict[str, str] = {}
    if get_source_kind(meta) == "textbook" and rebuild_book_moc:
        book_notes_dir = resolve_book_notes_dir(books_dir, notes_dir, slug, cfg=cfg)
        moc_path = _write_book_moc(meta, book_notes_dir)
        result["book_moc_path"] = str(moc_path)

    subject_moc = _update_subject_moc(subject_dir, subject_name, subject_folder)
    dashboard = _update_dashboard_moc(shelf_root)
    result["subject_moc_path"] = str(subject_moc)
    result["dashboard_path"] = str(dashboard)
    return result


def sync_to_obsidian(
    books_dir: Path,
    notes_dir: Path,
    slug: str,
    vault_path: Path,
    subdir: str = "AI复习笔记",
    rebuild_moc: bool = True,
    preserve_user_edits: bool = True,
) -> ObsidianSyncResult:
    """Sync book/slide Markdown notes and extracted assets into a stratified Obsidian vault safely."""
    resolved_vault = vault_path.expanduser().resolve()
    if not resolved_vault.exists() or not resolved_vault.is_dir():
        raise FileNotFoundError(f"Obsidian vault directory does not exist: {resolved_vault}")

    meta = get_book_meta(books_dir, slug)
    source_kind = get_source_kind(meta)
    subject_name, subject_folder, course_name, course_folder = _book_taxonomy_parts(
        meta.subject, meta.course
    )

    clean_subdir = subdir.strip().strip("/\\")
    shelf_root = resolved_vault / clean_subdir if clean_subdir else resolved_vault
    subject_dir = shelf_root / subject_folder
    base_dir = subject_dir / course_folder if course_folder else subject_dir
    target_dir = base_dir if source_kind in ("slides", "single_chapter") else (base_dir / slug)
    target_assets_dir = target_dir / "assets"
    target_dir.mkdir(parents=True, exist_ok=True)

    source_notes_dir = notes_dir / slug
    same_dir = False
    if source_notes_dir.exists():
        try:
            same_dir = source_notes_dir.resolve() == target_dir.resolve()
        except OSError:
            same_dir = False

    has_local_notes = bool(
        source_notes_dir.exists()
        and not same_dir
        and any(p.name != "00-总览-MOC.md" for p in source_notes_dir.glob("*.md"))
    )

    if source_kind == "textbook" and rebuild_moc and has_local_notes:
        build_moc(books_dir, notes_dir, slug)

    copied_notes: list[str] = []
    preserved_notes: list[str] = []

    if source_notes_dir.exists() and not same_dir:
        for md_file in sorted(source_notes_dir.glob("*.md")):
            if source_kind in ("slides", "single_chapter") and md_file.name == "00-总览-MOC.md":
                continue
            dest_note = target_dir / md_file.name
            try:
                is_same_file = md_file.resolve() == dest_note.resolve()
            except OSError:
                is_same_file = False

            if is_same_file:
                copied_notes.append(md_file.name)
                continue

            if (
                preserve_user_edits
                and md_file.name != "00-总览-MOC.md"
                and dest_note.exists()
            ):
                incoming_md = md_file.read_text(encoding="utf-8")
                existing_md = dest_note.read_text(encoding="utf-8")
                merged_md, did_preserve = merge_with_existing_vault_note(incoming_md, existing_md)
                dest_note.write_text(merged_md, encoding="utf-8")
                if did_preserve:
                    preserved_notes.append(md_file.name)
            else:
                shutil.copy2(md_file, dest_note)
            copied_notes.append(md_file.name)

    # Ensure textbook MOC exists & reflects direct-mode or merged vault notes
    if source_kind == "textbook" and rebuild_moc:
        _write_book_moc(meta, target_dir)
        if "00-总览-MOC.md" not in copied_notes:
            copied_notes.append("00-总览-MOC.md")

    # When running in obsidian_direct mode (no separate local notes to copy), report existing target notes
    if not copied_notes:
        if source_kind == "textbook":
            copied_notes = sorted(p.name for p in target_dir.glob("*.md"))
        else:
            copied_notes = [
                ch.note_filename
                for ch in meta.chapters
                if (target_dir / ch.note_filename).exists()
            ]

    copied_assets: list[str] = []
    seen_assets: set[str] = set()
    for candidate_dir in (books_dir / slug / "assets", source_notes_dir / "assets"):
        if not candidate_dir.exists():
            continue
        target_assets_dir.mkdir(parents=True, exist_ok=True)
        for asset in sorted(candidate_dir.iterdir()):
            if asset.is_file() and asset.name not in seen_assets:
                dest_asset = target_assets_dir / asset.name
                create_symlink_or_copy(asset, dest_asset)
                seen_assets.add(asset.name)
                copied_assets.append(f"assets/{asset.name}")

    subject_moc = _update_subject_moc(subject_dir, subject_name, subject_folder)
    dashboard = _update_dashboard_moc(shelf_root)

    return ObsidianSyncResult(
        book_slug=slug,
        book_title=meta.title,
        subject=subject_name,
        course=course_name,
        template_profile=meta.template_profile,
        vault_path=str(resolved_vault),
        target_dir=str(target_dir),
        copied_notes=copied_notes,
        preserved_notes=preserved_notes,
        copied_assets=copied_assets,
        subject_moc_path=str(subject_moc),
        dashboard_path=str(dashboard),
        shelf_index_path=str(dashboard),
        synced_at=datetime.now(timezone.utc).isoformat(),
    )
