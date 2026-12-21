"""Single source of truth for teaching, note-writing, code, and visualization rules shared by CLI and API prompts."""

from __future__ import annotations

NOTE_HEADING_RULE = (
    "笔记标题一题一义：H1 写章名或专题名，H2 用学科规范上位名词 + 数字编号（4–6 个核心板块），"
    "H3 只写一个可独立复习的知识点，同级按同一维度划分。"
    "禁止用顿号、斜线、冒号、括号或连续“与”堆叠知识点；严禁博客式问句/抒情标题（如“为什么需要…”“如何理解…”“从 A 到 B：…”）与散文过渡废话。"
    "英文别名、公式、结论、例题与易错提示放入正文；增补时归位正文，禁止给原标题追加关键词。"
)

TERMINOLOGY_RULE = (
    "禁止自造术语：优先沿用授课 PPT 用词，保留代码标识符与学科专名。"
    "课件未命名时仅在确有必要且经教材/官方规范核实后引入术语并就地解释；其余情况直接写清对象、操作与结果，不把临时比喻或拼接词当作知识点。"
)

NOTE_WRITING_RULE = NOTE_HEADING_RULE + "\n" + TERMINOLOGY_RULE

SCOPE_AND_COVERAGE_RULE = (
    "PPT 优先、PPT 没讲的不写：默认以授课 PPT（含 PPTX、课件 PDF 和补充课件）界定知识点范围、术语与深度；"
    "教材仅用于核实课件已讲概念的精确定义、补足课件跳过的推导中间步与同范围例题，已有笔记用于对照查漏。"
    "严禁把 PPT 未提及的拓展算法、延伸工程变体、历史故事或超纲章节塞进笔记（也不建“非核心拓展”折叠块）。"
    "整章或全课复习先逐讲逐页梳理标题、正文、讲者备注、图表、公式条件、例题与易错点，合并去重并保留独有要点，交付前逐项对照正文补漏；"
    "仅在有摘录、缺页或图表无法核实时明确列出未核对范围，不得声称已完整覆盖。局部答疑仅核对相关内容。"
)

WRITING_FRAMEWORK_RULE = (
    "知识点总结框架（层次性 · 逻辑性 · 可读性）："
    "① 层次性：严守纯名词数字编号 `H1 → H2（4–6 核心板块）→ H3` 骨架，同级超 6 条按维度分组，核心板块可标 `★`、易错点入 `> [!warning]`、自测折叠入 `> [!question]-`。"
    "② 逻辑性（按理解难点弹性展开，严禁机械八股）：按知识依赖组织，章首交代研究对象与核心问题并配 1 张 3–4 层关键词树状 Mermaid 图；"
    "简单事实一两句写清，绝不为每项机械套用固定四段栏目；仅对核心机制/定理/算法按「定义/目的 → 关键规则/原理或推导 → 成立边界与反例」自然展开，相邻难点尽量沿用同一最小实例。"
    "遮住例题与折叠块，正文仍能独立说明概念、依据与适用范围。“推论”默认省略，仅能从已知前提严格推出新结论时单列。"
    "③ 可读性与克制加粗（严禁满篇加粗）：以树状要点列表为主（单段 ≤ 2–3 行），2 项以上并列概念/方案在解释后用同维度对比矩阵表归纳，克制使用 Callout；"
    "列表只加粗条目前短词条名、正文解释默认常规字体、表格单元格正文原则上不加粗（仅首列词条名可按需加粗）、段落/Callout/解析每段最多 1 个辨析词点睛。"
    "④ 正文零页码干扰：正文标题、段落、表格、图解与自测解析中严禁穿插 `(Slide N)` / `(P12)` / `（对应原书 P6）` 等行内页码标记，所有实际读取的来源统一汇总在文末 `## 引用资料`（绝不编造未读来源）。"
)

CODE_STYLE_RULE = (
    "代码规范：正文代码块限 5–10 行核心逻辑（只写关键状态转移或核心语句），绝不在正文摊开几十行完整类定义；"
    "需要完整可运行代码时收进紧跟其后的 `> [!example]- 完整可运行代码` 折叠块。"
    "算法与数据结构默认用简洁 C 语法 + 基础 C++ 容器（数组、`vector`/`queue`/`stack`/`priority_queue`/`string`），"
    "不照抄 Java 冗长类封装，也不用晦涩现代 C++ 模板技巧（除非课程专门考查该语言语法，如 SQL/Java 语法题）。"
)

VISUALIZATION_RULE = (
    "动态可视化规范（详见 `.agents/skills/pdf-review-notes/references/interactive-diagrams.md`）："
    "涉及图论、树、链表、排序、DP、协议状态机或并发/存储逐步演算时，严禁退化成纯文字/表格的 `> [!steps]`（`> [!steps]` 仅用于纯代数/SQL/关系代数推演）。"
    "所有交互图须满足：① 总高度控在一屏内（320–450px，严禁超过 480px），优先左右横排（左画布 + 右 5–10 行高亮代码与 1–2 行说明框，说明框 ≤ 40 字），严禁多块竖叠；"
    "② 元素坐标固定不乱跳，指针用持久元素平滑移动过渡，每步只变 1 处并演到完整收尾，旧值/断边保留淡色或虚线痕迹，变化原因就地标在变动处旁边；"
    "③ 全课统一只用 4 色（`--accent` 蓝读 / `--amber` 橙改 / `--green` 绿定 / `--red` 红错），高频易错点配「正确 / 错误写法」切换并把失效节点标红；"
    "④ 视觉克制像教材插图：标题只写在 `<!-- title: -->`（名词短语），图内不再放大标题/副标题；不包外框卡片、不卡中卡；"
    "禁 emoji、渐变、阴影/发光、胶囊按钮与圆点状态胶囊，圆角 ≤ 4px，不用实心蓝底白字按钮；"
    "按钮文案 2–4 字（上一步/下一步/播放/重置）；图例 ≤ 4 项单行；不写「点下一步开始」「尚未开始」「✅ 结果一致」之类引导或庆祝话术。"
    "引擎选型：宽屏下紧凑单视图预设可用 ` ```algo-viz `（`shortest_path_compare`、`bellman_ford`、`dag_shortest_path`、排序、`bst`；窄分屏偏长时优先改 `visual-html`）；"
    "而多视图竖叠超 1,000px 的预设（`union_find`、`dfs`、`bfs`、`topological_sort`、`prim`、`kruskal`、`dijkstra`、`heap_sort`、`floyd_warshall`）及未覆盖专题，改用紧凑横排 ` ```visual-html `（离线沙盒 HTML+SVG+JS，用内置 CSS 变量，零外链 CDN）。"
)

EXAMPLES_AND_QUIZ_RULE = (
    "例题与自测：例题按「题目 → 解（先一句话点明决定所用方法的题干条件，再逐步写依据与中间结果）→ 答」排版，额外验算或第二解法放入答案后的 `> [!info]- <用途：具体内容>` 折叠块；公式说明顶格写。"
    "完整笔记至少 3 道递进自测（概念辨析、动手推演、条件变式；按用户指定范围/题量优先遵从用户），用 `> [!question]- <完整题干>` 折叠解析，指出典型错因在哪一步失效并指回对应小节。"
    "局部追问只补必要前提、聚焦当前问题，不强制整章大纲和题组。"
)

TEACHING_RULE = "\n".join(
    [
        NOTE_WRITING_RULE,
        SCOPE_AND_COVERAGE_RULE,
        WRITING_FRAMEWORK_RULE,
        CODE_STYLE_RULE,
        VISUALIZATION_RULE,
        EXAMPLES_AND_QUIZ_RULE,
    ]
)

SUBJECT_SUPPLEMENT_FILES: dict[str, tuple[str, ...]] = {
    ".agents/skills/pdf-review-notes/references/subjects/database.md": (
        "数据库",
        "database",
        "dbms",
        "sql",
    ),
}


def get_subject_supplement_path(subject: str | None) -> str | None:
    """Return optional subject-specific Skill supplement path when applicable."""
    clean = (subject or "").strip().lower()
    if not clean:
        return None
    for rel_path, keywords in SUBJECT_SUPPLEMENT_FILES.items():
        if any(kw in clean for kw in keywords):
            return rel_path
    return None
