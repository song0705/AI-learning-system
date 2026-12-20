# 自适应资料形态与四种落盘/融合模式（`source_kind` & Append & Merge）

本文件只定义**不同资料形态的切章、融合与落盘策略**；所有写作格式、PPT 范围底线、标题术语、代码规范与 `## 引用资料` 细则统一遵循 [note-template.md](./note-template.md)，不再重复抄写。

---

## 1. 自动识别与落盘映射

| `source_kind` | 判定条件 | 切章与命名 | 插图防冲突命名 | Obsidian 直连落盘路径 |
| :--- | :--- | :--- | :--- | :--- |
| **`slides`** | 原生 `.pptx`，或横向页面占比 $\ge 60\%$（`width > height * 1.15`）的课件 PDF | 整份合并为 `ch01`，文件名 `<标题>.md` | `assets/<slug>_sXXX_figXX.png`（`.pptx`）或 `assets/<slug>_pXXX_figXX.png`（PDF） | `<Vault>/<subdir>/<具体学科>/[<细分专题>/]<标题>.md`（不建单书子目录与单书 MOC） |
| **`single_chapter`** | 纵向 PDF，总页数 $\le 35$ 且目录不足 2 章（单章讲义、实验手册、论文） | 整份合并为 `ch01`，文件名 `<标题>.md` | `assets/<slug>_pXXX_figXX.png` | `<Vault>/<subdir>/<具体学科>/[<细分专题>/]<标题>.md`（直落学科目录） |
| **`textbook`** | 多章目录（$\ge 2$ 章）或总页数 $> 35$ 的完整教材 | 按 TOC / 页块切为 `ch01`, `ch02`, ...，文件名 `01-<章名>.md` | `assets/pXXX_figXX.png` | `<Vault>/<subdir>/<具体学科>/[<细分专题>/]<slug>/`（含 `00-总览-MOC.md`） |

> [!important] 防冲突命名
> `slides` 与 `single_chapter` 模式下，同一学科目录共享 `assets/`；插图默认携带 `<slug>_` 前缀，绝不互相覆盖。

---

## 2. 模式一：`slides`（单章 PPT / 课件 PDF 融合模式）

1. **按知识依赖重组，严禁按页流水账**：禁止写成 `## 第1页 … ## 第2页 …`；按概念依赖把碎片要点、表格、图示与 `[讲者备注]`（Speaker Notes）融合为连贯单篇笔记。
2. **补全跳过的推导，严守 PPT 范围**：补齐 PPT 跳过的推导中间步与直觉桥梁，但不塞入 PPT 没讲的课外拓展算法或超纲章节。
3. **单篇直落学科目录**：Frontmatter 写 `source_kind: slides`、`pages: "Slide 1-N"`；正文零行内页码干扰，来源统一汇入文末 `## 引用资料`；同步后刷新 `00-<具体学科>-MOC.md` 与 `00-学习总览-Dashboard.md`。

---

## 3. 模式二：`single_chapter`（单章讲义 / 论文精读模式）

1. **单篇完整闭环**：不做机械页块切割，直接按对应学科模板输出一篇结构清晰的完整复习笔记；遇到 `formula_heavy_pages` / `scanned_pages` 必须核对 `pages/page_XXXX.png`。
2. **直落学科目录**：Frontmatter 写 `source_kind: single_chapter`、`pages: "P1-PN"`；不生成多余单书 MOC，自动联动更新学科 MOC 与 Dashboard。

---

## 4. 模式三：`textbook`（整本教材分章模式）

1. **逐章精读与核对**：按 `chapters` 列表逐章调用 `uv run study chapter <slug> chXX`，核对公式/扫描页截图后分别落盘；若教材作为某门课辅助资料，仍以授课 PPT 划定复习边界。
2. **维护三级联动 MOC**：单书目录下保存各章与 `00-总览-MOC.md`，同步后自动刷新二级学科 MOC 与一级 Dashboard。

---

## 5. 模式 4：多资料增量融合（Append & Merge）

适用于已有主笔记后，追加同章节的**补充课件、习题课 PPT、复习提纲或历年真题**。

### 触发方式
- **智能同主题合并（默认推荐）**：选择具体学科目录上传，或终端传 `uv run study parse <文件> --subject "<具体学科>" --smart-merge`。系统在同一学科内结合章节号护栏（不同章节号严格拒合）、主题相似度与前几页概念重合度自动判定：命中则挂载为 `sup01`/`sup02` 并写前存 `before_merge` 快照；未命中则新建笔记。
- **显式命令行追加**：`uv run study append <slug> "<补充文件>" [--chapter ch01]`（插图自动带 `<slug>_sup01_` 前缀）。

### 增量融合五条守则
1. **无损保留原精华与批注**：完整保留已有精炼正文、Frontmatter（尤其 `mastery`）及文末 `<!-- user-notes:start -->` ... `<!-- user-notes:end -->`。
2. **有机归位，不改原标题堆关键词**：将新增考点、例题、推导归位到对应小节，禁止在文末生硬粘成“补丁流水账”，也禁止给原标题追加关键词。
3. **正文零行内页码，文末 `## 引用资料` 追加来源**：正文不写 `(补充·Slide N)` 等标记；在文末 `## 引用资料` 中据实追加本次补充资料标题与涵盖范围。
4. **突出新增陷阱与自测**：新增高频易错点用 `> [!warning] 补充考点`，新增习题/真题收为折叠卡 `> [!question]- 补充自测：...`（保留原有自测题）。
5. **核对补充截图**：补充资料含 `formula_heavy_pages` 或 `ocr_pages` 时，务必查看 `data/books/<slug>/supplements/<sup_id>/pages/page_XXXX.png` 核准公式。
