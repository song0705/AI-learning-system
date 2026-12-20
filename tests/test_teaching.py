import pytest

from ai_learning.agents.drivers import _WRITING_QUALITY_COMPACT, _WRITING_QUALITY_RULE
from ai_learning.llm.client import SYSTEM_PROMPT, extract_canvas_markdown
from ai_learning.teaching import TEACHING_RULE


def test_shared_teaching_guidance():
    for prompt in (_WRITING_QUALITY_COMPACT, _WRITING_QUALITY_RULE, SYSTEM_PROMPT):
        assert TEACHING_RULE in prompt
        assert "```algo-viz" in prompt
        assert "shortest_path_compare" in prompt
        assert "```visual-html" in prompt


@pytest.mark.parametrize("outer", ["```", "````"])
def test_canvas_diagram_followed_by_quiz(outer):
    note = (
        "# 关系\n"
        "```mermaid\ngraph LR\nA-->B\n```\n"
        "```algo-viz\npreset: key_indexed_counting\ninput: [d, a, c]\n```\n"
        "```sql\nSELECT 1\n```\n"
        "> [!question]- 题目\n> 答案"
    )
    message = f"说明\n{outer}canvas\n{note}\n"
    assert extract_canvas_markdown(message) is None
    assert extract_canvas_markdown(message + outer + "\n附言") == note


def test_long_note_preserves_selected_section():
    from ai_learning.llm.client import _note_context

    note = "# 本章\n" + "甲" * 9000 + "\n### 例题\n每人只属于一个系。\n按学号拆表。\n### 附录\n" + "乙" * 9000
    focused = _note_context(note, "按学号拆表", "分步讲解")
    assert "每人只属于一个系" in focused
    assert focused.startswith("# 本章") and "乙" in focused
    assert _note_context("短笔记", "笔记", "讲解") == "短笔记"


def test_chapter_explanation_uses_chapter_scope():
    from ai_learning.agents.context_router import _is_chapter_wide_request

    assert _is_chapter_wide_request("用实例和图解讲透本章难点")
    assert _is_chapter_wide_request("用实例和图解讲透本节难点")
    assert not _is_chapter_wide_request("请换一个具体情境解释选中内容")


def test_slides_first_and_coverage_rule():
    from ai_learning.teaching import get_subject_supplement_path

    for prompt in (_WRITING_QUALITY_COMPACT, _WRITING_QUALITY_RULE, SYSTEM_PROMPT):
        assert "PPT 优先" in prompt
        assert "PPT 没讲的不写" in prompt
        assert "逐项对照正文补漏" in prompt
        assert "未核对范围" in prompt
        assert "5–10 行" in prompt
        assert "union_find" in prompt and "visual-html" in prompt
        assert "先核对可用教材" not in prompt
        assert "Chen 记法" not in prompt
        assert "方法签名" not in prompt

    assert get_subject_supplement_path("数据库系统") == ".agents/skills/pdf-review-notes/references/subjects/database.md"
    assert get_subject_supplement_path("数据结构与算法") is None


def test_course_excerpts_prioritize_slides_and_include_late_lectures(tmp_path):
    from ai_learning.agents.drivers import _course_excerpts, _course_excerpt

    materials = []
    for i in range(16):
        name = f"{i}.md"
        (tmp_path / name).write_text(f"要点{i}。" + "甲" * 3000 + f"末尾{i}。", encoding="utf-8")
        materials.append({
            "title": "数据库教材" if i == 0 else f"第{i}讲",
            "source_kind": "textbook" if i == 0 else "slides",
            "chapters": [{"dump_path": name}],
        })
    materials[0]["supplements"] = [
        {"title": "事务隔离", "source_kind": "slides", "dump_path": "extra.md"}
    ]
    (tmp_path / "extra.md").write_text("补充例题", encoding="utf-8")
    whole = _course_excerpts(materials, "这门课数据库全课复习", tmp_path)
    assert "补充例题" in whole and "末尾15。" in whole and "要点0。" not in whole
    assert "节选" in whole
    assert "补充例题" in _course_excerpts(materials, "事务隔离", tmp_path)
    long_text = "开头" + "甲" * 6500 + "事务隔离" + "乙" * 2000 + "末尾"
    excerpt = _course_excerpt(long_text, 1200, "事务隔离")
    assert len(excerpt) <= 1200
    assert all(term in excerpt for term in ("开头", "事务隔离", "末尾"))
