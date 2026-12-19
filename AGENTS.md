# AI Learning System — Agent 工作区指南

本仓库是一个**Skill 驱动的自适应本地 AI 复习笔记系统**（`.pdf` + `.pptx` 解析与离线 OCR + 三种资料形态自适应策略 + 多学科专用模板 + 官方 Obsidian CLI 直连分层落盘 + 可自由切换本地 CLI 的 ChatGPT Canvas 风格 Web 工作台）。

## 无论使用何种 AI 终端（Antigravity / Claude Code / Codex / Cursor / Gemini CLI）

当用户要求解析 PDF/PPT 课件或教材、生成或优化复习笔记、连接或同步到 Obsidian 时：
1. **立即加载并严格遵循内置 Skill**：
   - 主指南：[`.agents/skills/pdf-review-notes/SKILL.md`](./.agents/skills/pdf-review-notes/SKILL.md)
   - 自适应资料模式（`slides` / `single_chapter` / `textbook`）：[`.agents/skills/pdf-review-notes/references/adaptive-modes.md`](./.agents/skills/pdf-review-notes/references/adaptive-modes.md)
   - 笔记模板索引：[`.agents/skills/pdf-review-notes/references/note-template.md`](./.agents/skills/pdf-review-notes/references/note-template.md)
   - 三大学科专用模板：
     - 数理推导类：[`.agents/skills/pdf-review-notes/references/templates/stem_math.md`](./.agents/skills/pdf-review-notes/references/templates/stem_math.md)
     - 计算机与工程类：[`.agents/skills/pdf-review-notes/references/templates/cs_engineering.md`](./.agents/skills/pdf-review-notes/references/templates/cs_engineering.md)
     - 概念记忆类：[`.agents/skills/pdf-review-notes/references/templates/concept_memory.md`](./.agents/skills/pdf-review-notes/references/templates/concept_memory.md)
   - CLI 参考：[`.agents/skills/pdf-review-notes/references/cli-reference.md`](./.agents/skills/pdf-review-notes/references/cli-reference.md)
2. **使用内置 Python CLI 工具链**（通过 `uv run study ...` 运行，勿重复造轮子）：
   - `uv run study obsidian connect` / `uv run study obsidian status` — 通过官方 `obsidian` CLI 一键直连用户 Obsidian Vault（默认开启 `obsidian_direct` 分层直写）
   - `uv run study agents` — 查看当前机器已安装且可在 Web 端自由切换的本地终端 CLI（`claude` / `codex` / `agy` / `gemini`）
   - `uv run study inspect <pdf|pptx>` — 体检资料形态（`slides` / `single_chapter` / `textbook`）、目录、扫描页与公式密度
   - `uv run study parse <pdf|pptx> --subject "<具体学科>" --kind auto --ocr auto --render-pages` — 自动识别资料类型与学科模板；支持 `.pptx` 原生提取标题、要点、Markdown 表格、`[讲者备注]` 与防冲突插图
   - `uv run study set-subject <slug> --subject "<具体学科>" [--course "<细分专题>"] [--template ...]` — 随时调整学科分类与笔记模板
   - `uv run study chapter <slug> <ch_id>` — 读取单章/课件原文、讲者备注、OCR 与原页截图路径
   - `uv run study build-moc <slug>` — 生成/刷新整本教材的单书 `00-总览-MOC.md`（单章 PPT/讲义无需单书 MOC）
   - `uv run study sync-obsidian <slug>` — 按具体学科分层同步至 Obsidian Vault，自动刷新学科 MOC 与学习总览 Dashboard，并无损保留手写批注与 `mastery` 状态
   - `uv run study serve` — 启动本地 ChatGPT + Canvas 分屏 Web 工作台（支持自由切换 `claude` / `codex` / `agy` / `gemini` 直接读写 Obsidian）
3. **自适应融合、公式核对与无损批注原则**：
   - **`slides` 模式（PPT / 课件 PDF）**：严禁按页流水账！按知识主线融合碎片要点、`[讲者备注]`、表格与图示，补全跳过的推导，保持正文零页码干扰，单篇直落具体学科目录。
   - **`single_chapter` 模式（单章讲义/论文）**：单篇完整结构化笔记直落具体学科目录，自动更新学科 MOC 与 Dashboard。
   - **`textbook` 模式（整本教材）**：按章拆解并维护三级联动 MOC（单书 + 学科 + Dashboard）。
   - **知识点总结框架写作标准（层次性 · 逻辑性 · 可读性，笔记与问答均须重视）**：① **层次性（纯名词树状大纲）**——标题一律使用学科规范的知识点名词 + 清晰数字编号（如 `## 1. 数据库系统概述` → `### 1.1 基本概念`、`### 1.2 三阶段演进`），**严禁**博客/教程叙事口吻（禁止 `为什么需要…`、`如何理解…`、`从 A 到 B：…` 等问句/抒情标题与散文过渡废话），严守 `H1 → H2（4–6 个核心知识板块）→ H3` 三级骨架，同级超 6 条按维度分组，核心板块可标 `★`、非核心拓展入 `> [!info]-`、易错点入 `> [!warning]`、自测解析沉降进 `> [!question]-`；② **逻辑性（体系闭环）**——遵循学科知识分类与依赖体系，章首用 1 张精炼树状知识框架 Mermaid 图（3–4 层以内，节点只放关键词）统领全局（专项图放对应知识点下），各知识点按 **定义/本质 → 分类/构成 → 核心规则/原理/公式 → 优缺点与适用边界** 闭环展开；③ **可读性（高信息密度 · 克制加粗）**——以树状要点列表为主，条目前短词条加粗，正文与表格克制加粗、绝不整句乱加粗（每行一个独立信息点，单段 ≤ 2–3 行），2 项以上并列阶段/模型/机制/角色或易混概念优先用同维度对比矩阵表，克制使用 Callout；**严禁满篇加粗（克制使用 `**...**`）**：列表项仅加粗条目前的短词条名（如 `- **实体**：...`），条文解释内默认用正常字体，切忌一句里多处加粗或把整句/半句都加粗；表格单元格正文原则上不加粗（表头与结构本身已有层次，仅首列词条名可按需加粗，其余列保持常规字体）；段落、Callout 与自测解析中，每段最多只对 1 个真正核心的辨析词点睛加粗，避免「全都是重点 = 没有重点」。
   - 遇到 `formula_heavy_pages` 或 `scanned_pages`，务必查看 `data/books/<slug>/pages/page_XXXX.png` 核准 LaTeX 公式和图表内容。
   - **正文零页码干扰 + 末尾统一 `## 引用资料`（据实溯源）**：笔记正文的标题、段落、要点、图解与自测解析中，**严禁**穿插 `(Slide N)`、`(P12)`、`(补充·Slide N)`、`（对应原书 P6）` 等页码出处标记，避免打断行文流畅度与结构美感；所有实际查阅的课件、PDF、教材章节、补充资料（`《资料标题》` 及涵盖范围、核对过的截图）或交叉引用笔记 `[[...]]`，**统一放在整个笔记知识点结尾的 `## 引用资料` 小节中**（紧接 `## 导航与延伸` / `## 个人批注与错题补充` 之前），跨多讲综合须逐一列明每份资料及各自涵盖范围，严禁编造未读取的来源。直接对话答疑时如引用了课程资料，也统一在回答末尾附简明 **`引用资料`** 清单。
   - 生成的笔记必须包含 `source_kind` / `subject` / `course` / 嵌套标签 `AI复习笔记/<具体学科>` 以及文末 `## 个人批注与错题补充`（`<!-- user-notes:start -->` ... `<!-- user-notes:end -->`），确保多次同步不覆盖用户在 Obsidian 里的手写笔记。
4. **本地实时联动**：
   - 直连 Obsidian 后，终端 Agent 或 Web 端所选 CLI 写入/修改 Obsidian 目标笔记文件时，本地 Web 工作台会实时监听并热刷新 Canvas 画布。
