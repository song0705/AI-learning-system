# `uv run study` CLI 工具链参考

所有命令均在仓库根目录通过 `uv run study <subcommand>` 执行，全面支持 **`.pdf` 与 `.pptx`** 解析、**自适应资料形态（`slides` / `single_chapter` / `textbook`）**、**官方 `obsidian` CLI 直连仓库** 以及 **本地多终端 CLI 检测**。

## 1. 连接与管理 Obsidian Vault：`obsidian`
通过官方 `obsidian` CLI 检测当前活跃仓库并一键直连（`storage_mode: obsidian_direct`）：
```bash
# 查看 Obsidian CLI 状态、运行中的 Vault 列表与当前直连目录
uv run study obsidian status

# 自动检测活跃 Obsidian Vault 并初始化 <Vault>/AI复习笔记/00-学习总览-Dashboard.md
uv run study obsidian connect
# 或显式指定仓库路径与子目录：
uv run study obsidian connect --vault "/path/to/ObsidianVault" --subdir "AI复习笔记"

# 直接在本地 Obsidian 客户端中打开指定笔记
uv run study obsidian open <slug> <note_filename>
```

## 2. 检测本地可用终端 CLI：`agents`
检测当前机器上可直接被 Web 工作台调度执行的本地 AI 终端 CLI（`claude`、`codex`、`agy`、`gemini`）：
```bash
uv run study agents [--json]
```
返回每个 CLI 引擎的安装状态、命令路径、是否支持多轮会话恢复（`supports_resume`）及当前默认驱动。

## 3. 体检 PDF / PPTX：`inspect`
```bash
uv run study inspect "<pdf_or_pptx_path>" [--chunk-pages 15] [--toc-level 1] [--json | --pretty]
```
返回字段要点：
- `source_kind`：自动判定结果（`slides` / `single_chapter` / `textbook`）
- `page_count` / `has_toc` / `toc`
- `scanned_pages` / `scanned_ratio`
- `formula_heavy_pages` / `formula_ratio`
- `recommended_ocr_mode` (`auto` | `always` | `off`)
- `proposed_chapters`：建议章节边界（`slides` 与 `single_chapter` 自动保持单一连贯 `ch01`；`textbook` 按 TOC → 标题 → 页块拆分）

## 4. 解析课件与教材（PDF / PPTX + OCR）：`parse`
```bash
uv run study parse "<pdf_or_pptx_path>" \
  [--book <slug>] \
  [--title "<标题>"] \
  [--subject "<具体学科，如 数据库系统 / 线性代数 / 操作系统>"] \
  [--course "<细分专题，可选，如 考研强化>"] \
  [--kind auto|slides|single_chapter|textbook] \
  [--template stem_math|cs_engineering|concept_memory] \
  [--ocr auto|always|off] \
  [--ocr-backend auto|rapidocr|tesseract] \
  [--render-pages | --no-render-pages] \
  [--dpi 160] \
  [--extract-images | --no-extract-images] \
  [--chunk-pages 15] \
  [--copy-pdf]
```
说明：
- 支持 `.pdf` 与 `.pptx`：
  - `.pptx` 自动提取每页标题、层级要点、Markdown 表格、`[讲者备注]`（Speaker Notes）与非装饰性内嵌图片（过滤 `< 100x70` 图标，按 `assets/<slug>_sXXX_figXX.png` 命名防冲突）；若本机已安装 LibreOffice (`soffice`) 且开启 `--render-pages`，还会自动渲染高清幻灯片原图供公式核对与低文本页 OCR。
  - 横向占比 $\ge 60\%$ 的导出课件 PDF 自动识别为 `slides`；$\le 35$ 页且无多章目录的纵向 PDF 自动识别为 `single_chapter`；其余为 `textbook`。
- `--kind` 默认 `auto`，必要时可显式覆盖为 `slides`、`single_chapter` 或 `textbook`。
- `--subject` 推荐直接填写具体学科名（如 `高等数学`、`线性代数`、`数据库系统`、`操作系统`、`微观经济学`），默认 `未分类`。
- `--course` 为可选细分专题（默认留空）；仅在需要二次归档（如 `考研强化`、`期末冲刺`）时填写。
- `--template` 省略时会根据 `--subject` / `--course` / 标题自动推断 `stem_math`、`cs_engineering` 或 `concept_memory`。

产物目录 `data/books/<slug>/`：
- `meta.json`：全书元数据（含 `source_kind`、`subject`、`course`、`template_profile`、`supplements`）与章节列表
- `chapters/chXX.md` & `chapters/chXX.json`：按章整理好的原文、讲者备注、Markdown 表格与 OCR 文本
- `pages/page_0001.png`：每页高清渲染图（供多模态 Agent 核对复杂公式/图表）
- `supplements/sup01/`：追加的补充资料解析产物（`content.md`、`content.json`、`pages/page_0001.png`）
- `history/<safe_stem>/`：笔记写前自动快照（SHA-256 去重、自动裁剪旧版本，支持一键无损回滚）
- `assets/`：提取的嵌入式插图（`slides`/`single_chapter` 带 `<slug>_` 前缀，补充资料带 `<slug>_sup01_` 前缀防同目录冲突，`textbook` 为 `p001_fig01.png`）

## 5. 修改学科与模板：`set-subject`
```bash
uv run study set-subject <slug> \
  [--subject "<具体学科>"] \
  [--course "<细分专题或空字符串>"] \
  [--template stem_math|cs_engineering|concept_memory] \
  [--title "<新标题>"]
```
更新 `data/books/<slug>/meta.json`（修改 `--subject` 且未显式指定 `--template` 时自动重新推断模板）；若已存在 `00-总览-MOC.md` 会同步刷新。

## 6. 查看资料清单：`list`
```bash
uv run study list [--json]
```
表格展示 `Slug`、标题、资料类型（`slides`/`single_chapter`/`textbook`）、学科/专题、模板、页数、OCR 页、笔记进度与 MOC 状态。

## 7. 读取单章/课件原文：`chapter`
```bash
uv run study chapter <slug> <chapter_id> [--json]
```
默认输出可读 Markdown（`slides` 按 `## Slide N` 展示含 `[讲者备注]` 与表格；PDF 按 `## Page N` 展示含 OCR 标记、插图列表与原页 PNG 路径）。

## 8. 保存笔记：`save-note`
直连模式下自动写入 Obsidian 目标分层目录、同步插图并刷新学科 MOC 与总览 Dashboard：
```bash
uv run study save-note <slug> <note_filename> --from-file /tmp/note.md [--sync]
```

## 9. 生成/更新单书总览索引：`build-moc`
```bash
uv run study build-moc <slug>
```
适用于 `textbook` 模式：生成 `00-总览-MOC.md`，包含 `subject` / `course` / 嵌套标签、上级导航 `[[00-<具体学科>-MOC]]` 与 `[[00-学习总览-Dashboard]]`、章节进度表及 `[[核心概念]]` 索引。

## 10. 同步到 Obsidian Vault：`sync-obsidian`
```bash
uv run study sync-obsidian <slug> \
  [--vault "/path/to/ObsidianVault"] \
  [--subdir "AI复习笔记"] \
  [--rebuild-moc | --no-rebuild-moc] \
  [--preserve-user-edits | --overwrite]
```
同步动作：
1. 按 `source_kind` 与具体学科分层落盘：
   - **`slides` / `single_chapter`**：直接落盘 `<vault>/<subdir>/<具体学科>/[<细分专题>/]<标题>.md`（与带 `<slug>_` 前缀的 `assets/`，不建多余单书子目录或单书 MOC）。
   - **`textbook`**：落盘 `<vault>/<subdir>/<具体学科>/[<细分专题>/]<slug>/` 并刷新单书 `00-总览-MOC.md`。
2. 默认开启 `--preserve-user-edits`：自动保留用户在 Obsidian 中修改的 `mastery` 状态以及 `<!-- user-notes:start -->...<!-- user-notes:end -->`（或 `## 个人批注与错题补充`）中的手写批注；传 `--overwrite` 可强制全量覆盖。
3. 自动生成/刷新二级学科总览 `<vault>/<subdir>/<具体学科>/00-<具体学科>-MOC.md`（同时收录单篇 PPT/讲义笔记与整本教材）。
4. 自动生成/刷新一级学习总览 `<vault>/<subdir>/00-学习总览-Dashboard.md`。

## 11. 追加补充资料（多资料增量融合）：`append`
将配套习题课 PPT（`.pptx`）、期末复习提纲 PDF、实验指导或真题追加挂载到已有 `<slug>` 上（不修改原笔记，供模式 4 增量融合）：
```bash
uv run study append <book_slug> "<supplement_pdf_or_pptx>" \
  [--chapter ch01] \
  [--title "<补充资料标题>"] \
  [--ocr auto|always|off] \
  [--render-pages | --no-render-pages]
```
说明：
- 自动按顺序分配 `sup01`、`sup02`…，解析结果保存在 `data/books/<slug>/supplements/<sup_id>/content.md` 与 `content.json`，渲染原页保存在 `supplements/<sup_id>/pages/page_XXXX.png`。
- 提取的补充插图使用防冲突前缀 `assets/<slug>_<sup_id>_pXXX_figXX.png`（PDF）或 `assets/<slug>_<sup_id>_sXXX_figXX.png`（PPTX），不会覆盖主课件插图。
- 更新 `meta.json` 中的 `supplements` 数组；已有 Obsidian 笔记保持原封不动，待 Agent 按 [adaptive-modes.md](./adaptive-modes.md) 模式 4 融合写入。

## 12. 写前自动历史快照与一键回滚：`history` / `rollback`
在 CLI 自动改写（`before_cli:<driver>`）、多资料融合（`before_merge:<file>`）、应用画布改写（`before_canvas_apply`）等写入操作前，系统会自动为现有笔记保存去重历史快照（存放在 `data/books/<slug>/history/<safe_stem>/`，按 SHA-256 去重并自动保留最近 25 份）。

```bash
# 查看指定笔记的历史快照列表（按时间倒序，含快照 ID、触发原因、字符数与增减量）
uv run study history <book_slug> <note_filename> [--json]

# 一键回滚至指定历史快照（回滚前会自动保存一份 before_rollback 安全快照）
uv run study rollback <book_slug> <note_filename> <snapshot_id>
```
说明：
- `rollback` 在恢复目标版本前会先将当前笔记自动备份为 `reason="before_rollback"` 快照，避免误操作丢失最新内容。
- 在 Obsidian 直连模式下，回滚会直接写回对应 Obsidian Vault 目标笔记并自动刷新分层 MOC 与学习总览 Dashboard。

## 13. 配置与启动 Web 工作台：`config` / `serve`
```bash
uv run study config --vault "/path/to/ObsidianVault" --subdir "AI复习笔记"
uv run study serve --port 8000
```
Web 工作台提供 Obsidian 直连门控、多文件异步批量上传队列、**新建笔记 / 追加融合**双模式切换、**自由切换本地终端 CLI（`claude` / `codex` / `agy` / `gemini`）** 流式执行追踪、**精准上下文路由**、**历史快照与一键回滚**、补充资料页对照以及「在 Obsidian 中打开」一键跳转。
