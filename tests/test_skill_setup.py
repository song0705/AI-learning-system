"""Tests verifying cross-terminal Skill setup, docs, and clean `uv run study` CLI execution."""

from __future__ import annotations

import subprocess
from pathlib import Path

from ai_learning.config import get_project_root


def test_skill_and_agent_entry_files_exist() -> None:
    root = get_project_root()

    skill_md = root / ".agents" / "skills" / "pdf-review-notes" / "SKILL.md"
    adaptive_modes = (
        root / ".agents" / "skills" / "pdf-review-notes" / "references" / "adaptive-modes.md"
    )
    note_template = (
        root / ".agents" / "skills" / "pdf-review-notes" / "references" / "note-template.md"
    )
    interactive_diagrams = (
        root / ".agents" / "skills" / "pdf-review-notes" / "references" / "interactive-diagrams.md"
    )
    db_subject = (
        root / ".agents" / "skills" / "pdf-review-notes" / "references" / "subjects" / "database.md"
    )
    cli_ref = root / ".agents" / "skills" / "pdf-review-notes" / "references" / "cli-reference.md"
    claude_skill = root / ".claude" / "skills" / "pdf-review-notes"

    for path in (
        skill_md,
        adaptive_modes,
        note_template,
        interactive_diagrams,
        db_subject,
        cli_ref,
        root / "AGENTS.md",
        root / "CLAUDE.md",
        root / "GEMINI.md",
    ):
        assert path.exists() and path.is_file(), f"Missing required file: {path}"
        assert path.read_text(encoding="utf-8").strip(), f"File is empty: {path}"

    # Verify Claude Code skill discovery symlink/directory points to valid skill & references
    assert claude_skill.exists(), f"Missing Claude skill link: {claude_skill}"
    assert (claude_skill / "SKILL.md").exists(), "Claude skill link does not resolve to SKILL.md"
    assert (claude_skill / "SKILL.md").resolve() == skill_md.resolve()
    assert (claude_skill / "references" / "adaptive-modes.md").resolve() == adaptive_modes.resolve()
    assert (claude_skill / "references" / "subjects" / "database.md").resolve() == db_subject.resolve()

    adaptive_text = adaptive_modes.read_text(encoding="utf-8")
    for mode_name in ("slides", "single_chapter", "textbook", "Append & Merge"):
        assert mode_name in adaptive_text, f"Missing mode `{mode_name}` in adaptive-modes.md"
    assert "模式 4" in adaptive_text
    assert "> [!warning] 补充考点" in adaptive_text
    assert "note-template.md" in adaptive_text
    assert "## 引用资料" in adaptive_text
    assert "精确 `(Slide N)` 溯源" not in adaptive_text
    assert "Why（动机痛点）→ What" not in adaptive_text
    assert "模块过渡句" not in adaptive_text

    skill_text = skill_md.read_text(encoding="utf-8")
    assert "name: pdf-review-notes" in skill_text
    assert "uv run study" in skill_text
    assert "adaptive-modes.md" in skill_text
    assert "note-template.md" in skill_text
    assert "interactive-diagrams.md" in skill_text
    assert "subjects/database.md" in skill_text
    assert "PPT 没讲的不写" in skill_text
    assert "study append" in skill_text
    assert "study rollback" in skill_text
    assert "Why（动机痛点）→ What" not in skill_text
    assert "模块过渡句" not in skill_text

    # Single source of truth: note-template.md holds full writing & code standards
    note_tpl_text = note_template.read_text(encoding="utf-8")
    for key in (
        "PPT 没讲的不写",
        "知识点总结框架",
        "一题一义",
        "禁止自造术语",
        "5–10 行",
        "> [!example]- 完整可运行代码",
        "正文零页码干扰",
        "## 引用资料",
    ):
        assert key in note_tpl_text, f"Missing `{key}` in note-template.md"
    # Course-specific database/Java patches must stay out of global docs
    for leaked_patch in ("Chen 记法", "全体候选码", "不把基数藏在关系定义中", "方法签名"):
        assert leaked_patch not in note_tpl_text, f"Subject patch `{leaked_patch}` leaked into note-template.md"
        assert leaked_patch not in skill_text, f"Subject patch `{leaked_patch}` leaked into SKILL.md"

    db_text = db_subject.read_text(encoding="utf-8")
    for db_term in ("Chen 记法", "全体候选码", "基数、度分别列项", "位置下标"):
        assert db_term in db_text, f"Missing `{db_term}` in subjects/database.md"

    viz_text = interactive_diagrams.read_text(encoding="utf-8")
    for viz_term in (
        "320–450px",
        "480px",
        "1–2 行",
        "左右分栏横排",
        "坐标固定",
        "平滑过渡",
        "每步只变一处",
        "4 种语义色",
        "正确写法 / 错误写法",
        "union_find",
        "heap_sort",
        "floyd_warshall",
        "shortest_path_compare",
    ):
        assert viz_term in viz_text, f"Missing `{viz_term}` in interactive-diagrams.md"

    cli_ref_text = cli_ref.read_text(encoding="utf-8")
    for cmd_doc in ("study append", "study history", "study rollback"):
        assert cmd_doc in cli_ref_text, f"Missing `{cmd_doc}` documentation in cli-reference.md"


def test_cli_study_help_clean_exit_and_zero_future_warnings() -> None:
    root = get_project_root()
    proc = subprocess.run(
        ["uv", "run", "study", "--help"],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )

    assert proc.returncode == 0, f"study --help failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    combined = proc.stdout + "\n" + proc.stderr
    assert "FutureWarning" not in combined, f"Unexpected FutureWarning in CLI output:\n{combined}"

    for subcommand in (
        "agents",
        "obsidian",
        "inspect",
        "parse",
        "append",
        "history",
        "rollback",
        "set-subject",
        "list",
        "chapter",
        "save-note",
        "build-moc",
        "sync-obsidian",
        "config",
        "serve",
    ):
        assert subcommand in proc.stdout, f"Subcommand '{subcommand}' missing from `study --help`"


def test_discipline_templates_exist_and_include_user_notes_block() -> None:
    root = get_project_root()
    templates_dir = root / ".agents" / "skills" / "pdf-review-notes" / "references" / "templates"
    claude_templates_dir = (
        root / ".claude" / "skills" / "pdf-review-notes" / "references" / "templates"
    )

    for profile in ("stem_math", "cs_engineering", "concept_memory"):
        tpl_path = templates_dir / f"{profile}.md"
        assert tpl_path.exists() and tpl_path.is_file(), f"Missing discipline template: {tpl_path}"
        text = tpl_path.read_text(encoding="utf-8")
        assert text.strip(), f"Template is empty: {tpl_path}"
        assert "subject:" in text, f"Missing `subject:` frontmatter field in {tpl_path}"
        assert f"template_profile: {profile}" in text, f"Missing template_profile in {tpl_path}"
        assert "mastery:" in text, f"Missing `mastery:` field in {tpl_path}"
        assert "## 个人批注与错题补充" in text, f"Missing handwritten notes heading in {tpl_path}"
        assert "<!-- user-notes:start -->" in text, f"Missing user-notes:start in {tpl_path}"
        assert "<!-- user-notes:end -->" in text, f"Missing user-notes:end in {tpl_path}"
        assert "note-template.md" in text, f"Missing single-source link to note-template.md in {tpl_path}"
        assert "非核心拓展" not in text, f"Contradictory non-core extension block left in {tpl_path}"
        assert "Why（动机痛点）→ What" not in text, f"Leftover essay narrative in {tpl_path}"
        assert "模块过渡句" not in text, f"Leftover transition directive in {tpl_path}"

        # Claude symlink must expose the exact same template files
        claude_tpl = claude_templates_dir / f"{profile}.md"
        assert claude_tpl.exists() and claude_tpl.resolve() == tpl_path.resolve()


def test_cli_parse_and_set_subject_help_expose_taxonomy_options() -> None:
    root = get_project_root()
    for subcmd in ("parse", "set-subject"):
        proc = subprocess.run(
            ["uv", "run", "study", subcmd, "--help"],
            cwd=str(root),
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
        assert (
            proc.returncode == 0
        ), f"study {subcmd} --help failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        combined = proc.stdout + "\n" + proc.stderr
        assert "FutureWarning" not in combined, f"FutureWarning in `study {subcmd} --help`:\n{combined}"
        for flag in ("--subject", "--course", "--template"):
            assert flag in proc.stdout, f"Flag `{flag}` missing from `study {subcmd} --help`"

    sync_proc = subprocess.run(
        ["uv", "run", "study", "sync-obsidian", "--help"],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert sync_proc.returncode == 0
    assert "--preserve-user-edits" in sync_proc.stdout
    assert "--overwrite" in sync_proc.stdout

    # Verify `--kind` on `study parse --help`, plus `study agents --help` and `study obsidian --help`
    parse_proc = subprocess.run(
        ["uv", "run", "study", "parse", "--help"],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert parse_proc.returncode == 0
    assert "--kind" in parse_proc.stdout

    agents_proc = subprocess.run(
        ["uv", "run", "study", "agents", "--help"],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert agents_proc.returncode == 0
    assert "FutureWarning" not in (agents_proc.stdout + agents_proc.stderr)
    assert "--json" in agents_proc.stdout

    obsidian_proc = subprocess.run(
        ["uv", "run", "study", "obsidian", "--help"],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert obsidian_proc.returncode == 0
    assert "FutureWarning" not in (obsidian_proc.stdout + obsidian_proc.stderr)
    for obsidian_subcmd in ("status", "connect", "open"):
        assert obsidian_subcmd in obsidian_proc.stdout

    # Verify V2 CLI subcommands: `study append --help`, `study history --help`, `study rollback --help`
    for subcmd, expected_flags in (
        ("append", ("--chapter", "--ocr", "--render-pages")),
        ("history", ("--json",)),
        ("rollback", ("book", "filename", "snapshot_id")),
    ):
        sub_proc = subprocess.run(
            ["uv", "run", "study", subcmd, "--help"],
            cwd=str(root),
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
        assert (
            sub_proc.returncode == 0
        ), f"study {subcmd} --help failed:\nSTDOUT:\n{sub_proc.stdout}\nSTDERR:\n{sub_proc.stderr}"
        combined_sub = sub_proc.stdout + "\n" + sub_proc.stderr
        assert "FutureWarning" not in combined_sub, f"FutureWarning in `study {subcmd} --help`:\n{combined_sub}"
        for expected in expected_flags:
            assert expected in sub_proc.stdout, f"`{expected}` missing from `study {subcmd} --help`"
