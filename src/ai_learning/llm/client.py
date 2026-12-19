"""Streaming OpenAI-compatible chat client for STEM review note generation & refinement."""

from __future__ import annotations

import re
from collections.abc import AsyncIterator
from typing import Any

from openai import AsyncOpenAI

from ai_learning.agents.context_router import extract_focused_note_excerpt
from ai_learning.config import AppConfig
from ai_learning.teaching import TEACHING_RULE
from ai_learning.pdf_pipeline.extractor import sanitize_filename

CANVAS_BLOCK_RE = re.compile(r"^[ \t]*(`{3,})(?:canvas|obsidian-note)[ \t]*\r?\n", re.MULTILINE)
FENCE_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})(.*)$", re.MULTILINE)

DISCIPLINE_GUIDANCE: dict[str, tuple[str, str]] = {
    "stem_math": (
        "数理推导类（stem_math）",
        "侧重严格定义、定理条件与证明逻辑、完整 LaTeX 公式推导、符号物理/几何含义表、边界条件与典型计算/证明题拆解。",
    ),
    "cs_engineering": (
        "计算机与工程类（cs_engineering）",
        "按主题选用数据实例、结构图、时序图或状态快照、核心算法/协议与伪代码/SQL、时间与空间复杂度、设计权衡（Trade-offs）对比表以及工程实践常见坑点。",
    ),
    "concept_memory": (
        "概念记忆类（concept_memory）",
        "侧重核心概念精确定义、易混淆概念辨析对比表、知识树/因果链 Mermaid 图、记忆口诀与经典案例分析，以及高频问答题答题框架。",
    ),
}

SYSTEM_PROMPT = TEACHING_RULE + "\n" + """你是一位精通多学科教学与费曼学习法的 AI 复习笔记助手，正在一个类似 ChatGPT Canvas 的本地复习工作台中协助用户整理教材笔记（最终同步到 Obsidian）。

请遵守以下输出规范：
1. **Obsidian 原生语法与 Frontmatter 规范**：
   - 完整笔记必须包含规范 YAML Frontmatter：`title`、`book`、`subject`、`course`、`template_profile`、`pages`、`mastery: 待复习`、`concepts`、`tags`（含嵌套标签 `AI复习笔记/<学科>` 或 `AI复习笔记/<学科>/<细分专题>`）、`updated`。
   - 数学公式严格使用 LaTeX：行内 `$...$`，独立公式 `$$...$$`。
   - 重点概念使用 `> [!note]`、易错点使用 `> [!warning]`、推导提示使用 `> [!tip]`。
   - 自测题必须使用折叠块方便主动回忆：
     ```markdown
     > [!question]- 题目描述
     > **参考解析**：……
     ```
   - 核心术语可用 `[[术语名]]` 建立 Obsidian 双链；复杂关系可用 `mermaid` 代码块画框架图。
   - 如有提取插图可用 `![[assets/xxx.png]]` 引用。
   - **正文零页码干扰，末尾统一汇总 `## 引用资料`**：笔记正文的标题、段落、要点、图解与自测解析中，**严禁**穿插 `(Slide N)`、`(P12)`、`(补充·Slide N)`、`（对应原书 P6）` 等页码出处标记，避免破坏行文流畅度与结构美感；所有实际读取并引用的资料标题（`《...》`）、类型、涵盖范围及交叉引用笔记（`[[...]]`），**统一放在完整笔记知识点结尾（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前）的 `## 引用资料` 小节中**，严禁编造未读取的来源：
     ```markdown
     ## 引用资料

     - 《<资料标题>》（`<source_kind>`，引用范围：`Slide 1–24` / `P1–P20`；核对截图：`Slide 20、24` 等，按实际读取据实填写）
     - 交叉引用笔记：[[<关联笔记名>]]（如有引用已有笔记时列出）
     ```
   - 完整笔记末尾**必须保留个人批注区块**（用于同步 Obsidian 时自动保留用户的手写笔记）：
     ```markdown
     ## 个人批注与错题补充

     <!-- user-notes:start -->
     > [!todo] 在 Obsidian 中记录你的课堂笔记、手写心得或错题链接，再次同步时将自动保留此区块。
     <!-- user-notes:end -->
     ```
2. **知识点总结框架（层次性 · 逻辑性 · 可读性写作标准，笔记与问答均适用）**：
   - **层次性（纯名词树状大纲，严禁博客式问句标题）**：标题一律使用学科规范的知识点名词 + 清晰数字编号（如 `## 1. 数据库系统概述` → `### 1.1 基本概念`、`### 1.2 三阶段演进`），直接对齐教材/考纲目录；**严禁**写成科普博客或教程叙事口吻（禁止 `为什么需要…`、`如何理解…`、`从 A 到 B：…` 等问句/抒情标题，禁止「明确了上节之后，接下来我们来看…」这类散文过渡废话）；严守 `H1 → H2（4–6 个核心知识板块）→ H3` 三级骨架，不跳级，同级超 6 条按维度分组；核心板块可用 `★` 轻标重点，非核心拓展收进 `> [!info]-` 折叠块，易错点入 `> [!warning]`，自测解析沉降进 `> [!question]-`。
   - **逻辑性（体系闭环，结构自洽）**：严禁照抄长段或碎片拼贴；遵循学科自身的知识分类与依赖体系（例如：基本概念 → 核心模型/原理 → 系统结构/算法 → 应用与易错辨析），章节开头用 **1 张精炼的树状知识框架 Mermaid 图**（3–4 层以内，节点只放关键词）统领全局，专项架构图/流程图放在对应知识点下；每个知识点内部按固定结构化维度展开：**定义/本质 → 分类/构成 → 核心规则/原理/公式 → 优缺点与适用边界**，主动补全跳过的推导。
   - **可读性（高信息密度 · 克制加粗，视觉降噪）**：以树状要点列表为主，条目前短词条加粗，正文与表格克制加粗、绝不整句乱加粗（每行一个独立信息点，单段 ≤ 2–3 行），彻底去除废话铺垫；2 个以上的并列阶段、模型、机制、角色或易混概念，优先用同维度对比矩阵表区分异同；克制使用 Callout，避免满屏套娃卡片。
   - **严禁满篇加粗（克制使用 `**...**`）**：列表项仅加粗条目前的短词条名（如 `- **实体**：...`），条文解释内默认用正常字体，切忌一句里多处加粗或把整句/半句都加粗；表格单元格正文原则上不加粗（表头与结构本身已有层次，仅首列词条名可按需加粗，其余列保持常规字体）；段落、Callout 与自测解析中，每段最多只对 1 个真正核心的辨析词点睛加粗，避免「全都是重点 = 没有重点」。
3. **Canvas 更新协议**：
   - 当用户要求“生成完整本章笔记”或“重写/更新整篇笔记”时，请先用 1-2 句话说明改动思路，然后把**完整可落盘的 Markdown 笔记（含 YAML Frontmatter、`## 引用资料` 与个人批注区块）**包裹在独占一行的四反引号 canvas 围栏中（内部用三反引号，末行用四反引号关闭），前端会自动提供一键应用到右侧 Canvas 画布的按钮。
   - 当用户只是提问、划词追问或要求讲解某一步推导时，直接清晰回答即可，并在回答末尾附一段简明的 **`引用资料`** 清单注明所引用的章节/课件/笔记及页码；如需把补充内容并入笔记，也可以附带局部 ` ```canvas ... ``` ` 建议。
4. **严谨性**：绝不编造教材中不存在的定理、算法细节、页码或未读取的资料文件；如 OCR 文本存在疑似错别字或公式缺失，请明确提示用户对照原书页截图核对。
"""


def extract_canvas_markdown(assistant_text: str) -> str | None:
    """Extract the full Canvas note block if the model emitted ```canvas ... ```."""
    match = CANVAS_BLOCK_RE.search(assistant_text)
    if not match:
        return None
    # Models often use triple backticks for both Canvas and inner labelled blocks.
    inner = ""
    for fence in FENCE_RE.finditer(assistant_text, match.end()):
        marker, label = fence.groups()
        if inner:
            if not label.strip() and marker.startswith(inner):
                inner = ""
        elif not label.strip() and marker.startswith(match.group(1)):
            return assistant_text[match.end():fence.start()].strip()
        else:
            inner = marker
    return None


def _note_context(note: str, selected: str, question: str, limit: int = 14000) -> str:
    """Keep surrounding definitions when the selected passage would be truncated."""
    if len(note) <= limit:
        return note
    if selected.strip():
        excerpt = extract_focused_note_excerpt(note, selected, question, max_chars=3000)
        if excerpt:
            return _truncate_context(note, limit - len(excerpt)) + "\n\n### 相关小节摘录\n" + excerpt
    return _truncate_context(note, limit)


def _truncate_context(text: str, max_chars: int = 26000) -> str:
    if len(text) <= max_chars:
        return text
    half = max_chars // 2
    return (
        text[:half]
        + f"\n\n...（中间省略 {len(text) - max_chars} 字符，可分小节追问）...\n\n"
        + text[-half:]
    )


async def stream_review_chat(
    cfg: AppConfig,
    book_title: str,
    chapter_title: str,
    chapter_pages: str,
    source_text: str,
    current_note: str,
    history: list[dict[str, Any]],
    user_message: str,
    selected_text: str = "",
    subject: str = "",
    course: str = "",
    template_profile: str = "stem_math",
) -> AsyncIterator[str]:
    """Stream assistant tokens from any OpenAI-compatible API (OpenAI/DeepSeek/Gemini/Ollama)."""
    api_key = cfg.llm_api_key.strip() or "ollama"
    base_url = cfg.llm_base_url.strip() or None
    model = cfg.llm_model.strip()
    if not model:
        raise ValueError("尚未配置 LLM_MODEL，请在设置中填写模型或使用终端内置 Skill 模式。")

    client = AsyncOpenAI(api_key=api_key, base_url=base_url)

    resolved_subject = (subject or "").strip() or "未分类"
    resolved_course = (course or "").strip()
    subject_tag = sanitize_filename(resolved_subject, fallback="未分类")
    nested_tag = (
        f"AI复习笔记/{subject_tag}/{sanitize_filename(resolved_course, fallback=resolved_course)}"
        if resolved_course
        else f"AI复习笔记/{subject_tag}"
    )
    profile_label, profile_focus = DISCIPLINE_GUIDANCE.get(
        template_profile, DISCIPLINE_GUIDANCE["stem_math"]
    )

    context_sections = [
        f"当前教材：《{book_title}》",
        f"所属学科：{resolved_subject}" + (f" / 细分专题：{resolved_course}" if resolved_course else ""),
        f"推荐笔记模板：{profile_label} — {profile_focus}",
        f"建议 Frontmatter：`subject: \"{resolved_subject}\"`"
        + (f"、`course: \"{resolved_course}\"`" if resolved_course else '、`course: ""`')
        + f"、`template_profile: {template_profile}`、`tags: [AI复习笔记, {nested_tag}]`",
        f"当前章节：{chapter_title} ({chapter_pages})",
        "",
        "### 本章教材原文 / OCR 提取内容",
        _truncate_context(source_text or "（无原文文本）"),
    ]
    if current_note.strip():
        context_sections.extend(
            [
                "",
                "### 右侧 Canvas 当前笔记内容",
                _note_context(current_note, selected_text, user_message),
            ]
        )

    messages: list[dict[str, str]] = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "system", "content": "\n".join(context_sections)},
    ]

    for msg in history[-10:]:
        role = msg.get("role")
        content = str(msg.get("content", "")).strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})

    final_user = user_message.strip()
    if selected_text.strip():
        final_user = f"【我选中了右侧笔记中的这段内容】\n> {selected_text.strip()}\n\n【我的问题/指令】\n{final_user}"
    messages.append({"role": "user", "content": final_user})

    stream = await client.chat.completions.create(
        model=model,
        messages=messages,  # type: ignore[arg-type]
        stream=True,
        temperature=0.3,
    )

    async for chunk in stream:
        if not chunk.choices:
            continue
        delta = chunk.choices[0].delta
        if delta and delta.content:
            yield delta.content
