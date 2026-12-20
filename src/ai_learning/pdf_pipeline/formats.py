"""Central registry and validation helpers for all supported study material formats."""

from __future__ import annotations

import json
import zipfile
from io import BytesIO
from pathlib import Path

PDF_EXTENSIONS: frozenset[str] = frozenset({".pdf"})
PPTX_EXTENSIONS: frozenset[str] = frozenset({".pptx"})
MARKDOWN_EXTENSIONS: frozenset[str] = frozenset({".md", ".markdown"})
PLAIN_TEXT_EXTENSIONS: frozenset[str] = frozenset({".txt", ".rst", ".tex", ".csv"})
DOCX_EXTENSIONS: frozenset[str] = frozenset({".docx"})
NOTEBOOK_EXTENSIONS: frozenset[str] = frozenset({".ipynb"})
HTML_EXTENSIONS: frozenset[str] = frozenset({".html", ".htm"})
IMAGE_EXTENSIONS: frozenset[str] = frozenset({".png", ".jpg", ".jpeg", ".webp"})

DOCUMENT_EXTENSIONS: frozenset[str] = (
    MARKDOWN_EXTENSIONS
    | PLAIN_TEXT_EXTENSIONS
    | DOCX_EXTENSIONS
    | NOTEBOOK_EXTENSIONS
    | HTML_EXTENSIONS
)

SUPPORTED_SOURCE_EXTENSIONS: frozenset[str] = (
    PDF_EXTENSIONS | PPTX_EXTENSIONS | DOCUMENT_EXTENSIONS | IMAGE_EXTENSIONS
)

SUPPORTED_SOURCE_EXTENSIONS_TUPLE: tuple[str, ...] = (
    ".pdf",
    ".pptx",
    ".md",
    ".markdown",
    ".docx",
    ".txt",
    ".ipynb",
    ".html",
    ".htm",
    ".tex",
    ".rst",
    ".csv",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
)

MACOS_PICKER_EXTENSIONS: list[str] = [
    ext.lstrip(".") for ext in SUPPORTED_SOURCE_EXTENSIONS_TUPLE
]

SUPPORTED_FORMATS_LABEL = (
    "PDF、PPTX、Markdown (.md)、Word (.docx)、TXT、Notebook (.ipynb)、HTML、LaTeX (.tex)、CSV 及图片"
)


def is_supported_material_path(path: Path | str) -> bool:
    """Return True if `path` has a supported study material extension."""
    return Path(path).suffix.lower() in SUPPORTED_SOURCE_EXTENSIONS


def is_document_or_image_extension(ext: str) -> bool:
    """Return True for non-PDF, non-PPTX formats handled by `doc_extractor`."""
    low = (ext or "").lower()
    return low in DOCUMENT_EXTENSIONS or low in IMAGE_EXTENSIONS


def strip_known_extension(name: str) -> str:
    """Strip a supported source file extension from `name` if present."""
    p = Path(name)
    if p.suffix.lower() in SUPPORTED_SOURCE_EXTENSIONS:
        return p.stem
    return name


def decode_text_bytes(raw: bytes) -> str:
    """Decode UTF-8 / GB18030 text files cleanly without garbling Chinese characters."""
    for encoding in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def validate_material_bytes(filename: str | None, content: bytes) -> tuple[str, str]:
    """Validate uploaded material filename, extension, and file signature.

    Returns `(clean_filename, normalized_ext)` or raises `ValueError` with a user-facing message.
    """
    raw_name = Path((filename or "upload.pdf").replace("\\", "/")).name or "upload.pdf"
    ext = Path(raw_name).suffix.lower()
    if ext not in SUPPORTED_SOURCE_EXTENSIONS:
        raise ValueError(f"暂不支持格式 {ext or '(无后缀)'}，支持 {SUPPORTED_FORMATS_LABEL}")
    if not content:
        raise ValueError("上传的文件为空")

    if ext == ".pdf":
        if not content.lstrip().startswith(b"%PDF"):
            raise ValueError("文件内容不是有效的 PDF 文档")
    elif ext == ".pptx":
        if content[:4] not in (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"):
            raise ValueError("文件内容不是有效的 PPTX 课件文件")
    elif ext == ".docx":
        if content[:4] not in (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"):
            raise ValueError("文件内容不是有效的 Word (.docx) 文档")
        try:
            with zipfile.ZipFile(BytesIO(content)) as zf:
                if "word/document.xml" not in zf.namelist():
                    raise ValueError("文件内容缺少 word/document.xml，不是有效的 Word (.docx) 文档")
        except zipfile.BadZipFile as exc:
            raise ValueError("文件内容损坏，不是有效的 Word (.docx) 文档") from exc
    elif ext == ".ipynb":
        try:
            parsed = json.loads(decode_text_bytes(content))
            if not isinstance(parsed, dict) or not isinstance(parsed.get("cells"), list):
                raise ValueError("文件内容缺少 cells 数组，不是有效的 Jupyter Notebook (.ipynb)")
        except json.JSONDecodeError as exc:
            raise ValueError("文件内容不是有效的 JSON / Jupyter Notebook (.ipynb)") from exc
    elif ext in IMAGE_EXTENSIONS:
        try:
            from PIL import Image

            with Image.open(BytesIO(content)) as img:
                img.verify()
        except Exception as exc:
            raise ValueError(f"文件内容不是有效的图片 ({ext})") from exc
    else:
        # Text-based formats (.md, .txt, .html, .tex, .rst, .csv)
        if b"\x00" in content[:4096]:
            raise ValueError(f"文件包含二进制空字节，不是有效的文本文件 ({ext})")

    return raw_name, ext
