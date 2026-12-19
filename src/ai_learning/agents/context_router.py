"""Precision Context Router: locates the exact 1–3 relevant source pages,
supplement pages, and local note section for targeted follow-ups & surgical edits.
"""

from __future__ import annotations

import re
from collections import Counter
from typing import Any, Literal

from pydantic import BaseModel, Field

from ai_learning.pdf_pipeline.extractor import BookMetadata, ChapterMeta, PageContent

# Explicit page/slide citation patterns
_RANGE_CITATION_RE = re.compile(
    r"(?:(?:slide|page)\s*(\d+)|(?<![A-Za-z0-9_])p\.?\s*(\d+))\s*[-–—~至到]\s*(?:(?:slide|page|p\.?)\s*)?(\d+)(?![A-Za-z0-9_])",
    re.IGNORECASE,
)
_ZH_RANGE_CITATION_RE = re.compile(
    r"第\s*(\d+)\s*[-–—~至到]\s*(\d+)\s*(?:页|张幻灯片|幻灯片|张)",
)
_SLIDE_OR_PAGE_RE = re.compile(r"\b(?:slide|page)\s*(\d+)\b", re.IGNORECASE)
_SHORT_P_RE = re.compile(r"(?<![A-Za-z0-9_])p\.?\s*(\d+)(?![A-Za-z0-9_])", re.IGNORECASE)
_ZH_PAGE_RE = re.compile(r"第\s*(\d+)\s*(?:页|张幻灯片|幻灯片|张)")
_SUP_ID_RE = re.compile(r"\bsup\d{2}\b", re.IGNORECASE)
_SUP_HINT_RE = re.compile(r"(?:补充|习题|讲义补充|附页|supplement)", re.IGNORECASE)

# Explicit full-chapter / full-note generation or full rewrite intents
_EXPLICIT_FULL_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"(?:生成|撰写|整理|梳理|输出|创建|编写|写一份|写一篇).{0,10}(?:完整|整章|整篇|全部|初稿|本章|本节|这套|这份)?(?:PPT|课件|讲义|教材)?.{0,8}(?:复习笔记|完整笔记|笔记|初稿)",
        re.IGNORECASE,
    ),
    re.compile(r"(?:融合).{0,12}(?:生成|整理|输出|写).{0,8}(?:复习笔记|笔记)", re.IGNORECASE),
    re.compile(r"(?:重写|重做|重构|重新生成|重新整理).{0,8}(?:整篇|整章|本章|本节|全部|完整|笔记)", re.IGNORECASE),
    re.compile(r"(?:从头|全面|完整).{0,6}(?:生成|整理|梳理|重写|总结)", re.IGNORECASE),
    re.compile(
        r"\b(?:generate|create|write|rewrite|rebuild)\b.{0,24}\b(?:full|entire|whole|complete|chapter)\b.{0,20}\b(?:note|notes|review|summary)\b",
        re.IGNORECASE,
    ),
)

# Chapter-wide overview/summary prompts (when no selected text and no specific page citation)
_CHAPTER_WIDE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?:生成|画|绘制|构建).{0,10}(?:本章|本节|整章|Mermaid).{0,10}(?:知识框架|框架图|思维导图|总览)", re.IGNORECASE),
    re.compile(r"(?:提炼|总结|归纳).{0,8}(?:本章|本节|整章)?(?:高频考点|全部考点|核心考点|重点知识)", re.IGNORECASE),
    re.compile(r"(?:出|生成)\s*\d*\s*(?:道|个)?(?:折叠)?自测题", re.IGNORECASE),
    re.compile(r"^用实例和图解讲透本(?:章|节)难点"),
    re.compile(r"^(?:用)?费曼学习法(?:通俗)?讲解(?:本章|本节|一下)?[。！!]?$", re.IGNORECASE),
    re.compile(r"^推导(?:本章|本节)(?:所有|全部)?重点公式[。！!]?$", re.IGNORECASE),
)

_FRONTMATTER_RE = re.compile(r"^---\s*\n.*?\n---\s*\n?", re.DOTALL)
_HEADING_RE = re.compile(r"^(#{2,3})\s+(.+?)\s*$")
_ASCII_TOKEN_RE = re.compile(
    r"\\[A-Za-z]+|[0-9]+[A-Za-z][A-Za-z0-9_]*|[A-Za-z][A-Za-z0-9_+\-]{1,30}"
)
_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]{2,}")

_ASCII_STOPWORDS: frozenset[str] = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "this",
        "that",
        "from",
        "into",
        "about",
        "what",
        "which",
        "where",
        "when",
        "how",
        "why",
        "can",
        "could",
        "would",
        "should",
        "please",
        "explain",
        "help",
        "page",
        "slide",
        "note",
        "notes",
        "markdown",
        "obsidian",
        "http",
        "https",
        "assets",
        "png",
        "pdf",
        "pptx",
        "true",
        "false",
        "none",
        "ch01",
    }
)

_ZH_STOP_BIGRAMS: frozenset[str] = frozenset(
    {
        "什么",
        "怎么",
        "如何",
        "为什",
        "什么",
        "解释",
        "一下",
        "可以",
        "这个",
        "那个",
        "请问",
        "帮我",
        "关于",
        "是否",
        "需要",
        "笔记",
        "章节",
        "课件",
        "内容",
        "问题",
        "回答",
        "修改",
        "补充",
        "详细",
        "通俗",
        "重点",
        "这里",
        "这段",
        "上面",
        "下面",
        "以及",
        "或者",
        "如果",
        "但是",
        "因为",
        "所以",
        "一下",
        "讲解",
        "介绍",
        "说明",
        "总结",
        "分析",
        "梳理",
        "整理",
        "其中",
        "之间",
        "区别",
        "关系",
        "理解",
        "看看",
        "告诉我",
    }
)

_FORMULA_QUERY_RE = re.compile(r"(?:公式|推导|证明|定理|方程|不等式|积分|微分|矩阵|latex|proof|derive|formula)", re.IGNORECASE)


class ContextPack(BaseModel):
    """Structured context slice selected by the Precision Context Router."""

    mode: Literal["full", "precision"]
    matched_pages: list[int] = Field(default_factory=list)
    total_pages: int = 0
    matched_supplements: list[str] = Field(default_factory=list)
    note_outline: list[str] = Field(default_factory=list)
    focused_note_excerpt: str = ""
    focused_source_context: str = ""
    focused_page_images: list[str] = Field(default_factory=list)
    summary_label: str = ""

    def to_meta_dict(self) -> dict[str, Any]:
        """Compact JSON-safe summary emitted inside `cli_meta` SSE events."""
        return {
            "mode": self.mode,
            "matched_pages": list(self.matched_pages),
            "total_pages": self.total_pages,
            "matched_supplements": list(self.matched_supplements),
            "summary_label": self.summary_label,
        }


def extract_explicit_page_citations(text: str) -> list[int]:
    """Extract explicitly cited 1-based page/slide numbers from user text or selected excerpts."""
    if not text or not text.strip():
        return []

    found: set[int] = set()

    for match in _RANGE_CITATION_RE.finditer(text):
        start_raw = match.group(1) or match.group(2)
        end_raw = match.group(3)
        if start_raw and end_raw:
            start_n, end_n = int(start_raw), int(end_raw)
            if 1 <= start_n <= end_n and (end_n - start_n) <= 5:
                found.update(range(start_n, end_n + 1))

    for match in _ZH_RANGE_CITATION_RE.finditer(text):
        start_n, end_n = int(match.group(1)), int(match.group(2))
        if 1 <= start_n <= end_n and (end_n - start_n) <= 5:
            found.update(range(start_n, end_n + 1))

    for pattern in (_SLIDE_OR_PAGE_RE, _SHORT_P_RE, _ZH_PAGE_RE):
        for match in pattern.finditer(text):
            n = int(match.group(1))
            if 1 <= n <= 5000:
                found.add(n)

    return sorted(found)


def _is_explicit_full_request(user_message: str) -> bool:
    clean = (user_message or "").strip()
    if not clean:
        return True
    return any(p.search(clean) for p in _EXPLICIT_FULL_PATTERNS)


def _is_chapter_wide_request(user_message: str) -> bool:
    clean = (user_message or "").strip()
    if not clean:
        return True
    return any(p.search(clean) for p in _CHAPTER_WIDE_PATTERNS)


def _tokenize_lexical(text: str) -> tuple[set[str], set[str], set[str]]:
    """Extract normalized `(ascii_math_terms, zh_trigrams, zh_bigrams)` from text."""
    if not text:
        return set(), set(), set()

    ascii_terms: set[str] = set()
    for match in _ASCII_TOKEN_RE.finditer(text):
        tok = match.group(0).strip("-_").lower()
        if len(tok) < 2 or tok in _ASCII_STOPWORDS:
            continue
        ascii_terms.add(tok)

    zh_bigrams: set[str] = set()
    zh_trigrams: set[str] = set()
    for match in _CJK_RUN_RE.finditer(text):
        run = match.group(0)
        run_len = len(run)
        for i in range(run_len - 1):
            bg = run[i : i + 2]
            if bg not in _ZH_STOP_BIGRAMS:
                zh_bigrams.add(bg)
        for i in range(run_len - 2):
            tg = run[i : i + 3]
            if tg[:2] not in _ZH_STOP_BIGRAMS or tg[1:] not in _ZH_STOP_BIGRAMS:
                zh_trigrams.add(tg)

    return ascii_terms, zh_trigrams, zh_bigrams


def _score_lexical(
    query_tokens: tuple[set[str], set[str], set[str]],
    doc_tokens: tuple[set[str], set[str], set[str]],
    doc_freq: Counter[str],
    total_docs: int,
) -> float:
    q_ascii, q_tri, q_bi = query_tokens
    d_ascii, d_tri, d_bi = doc_tokens

    denom = max(total_docs, 1)
    score = 0.0

    for tok in q_ascii & d_ascii:
        idf = 1.0 / (1.0 + (doc_freq.get(f"a:{tok}", 1) / denom))
        score += 3.5 * idf

    for tok in q_tri & d_tri:
        idf = 1.0 / (1.0 + (doc_freq.get(f"t:{tok}", 1) / denom))
        score += 2.2 * idf

    for tok in q_bi & d_bi:
        idf = 1.0 / (1.0 + (doc_freq.get(f"b:{tok}", 1) / denom))
        score += 1.4 * idf

    return score


def extract_note_outline(markdown: str, max_headings: int = 40) -> list[str]:
    """Extract `##` and `###` headings from a Markdown note, ignoring frontmatter & fenced code."""
    if not markdown or not markdown.strip():
        return []

    body = _FRONTMATTER_RE.sub("", markdown, count=1)
    outline: list[str] = []
    in_fence = False

    for line in body.splitlines():
        stripped = line.strip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = _HEADING_RE.match(stripped)
        if match:
            outline.append(f"{match.group(1)} {match.group(2)}")
            if len(outline) >= max_headings:
                break
    return outline


def _split_markdown_sections(body: str) -> list[tuple[int, int, str]]:
    """Split note body into `(start_char, end_char, section_text)` slices by `##` / `###` headings."""
    lines = body.splitlines(keepends=True)
    if not lines:
        return []

    starts: list[int] = [0]
    offset = 0
    in_fence = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_fence = not in_fence
        elif not in_fence and _HEADING_RE.match(stripped) and offset > 0:
            starts.append(offset)
        offset += len(line)

    sections: list[tuple[int, int, str]] = []
    total_len = len(body)
    for idx, start in enumerate(starts):
        end = starts[idx + 1] if idx + 1 < len(starts) else total_len
        chunk = body[start:end].strip()
        if chunk:
            sections.append((start, end, chunk))
    return sections


def _window_around(body: str, start: int, end: int, max_chars: int = 1800) -> str:
    """Return a clean line-aligned excerpt of up to `max_chars` around `[start, end]`."""
    if len(body) <= max_chars:
        return body.strip()

    span = end - start
    pad = max(0, (max_chars - span) // 2)
    win_start = max(0, start - pad)
    win_end = min(len(body), end + pad)

    if win_end - win_start < max_chars:
        deficit = max_chars - (win_end - win_start)
        if win_start == 0:
            win_end = min(len(body), win_end + deficit)
        else:
            win_start = max(0, win_start - deficit)

    if win_start > 0:
        nl = body.find("\n", win_start, start)
        if nl != -1 and nl + 1 <= start:
            win_start = nl + 1
    if win_end < len(body):
        nl = body.rfind("\n", end, win_end)
        if nl != -1 and nl >= end:
            win_end = nl

    snippet = body[win_start:win_end].strip()
    if win_start > 0:
        snippet = "…\n" + snippet
    if win_end < len(body):
        snippet = snippet + "\n…"
    return snippet


def extract_focused_note_excerpt(
    markdown: str,
    selected_text: str,
    user_message: str,
    max_chars: int = 1800,
) -> str:
    """Locate the local Markdown section around `selected_text` or best matching `user_message`."""
    if not markdown or not markdown.strip():
        return ""

    body = _FRONTMATTER_RE.sub("", markdown, count=1).strip()
    if not body:
        return ""

    sections = _split_markdown_sections(body)
    sel = (selected_text or "").strip()

    if sel:
        # 1. Exact substring match
        idx = body.find(sel)
        match_len = len(sel)

        # 2. Fallback: first substantive line of selected_text
        if idx == -1:
            for raw_line in sel.splitlines():
                candidate = raw_line.strip().lstrip("#>-*0123456789. ").strip()
                if len(candidate) >= 6:
                    pos = body.find(candidate)
                    if pos != -1:
                        idx = pos
                        match_len = len(candidate)
                        break

        if idx != -1:
            for sec_start, sec_end, sec_text in sections:
                if sec_start <= idx < sec_end:
                    if len(sec_text) <= max_chars:
                        return sec_text
                    local_start = idx - sec_start
                    return _window_around(
                        body[sec_start:sec_end],
                        local_start,
                        local_start + match_len,
                        max_chars=max_chars,
                    )
            return _window_around(body, idx, idx + match_len, max_chars=max_chars)

    # Lexical match across note sections
    query_str = f"{sel}\n{user_message}".strip()
    q_tokens = _tokenize_lexical(query_str)
    if sections and any(q_tokens):
        sec_tokens = [_tokenize_lexical(s[2]) for s in sections]
        df: Counter[str] = Counter()
        for a, t, b in sec_tokens:
            for tok in a:
                df[f"a:{tok}"] += 1
            for tok in t:
                df[f"t:{tok}"] += 1
            for tok in b:
                df[f"b:{tok}"] += 1

        best_idx = -1
        best_score = 0.0
        for i, tok_tuple in enumerate(sec_tokens):
            sc = _score_lexical(q_tokens, tok_tuple, df, len(sections))
            if sc > best_score:
                best_score = sc
                best_idx = i

        if best_idx != -1 and best_score > 0:
            sec_text = sections[best_idx][2]
            return sec_text if len(sec_text) <= max_chars else (sec_text[: max_chars - 1].rstrip() + "…")

    if len(body) <= max_chars:
        return body
    return body[: min(max_chars, 1200)].rstrip() + "\n…"


def _format_page_block(
    page: PageContent,
    *,
    unit_label: str = "Page",
    prefix_label: str = "",
    max_body_chars: int = 5500,
) -> str:
    flags: list[str] = []
    if page.is_scanned:
        flags.append("扫描页")
    if page.has_formulas:
        flags.append("公式/图表密集")
    flag_str = f" ({', '.join(flags)})" if flags else ""

    heading = (
        f"### {prefix_label}{unit_label} {page.page}{flag_str}"
        if prefix_label
        else f"### {unit_label} {page.page}{flag_str}"
    )
    lines = [heading]
    if page.page_image:
        lines.append(f"- 原页截图: `{page.page_image}`")
    if page.figures:
        lines.append(f"- 提取插图: {', '.join(f'`{f}`' for f in page.figures)}")
    body = page.combined_text.strip()
    if len(body) > max_body_chars:
        body = body[: max_body_chars - 1].rstrip() + "\n…（单页超长已截断）"
    lines.append("")
    lines.append(body if body else "_（本页未提取到文字，请结合原页截图查看）_")
    return "\n".join(lines)


def build_precision_context_pack(
    book: BookMetadata,
    chapter: ChapterMeta,
    pages: list[PageContent],
    current_note: str,
    user_message: str,
    selected_text: str = "",
    supplement_pages: dict[str, list[PageContent]] | None = None,
    max_pages: int = 3,
) -> ContextPack:
    """Route a user chat turn into either `'full'` or `'precision'` context mode.

    In `'precision'` mode, locates the top 1–`max_pages` relevant source pages
    (plus any matching supplement pages), extracts the current note's outline &
    focused local section, and packs only those pages + page PNGs.
    """
    total_pages = len(pages)
    limit = max(1, max_pages)
    clean_selected = (selected_text or "").strip()
    clean_message = (user_message or "").strip()
    clean_note = (current_note or "").strip()
    note_outline = extract_note_outline(current_note)

    combined_query = f"{clean_selected}\n{clean_message}".strip()
    explicit_pages = extract_explicit_page_citations(combined_query)
    query_tokens = _tokenize_lexical(combined_query)
    wants_formula = bool(_FORMULA_QUERY_RE.search(combined_query))

    # Pre-tokenize main + supplement pages to measure both mode suitability and ranking
    main_tokens = [_tokenize_lexical(p.combined_text) for p in pages]
    sup_items: list[tuple[str, PageContent, tuple[set[str], set[str], set[str]]]] = []
    for sup_id, s_pages in (supplement_pages or {}).items():
        for sp in s_pages:
            sup_items.append((sup_id, sp, _tokenize_lexical(sp.combined_text)))

    total_docs = len(main_tokens) + len(sup_items)
    doc_freq: Counter[str] = Counter()
    for a, t, b in main_tokens:
        for tok in a:
            doc_freq[f"a:{tok}"] += 1
        for tok in t:
            doc_freq[f"t:{tok}"] += 1
        for tok in b:
            doc_freq[f"b:{tok}"] += 1
    for _sup_id, _sp, (a, t, b) in sup_items:
        for tok in a:
            doc_freq[f"a:{tok}"] += 1
        for tok in t:
            doc_freq[f"t:{tok}"] += 1
        for tok in b:
            doc_freq[f"b:{tok}"] += 1

    mentioned_sup_ids = {m.group(0).lower() for m in _SUP_ID_RE.finditer(combined_query)}
    has_sup_hint = bool(mentioned_sup_ids or _SUP_HINT_RE.search(combined_query))

    main_scored: list[tuple[float, PageContent]] = []
    for p, p_toks in zip(pages, main_tokens):
        score = _score_lexical(query_tokens, p_toks, doc_freq, total_docs)
        if p.page in explicit_pages:
            score += 50.0
        if wants_formula and p.has_formulas:
            score += 1.5
        main_scored.append((score, p))

    sup_scored: list[tuple[float, str, PageContent]] = []
    for sup_id, sp, sp_toks in sup_items:
        score = _score_lexical(query_tokens, sp_toks, doc_freq, total_docs)
        sup_match = sup_id.lower() in mentioned_sup_ids
        if sup_match:
            score += 8.0
        if has_sup_hint and sp.page in explicit_pages:
            score += 50.0
        elif sup_match and sp.page in explicit_pages:
            score += 50.0
        if wants_formula and sp.has_formulas:
            score += 1.5
        sup_scored.append((score, sup_id, sp))

    best_main_score = max((s for s, _ in main_scored), default=0.0)
    best_sup_score = max((s for s, _, _ in sup_scored), default=0.0)
    has_any_match = max(best_main_score, best_sup_score) > 0.0

    # Decide precision vs full mode
    if clean_selected:
        use_precision = total_pages > 0 or bool(sup_items)
    elif _is_explicit_full_request(clean_message):
        use_precision = False
    elif explicit_pages and (total_pages > 0 or bool(sup_items)):
        use_precision = True
    elif _is_chapter_wide_request(clean_message):
        use_precision = False
    elif clean_note and (total_pages > 0 or bool(sup_items)):
        use_precision = True
    elif has_any_match and (total_pages > 0 or bool(sup_items)):
        use_precision = True
    else:
        use_precision = False

    if not use_precision:
        return ContextPack(
            mode="full",
            matched_pages=[],
            total_pages=total_pages,
            matched_supplements=[],
            note_outline=note_outline,
            focused_note_excerpt="",
            focused_source_context="",
            focused_page_images=[],
            summary_label="全章上下文",
        )

    # Rank and pick top 1..max_pages main chapter pages
    ranked_main = sorted(main_scored, key=lambda item: (-item[0], item[1].page))
    positive_main = [p for sc, p in ranked_main if sc > 0.0][:limit]

    if positive_main:
        selected_main_pages = sorted(positive_main, key=lambda p: p.page)
    elif pages:
        # Fallback if precision was triggered with zero lexical/citation hits
        priority_nums = set(getattr(chapter, "formula_heavy_pages", []) or [])
        fallback_ordered = sorted(
            pages,
            key=lambda p: (0 if p.page in priority_nums else 1, p.page),
        )
        selected_main_pages = sorted(fallback_ordered[: min(limit, len(pages))], key=lambda p: p.page)
    else:
        selected_main_pages = []

    # Rank matching supplement pages (include only genuinely matched pages)
    ranked_sup = sorted(sup_scored, key=lambda item: (-item[0], item[1], item[2].page))
    sup_limit = limit if has_sup_hint else min(2, limit)
    selected_sup_pages = [
        (sup_id, sp) for sc, sup_id, sp in ranked_sup if sc > 0.0
    ][:sup_limit]
    selected_sup_pages.sort(key=lambda item: (item[0], item[1].page))

    source_kind = str(getattr(book, "source_kind", "textbook") or "textbook")
    unit_label = "Slide" if source_kind == "slides" else "Page"

    context_blocks: list[str] = []
    focused_images: list[str] = []
    seen_images: set[str] = set()

    for p in selected_main_pages:
        context_blocks.append(_format_page_block(p, unit_label=unit_label))
        if p.page_image and p.page_image not in seen_images:
            seen_images.add(p.page_image)
            focused_images.append(p.page_image)

    matched_supplements: list[str] = []
    for sup_id, sp in selected_sup_pages:
        if sup_id not in matched_supplements:
            matched_supplements.append(sup_id)
        context_blocks.append(
            _format_page_block(sp, unit_label="Page", prefix_label=f"补充资料 {sup_id} · ")
        )
        if sp.page_image and sp.page_image not in seen_images:
            seen_images.add(sp.page_image)
            focused_images.append(sp.page_image)

    matched_page_nums = [p.page for p in selected_main_pages]
    focused_excerpt = extract_focused_note_excerpt(
        current_note,
        selected_text=clean_selected,
        user_message=clean_message,
    )

    if matched_page_nums and total_pages > 0:
        pages_text = ", ".join(f"P{n}" for n in matched_page_nums)
        summary_label = f"精准上下文 · 已定位 {len(matched_page_nums)}/{total_pages} 页 ({pages_text})"
        if matched_supplements:
            summary_label += f" + 补充({', '.join(matched_supplements)})"
    elif matched_supplements:
        summary_label = f"精准上下文 · 已定位补充资料 ({', '.join(matched_supplements)})"
    else:
        summary_label = "精准上下文"

    return ContextPack(
        mode="precision",
        matched_pages=matched_page_nums,
        total_pages=total_pages,
        matched_supplements=matched_supplements,
        note_outline=note_outline,
        focused_note_excerpt=focused_excerpt,
        focused_source_context="\n\n".join(context_blocks),
        focused_page_images=focused_images,
        summary_label=summary_label,
    )
