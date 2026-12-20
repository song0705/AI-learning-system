# AI Learning System — 自适应 PDF/PPT 复习笔记与多终端 CLI 工作台

> **`.pdf` + `.pptx` 自适应解析与离线 OCR + 三大资料模式（PPT 融合 / 单章讲义 / 整本教材）+ 官方 Obsidian CLI 直连分层落盘 + Web 端自由切换本地终端 CLI（`claude` / `codex` / `agy` / `gemini`）**

面向全学科 PPT 课件（`.pptx` / 横向 PDF）、单章讲义、学术论文与整本扫描教材的本地 AI 复习笔记系统。既可以通过 **Antigravity / Claude Code / Codex / Cursor / Gemini CLI** 激活内置 Skill 零 API Key 费用生成高质量 Obsidian 复习笔记，也可以在本地 **ChatGPT + Obsidian Canvas** 分屏网页中一键直连 Obsidian Vault、自由选择任意本地已安装 CLI 引擎实时驱动笔记生成与修订，并在右侧实时预览公式、框架图与 Obsidian 跳转。

---

## 核心特性

- **自适应 PDF + 原生 PPT (`.pptx`) 解析与离线 OCR**：
  - 自动识别三种资料形态（`--kind auto|slides|single_chapter|textbook`）：
    - **`slides`（单章 PPT / 横向课件 PDF）**：原生解析 `.pptx` 标题、层级要点、Markdown 表格、`[讲者备注]`（Speaker Notes）与非装饰性插图（自动跳过 `< 100x70` 图标，若本机装有 LibreOffice 还会渲染高清幻灯片原图并对截图页离线 OCR）；横向占比 $\ge 60\%$ 的导出课件 PDF 同样自动归为 `slides`。整份课件保持单一连贯单元 `ch01`，**严禁切碎或按页流水账**，插图采用 `assets/<slug>_sXXX_figXX.png` / `_pXXX_figXX.png` 防冲突命名。
    - **`single_chapter`（单章讲义 / 论文）**：$\le 35$ 页且无多章目录的纵向 PDF 自动识别为单章模式，保持完整单篇笔记直接落盘学科目录。
    - **`textbook`（整本教材）**：自动按 TOC / 章节标题 / 页块分章，配合 `PyMuPDF` + `RapidOCR` 离线 OCR 与高清原页 PNG 核对公式。
- **Obsidian-First 官方 CLI 直连分层落盘**：
  - 集成官方 `obsidian` CLI（`uv run study obsidian connect` 或 Web 端一键自动检测连接），笔记与插图按具体学科直接写入 `<ObsidianVault>/AI复习笔记/<具体学科>/`：
    - 单章 PPT / 讲义直接落盘 `<具体学科>/<标题>.md`（无冗余单书子目录与多余单书 MOC）。
    - 整本教材落盘 `<具体学科>/<slug>/` 并维护单书 `00-总览-MOC.md`。
    - 二级学科总览 `00-<具体学科>-MOC.md` 与一级 `00-学习总览-Dashboard.md` 同时收录单篇 PPT/讲义与整本教材。
  - **无损合并机制**：重复同步时自动保留 Obsidian 中修改的 `mastery` 掌握度与 `## 个人批注与错题补充`（`<!-- user-notes:start -->...<!-- user-notes:end -->`）手写内容。
- **Web 端自由切换本地终端 CLI（Golutra 风格消息提取与流式追踪）**：
  - 自动检测本机已安装的终端 CLI（`claude`、`codex`、`agy`、`gemini`），在 Web 对话区顶部自由切换驱动引擎（同时保留可选云端/Ollama API 与「手动复制 Skill 指令」模式）。
  - 同一页面内新建或切换对话时，原对话会继续生成。历史列表中的转圈图标表示正在处理，切回即可查看进度。刷新或关闭页面会断开正在进行的连接。
  - 本地 CLI 即使续接原生会话，也会从当前对话补入最近的问答，最多 10 条、正文合计 24,000 字符。上一条消息最多保留 12,000 字符。长回复保留首尾，回复单个字母或数字时优先保留对应选项附近的原文。仍缺信息时，提示 CLI 只查当前对话的原始记录。撤回的消息不会重新加入。
  - 在输入框粘贴截图、拖入图片或点击图片按钮，每轮最多 4 张 PNG、JPEG 或 WebP，每张不超过 5 MB 和 1600 万像素。发送前可以预览和移除。工作台不将图片写入资料库或聊天历史，失败时可在当前页面带图重试。图片会交给所选引擎处理，请选用支持读图的模型。手动复制模式不支持临时截图。
  - 执行过程中实时提取结构化阶段状态、工具调用轨迹与增量文本（自动过滤原始 NDJSON 与 ANSI 转义码），支持多轮会话恢复、随时点击「停止」中止子进程，并在检测到 CLI 改写 Obsidian 目标文件后**瞬间热刷新右侧 Canvas**。
- **具体学科分类 + 三大专用笔记模板自动匹配**：
  - 直接以**具体学科**归档（如 `数据库系统`、`线性代数`、`操作系统`、`高等数学`、`微观经济学`、`英语`，支持任意自定义学科及可选细分专题 `--course`）。
  - 自动匹配 `stem_math`（数理推导类）、`cs_engineering`（计算机与工程类）、`concept_memory`（概念记忆类）三套专用模板。
- **ChatGPT + Obsidian Canvas 分屏工作台**：
  - **左侧导航**：未连接 Obsidian 前显示清晰的直连引导卡；连接后点击「资料 → 添加」可在 macOS 上浏览目录并选择文件，点击「添加」旁的下拉箭头可导入整个文件夹或混选文件和文件夹，也可粘贴本地路径。递归查找 PDF、PPTX，按路径去重后软链接导入，不复制原件。支持自动识别资料形态，按学科折叠书架（单篇 PPT/讲义简洁单行展示，整本教材可展开章节树）。
  - **右侧 Canvas 画布**：原生渲染 YAML Frontmatter、KaTeX 公式、Mermaid 框架图、**交互式算法动态演示（` ```algo-viz `）**（内置 15 类算法预设 + 通用数组/矩阵/树/图/栈队列声明式追踪，支持「逐步/按阶段」、同步代码高亮、原下标开关、累计手算表与全屏播放）、Obsidian Callout 折叠自测闪卡、`[[双链]]`、`![[assets/...]]` 插图，支持源码编辑、原书页对照与 **「在 Obsidian 中打开」** 一键唤起。

---

## 快速开始

### 1. 环境准备

需要 Python `>= 3.12` 与 [`uv`](https://docs.astral.sh/uv/)（如需自行构建前端界面，需 Node.js `>= 18`；可选安装 LibreOffice `soffice` 用于将 `.pptx` 渲染为高清原页 PNG）：

```bash
# 安装 Python 后端、python-pptx 与离线 OCR 依赖
uv sync

# （可选）构建 Web 前端静态产物到 web/dist/
cd web && npm install && npm run build && cd ..
```

### 2. 一键直连 Obsidian Vault（推荐优先）

```bash
# 通过官方 obsidian CLI 自动连接当前活跃仓库并初始化 AI复习笔记/00-学习总览-Dashboard.md
uv run study obsidian connect

# 或显式指定本地 Vault 路径
uv run study obsidian connect --vault "/path/to/your/ObsidianVault" --subdir "AI复习笔记"

# 查看已检测到的本地终端 CLI（claude / codex / agy / gemini）
uv run study agents
```

也可以在 Web 工作台打开后的连接引导卡中一键自动连接（配置持久化在 `.study-config.json`）。

### 3. 启动本地 Web 工作台

```bash
uv run study serve --port 8000
```

打开浏览器访问 <http://127.0.0.1:8000> 即可使用（开发前端时可在 `web/` 目录运行 `npm run dev`，Vite 会自动代理 `/api` 至 `http://127.0.0.1:8000`）。

---

## 跨终端内置 Skill 工作流（零外部 API Key）

本仓库已按主流 AI 终端规范配置好 Skill 与项目入口：

| 终端 / IDE | 自动加载入口 |
| :--- | :--- |
| **Antigravity / Codex / Cursor** | `AGENTS.md` + `.agents/skills/pdf-review-notes/SKILL.md` |
| **Claude Code** | `CLAUDE.md` + `.claude/skills/pdf-review-notes`（软链指向 `.agents/skills/pdf-review-notes`） |
| **Gemini CLI** | `GEMINI.md` + `.agents/skills/pdf-review-notes/SKILL.md` |

### 典型使用方式

1. **直接在终端或 Web 端切换任意本地 CLI 发指令**：例如：
   - PPT 课件：“请解析 `/path/to/第3章-事务与并发控制.pptx`，归到 `数据库系统`，融合讲者备注并补全推导，直接写入我的 Obsidian。”
   - 整本教材：“请解析 `/path/to/Linear-Algebra.pdf`，归到 `线性代数`，先生成第 1 章复习笔记并同步到 Obsidian。”
2. **自动执行自适应 SOP**：
   - `uv run study inspect` 识别 `source_kind`（`slides` / `single_chapter` / `textbook`）与扫描/公式密度；
   - `uv run study parse --subject "数据库系统" --kind auto --ocr auto --render-pages` 提取原文、表格、`[讲者备注]`、防冲突插图与原页 PNG；
   - 按 [adaptive-modes.md](./.agents/skills/pdf-review-notes/references/adaptive-modes.md) 与对应学科模板撰写笔记（PPT 模式严禁按页流水账，标注 `(Slide N)` 溯源），直落 Obsidian 学科目录并刷新分层 MOC / Dashboard。
3. **与 Web 工作台实时联动**：
   - 本地服务通过 `/api/events`（SSE）同时监听 `data/books/`、`notes/` 与已直连的 `<ObsidianVault>/<subdir>/`；
   - 无论由终端 Agent 还是 Web 端内置切换的 `claude`/`codex`/`agy` 写入笔记，右侧 Canvas 都会**自动热刷新**。

---

## CLI 工具链参考（`uv run study`）

所有命令在仓库根目录执行（完整参数见 [`.agents/skills/pdf-review-notes/references/cli-reference.md`](./.agents/skills/pdf-review-notes/references/cli-reference.md)）：

```bash
# 1. 通过官方 obsidian CLI 查看状态 / 一键直连仓库 / 在 Obsidian 中打开笔记
uv run study obsidian status
uv run study obsidian connect [--vault "/path/to/ObsidianVault"] [--subdir "AI复习笔记"]
uv run study obsidian open <slug> <note_filename>

# 2. 检测本机可用的终端 CLI 驱动（claude / codex / agy / gemini）
uv run study agents [--json]

# 3. 体检 PDF / PPTX：自动识别 source_kind、页数、目录、扫描页与公式密集页
uv run study inspect "<pdf或pptx路径>" [--pretty]

# 4. 解析 PDF / PPTX：具体学科 + 自适应形态 + 离线 OCR + 防冲突抽图 + 高清原页渲染
uv run study parse "<pdf或pptx路径>" \
  --subject "数据库系统" [--course ""] [--kind auto|slides|single_chapter|textbook] \
  [--template cs_engineering] --ocr auto --render-pages [--book <slug>] [--title "<标题>"]

# 5. 随时调整已解析资料的具体学科、细分专题或笔记模板
uv run study set-subject <slug> --subject "线性代数" [--course "考研强化"] [--template stem_math]

# 6. 查看已解析资料清单、类型、学科与笔记进度
uv run study list [--json]

# 7. 读取单章/课件提取文本、讲者备注、表格、OCR 结果与原页 PNG 路径
uv run study chapter <slug> <chapter_id> [--json]

# 8. 保存复习笔记（直连模式下自动写入 Obsidian 并刷新分层 MOC）
uv run study save-note <slug> <note_filename> --from-file /path/to/note.md [--sync]

# 9. 生成 / 刷新整本教材单书总览索引 00-总览-MOC.md
uv run study build-moc <slug>

# 10. 安全同步笔记、分层 MOC 与插图至 Obsidian Vault（默认无损保留手写批注与掌握度）
uv run study sync-obsidian <slug> [--vault "/path/to/ObsidianVault"] [--subdir "AI复习笔记"] [--preserve-user-edits|--overwrite]

# 11. 启动本地 ChatGPT + Canvas 分屏 Web 工作台
uv run study serve [--host 127.0.0.1] [--port 8000] [--reload]
```

---

## Obsidian 自适应分层同步结构

直连 Obsidian Vault 或执行 `uv run study sync-obsidian <slug>` 后，`<ObsidianVault>/AI复习笔记/` 按资料形态呈现最干净的分层结构：

```text
<ObsidianVault>/AI复习笔记/
├── 00-学习总览-Dashboard.md                     # 一级总览：跨学科统计表，收录所有教材与单篇 PPT/讲义
├── 数据库系统/
│   ├── 00-数据库系统-MOC.md                     # 二级总览：同时索引本学科单篇 PPT 笔记与整本教材
│   ├── 第3章-事务与并发控制.md                  # [slides] 单章 PPT 直落学科目录（无多余子目录/单书 MOC）
│   ├── 第5讲-索引与B+树.md                      # [single_chapter] 单章讲义直落学科目录
│   ├── assets/
│   │   ├── 第3章-事务与并发控制_s001_fig01.png  # 带 <slug>_ 前缀，同目录多份 PPT 插图绝不冲突
│   │   └── 第5讲-索引与B+树_p002_fig01.png
│   └── Database-System-Concepts/                # [textbook] 整本教材独立子目录
│       ├── 00-总览-MOC.md                       # 三级总览：单书章节进度、掌握状态与 [[核心概念]]
│       ├── 01-第1章-关系模型.md
│       └── assets/
│           └── p001_fig01.png
└── 高等数学/
    ├── 00-高等数学-MOC.md
    └── 考研强化/                                # 可选细分专题（仅设置 --course 时创建）
        └── calc-kaoyan/
            └── 00-总览-MOC.md
```

> **安全重复同步保证**：在 Obsidian 中修改了某篇笔记的 `mastery: 已掌握` 并在文末 `## 个人批注与错题补充`（`<!-- user-notes:start -->` ... `<!-- user-notes:end -->`）写下课堂总结后，后续重新用 AI 优化笔记并同步时，你的掌握度与手写批注会被自动无损保留。

---

## 项目目录概览

```text
.
├── .agents/skills/pdf-review-notes/
│   ├── SKILL.md                       # 跨终端自适应 SOP
│   └── references/
│       ├── adaptive-modes.md          # slides / single_chapter / textbook 三大自适应策略
│       ├── note-template.md           # 通用模板规范与无损批注协议
│       ├── cli-reference.md           # `uv run study` 完整命令参考
│       └── templates/                 # 三大学科专用模板（stem_math / cs_engineering / concept_memory）
├── .claude/skills/pdf-review-notes    # Claude Code 自动发现软链接
├── AGENTS.md / CLAUDE.md / GEMINI.md  # 各终端 Agent 入口规则
├── src/ai_learning/
│   ├── cli.py                         # `uv run study` CLI 入口（含 obsidian / agents 子命令）
│   ├── config.py                      # `.env` + `.study-config.json` 配置管理
│   ├── pdf_pipeline/                  # PDF/PPTX 体检、自适应形态检测、离线 OCR、抽图与渲染
│   ├── notes/                         # 本地/Obsidian 直连笔记读写、官方 obsidian CLI 封装、分层 MOC
│   ├── agents/                        # Golutra 风格多 CLI 传输与 NDJSON 消息提取引擎（claude/codex/agy/gemini）
│   ├── llm/                           # 可选 OpenAI 兼容流式对话客户端
│   └── web/                           # FastAPI REST + SSE 后端与静态 SPA 托管
├── web/                               # Vite + React + TypeScript + Tailwind 工作台
├── data/books/                        # 解析后的资料数据、章节、插图与原页 PNG（git 忽略）
└── notes/                             # 本地工作区备用笔记目录（git 忽略）
```
