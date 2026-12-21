# 交互式动态可视化图规范（`visual-html` + `algo-viz`）

工作台内置两层离线动态可视化渲染引擎（自动适配浅/深色主题、支持全屏）。本规范既约束**格式与引擎选择**，也约束**排版高度与“如何画才一眼看懂”**。

> **核心禁令**：涉及图论、树结构、链表、排序、动态规划、协议状态机、并发控制或物理存储机制的逐步演算时，**严禁退化成纯文字或纯表格的 `> [!steps]`**。`> [!steps]` 仅允许用于纯代数、SQL 或关系代数公式推演；静态概念无需分步。

---

## 1. 怎么画才好看懂（8 条硬规范，所有图必须遵守）

1. **一屏看完 + 左右横排优先**：
   - 整个交互组件总高度控制在 **320–450px（严禁超过 480px）**，保证在笔记本分屏工作台里也能一屏看完，绝不画出拖两屏的长图。
   - **优先左右分栏横排**（顶部 1 行紧凑控制条 + 左侧主画布 + 右侧同步代码与 1–2 行说明），严禁把图、数组、栈/队列、说明栏、代码区和手算表竖着叠成一长条。
2. **元素坐标固定 + 指针平滑过渡**：
   - 所有节点、数组格子、链表结点从第 0 步到最后一步**保持固定坐标**，绝不整图重排。
   - 指针/游标使用持久 SVG `<g>` 元素加 CSS `transform` 过渡动画（而非整张 `svg.innerHTML` 硬刷重建），点击「下一步」时能看清指针从哪滑到哪。
3. **每步只变一处 + 演到完整收尾**：
   - 点一次「下一步」只发生 **1 个原子变化**（比较一对元素、改写一个格子、断开/重连一条边、移动一个指针），并演完整个最小实例直到**明确收尾状态**（例如返回结果或循环退出），不半途停住，更禁止“点一下全换字 + 下面写一大段字”。
4. **旧值与断边保留淡色痕迹**：
   - 被覆盖的数组格/距离值在旁保留删除线旧值（如 `∞ → 5`）；被断开或拒绝的边保留虚线/淡灰旧痕，一眼对照“刚才改了什么”。
5. **原因就地标在变动处 + 说明框限 1–2 行**：
   - 把“为什么这样变”用 4–12 字的短标签直接贴在正在变动的格子、节点或边旁边。
   - 右侧说明框（`.note`）**严格限 1–2 行（≤ 40 字）**，只做 1 句话总结本步结论，严禁往说明框里塞三四行长段解释。
6. **全课固定只用 4 种语义色**（通过内置 CSS 变量自动适配浅/深色）：
   - **蓝（`--accent`）**：正在读取 / 当前检查的对象或指针
   - **橙（`--amber`）**：本步正在修改 / 写入 / 新候选值
   - **绿（`--green`）**：已确定 / 采纳 / 完成状态
   - **红（`--red`）**：冲突 / 拒绝 / 断链 / 错误写法失效点
   - 其余未参与元素一律中性灰（`--border` / `--text-muted`），绝不乱加第五种装饰色。
7. **右侧配 5–10 行同步高亮代码 + 易错点「错误写法」切换**：
   - 右侧放 **5–10 行简洁 C/C++ 核心代码**，每步高亮当前执行的 1–2 行，图与代码一一对应。
   - 遇到经典易错点（如指针赋值顺序写反、Dijkstra 遇到负边、二分边界漏写 `±1`、循环更新覆盖旧值），在顶部加一个 **「正确写法 / 错误写法」切换按钮**，让读者亲眼看到错误在哪一步失效（并把触发失效的节点/边界同步标红）。
8. **视觉克制，像教材插图而不是营销页（去 AI 味）**：
   - **标题只写一次**：只写在首行 `<!-- title: 单链表反转 -->`（名词短语，≤ 12 字），工作台卡片头会显示它；图内不再放 `<h2>` 大标题、副标题或“XX 原例与四阶段手算表 / 深度演示 / 完整流程”式修饰语。
   - **不套卡片**：沙盒 `body` 已在工作台卡片里，**不要再包带边框/阴影/圆角的外层 `.wrap` 卡片**，更不要卡中卡；分区一律用 `1px var(--border)` 细线。仅画布、代码区可各有一圈细边框。
   - **禁用装饰**：零 emoji（✅ ❌ ⚠️ 🎉 👉 ▶ ↻ 等）、零渐变、零 `box-shadow`/发光 ring、零胶囊（`border-radius: 999px`）按钮和“圆点 + 文字”状态胶囊、零脉冲/弹跳动画；圆角统一 `var(--radius)`（4px）。
   - **按钮**：直接沿用沙盒默认 `<button>` 样式（细边框、灰字、悬停变浅底），**不要写实心蓝底白字**；最多一个主按钮（「下一步」）只加粗字重；文案 2–4 字（上一步 / 下一步 / 播放 / 重置），不加箭头符号；控制条只占 1 行。
   - **颜色只表达状态**：大面积底色只用 `--surface` / `--bg`；4 种语义色只用于描边、文字和 `*-soft` 浅底（≤ 8% 透明度），不得用来填满按钮、标签页或整块说明框。
   - **文字去话术**：不写「点「下一步」开始…」「尚未开始」「让我们来看看」「恭喜，结果一致 ✅」之类引导/庆祝语；初始步直接陈述初始数据；结论写进最后一步的 1 行说明，不单独做绿色总结框。
   - **图例**：≤ 4 项、单行、每项「色块 + ≤ 6 字」（如“蓝 读取”“橙 本步写入”），放在画布下方一行灰字；不写成多行段落。
   - **字号字重**：正文 12–13px、代码 11.5–12px 等宽；只有当前值/当前代码行用 600 字重，其余 400–500，不全篇加粗。

---

## 2. 引擎选型：哪些用 `algo-viz`，哪些改用紧凑 `visual-html`

**不再盲目强制经典算法全用 `algo-viz`**。按实际渲染高度区分选用：

### A. 宽屏下高度可控的紧凑 `algo-viz` 预设

以下预设为单主视图或紧凑数组结构，宽屏下可直接传 `preset` + 授课 PPT 原例数据；但在**笔记本窄分屏**（右侧开着 AI 对话栏）下，若 `bst`、`merge_sort`、`bellman_ford`、`key_indexed_counting` 等仍容易撑到 650–850px，**优先改用 ≤ 450px 的横排 `visual-html`**：

| `preset` 名称 | 适用主题 | 说明 |
| :--- | :--- | :--- |
| `shortest_path_compare` | 最短路对比实验 | 三标签（Dijkstra \| DAG \| Bellman-Ford）× 双场景（非负权 \| 负边） |
| `bellman_ford` / `dag_shortest_path` | 单源最短路 | 单图 + 右侧控制与轮次卡（窄屏偏长时改 `visual-html`） |
| `insertion_sort` / `selection_sort` / `shell_sort` / `quick_sort` | 原地数组排序 | 单数组 + 代码 + 手算表 |
| `merge_sort` / `key_indexed_counting` / `lsd_radix_sort` | 辅助数组排序 | 2–3 条数组（窄屏偏长时改 `visual-html`） |
| `bst` | 二叉查找树插入 | 单树 + 插入轨迹（窄屏偏长时改 `visual-html`） |

```yaml
# 紧凑预设示例：最短路对比实验
preset: shortest_path_compare
title: "最短路：Dijkstra、DAG 与 Bellman-Ford"
defaultTab: bellman_ford
defaultScenario: neg
```

### B. 竖叠超长（>1000px）的多视图 `algo-viz` 预设 → **改用紧凑横排 `visual-html`**

以下预设因前端同时竖向堆叠主图、队列/栈、多个数组、说明卡、代码区与手算表，高度常超过 1,000px，**默认不要直接套用**，改用下面第 3 节的**横排紧凑 `visual-html`**（除非用户明确要求内置手算表）：

- `union_find`（树 + `id[]` + `sz[]` + 代码 + 手算表）
- `dfs` / `bfs`（图 + 栈/队列 + `edgeTo[]` + `marked[]` + 手算表）
- `topological_sort`（DAG + 入度数组 + 队列 + 输出 + 手算表）
- `prim` / `kruskal`（图 + 优先队列/边表 + 辅助结构 + 手算表）
- `dijkstra`（单预设竖叠过长；若只需对比原理，请用 `shortest_path_compare`）
- `heap_sort`（二叉树 + 数组 + 代码 + 手算表）
- `floyd_warshall`（图 + 完整二维矩阵 + 代码 + 手算表）

此外，内置预设未覆盖的专题（如**链表指针、红黑树旋转变色、B+ 树分裂合并、KMP 自动机、2PL/MVCC 时间线、TCP 滑动窗口、计组流水线冒险、几何/函数动态图**）也一律用紧凑横排 `visual-html`。

---

## 3. ` ```visual-html ` 沙盒变量与高标准示范样板

渲染器在离线 `iframe sandbox="allow-scripts"` 中运行，自动测量高度并同步浅/深色主题。**零外链 CDN**，一律使用内置 CSS 变量：
- 表面与文字（暖纸色，与工作台一致）：`--bg`（body 默认的浅灰图卡底色，用来和白色笔记页区分）、`--surface`（画布、节点、格子、代码区的白底，衬在 `--bg` 上）、`--surface-2`、`--border`、`--border-strong`、`--text`、`--text-muted`、`--text-subtle`
- **层次规则**：图卡底 `--bg` → 画布/代码区 `--surface` → 节点填充 `--surface` 或语义 `*-soft`。画布和代码区必须显式写 `background: var(--surface)`，不要让它们和图卡底同色；也不要把 body 改成白色（会和笔记页融在一起）
- 字体与圆角：`--font-sans`、`--font-mono`、`--radius`（4px）
- 沙盒已内置克制的 `<button>` 默认样式（细边框 + 灰字 + 悬停浅底），按钮无需自定义配色
- 固定 4 语义色：`--accent` / `--accent-soft` / `--accent-border`（蓝）、`--amber` / `--amber-soft` / `--amber-border`（橙）、`--green` / `--green-soft` / `--green-border`（绿）、`--red` / `--red-soft` / `--red-border`（红）

### 示范样板：单链表反转完整流程（总高 ~370px · 横排 · 指针平滑滑动 · 完整收尾 · 错写红高亮 NULL）

撰写自定义 `visual-html` 时，直接沿用以下骨架与持久化指针动画模式（替换数据与步骤数组即可）：

````markdown
```visual-html
<!-- title: 单链表反转 -->
<style>
  /* 不包外层卡片：body 已在工作台卡片内；按钮沿用沙盒默认样式 */
  .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; padding-bottom: 8px; margin-bottom: 10px; border-bottom: 1px solid var(--border); }
  .grp { display: flex; align-items: center; gap: 4px; }
  .pri { color: var(--text); font-weight: 600; }
  .on-mode { color: var(--text); background: var(--surface-2); }
  .err-on { color: var(--red); border-color: var(--red-border); }
  .idx { font: 11px var(--font-mono); color: var(--text-subtle); margin-left: 6px; }
  .grid { display: grid; grid-template-columns: 1.35fr 1fr; gap: 14px; align-items: start; }
  @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } }
  .stage { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 6px; }
  .legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 11px; color: var(--text-subtle); padding: 4px 2px 0; }
  .sw { display: inline-block; width: 9px; height: 9px; border: 1.5px solid; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
  .side { display: flex; flex-direction: column; gap: 8px; }
  .code { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 6px 0; font: 11.5px/1.65 var(--font-mono); }
  .cl { padding: 0 9px; white-space: pre; color: var(--text-muted); border-left: 2px solid transparent; }
  .cl.on { background: var(--accent-soft); color: var(--text); border-left-color: var(--accent); font-weight: 600; }
  .cl.bad { background: var(--red-soft); color: var(--red); border-left-color: var(--red); font-weight: 600; }
  .note { border-left: 2px solid var(--border-strong); padding: 1px 0 1px 9px; font-size: 12px; line-height: 1.55; color: var(--text-muted); min-height: 38px; }
  .note.bad { border-left-color: var(--red); color: var(--red); }
  .ptr { transition: transform 260ms cubic-bezier(.22, 1, .36, 1), opacity 180ms ease; }
  .node-shape { transition: fill 200ms ease, stroke 200ms ease; }
</style>
<div>
  <div class="bar">
    <div class="grp">
      <button id="prevBtn">上一步</button>
      <button class="pri" id="nextBtn">下一步</button>
      <button id="resetBtn">重置</button>
      <span class="idx" id="stepIdx"></span>
    </div>
    <div class="grp">
      <button id="modeOk">正确写法</button>
      <button id="modeBad">错写：漏存 next</button>
    </div>
  </div>
  <div class="grid">
    <div class="stage">
      <svg id="svg" viewBox="0 0 430 190" style="width:100%;height:auto;display:block;">
        <defs>
          <marker id="ar-norm" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 Z" fill="var(--text-muted)"/></marker>
          <marker id="ar-read" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 Z" fill="var(--accent)"/></marker>
          <marker id="ar-write" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 Z" fill="var(--amber)"/></marker>
          <marker id="ar-done" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 Z" fill="var(--green)"/></marker>
          <marker id="ar-lost" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 Z" fill="var(--red)"/></marker>
        </defs>
        <g id="layer-edges"></g>
        <!-- 固定坐标节点：NULL(38), A(128), B(238), C(348) -->
        <rect id="node-null" class="node-shape" x="14" y="84" width="48" height="32" rx="6" fill="var(--surface-2)" stroke="var(--border)" stroke-dasharray="3 2" stroke-width="1.8"/>
        <text id="txt-null" x="38" y="104" text-anchor="middle" font-size="11" font-weight="600" fill="var(--text-muted)">NULL</text>
        <circle id="node-A" class="node-shape" cx="128" cy="100" r="22" fill="var(--surface)" stroke="var(--border)" stroke-width="2.2"/>
        <text x="128" y="105" text-anchor="middle" font-size="14" font-weight="700" fill="var(--text)">A</text>
        <circle id="node-B" class="node-shape" cx="238" cy="100" r="22" fill="var(--surface)" stroke="var(--border)" stroke-width="2.2"/>
        <text x="238" y="105" text-anchor="middle" font-size="14" font-weight="700" fill="var(--text)">B</text>
        <circle id="node-C" class="node-shape" cx="348" cy="100" r="22" fill="var(--surface)" stroke="var(--border)" stroke-width="2.2"/>
        <text x="348" y="105" text-anchor="middle" font-size="14" font-weight="700" fill="var(--text)">C</text>
        <!-- 持久指针组：CSS transform 平滑滑动 -->
        <g id="ptr-pre" class="ptr"><text x="0" y="0" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--green)">pre</text></g>
        <g id="ptr-cur" class="ptr"><text x="0" y="0" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--accent)">cur</text></g>
        <g id="ptr-nxt" class="ptr"><text x="0" y="0" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--amber)">nxt</text></g>
        <g id="layer-badge"></g>
      </svg>
      <div class="legend">
        <span><i class="sw" style="border-color:var(--accent)"></i>蓝 读取</span>
        <span><i class="sw" style="border-color:var(--amber)"></i>橙 本步改写</span>
        <span><i class="sw" style="border-color:var(--green)"></i>绿 已完成</span>
        <span><i class="sw" style="border-color:var(--red)"></i>红 断链</span>
      </div>
    </div>
    <div class="side">
      <div class="code" id="codeBox"></div>
      <div class="note" id="noteBox"></div>
    </div>
  </div>
</div>
<script>
const CODE_OK = [
  "Node *pre = nullptr, *cur = head;",
  "while (cur != nullptr) {",
  "  Node *nxt = cur->next; // 先存后继",
  "  cur->next = pre;       // 反转当前边",
  "  pre = cur; cur = nxt;  // 双指针右移",
  "}",
  "return pre;              // 新表头"
];
const CODE_BAD = [
  "Node *pre = nullptr, *cur = head;",
  "while (cur != nullptr) {",
  "  cur->next = pre;       // 错：直接覆盖 next",
  "  pre = cur;",
  "  cur = cur->next;       // 读到新值 NULL！",
  "}",
  "return pre;              // B、C 永久失联"
];
const X = { null: 38, A: 128, B: 238, C: 348 };
const STEPS_OK = [
  { line: 0, pre: "null", cur: "A", nxt: null, edges: [["A","B","norm"],["B","C","norm"]], ghost: [], done: [], badge: { x: 128, y: 40, txt: "初始化 pre=NULL, cur=A", c: "accent" }, note: "节点坐标固定，每轮依次反转 A、B、C 三条边。" },
  { line: 2, pre: "null", cur: "A", nxt: "B", edges: [["A","B","read"],["B","C","norm"]], ghost: [], done: [], badge: { x: 238, y: 40, txt: "nxt 锁住后继 B", c: "accent" }, note: "先保存 B，避免改写 A->next 后丢失后半段。" },
  { line: 3, pre: "null", cur: "A", nxt: "B", edges: [["A","null","write"],["B","C","norm"]], ghost: [["A","B"]], done: ["A"], badge: { x: 83, y: 40, txt: "A->next: B → NULL", c: "amber" }, note: "只改 1 条边：A 指向 NULL，虚线留原 A→B 旧痕。" },
  { line: 4, pre: "A", cur: "B", nxt: "B", edges: [["A","null","done"],["B","C","norm"]], ghost: [], done: ["A"], badge: { x: 183, y: 40, txt: "pre→A, cur→B", c: "green" }, note: "A 反转完成；双指针平滑右移准备处理 B。" },
  { line: 3, pre: "A", cur: "B", nxt: "C", edges: [["A","null","done"],["B","A","write"]], ghost: [["B","C"]], done: ["A","B"], badge: { x: 183, y: 40, txt: "存 nxt=C 后，B->next: C → A", c: "amber" }, note: "第 2 轮：锁住 C 后将 B->next 指向 A。" },
  { line: 4, pre: "B", cur: "C", nxt: "C", edges: [["A","null","done"],["B","A","done"]], ghost: [], done: ["A","B"], badge: { x: 293, y: 40, txt: "pre→B, cur→C", c: "green" }, note: "B 反转完成，推进到最后一个节点 C。" },
  { line: 3, pre: "B", cur: "C", nxt: null, edges: [["A","null","done"],["B","A","done"],["C","B","write"]], ghost: [], done: ["A","B","C"], badge: { x: 293, y: 40, txt: "C->next: NULL → B", c: "amber" }, note: "第 3 轮：C 的原后继为 NULL，反转指向 B。" },
  { line: 6, pre: "C", cur: "null", nxt: null, edges: [["A","null","done"],["B","A","done"],["C","B","done"]], ghost: [], done: ["A","B","C"], badge: { x: 348, y: 40, txt: "cur==NULL 退出，返回新表头 C", c: "green" }, note: "反转收尾：链表变为 C → B → A → NULL。" }
];
const STEPS_BAD = [
  { line: 0, pre: "null", cur: "A", nxt: null, edges: [["A","B","norm"],["B","C","norm"]], ghost: [], done: [], badge: { x: 128, y: 40, txt: "初始状态相同", c: "accent" }, note: "对比写法：跳过保存 nxt，直接改写 cur->next。" },
  { line: 2, pre: "null", cur: "A", nxt: null, edges: [["A","null","write"],["B","C","lost"]], ghost: [["A","B"]], done: [], bad: true, badge: { x: 183, y: 40, txt: "A→B 断开，B→C 失去入口", c: "red" }, note: "A->next 被覆盖为 NULL 后，B、C 整段彻底失联。" },
  { line: 4, pre: "A", cur: "null", nxt: null, edges: [["A","null","done"],["B","C","lost"]], ghost: [["A","B"]], done: [], bad: true, nullBad: true, badge: { x: 130, y: 40, txt: "cur 误跳到 NULL，循环提前退出", c: "red" }, note: "cur 读到刚改写的 NULL 提前结束，仅剩孤立节点 A。" }
];

let mode = "ok", idx = 0;
function setPtr(id, target, row) {
  const g = document.getElementById(id);
  if (!target) { g.style.opacity = "0"; return; }
  g.style.opacity = "1";
  g.style.transform = `translate(${X[target]}px, ${142 + row * 17}px)`;
}
function render() {
  const steps = mode === "ok" ? STEPS_OK : STEPS_BAD;
  const code = mode === "ok" ? CODE_OK : CODE_BAD;
  const s = steps[idx];
  document.getElementById("stepIdx").textContent = `${idx + 1}/${steps.length}`;
  document.getElementById("prevBtn").disabled = idx === 0;
  document.getElementById("nextBtn").disabled = idx === steps.length - 1;
  document.getElementById("modeOk").className = mode === "ok" ? "on-mode" : "";
  document.getElementById("modeBad").className = mode === "bad" ? "err-on" : "";

  document.getElementById("codeBox").innerHTML = code.map((ln, i) =>
    `<div class="cl ${i === s.line ? (s.bad ? "bad" : "on") : ""}">${ln.replace(/</g,"&lt;")}</div>`
  ).join("");
  const nb = document.getElementById("noteBox");
  nb.textContent = s.note;
  nb.className = s.bad ? "note bad" : "note";

  // 更新边与断链旧痕
  let edgesHtml = "";
  for (const [u, v] of s.ghost) {
    edgesHtml += `<line x1="${X[u]+24}" y1="100" x2="${X[v]-24}" y2="100" stroke="var(--red)" stroke-opacity="0.45" stroke-width="2" stroke-dasharray="5 4"/>`;
  }
  for (const [u, v, st] of s.edges) {
    const rev = X[v] < X[u];
    const x1 = rev ? X[u] - 24 : X[u] + 24;
    const x2 = rev ? X[v] + 28 : X[v] - 28;
    const stroke = st==="read"?"var(--accent)":st==="write"?"var(--amber)":st==="done"?"var(--green)":st==="lost"?"var(--red)":"var(--text-muted)";
    edgesHtml += `<line x1="${x1}" y1="100" x2="${x2}" y2="100" stroke="${stroke}" stroke-width="${st==='norm'?2:2.6}" marker-end="url(#ar-${st})"/>`;
  }
  document.getElementById("layer-edges").innerHTML = edgesHtml;

  // 更新固定节点颜色（含 NULL 失效红高亮）
  const nullRect = document.getElementById("node-null");
  const nullTxt = document.getElementById("txt-null");
  nullRect.setAttribute("fill", s.nullBad ? "var(--red-soft)" : "var(--surface-2)");
  nullRect.setAttribute("stroke", s.nullBad ? "var(--red)" : "var(--border)");
  nullTxt.setAttribute("fill", s.nullBad ? "var(--red)" : "var(--text-muted)");
  for (const id of ["A","B","C"]) {
    const el = document.getElementById(`node-${id}`);
    const isLost = s.bad && (id === "B" || id === "C");
    const isDone = s.done.includes(id);
    const isCur = s.cur === id;
    el.setAttribute("stroke", isLost ? "var(--red)" : isDone ? "var(--green)" : isCur ? "var(--accent)" : "var(--border)");
    el.setAttribute("fill", isLost ? "var(--red-soft)" : isDone ? "var(--green-soft)" : isCur ? "var(--accent-soft)" : "var(--surface)");
  }

  // 平滑移动指针（同位置自动错行）
  const stack = {};
  for (const [id, at] of [["ptr-pre", s.pre], ["ptr-cur", s.cur], ["ptr-nxt", s.nxt]]) {
    const row = at ? (stack[at] || 0) : 0;
    if (at) stack[at] = row + 1;
    setPtr(id, at, row);
  }

  // 就地原因标注
  const badgeLayer = document.getElementById("layer-badge");
  if (s.badge) {
    const w = Math.min(260, Math.max(120, s.badge.txt.length * 10 + 18));
    const bx = Math.max(6, Math.min(424 - w, s.badge.x - w / 2));
    badgeLayer.innerHTML = `<rect x="${bx}" y="${s.badge.y - 14}" width="${w}" height="22" rx="3" fill="var(--surface)" stroke="var(--${s.badge.c}-border)"/>
      <text x="${bx + w/2}" y="${s.badge.y + 1}" text-anchor="middle" font-size="11" fill="var(--${s.badge.c})">${s.badge.txt}</text>`;
  } else {
    badgeLayer.innerHTML = "";
  }
}
document.getElementById("prevBtn").onclick = () => { if (idx > 0) { idx--; render(); } };
document.getElementById("nextBtn").onclick = () => { const n = (mode==="ok"?STEPS_OK:STEPS_BAD).length; if (idx < n-1) { idx++; render(); } };
document.getElementById("resetBtn").onclick = () => { idx = 0; render(); };
document.getElementById("modeOk").onclick = () => { mode = "ok"; idx = 0; render(); };
document.getElementById("modeBad").onclick = () => { mode = "bad"; idx = 0; render(); };
render();
</script>
```
````

---

## 4. 交付速检（画完必查）
- 整体高度是否在 **320–450px（≤ 480px）** 内、优先左右横排？
- 所有节点/格子是否固定坐标、指针是否平滑滑动、每步是否只变 1 处并演完完整收尾？
- 旧值/断边是否留痕，原因是否就地标在变动处，且右侧说明框严控 **1–2 行（≤ 40 字）**？
- 颜色是否严格限于蓝/橙/绿/红 4 色，右侧是否配 5–10 行同步高亮代码？
- 去 AI 味：图内无重复大标题、无外层卡片/卡中卡、无 emoji/渐变/阴影/胶囊/实心蓝按钮，按钮文案 2–4 字，图例 ≤ 4 项单行，无「点下一步开始」「✅ 结果一致」之类话术？
