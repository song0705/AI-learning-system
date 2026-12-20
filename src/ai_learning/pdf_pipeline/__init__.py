"""Adaptive PDF and PPTX inspection, OCR, chapter splitting, supplement appending, and figure extraction pipeline."""

from .append import append_material_to_book
from .doc_extractor import extract_document, inspect_document
from .formats import (
    MACOS_PICKER_EXTENSIONS,
    SUPPORTED_FORMATS_LABEL,
    SUPPORTED_SOURCE_EXTENSIONS,
    SUPPORTED_SOURCE_EXTENSIONS_TUPLE,
    is_supported_material_path,
    validate_material_bytes,
)
from .extractor import (
    BookMetadata,
    ChapterContent,
    ChapterMeta,
    PageContent,
    SupplementSource,
    TemplateProfile,
    extract_book,
    extract_material,
    infer_template_profile,
    resolve_unique_note_filename,
    sanitize_filename,
    slugify_book_name,
)
from .inspector import (
    PdfInspectionReport,
    SourceKind,
    SourceKindOption,
    detect_pdf_source_kind,
    inspect_material,
    inspect_pdf,
    propose_chapters,
)
from .matcher import MatchDecision, find_merge_target
from .merge_ops import merge_books_into_target, split_supplement_to_book
from .ocr import OcrEngine, OcrResult
from .pptx_extractor import extract_pptx, inspect_pptx

__all__ = [
    "BookMetadata",
    "ChapterContent",
    "ChapterMeta",
    "MatchDecision",
    "OcrEngine",
    "OcrResult",
    "PageContent",
    "PdfInspectionReport",
    "SourceKind",
    "SourceKindOption",
    "SupplementSource",
    "TemplateProfile",
    "append_material_to_book",
    "detect_pdf_source_kind",
    "extract_book",
    "extract_material",
    "extract_pptx",
    "find_merge_target",
    "infer_template_profile",
    "inspect_material",
    "inspect_pdf",
    "inspect_pptx",
    "merge_books_into_target",
    "propose_chapters",
    "resolve_unique_note_filename",
    "sanitize_filename",
    "slugify_book_name",
    "split_supplement_to_book",
]
