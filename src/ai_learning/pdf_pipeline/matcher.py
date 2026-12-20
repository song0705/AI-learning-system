"""Smart same-subject auto-merge matcher for incoming PDF and PPTX study materials."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path

import pymupdf as fitz  # PyMuPDF
from pptx import Presentation
from pydantic import BaseModel

from ai_learning.config import AppConfig
from ai_learning.pdf_pipeline.extractor import BookMetadata, ChapterMeta, sanitize_filename

MERGE_SCORE_THRESHOLD = 0.55
UNCATEGORIZED_TITLE_THRESHOLD = 0.78
MAX_PREVIEW_PAGES = 3
MAX_CANDIDATE_DUMP_CHARS = 4500


class MatchDecision(BaseModel):
    """Decision returned by the smart same-subject auto-merge matcher."""

    should_merge: bool
    target_slug: str = ""
    target_chapter_id: str = "ch01"
    matched_title: str = ""
    score: float = 0.0
    reason: str = ""


# ---------------------------------------------------------------------------
# Chapter / Lecture Number Extraction
# ---------------------------------------------------------------------------

_CN_DIGITS: dict[str, int] = {
    "零": 0,
    "〇": 0,
    "一": 1,
    "二": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
}

_CHAPTER_CN_RE = re.compile(r"第\s*([一二三四五六七八九十百零〇两0-9]+)\s*[章节讲回单元篇课]")
_CHAPTER_EN_FULL_RE = re.compile(r"(?<![a-z0-9])chapter[\s._-]*0*(\d{1,3})(?![a-z0-9])", re.IGNORECASE)
_CHAPTER_EN_SHORT_RE = re.compile(r"(?<![a-z0-9])ch\.?[\s._-]*0*(\d{1,3})(?![a-z0-9])", re.IGNORECASE)
_LECTURE_EN_RE = re.compile(r"(?<![a-z0-9])lec(?:ture)?\.?[\s._-]*0*(\d{1,3})(?![a-z0-9])", re.IGNORECASE)
_LEADING_NUM_RE = re.compile(r"^\s*0*(\d{1,2})\s*[-_.、\s]+")
_YEAR_PREFIX_RE = re.compile(r"^\s*(?:19|20)\d{2}(?:[-_.\s]|年)")

_CHAPTER_STRIP_PATTERNS: tuple[re.Pattern[str], ...] = (
    _CHAPTER_CN_RE,
    _CHAPTER_EN_FULL_RE,
    _CHAPTER_EN_SHORT_RE,
    _LECTURE_EN_RE,
    _LEADING_NUM_RE,
)


def _parse_cn_or_int(raw: str) -> int | None:
    text = (raw or "").strip()
    if not text:
        return None
    if text.isdigit():
        val = int(text)
        return val if 0 <= val <= 999 else None

    total = 0
    current = 0
    for ch in text:
        if ch in _CN_DIGITS:
            current = _CN_DIGITS[ch]
        elif ch == "十":
            total += (current if current > 0 else 1) * 10
            current = 0
        elif ch == "百":
            total += (current if current > 0 else 1) * 100
            current = 0
        else:
            return None
    total += current
    return total if total > 0 else None


def _extract_chapter_number(text: str, *, allow_leading_num: bool = True) -> int | None:
    """Extract an explicit chapter/lecture index from a title or filename."""
    clean = (text or "").strip()
    if not clean:
        return None

    for pat in (_CHAPTER_CN_RE, _CHAPTER_EN_FULL_RE, _CHAPTER_EN_SHORT_RE, _LECTURE_EN_RE):
        match = pat.search(clean)
        if match:
            val = _parse_cn_or_int(match.group(1))
            if val is not None and val > 0:
                return val

    if allow_leading_num and not _YEAR_PREFIX_RE.match(clean):
        lead = _LEADING_NUM_RE.match(clean)
        if lead:
            val = int(lead.group(1))
            if 1 <= val <= 99:
                return val

    return None


# ---------------------------------------------------------------------------
# Noise Stripping, Supplement Detection & Tokenization
# ---------------------------------------------------------------------------

_CN_NOISE_WORDS: tuple[str, ...] = (
    "历年真题",
    "习题课",
    "划重点",
    "考前冲刺",
    "期末复习",
    "期末冲刺",
    "考研强化",
    "复习提纲",
    "补充讲义",
    "补充资料",
    "课后习题",
    "参考答案",
    "练习题",
    "习题",
    "补充",
    "练习",
    "作业",
    "真题",
    "考前",
    "重点",
    "讲评",
    "复习",
    "总结",
    "讲义",
    "课件",
    "笔记",
    "提纲",
    "答疑",
    "详解",
    "解析",
    "答案",
    "精讲",
    "汇总",
    "整理",
    "冲刺",
)

_EN_NOISE_WORDS: tuple[str, ...] = (
    "supplementary",
    "supplement",
    "exercises",
    "exercise",
    "solutions",
    "solution",
    "homework",
    "assignment",
    "recitation",
    "tutorial",
    "practice",
    "handout",
    "summary",
    "midterm",
    "lecture",
    "review",
    "slides",
    "slide",
    "notes",
    "note",
    "final",
    "draft",
    "pptx",
    "ppt",
    "pdf",
    "exam",
    "ans",
    "hw",
    "v1",
    "v2",
    "v3",
)

_EN_NOISE_RE = re.compile(
    r"(?<![a-z0-9])(?:" + "|".join(_EN_NOISE_WORDS) + r")(?![a-z0-9])",
    re.IGNORECASE,
)

_CN_SUPPLEMENT_INDICATORS: tuple[str, ...] = (
    "习题课",
    "习题",
    "补充",
    "练习",
    "作业",
    "真题",
    "讲评",
    "划重点",
    "重点",
    "考前",
    "提纲",
    "答疑",
    "错题",
    "复习",
    "总结",
    "解析",
    "答案",
)

_EN_SUPPLEMENT_RE = re.compile(
    r"(?<![a-z0-9])(?:review|exercises?|supplement(?:ary)?|solutions?|homework|hw|practice|tutorial|recitation|quiz|exam|midterm|ans)(?![a-z0-9])",
    re.IGNORECASE,
)

_CJK_RE = re.compile(r"[\u4e00-\u9fff]+")
_ASCII_TECH_RE = re.compile(r"(?<![a-z0-9])[a-z0-9]*[a-z][a-z0-9_+-]*(?![a-z0-9])", re.IGNORECASE)
_SEPARATORS_RE = re.compile(r"[\s\-_./\\()（）\[\]【】《》<>:：;；,，、—–·|!！?？~`\"']+")
_HEADING_LINE_RE = re.compile(r"^\s*#{1,4}\s+(.+?)\s*$", re.MULTILINE)
_EXT_RE = re.compile(r"\.(?:pdf|pptx|md)$", re.IGNORECASE)

_CN_STOP_BIGRAMS: frozenset[str] = frozenset(
    {
        "的是",
        "可以",
        "一个",
        "我们",
        "进行",
        "通过",
        "如果",
        "主要",
        "基本",
        "问题",
        "方法",
        "定义",
        "例题",
        "分析",
        "以下",
        "如下",
        "其中",
        "以及",
        "或者",
        "不同",
        "之间",
        "具有",
        "包括",
        "称为",
        "表示",
        "需要",
        "使用",
        "因此",
        "所以",
        "但是",
        "然后",
        "这个",
        "那个",
        "这种",
        "一种",
        "相关",
        "内容",
        "总结",
        "复习",
        "补充",
        "重点",
        "考点",
        "本章",
        "本节",
        "课件",
        "讲义",
        "习题",
        "参考",
        "注意",
        "常见",
        "一般",
        "情况",
        "过程",
        "部分",
        "例如",
    }
)

_EN_STOP_WORDS: frozenset[str] = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "from",
        "that",
        "this",
        "are",
        "was",
        "were",
        "have",
        "has",
        "not",
        "but",
        "can",
        "into",
        "out",
        "all",
        "one",
        "two",
        "use",
        "using",
        "page",
        "pages",
        "slide",
        "slides",
        "chapter",
        "section",
        "part",
        "table",
        "figure",
        "example",
        "notes",
        "note",
        "handout",
        "review",
        "summary",
        "exercise",
        "exercises",
        "solution",
        "solutions",
        "supplement",
        "pdf",
        "ppt",
        "pptx",
        "http",
        "https",
        "www",
        "com",
        "org",
        "true",
        "false",
        "none",
        "null",
        "auto",
        "test",
        "suite",
    }
)


def _normalize_taxonomy(value: str, *, default: str = "") -> str:
    clean = (value or "").strip()
    if not clean:
        return default
    return re.sub(r"\s+", "", clean).casefold()


def _has_supplement_intent(texts: list[str]) -> bool:
    for text in texts:
        if not text:
            continue
        if any(ind in text for ind in _CN_SUPPLEMENT_INDICATORS):
            return True
        if _EN_SUPPLEMENT_RE.search(text):
            return True
    return False


def _normalize_core_topic(text: str) -> str:
    """Strip chapter prefixes, supplement/material noise words, and punctuation."""
    s = _EXT_RE.sub("", (text or "").strip())
    if not s:
        return ""
    for pat in _CHAPTER_STRIP_PATTERNS:
        s = pat.sub(" ", s)
    for word in _CN_NOISE_WORDS:
        s = s.replace(word, " ")
    s = _EN_NOISE_RE.sub(" ", s)
    # Remove isolated connecting particles when surrounded by whitespace/separators
    s = _SEPARATORS_RE.sub(" ", s).strip()
    s = re.sub(r"\s+", "", s).lower()
    return s


def _extract_topic_tokens(core_topic: str) -> set[str]:
    """Extract Chinese bigrams and technical ASCII tokens from a normalized topic string."""
    tokens: set[str] = set()
    if not core_topic:
        return tokens
    for seg in _CJK_RE.findall(core_topic):
        if len(seg) == 1:
            tokens.add(seg)
        else:
            for i in range(len(seg) - 1):
                tokens.add(seg[i : i + 2])
    for tok in _ASCII_TECH_RE.findall(core_topic):
        low = tok.lower()
        if len(low) >= 2 and low not in _EN_STOP_WORDS:
            tokens.add(low)
    return tokens


def _topic_similarity(a_raw: str, b_raw: str) -> float:
    """Compute core topic similarity (Chinese bigram Jaccard + SequenceMatcher)."""
    a = _normalize_core_topic(a_raw)
    b = _normalize_core_topic(b_raw)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0

    toks_a = _extract_topic_tokens(a)
    toks_b = _extract_topic_tokens(b)
    if toks_a and toks_b:
        union = toks_a | toks_b
        jaccard = len(toks_a & toks_b) / len(union) if union else 0.0
    else:
        jaccard = 0.0

    seq_ratio = SequenceMatcher(None, a, b).ratio()
    blended = 0.55 * jaccard + 0.45 * seq_ratio

    # Reward clean substring containment when shorter topic is meaningful (e.g. "特征值" in "特征值与特征向量")
    shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
    if len(shorter) >= 2 and shorter in longer:
        containment = 0.45 + 0.55 * (len(shorter) / len(longer))
        blended = max(blended, containment)

    return min(1.0, max(0.0, blended))


def _extract_content_terms(text: str) -> set[str]:
    """Extract distinctive Chinese bigrams and technical ASCII/math terms from page/note text."""
    terms: set[str] = set()
    if not text:
        return terms
    for seg in _CJK_RE.findall(text):
        if len(seg) < 2:
            continue
        for i in range(len(seg) - 1):
            bg = seg[i : i + 2]
            if bg not in _CN_STOP_BIGRAMS:
                terms.add(bg)
    for tok in _ASCII_TECH_RE.findall(text):
        low = tok.lower()
        if len(low) >= 2 and low not in _EN_STOP_WORDS:
            terms.add(low)
    return terms


def _compute_content_overlap(incoming_terms: set[str], candidate_terms: set[str]) -> float:
    """Compute bounded content overlap score in [0.0, 0.30]."""
    if not incoming_terms or not candidate_terms:
        return 0.0
    common = incoming_terms & candidate_terms
    if not common:
        return 0.0

    min_len = min(len(incoming_terms), len(candidate_terms))
    union_len = len(incoming_terms | candidate_terms)
    overlap_coeff = len(common) / max(1, min_len)
    jaccard = len(common) / max(1, union_len)

    # Extra credit for distinctive technical ASCII hits (e.g. ACID, WAL, 2PL, ARIES, MVCC)
    ascii_common = sum(1 for t in common if t.isascii())
    ascii_bonus = min(0.06, ascii_common * 0.02)

    raw = 0.5 * jaccard + 0.5 * overlap_coeff
    if len(common) < 2:
        raw *= 0.35

    return min(0.30, raw * 0.60 + ascii_bonus)


# ---------------------------------------------------------------------------
# Lightweight Preview & Candidate Metadata Loading
# ---------------------------------------------------------------------------


@dataclass
class _IncomingPreview:
    file_stem: str
    explicit_title: str = ""
    meta_title: str = ""
    head_text: str = ""
    chapter_num: int | None = None
    has_supplement_intent: bool = False
    title_variants: list[str] = field(default_factory=list)
    content_terms: set[str] = field(default_factory=set)


def _extract_lightweight_preview(file_path: Path, explicit_title: str = "") -> _IncomingPreview:
    """Extract filename, metadata title, and first 2-3 pages/slides text in < 0.2s."""
    resolved = file_path.expanduser()
    file_stem = resolved.stem
    meta_title = ""
    head_chunks: list[str] = []

    if resolved.exists() and resolved.is_file():
        suffix = resolved.suffix.lower()
        if suffix == ".pdf":
            try:
                with fitz.open(resolved) as doc:
                    meta = doc.metadata or {}
                    meta_title = str(meta.get("title") or "").strip()
                    for idx in range(min(MAX_PREVIEW_PAGES, len(doc))):
                        txt = doc[idx].get_text("text", sort=True) or ""
                        if txt.strip():
                            head_chunks.append(txt.strip())
            except Exception:
                pass
        elif suffix == ".pptx":
            try:
                prs = Presentation(str(resolved))
                meta_title = str(prs.core_properties.title or "").strip()
                for slide in list(prs.slides)[:MAX_PREVIEW_PAGES]:
                    parts: list[str] = []
                    for shape in slide.shapes:
                        if getattr(shape, "has_text_frame", False):
                            t = (shape.text_frame.text or "").strip()
                            if t:
                                parts.append(t)
                        elif getattr(shape, "has_table", False):
                            for row in shape.table.rows:
                                row_txt = " ".join(
                                    (c.text or "").strip() for c in row.cells if (c.text or "").strip()
                                )
                                if row_txt:
                                    parts.append(row_txt)
                    if getattr(slide, "has_notes_slide", False):
                        try:
                            ntf = slide.notes_slide.notes_text_frame
                            if ntf and (ntf.text or "").strip():
                                parts.append(ntf.text.strip())
                        except Exception:
                            pass
                    if parts:
                        head_chunks.append("\n".join(parts))
            except Exception:
                pass
        else:
            from .formats import is_document_or_image_extension

            if is_document_or_image_extension(suffix):
                try:
                    from .doc_extractor import extract_document_preview_text

                    preview = extract_document_preview_text(resolved, max_chars=8000)
                    if preview.strip():
                        head_chunks.append(preview.strip())
                except Exception:
                    pass

    head_text = "\n\n".join(head_chunks)
    clean_explicit = (explicit_title or "").strip()

    # Preserve priority order: explicit_title > filename stem > embedded metadata title
    title_variants: list[str] = []
    for cand in (clean_explicit, file_stem, meta_title):
        if cand and cand not in title_variants:
            title_variants.append(cand)

    chapter_num: int | None = None
    for cand in title_variants:
        chapter_num = _extract_chapter_number(cand)
        if chapter_num is not None:
            break

    # Fall back to the very first heading line on page 1 only for explicit Chapter/第X章 markers
    if chapter_num is None and head_text:
        top_lines = [ln.strip() for ln in head_text.splitlines() if ln.strip()][:3]
        for ln in top_lines:
            if len(ln) <= 80:
                ch = _extract_chapter_number(ln, allow_leading_num=False)
                if ch is not None:
                    chapter_num = ch
                    break

    supplement_flag = _has_supplement_intent(title_variants)
    content_terms = _extract_content_terms(
        "\n".join([*title_variants, head_text])
    )

    return _IncomingPreview(
        file_stem=file_stem,
        explicit_title=clean_explicit,
        meta_title=meta_title,
        head_text=head_text,
        chapter_num=chapter_num,
        has_supplement_intent=supplement_flag,
        title_variants=title_variants,
        content_terms=content_terms,
    )


def _load_candidate_terms(
    meta: BookMetadata,
    chapter: ChapterMeta,
    books_dir: Path,
    notes_dir: Path,
    cfg: AppConfig | None,
    is_textbook: bool,
) -> set[str]:
    """Build candidate lexical/technical term set from title, existing note headings/concepts, and chapter dump."""
    chunks: list[str] = [chapter.title]
    if not is_textbook:
        chunks.append(meta.title)

    # 1. Existing Obsidian or local note headings + frontmatter concepts
    try:
        from ai_learning.notes.manager import parse_frontmatter, read_note

        note_doc = read_note(
            notes_dir=notes_dir,
            slug=meta.slug,
            filename=chapter.note_filename,
            books_dir=books_dir,
            cfg=cfg,
        )
        if note_doc.exists and note_doc.content.strip():
            fm, body = parse_frontmatter(note_doc.content)
            fm_title = fm.get("title")
            if isinstance(fm_title, str) and fm_title.strip():
                chunks.append(fm_title.strip())
            concepts = fm.get("concepts")
            if isinstance(concepts, list):
                chunks.extend(str(c) for c in concepts if str(c).strip())
            elif isinstance(concepts, str) and concepts.strip():
                chunks.append(concepts.strip())
            headings = _HEADING_LINE_RE.findall(body)
            if headings:
                chunks.extend(headings[:40])
    except Exception:
        pass

    # 2. Parsed chapter markdown dump head (crucial when note hasn't been generated yet)
    dump_path = books_dir / meta.slug / "chapters" / f"{chapter.chapter_id}.md"
    if dump_path.is_file():
        try:
            raw = dump_path.read_text(encoding="utf-8")[:MAX_CANDIDATE_DUMP_CHARS]
            if raw.strip():
                chunks.append(raw)
        except OSError:
            pass

    return _extract_content_terms("\n".join(chunks))


def _format_match_reason(
    *,
    matched_title: str,
    score: float,
    same_chapter_num: int | None,
    topic_sim: float,
    supplement_boosted: bool,
    content_score: float,
) -> str:
    pct = int(round(score * 100))
    if same_chapter_num is not None and supplement_boosted:
        return f"与《{matched_title}》同属第{same_chapter_num}章且为补充/习题资料（匹配度 {pct}%）"
    if same_chapter_num is not None and topic_sim >= 0.45:
        return f"与《{matched_title}》同属第{same_chapter_num}章且主题高度一致（匹配度 {pct}%）"
    if same_chapter_num is not None:
        return f"与《{matched_title}》同属第{same_chapter_num}章且核心概念重合（匹配度 {pct}%）"
    if topic_sim >= 0.55 and supplement_boosted:
        return f"与《{matched_title}》核心主题一致且为补充/习题资料（匹配度 {pct}%）"
    if topic_sim >= 0.55 and content_score >= 0.12:
        return f"与《{matched_title}》核心主题与知识点高度重合（匹配度 {pct}%）"
    if supplement_boosted and content_score >= 0.12:
        return f"与《{matched_title}》核心概念重合且为同主题补充资料（匹配度 {pct}%）"
    return f"与《{matched_title}》主题高度相关（匹配度 {pct}%）"


# ---------------------------------------------------------------------------
# Public Entry Point
# ---------------------------------------------------------------------------


def find_merge_target(
    file_path: Path,
    subject: str,
    course: str,
    books_dir: Path,
    notes_dir: Path,
    cfg: AppConfig | None = None,
    explicit_title: str = "",
) -> MatchDecision:
    """Find the best same-subject existing book/chapter to merge `file_path` into, if any."""
    clean_subject = (subject or "").strip() or "未分类"
    in_subject_norm = _normalize_taxonomy(clean_subject, default="未分类")
    in_subject_sanitized = _normalize_taxonomy(
        sanitize_filename(clean_subject, fallback="未分类"), default="未分类"
    )
    in_course_norm = _normalize_taxonomy(course, default="")
    is_uncategorized = in_subject_norm == "未分类"

    if not books_dir.exists():
        return MatchDecision(
            should_merge=False,
            reason=f"「{clean_subject}」目录下暂无已有笔记，将自动创建新笔记",
        )

    preview = _extract_lightweight_preview(file_path, explicit_title=explicit_title)

    best_score = 0.0
    best_raw_score = -1.0
    best_slug = ""
    best_chapter_id = "ch01"
    best_title = ""
    best_reason = ""
    best_topic_sim = 0.0
    best_chapter_conflict = False
    same_subject_candidates = 0

    for book_dir in sorted(books_dir.iterdir()):
        meta_path = book_dir / "meta.json"
        if not book_dir.is_dir() or not meta_path.is_file():
            continue
        try:
            meta = BookMetadata.model_validate_json(meta_path.read_text(encoding="utf-8"))
        except Exception:
            continue

        cand_subject = (meta.subject or "").strip() or "未分类"
        cand_subject_norm = _normalize_taxonomy(cand_subject, default="未分类")
        cand_subject_sanitized = _normalize_taxonomy(
            sanitize_filename(cand_subject, fallback="未分类"), default="未分类"
        )
        if (
            cand_subject_norm != in_subject_norm
            and cand_subject_sanitized != in_subject_sanitized
        ):
            continue

        cand_course_norm = _normalize_taxonomy(meta.course, default="")
        if in_course_norm and cand_course_norm and in_course_norm != cand_course_norm:
            continue

        if not meta.chapters:
            continue

        same_subject_candidates += 1
        raw_kind = getattr(meta, "source_kind", "textbook") or "textbook"
        source_kind = str(raw_kind) if raw_kind in ("textbook", "slides", "single_chapter") else "textbook"
        is_textbook = source_kind == "textbook" and len(meta.chapters) > 1

        for chapter in meta.chapters:
            if is_textbook:
                cand_title_variants = [
                    t
                    for t in (chapter.title, Path(chapter.note_filename).stem)
                    if (t or "").strip()
                ]
                display_title = (
                    f"{meta.title} · {chapter.title}"
                    if chapter.title and chapter.title != meta.title
                    else (chapter.title or meta.title)
                )
            else:
                cand_title_variants = [
                    t
                    for t in (meta.title, chapter.title, Path(meta.file_name).stem)
                    if (t or "").strip()
                ]
                display_title = meta.title or chapter.title or meta.slug

            # 1. Chapter / Lecture Index signal
            cand_ch_num: int | None = None
            for ct in cand_title_variants:
                cand_ch_num = _extract_chapter_number(ct)
                if cand_ch_num is not None:
                    break

            chapter_score = 0.0
            chapter_match = False
            chapter_conflict = False
            if preview.chapter_num is not None and cand_ch_num is not None:
                if preview.chapter_num == cand_ch_num:
                    chapter_score = 0.45
                    chapter_match = True
                else:
                    chapter_score = -0.65
                    chapter_conflict = True

            # 2. Normalized Core Topic Similarity (+0.0 to +0.45)
            topic_sim = 0.0
            for in_t in preview.title_variants:
                for cand_t in cand_title_variants:
                    sim = _topic_similarity(in_t, cand_t)
                    if sim > topic_sim:
                        topic_sim = sim
            topic_score = 0.45 * topic_sim

            # Guard: skip "未分类" unless title match is very strong (>= 0.78)
            if is_uncategorized and topic_sim < UNCATEGORIZED_TITLE_THRESHOLD:
                continue

            # 3. Head-Page Content Overlap (+0.0 to +0.30)
            cand_terms = _load_candidate_terms(
                meta=meta,
                chapter=chapter,
                books_dir=books_dir,
                notes_dir=notes_dir,
                cfg=cfg,
                is_textbook=is_textbook,
            )
            content_score = _compute_content_overlap(preview.content_terms, cand_terms)

            # 4. Supplement Intent Signal (+0.20)
            supplement_score = 0.0
            supplement_boosted = False
            if (
                preview.has_supplement_intent
                and not chapter_conflict
                and (chapter_match or topic_sim >= 0.30 or content_score >= 0.10)
            ):
                supplement_score = 0.20
                supplement_boosted = True

            raw_score = chapter_score + topic_score + supplement_score + content_score
            clamped_score = round(max(0.0, min(1.0, raw_score)), 4)

            if raw_score > best_raw_score:
                best_raw_score = raw_score
                best_score = clamped_score
                best_slug = meta.slug
                best_chapter_id = chapter.chapter_id
                best_title = display_title
                best_topic_sim = topic_sim
                best_chapter_conflict = chapter_conflict
                best_reason = _format_match_reason(
                    matched_title=display_title,
                    score=clamped_score,
                    same_chapter_num=preview.chapter_num if chapter_match else None,
                    topic_sim=topic_sim,
                    supplement_boosted=supplement_boosted,
                    content_score=content_score,
                )

    if same_subject_candidates == 0:
        return MatchDecision(
            should_merge=False,
            score=0.0,
            reason=f"「{clean_subject}」目录下暂无已有笔记，将自动创建新笔记",
        )

    should_merge = (
        best_score >= MERGE_SCORE_THRESHOLD
        and bool(best_slug)
        and (not is_uncategorized or best_topic_sim >= UNCATEGORIZED_TITLE_THRESHOLD)
    )

    if should_merge:
        return MatchDecision(
            should_merge=True,
            target_slug=best_slug,
            target_chapter_id=best_chapter_id,
            matched_title=best_title,
            score=best_score,
            reason=best_reason,
        )

    if best_chapter_conflict and best_title:
        no_merge_reason = f"检测到不同章节编号（与《{best_title}》分属不同章节），将自动创建新笔记"
    elif best_score > 0:
        pct = int(round(best_score * 100))
        no_merge_reason = (
            f"未在「{clean_subject}」中发现高匹配同主题笔记（最高匹配度 {pct}%），将自动创建新笔记"
        )
    else:
        no_merge_reason = f"未在「{clean_subject}」中发现同主题已有笔记，将自动创建新笔记"

    return MatchDecision(
        should_merge=False,
        target_slug="",
        target_chapter_id="ch01",
        matched_title="",
        score=best_score,
        reason=no_merge_reason,
    )
