"""Universal document & image extractor for Markdown, Word (.docx), TXT, Notebook (.ipynb), HTML, LaTeX, CSV, and images."""

from __future__ import annotations

import base64
import csv
import hashlib
import io
import json
import re
import shutil
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Callable
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Literal

from PIL import Image

from ai_learning.config import AppConfig

from .extractor import (
    BookMetadata,
    ChapterContent,
    ChapterMeta,
    PageContent,
    SourceKind,
    TemplateProfile,
    _render_chapter_markdown,
    _resolve_document_title,
    create_symlink_or_copy,
    infer_template_profile,
    resolve_unique_note_filename,
    sanitize_filename,
    slugify_book_name,
)
from .formats import (
    DOCX_EXTENSIONS,
    HTML_EXTENSIONS,
    IMAGE_EXTENSIONS,
    MARKDOWN_EXTENSIONS,
    NOTEBOOK_EXTENSIONS,
    decode_text_bytes,
)
from .inspector import (
    ChapterProposal,
    PageInspection,
    PdfInspectionReport,
    SourceKindOption,
    count_math_symbols,
)
from .ocr import OcrEngine

_YAML_FRONTMATTER_RE = re.compile(r"\A---\s*\r?\n(.*?)\r?\n---\s*(?:\r?\n|$)", re.DOTALL)
_MD_H1_RE = re.compile(r"^#\s+(.+?)\s*$", re.MULTILINE)
_MD_HEADING_SPLIT_RE = re.compile(r"(?=^#{1,2}\s+\S)", re.MULTILINE)
_MD_STD_IMG_RE = re.compile(r"!\[([^\]]*)\]\(([^)\n]+)\)")
_MD_WIKI_IMG_RE = re.compile(r"!\[\[([^\]|\n]+)(?:\|[^\]]*)?\]\]")
_CHAPTER_HEADING_RE = re.compile(
    r"^#\s+(?:第\s*[0-9一二三四五六七八九十百]+[章讲节回篇]|Chapter\s+\d+|Part\s+\d+)",
    re.IGNORECASE,
)

_CHUNK_TARGET_CHARS = 2600
_CHUNK_MAX_CHARS = 4200


# ---------------------------------------------------------------------------
# HTML -> Markdown converter (stdlib only)
# ---------------------------------------------------------------------------


class _HtmlToMarkdownParser(HTMLParser):
    """Lightweight stdlib HTML-to-Markdown converter preserving headings, lists, code, and tables."""

    _SKIP_TAGS = frozenset({"script", "style", "noscript", "svg", "template"})

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title: str = ""
        self._skip_depth = 0
        self._in_title = False
        self._in_pre = False
        self._in_code = False
        self._in_table_cell = False
        self._table_rows: list[list[str]] = []
        self._cur_row: list[str] = []
        self._cur_cell: list[str] = []
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in self._SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        if t == "title":
            self._in_title = True
        elif t in ("h1", "h2", "h3", "h4", "h5", "h6"):
            level = int(t[1])
            self._parts.append(f"\n\n{'#' * level} ")
        elif t in ("p", "div", "section", "article", "blockquote"):
            self._parts.append("\n\n")
        elif t == "br":
            self._parts.append("\n")
        elif t == "hr":
            self._parts.append("\n\n---\n\n")
        elif t == "li":
            self._parts.append("\n- ")
        elif t == "pre":
            self._in_pre = True
            self._parts.append("\n\n```\n")
        elif t == "code" and not self._in_pre:
            self._in_code = True
            self._parts.append("`")
        elif t == "table":
            self._table_rows = []
        elif t == "tr":
            self._cur_row = []
        elif t in ("td", "th"):
            self._in_table_cell = True
            self._cur_cell = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self._SKIP_TAGS:
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth > 0:
            return
        if t == "title":
            self._in_title = False
        elif t == "pre":
            self._in_pre = False
            self._parts.append("\n```\n\n")
        elif t == "code" and not self._in_pre:
            self._in_code = False
            self._parts.append("`")
        elif t in ("td", "th"):
            self._in_table_cell = False
            cell_txt = " ".join("".join(self._cur_cell).split()).replace("|", "\\|")
            self._cur_row.append(cell_txt)
        elif t == "tr":
            if self._cur_row:
                self._table_rows.append(self._cur_row)
            self._cur_row = []
        elif t == "table":
            if self._table_rows:
                self._parts.append("\n\n" + _format_markdown_table(self._table_rows) + "\n\n")
            self._table_rows = []

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_title:
            self.title += data.strip()
            return
        if self._in_table_cell:
            self._cur_cell.append(data)
            return
        if self._in_pre:
            self._parts.append(data)
        else:
            collapsed = re.sub(r"[ \t\r\n]+", " ", data)
            if collapsed:
                self._parts.append(collapsed)

    def get_markdown(self) -> str:
        raw = "".join(self._parts)
        lines = [ln.rstrip() for ln in raw.splitlines()]
        cleaned = re.sub(r"\n{3,}", "\n\n", "\n".join(lines))
        return cleaned.strip()


def _format_markdown_table(rows: list[list[str]]) -> str:
    if not rows:
        return ""
    col_count = max(len(r) for r in rows)
    if col_count == 0:
        return ""
    norm = [r + [""] * (col_count - len(r)) for r in rows]
    header = "| " + " | ".join(norm[0]) + " |"
    sep = "| " + " | ".join(["---"] * col_count) + " |"
    body = ["| " + " | ".join(r) + " |" for r in norm[1:]]
    return "\n".join([header, sep, *body])


# ---------------------------------------------------------------------------
# Per-format Parsers
# ---------------------------------------------------------------------------


def _parse_markdown_frontmatter(text: str) -> tuple[dict[str, str], str]:
    match = _YAML_FRONTMATTER_RE.match(text)
    if not match:
        return {}, text
    meta: dict[str, str] = {}
    for line in match.group(1).splitlines():
        if ":" not in line or line.lstrip().startswith(("-", "#")):
            continue
        key, _, val = line.partition(":")
        clean_k = key.strip().lower()
        clean_v = val.strip().strip('"').strip("'")
        if clean_k and clean_v:
            meta[clean_k] = clean_v
    return meta, text[match.end() :]


def _parse_docx_file(path: Path) -> tuple[str, str, str, list[tuple[bytes, str]]]:
    """Parse `.docx` via stdlib zipfile + XML. Returns `(title, author, markdown_text, image_blobs)`."""
    w_ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    dc_ns = "{http://purl.org/dc/elements/1.1/}"

    title = ""
    author = ""
    blocks: list[str] = []
    image_blobs: list[tuple[bytes, str]] = []

    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        if "docProps/core.xml" in names:
            try:
                core_root = ET.fromstring(zf.read("docProps/core.xml"))
                t_el = core_root.find(f".//{dc_ns}title")
                a_el = core_root.find(f".//{dc_ns}creator")
                if t_el is not None and t_el.text:
                    title = t_el.text.strip()
                if a_el is not None and a_el.text:
                    author = a_el.text.strip()
            except ET.ParseError:
                pass

        if "word/document.xml" not in names:
            raise ValueError(f"DOCX missing word/document.xml: {path}")

        doc_root = ET.fromstring(zf.read("word/document.xml"))
        body = doc_root.find(f"{w_ns}body")
        if body is not None:
            for child in body:
                if child.tag == f"{w_ns}p":
                    p_text = _extract_docx_paragraph_text(child, w_ns).strip()
                    if not p_text:
                        continue
                    heading_level = _detect_docx_heading_level(child, w_ns)
                    if heading_level:
                        blocks.append(f"{'#' * heading_level} {p_text}")
                    elif child.find(f"{w_ns}pPr/{w_ns}numPr") is not None:
                        blocks.append(f"- {p_text}")
                    else:
                        blocks.append(p_text)
                elif child.tag == f"{w_ns}tbl":
                    rows: list[list[str]] = []
                    for tr in child.findall(f"{w_ns}tr"):
                        row_cells: list[str] = []
                        for tc in tr.findall(f"{w_ns}tc"):
                            cell_parts = [
                                _extract_docx_paragraph_text(p, w_ns).strip()
                                for p in tc.findall(f"{w_ns}p")
                            ]
                            cell_txt = " ".join(x for x in cell_parts if x).replace("|", "\\|")
                            row_cells.append(cell_txt)
                        if any(row_cells):
                            rows.append(row_cells)
                    if rows:
                        blocks.append(_format_markdown_table(rows))

        for name in sorted(names):
            if not name.startswith("word/media/"):
                continue
            ext = Path(name).suffix.lower().lstrip(".")
            if ext in ("png", "jpg", "jpeg", "webp", "gif"):
                try:
                    image_blobs.append((zf.read(name), "jpg" if ext == "jpeg" else ext))
                except Exception:
                    continue

    return title, author, "\n\n".join(blocks).strip(), image_blobs


def _extract_docx_paragraph_text(p_el: ET.Element, w_ns: str) -> str:
    parts: list[str] = []
    for elem in p_el.iter():
        if elem.tag == f"{w_ns}t" and elem.text:
            parts.append(elem.text)
        elif elem.tag == f"{w_ns}tab":
            parts.append("\t")
        elif elem.tag == f"{w_ns}br":
            parts.append("\n")
    return "".join(parts)


def _detect_docx_heading_level(p_el: ET.Element, w_ns: str) -> int:
    p_style = p_el.find(f"{w_ns}pPr/{w_ns}pStyle")
    if p_style is None:
        return 0
    val = (p_style.attrib.get(f"{w_ns}val") or "").strip().lower()
    if val in ("title", "subtitle"):
        return 1 if val == "title" else 2
    match = re.match(r"^(?:heading|标题)\s*([1-6])$", val)
    if match:
        return int(match.group(1))
    return 0


def _parse_ipynb_file(path: Path) -> tuple[str, str, list[tuple[bytes, str]]]:
    """Parse `.ipynb` notebook into clean Markdown + extracted PNG outputs."""
    data = json.loads(decode_text_bytes(path.read_bytes()))
    kernelspec = (data.get("metadata") or {}).get("kernelspec") or {}
    lang_info = (data.get("metadata") or {}).get("language_info") or {}
    lang = str(lang_info.get("name") or kernelspec.get("language") or "python").strip() or "python"

    blocks: list[str] = []
    image_blobs: list[tuple[bytes, str]] = []
    title = ""

    for idx, cell in enumerate(data.get("cells") or [], start=1):
        if not isinstance(cell, dict):
            continue
        cell_type = str(cell.get("cell_type") or "")
        src_raw = cell.get("source") or ""
        src = "".join(src_raw) if isinstance(src_raw, list) else str(src_raw)
        src = src.strip()
        if not src:
            continue

        if cell_type == "markdown":
            if not title:
                m = _MD_H1_RE.search(src)
                if m:
                    title = m.group(1).strip()
            blocks.append(src)
        elif cell_type == "code":
            chunk = f"```{lang}\n{src}\n```"
            text_outputs: list[str] = []
            for out in cell.get("outputs") or []:
                if not isinstance(out, dict):
                    continue
                if out.get("output_type") == "stream":
                    t = out.get("text") or ""
                    txt = "".join(t) if isinstance(t, list) else str(t)
                    if txt.strip():
                        text_outputs.append(txt.strip()[:800])
                elif isinstance(out.get("data"), dict):
                    out_data = out["data"]
                    if "image/png" in out_data:
                        b64 = out_data["image/png"]
                        b64_str = "".join(b64) if isinstance(b64, list) else str(b64)
                        try:
                            image_blobs.append((base64.b64decode(b64_str), "png"))
                        except Exception:
                            pass
                    if "text/plain" in out_data:
                        tp = out_data["text/plain"]
                        txt = "".join(tp) if isinstance(tp, list) else str(tp)
                        if txt.strip() and not txt.strip().startswith("<Figure"):
                            text_outputs.append(txt.strip()[:800])
            if text_outputs:
                chunk += "\n\n**输出：**\n```text\n" + "\n".join(text_outputs[:2]) + "\n```"
            blocks.append(chunk)
        else:
            blocks.append(src)

    return title, "\n\n".join(blocks).strip(), image_blobs


def _parse_csv_text(text: str) -> str:
    reader = csv.reader(io.StringIO(text))
    rows = [[cell.strip().replace("|", "\\|") for cell in row] for row in reader if any(c.strip() for c in row)]
    if not rows:
        return text.strip()
    header = rows[0]
    body_rows = rows[1:]
    if len(body_rows) <= 50:
        return _format_markdown_table([header, *body_rows])
    chunks: list[str] = []
    for start in range(0, len(body_rows), 50):
        part = body_rows[start : start + 50]
        chunks.append(f"## 第 {start + 1}–{start + len(part)} 行\n\n" + _format_markdown_table([header, *part]))
    return "\n\n".join(chunks)


def _parse_latex_text(text: str) -> tuple[str, str]:
    title_match = re.search(r"\\title\{([^}]+)\}", text)
    title = title_match.group(1).strip() if title_match else ""
    body = text
    begin_idx = body.find("\\begin{document}")
    if begin_idx >= 0:
        body = body[begin_idx + len("\\begin{document}") :]
    end_idx = body.find("\\end{document}")
    if end_idx >= 0:
        body = body[:end_idx]
    body = re.sub(r"\\chapter\*?\{([^}]+)\}", r"\n\n# \1\n\n", body)
    body = re.sub(r"\\section\*?\{([^}]+)\}", r"\n\n## \1\n\n", body)
    body = re.sub(r"\\subsection\*?\{([^}]+)\}", r"\n\n### \1\n\n", body)
    body = re.sub(r"\\maketitle\b", "", body)
    return title, re.sub(r"\n{3,}", "\n\n", body).strip()


def _parse_document_to_markdown(
    file_path: Path,
) -> tuple[str, str, str, list[tuple[bytes, str]], list[Path]]:
    """Convert any supported document (non-PDF, non-PPTX, non-image) into Markdown.

    Returns `(meta_title, author, markdown_body, embedded_image_blobs, linked_local_images)`.
    """
    ext = file_path.suffix.lower()
    if ext in DOCX_EXTENSIONS:
        title, author, body, blobs = _parse_docx_file(file_path)
        return title, author, body, blobs, []

    if ext in NOTEBOOK_EXTENSIONS:
        title, body, blobs = _parse_ipynb_file(file_path)
        return title, "", body, blobs, []

    raw_text = decode_text_bytes(file_path.read_bytes())

    if ext in MARKDOWN_EXTENSIONS:
        fm, body = _parse_markdown_frontmatter(raw_text)
        title = fm.get("title", "")
        author = fm.get("author", "")
        if not title:
            m = _MD_H1_RE.search(body)
            if m:
                title = m.group(1).strip()
        linked_imgs = _find_markdown_local_images(body, file_path.parent)
        return title, author, body.strip(), [], linked_imgs

    if ext in HTML_EXTENSIONS:
        parser = _HtmlToMarkdownParser()
        parser.feed(raw_text)
        return parser.title.strip(), "", parser.get_markdown(), [], []

    if ext == ".csv":
        return "", "", _parse_csv_text(raw_text), [], []

    if ext == ".tex":
        title, body = _parse_latex_text(raw_text)
        return title, "", body, [], []

    # .txt / .rst fallback
    return "", "", raw_text.strip(), [], []


def _find_markdown_local_images(markdown_text: str, base_dir: Path) -> list[Path]:
    found: list[Path] = []
    seen: set[Path] = set()
    candidates: list[str] = []
    for m in _MD_STD_IMG_RE.finditer(markdown_text):
        target = m.group(2).strip().strip("<>").split()[0]
        if target and not target.startswith(("http://", "https://", "data:")):
            candidates.append(target)
    for m in _MD_WIKI_IMG_RE.finditer(markdown_text):
        target = m.group(1).strip()
        if target:
            candidates.append(target)

    for rel in candidates:
        p = (base_dir / rel).expanduser()
        if not p.exists() and not rel.startswith("assets/"):
            alt = base_dir / "assets" / rel
            if alt.exists():
                p = alt
        try:
            resolved = p.resolve()
        except OSError:
            continue
        if (
            resolved.is_file()
            and resolved.suffix.lower() in IMAGE_EXTENSIONS
            and resolved not in seen
        ):
            seen.add(resolved)
            found.append(resolved)
    return found


def _split_markdown_into_pages(markdown_text: str) -> list[str]:
    """Split a Markdown document into logical, readable pages (respecting headings & code fences)."""
    clean = markdown_text.strip()
    if not clean:
        return ["（文档内容为空）"]
    if len(clean) <= _CHUNK_MAX_CHARS:
        return [clean]

    # Split at top-level/H2 headings outside fenced code blocks
    sections: list[str] = []
    cur_lines: list[str] = []
    in_fence = False
    for line in clean.splitlines():
        stripped = line.lstrip()
        if stripped.startswith(("```", "~~~")):
            in_fence = not in_fence
        elif (
            not in_fence
            and re.match(r"^#{1,2}\s+\S", stripped)
            and cur_lines
            and sum(len(x) + 1 for x in cur_lines) >= 600
        ):
            sections.append("\n".join(cur_lines).strip())
            cur_lines = []
        cur_lines.append(line)
    if cur_lines:
        sections.append("\n".join(cur_lines).strip())

    # Pack small adjacent sections or sub-split oversized flat sections
    pages: list[str] = []
    buf = ""
    for sec in sections:
        if not sec:
            continue
        if len(sec) > _CHUNK_MAX_CHARS:
            if buf:
                pages.append(buf.strip())
                buf = ""
            pages.extend(_split_long_block(sec))
        elif buf and len(buf) + len(sec) + 2 > _CHUNK_TARGET_CHARS:
            pages.append(buf.strip())
            buf = sec
        else:
            buf = f"{buf}\n\n{sec}" if buf else sec
    if buf:
        pages.append(buf.strip())
    return pages or [clean]


def _split_long_block(text: str) -> list[str]:
    paragraphs = re.split(r"\n{2,}", text)
    chunks: list[str] = []
    buf = ""
    for para in paragraphs:
        if buf and len(buf) + len(para) + 2 > _CHUNK_TARGET_CHARS:
            chunks.append(buf.strip())
            buf = para
        else:
            buf = f"{buf}\n\n{para}" if buf else para
    if buf:
        chunks.append(buf.strip())
    return chunks or [text]


def _save_extracted_figures(
    *,
    blobs: list[tuple[bytes, str]],
    linked_files: list[Path],
    prefix: str,
    book_dir: Path,
    seen_hashes: set[str],
) -> list[str]:
    assets_dir = book_dir / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    saved: list[str] = []
    fig_idx = 0

    for blob, ext in blobs:
        if len(blob) < 512:
            continue
        digest = hashlib.sha1(blob).hexdigest()
        if digest in seen_hashes:
            continue
        seen_hashes.add(digest)
        fig_idx += 1
        out_name = f"{prefix}_fig{fig_idx:02d}.{ext}"
        (assets_dir / out_name).write_bytes(blob)
        saved.append(f"assets/{out_name}")

    for img_path in linked_files:
        try:
            blob = img_path.read_bytes()
        except OSError:
            continue
        digest = hashlib.sha1(blob).hexdigest()
        if digest in seen_hashes:
            continue
        seen_hashes.add(digest)
        fig_idx += 1
        ext = img_path.suffix.lower().lstrip(".") or "png"
        out_name = f"{prefix}_fig{fig_idx:02d}.{ext}"
        (assets_dir / out_name).write_bytes(blob)
        saved.append(f"assets/{out_name}")

    return saved


# ---------------------------------------------------------------------------
# Public Inspect & Extract APIs
# ---------------------------------------------------------------------------


def extract_document_preview_text(file_path: Path, max_chars: int = 12000) -> str:
    """Fast preview text extraction for smart-merge topic matching."""
    resolved = file_path.expanduser().resolve()
    ext = resolved.suffix.lower()
    if ext in IMAGE_EXTENSIONS:
        return resolved.stem
    try:
        _title, _author, body, _blobs, _linked = _parse_document_to_markdown(resolved)
        return body[:max_chars]
    except Exception:
        return resolved.stem


def inspect_document(
    file_path: Path,
    source_kind: SourceKindOption = "auto",
) -> PdfInspectionReport:
    """Inspect a Markdown/Word/TXT/Notebook/HTML/LaTeX/CSV/Image file into `PdfInspectionReport`."""
    resolved = file_path.expanduser().resolve()
    if not resolved.exists():
        raise FileNotFoundError(f"Material file not found: {resolved}")

    ext = resolved.suffix.lower()
    resolved_kind: SourceKind = "single_chapter" if source_kind == "auto" else source_kind

    if ext in IMAGE_EXTENSIONS:
        title = resolved.stem
        pages = [
            PageInspection(
                page=1,
                text_chars=0,
                image_count=1,
                drawing_count=0,
                math_symbol_hits=0,
                likely_scanned=True,
                likely_formula_heavy=False,
            )
        ]
        return PdfInspectionReport(
            pdf_path=str(resolved),
            file_name=resolved.name,
            file_size_bytes=resolved.stat().st_size,
            page_count=1,
            title=title,
            author="",
            source_kind=resolved_kind,
            has_toc=False,
            toc=[],
            scanned_pages=[1],
            formula_heavy_pages=[],
            scanned_ratio=1.0,
            formula_ratio=0.0,
            recommended_ocr_mode="always",
            proposed_chapters=[
                ChapterProposal(
                    chapter_id="ch01",
                    index=1,
                    title=title,
                    start_page=1,
                    end_page=1,
                    source="single_chapter",
                )
            ],
            pages=pages,
        )

    meta_title, author, body, blobs, linked = _parse_document_to_markdown(resolved)
    resolved_title = meta_title.strip() or resolved.stem
    page_texts = _split_markdown_into_pages(body)

    pages: list[PageInspection] = []
    for idx, ptxt in enumerate(page_texts, start=1):
        math_hits = count_math_symbols(ptxt)
        pages.append(
            PageInspection(
                page=idx,
                text_chars=len(ptxt),
                image_count=(len(blobs) + len(linked)) if idx == 1 else 0,
                drawing_count=0,
                math_symbol_hits=math_hits,
                likely_scanned=False,
                likely_formula_heavy=math_hits >= 4,
            )
        )

    page_count = len(pages)
    formula_pages = [p.page for p in pages if p.likely_formula_heavy]
    formula_ratio = round(len(formula_pages) / page_count, 3) if page_count else 0.0

    proposals = [
        ChapterProposal(
            chapter_id="ch01",
            index=1,
            title=resolved_title,
            start_page=1,
            end_page=page_count,
            source="single_chapter" if resolved_kind != "slides" else "slides",
        )
    ]

    return PdfInspectionReport(
        pdf_path=str(resolved),
        file_name=resolved.name,
        file_size_bytes=resolved.stat().st_size,
        page_count=page_count,
        title=resolved_title,
        author=author,
        source_kind=resolved_kind,
        has_toc=False,
        toc=[],
        scanned_pages=[],
        formula_heavy_pages=formula_pages,
        scanned_ratio=0.0,
        formula_ratio=formula_ratio,
        recommended_ocr_mode="off",
        proposed_chapters=proposals,
        pages=pages,
    )


def extract_document(
    file_path: Path,
    books_dir: Path,
    notes_dir: Path | None = None,
    book_slug: str | None = None,
    book_title: str | None = None,
    subject: str = "未分类",
    course: str = "",
    template_profile: TemplateProfile | None = None,
    ocr_mode: Literal["auto", "always", "off"] = "auto",
    ocr_backend: Literal["auto", "rapidocr", "tesseract"] = "auto",
    render_pages: bool = True,
    render_dpi: int = 160,
    extract_images: bool = True,
    copy_source_file: bool = False,
    progress_cb: Callable[[int, int, str], None] | None = None,
    source_kind: SourceKindOption = "auto",
    link_source: bool = True,
    cfg: AppConfig | None = None,
) -> BookMetadata:
    """Parse Markdown, Word (.docx), TXT, Notebook (.ipynb), HTML, LaTeX, CSV, or image into a book."""
    resolved = file_path.expanduser().resolve()
    if not resolved.exists():
        raise FileNotFoundError(f"Material file not found: {resolved}")

    ext = resolved.suffix.lower()
    slug = slugify_book_name(book_slug or resolved.name)
    book_dir = books_dir / slug
    pages_dir = book_dir / "pages"
    assets_dir = book_dir / "assets"
    chapters_dir = book_dir / "chapters"
    for d in (book_dir, pages_dir, assets_dir, chapters_dir):
        d.mkdir(parents=True, exist_ok=True)

    stored_source_path = resolved
    source_is_symlink = False
    dest_file = book_dir / f"source{ext}"
    if copy_source_file:
        if dest_file.is_symlink():
            dest_file.unlink()
        if resolved != dest_file:
            shutil.copy2(resolved, dest_file)
        stored_source_path = dest_file
        source_is_symlink = False
    elif link_source:
        source_is_symlink = create_symlink_or_copy(resolved, dest_file)
        stored_source_path = resolved if source_is_symlink else dest_file

    resolved_subject = (subject or "").strip() or "未分类"
    resolved_course = (course or "").strip()
    resolved_kind: SourceKind = "single_chapter" if source_kind == "auto" else source_kind

    page_contents: list[PageContent] = []
    ocr_pages: list[int] = []
    formula_pages: list[int] = []
    author = ""

    if ext in IMAGE_EXTENSIONS:
        resolved_title = _resolve_document_title(
            explicit_title=book_title,
            metadata_title="",
            file_path=resolved,
            source_kind=resolved_kind,
        )
        if progress_cb:
            progress_cb(1, 1, "处理图片并执行离线 OCR")
        page_img_path = pages_dir / "page_0001.png"
        with Image.open(resolved) as img:
            img.convert("RGB").save(page_img_path, format="PNG")
        page_img_rel = "pages/page_0001.png"

        ocr_text = ""
        ocr_used = "none"
        ocr_conf = 0.0
        if ocr_mode != "off":
            ocr_engine = OcrEngine(backend=ocr_backend)
            ocr_res = ocr_engine.recognize_file(page_img_path)
            ocr_text = ocr_res.text.strip()
            ocr_used = ocr_res.engine
            ocr_conf = ocr_res.avg_confidence
            ocr_pages.append(1)

        page_contents.append(
            PageContent(
                page=1,
                text="",
                ocr_text=ocr_text,
                ocr_engine=ocr_used,
                ocr_confidence=ocr_conf,
                is_scanned=True,
                has_formulas=count_math_symbols(ocr_text) >= 4,
                page_image=page_img_rel,
                figures=[],
            )
        )
        if page_contents[0].has_formulas:
            formula_pages.append(1)
    else:
        if progress_cb:
            progress_cb(1, 2, f"解析 {resolved.name}")
        meta_title, author, body, blobs, linked = _parse_document_to_markdown(resolved)
        resolved_title = (book_title or "").strip() or meta_title.strip() or resolved.stem
        page_texts = _split_markdown_into_pages(body)
        seen_hashes: set[str] = set()
        saved_figures: list[str] = []
        if extract_images and (blobs or linked):
            saved_figures = _save_extracted_figures(
                blobs=blobs,
                linked_files=linked,
                prefix=f"{slug}_p001",
                book_dir=book_dir,
                seen_hashes=seen_hashes,
            )

        total = len(page_texts)
        for idx, ptxt in enumerate(page_texts, start=1):
            if progress_cb:
                progress_cb(idx, total, f"切分第 {idx}/{total} 节内容")
            has_f = count_math_symbols(ptxt) >= 4
            if has_f:
                formula_pages.append(idx)
            page_contents.append(
                PageContent(
                    page=idx,
                    text=ptxt,
                    ocr_text="",
                    ocr_engine="none",
                    ocr_confidence=0.0,
                    is_scanned=False,
                    has_formulas=has_f,
                    page_image=None,
                    figures=saved_figures if idx == 1 else [],
                )
            )

    page_count = len(page_contents)
    ch_figures = [fig for p in page_contents for fig in p.figures]
    ch_page_images = [p.page_image for p in page_contents if p.page_image]
    ch_scanned = [p.page for p in page_contents if p.is_scanned]
    ch_formulas = [p.page for p in page_contents if p.has_formulas]
    total_chars = sum(len(p.combined_text) for p in page_contents)

    base_note_filename = f"{sanitize_filename(resolved_title)}.md"
    note_filename = (
        resolve_unique_note_filename(
            books_dir=books_dir,
            subject=resolved_subject,
            course=resolved_course,
            slug=slug,
            desired_filename=base_note_filename,
        )
        if resolved_kind in ("slides", "single_chapter")
        else base_note_filename
    )

    ch_meta = ChapterMeta(
        chapter_id="ch01",
        index=1,
        title=resolved_title,
        start_page=1,
        end_page=page_count,
        note_filename=note_filename,
        source="single_chapter" if resolved_kind != "slides" else "slides",
        scanned_pages=ch_scanned,
        formula_heavy_pages=ch_formulas,
        figures=ch_figures,
        page_images=ch_page_images,
        char_count=total_chars,
    )

    ch_content = ChapterContent(book_slug=slug, chapter=ch_meta, pages=page_contents)
    (chapters_dir / "ch01.json").write_text(ch_content.model_dump_json(indent=2), encoding="utf-8")
    (chapters_dir / "ch01.md").write_text(
        _render_chapter_markdown(resolved_title, ch_meta, page_contents, source_kind=resolved_kind),
        encoding="utf-8",
    )

    now = datetime.now(timezone.utc).isoformat()
    meta_path = book_dir / "meta.json"
    created_at = now
    if meta_path.exists():
        try:
            old = json.loads(meta_path.read_text(encoding="utf-8"))
            created_at = old.get("created_at", now)
        except Exception:
            pass

    resolved_template: TemplateProfile = (
        template_profile
        if template_profile is not None
        else infer_template_profile(resolved_subject, resolved_course, resolved_title)
    )

    book_meta = BookMetadata(
        slug=slug,
        title=resolved_title,
        author=author,
        subject=resolved_subject,
        course=resolved_course,
        template_profile=resolved_template,
        source_kind=resolved_kind,
        source_pdf=str(stored_source_path),
        source_is_symlink=source_is_symlink,
        file_name=resolved.name,
        page_count=page_count,
        ocr_mode=ocr_mode,
        ocr_pages=ocr_pages,
        formula_heavy_pages=formula_pages,
        has_toc=False,
        created_at=created_at,
        updated_at=now,
        chapters=[ch_meta],
    )
    meta_path.write_text(book_meta.model_dump_json(indent=2), encoding="utf-8")
    return book_meta


def extract_supplement_document(
    *,
    resolved_file: Path,
    book_dir: Path,
    sup_pages_dir: Path,
    slug: str,
    sup_id: str,
    title: str | None,
    ocr_mode: Literal["auto", "always", "off"],
    ocr_engine: OcrEngine,
    extract_images: bool,
    progress_cb: Callable[[int, int, str], None] | None,
) -> tuple[str, SourceKind, list[PageContent], list[int], list[int]]:
    """Extract any supported document or image as a supplement (`sup01`, `sup02`, ...)."""
    ext = resolved_file.suffix.lower()
    page_contents: list[PageContent] = []
    ocr_pages: list[int] = []
    formula_pages: list[int] = []

    if ext in IMAGE_EXTENSIONS:
        resolved_title = (title or "").strip() or resolved_file.stem
        if progress_cb:
            progress_cb(1, 1, "处理补充图片并执行离线 OCR")
        img_out = sup_pages_dir / "page_0001.png"
        with Image.open(resolved_file) as img:
            img.convert("RGB").save(img_out, format="PNG")
        page_img_rel = f"supplements/{sup_id}/pages/page_0001.png"
        ocr_text = ""
        ocr_used = "none"
        ocr_conf = 0.0
        if ocr_mode != "off":
            ocr_res = ocr_engine.recognize_file(img_out)
            ocr_text = ocr_res.text.strip()
            ocr_used = ocr_res.engine
            ocr_conf = ocr_res.avg_confidence
            ocr_pages.append(1)
        has_f = count_math_symbols(ocr_text) >= 4
        if has_f:
            formula_pages.append(1)
        page_contents.append(
            PageContent(
                page=1,
                text="",
                ocr_text=ocr_text,
                ocr_engine=ocr_used,
                ocr_confidence=ocr_conf,
                is_scanned=True,
                has_formulas=has_f,
                page_image=page_img_rel,
                figures=[],
            )
        )
        return resolved_title, "single_chapter", page_contents, ocr_pages, formula_pages

    meta_title, _author, body, blobs, linked = _parse_document_to_markdown(resolved_file)
    resolved_title = (title or "").strip() or meta_title.strip() or resolved_file.stem
    page_texts = _split_markdown_into_pages(body)
    seen_hashes: set[str] = set()
    saved_figures: list[str] = []
    if extract_images and (blobs or linked):
        saved_figures = _save_extracted_figures(
            blobs=blobs,
            linked_files=linked,
            prefix=f"{slug}_{sup_id}_p001",
            book_dir=book_dir,
            seen_hashes=seen_hashes,
        )

    total = len(page_texts)
    for idx, ptxt in enumerate(page_texts, start=1):
        if progress_cb:
            progress_cb(idx, total, f"提取补充资料第 {idx}/{total} 节")
        has_f = count_math_symbols(ptxt) >= 4
        if has_f:
            formula_pages.append(idx)
        page_contents.append(
            PageContent(
                page=idx,
                text=ptxt,
                ocr_text="",
                ocr_engine="none",
                ocr_confidence=0.0,
                is_scanned=False,
                has_formulas=has_f,
                page_image=None,
                figures=saved_figures if idx == 1 else [],
            )
        )

    return resolved_title, "single_chapter", page_contents, ocr_pages, formula_pages
