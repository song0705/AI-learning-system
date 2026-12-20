---
name: pdf-review-notes
description: >-
  将本地 PDF 教材、PPT 课件（.pptx / 横向导出 PDF）、单章讲义或扫描版课本解析（含离线 OCR、表格与讲者备注提取及高清页面渲染），自动识别资料类型（slides / single_chapter / textbook）并匹配学科专用笔记模板（数理推导 / 计算机工程 / 概念记忆），生成适配 Obsidian 的结构化复习笔记（LaTeX 公式、Callout 折叠自测题、Mermaid 框架图、紧凑动态交互图、双向链接、分层联动 MOC），并直连同步到本地 Obsidian Vault（官方 obsidian CLI 直连 + 自动保留手写批注与掌握度）或在本地 ChatGPT Canvas 工作台（支持自由切换 claude / codex / agy 等本地终端 CLI）实时预览。当用户提供 PDF 或 PPTX 路径要求生成复习笔记、整理课件/课本章节、更新某章笔记、补充例题/自测题或连接/同步 Obsidian 时激活本 Skill。
---

# PDF / PPT 复习笔记生成与 Obsidian 直连 SOP

本仓库内置完整本地 Python 工具链（`uv run study`），支持 `.pdf`/`.pptx` 解析、四种自适应资料模式、写前历史快照与回滚、官方 Obsidian CLI 直连分层落盘。当前终端 Agent 直接调用脚本提取原文/讲者备注/表格/OCR/插图/页面截图，再按规则撰写笔记并写入 Obsidian。

## 参考文档职责划分（按需读取，不重复抄写）
- **写作与格式总纲（必读）**：[references/note-template.md](./references/note-template.md) — PPT 范围底线、标题与术语、知识点总结框架、代码篇幅与 C/C++ 风格、克制加粗、例题自测、Frontmatter 与 `## 引用资料`。
- **资料形态与增量融合**：[references/adaptive-modes.md](./references/adaptive-modes.md) — `slides` / `single_chapter` / `textbook` / `模式 4：Append & Merge` 的切章与落盘策略。
- **动态交互可视化规范**：[references/interactive-diagrams.md](./references/interactive-diagrams.md) — 一屏横排规范、微步演化与 4 色编码、紧凑 `algo-viz` vs 改用 `visual-html` 清单与标准样板。
- **学科骨架模板**：`references/templates/`（[cs_engineering.md](./references/templates/cs_engineering.md) / [stem_math.md](./references/templates/stem_math.md) / [concept_memory.md](./references/templates/concept_memory.md)）。
- **学科专题补充（仅对应学科时加载）**：`references/subjects/`（如数据库系统加载 [subjects/database.md](./references/subjects/database.md)）。
- **CLI 命令手册**：[references/cli-reference.md](./references/cli-reference.md)。

---

## 执行流程

### Step 0：确认 Obsidian Vault 直连状态
```bash
uv run study obsidian status
# 若未连接：uv run study obsidian connect [--vault "/path/to/Vault" --subdir "AI复习笔记"]
```
直连模式（`storage_mode: obsidian_direct`）下，笔记与插图按具体学科分层落盘至 `<Vault>/AI复习笔记/<具体学科>/...`，保存时自动刷新学科 MOC 与总览 Dashboard。

### Step 1：体检 PDF / PPTX 结构
```bash
uv run study inspect "<PDF或PPTX路径>"
```
按返回 JSON 的 `source_kind` 与 `scanned_ratio` 确定解析参数：
- `slides`（`.pptx` 或横向课件 PDF）：单章融合模式（`ch01`）。
- `single_chapter`（$\le 35$ 页且无多章目录）：单章精读模式（`ch01`）。
- `textbook`（多章或 $> 35$ 页）：分章模式；超 60 页无目录可调 `--chunk-pages 20` 或先询问目标章节。
- `scanned_ratio > 0` 保持 `--ocr auto`（$\ge 0.7$ 用 `--ocr always`）。

### Step 2：归入已有具体学科目录并解析
先确认用户 Vault 中已有的具体学科目录（如 `数据库系统`、`数据结构与算法`、`线性代数`），避免另起近似目录：

```bash
# 解析课件或单章讲义
uv run study parse "<文件.pptx或.pdf>" --subject "<具体学科>" --kind auto --ocr auto --render-pages

# 同具体学科智能识别新建或合并（补充课件/习题课）
uv run study parse "<补充.pdf|.pptx>" --subject "<具体学科>" --smart-merge --ocr auto --render-pages

# 如需调整学科分类或模板
uv run study set-subject <slug> --subject "<具体学科>" [--course ""] [--template cs_engineering]

# 显式追加到指定章节（高级/脚本）
uv run study append <slug> "<补充文件>" [--chapter ch01] [--ocr auto] [--render-pages]
```

记录返回 JSON 中的 `slug`、`source_kind`、`subject`、`template_profile`、`chapters`（含 `scanned_pages`、`formula_heavy_pages`；命中合并时含 `supplements/sup01/content.md`）。

### Step 3：读取原文并核对公式与截图
```bash
uv run study chapter <slug> <chapter_id>
```
- 遇到 `formula_heavy_pages` 或 `scanned_pages` 且存在 `pages/page_XXXX.png` 时，**必须查看原页图片**核准公式、图表、上下标与 OCR 错别字。
- 提取出的插图按原相对路径用 `![[assets/...]]` 嵌入，绝不虚构不存在的图片路径。

### Step 4：按规范撰写并落盘笔记
读取 [note-template.md](./references/note-template.md)、对应学科模板 `references/templates/<profile>.md`，以及（如命中学科）`references/subjects/<subject>.md`；有算法/机制动态演示时同步遵循 [interactive-diagrams.md](./references/interactive-diagrams.md)。

落盘前牢记 6 条底线（细则见 `note-template.md`）：
1. **PPT 没讲的不写**：严格以授课 PPT 界定范围，教材只补定义核实与跳过推导，不塞课外拓展算法、历史故事或超纲变体。
2. **一题一义 + 纯名词数字编号大纲**：禁止博客式问句/抒情标题与散文过渡废话，禁止自造术语。
3. **弹性展开 + 克制加粗**：简单事实一两句写清（不机械套用四段模板），核心难点再展开推导与边界；列表只加粗词条名、表格正文不加粗、段落最多 1 处点睛。
4. **代码精简**：正文仅 5–10 行核心逻辑（默认简洁 C 语法 + 基础 C++ 容器），完整可运行代码收进 `> [!example]- 完整可运行代码`。
5. **正文零页码 + 末尾统一 `## 引用资料`**：正文中不穿插 `(Slide N)` / `(P12)`，全部实际查阅来源据实汇总在文末 `## 引用资料`，绝不编造未读来源。
6. **保留批注保护区与历史安全网**：包含完整 YAML Frontmatter 与 `<!-- user-notes:start -->` ... `<!-- user-notes:end -->`；改写前工具链自动存快照，可随时用 `uv run study history` / `uv run study rollback` 无损回滚。

直接写入 Obsidian 目标路径，或运行 `uv run study save-note <slug> <note_filename> --from-file ...`。

### Step 5：刷新 MOC 与同步打开
- `textbook` 模式：`uv run study build-moc <slug> && uv run study sync-obsidian <slug>`
- `slides` / `single_chapter` 模式：单篇直落具体学科目录，运行 `uv run study sync-obsidian <slug>` 刷新学科 MOC 与总览 Dashboard（默认 `--preserve-user-edits`）。
- 可选：`uv run study obsidian open <slug> <note_filename>` 在 Obsidian 打开，或 `uv run study serve` 在 Web 工作台实时预览。

### Step 6：交付自检与汇报
交付前按 [note-template.md](./references/note-template.md) 速查：遮住答案与折叠块，读者能否凭正文理解术语、复现例题并完成变式？有无塞入 PPT 未讲内容、机械八股、超长代码、过长竖叠交互图、满篇加粗或行内页码？

汇报时简明列出：① 资料类型、学科、模板与笔记路径；② 核对过的公式截图/OCR/讲者备注；③ 同步的 MOC 路径与保留的手写批注情况。
