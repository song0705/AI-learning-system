"""Tests for broad material format compatibility (.md, .docx, .txt, .ipynb, .html, .tex, .csv, images)."""

from __future__ import annotations

import base64
import io
import json
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from ai_learning.pdf_pipeline.append import append_material_to_book
from ai_learning.pdf_pipeline.extractor import extract_book
from ai_learning.pdf_pipeline.formats import validate_material_bytes
from ai_learning.pdf_pipeline.inspector import inspect_material
from ai_learning.pdf_pipeline.matcher import find_merge_target
from ai_learning.web.app import _folder_materials, create_app


def _make_png_bytes(size: tuple[int, int] = (80, 40), color: tuple[int, int, int] = (240, 240, 240)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _make_minimal_docx(path: Path) -> Path:
    doc_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p>
          <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
          <w:r><w:t>第三章 最短路径</w:t></w:r>
        </w:p>
        <w:p>
          <w:r><w:t>Dijkstra 算法要求边权非负。</w:t></w:r>
        </w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>算法</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>负边支持</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Bellman-Ford</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>支持</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>"""
    core_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
      xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>第三章 最短路径讲义</dc:title>
      <dc:creator>授课教师</dc:creator>
    </cp:coreProperties>"""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("word/document.xml", doc_xml)
        zf.writestr("docProps/core.xml", core_xml)
        zf.writestr("word/media/image1.png", _make_png_bytes((200, 120), (220, 230, 245)))
    return path


def test_markdown_inspect_extract_images_and_append(tmp_path: Path) -> None:
    src_dir = tmp_path / "src"
    src_dir.mkdir()
    img_path = src_dir / "diagram.png"
    img_path.write_bytes(_make_png_bytes((240, 160), (210, 225, 240)))

    md_file = src_dir / "ch01-sorting.md"
    md_file.write_text(
        "---\n"
        "title: 排序算法精讲\n"
        "author: 助教\n"
        "---\n\n"
        "# 排序算法精讲\n\n"
        "## 1. 键索引计数\n\n"
        "时间复杂度为 $O(N + R)$，稳定排序。\n\n"
        "![示意](diagram.png)\n",
        encoding="utf-8",
    )

    report = inspect_material(md_file)
    assert report.title == "排序算法精讲"
    assert report.source_kind == "single_chapter"
    assert report.page_count == 1

    books_dir = tmp_path / "books"
    meta = extract_book(
        md_file,
        books_dir=books_dir,
        subject="数据结构与算法",
        ocr_mode="off",
    )
    assert meta.title == "排序算法精讲"
    assert meta.file_name == "ch01-sorting.md"
    assert meta.source_kind == "single_chapter"
    assert len(meta.chapters) == 1
    assert len(meta.chapters[0].figures) == 1
    assert (books_dir / meta.slug / meta.chapters[0].figures[0]).exists()

    ch_md = (books_dir / meta.slug / "chapters" / "ch01.md").read_text(encoding="utf-8")
    assert "键索引计数" in ch_md

    # Append a Markdown supplement and verify smart-merge matcher also understands .md
    sup_md = src_dir / "ch01-sorting-习题补充.md"
    sup_md.write_text(
        "# 排序算法精讲 习题补充\n\n键索引计数手算例题与稳定性验证。\n",
        encoding="utf-8",
    )
    decision = find_merge_target(
        sup_md,
        subject="数据结构与算法",
        course="",
        books_dir=books_dir,
        notes_dir=tmp_path / "notes",
    )
    assert decision.should_merge and decision.target_slug == meta.slug

    updated_meta, sup = append_material_to_book(
        slug=meta.slug,
        file_path=sup_md,
        books_dir=books_dir,
        notes_dir=tmp_path / "notes",
        ocr_mode="off",
    )
    assert len(updated_meta.supplements) == 1
    assert sup.file_name == "ch01-sorting-习题补充.md"
    sup_text = (books_dir / meta.slug / sup.dump_rel).read_text(encoding="utf-8")
    assert "手算例题" in sup_text


def test_docx_ipynb_html_txt_csv_tex_and_image_extraction(tmp_path: Path) -> None:
    books_dir = tmp_path / "books"

    # 1. DOCX with heading, table, and embedded image
    docx_file = _make_minimal_docx(tmp_path / "shortest-path.docx")
    docx_meta = extract_book(docx_file, books_dir=books_dir, subject="算法", ocr_mode="off")
    assert docx_meta.title == "第三章 最短路径讲义"
    assert docx_meta.author == "授课教师"
    docx_dump = (books_dir / docx_meta.slug / "chapters" / "ch01.md").read_text(encoding="utf-8")
    assert "Bellman-Ford" in docx_dump
    assert "| 算法 | 负边支持 |" in docx_dump

    # 2. Jupyter Notebook (.ipynb) with markdown, code, text output, and PNG output
    png_b64 = base64.b64encode(_make_png_bytes((220, 140), (190, 210, 235))).decode("ascii")
    nb_file = tmp_path / "linear_regression.ipynb"
    nb_file.write_text(
        json.dumps(
            {
                "metadata": {"language_info": {"name": "python"}},
                "cells": [
                    {"cell_type": "markdown", "source": ["# 线性回归实验\n", "最小二乘法推导。"]},
                    {
                        "cell_type": "code",
                        "source": ["import numpy as np\n", "print(1 + 1)"],
                        "outputs": [
                            {"output_type": "stream", "text": ["2\n"]},
                            {"output_type": "display_data", "data": {"image/png": png_b64}},
                        ],
                    },
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    nb_meta = extract_book(nb_file, books_dir=books_dir, subject="机器学习", ocr_mode="off")
    assert nb_meta.title == "线性回归实验"
    nb_dump = (books_dir / nb_meta.slug / "chapters" / "ch01.md").read_text(encoding="utf-8")
    assert "```python" in nb_dump and "print(1 + 1)" in nb_dump

    # 3. HTML page
    html_file = tmp_path / "tcp.html"
    html_file.write_text(
        "<html><head><title>TCP 拥塞控制</title><style>body{color:red}</style></head>"
        "<body><h1>慢启动</h1><p>cwnd 指数增长。</p><script>alert(1)</script></body></html>",
        encoding="utf-8",
    )
    html_meta = extract_book(html_file, books_dir=books_dir, subject="计算机网络", ocr_mode="off")
    assert html_meta.title == "TCP 拥塞控制"
    html_dump = (books_dir / html_meta.slug / "chapters" / "ch01.md").read_text(encoding="utf-8")
    assert "cwnd 指数增长" in html_dump and "alert(1)" not in html_dump

    # 4. GBK-encoded TXT + CSV + LaTeX
    txt_file = tmp_path / "gbk_notes.txt"
    txt_file.write_bytes("操作系统进程调度要点：时间片轮转与多级反馈队列。".encode("gb18030"))
    txt_meta = extract_book(txt_file, books_dir=books_dir, subject="操作系统", ocr_mode="off")
    assert "时间片轮转" in (books_dir / txt_meta.slug / "chapters" / "ch01.md").read_text(encoding="utf-8")

    csv_file = tmp_path / "complexity.csv"
    csv_file.write_text("算法,时间复杂度\n快排,O(n log n)\n归并,O(n log n)\n", encoding="utf-8")
    csv_meta = extract_book(csv_file, books_dir=books_dir, subject="算法", ocr_mode="off")
    assert "| 快排 | O(n log n) |" in (books_dir / csv_meta.slug / "chapters" / "ch01.md").read_text(encoding="utf-8")

    tex_file = tmp_path / "calculus.tex"
    tex_file.write_text(
        "\\documentclass{article}\n\\title{中值定理}\n\\begin{document}\n"
        "\\section{拉格朗日中值定理}\n$f(b)-f(a)=f'(\\xi)(b-a)$\n\\end{document}\n",
        encoding="utf-8",
    )
    tex_meta = extract_book(tex_file, books_dir=books_dir, subject="高等数学", ocr_mode="off")
    assert tex_meta.title == "中值定理"

    # 5. Image (.png) with ocr_mode="off" still produces rendered page_0001.png for visual inspection
    photo_file = tmp_path / "whiteboard.png"
    photo_file.write_bytes(_make_png_bytes((320, 200), (255, 255, 255)))
    img_meta = extract_book(photo_file, books_dir=books_dir, subject="线性代数", ocr_mode="off")
    assert img_meta.page_count == 1
    assert img_meta.chapters[0].page_images == ["pages/page_0001.png"]
    assert (books_dir / img_meta.slug / "pages" / "page_0001.png").exists()


def test_folder_materials_validation_and_api_link_markdown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Byte validation rejects spoofed binary .md and bad .docx, accepts clean .md
    assert validate_material_bytes("notes.md", b"# Hello\nworld") == ("notes.md", ".md")
    with pytest.raises(ValueError):
        validate_material_bytes("fake.md", b"\x00\x01\x02\x03")
    with pytest.raises(ValueError):
        validate_material_bytes("bad.docx", b"not-a-zip")

    # Folder scanner finds .md, .docx, .txt, .ipynb, .png while skipping hidden/temp files
    folder = tmp_path / "course_files"
    (folder / "sub").mkdir(parents=True)
    (folder / "lecture1.md").write_text("# Lecture 1\n", encoding="utf-8")
    (folder / "sub" / "notes.txt").write_text("notes", encoding="utf-8")
    (folder / "sub" / "board.png").write_bytes(_make_png_bytes())
    (folder / ".hidden.md").write_text("skip", encoding="utf-8")
    (folder / "~$temp.docx").write_bytes(b"skip")
    (folder / "binary.exe").write_bytes(b"MZ")

    found_names = [Path(p).name for p in _folder_materials(folder)]
    assert found_names == ["lecture1.md", "board.png", "notes.txt"]

    # Isolated FastAPI app test: POST /api/books/link accepts a .md file cleanly
    monkeypatch.setenv("STUDY_PROJECT_ROOT", str(tmp_path / "proj"))
    for k in ("OBSIDIAN_VAULT_PATH", "OBSIDIAN_VAULT_NAME", "OBSIDIAN_SUBDIR"):
        monkeypatch.delenv(k, raising=False)
    proj = tmp_path / "proj"
    vault = proj / "vault"
    (vault / ".obsidian").mkdir(parents=True)
    (proj / ".study-config.json").write_text(
        json.dumps(
            {
                "obsidian_vault_path": str(vault),
                "obsidian_vault_name": "TestVault",
                "obsidian_subdir": "AI复习笔记",
                "storage_mode": "obsidian_direct",
                "auto_sync_obsidian": True,
            }
        ),
        encoding="utf-8",
    )

    client = TestClient(create_app())
    resp = client.post(
        "/api/books/link-batch",
        json={
            "paths": [str(folder / "lecture1.md")],
            "subject": "数据结构与算法",
            "ocr_mode": "off",
            "smart_merge": False,
            "auto_generate": False,
        },
    )
    assert resp.status_code == 202, resp.text
    payload = resp.json()
    assert len(payload["jobs"]) == 1
    assert payload["jobs"][0]["file_name"] == "lecture1.md"

    # Also verify direct multipart upload accepts .md cleanly
    up_resp = client.post(
        "/api/books/upload",
        data={"subject": "数据结构与算法", "ocr_mode": "off"},
        files={"file": ("handout.md", b"# Handout\n\nDFS & BFS summary.\n", "text/markdown")},
    )
    assert up_resp.status_code == 200, up_resp.text
    assert up_resp.json()["book"]["file_name"] == "handout.md"


def test_soffice_env_provides_macos_cjk_fontconfig(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import sys

    from ai_learning.pdf_pipeline.pptx_extractor import _build_soffice_env

    monkeypatch.delenv("FONTCONFIG_FILE", raising=False)
    monkeypatch.setattr(sys, "platform", "darwin")
    env = _build_soffice_env(tmp_path)
    fc_file = Path(env["FONTCONFIG_FILE"])
    assert fc_file.is_file()
    xml_text = fc_file.read_text(encoding="utf-8")
    assert "PingFang SC" in xml_text
    assert "微软雅黑" in xml_text
    assert "com_apple_MobileAsset_Font8" in xml_text
