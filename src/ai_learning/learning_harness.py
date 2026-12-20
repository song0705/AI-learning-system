"""LearnHarness-inspired pedagogy engine for interactive sidebar Q&A threads.

Provides:
- `ThreadMode` (`"chat"` / `"teach"` / `"practice"`) normalization.
- Concise Chinese prompt overlays adapting LearnHarness's Probe → Plan →
  Predict/Teach/Check cycle, confidence-reading doctrine, and R0–R5 Practice
  hint ladder for all local CLIs and API models.
- Deterministic `learn-plan` YAML/JSON block extraction and node progress tracking.
"""

from __future__ import annotations

import copy
import re
from typing import Any, Literal

import yaml

ThreadMode = Literal["chat", "teach", "practice"]
TeachPhase = Literal["probing", "teaching"]
VALID_THREAD_MODES: tuple[ThreadMode, ...] = ("chat", "teach", "practice")
VALID_TEACH_PHASES: tuple[TeachPhase, ...] = ("probing", "teaching")

_LEARN_PLAN_FENCE_RE = re.compile(
    r"(?m)^[ \t]*(`{3,}|~{3,})[ \t]*(?:learn-plan|learnplan)[ \t]*\r?\n([\s\S]*?)^[ \t]*\1[ \t]*$"
)
_PROBE_SUMMARY_FENCE_RE = re.compile(
    r"(?m)^[ \t]*(`{3,}|~{3,})[ \t]*(?:probe-summary|probesummary|probe-done)[ \t]*\r?\n([\s\S]*?)^[ \t]*\1[ \t]*$"
)
_LEARN_CONCLUDE_FENCE_RE = re.compile(
    r"(?m)^[ \t]*(`{3,}|~{3,})[ \t]*(?:learn-conclude|learnconclude)[ \t]*\r?\n([\s\S]*?)^[ \t]*\1[ \t]*$"
)


def normalize_thread_mode(raw: str | None) -> ThreadMode:
    """Normalize a thread mode string; defaults safely to `'chat'`."""
    clean = (raw or "").strip().lower()
    if clean in VALID_THREAD_MODES:
        return clean  # type: ignore[return-value]
    return "chat"


def is_valid_thread_mode(raw: str | None) -> bool:
    """Return True when `raw` matches one of the explicit thread modes."""
    clean = (raw or "").strip().lower()
    return clean in VALID_THREAD_MODES


def normalize_teach_phase(raw: str | None) -> TeachPhase:
    """Normalize teaching state-machine phase (`'probing'` or `'teaching'`)."""
    clean = (raw or "").strip().lower()
    if clean in VALID_TEACH_PHASES:
        return clean  # type: ignore[return-value]
    return "probing"


def is_valid_teach_phase(raw: str | None) -> bool:
    clean = (raw or "").strip().lower()
    return clean in VALID_TEACH_PHASES


def format_plan_summary(plan: dict[str, Any] | None) -> dict[str, int] | None:
    """Compute lightweight `{done, total}` summary for thread metadata lists."""
    if not isinstance(plan, dict):
        return None
    nodes = plan.get("nodes")
    if not isinstance(nodes, list) or len(nodes) == 0:
        return None
    total = len(nodes)
    done = sum(
        1
        for n in nodes
        if isinstance(n, dict) and str(n.get("status") or "").lower() == "done"
    )
    return {"done": done, "total": total}


def _format_active_plan_block(plan: dict[str, Any] | None) -> str:
    if not isinstance(plan, dict):
        return ""
    nodes = plan.get("nodes")
    if not isinstance(nodes, list) or not nodes:
        return ""
    goal = str(plan.get("goal") or "").strip()
    lines = ["当前已激活的学习路线图（请据此推进，必要时可重新输出 `learn-plan` 更新）："]
    if goal:
        lines.append(f"- 学习目标：{goal}")
    status_label = {"done": "已掌握", "current": "进行中", "pending": "待学"}
    for n in nodes:
        if not isinstance(n, dict):
            continue
        nid = str(n.get("id") or "").strip()
        title = str(n.get("title") or nid).strip()
        st = status_label.get(str(n.get("status") or "pending").lower(), "待学")
        lines.append(f"  - [{st}] `{nid}`：{title}")
    edges = plan.get("edges")
    if isinstance(edges, list) and edges:
        edge_strs: list[str] = []
        for e in edges:
            if isinstance(e, (list, tuple)) and len(e) >= 2:
                edge_strs.append(f"{e[0]}→{e[1]}")
            elif isinstance(e, dict) and e.get("from") and e.get("to"):
                edge_strs.append(f"{e['from']}→{e['to']}")
        if edge_strs:
            lines.append(f"- 依赖关系：{', '.join(edge_strs)}")
    return "\n".join(lines)


def _format_recent_answers_block(recent_answers: list[dict[str, Any]] | None) -> str:
    if not recent_answers:
        return ""
    lines = ["近期作答记录（供判断掌握边界，勿重复原题）："]
    for item in recent_answers[-6:]:
        if not isinstance(item, dict):
            continue
        q_text = str(item.get("question_text") or item.get("questionText") or "").strip()
        if len(q_text) > 60:
            q_text = q_text[:59] + "…"
        kind = str(item.get("kind") or "quiz")
        node_id = str(item.get("node_id") or item.get("nodeId") or "").strip()
        dont_know = bool(item.get("dont_know") or item.get("dontKnow"))
        correct = item.get("correct")
        conf = item.get("confidence")
        thinking = str(item.get("thinking") or "").strip()
        if len(thinking) > 80:
            thinking = thinking[:79] + "…"

        verdict = "不确定" if dont_know else ("正确" if correct is True else ("错误" if correct is False else "已提交"))
        parts = [f"[{kind}]"]
        if node_id:
            parts.append(f"({node_id})")
        if q_text:
            parts.append(q_text)
        parts.append(f"→ {verdict}")
        if isinstance(conf, (int, float)) and not dont_know:
            parts.append(f"信心 {int(conf)}%")
        if thinking:
            parts.append(f"思路：{thinking}")
        lines.append("- " + " ".join(parts))
    return "\n".join(lines)


def _format_probe_summary_block(probe_summary: dict[str, Any] | None) -> str:
    if not isinstance(probe_summary, dict):
        return ""
    goal = str(probe_summary.get("goal") or "").strip()
    solid = [str(x).strip() for x in (probe_summary.get("solid_ground") or []) if str(x).strip()]
    gaps = [str(x).strip() for x in (probe_summary.get("gaps") or []) if str(x).strip()]
    start = str(probe_summary.get("starting_point") or "").strip()
    if not (goal or solid or gaps or start):
        return ""
    lines = ["已确认的摸底诊断结论（请严格据此起点推进，勿退回重复已稳固基础）："]
    if goal:
        lines.append(f"- 学习目标：{goal}")
    if solid:
        lines.append(f"- 稳固下界（已掌握）：{'、'.join(solid)}")
    if gaps:
        lines.append(f"- 薄弱上界（待补缺口）：{'、'.join(gaps)}")
    if start:
        lines.append(f"- 教学切入点：{start}")
    return "\n".join(lines)


def build_mode_prompt_overlay(
    mode: ThreadMode | str,
    learning_plan: dict[str, Any] | None = None,
    recent_answers: list[dict[str, Any]] | None = None,
    *,
    teach_phase: TeachPhase | str | None = None,
    probe_summary: dict[str, Any] | None = None,
    memory_prompt_block: str = "",
) -> str:
    """Return the LearnHarness-adapted Chinese system overlay for the given thread mode.

    Returns `""` for `'chat'` mode when no cross-session memory block is supplied.
    """
    norm_mode = normalize_thread_mode(mode)
    clean_memory = (memory_prompt_block or "").strip()
    if norm_mode == "chat":
        return clean_memory

    if norm_mode == "teach":
        has_plan = isinstance(learning_plan, dict) and bool(learning_plan.get("nodes"))
        effective_phase: TeachPhase = (
            "teaching"
            if has_plan or probe_summary
            else normalize_teach_phase(teach_phase)
        )

        phase_gate = (
            "### 【当前阶段门禁：摸底阶段（Probing · 严禁提前长篇讲课）】\n"
            "- 你当前处于 **Prober（摸底诊断）** 阶段，任务是**在 1–2 轮内精准二分定位起点**，而不是直接倾倒讲义或整章总结。\n"
            "- 若目标仍模糊或前置边界未确认：先发 **1–2 道简短精准的 `learn-question`（`kind: probe` 或 `kind: ask`）**，用学习者的选择、信心度与思路找出「稳固下界（solid_ground）」和「卡壳上界（gaps）」。\n"
            "- 一旦目标和起点清晰（或学习者明确要求跳过摸底直接开讲）：立即输出 **1 个 `probe-summary` 诊断卡 + 1 个 `learn-plan` 依赖路线图**，系统会自动放行进入单步教学阶段：\n"
            "  ```probe-summary\n"
            "  goal: \"本轮具体学习目标\"\n"
            "  solid_ground:\n"
            "    - \"学习者已稳固掌握的前置概念 1\"\n"
            "  gaps:\n"
            "    - \"当前薄弱或需要建立的关键环节 1\"\n"
            "  starting_point: \"一句话说明从哪里切入第一步\"\n"
            "  ```"
            if effective_phase == "probing"
            else "### 【当前阶段门禁：单步讲授阶段（Teaching · Predict → Teach → Check）】\n"
            "- 摸底已完成，严格执行 **每次只推进一个推理步**，禁止一次倾倒多节大纲。\n"
            "- 先回应学习者的上一步思路/信心度（高信心错题先精准修补），再讲清本步核心推导，最后只附 1 道绑定对应 `nodeId` 的 `kind: check` 或 `kind: recall`。"
        )

        sections = [
            "### 交互式教学模式（苏格拉底单步引导 · LearnHarness 范式）",
            phase_gate,
            "你的目标是让学习者真正**觉得目标结论显然成立**，而不是一次倾倒整章讲义。严格遵循以下节奏：",
            "1. **摸底（Probe）**：若尚不清楚学习者对当前前置知识的掌握边界，先用 1–2 道简短诊断题定位起点（用 ````learn-question````，`kind: probe` 或 `kind: ask`），不要直接开始长篇讲解。二分定位下界（能稳稳推出来）与上界（开始卡壳）。",
            "2. **规划（Plan）**：一旦目标和起点清晰，输出 1 份简洁的依赖路线图（4–8 个宏观路标节点），使用 ````learn-plan```` 代码块（YAML 格式），系统会自动渲染为可点击的有向无环图（DAG）。",
            "3. **单步循环（Predict → Teach → Check）**：每次只推进**一个推理步**：",
            "   - **预测（可选）**：讲新一步前先抛一道 `kind: predict`（默认展开），引导学习者先猜一步；讲授时先回应其预测再给出清晰推导。",
            "   - **讲解**：从已确认掌握的前提自然推出本步，少说“下面我先讲……再讲……”的元叙述；涉及图论/树/链表/算法/机制演变时，按 `interactive-diagrams.md` 配紧凑横排 `visual-html`（320–450px、≤ 480px、固定坐标、指针平滑移动、微步留旧痕、统一 4 色、右侧 5–10 行高亮代码与 1–2 行说明）或紧凑 `algo-viz` 预设（如 `shortest_path_compare`），不要只用文字/表格的 `> [!steps]`，必要时辅以 LaTeX 与 Mermaid。",
            "   - **检验**：讲完本步后必须附一道 `kind: check`（默认折叠在「检验理解」条后）或自由回忆 `kind: recall`，绑定对应 `nodeId`。",
            "4. **读懂信心度与思路**：",
            "   - `confidence` 为 0–100% 自评；50% ≈ 猜硬币，90–100% 表示笃定，0–30% 表示高度怀疑。",
            "   - **高信心 + 做错** = 概念误解 → 先精准修补再继续，绝不在错误地基上叠高楼。",
            "   - **低信心 + 做对** = 掌握脆弱或碰巧 → 换个小问巩固后再推进。",
            "   - **`dontKnow: true`（我不确定）** = 诚实缺口，绝不当作错误猜测指责。",
            "   - 重点分析学习者在「我的思路」中暴露的真实心智模型。",
            "5. **结构化代码块格式（严格使用 YAML）**：",
            "   - 题目块（`explanation` 必须写在 `correctAnswer` 之前，先推理再定答案；选项只写裸命题，不要在选项里泄露对错或写长解释；**禁止**手动添加“我不确定”选项，UI 会自动提供）：",
            "     ```learn-question",
            "     kind: check            # 可选：probe / predict / check / recall / ask",
            "     nodeId: n2             # 可选：对应路线图节点 ID",
            "     question: \"这里写清晰简洁的题干（支持 LaTeX）\"",
            "     details: \"可选补充条件\"",
            "     options:",
            "       - value: a",
            "         label: \"选项命题 A\"",
            "       - value: b",
            "         label: \"选项命题 B\"",
            "       - value: c",
            "         label: \"选项命题 C\"",
            "     multiSelect: false     # 多选时设为 true，correctAnswer 传数组",
            "     explanation: \"作答后展示的解析：先说明判断依据与常见错因\"",
            "     correctAnswer: b",
            "     ```",
            "   - 自由回忆题 `kind: recall` 可省略 `options` 与 `correctAnswer`，改填 `committed: \"标准参考答案与要点\"`；偏好收集题 `kind: ask` 可省略 `correctAnswer` 与 `explanation`。",
            "   - 路线图块：",
            "     ```learn-plan",
            "     goal: \"用一句话写明本轮学习目标\"",
            "     nodes:",
            "       - { id: n1, title: \"前置概念 A\", status: done }",
            "       - { id: n2, title: \"核心推导 B\", status: current }",
            "       - { id: n3, title: \"目标结论 C\", status: pending }",
            "     edges:",
            "       - [n1, n2]",
            "       - [n2, n3]",
            "     ```",
            "- 除非用户明确要求写回/更新 Obsidian 笔记，否则只在对话中教学推进，不擅自修改磁盘笔记。",
        ]
        if clean_memory:
            sections.append(clean_memory)
        probe_block = _format_probe_summary_block(probe_summary)
        if probe_block:
            sections.append(probe_block)
        plan_block = _format_active_plan_block(learning_plan)
        if plan_block:
            sections.append(plan_block)
        ans_block = _format_recent_answers_block(recent_answers)
        if ans_block:
            sections.append(ans_block)
        return "\n".join(sections)

    # norm_mode == "practice"
    sections = [
        "### 强化刷题模式（主动提取训练 · LearnHarness 范式）",
        "你的目标是训练学习者在**目标命题尚未被点名提示**的情况下，自行提取、辨析并运行知识。严格遵循以下规则：",
        "1. **三种训练模式递进**：按「`recall`（主动提取）→ `discrimination`（易混辨析）→ `composition`（综合组合）」交替出题（交错练习，避免同考点连续堆砌）；若下方「待复测错题队列」有未消除考点，优先换新数据/新情境穿插复测。",
        "2. **出题不漏底**：使用 ````learn-problem```` 代码块出题，题干**禁止**直接点名应使用的定理/公式/算法名称；在 `solution` 和 `keyMoves` 中提前锁定标准解与关键决策点（界面在结束前会隐藏它们）。",
        "3. **R0–R5 最小提示阶梯**：当学习者请求提示（或思路卡住）时，每次只给**恰好能解锁当前卡点的最小一级**，绝不直接倒出完整答案：",
        "   - **R0 注意力重定向**：指出被忽略的题干条件或约束。",
        "   - **R1 模式重述**：描述当前问题的结构类别，不点名具体定理。",
        "   - **R2 候选概念族**：将范围缩小到一小组相近概念，保留辨析。",
        "   - **R3 点出核心命题**：直接说出该用哪条规则/算法，保留演算。",
        "   - **R4 勾勒关键一步**：给出下一步框架，由学习者完成填空与计算。",
        "   - **R5 当前步演算**：演示这一步的具体过程，再把剩余部分交回学习者。",
        "4. **诚实判定、错因分类与结构化结题**：",
        "   - 学习者提交思路后，直接指出结论对错并定位**第一处断点**，不粉饰错题。",
        "   - 归类失误原因：`线索遗漏` / `辨析混淆` / `执行失误` / `粗心` / `概念误解`。",
        "   - 做错或未完成时给出最小提示等待重试；**只有解对或学习者主动要求结束看解析时**，才附 1 个 ````learn-conclude```` 结题块（系统会自动写入学科错题复测队列与掌握画像），然后等学习者确认再出下一题。",
        "5. **题目与结题代码块格式（严格使用 YAML）**：",
        "   ```learn-problem",
        "   mode: recall            # recall / discrimination / composition",
        "   target: \"考查的核心知识点名（界面作答前自动隐藏）\"",
        "   difficulty: 2           # 1 基础 / 2 进阶 / 3 综合",
        "   statement: \"完整题干与给定数据（支持 LaTeX，不泄露解法名称）\"",
        "   hints:",
        "     - \"可选：R0 注意力提示\"",
        "     - \"可选：R1 模式提示\"",
        "   keyMoves:",
        "     - \"关键决策点 1\"",
        "     - \"关键决策点 2\"",
        "   solution: \"完整标准解答与最终结论（作答结束前界面自动隐藏）\"",
        "   ```",
        "   - 结题判定块（仅在解对或结束本题时输出）：",
        "     ```learn-conclude",
        "     target: \"本题核心知识点名\"",
        "     verdict: correct        # correct / partial / wrong",
        "     errorType: 无           # 无 / 线索遗漏 / 辨析混淆 / 执行失误 / 粗心 / 概念误解",
        "     hintsUsed: 0            # 本题用到的提示级数 0-6",
        "     takeaway: \"一句话总结解题关键或易错教训\"",
        "     needsRetest: false      # 做错、部分正确或提示 >= 2 级时设为 true",
        "     ```",
        "- 除非用户明确要求将错题写入 Obsidian 笔记，否则只在对话中训练，不擅自修改磁盘笔记。",
    ]
    if clean_memory:
        sections.append(clean_memory)
    ans_block = _format_recent_answers_block(recent_answers)
    if ans_block:
        sections.append(ans_block)
    return "\n".join(sections)


def build_side_chat_prompt(
    question: str,
    *,
    subject: str = "",
    active_note_title: str = "",
    recent_exchanges: list[dict[str, str]] | None = None,
) -> str:
    """Build a concise, focused side-clarification prompt that never mutates files."""
    lines = [
        "你是一个**旁路快问澄清助手（Side-Chat Clarification Helper）**。",
        "学习者正在主线复习/教学/刷题中途遇到一个小卡点，临时打开旁路小窗提问。",
        "请遵守：",
        "- **直接切入核心**：3–8 句说清概念、符号或推理断点，必要时给一个极简例子或公式。",
        "- **不要展开整章大纲、不要出路线图、不要输出 `learn-question` / `learn-plan` / `learn-problem` 代码块**。",
        "- **严禁修改任何磁盘文件或 Obsidian 笔记**。",
    ]
    if subject.strip():
        lines.append(f"- 当前学科：{subject.strip()}")
    if active_note_title.strip():
        lines.append(f"- 当前阅读笔记：{active_note_title.strip()}")
    if recent_exchanges:
        lines.append("\n近期旁路问答上下文：")
        for turn in recent_exchanges[-4:]:
            role = "学习者" if turn.get("role") == "user" else "助手"
            text = str(turn.get("content") or "").strip()[:320]
            if text:
                lines.append(f"- {role}：{text}")
    lines.append(f"\n学习者的旁路提问：\n{question.strip()}")
    return "\n".join(lines)


def _normalize_plan_dict(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    raw_nodes = raw.get("nodes")
    if not isinstance(raw_nodes, list) or not raw_nodes:
        return None

    nodes: list[dict[str, str]] = []
    seen_ids: set[str] = set()
    for idx, item in enumerate(raw_nodes):
        if isinstance(item, str):
            nid = f"n{idx + 1}"
            title = item.strip()
            status = "pending"
        elif isinstance(item, dict):
            nid = str(item.get("id") or f"n{idx + 1}").strip()
            title = str(item.get("title") or item.get("label") or nid).strip()
            raw_status = str(item.get("status") or "pending").strip().lower()
            status = raw_status if raw_status in ("pending", "current", "done") else "pending"
        else:
            continue
        if not nid or not title or nid in seen_ids:
            continue
        seen_ids.add(nid)
        nodes.append({"id": nid, "title": title, "status": status})

    if not nodes:
        return None

    edges: list[dict[str, str]] = []
    raw_edges = raw.get("edges")
    if isinstance(raw_edges, list):
        for edge in raw_edges:
            src = ""
            dst = ""
            if isinstance(edge, (list, tuple)) and len(edge) >= 2:
                src = str(edge[0]).strip()
                dst = str(edge[1]).strip()
            elif isinstance(edge, dict):
                src = str(edge.get("from") or edge.get("src") or "").strip()
                dst = str(edge.get("to") or edge.get("dst") or "").strip()
            if src in seen_ids and dst in seen_ids and src != dst:
                edges.append({"from": src, "to": dst})

    goal = str(raw.get("goal") or "").strip()
    return {"goal": goal, "nodes": nodes, "edges": edges}


def extract_latest_learn_plan(markdown: str) -> dict[str, Any] | None:
    """Extract and normalize the last valid ````learn-plan```` YAML/JSON block from Markdown."""
    if not markdown or "learn-plan" not in markdown and "learnplan" not in markdown:
        return None

    latest: dict[str, Any] | None = None
    for match in _LEARN_PLAN_FENCE_RE.finditer(markdown):
        body = match.group(2).strip()
        if not body:
            continue
        try:
            parsed = yaml.safe_load(body)
        except Exception:
            continue
        normalized = _normalize_plan_dict(parsed)
        if normalized is not None:
            latest = normalized
    return latest


def _coerce_str_list(raw: Any) -> list[str]:
    if isinstance(raw, str):
        parts = [p.strip() for p in re.split(r"[\n;；]+", raw) if p.strip()]
        return parts
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    return []


def extract_latest_probe_summary(markdown: str) -> dict[str, Any] | None:
    """Extract the latest ````probe-summary```` YAML/JSON diagnostic card from Markdown."""
    if not markdown or (
        "probe-summary" not in markdown
        and "probesummary" not in markdown
        and "probe-done" not in markdown
    ):
        return None
    latest: dict[str, Any] | None = None
    for match in _PROBE_SUMMARY_FENCE_RE.finditer(markdown):
        body = match.group(2).strip()
        if not body:
            continue
        try:
            parsed = yaml.safe_load(body)
        except Exception:
            continue
        if not isinstance(parsed, dict):
            continue
        goal = str(parsed.get("goal") or "").strip()
        solid = _coerce_str_list(parsed.get("solid_ground") or parsed.get("solidGround") or parsed.get("floor"))
        gaps = _coerce_str_list(parsed.get("gaps") or parsed.get("ceiling") or parsed.get("weaknesses"))
        start = str(parsed.get("starting_point") or parsed.get("startingPoint") or parsed.get("start") or "").strip()
        if goal or solid or gaps or start:
            latest = {
                "goal": goal,
                "solid_ground": solid,
                "gaps": gaps,
                "starting_point": start,
            }
    return latest


def extract_latest_learn_conclude(markdown: str) -> dict[str, Any] | None:
    """Extract the latest ````learn-conclude```` Practice verdict block from Markdown."""
    if not markdown or ("learn-conclude" not in markdown and "learnconclude" not in markdown):
        return None
    latest: dict[str, Any] | None = None
    for match in _LEARN_CONCLUDE_FENCE_RE.finditer(markdown):
        body = match.group(2).strip()
        if not body:
            continue
        try:
            parsed = yaml.safe_load(body)
        except Exception:
            continue
        if not isinstance(parsed, dict):
            continue
        target = str(parsed.get("target") or parsed.get("concept") or "").strip()
        raw_verdict = str(parsed.get("verdict") or "partial").strip().lower()
        verdict = raw_verdict if raw_verdict in ("correct", "partial", "wrong") else "partial"
        error_type = str(parsed.get("errorType") or parsed.get("error_type") or "").strip()
        if error_type in ("无", "none", "None"):
            error_type = ""
        try:
            hints_used = max(0, int(parsed.get("hintsUsed") or parsed.get("hints_used") or 0))
        except (TypeError, ValueError):
            hints_used = 0
        takeaway = str(parsed.get("takeaway") or parsed.get("summary") or "").strip()
        needs_retest = bool(
            parsed.get("needsRetest")
            if parsed.get("needsRetest") is not None
            else parsed.get("needs_retest", verdict != "correct" or hints_used >= 2)
        )
        if target or takeaway:
            latest = {
                "target": target or "刷题考点",
                "verdict": verdict,
                "error_type": error_type,
                "hints_used": hints_used,
                "takeaway": takeaway,
                "needs_retest": needs_retest,
            }
    return latest


def merge_plan_preserving_progress(
    existing: dict[str, Any] | None,
    incoming: dict[str, Any],
) -> dict[str, Any]:
    """Adopt a newly emitted plan while preserving `done` status for matching node IDs."""
    merged = copy.deepcopy(incoming)
    if not isinstance(existing, dict) or not isinstance(existing.get("nodes"), list):
        return merged

    prev_status = {
        str(n.get("id")): str(n.get("status") or "pending").lower()
        for n in existing["nodes"]
        if isinstance(n, dict) and n.get("id")
    }
    for node in merged.get("nodes", []):
        nid = str(node.get("id") or "")
        cur_st = str(node.get("status") or "pending").lower()
        if cur_st == "pending" and prev_status.get(nid) == "done":
            node["status"] = "done"
    return merged


def update_plan_node_progress(
    plan: dict[str, Any] | None,
    node_id: str | None,
    *,
    correct: bool | None = None,
    dont_know: bool = False,
) -> dict[str, Any] | None:
    """Return a copy of `plan` with `node_id` updated from a learner answer outcome."""
    if not isinstance(plan, dict) or not isinstance(plan.get("nodes"), list):
        return plan
    target_id = (node_id or "").strip()
    if not target_id:
        return plan

    updated = copy.deepcopy(plan)
    nodes = updated["nodes"]
    matched_idx = -1
    for i, node in enumerate(nodes):
        if isinstance(node, dict) and str(node.get("id") or "").strip() == target_id:
            matched_idx = i
            break
    if matched_idx < 0:
        return plan

    if correct is True and not dont_know:
        nodes[matched_idx]["status"] = "done"
        # Advance the next pending node to current if no other node is current
        has_current = any(
            isinstance(n, dict) and str(n.get("status") or "").lower() == "current"
            for n in nodes
        )
        if not has_current:
            for n in nodes:
                if isinstance(n, dict) and str(n.get("status") or "pending").lower() == "pending":
                    n["status"] = "current"
                    break
    else:
        for i, n in enumerate(nodes):
            if not isinstance(n, dict):
                continue
            if i == matched_idx:
                if str(n.get("status") or "").lower() != "done":
                    n["status"] = "current"
            elif str(n.get("status") or "").lower() == "current":
                n["status"] = "pending"

    return updated
