# AI Learning System — Agent 工作区指南

本仓库是一个**Skill 驱动的自适应本地 AI 复习笔记系统**（`.pdf` + `.pptx` 解析与离线 OCR + 四种资料形态自适应/融合策略 + 多学科专用模板 + 官方 Obsidian CLI 直连分层落盘 + 可自由切换本地 CLI 的 ChatGPT Canvas 风格 Web 工作台）。

## 无论使用何种 AI 终端（Antigravity / Claude Code / Codex / Cursor / Gemini CLI）

当用户要求解析 PDF/PPT 课件或教材、生成或优化复习笔记、连接或同步到 Obsidian 时：
1. **立即加载并遵循内置 Skill（单一规则源，按需查阅）**：
   - 执行 SOP：[`.agents/skills/pdf-review-notes/SKILL.md`](./.agents/skills/pdf-review-notes/SKILL.md)
   - **写作与格式总纲（唯一规则源）**：[`.agents/skills/pdf-review-notes/references/note-template.md`](./.agents/skills/pdf-review-notes/references/note-template.md)
   - 动态可视化规范（`visual-html` + `algo-viz`）：[`.agents/skills/pdf-review-notes/references/interactive-diagrams.md`](./.agents/skills/pdf-review-notes/references/interactive-diagrams.md)
   - 资料形态与增量融合：[`.agents/skills/pdf-review-notes/references/adaptive-modes.md`](./.agents/skills/pdf-review-notes/references/adaptive-modes.md)
   - 三大学科骨架模板：`references/templates/`（`cs_engineering.md` / `stem_math.md` / `concept_memory.md`）
   - 学科专题补充（仅对应学科时加载）：`references/subjects/`（如数据库系统加载 `subjects/database.md`）
   - CLI 全命令参考：[`.agents/skills/pdf-review-notes/references/cli-reference.md`](./.agents/skills/pdf-review-notes/references/cli-reference.md)
2. **使用内置 Python CLI 工具链**（通过 `uv run study ...` 运行，勿重复造轮子）：
   - `uv run study obsidian connect` / `uv run study obsidian status` — 官方 `obsidian` CLI 直连用户 Vault
   - `uv run study agents` — 查看当前机器已安装且可在 Web 端自由切换的本地 CLI（`claude` / `codex` / `agy` / `gemini`）
   - `uv run study inspect <pdf|pptx>` — 体检资料形态、目录、扫描页与公式密度
   - `uv run study parse <pdf|pptx> --subject "<具体学科>" --kind auto --ocr auto --render-pages` — 解析课件/教材
   - `uv run study set-subject <slug> --subject "<具体学科>" [--course "<细分专题>"] [--template ...]` — 调整学科分类与模板
   - `uv run study chapter <slug> <ch_id>` — 读取单章原文、讲者备注、OCR 与原页截图路径
   - `uv run study build-moc <slug>` / `uv run study sync-obsidian <slug>` — 刷新分层 MOC 并无损同步至 Obsidian
   - `uv run study serve` — 启动本地 Web 工作台
3. **核心底线速记**（细则均以 `note-template.md` 与 `interactive-diagrams.md` 为准）：
   - **PPT 没讲的不写**：以授课 PPT 划界，教材仅核实定义与补全推导，不塞课外拓展算法、历史故事或超纲变体。
   - **知识点总结框架（层次性 · 逻辑性 · 可读性）**：纯名词数字编号三级大纲（一题一义、禁博客问句标题与自造术语）；简单事实一两句写清、不机械套模板；克制加粗（列表只加粗词条名、表格正文不加粗）；正文零行内页码，文末统一列 `## 引用资料`。
   - **代码与可视化**：正文代码限 5–10 行核心逻辑（默认简洁 C 语法 + 基础 C++ 容器），完整代码折叠进 `> [!example]- 完整可运行代码`；动态交互图控在一屏内（320–450px、≤ 480px、横排优先、坐标固定、指针平滑滑动、每步只变一处并演到收尾、说明框限 1–2 行、旧值留痕、统一 4 色），多视图超长预设（并查集/DFS/BFS/拓扑/Prim/Kruskal/Dijkstra/堆排序/Floyd，以及窄屏偏长的 `bst`/`merge_sort` 等）改用紧凑横排 `visual-html`。
   - **公式核对与无损批注**：遇 `formula_heavy_pages` / `scanned_pages` 必查 `pages/page_XXXX.png`；所有笔记必含完整 Frontmatter 与文末 `<!-- user-notes:start -->` ... `<!-- user-notes:end -->` 批注保护区。
4. **本地实时联动**：
   - 直连 Obsidian 后，终端 Agent 或 Web 端所选 CLI 写入/修改目标笔记文件时，本地 Web 工作台会实时监听并热刷新 Canvas 画布。
