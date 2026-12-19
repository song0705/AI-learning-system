"""Shared fixtures and synthetic STEM PDF builders for AI Learning System tests."""

from __future__ import annotations

import io
import warnings
from pathlib import Path

warnings.filterwarnings(
    "ignore",
    message=r"builtin type (SwigPyPacked|SwigPyObject|swigvarlink) has no __module__ attribute",
    category=DeprecationWarning,
)

import pymupdf
import pytest
from PIL import Image, ImageDraw, ImageFont

UNICODE_FONT_CANDIDATES = (
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
)

SANS_FONT_CANDIDATES = (
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
)


def _find_first_font(candidates: tuple[str, ...]) -> str | None:
    for path in candidates:
        if Path(path).exists():
            return path
    return None


def _make_diagram_png(width: int = 320, height: int = 200) -> bytes:
    """Create a realistic embedded coordinate-plane diagram PNG (>= 200x140 px)."""
    img = Image.new("RGB", (width, height), color=(248, 250, 252))
    draw = ImageDraw.Draw(img)

    # Border & subtle grid
    draw.rectangle([4, 4, width - 5, height - 5], outline=(148, 163, 184), width=2)
    for x in range(40, width - 20, 40):
        draw.line([(x, 20), (x, height - 20)], fill=(226, 232, 240), width=1)
    for y in range(40, height - 20, 40):
        draw.line([(20, y), (width - 20, y)], fill=(226, 232, 240), width=1)

    # Axes
    origin_x, origin_y = 50, height - 40
    draw.line([(origin_x, 20), (origin_x, height - 20)], fill=(15, 23, 42), width=2)
    draw.line([(25, origin_y), (width - 20, origin_y)], fill=(15, 23, 42), width=2)

    # Parabola y = x^2 curve
    points: list[tuple[int, int]] = []
    for i in range(0, 200, 4):
        px = origin_x + i
        norm = i / 196.0
        py = int(origin_y - (norm**2) * 125)
        points.append((px, py))
    draw.line(points, fill=(37, 99, 235), width=3)

    # Shaded integral region bars
    for i in range(40, 140, 16):
        px = origin_x + i
        norm = i / 196.0
        py = int(origin_y - (norm**2) * 125)
        draw.rectangle([px, py, px + 10, origin_y - 1], fill=(147, 197, 253), outline=(59, 130, 246))

    font_path = _find_first_font(SANS_FONT_CANDIDATES)
    font = ImageFont.truetype(font_path, 16) if font_path else ImageFont.load_default()
    draw.text((62, 22), "y = f(x) = x^2", fill=(30, 64, 175), font=font)
    draw.text((width - 55, origin_y + 8), "x", fill=(15, 23, 42), font=font)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_scanned_page_png(width: int = 1200, height: int = 1600) -> bytes:
    """Create a clear full-page scanned image with English & numeric STEM text for RapidOCR."""
    img = Image.new("RGB", (width, height), color="white")
    draw = ImageDraw.Draw(img)

    font_path = _find_first_font(SANS_FONT_CANDIDATES)
    if font_path:
        title_font = ImageFont.truetype(font_path, 54)
        body_font = ImageFont.truetype(font_path, 42)
    else:
        title_font = ImageFont.load_default(size=48)
        body_font = ImageFont.load_default(size=36)

    draw.text((90, 130), "Chapter 2 Linear Algebra", fill="black", font=title_font)
    draw.text((90, 260), "Eigenvalues and Eigenvectors", fill="black", font=body_font)
    draw.text((90, 380), "Fundamental Equation: Ax = lx", fill="black", font=body_font)
    draw.text((90, 500), "Characteristic Polynomial: det(A - lI) = 0", fill="black", font=body_font)
    draw.text((90, 620), "Trace(A) = l1 + l2 and Det(A) = l1 * l2", fill="black", font=body_font)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def build_synthetic_stem_pdf(dest: Path) -> Path:
    """Build a realistic 2-page STEM PDF with TOC, CJK+math text, embedded figure, and scanned page 2."""
    doc = pymupdf.open()
    doc.set_metadata(
        {
            "title": "高等数学与线性代数精讲",
            "author": "AI Learning Test Suite",
        }
    )

    # Page 1: Chinese + English text + math symbols + embedded diagram PNG (>= 200x140)
    page1 = doc.new_page(width=595, height=842)
    unicode_font = _find_first_font(UNICODE_FONT_CANDIDATES)
    if unicode_font:
        page1.insert_font(fontname="uni", fontfile=unicode_font)
        font_name = "uni"
    else:
        font_name = "china-s"

    lines = [
        ("第1章 微积分与极限 (Calculus & Limits)", 18, 72),
        ("本节介绍定积分与级数收敛性的核心定理与几何意义。", 12, 115),
        ("设连续函数 f(x) = x^2，其在区间 [a, b] 上的定积分定义为：", 12, 145),
        ("∫_a^b f(x) dx = lim_{n→∞} ∑_{i=1}^n f(ξ_i) Δx_i", 13, 180),
        ("偏导数与梯度算子满足：∂f/∂x = 2x, ∇f(x, y) ≈ (2x, 2y), 误差 ε ≤ 10^-6。", 12, 215),
        ("Key Theorem: Fundamental Theorem of Calculus links derivatives and integrals.", 12, 250),
    ]
    for text, size, y in lines:
        page1.insert_text((50, y), text, fontname=font_name, fontsize=size)

    diagram_bytes = _make_diagram_png(320, 200)
    page1.insert_image(pymupdf.Rect(90, 300, 410, 500), stream=diagram_bytes)

    # Page 2: Simulated scanned image-only page (ZERO PDF text layer)
    page2 = doc.new_page(width=595, height=842)
    scanned_bytes = _make_scanned_page_png()
    page2.insert_image(page2.rect, stream=scanned_bytes)

    # PDF TOC bookmarks
    doc.set_toc(
        [
            [1, "第1章 微积分与极限", 1],
            [1, "Chapter 2 Linear Algebra", 2],
        ]
    )

    dest.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(dest))
    doc.close()
    return dest


def build_plain_chunk_pdf(dest: Path, page_count: int = 3) -> Path:
    """Build a simple multi-page PDF without TOC or chapter headings to test chunk fallback."""
    doc = pymupdf.open()
    for idx in range(1, page_count + 1):
        page = doc.new_page(width=595, height=842)
        page.insert_text(
            (60, 100),
            (
                f"Notes page {idx}. This page contains sufficient plain English text to avoid "
                f"being classified as scanned and has no chapter heading markers at the top."
            ),
            fontsize=12,
        )
    dest.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(dest))
    doc.close()
    return dest


def _make_tiny_icon_png(width: int = 40, height: int = 40) -> bytes:
    """Create a tiny decorative icon PNG (< 100x70) that PPTX extraction should filter out."""
    img = Image.new("RGB", (width, height), color=(2, 132, 199))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def build_synthetic_pptx(
    dest: Path,
    title: str = "第3章 事务与并发控制",
) -> Path:
    """Build a real 2-slide `.pptx` with titles, bullets, table, speaker notes, diagram PNG & tiny icon."""
    from pptx import Presentation
    from pptx.util import Inches

    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    prs.core_properties.title = title
    prs.core_properties.author = "AI Learning Test Suite"

    # Slide 1: Title + bullet list + embedded diagram PNG (>= 160x120) + tiny decorative icon + speaker notes
    slide1 = prs.slides.add_slide(prs.slide_layouts[1])
    slide1.shapes.title.text = "事务的 ACID 特性与状态转换"
    body1 = slide1.placeholders[1].text_frame
    body1.text = "原子性 (Atomicity)：事务操作要么全部提交，要么全部回滚"
    p_iso = body1.add_paragraph()
    p_iso.text = "隔离性 (Isolation)：并发事务相互隔离，避免脏读、不可重复读与幻读"
    p_iso.level = 1
    p_dur = body1.add_paragraph()
    p_dur.text = "持久性 (Durability)：基于 WAL (Write-Ahead Logging) 日志落盘保障"
    p_dur.level = 1

    diagram_stream = io.BytesIO(_make_diagram_png(320, 200))
    slide1.shapes.add_picture(diagram_stream, Inches(7.2), Inches(1.8), width=Inches(4.5))
    icon_stream = io.BytesIO(_make_tiny_icon_png(48, 48))
    slide1.shapes.add_picture(icon_stream, Inches(12.2), Inches(0.3), width=Inches(0.5))

    slide1.notes_slide.notes_text_frame.text = (
        "课堂补充：重点强调 WAL 原则必须先写 redo log 再刷脏页，常考大题推导！"
    )

    # Slide 2: Title + Markdown-convertible comparison table + formula text + speaker notes
    slide2 = prs.slides.add_slide(prs.slide_layouts[5])
    slide2.shapes.title.text = "隔离级别与两阶段锁协议 (2PL)"
    table_shape = slide2.shapes.add_table(4, 3, Inches(0.8), Inches(1.6), Inches(11.5), Inches(3.2))
    table = table_shape.table
    rows = [
        ["隔离级别", "脏读", "幻读"],
        ["Read Committed", "避免", "可能发生"],
        ["Repeatable Read", "避免", "InnoDB MVCC+Next-Key 避免"],
        ["Serializable", "避免", "避免"],
    ]
    for r_idx, row_vals in enumerate(rows):
        for c_idx, val in enumerate(row_vals):
            table.cell(r_idx, c_idx).text = val

    textbox = slide2.shapes.add_textbox(Inches(0.8), Inches(5.1), Inches(11.5), Inches(1.4))
    tf = textbox.text_frame
    tf.text = "冲突可串行化判定：前驱图 G = (V, E) 无环 ⇔ 调度 S 可串行化 (T_i → T_j, ∀i ≠ j)"

    slide2.notes_slide.notes_text_frame.text = (
        "考试易错点：严格 2PL (Strict 2PL) 直到事务提交或回滚才释放排他锁 X，防止级联回滚。"
    )

    dest.parent.mkdir(parents=True, exist_ok=True)
    prs.save(str(dest))
    return dest


def build_landscape_slides_pdf(
    dest: Path,
    page_count: int = 18,
    title: str = "计算机网络-传输层课件",
) -> Path:
    """Build a 16:9 landscape PDF (`width > height * 1.15`) simulating exported lecture slides."""
    doc = pymupdf.open()
    doc.set_metadata({"title": title, "author": "AI Learning Test Suite"})
    unicode_font = _find_first_font(UNICODE_FONT_CANDIDATES)
    diagram_bytes = _make_diagram_png(300, 180)

    for idx in range(1, page_count + 1):
        # 16:9 landscape: 960 x 540 (ratio 1.778 > 1.15)
        page = doc.new_page(width=960, height=540)
        if unicode_font:
            page.insert_font(fontname="uni", fontfile=unicode_font)
            font_name = "uni"
        else:
            font_name = "china-s"
        page.insert_text(
            (60, 80),
            f"Slide {idx}: TCP 拥塞控制与滑动窗口机制 (CWND / RWND)",
            fontname=font_name,
            fontsize=20,
        )
        page.insert_text(
            (60, 140),
            (
                f"第 {idx} 页要点：慢启动指数增长 cwnd = 2 * cwnd，拥塞避免线性增长，"
                "快速重传触发于收到 3 个重复 ACK，窗口上限 min(cwnd, rwnd)。"
            ),
            fontname=font_name,
            fontsize=13,
        )
        if idx == 1:
            page.insert_image(pymupdf.Rect(100, 210, 400, 390), stream=diagram_bytes)

    dest.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(dest))
    doc.close()
    return dest


def build_short_single_chapter_pdf(
    dest: Path,
    page_count: int = 3,
    title: str = "注意力机制论文精读讲义",
) -> Path:
    """Build a short portrait PDF (<= 35 pages, no multi-chapter TOC) classified as `single_chapter`."""
    doc = pymupdf.open()
    doc.set_metadata({"title": title, "author": "AI Learning Test Suite"})
    unicode_font = _find_first_font(UNICODE_FONT_CANDIDATES)

    for idx in range(1, page_count + 1):
        page = doc.new_page(width=595, height=842)
        if unicode_font:
            page.insert_font(fontname="uni", fontfile=unicode_font)
            font_name = "uni"
        else:
            font_name = "china-s"
        page.insert_text(
            (55, 90),
            f"Scaled Dot-Product Attention — Handout Page {idx}",
            fontname=font_name,
            fontsize=15,
        )
        page.insert_text(
            (55, 135),
            (
                "Attention(Q, K, V) = softmax(Q K^T / √d_k) V. "
                "Scaling by 1 / √d_k prevents dot products from growing large in magnitude "
                "and pushing softmax into regions with vanishing gradients."
            ),
            fontname=font_name,
            fontsize=11,
        )

    dest.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(dest))
    doc.close()
    return dest


@pytest.fixture
def synthetic_stem_pdf(tmp_path: Path) -> Path:
    """Create a synthetic 2-page STEM PDF inside `tmp_path`."""
    return build_synthetic_stem_pdf(tmp_path / "stem_sample.pdf")


@pytest.fixture
def plain_chunk_pdf(tmp_path: Path) -> Path:
    """Create a 3-page PDF without TOC or chapter headings inside `tmp_path`."""
    return build_plain_chunk_pdf(tmp_path / "plain_chunks.pdf", page_count=3)


@pytest.fixture
def synthetic_pptx(tmp_path: Path) -> Path:
    """Create a synthetic 2-slide `.pptx` file inside `tmp_path`."""
    return build_synthetic_pptx(tmp_path / "第3章-事务与并发控制.pptx")


@pytest.fixture
def landscape_slides_pdf(tmp_path: Path) -> Path:
    """Create a synthetic 18-page 16:9 landscape slides PDF inside `tmp_path`."""
    return build_landscape_slides_pdf(tmp_path / "network_slides.pdf")


@pytest.fixture
def short_single_chapter_pdf(tmp_path: Path) -> Path:
    """Create a synthetic 3-page portrait single-chapter PDF inside `tmp_path`."""
    return build_short_single_chapter_pdf(tmp_path / "attention_handout.pdf")


@pytest.fixture
def fake_obsidian_vault(tmp_path: Path) -> Path:
    """Create a simulated local Obsidian Vault containing `.obsidian/`."""
    vault = tmp_path / "MockObsidianVault"
    obsidian_dir = vault / ".obsidian"
    obsidian_dir.mkdir(parents=True, exist_ok=True)
    (obsidian_dir / "app.json").write_text('{"livePreview": true}\n', encoding="utf-8")
    return vault
