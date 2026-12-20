import type {
  ArrayCell,
  ArrayPointer,
  GraphEdge,
  GraphNode,
  LegendItem,
  MilestoneDef,
  PhaseSpec,
  RawAlgoVizSpec,
  StepSpec,
  TreeNode,
  VizStructure,
} from './types.ts';

function normalizePresetKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function asStringArray(input: unknown, fallback: string[]): string[] {
  if (!Array.isArray(input) || input.length === 0) return fallback;
  return input.map((v) => String(v));
}

function asNumberArray(input: unknown, fallback: number[]): number[] {
  if (!Array.isArray(input) || input.length === 0) return fallback;
  const nums = input.map((v) => Number(v));
  return nums.every((n) => Number.isFinite(n)) ? nums : fallback;
}

function defaultLegend(states: LegendItem['state'][]): LegendItem[] {
  const map: Record<LegendItem['state'], string> = {
    read: '蓝色「读」= 本步读取的源位置',
    write: '橙色「写」= 本步被修改 / 写入的格',
    compare: '紫色「比」= 本步参与比较的元素',
    swap: '红色「换」= 本步交换的两个位置',
    done: '绿色「定」= 已最终归位 / 确定加入结果',
    active: '青蓝「焦」= 当前处理的焦点节点',
    empty: '虚线空槽 = 尚未写入',
    stale: '虚线 = 尚未被覆盖的旧值',
    rejected: '更新被拒绝',
    sub: '小数字 = 原下标（不是键）',
    red_edge: '粗红边 = 红黑树红链接',
    default: '常规格',
  };
  return states.map((state) => ({ state, label: map[state] }));
}

// ---------------------------------------------------------------------------
// 1. Key-Indexed Counting (键索引计数 — 4 phases, aux[], count[], 手算表)
// ---------------------------------------------------------------------------
function buildKeyIndexedCounting(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const items = asStringArray(raw.input, [
    'd', 'a', 'c', 'f', 'f', 'b', 'd', 'b', 'f', 'b', 'e', 'a',
  ]);
  const n = items.length;
  const derivedAlpha = Array.from(new Set(items)).sort();
  const alphabet = asStringArray(raw.alphabet, derivedAlpha);
  const R = alphabet.length;
  const keyOf = (ch: string): number => {
    const idx = alphabet.indexOf(ch);
    return idx >= 0 ? idx : 0;
  };
  const countHeaders = ['-', ...alphabet];

  const phases: PhaseSpec[] = [
    {
      id: 'freq',
      label: '统计频率',
      codeTitle: '阶段 1 代码 · 统计频率',
      codeLang: 'cpp',
      code: [
        '// 阶段 1 统计频率：键 k 的频率放进 count[k+1]',
        `int count[R + 1] = {0};          // R = ${R} -> count[0..${R}]`,
        `for (int i = 0; i < N; i++) {    // N = ${n}, 从小到大扫描`,
        `    int k = key(a[i]);           // 键: ${alphabet[0]}..${alphabet[R - 1]} -> 0..${R - 1}`,
        '    count[k + 1]++;              // 频率 +1（错位存进 k+1）',
        '}',
      ].join('\n'),
    },
    {
      id: 'cum',
      label: '计算累计值',
      codeTitle: '阶段 2 代码 · 频率转起始下标',
      codeLang: 'cpp',
      code: [
        '// 阶段 2 前缀和：count[r] 变为键 r 在 aux[] 中的起始下标',
        `for (int r = 0; r < R; r++) {    // r = 0..${R - 1}`,
        '    count[r + 1] += count[r];    // 累加前一项，得到下一个键的起点',
        '}',
        '// 结束后：键 k 应从 count[k] 开始依次写入 aux[]',
      ].join('\n'),
    },
    {
      id: 'dist',
      label: '分发到 aux',
      codeTitle: '阶段 3 代码 · 按序稳定分发',
      codeLang: 'cpp',
      code: [
        '// 阶段 3 分发：从左到右扫描 a[]，保证相同键保持原相对次序',
        'for (int i = 0; i < N; i++) {',
        '    int k = key(a[i]);',
        '    int pos = count[k]++;        // 取当前写入槽位，同时指针 +1',
        '    aux[pos] = a[i];             // 稳定落位到 aux[pos]',
        '}',
      ].join('\n'),
    },
    {
      id: 'copy',
      label: '拷回 a',
      codeTitle: '阶段 4 代码 · 写回原数组',
      codeLang: 'cpp',
      code: [
        '// 阶段 4 回写：用排好序的 aux[] 逐格覆盖原数组 a[]',
        'for (int i = 0; i < N; i++) {',
        '    a[i] = aux[i];               // 覆盖旧值，完成后全表有序且稳定',
        '}',
      ].join('\n'),
    },
  ];

  const milestones: MilestoneDef[] = [
    { id: 'm1', label: `1. 统计频率 结束 → count[0..${R}]` },
    { id: 'm2', label: `2. 计算累计值 结束 → count[0..${R}]` },
    { id: 'm3', label: `3. 分发到 aux 结束 → count[0..${R}]` },
    { id: 'm4', label: `4. 拷回 a 结束 → a[0..${n - 1}]` },
  ];

  interface Rec {
    val: string;
    orig: number;
  }
  const aArr: Rec[] = items.map((val, idx) => ({ val, orig: idx }));
  const auxArr: (Rec | null)[] = Array.from({ length: n }, () => null);
  const countArr: number[] = Array.from({ length: R + 1 }, () => 0);

  const makeStructures = (
    aStates: Record<number, ArrayCell['state']>,
    auxStates: Record<number, ArrayCell['state']>,
    cntStates: Record<number, ArrayCell['state']>,
    aPointers: ArrayPointer[] = [],
    auxPointers: ArrayPointer[] = [],
    cntPointers: ArrayPointer[] = []
  ): VizStructure[] => [
    {
      kind: 'array',
      id: 'a',
      label: 'a[]',
      description: '当前数组（记录 = 键字母；下方小数字 = 原下标）',
      showIndexRow: false,
      cells: aArr.map((rec, idx) => ({
        value: rec.val,
        sub: rec.orig,
        state: aStates[idx] ?? 'default',
      })),
      pointers: aPointers,
    },
    {
      kind: 'array',
      id: 'aux',
      label: 'aux[]',
      description: '辅助数组（阶段 3 写入，阶段 4 读回）',
      showIndexRow: false,
      cells: auxArr.map((rec, idx) => ({
        value: rec ? rec.val : null,
        sub: rec ? rec.orig : null,
        state: auxStates[idx] ?? (rec ? 'default' : 'empty'),
      })),
      pointers: auxPointers,
    },
    {
      kind: 'array',
      id: 'count',
      label: 'count[]',
      description: `${R + 1} 格 = R+1（下标 0..${R}，标签与下标对齐；键 k 的频率在 count[k+1]）`,
      headers: countHeaders,
      showIndexRow: true,
      cells: countArr.map((v, idx) => ({
        value: v,
        state: cntStates[idx] ?? 'default',
      })),
      pointers: cntPointers,
    },
  ];

  const steps: StepSpec[] = [];

  // Phase 1: frequency count
  for (let i = 0; i < n; i += 1) {
    const rec = aArr[i];
    const k = keyOf(rec.val);
    const prev = countArr[k + 1];
    countArr[k + 1] = prev + 1;
    const isLast = i === n - 1;
    steps.push({
      phase: 'freq',
      title: `统计频率 · i = ${i}`,
      caption: `读 a[${i}] = '${rec.val}'（键 k = ${k}），写入 count[${k + 1}]：${prev} → ${countArr[k + 1]}。`,
      detail: `扫描到 a[${i}] = '${rec.val}'（原下标 ${rec.orig}）。因为错位一位存储，键 ${k}（'${rec.val}'）的频次累加在 count[${k + 1}]，这样 count[0] 永远保持 0 作为后续前缀和起点。`,
      activeLines: [3, 4, 5],
      lineNote: `i=${i}, k=${k}, count[${k + 1}]=${countArr[k + 1]}`,
      vars: [
        { name: 'i', value: i },
        { name: 'a[i]', value: `'${rec.val}'` },
        { name: 'k', value: k },
        { name: `count[${k + 1}]`, value: `${prev} → ${countArr[k + 1]}`, highlight: true },
      ],
      structures: makeStructures(
        { [i]: 'read' },
        {},
        { [k + 1]: 'write' },
        [{ index: i, label: 'i', color: 'blue', position: 'top' }],
        [],
        [{ index: k + 1, label: 'k+1', color: 'orange', position: 'bottom' }]
      ),
      isPhaseEnd: isLast,
      milestone: isLast
        ? {
            id: 'm1',
            values: [...countArr],
            headers: countHeaders,
          }
        : undefined,
    });
  }

  // Phase 2: prefix sums
  for (let r = 0; r < R; r += 1) {
    const leftVal = countArr[r];
    const oldVal = countArr[r + 1];
    countArr[r + 1] = oldVal + leftVal;
    const isLast = r === R - 1;
    steps.push({
      phase: 'cum',
      title: `计算累计值 · r = ${r}`,
      caption: `读 count[${r}] = ${leftVal}，累加到 count[${r + 1}]：${oldVal} + ${leftVal} = ${countArr[r + 1]}。`,
      detail: `键 '${alphabet[r]}' 在 aux[] 中的写入区间确定为 [${leftVal}..${countArr[r + 1] - 1}]（共 ${oldVal} 个元素），下一键从下标 ${countArr[r + 1]} 开始。`,
      activeLines: [2, 3],
      lineNote: `count[${r + 1}] = ${oldVal} + ${leftVal} = ${countArr[r + 1]}`,
      vars: [
        { name: 'r', value: r },
        { name: `count[${r}]`, value: leftVal },
        { name: `count[${r + 1}]`, value: `${oldVal} → ${countArr[r + 1]}`, highlight: true },
      ],
      structures: makeStructures(
        {},
        {},
        { [r]: 'read', [r + 1]: 'write' },
        [],
        [],
        [
          { index: r, label: 'r', color: 'blue', position: 'bottom' },
          { index: r + 1, label: 'r+1', color: 'orange', position: 'bottom' },
        ]
      ),
      isPhaseEnd: isLast,
      milestone: isLast
        ? {
            id: 'm2',
            values: [...countArr],
            headers: countHeaders,
          }
        : undefined,
    });
  }

  // Phase 3: distribute to aux[]
  for (let i = 0; i < n; i += 1) {
    const rec = aArr[i];
    const k = keyOf(rec.val);
    const pos = countArr[k];
    auxArr[pos] = { ...rec };
    countArr[k] = pos + 1;
    const isLast = i === n - 1;
    const auxStates: Record<number, ArrayCell['state']> = {};
    for (let j = 0; j < n; j += 1) {
      if (j === pos) auxStates[j] = 'write';
      else if (auxArr[j] !== null) auxStates[j] = 'done';
      else auxStates[j] = 'empty';
    }
    steps.push({
      phase: 'dist',
      title: `分发到 aux · i = ${i}`,
      caption: `读 a[${i}] = '${rec.val}'（原下标 ${rec.orig}）与 count[${k}] = ${pos}，写入 aux[${pos}]，同时 count[${k}] 自增为 ${pos + 1}。`,
      detail: `因为 i 从左到右递增且 count[${k}] 单调递增，相同键 '${rec.val}' 的元素会严格按原下标从小到大排入 aux[]，天然保持稳定性。`,
      activeLines: [2, 3, 4, 5],
      lineNote: `aux[${pos}] = '${rec.val}'(原${rec.orig}), count[${k}] -> ${pos + 1}`,
      vars: [
        { name: 'i', value: i },
        { name: 'a[i]', value: `'${rec.val}'(#${rec.orig})` },
        { name: 'pos', value: pos },
        { name: `count[${k}]`, value: `${pos} → ${pos + 1}`, highlight: true },
      ],
      structures: makeStructures(
        { [i]: 'read' },
        auxStates,
        { [k]: 'write' },
        [{ index: i, label: 'i', color: 'blue', position: 'top' }],
        [{ index: pos, label: 'pos', color: 'orange', position: 'top' }],
        [{ index: k, label: 'k', color: 'orange', position: 'bottom' }]
      ),
      isPhaseEnd: isLast,
      milestone: isLast
        ? {
            id: 'm3',
            values: [...countArr],
            headers: countHeaders,
          }
        : undefined,
    });
  }

  // Phase 4: copy back to a[]
  for (let i = 0; i < n; i += 1) {
    const incoming = auxArr[i]!;
    aArr[i] = { ...incoming };
    const isLast = i === n - 1;
    const aStates: Record<number, ArrayCell['state']> = {};
    for (let j = 0; j < n; j += 1) {
      if (j < i) aStates[j] = 'done';
      else if (j === i) aStates[j] = 'write';
      else aStates[j] = 'stale';
    }
    const auxStates: Record<number, ArrayCell['state']> = {};
    for (let j = 0; j < n; j += 1) {
      auxStates[j] = j === i ? 'read' : 'default';
    }
    steps.push({
      phase: 'copy',
      title: `拷回 a · i = ${i}`,
      caption: `读 aux[${i}] = '${incoming.val}'（原下标 ${incoming.orig}），写回覆盖 a[${i}]${isLast ? '，全数组排序完成且稳定！' : '（右侧虚线格仍为旧值）。'}`,
      detail: isLast
        ? `全部 ${n} 项均已写回 a[]。观察相同字母下方的原下标（如相同的键严格递增），直观验证了键索引计数的稳定性。`
        : `a[0..${i}] 已更新为有序结果，a[${i + 1}..${n - 1}] 以虚线标记尚未被覆盖的旧值。`,
      activeLines: [2, 3],
      lineNote: `a[${i}] = aux[${i}] = '${incoming.val}'`,
      vars: [
        { name: 'i', value: i },
        { name: 'aux[i]', value: `'${incoming.val}'(#${incoming.orig})` },
        { name: '已回写', value: `${i + 1}/${n}`, highlight: isLast },
      ],
      structures: makeStructures(
        aStates,
        auxStates,
        {},
        [{ index: i, label: 'i', color: 'orange', position: 'top' }],
        [{ index: i, label: 'i', color: 'blue', position: 'top' }],
        []
      ),
      isPhaseEnd: isLast,
      milestone: isLast
        ? {
            id: 'm4',
            values: aArr.map((r) => r.val),
            subs: aArr.map((r) => r.orig),
          }
        : undefined,
    });
  }

  return {
    title: raw.title || '键索引计数：PPT 原例与四阶段手算表',
    subtitle:
      raw.subtitle ||
      `a[0..${n - 1}] = ${items.join(' ')}  |  R = ${R}  |  键 ${alphabet[0]}..${alphabet[R - 1]} → 0..${R - 1}  |  稳定排序`,
    hint:
      raw.hint ||
      '格内下方的小数字是记录在原数组中的位置（原下标），只用来检验排序是否稳定，不是键的一部分。',
    toggles: [
      { id: 'showSub', label: '显示原下标', defaultValue: true, controls: 'sub' },
    ],
    phases,
    initial: {
      title: '尚未开始',
      caption: '初始状态：aux[] 为空，count[] 全 0。a[] 下方的小数字是原下标（不是键），用来检验排序的稳定性。',
      detail: `a[0..${n - 1}] 已给定，aux 为空，count 全 0。\n点「下一步」开始阶段 1：统计频率（逐步：每次改变一个数组格；也可切「按阶段」一次看完每轮结果）。`,
      activeLines: [2],
      vars: [
        { name: 'N', value: n },
        { name: 'R', value: R },
      ],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          description: '当前数组（记录 = 键字母；下方小数字 = 原下标）',
          showIndexRow: false,
          cells: items.map((val, idx) => ({ value: val, sub: idx, state: 'default' })),
        },
        {
          kind: 'array',
          id: 'aux',
          label: 'aux[]',
          description: '辅助数组（阶段 3 写入，阶段 4 读回）',
          showIndexRow: false,
          cells: Array.from({ length: n }, () => ({ value: null, state: 'empty' })),
        },
        {
          kind: 'array',
          id: 'count',
          label: 'count[]',
          description: `${R + 1} 格 = R+1（下标 0..${R}，标签与下标对齐；键 k 的频率在 count[k+1]）`,
          headers: countHeaders,
          showIndexRow: true,
          cells: Array.from({ length: R + 1 }, () => ({ value: 0, state: 'default' })),
        },
      ],
    },
    steps,
    milestones,
    milestoneTitle: raw.milestoneTitle || '手算表',
    milestoneSubtitle:
      raw.milestoneSubtitle ||
      '前三个循环结束时 count[] 的快照 + 第四个循环结束时 a[]；未到达的行留空',
    legend: defaultLegend(['read', 'write', 'stale', 'sub']),
  };
}

// ---------------------------------------------------------------------------
// 2. LSD Radix Sort (低位优先基数排序)
// ---------------------------------------------------------------------------
function buildLsdRadixSort(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const rawItems = asStringArray(raw.input, [
    'dab', 'add', 'cab', 'fad', 'fee', 'bad', 'dad', 'bee',
  ]);
  const W = Math.max(...rawItems.map((s) => s.length));
  const items = rawItems.map((s) => s.padEnd(W, ' '));
  const n = items.length;
  const chars = Array.from(new Set(items.join('').split(''))).sort();
  const R = chars.length;

  const phases: PhaseSpec[] = [];
  const milestones: MilestoneDef[] = [];
  for (let d = W - 1; d >= 0; d -= 1) {
    const passNum = W - d;
    phases.push({
      id: `pass_${d}`,
      label: `按第 ${d} 位排序`,
      codeTitle: `第 ${passNum} 趟代码 · 按列 d = ${d} 键索引计数`,
      codeLang: 'java',
      code: [
        `// LSD 第 ${passNum}/${W} 趟：对第 d = ${d} 列字符做稳定的键索引计数`,
        `int[] count = new int[R + 1];`,
        `for (int i = 0; i < N; i++) count[key(a[i].charAt(${d})) + 1]++;`,
        `for (int r = 0; r < R; r++) count[r + 1] += count[r];`,
        `for (int i = 0; i < N; i++) aux[count[key(a[i].charAt(${d}))]++] = a[i];`,
        `for (int i = 0; i < N; i++) a[i] = aux[i];`,
      ].join('\n'),
    });
    milestones.push({
      id: `lsd_${d}`,
      label: `${passNum}. 第 ${d} 列排序后 → a[0..${n - 1}]`,
    });
  }

  let cur = items.map((val, orig) => ({ val, orig }));
  const steps: StepSpec[] = [];

  for (let d = W - 1; d >= 0; d -= 1) {
    const phaseId = `pass_${d}`;
    const count = Array.from({ length: R + 1 }, () => 0);
    for (const rec of cur) {
      const k = chars.indexOf(rec.val[d]);
      count[k + 1] += 1;
    }
    steps.push({
      phase: phaseId,
      title: `列 d = ${d} · 统计字符频次`,
      caption: `提取每个字符串第 ${d} 列字符并统计频次，得到 count[0..${R}] = [${count.join(', ')}]。`,
      detail: `低位优先（LSD）必须从最右列 d = ${W - 1} 向左扫到 d = 0；由于每趟排序稳定，本趟相同字符仍保持低位已排好的顺序。`,
      activeLines: [2, 3],
      vars: [
        { name: 'd', value: d },
        { name: 'R', value: R },
      ],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          description: `当前数组（正在按第 ${d} 列字符分组）`,
          cells: cur.map((r) => ({ value: r.val, sub: r.orig, state: 'read', badge: r.val[d] })),
        },
        {
          kind: 'array',
          id: 'count',
          label: 'count[]',
          description: `第 ${d} 列频次表`,
          headers: ['-', ...chars],
          showIndexRow: true,
          cells: count.map((v) => ({ value: v, state: 'write' })),
        },
      ],
    });

    for (let r = 0; r < R; r += 1) count[r + 1] += count[r];
    const startOffsets = [...count];
    const aux: ({ val: string; orig: number } | null)[] = Array.from({ length: n }, () => null);
    const workCount = [...count];
    steps.push({
      phase: phaseId,
      title: `列 d = ${d} · 前缀和转起始下标`,
      caption: `累加 count[] 得到各字符写入 aux[] 的起始偏移：[${startOffsets.join(', ')}]。`,
      detail: `任意字符 c 的写入区间起点为 count[key(c)]，保证单次线性扫描即可把所有串分发到位。`,
      activeLines: [4],
      vars: [{ name: 'd', value: d }],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: cur.map((r) => ({ value: r.val, sub: r.orig, state: 'default', badge: r.val[d] })),
        },
        {
          kind: 'array',
          id: 'count',
          label: 'count[]',
          description: '累计偏移（起始下标）',
          headers: ['-', ...chars],
          showIndexRow: true,
          cells: startOffsets.map((v) => ({ value: v, state: 'write' })),
        },
      ],
    });

    for (let i = 0; i < n; i += 1) {
      const rec = cur[i];
      const k = chars.indexOf(rec.val[d]);
      const pos = workCount[k]++;
      aux[pos] = rec;
      steps.push({
        phase: phaseId,
        title: `列 d = ${d} · 分发 a[${i}]`,
        caption: `a[${i}] = "${rec.val}" 的第 ${d} 列是 '${rec.val[d]}'，写入 aux[${pos}]。`,
        detail: `按原顺序分发到 aux[${pos}]，随后 count[${k}] 递增为 ${workCount[k]}。`,
        activeLines: [5],
        vars: [
          { name: 'd', value: d },
          { name: 'i', value: i },
          { name: `charAt(${d})`, value: `'${rec.val[d]}'` },
          { name: 'pos', value: pos, highlight: true },
        ],
        structures: [
          {
            kind: 'array',
            id: 'a',
            label: 'a[]',
            cells: cur.map((r, idx) => ({
              value: r.val,
              sub: r.orig,
              state: idx === i ? 'read' : 'default',
              badge: r.val[d],
            })),
            pointers: [{ index: i, label: 'i', color: 'blue', position: 'top' }],
          },
          {
            kind: 'array',
            id: 'aux',
            label: 'aux[]',
            cells: aux.map((r, idx) => ({
              value: r ? r.val : null,
              sub: r ? r.orig : null,
              state: idx === pos ? 'write' : r ? 'done' : 'empty',
              badge: r ? r.val[d] : undefined,
            })),
            pointers: [{ index: pos, label: 'pos', color: 'orange', position: 'top' }],
          },
          {
            kind: 'array',
            id: 'count',
            label: 'count[]',
            headers: ['-', ...chars],
            showIndexRow: true,
            cells: workCount.map((v, idx) => ({
              value: v,
              state: idx === k ? 'write' : 'default',
            })),
          },
        ],
      });
    }

    cur = aux.map((r) => r!);
    const isFinal = d === 0;
    steps.push({
      phase: phaseId,
      title: `列 d = ${d} · 回写完成`,
      caption: isFinal
        ? `第 0 列排序完成并写回 a[]，全部 ${n} 个定长字符串已按字典序排好！`
        : `第 ${d} 列写回 a[]：后 ${W - d} 位已完全有序，进入下一趟 d = ${d - 1}。`,
      detail: `当前 a[] 按后缀 [${d}..${W - 1}] 严格有序。`,
      activeLines: [6],
      vars: [{ name: '有序后缀', value: `[${d}..${W - 1}]`, highlight: true }],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: cur.map((r) => ({ value: r.val, sub: r.orig, state: isFinal ? 'done' : 'active' })),
        },
      ],
      isPhaseEnd: true,
      milestone: {
        id: `lsd_${d}`,
        values: cur.map((r) => r.val),
        subs: cur.map((r) => r.orig),
      },
    });
  }

  return {
    title: raw.title || 'LSD 低位优先基数排序：逐列稳定分发',
    subtitle: raw.subtitle || `N = ${n} 个定长串  |  串长 W = ${W}  |  字符集 R = ${R}  |  时间 O(W(N+R))`,
    hint: raw.hint || '每趟只按当前列 d 做一次稳定的键索引计数；右上角小徽标显示本趟用于排序的字符。',
    toggles: [{ id: 'showSub', label: '显示原下标', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `初始数组共 ${n} 个长度为 ${W} 的字符串，将从最右列 d = ${W - 1} 向左依次排序到 d = 0。`,
      detail: '点「下一步」开始按最低位做第一趟键索引计数，或切「按阶段」直接查看每趟结束后的数组快照。',
      activeLines: [1],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: items.map((val, orig) => ({ value: val, sub: orig, state: 'default' })),
        },
      ],
    },
    steps,
    milestones,
    milestoneTitle: '逐趟手算表',
    milestoneSubtitle: `记录每一列 d = ${W - 1}..0 稳定排序后的 a[] 快照`,
    legend: defaultLegend(['read', 'write', 'done', 'empty', 'sub']),
  };
}

// ---------------------------------------------------------------------------
// 3. Basic Sorts (Insertion / Selection / Shell)
// ---------------------------------------------------------------------------
function buildInsertionSort(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const nums = asNumberArray(raw.input, [7, 3, 5, 2, 9, 4]);
  const arr = nums.map((val, orig) => ({ val, orig }));
  const n = arr.length;
  const phases: PhaseSpec[] = [];
  const milestones: MilestoneDef[] = [];
  const code = [
    'for (int i = 1; i < N; i++) {',
    '    // 将 a[i] 向左插入已排序前缀 a[0..i-1]',
    '    for (int j = i; j > 0 && less(a[j], a[j - 1]); j--) {',
    '        exch(a, j, j - 1);',
    '    }',
    '}',
  ].join('\n');

  for (let i = 1; i < n; i += 1) {
    phases.push({
      id: `p_${i}`,
      label: `插入 i=${i}`,
      codeTitle: `插入排序 · 外层 i = ${i}`,
      codeLang: 'java',
      code,
    });
    milestones.push({ id: `ins_${i}`, label: `i = ${i} 结束 → a[0..${n - 1}]` });
  }

  const steps: StepSpec[] = [];
  let compares = 0;
  let swaps = 0;

  for (let i = 1; i < n; i += 1) {
    const phaseId = `p_${i}`;
    let j = i;
    while (j > 0) {
      compares += 1;
      const shouldSwap = arr[j].val < arr[j - 1].val;
      steps.push({
        phase: phaseId,
        title: `比较 a[${j}] 与 a[${j - 1}]`,
        caption: `比较 a[${j}]=${arr[j].val} 与 a[${j - 1}]=${arr[j - 1].val}：${
          shouldSwap ? '逆序，需要左移交换' : '已有序，本轮内层循环提前终止'
        }。`,
        detail: `已排序前缀为 a[0..${i - 1}]。插入排序对部分有序数组非常高效，一旦遇到 a[j] >= a[j-1] 立即停止内层扫描。`,
        activeLines: [1, 3],
        vars: [
          { name: 'i', value: i },
          { name: 'j', value: j },
          { name: '比较', value: compares },
          { name: '交换', value: swaps },
        ],
        structures: [
          {
            kind: 'array',
            id: 'a',
            label: 'a[]',
            cells: arr.map((r, idx) => ({
              value: r.val,
              sub: r.orig,
              state: idx === j || idx === j - 1 ? 'compare' : idx < i ? 'done' : 'default',
            })),
            pointers: [
              { index: i, label: 'i', color: 'emerald', position: 'bottom' },
              { index: j, label: 'j', color: 'blue', position: 'top' },
            ],
          },
        ],
      });
      if (!shouldSwap) break;
      const tmp = arr[j];
      arr[j] = arr[j - 1];
      arr[j - 1] = tmp;
      swaps += 1;
      steps.push({
        phase: phaseId,
        title: `交换 a[${j - 1}] ↔ a[${j}]`,
        caption: `交换位置 ${j - 1} 与 ${j}，元素 ${arr[j - 1].val} 向左移动一格。`,
        detail: `此时元素 ${arr[j - 1].val} 位于下标 ${j - 1}，继续向左检验。`,
        activeLines: [4],
        vars: [
          { name: 'i', value: i },
          { name: 'j', value: j },
          { name: '比较', value: compares },
          { name: '交换', value: swaps, highlight: true },
        ],
        structures: [
          {
            kind: 'array',
            id: 'a',
            label: 'a[]',
            cells: arr.map((r, idx) => ({
              value: r.val,
              sub: r.orig,
              state: idx === j || idx === j - 1 ? 'swap' : idx <= i ? 'done' : 'default',
            })),
            pointers: [
              { index: i, label: 'i', color: 'emerald', position: 'bottom' },
              { index: j - 1, label: 'j-1', color: 'orange', position: 'top' },
            ],
          },
        ],
      });
      j -= 1;
    }

    steps.push({
      phase: phaseId,
      title: `前缀 a[0..${i}] 有序`,
      caption: `第 ${i} 轮结束：前缀 a[0..${i}] = [${arr.slice(0, i + 1).map((r) => r.val).join(', ')}] 已排好序。`,
      detail: `当前累计比较 ${compares} 次、交换 ${swaps} 次。`,
      activeLines: [5],
      vars: [
        { name: '有序前缀', value: `0..${i}`, highlight: true },
        { name: '比较', value: compares },
        { name: '交换', value: swaps },
      ],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r, idx) => ({
            value: r.val,
            sub: r.orig,
            state: idx <= i ? 'done' : 'default',
          })),
        },
      ],
      isPhaseEnd: true,
      milestone: {
        id: `ins_${i}`,
        values: arr.map((r) => r.val),
        subs: arr.map((r) => r.orig),
      },
    });
  }

  return {
    title: raw.title || '插入排序：左侧有序前缀逐步扩展',
    subtitle: raw.subtitle || `a[0..${n - 1}] = [${nums.join(', ')}]  |  稳定排序  |  最好 O(N) / 最坏 O(N²)`,
    toggles: [{ id: 'showSub', label: '显示原下标', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: '默认 a[0] 自身有序，从 i = 1 起逐个向左插入到合适位置。',
      detail: '点击「下一步」逐步查看比较与交换，或切换到「按阶段」查看每轮外层循环结束时的数组状态。',
      activeLines: [1],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r, idx) => ({ value: r.val, sub: r.orig, state: idx === 0 ? 'done' : 'default' })),
        },
      ],
    },
    steps,
    milestones,
    milestoneTitle: '每轮手算表',
    milestoneSubtitle: '外层循环 i 结束时的数组状态',
    legend: defaultLegend(['compare', 'swap', 'done', 'sub']),
  };
}

function buildSelectionSort(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const nums = asNumberArray(raw.input, [6, 2, 8, 1, 5, 3]);
  const arr = nums.map((val, orig) => ({ val, orig }));
  const n = arr.length;
  const code = [
    'for (int i = 0; i < N - 1; i++) {',
    '    int min = i;',
    '    for (int j = i + 1; j < N; j++)',
    '        if (less(a[j], a[min])) min = j;',
    '    exch(a, i, min);   // 本轮最小值一步到位',
    '}',
  ].join('\n');

  const phases: PhaseSpec[] = [];
  const milestones: MilestoneDef[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    phases.push({ id: `sel_${i}`, label: `第 ${i + 1} 轮`, codeTitle: `选择排序 · i = ${i}`, codeLang: 'java', code });
    milestones.push({ id: `m_${i}`, label: `i = ${i} 交换后 → a[0..${n - 1}]` });
  }

  const steps: StepSpec[] = [];
  let compares = 0;
  let swaps = 0;

  for (let i = 0; i < n - 1; i += 1) {
    const phaseId = `sel_${i}`;
    let min = i;
    for (let j = i + 1; j < n; j += 1) {
      compares += 1;
      const better = arr[j].val < arr[min].val;
      if (better) min = j;
      steps.push({
        phase: phaseId,
        title: `扫描最小值 · j = ${j}`,
        caption: better
          ? `发现更小值 a[${j}] = ${arr[j].val}，更新 min = ${j}。`
          : `比较 a[${j}] = ${arr[j].val} ≥ a[${min}] = ${arr[min].val}，min 保持 ${min}。`,
        detail: `选择排序无论输入是否有序，每轮都要扫描完右侧全部元素才能确定最小值。`,
        activeLines: [3, 4],
        vars: [
          { name: 'i', value: i },
          { name: 'j', value: j },
          { name: 'min', value: min, highlight: better },
          { name: '比较', value: compares },
        ],
        structures: [
          {
            kind: 'array',
            id: 'a',
            label: 'a[]',
            cells: arr.map((r, idx) => ({
              value: r.val,
              sub: r.orig,
              state:
                idx < i
                  ? 'done'
                  : idx === min
                  ? 'write'
                  : idx === j
                  ? 'compare'
                  : 'default',
            })),
            pointers: [
              { index: i, label: 'i', color: 'emerald', position: 'bottom' },
              { index: min, label: 'min', color: 'orange', position: 'top' },
              ...(j !== min ? [{ index: j, label: 'j', color: 'blue' as const, position: 'top' as const }] : []),
            ],
          },
        ],
      });
    }

    const tmp = arr[i];
    arr[i] = arr[min];
    arr[min] = tmp;
    swaps += 1;
    steps.push({
      phase: phaseId,
      title: `交换 a[${i}] ↔ a[${min}]`,
      caption: `将本轮最小值 ${arr[i].val} 放到位置 ${i}，a[0..${i}] 最终落位。`,
      detail: `总交换次数严格为 N-1 次（当前 ${swaps} 次），但远距离交换可能打乱相同键的原相对次序（不稳定）。`,
      activeLines: [5],
      vars: [
        { name: 'i', value: i },
        { name: 'min', value: min },
        { name: '交换', value: swaps, highlight: true },
      ],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r, idx) => ({
            value: r.val,
            sub: r.orig,
            state: idx <= i ? 'done' : idx === min ? 'swap' : 'default',
          })),
        },
      ],
      isPhaseEnd: true,
      milestone: {
        id: `m_${i}`,
        values: arr.map((r) => r.val),
        subs: arr.map((r) => r.orig),
      },
    });
  }

  return {
    title: raw.title || '选择排序：每轮选出剩余最小元素归位',
    subtitle: raw.subtitle || `a[0..${n - 1}] = [${nums.join(', ')}]  |  比较 O(N²)  |  交换 N-1 次  |  不稳定`,
    toggles: [{ id: 'showSub', label: '显示原下标', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: '初始数组尚未划分有序前缀，将从 i = 0 起依次选出剩余最小元素。',
      detail: '点击「下一步」开始扫描最小值。',
      activeLines: [1],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r) => ({ value: r.val, sub: r.orig, state: 'default' })),
        },
      ],
    },
    steps,
    milestones,
    milestoneTitle: '每轮手算表',
    milestoneSubtitle: '每次交换后的数组状态',
    legend: defaultLegend(['compare', 'write', 'swap', 'done', 'sub']),
  };
}

function buildShellSort(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const nums = asNumberArray(raw.input, [15, 7, 12, 4, 9, 2, 11, 5]);
  const arr = nums.map((val, orig) => ({ val, orig }));
  const n = arr.length;
  const gaps: number[] = [];
  let h = 1;
  while (h < Math.floor(n / 3)) h = 3 * h + 1;
  while (h >= 1) {
    gaps.push(h);
    h = Math.floor(h / 3);
  }
  const code = [
    'while (h >= 1) {                     // Knuth 增量序列: 1, 4, 13, ...',
    '    for (int i = h; i < N; i++) {',
    '        for (int j = i; j >= h && less(a[j], a[j - h]); j -= h)',
    '            exch(a, j, j - h);       // 跨步长为 h 的插入排序',
    '    }',
    '    h = h / 3;',
    '}',
  ].join('\n');

  const phases: PhaseSpec[] = gaps.map((g) => ({
    id: `h_${g}`,
    label: `${g}-有序`,
    codeTitle: `希尔排序 · 步长 h = ${g}`,
    codeLang: 'java',
    code,
  }));
  const milestones: MilestoneDef[] = gaps.map((g, idx) => ({
    id: `m_${g}`,
    label: `${idx + 1}. ${g}-有序 结束 → a[0..${n - 1}]`,
  }));

  const steps: StepSpec[] = [];
  let swaps = 0;

  for (const g of gaps) {
    const phaseId = `h_${g}`;
    for (let i = g; i < n; i += 1) {
      for (let j = i; j >= g && arr[j].val < arr[j - g].val; j -= g) {
        const tmp = arr[j];
        arr[j] = arr[j - g];
        arr[j - g] = tmp;
        swaps += 1;
        steps.push({
          phase: phaseId,
          title: `h = ${g} · 跨步交换 a[${j - g}] ↔ a[${j}]`,
          caption: `步长 h = ${g}：交换 a[${j - g}] 与 a[${j}]，元素 ${arr[j - g].val} 快速跨过 ${g} 格左移。`,
          detail: `大步长 h 可以一次消除多个逆序对，让数组在进入 h = 1 之前已经高度部分有序。`,
          activeLines: [2, 3, 4],
          vars: [
            { name: 'h', value: g, highlight: true },
            { name: 'i', value: i },
            { name: 'j', value: j },
            { name: '交换', value: swaps },
          ],
          structures: [
            {
              kind: 'array',
              id: 'a',
              label: 'a[]',
              cells: arr.map((r, idx) => ({
                value: r.val,
                sub: r.orig,
                state: idx === j || idx === j - g ? 'swap' : idx % g === j % g ? 'read' : 'default',
              })),
              pointers: [
                { index: j - g, label: 'j-h', color: 'orange', position: 'top' },
                { index: j, label: 'j', color: 'blue', position: 'top' },
              ],
            },
          ],
        });
      }
    }

    steps.push({
      phase: phaseId,
      title: `完成 ${g}-有序`,
      caption: `步长 h = ${g} 结束：任意相隔 ${g} 的子序列均已有序${g === 1 ? '，整体排序完成！' : '。'}`,
      detail: `当前数组：[${arr.map((r) => r.val).join(', ')}]。`,
      activeLines: [6],
      vars: [
        { name: 'h', value: g },
        { name: '累计交换', value: swaps, highlight: true },
      ],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r) => ({ value: r.val, sub: r.orig, state: g === 1 ? 'done' : 'active' })),
        },
      ],
      isPhaseEnd: true,
      milestone: {
        id: `m_${g}`,
        values: arr.map((r) => r.val),
        subs: arr.map((r) => r.orig),
      },
    });
  }

  return {
    title: raw.title || '希尔排序（Knuth 步长序列）',
    subtitle: raw.subtitle || `步长序列 h = ${gaps.join(' → ')}  |  原地排序  |  不稳定`,
    toggles: [{ id: 'showSub', label: '显示原下标', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `使用 Knuth 增量序列 ${gaps.join(' → ')}，先大步长粗排，最后 h = 1 收尾。`,
      detail: '蓝色标记当前同余子序列，红色标记跨步交换的两个元素。',
      activeLines: [1],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r) => ({ value: r.val, sub: r.orig, state: 'default' })),
        },
      ],
    },
    steps,
    milestones,
    milestoneTitle: '步长阶段手算表',
    milestoneSubtitle: '每个步长 h 排序结束后的数组状态',
    legend: defaultLegend(['read', 'swap', 'done', 'sub']),
  };
}

// ---------------------------------------------------------------------------
// 4. Merge Sort (自底向上归并排序 — a[] + aux[] + lo/mid/hi/i/j/k)
// ---------------------------------------------------------------------------
function buildMergeSort(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const nums = asNumberArray(raw.input, [8, 3, 5, 1, 7, 2, 6, 4]);
  const arr = nums.map((val, orig) => ({ val, orig }));
  const n = arr.length;
  const code = [
    '// 原地归并 merge(a, lo, mid, hi)',
    'for (int k = lo; k <= hi; k++) aux[k] = a[k];',
    'int i = lo, j = mid + 1;',
    'for (int k = lo; k <= hi; k++) {',
    '    if      (i > mid)              a[k] = aux[j++];',
    '    else if (j > hi)               a[k] = aux[i++];',
    '    else if (less(aux[j], aux[i])) a[k] = aux[j++];',
    '    else                           a[k] = aux[i++];',
    '}',
  ].join('\n');

  const sizes: number[] = [];
  for (let sz = 1; sz < n; sz *= 2) sizes.push(sz);

  const phases: PhaseSpec[] = sizes.map((sz) => ({
    id: `sz_${sz}`,
    label: `sz=${sz} 归并`,
    codeTitle: `归并排序 · 子数组长度 sz = ${sz}`,
    codeLang: 'java',
    code,
  }));
  const milestones: MilestoneDef[] = sizes.map((sz, idx) => ({
    id: `ms_${sz}`,
    label: `${idx + 1}. sz = ${sz} 归并结束 → a[0..${n - 1}]`,
  }));

  const aux: ({ val: number; orig: number } | null)[] = Array.from({ length: n }, () => null);
  const steps: StepSpec[] = [];

  for (const sz of sizes) {
    const phaseId = `sz_${sz}`;
    for (let lo = 0; lo < n - sz; lo += sz + sz) {
      const mid = lo + sz - 1;
      const hi = Math.min(lo + sz + sz - 1, n - 1);
      for (let k = lo; k <= hi; k += 1) aux[k] = { ...arr[k] };

      steps.push({
        phase: phaseId,
        title: `拷贝区间 [${lo}..${hi}] 到 aux[]`,
        caption: `准备归并左半 [${lo}..${mid}] 与右半 [${mid + 1}..${hi}]，先备份到 aux[${lo}..${hi}]。`,
        detail: `左指针 i = ${lo}，右指针 j = ${mid + 1}，双指针从左向右比较写回 a[${lo}..${hi}]。`,
        activeLines: [2, 3],
        vars: [
          { name: 'sz', value: sz },
          { name: 'lo..hi', value: `${lo}..${hi}` },
          { name: 'mid', value: mid },
        ],
        structures: [
          {
            kind: 'array',
            id: 'a',
            label: 'a[]',
            cells: arr.map((r, idx) => ({
              value: r.val,
              sub: r.orig,
              state: idx >= lo && idx <= hi ? 'read' : 'default',
            })),
            pointers: [
              { index: lo, label: 'lo', color: 'blue', position: 'top' },
              { index: mid, label: 'mid', color: 'violet', position: 'bottom' },
              { index: hi, label: 'hi', color: 'blue', position: 'top' },
            ],
          },
          {
            kind: 'array',
            id: 'aux',
            label: 'aux[]',
            cells: aux.map((r, idx) => ({
              value: r ? r.val : null,
              sub: r ? r.orig : null,
              state: idx >= lo && idx <= hi ? 'write' : r ? 'stale' : 'empty',
            })),
          },
        ],
      });

      let i = lo;
      let j = mid + 1;
      for (let k = lo; k <= hi; k += 1) {
        let pickLeft = false;
        let line = 8;
        let reason = '';
        if (i > mid) {
          pickLeft = false;
          line = 5;
          reason = `左半已耗尽（i > mid），直接取右半 aux[${j}] = ${aux[j]!.val}`;
        } else if (j > hi) {
          pickLeft = true;
          line = 6;
          reason = `右半已耗尽（j > hi），直接取左半 aux[${i}] = ${aux[i]!.val}`;
        } else if (aux[j]!.val < aux[i]!.val) {
          pickLeft = false;
          line = 7;
          reason = `aux[${j}]=${aux[j]!.val} < aux[${i}]=${aux[i]!.val}，取右半元素`;
        } else {
          pickLeft = true;
          line = 8;
          reason = `aux[${i}]=${aux[i]!.val} ≤ aux[${j}]=${aux[j]!.val}，相等优先取左半保持稳定`;
        }
        const srcIdx = pickLeft ? i : j;
        arr[k] = { ...aux[srcIdx]! };
        if (pickLeft) i += 1;
        else j += 1;

        steps.push({
          phase: phaseId,
          title: `归并写回 a[${k}]`,
          caption: `${reason} → 写入 a[${k}] = ${arr[k].val}。`,
          detail: `归并区间 [${lo}..${hi}]：a[${lo}..${k}] 已有序，下一次指针位置 i=${i}, j=${j}。`,
          activeLines: [4, line],
          vars: [
            { name: 'k', value: k, highlight: true },
            { name: 'i', value: i },
            { name: 'j', value: j },
          ],
          structures: [
            {
              kind: 'array',
              id: 'a',
              label: 'a[]',
              cells: arr.map((r, idx) => ({
                value: r.val,
                sub: r.orig,
                state:
                  idx === k
                    ? 'write'
                    : idx >= lo && idx < k
                    ? 'done'
                    : idx > k && idx <= hi
                    ? 'stale'
                    : 'default',
              })),
              pointers: [{ index: k, label: 'k', color: 'orange', position: 'top' }],
            },
            {
              kind: 'array',
              id: 'aux',
              label: 'aux[]',
              cells: aux.map((r, idx) => ({
                value: r ? r.val : null,
                sub: r ? r.orig : null,
                state:
                  idx === srcIdx
                    ? 'read'
                    : idx >= lo && idx <= hi
                    ? 'default'
                    : r
                    ? 'stale'
                    : 'empty',
              })),
              pointers: [
                ...(srcIdx <= mid
                  ? [{ index: srcIdx, label: 'i', color: 'blue' as const, position: 'top' as const }]
                  : [{ index: srcIdx, label: 'j', color: 'blue' as const, position: 'top' as const }]),
              ],
            },
          ],
        });
      }
    }

    const isLastPhase = sz * 2 >= n;
    steps.push({
      phase: phaseId,
      title: `sz = ${sz} 趟归并完成`,
      caption: isLastPhase
        ? `最后一次归并完成，全数组 a[0..${n - 1}] 已完全有序且稳定！`
        : `所有长度为 ${sz} 的相邻子段均已两两合并为长度 ${Math.min(sz * 2, n)} 的有序段。`,
      detail: `当前数组：[${arr.map((r) => r.val).join(', ')}]。`,
      activeLines: [9],
      vars: [{ name: '有序段长', value: Math.min(sz * 2, n), highlight: true }],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r) => ({ value: r.val, sub: r.orig, state: isLastPhase ? 'done' : 'active' })),
        },
        {
          kind: 'array',
          id: 'aux',
          label: 'aux[]',
          cells: aux.map((r) => ({ value: r ? r.val : null, sub: r ? r.orig : null, state: r ? 'stale' : 'empty' })),
        },
      ],
      isPhaseEnd: true,
      milestone: {
        id: `ms_${sz}`,
        values: arr.map((r) => r.val),
        subs: arr.map((r) => r.orig),
      },
    });
  }

  return {
    title: raw.title || '归并排序（自底向上）：双指针有序合并',
    subtitle: raw.subtitle || `N = ${n}  |  稳定排序  |  时间 O(N log N)  |  辅助空间 O(N)`,
    toggles: [{ id: 'showSub', label: '显示原下标', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `将长度为 1 的子数组两两归并，步长按 sz = ${sizes.join(', ')} 倍增。`,
      detail: '相等时优先取左半 aux[i]，保证归并排序稳定。',
      activeLines: [1],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r) => ({ value: r.val, sub: r.orig, state: 'default' })),
        },
        {
          kind: 'array',
          id: 'aux',
          label: 'aux[]',
          cells: Array.from({ length: n }, () => ({ value: null, state: 'empty' })),
        },
      ],
    },
    steps,
    milestones,
    milestoneTitle: '逐趟归并手算表',
    milestoneSubtitle: '每个子段规模 sz 合并结束后的 a[] 快照',
    legend: defaultLegend(['read', 'write', 'done', 'stale', 'sub']),
  };
}

// ---------------------------------------------------------------------------
// 5. Quick Sort (经典 Hoare 双向切分快速排序)
// ---------------------------------------------------------------------------
function buildQuickSort(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const nums = asNumberArray(raw.input, [6, 9, 2, 8, 3, 7, 1, 5]);
  const arr = nums.map((val, orig) => ({ val, orig }));
  const n = arr.length;
  const settled = new Set<number>();
  const code = [
    'int partition(Comparable[] a, int lo, int hi) {',
    '    int i = lo, j = hi + 1; Comparable v = a[lo];',
    '    while (true) {',
    '        while (less(a[++i], v)) if (i == hi) break;',
    '        while (less(v, a[--j])) if (j == lo) break;',
    '        if (i >= j) break;',
    '        exch(a, i, j);',
    '    }',
    '    exch(a, lo, j);      // 切分元素 v 最终落位到 j',
    '    return j;',
    '}',
  ].join('\n');

  const phases: PhaseSpec[] = [];
  const milestones: MilestoneDef[] = [];
  const steps: StepSpec[] = [];
  let partIdx = 0;

  const sortRange = (lo: number, hi: number): void => {
    if (hi <= lo) {
      if (lo === hi) settled.add(lo);
      return;
    }
    partIdx += 1;
    const phaseId = `part_${partIdx}`;
    const v = arr[lo].val;
    phases.push({
      id: phaseId,
      label: `切分 [${lo}..${hi}]`,
      codeTitle: `第 ${partIdx} 次切分 · 区间 [${lo}..${hi}], v=${v}`,
      codeLang: 'java',
      code,
    });
    milestones.push({
      id: `qp_${partIdx}`,
      label: `${partIdx}. 切分 [${lo}..${hi}] (v=${v}) 落位后`,
    });

    let i = lo;
    let j = hi + 1;
    steps.push({
      phase: phaseId,
      title: `选定切分基准 v = a[${lo}] = ${v}`,
      caption: `在区间 [${lo}..${hi}] 内，以左端 a[${lo}] = ${v} 为基准，准备从两端向中间扫描。`,
      detail: `i 向右找 ≥ ${v} 的元素，j 向左找 ≤ ${v} 的元素，找到后交换直到指针交叉。`,
      activeLines: [2],
      vars: [
        { name: 'lo..hi', value: `${lo}..${hi}` },
        { name: 'pivot v', value: v, highlight: true },
      ],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r, idx) => ({
            value: r.val,
            sub: r.orig,
            state: settled.has(idx) ? 'done' : idx === lo ? 'active' : 'default',
          })),
          pointers: [
            { index: lo, label: 'lo/v', color: 'orange', position: 'top' },
            { index: hi, label: 'hi', color: 'slate', position: 'bottom' },
          ],
        },
      ],
    });

    while (true) {
      do {
        i += 1;
      } while (i < hi && arr[i].val < v);
      do {
        j -= 1;
      } while (j > lo && v < arr[j].val);

      if (i >= j) {
        steps.push({
          phase: phaseId,
          title: `指针交叉（i=${i} ≥ j=${j}）`,
          caption: `左指针 i=${i} 与右指针 j=${j} 相遇交叉，结束内层扫描，准备把基准 ${v} 交换到下标 ${j}。`,
          detail: `此时 a[${lo + 1}..${j}] 均 ≤ ${v}，a[${j + 1}..${hi}] 均 ≥ ${v}。`,
          activeLines: [4, 5, 6],
          vars: [
            { name: 'v', value: v },
            { name: 'i', value: i },
            { name: 'j', value: j, highlight: true },
          ],
          structures: [
            {
              kind: 'array',
              id: 'a',
              label: 'a[]',
              cells: arr.map((r, idx) => ({
                value: r.val,
                sub: r.orig,
                state: settled.has(idx) ? 'done' : idx === lo ? 'active' : idx === j ? 'read' : 'default',
              })),
              pointers: [
                { index: i, label: 'i', color: 'blue', position: 'top' },
                { index: j, label: 'j', color: 'orange', position: 'bottom' },
              ],
            },
          ],
        });
        break;
      }

      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
      steps.push({
        phase: phaseId,
        title: `交换错位对 a[${i}] ↔ a[${j}]`,
        caption: `左边发现 ${arr[j].val} ≥ ${v}，右边发现 ${arr[i].val} ≤ ${v}，交换 a[${i}] 与 a[${j}]。`,
        detail: `交换后 a[${i}]=${arr[i].val} 满足左区条件，a[${j}]=${arr[j].val} 满足右区条件。`,
        activeLines: [7],
        vars: [
          { name: 'v', value: v },
          { name: 'i', value: i },
          { name: 'j', value: j },
        ],
        structures: [
          {
            kind: 'array',
            id: 'a',
            label: 'a[]',
            cells: arr.map((r, idx) => ({
              value: r.val,
              sub: r.orig,
              state:
                settled.has(idx)
                  ? 'done'
                  : idx === i || idx === j
                  ? 'swap'
                  : idx === lo
                  ? 'active'
                  : 'default',
            })),
            pointers: [
              { index: lo, label: 'v', color: 'violet', position: 'bottom' },
              { index: i, label: 'i', color: 'blue', position: 'top' },
              { index: j, label: 'j', color: 'orange', position: 'top' },
            ],
          },
        ],
      });
    }

    const tmp = arr[lo];
    arr[lo] = arr[j];
    arr[j] = tmp;
    settled.add(j);
    if (j - 1 === lo) settled.add(lo);
    if (j + 1 === hi) settled.add(hi);

    steps.push({
      phase: phaseId,
      title: `基准 ${v} 最终落位 j = ${j}`,
      caption: `交换 a[${lo}] ↔ a[${j}]：基准 ${v} 永久落位到下标 ${j}，左半 [${lo}..${j - 1}] ≤ ${v} ≤ 右半 [${j + 1}..${hi}]。`,
      detail: `接下来分别递归切分左右两个子区间。`,
      activeLines: [9, 10],
      vars: [
        { name: '落位 j', value: j, highlight: true },
        { name: 'a[j]', value: v },
      ],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: arr.map((r, idx) => ({
            value: r.val,
            sub: r.orig,
            state: settled.has(idx) ? 'done' : idx === lo ? 'write' : 'default',
          })),
          pointers: [{ index: j, label: 'pivot', color: 'emerald', position: 'top' }],
        },
      ],
      isPhaseEnd: true,
      milestone: {
        id: `qp_${partIdx}`,
        values: arr.map((r) => r.val),
        subs: arr.map((r) => r.orig),
        changedIndices: [j],
      },
    });

    sortRange(lo, j - 1);
    sortRange(j + 1, hi);
  };

  sortRange(0, n - 1);

  return {
    title: raw.title || '快速排序：双向扫描切分与基准落位',
    subtitle: raw.subtitle || `a[0..${n - 1}] = [${nums.join(', ')}]  |  原地切分  |  期望 O(N log N)  |  不稳定`,
    toggles: [{ id: 'showSub', label: '显示原下标', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: '每次切分选定区间最左元素作为基准 v，双指针向中间夹逼并让 v 永久落位。',
      detail: '绿色格表示已经最终落位的切分基准，后续递归不会再移动它们。',
      activeLines: [1],
      structures: [
        {
          kind: 'array',
          id: 'a',
          label: 'a[]',
          cells: nums.map((val, orig) => ({ value: val, sub: orig, state: 'default' })),
        },
      ],
    },
    steps,
    milestones,
    milestoneTitle: '切分手算表',
    milestoneSubtitle: '每次 partition 结束后的数组快照（高亮为刚落位的基准）',
    legend: defaultLegend(['active', 'read', 'swap', 'done', 'sub']),
  };
}

// ---------------------------------------------------------------------------
// 6. Heap Sort (堆排序 — Synchronized 1-indexed pq[] Array + Binary Heap Tree!)
// ---------------------------------------------------------------------------
function buildHeapSort(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const inputVals = asStringArray(raw.input, ['S', 'O', 'R', 'T', 'E', 'X', 'A', 'M', 'P', 'L', 'E']);
  const N = inputVals.length;
  // 1-indexed heap array pq[1..N]
  const pq: string[] = ['', ...inputVals];

  const phases: PhaseSpec[] = [
    {
      id: 'heapify',
      label: '下沉建堆',
      codeTitle: '阶段 1 代码 · 自底向上下沉建堆',
      codeLang: 'java',
      code: [
        '// 阶段 1：跳过所有叶子，从 k = N/2 倒序下沉构造最大堆',
        'for (int k = N / 2; k >= 1; k--) {',
        '    sink(pq, k, N);           // 与较大子结点比较并下沉',
        '}',
        '// 建堆总比较次数 <= 2N（线性时间 O(N)）',
      ].join('\n'),
    },
    {
      id: 'sortdown',
      label: '下沉排序',
      codeTitle: '阶段 2 代码 · 堆顶换至末尾并缩小堆',
      codeLang: 'java',
      code: [
        '// 阶段 2：将堆顶最大值换到末尾，堆大小 n 减 1，再恢复堆序',
        'int n = N;',
        'while (n > 1) {',
        '    exch(pq, 1, n--);         // 最大值归位到 pq[n+1]',
        '    sink(pq, 1, n);           // 仅对剩余 1..n 下沉修复',
        '}',
      ].join('\n'),
    },
  ];

  const milestones: MilestoneDef[] = [
    { id: 'heap_built', label: `1. 建堆完成 → 最大堆 pq[1..${N}]` },
    { id: 'heap_sorted', label: `2. 下沉排序完成 → 有序 pq[1..${N}]` },
  ];

  const buildDualStructures = (
    heapSize: number,
    states: Record<number, ArrayCell['state']>,
    pointers: ArrayPointer[] = []
  ): VizStructure[] => {
    const arrayStruct: VizStructure = {
      kind: 'array',
      id: 'pq',
      label: 'pq[1..N]',
      description: `1-based 数组（父 = ⌊k/2⌋，左子 = 2k，右子 = 2k+1；有效堆 1..${heapSize}）`,
      indexStart: 1,
      showIndexRow: true,
      cells: pq.slice(1).map((val, idx0) => {
        const k = idx0 + 1;
        return {
          value: val,
          state: states[k] ?? (k > heapSize ? 'done' : 'default'),
        };
      }),
      pointers: pointers.map((p) => ({ ...p, index: p.index - 1 })),
    };

    const treeNodes: TreeNode[] = [];
    for (let k = 1; k <= heapSize; k += 1) {
      const parentIdx = Math.floor(k / 2);
      const ptr = pointers.find((p) => p.index === k)?.label ?? null;
      treeNodes.push({
        id: `n${k}`,
        label: pq[k],
        sub: k,
        parent: k === 1 ? null : `n${parentIdx}`,
        side: k === 1 ? undefined : k % 2 === 0 ? 'left' : 'right',
        state: states[k] ?? 'default',
        edgeStyle:
          states[k] === 'swap' || states[k] === 'write'
            ? 'write'
            : states[k] === 'compare' || states[k] === 'read'
            ? 'read'
            : 'default',
        pointer: ptr,
      });
    }

    const treeStruct: VizStructure = {
      kind: 'tree',
      id: 'heap_tree',
      label: '二叉堆树视图（与数组严格同步）',
      description: `当前活跃堆包含 ${heapSize} 个结点（已归位元素从堆树剥离并在上方标绿）`,
      variant: 'heap',
      nodes: treeNodes,
    };

    return [arrayStruct, treeStruct];
  };

  const steps: StepSpec[] = [];
  const less = (a: string, b: string) => {
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na < nb;
    return a < b;
  };

  const runSink = (phaseId: string, startK: number, heapSize: number, tag: string) => {
    let k = startK;
    while (2 * k <= heapSize) {
      let j = 2 * k;
      if (j < heapSize && less(pq[j], pq[j + 1])) j += 1;
      const needSwap = less(pq[k], pq[j]);
      if (!needSwap) {
        steps.push({
          phase: phaseId,
          title: `${tag} · sink(${k}) 已满足堆序`,
          caption: `父结点 pq[${k}]='${pq[k]}' ≥ 较大子结点 pq[${j}]='${pq[j]}'，下沉停止。`,
          detail: `当前子树以结点 ${k} 为根已经满足最大堆性质（父 ≥ 子）。`,
          activeLines: phaseId === 'heapify' ? [2, 3] : [5],
          vars: [
            { name: 'k', value: k },
            { name: '较大子 j', value: j },
            { name: '堆大小 n', value: heapSize },
          ],
          structures: buildDualStructures(
            heapSize,
            { [k]: 'done', [j]: 'read' },
            [
              { index: k, label: 'k', color: 'emerald', position: 'top' },
              { index: j, label: 'j', color: 'blue', position: 'bottom' },
            ]
          ),
        });
        break;
      }
      const oldParent = pq[k];
      const oldChild = pq[j];
      pq[k] = oldChild;
      pq[j] = oldParent;
      steps.push({
        phase: phaseId,
        title: `${tag} · 下沉交换 pq[${k}] ↔ pq[${j}]`,
        caption: `子结点 '${oldChild}' > 父结点 '${oldParent}'，交换 pq[${k}] 与 pq[${j}] 并继续向下检查 k = ${j}。`,
        detail: `观察上方数组与下方树视图完全同步变化：2k 与 2k+1 就是数组里的隐式子指针，无需额外指针内存。`,
        activeLines: phaseId === 'heapify' ? [2, 3] : [5],
        vars: [
          { name: 'k', value: k },
          { name: 'j', value: j },
          { name: '堆大小 n', value: heapSize, highlight: true },
        ],
        structures: buildDualStructures(
          heapSize,
          { [k]: 'swap', [j]: 'swap' },
          [
            { index: k, label: 'k', color: 'orange', position: 'top' },
            { index: j, label: 'j', color: 'rose', position: 'bottom' },
          ]
        ),
      });
      k = j;
    }
  };

  // Phase 1: Heapify
  for (let k = Math.floor(N / 2); k >= 1; k -= 1) {
    runSink('heapify', k, N, `建堆 k=${k}`);
  }
  steps.push({
    phase: 'heapify',
    title: '最大堆构建完成',
    caption: `所有非叶结点均已下沉完毕，堆顶 pq[1] = '${pq[1]}' 为全局最大元素！`,
    detail: `建堆阶段只对非叶结点 k = ⌊N/2⌋..1 调用 sink，总时间为线性 O(N)。`,
    activeLines: [5],
    vars: [
      { name: '堆顶 pq[1]', value: pq[1], highlight: true },
      { name: '堆大小', value: N },
    ],
    structures: buildDualStructures(N, { 1: 'active' }, [
      { index: 1, label: 'max', color: 'orange', position: 'top' },
    ]),
    isPhaseEnd: true,
    milestone: {
      id: 'heap_built',
      values: pq.slice(1),
    },
  });

  // Phase 2: Sortdown
  let heapSize = N;
  while (heapSize > 1) {
    const maxVal = pq[1];
    pq[1] = pq[heapSize];
    pq[heapSize] = maxVal;
    const settledPos = heapSize;
    heapSize -= 1;
    steps.push({
      phase: 'sortdown',
      title: `堆顶 '${maxVal}' 换至末尾 pq[${settledPos}]`,
      caption: `交换 pq[1] 与 pq[${settledPos}]，最大值 '${maxVal}' 永久归位，堆大小缩小为 n = ${heapSize}。`,
      detail: `接下来只对剩余 1..${heapSize} 范围执行 sink(1, ${heapSize})，恢复新堆顶。`,
      activeLines: [3, 4],
      vars: [
        { name: '归位', value: `pq[${settledPos}]='${maxVal}'`, highlight: true },
        { name: '剩余堆 n', value: heapSize },
      ],
      structures: buildDualStructures(
        heapSize,
        { 1: 'write', [settledPos]: 'done' },
        [
          { index: 1, label: '1', color: 'orange', position: 'top' },
          { index: settledPos, label: '归位', color: 'emerald', position: 'top' },
        ]
      ),
    });
    if (heapSize > 1) {
      runSink('sortdown', 1, heapSize, `修复 n=${heapSize}`);
    }
  }

  steps.push({
    phase: 'sortdown',
    title: '堆排序全部完成',
    caption: `全部 ${N} 个元素已原地升序排列：[${pq.slice(1).join(' ')}]。`,
    detail: `堆排序最坏时间复杂度 O(N log N)、额外空间 O(1)，但不稳定。`,
    activeLines: [6],
    vars: [{ name: '结果', value: pq.slice(1).join(' '), highlight: true }],
    structures: buildDualStructures(0, {}),
    isPhaseEnd: true,
    milestone: {
      id: 'heap_sorted',
      values: pq.slice(1),
    },
  });

  return {
    title: raw.title || '堆排序：数组与二叉堆树双视图同步演示',
    subtitle: raw.subtitle || `pq[1..${N}] = ${inputVals.join(' ')}  |  原地 O(1) 空间  |  O(N log N)`,
    hint: raw.hint || '数组下标 1..N 与下方完全二叉树实时联动：父结点 k 的左右子结点始终在 2k 与 2k+1。',
    toggles: [{ id: 'showSub', label: '显示结点下标', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `初始输入按 1..${N} 映射为完全二叉树，但尚未满足最大堆序。`,
      detail: '点「下一步」从最后一个非叶结点 k = ⌊N/2⌋ 开始自底向上下沉建堆。',
      activeLines: [1],
      structures: buildDualStructures(N, {}),
    },
    steps,
    milestones,
    milestoneTitle: '两阶段手算表',
    milestoneSubtitle: '建堆完成与下沉排序结束时的数组快照',
    legend: defaultLegend(['read', 'swap', 'write', 'done', 'sub']),
  };
}

// ---------------------------------------------------------------------------
// 7. Union-Find (加权并查集 — id[] + sz[] + Forest SVG Tree)
// ---------------------------------------------------------------------------
function buildUnionFind(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const n = typeof raw.n === 'number' && raw.n >= 2 ? Math.min(raw.n, 16) : 10;
  const useCompression = raw.pathCompression !== false;
  const defaultOps: [number, number][] = [
    [4, 3], [3, 8], [6, 5], [9, 4], [2, 1], [5, 0], [7, 2], [6, 1], [7, 3],
  ];
  const ops: [number, number][] = Array.isArray(raw.operations) && raw.operations.length > 0
    ? raw.operations
        .map((item): [number, number] | null => {
          if (Array.isArray(item) && item.length >= 2) {
            return [Number(item[0]), Number(item[1])];
          }
          if (typeof item === 'string') {
            const m = item.match(/(\d+)\D+(\d+)/);
            if (m) return [Number(m[1]), Number(m[2])];
          }
          return null;
        })
        .filter((x): x is [number, number] => x !== null && x[0] >= 0 && x[0] < n && x[1] >= 0 && x[1] < n)
    : defaultOps;

  const id = Array.from({ length: n }, (_, i) => i);
  const sz = Array.from({ length: n }, () => 1);
  let components = n;

  const code = [
    'int find(int p) {',
    '    while (p != id[p]) {',
    useCompression
      ? '        id[p] = id[id[p]];     // 路径压缩（隔代减半）'
      : '        p = id[p];             // 沿父链接向上找根',
    useCompression ? '        p = id[p];' : '    }',
    useCompression ? '    }' : '    return p;',
    useCompression ? '    return p;' : '}',
    useCompression ? '}' : '',
    'void union(int p, int q) {',
    '    int i = find(p), j = find(q);',
    '    if (i == j) return;',
    '    if (sz[i] < sz[j]) { id[i] = j; sz[j] += sz[i]; }',
    '    else               { id[j] = i; sz[i] += sz[j]; }',
    '    count--;',
    '}',
  ]
    .filter(Boolean)
    .join('\n');

  const phases: PhaseSpec[] = ops.map(([p, q], idx) => ({
    id: `uf_${idx}`,
    label: `union(${p},${q})`,
    codeTitle: `第 ${idx + 1} 步 · union(${p}, ${q})`,
    codeLang: 'java',
    code,
  }));
  const milestones: MilestoneDef[] = ops.map(([p, q], idx) => ({
    id: `ufm_${idx}`,
    label: `${idx + 1}. union(${p}, ${q}) 后 → id[0..${n - 1}]`,
  }));

  const makeStructures = (
    idStates: Record<number, ArrayCell['state']>,
    szStates: Record<number, ArrayCell['state']>,
    edgeHighlights: Record<number, TreeNode['edgeStyle']> = {},
    ptrs: ArrayPointer[] = []
  ): VizStructure[] => {
    const forestNodes: TreeNode[] = Array.from({ length: n }, (_, k) => ({
      id: `u${k}`,
      label: String(k),
      sub: `sz=${sz[k]}`,
      parent: id[k] === k ? null : `u${id[k]}`,
      state: idStates[k] ?? 'default',
      edgeStyle: edgeHighlights[k] ?? 'default',
      pointer: ptrs.find((p) => p.index === k)?.label ?? null,
    }));

    return [
      {
        kind: 'array',
        id: 'id',
        label: 'id[]',
        description: '父链接数组（根结点满足 id[r] == r）',
        showIndexRow: true,
        cells: id.map((v, idx) => ({ value: v, state: idStates[idx] ?? 'default' })),
        pointers: ptrs,
      },
      {
        kind: 'array',
        id: 'sz',
        label: 'sz[]',
        description: '各根结点所在子树的大小（小树挂到大树下保证树高 ≤ lg N）',
        showIndexRow: true,
        cells: sz.map((v, idx) => ({ value: v, state: szStates[idx] ?? 'default' })),
      },
      {
        kind: 'tree',
        id: 'forest',
        label: '并查集森林视图',
        description: `当前连通分量数 = ${components}`,
        variant: 'forest',
        nodes: forestNodes,
      },
    ];
  };

  const steps: StepSpec[] = [];

  const traceFind = (start: number): { root: number; path: number[] } => {
    const path: number[] = [start];
    let p = start;
    while (p !== id[p]) {
      if (useCompression) {
        id[p] = id[id[p]];
      }
      p = id[p];
      path.push(p);
    }
    return { root: p, path };
  };

  ops.forEach(([p, q], idx) => {
    const phaseId = `uf_${idx}`;
    const fp = traceFind(p);
    const fq = traceFind(q);
    const readStates: Record<number, ArrayCell['state']> = {};
    for (const node of [...fp.path, ...fq.path]) readStates[node] = 'read';
    readStates[fp.root] = 'active';
    readStates[fq.root] = 'active';

    steps.push({
      phase: phaseId,
      title: `查找根结点 find(${p}) 与 find(${q})`,
      caption: `find(${p}) → 根 ${fp.root}（sz=${sz[fp.root]}），find(${q}) → 根 ${fq.root}（sz=${sz[fq.root]}）。`,
      detail:
        fp.root === fq.root
          ? `两者已拥有同一根结点 ${fp.root}，说明 ${p} 与 ${q} 早已连通，直接返回。`
          : `两棵树互不连通，比较子树大小 sz[${fp.root}]=${sz[fp.root]} 与 sz[${fq.root}]=${sz[fq.root]}，把较小树挂到较大树根下。`,
      activeLines: [2, 8],
      vars: [
        { name: 'find(p)', value: fp.root },
        { name: 'find(q)', value: fq.root },
        { name: '连通分量', value: components },
      ],
      structures: makeStructures(readStates, { [fp.root]: 'read', [fq.root]: 'read' }, {}, [
        { index: p, label: 'p', color: 'blue', position: 'top' },
        { index: q, label: 'q', color: 'violet', position: 'top' },
      ]),
    });

    let childRoot = fq.root;
    let parentRoot = fp.root;
    let changed: number[] = [];
    if (fp.root !== fq.root) {
      if (sz[fp.root] < sz[fq.root]) {
        childRoot = fp.root;
        parentRoot = fq.root;
      } else {
        childRoot = fq.root;
        parentRoot = fp.root;
      }
      id[childRoot] = parentRoot;
      sz[parentRoot] += sz[childRoot];
      components -= 1;
      changed = [childRoot];
    }

    steps.push({
      phase: phaseId,
      title: fp.root === fq.root ? `${p} 与 ${q} 已连通` : `合并：id[${childRoot}] = ${parentRoot}`,
      caption:
        fp.root === fq.root
          ? `无需修改 id[]，连通分量保持 ${components}。`
          : `小树根 ${childRoot} 挂到大树根 ${parentRoot} 下，更新 sz[${parentRoot}] = ${sz[parentRoot]}，连通分量减为 ${components}。`,
      detail: `加权规则确保任何结点的深度都不超过 log₂N，单次操作最坏时间 O(log N)${useCompression ? '，配合路径压缩均摊接近 O(1)' : ''}。`,
      activeLines: fp.root === fq.root ? [9] : [10, 11, 12],
      vars: [
        { name: '连通分量', value: components, highlight: true },
        ...(fp.root !== fq.root
          ? [{ name: `sz[${parentRoot}]`, value: sz[parentRoot], highlight: true }]
          : []),
      ],
      structures: makeStructures(
        fp.root === fq.root ? { [fp.root]: 'done' } : { [childRoot]: 'write', [parentRoot]: 'done' },
        fp.root === fq.root ? {} : { [parentRoot]: 'write' },
        fp.root === fq.root ? {} : { [childRoot]: 'write' },
        fp.root === fq.root
          ? []
          : [
              { index: childRoot, label: '小根', color: 'orange', position: 'top' },
              { index: parentRoot, label: '大根', color: 'emerald', position: 'top' },
            ]
      ),
      isPhaseEnd: true,
      milestone: {
        id: `ufm_${idx}`,
        values: [...id],
        changedIndices: changed,
      },
    });
  });

  return {
    title: raw.title || `加权并查集${useCompression ? '（含路径压缩）' : ''}：数组与森林同步演示`,
    subtitle: raw.subtitle || `N = ${n} 个触点  |  ${ops.length} 次 union  |  按子树规模小树挂大树`,
    toggles: [{ id: 'showSub', label: '显示子树大小 sz', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `初始每个触点自成一棵单结点树：id[i] = i，sz[i] = 1，共 ${n} 个连通分量。`,
      detail: '上方 id[]/sz[] 与下方森林树图完全联动，每步按小树挂大树原则合并。',
      activeLines: [1],
      structures: makeStructures({}, {}),
    },
    steps,
    milestones,
    milestoneTitle: '合并手算表',
    milestoneSubtitle: '每次 union(p, q) 后的 id[] 父链接数组快照',
    legend: defaultLegend(['read', 'write', 'done', 'active']),
  };
}

// ---------------------------------------------------------------------------
// 8. BST Insert & Search (二叉查找树动态插入/查找)
// ---------------------------------------------------------------------------
function buildBst(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const keys = asStringArray(raw.input, ['S', 'E', 'A', 'R', 'C', 'H', 'X', 'M']);
  const compareKeys = (a: string, b: string): number => {
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return a.localeCompare(b);
  };

  interface BstNode {
    key: string;
    left: BstNode | null;
    right: BstNode | null;
    sz: number;
  }
  let root: BstNode | null = null;

  const toTreeNodes = (
    states: Record<string, TreeNode['state']>,
    edges: Record<string, TreeNode['edgeStyle']>,
    pointers: Record<string, string>
  ): TreeNode[] => {
    const out: TreeNode[] = [];
    const walk = (node: BstNode | null, parentId: string | null, side?: 'left' | 'right') => {
      if (!node) return;
      out.push({
        id: node.key,
        label: node.key,
        sub: `sz=${node.sz}`,
        parent: parentId,
        side,
        state: states[node.key] ?? 'default',
        edgeStyle: edges[node.key] ?? 'default',
        pointer: pointers[node.key] ?? null,
      });
      walk(node.left, node.key, 'left');
      walk(node.right, node.key, 'right');
    };
    walk(root, null);
    return out;
  };

  const code = [
    'Node put(Node x, Key key) {',
    '    if (x == null) return new Node(key);   // 命中空链接，创建新结点',
    '    int cmp = key.compareTo(x.key);',
    '    if      (cmp < 0) x.left  = put(x.left,  key);',
    '    else if (cmp > 0) x.right = put(x.right, key);',
    '    x.sz = size(x.left) + size(x.right) + 1;',
    '    return x;',
    '}',
  ].join('\n');

  const phases: PhaseSpec[] = keys.map((k, idx) => ({
    id: `ins_${idx}`,
    label: `插入 ${k}`,
    codeTitle: `BST 插入 · put("${k}")`,
    codeLang: 'java',
    code,
  }));
  const milestones: MilestoneDef[] = keys.map((k, idx) => ({
    id: `bst_${idx}`,
    label: `${idx + 1}. put("${k}") 后中序遍历`,
  }));

  const inorder = (node: BstNode | null, out: string[] = []): string[] => {
    if (!node) return out;
    inorder(node.left, out);
    out.push(node.key);
    inorder(node.right, out);
    return out;
  };

  const recomputeSizes = (node: BstNode | null): number => {
    if (!node) return 0;
    node.sz = 1 + recomputeSizes(node.left) + recomputeSizes(node.right);
    return node.sz;
  };

  const steps: StepSpec[] = [];

  keys.forEach((key, idx) => {
    const phaseId = `ins_${idx}`;
    const visited: string[] = [];
    let cur = root;
    let parent: BstNode | null = null;
    let dir: 'left' | 'right' | null = null;
    let duplicate = false;

    while (cur) {
      visited.push(cur.key);
      const cmp = compareKeys(key, cur.key);
      const states: Record<string, TreeNode['state']> = {};
      const edges: Record<string, TreeNode['edgeStyle']> = {};
      for (const v of visited) {
        states[v] = 'read';
        edges[v] = 'read';
      }
      states[cur.key] = 'compare';
      steps.push({
        phase: phaseId,
        title: `比较 "${key}" 与结点 "${cur.key}"`,
        caption:
          cmp < 0
            ? `"${key}" < "${cur.key}"，沿左链接继续向下查找。`
            : cmp > 0
            ? `"${key}" > "${cur.key}"，沿右链接继续向下查找。`
            : `"${key}" == "${cur.key}"，键已存在，原地更新。`,
        detail: `BST 保持左子树全小于根、右子树全大于根的有序性。当前查找路径：${visited.join(' → ')}。`,
        activeLines: cmp < 0 ? [3, 4] : cmp > 0 ? [3, 5] : [3],
        vars: [
          { name: '待插 key', value: key },
          { name: '当前结点 x', value: cur.key, highlight: true },
          { name: '比较结果', value: cmp < 0 ? '< 0 (左)' : cmp > 0 ? '> 0 (右)' : '= 0' },
        ],
        structures: [
          {
            kind: 'tree',
            id: 'bst',
            label: '二叉查找树（BST）',
            variant: 'binary',
            nodes: toTreeNodes(states, edges, { [cur.key]: 'x' }),
          },
        ],
      });

      if (cmp === 0) {
        duplicate = true;
        break;
      }
      parent = cur;
      if (cmp < 0) {
        dir = 'left';
        cur = cur.left;
      } else {
        dir = 'right';
        cur = cur.right;
      }
    }

    if (!duplicate) {
      const fresh: BstNode = { key, left: null, right: null, sz: 1 };
      if (!parent) {
        root = fresh;
      } else if (dir === 'left') {
        parent.left = fresh;
      } else {
        parent.right = fresh;
      }
      recomputeSizes(root);
    }

    const finalStates: Record<string, TreeNode['state']> = {};
    const finalEdges: Record<string, TreeNode['edgeStyle']> = {};
    for (const v of visited) {
      finalStates[v] = 'read';
      finalEdges[v] = 'read';
    }
    finalStates[key] = 'write';
    finalEdges[key] = 'write';

    const inOrderList = inorder(root);
    steps.push({
      phase: phaseId,
      title: `挂接新结点 "${key}" 并回溯更新 sz`,
      caption: parent
        ? `在结点 "${parent.key}" 的${dir === 'left' ? '左' : '右'}空链接处新建 "${key}"，沿路径回溯更新子树计数 sz。`
        : `树为空，"${key}" 成为根结点。`,
      detail: `当前中序遍历（永远有序）：${inOrderList.join(' → ')}。`,
      activeLines: [2, 6],
      vars: [
        { name: '新结点', value: key, highlight: true },
        { name: '树规模', value: root?.sz ?? 0 },
      ],
      structures: [
        {
          kind: 'tree',
          id: 'bst',
          label: '二叉查找树（BST）',
          variant: 'binary',
          nodes: toTreeNodes(finalStates, finalEdges, { [key]: 'new' }),
        },
      ],
      isPhaseEnd: true,
      milestone: {
        id: `bst_${idx}`,
        values: inOrderList,
        changedIndices: [inOrderList.indexOf(key)],
      },
    });
  });

  return {
    title: raw.title || '二叉查找树（BST）：动态插入与中序有序性',
    subtitle: raw.subtitle || `插入序列：${keys.join(' → ')}  |  左 < 根 < 右  |  中序遍历即升序`,
    toggles: [{ id: 'showSub', label: '显示子树大小 sz', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `初始为空树，将依次插入 ${keys.join('、')}。`,
      detail: '每次插入从根出发按大小向左/向右比较，命中空链接即挂接新结点。',
      activeLines: [1],
      structures: [
        {
          kind: 'tree',
          id: 'bst',
          label: '二叉查找树（BST）',
          description: '等待插入第一个根结点',
          variant: 'binary',
          nodes: [],
        },
      ],
    },
    steps,
    milestones,
    milestoneTitle: '中序遍历手算表',
    milestoneSubtitle: '每次插入后对 BST 做中序遍历得到的有序键序列',
    legend: defaultLegend(['read', 'compare', 'write', 'sub']),
  };
}

// ---------------------------------------------------------------------------
// 9. Graph Algorithms (Dijkstra / BFS / DFS / Prim / Kruskal)
// ---------------------------------------------------------------------------
interface ParsedGraphInput {
  nodeIds: string[];
  nodes: GraphNode[];
  edges: { id: string; from: string; to: string; weight: number }[];
  directed: boolean;
  start: string;
}

function parseGraphInput(raw: RawAlgoVizSpec, defaultDirected: boolean): ParsedGraphInput {
  const directed = raw.directed ?? defaultDirected;
  const defaultNodes: GraphNode[] = [
    { id: '0', x: 100, y: 120 },
    { id: '1', x: 250, y: 48 },
    { id: '2', x: 250, y: 192 },
    { id: '3', x: 410, y: 48 },
    { id: '4', x: 410, y: 192 },
    { id: '5', x: 550, y: 120 },
  ];
  const defaultEdges = [
    { id: '0-1', from: '0', to: '1', weight: 4 },
    { id: '0-2', from: '0', to: '2', weight: 2 },
    { id: '2-1', from: '2', to: '1', weight: 1 },
    { id: '1-3', from: '1', to: '3', weight: 5 },
    { id: '2-3', from: '2', to: '3', weight: 8 },
    { id: '2-4', from: '2', to: '4', weight: 10 },
    { id: '3-4', from: '3', to: '4', weight: 2 },
    { id: '3-5', from: '3', to: '5', weight: 6 },
    { id: '4-5', from: '4', to: '5', weight: 3 },
  ];

  if (!Array.isArray(raw.edges) || raw.edges.length === 0) {
    return {
      nodeIds: defaultNodes.map((n) => n.id),
      nodes: defaultNodes,
      edges: defaultEdges,
      directed,
      start: raw.start || '0',
    };
  }

  const edges = raw.edges
    .map((item, idx) => {
      if (Array.isArray(item) && item.length >= 2) {
        return {
          id: `e${idx}`,
          from: String(item[0]),
          to: String(item[1]),
          weight: item.length >= 3 ? Number(item[2]) : 1,
        };
      }
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        return {
          id: String(obj.id || `${obj.from}-${obj.to}-${idx}`),
          from: String(obj.from),
          to: String(obj.to),
          weight: obj.weight !== undefined ? Number(obj.weight) : 1,
        };
      }
      return null;
    })
    .filter((x): x is { id: string; from: string; to: string; weight: number } => x !== null);

  const nodeMap = new Map<string, GraphNode>();
  if (Array.isArray(raw.nodes)) {
    for (const item of raw.nodes) {
      if (typeof item === 'string' || typeof item === 'number') {
        const id = String(item);
        nodeMap.set(id, { id });
      } else if (item && typeof item === 'object' && item.id) {
        nodeMap.set(String(item.id), { ...item, id: String(item.id) });
      }
    }
  }
  for (const e of edges) {
    if (!nodeMap.has(e.from)) nodeMap.set(e.from, { id: e.from });
    if (!nodeMap.has(e.to)) nodeMap.set(e.to, { id: e.to });
  }
  const nodes = Array.from(nodeMap.values());
  const nodeIds = nodes.map((n) => n.id);
  const start = raw.start && nodeMap.has(raw.start) ? raw.start : nodeIds[0];
  return { nodeIds, nodes, edges, directed, start };
}

function buildDijkstra(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const g = parseGraphInput(raw, true);
  const dist: Record<string, number> = {};
  const edgeTo: Record<string, string> = {};
  const settled = new Set<string>();
  const settledEdgeIds = new Set<string>();
  for (const id of g.nodeIds) {
    dist[id] = id === g.start ? 0 : Infinity;
    edgeTo[id] = '-';
  }

  const code = [
    'distTo[s] = 0; pq.insert(s, 0);',
    'while (!pq.isEmpty()) {',
    '    int v = pq.delMin();               // 贪心弹出当前最短距离顶点',
    '    for (DirectedEdge e : G.adj(v)) {',
    '        int w = e.to();',
    '        if (distTo[v] + e.weight() < distTo[w]) {',
    '            distTo[w] = distTo[v] + e.weight();  // 边松弛成功',
    '            edgeTo[w] = v;',
    '            pq.decreaseOrInsert(w, distTo[w]);',
    '        }',
    '    }',
    '}',
  ].join('\n');

  const pq: { id: string; d: number }[] = [{ id: g.start, d: 0 }];
  const phases: PhaseSpec[] = [];
  const milestones: MilestoneDef[] = [];
  const steps: StepSpec[] = [];

  const fmtD = (v: number) => (Number.isFinite(v) ? v : '∞');

  const makeStructures = (
    activeNode: string | null,
    activeEdgeId: string | null,
    activeEdgeState: GraphEdge['state'] = 'read',
    updatedNode: string | null = null
  ): VizStructure[] => {
    const graphStruct: VizStructure = {
      kind: 'graph',
      id: 'g',
      label: '加权有向图（圆内：顶点 / 暂定距离 / ←前驱）',
      directed: g.directed,
      nodes: g.nodes.map((n) => ({
        ...n,
        value: fmtD(dist[n.id]),
        meta: edgeTo[n.id] !== '-' ? `←${edgeTo[n.id]}` : undefined,
        state:
          n.id === updatedNode
            ? 'write'
            : n.id === activeNode
            ? 'active'
            : settled.has(n.id)
            ? 'done'
            : Number.isFinite(dist[n.id])
            ? 'read'
            : 'empty',
        pointer: n.id === activeNode ? 'v' : n.id === updatedNode ? 'w' : null,
      })),
      edges: g.edges.map((e) => ({
        id: e.id,
        from: e.from,
        to: e.to,
        weight: e.weight,
        state:
          e.id === activeEdgeId
            ? activeEdgeState
            : settledEdgeIds.has(e.id)
            ? 'done'
            : 'default',
      })),
    };

    const distStruct: VizStructure = {
      kind: 'array',
      id: 'distTo',
      label: 'distTo[]',
      description: `从起点 ${g.start} 出发的最短路径上界`,
      headers: g.nodeIds,
      showIndexRow: false,
      cells: g.nodeIds.map((id) => ({
        value: fmtD(dist[id]),
        sub: edgeTo[id] !== '-' ? `←${edgeTo[id]}` : null,
        state:
          id === updatedNode
            ? 'write'
            : id === activeNode
            ? 'read'
            : settled.has(id)
            ? 'done'
            : 'default',
      })),
    };

    const pqSorted = [...pq].sort((a, b) => a.d - b.d);
    const pqStruct: VizStructure = {
      kind: 'pq',
      id: 'pq',
      label: 'IndexMinPQ（按 distTo 升序）',
      items: pqSorted.map((item, idx) => ({
        value: item.id,
        sub: `d=${item.d}`,
        state: idx === 0 ? 'active' : 'default',
      })),
    };

    return [graphStruct, distStruct, pqStruct];
  };

  let popOrder = 0;
  while (pq.length > 0) {
    pq.sort((a, b) => a.d - b.d);
    const cur = pq.shift()!;
    if (settled.has(cur.id)) continue;
    settled.add(cur.id);
    if (edgeTo[cur.id] !== '-') {
      const parentEdge = g.edges.find(
        (e) =>
          (e.from === edgeTo[cur.id] && e.to === cur.id) ||
          (!g.directed && e.to === edgeTo[cur.id] && e.from === cur.id)
      );
      if (parentEdge) settledEdgeIds.add(parentEdge.id);
    }

    popOrder += 1;
    const phaseId = `pop_${cur.id}`;
    phases.push({
      id: phaseId,
      label: `定顶点 ${cur.id}`,
      codeTitle: `第 ${popOrder} 轮 · 弹出 v = ${cur.id} (dist=${cur.d})`,
      codeLang: 'java',
      code,
    });
    milestones.push({
      id: `dj_${cur.id}`,
      label: `${popOrder}. 确定 v=${cur.id} (d=${cur.d}) 后 → distTo[]`,
    });

    const adj = g.edges.filter(
      (e) => e.from === cur.id || (!g.directed && e.to === cur.id)
    );

    steps.push({
      phase: phaseId,
      title: `弹出最近未确定顶点 v = ${cur.id}`,
      caption: `从最小优先队列弹出 v = ${cur.id}，因边权非负，distTo[${cur.id}] = ${cur.d} 成为永久最短距离。`,
      detail: `接下来扫描从 ${cur.id} 出发的 ${adj.length} 条邻接边并尝试松弛。`,
      activeLines: [2, 3],
      vars: [
        { name: 'v', value: cur.id, highlight: true },
        { name: 'distTo[v]', value: cur.d },
        { name: '已确定', value: Array.from(settled).join(',') },
      ],
      structures: makeStructures(cur.id, null),
      isPhaseEnd: adj.length === 0,
      milestone:
        adj.length === 0
          ? { id: `dj_${cur.id}`, values: g.nodeIds.map((id) => fmtD(dist[id])), headers: g.nodeIds }
          : undefined,
    });

    adj.forEach((edge, eIdx) => {
      const w = edge.from === cur.id ? edge.to : edge.from;
      const cand = dist[cur.id] + edge.weight;
      const oldW = dist[w];
      const relaxed = cand < oldW;
      if (relaxed) {
        dist[w] = cand;
        edgeTo[w] = cur.id;
        const exist = pq.find((x) => x.id === w);
        if (exist) exist.d = cand;
        else pq.push({ id: w, d: cand });
      }
      const isLastEdge = eIdx === adj.length - 1;
      steps.push({
        phase: phaseId,
        title: `松弛边 ${cur.id} → ${w}（权 ${edge.weight}）`,
        badgeLabel: 'Dijkstra',
        caption: relaxed
          ? `松弛成功！${dist[cur.id]} + ${edge.weight} = ${cand} < ${fmtD(oldW)}，更新 distTo[${w}] = ${cand}，edgeTo[${w}] = ${cur.id}。`
          : `无需松弛：${dist[cur.id]} + ${edge.weight} = ${cand} ≥ 当前 distTo[${w}] = ${fmtD(oldW)}。`,
        detail: `松弛（Relaxation）是单源最短路径的核心操作：检查经由 v 中转能否缩短到达 w 的距离。`,
        comparison: {
          candidateLabel: `候选值 dist[${cur.id}] + w(${cur.id},${w})`,
          candidateValue: `${dist[cur.id]} + (${edge.weight}) = ${cand}`,
          incumbentLabel: `当前暂定值 dist[${w}]`,
          incumbentValue: String(fmtD(oldW)),
          outcome: relaxed ? 'update' : 'skip',
          outcomeText: relaxed ? '候选更优 · 更新' : '未更优 · 不更新',
        },
        activeLines: relaxed ? [6, 7, 8, 9] : [4, 6],
        vars: [
          { name: '边', value: `${cur.id}→${w} (${edge.weight})` },
          { name: '候选距离', value: cand },
          { name: `distTo[${w}]`, value: `${fmtD(oldW)} → ${fmtD(dist[w])}`, highlight: relaxed },
        ],
        structures: makeStructures(
          cur.id,
          edge.id,
          relaxed ? 'write' : 'read',
          relaxed ? w : null
        ),
        isPhaseEnd: isLastEdge,
        milestone: isLastEdge
          ? {
              id: `dj_${cur.id}`,
              values: g.nodeIds.map((id) => fmtD(dist[id])),
              headers: g.nodeIds,
              changedIndices: relaxed ? [g.nodeIds.indexOf(w)] : [],
            }
          : undefined,
      });
    });
  }

  return {
    title: raw.title || `Dijkstra 最短路径（起点 ${g.start}）：图、distTo[] 与优先队列同步`,
    subtitle: raw.subtitle || `非负权图  |  V = ${g.nodeIds.length}, E = ${g.edges.length}  |  贪心选最近顶点 + 边松弛`,
    toggles: [{ id: 'showSub', label: '显示前驱/距离', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `初始化 distTo[${g.start}] = 0，其余顶点为 ∞，将起点 ${g.start} 入优先队列。`,
      detail: '每轮从 IndexMinPQ 弹出距离最小的顶点 v 永久确定（变绿），再松弛其全部出边。',
      activeLines: [1],
      structures: makeStructures(null, null),
    },
    steps,
    milestones,
    milestoneTitle: '松弛手算表',
    milestoneSubtitle: '每确定一个顶点后的 distTo[] 数组快照',
    legend: defaultLegend(['active', 'read', 'write', 'done']),
  };
}

function buildBfsOrDfs(raw: RawAlgoVizSpec, mode: 'bfs' | 'dfs'): RawAlgoVizSpec {
  const g = parseGraphInput(raw, false);
  const marked = new Set<string>([g.start]);
  const edgeTo: Record<string, string> = {};
  const treeEdgeIds = new Set<string>();
  for (const id of g.nodeIds) edgeTo[id] = '-';

  const isBfs = mode === 'bfs';
  const frontier: string[] = [g.start];
  const order: string[] = [];
  const code = isBfs
    ? [
        'marked[s] = true; queue.enqueue(s);',
        'while (!queue.isEmpty()) {',
        '    int v = queue.dequeue();           // 队首出队（按层推进）',
        '    for (int w : G.adj(v)) {',
        '        if (!marked[w]) {',
        '            marked[w] = true; edgeTo[w] = v;',
        '            queue.enqueue(w);          // 首次发现即入队',
        '        }',
        '    }',
        '}',
      ].join('\n')
    : [
        'marked[s] = true; stack.push(s);',
        'while (!stack.isEmpty()) {',
        '    int v = stack.pop();               // 栈顶出栈（纵深探索）',
        '    for (int w : G.adj(v)) {',
        '        if (!marked[w]) {',
        '            marked[w] = true; edgeTo[w] = v;',
        '            stack.push(w);',
        '        }',
        '    }',
        '}',
      ].join('\n');

  const phases: PhaseSpec[] = [];
  const milestones: MilestoneDef[] = [];
  const steps: StepSpec[] = [];

  const makeStructures = (
    activeV: string | null,
    inspectEdge: string | null,
    inspectW: string | null,
    discovered: boolean
  ): VizStructure[] => [
    {
      kind: 'graph',
      id: 'g',
      label: `${isBfs ? 'BFS 广度优先' : 'DFS 深度优先'}搜索图`,
      directed: g.directed,
      nodes: g.nodes.map((n) => ({
        ...n,
        sub: edgeTo[n.id] !== '-' ? `←${edgeTo[n.id]}` : n.id === g.start ? '起点' : '',
        state:
          n.id === inspectW && discovered
            ? 'write'
            : n.id === activeV
            ? 'active'
            : marked.has(n.id)
            ? 'done'
            : 'default',
        pointer: n.id === activeV ? 'v' : n.id === inspectW ? 'w' : null,
      })),
      edges: g.edges.map((e) => ({
        id: e.id,
        from: e.from,
        to: e.to,
        state:
          e.id === inspectEdge
            ? discovered
              ? 'write'
              : 'read'
            : treeEdgeIds.has(e.id)
            ? 'done'
            : 'default',
      })),
    },
    {
      kind: isBfs ? 'queue' : 'stack',
      id: 'frontier',
      label: isBfs ? 'FIFO 队列（队首在左）' : 'LIFO 栈（栈顶在右）',
      items: frontier.map((id, idx) => ({
        value: id,
        state:
          (isBfs && idx === 0) || (!isBfs && idx === frontier.length - 1) ? 'active' : 'default',
      })),
    },
    {
      kind: 'array',
      id: 'edgeTo',
      label: 'edgeTo[]',
      description: '搜索树父指针',
      headers: g.nodeIds,
      showIndexRow: false,
      cells: g.nodeIds.map((id) => ({
        value: edgeTo[id],
        state: id === inspectW && discovered ? 'write' : marked.has(id) ? 'done' : 'empty',
      })),
    },
  ];

  let stepRound = 0;
  while (frontier.length > 0) {
    const v = isBfs ? frontier.shift()! : frontier.pop()!;
    order.push(v);
    stepRound += 1;
    const phaseId = `v_${v}_${stepRound}`;
    phases.push({
      id: phaseId,
      label: `扩展 ${v}`,
      codeTitle: `${isBfs ? 'BFS' : 'DFS'} · 扩展顶点 ${v}`,
      codeLang: 'java',
      code,
    });
    milestones.push({
      id: `tr_${phaseId}`,
      label: `${stepRound}. 扩展 ${v} 后访问序`,
    });

    const adj = g.edges.filter((e) => e.from === v || (!g.directed && e.to === v));
    steps.push({
      phase: phaseId,
      title: `${isBfs ? '出队' : '出栈'}顶点 v = ${v}`,
      caption: `取出顶点 ${v}，准备检查它的 ${adj.length} 条邻接边。`,
      detail: isBfs
        ? `队列 FIFO 保证离起点更近的层先扩展，因此无权图中首次发现即是最短路径。`
        : `栈 LIFO 优先沿着最新发现的分支深入，走到底再回溯。`,
      activeLines: [2, 3],
      vars: [
        { name: 'v', value: v, highlight: true },
        { name: '已访问', value: order.join('→') },
      ],
      structures: makeStructures(v, null, null, false),
      isPhaseEnd: adj.length === 0,
      milestone:
        adj.length === 0 ? { id: `tr_${phaseId}`, values: [...order] } : undefined,
    });

    adj.forEach((edge, idx) => {
      const w = edge.from === v ? edge.to : edge.from;
      const isNew = !marked.has(w);
      if (isNew) {
        marked.add(w);
        edgeTo[w] = v;
        treeEdgeIds.add(edge.id);
        frontier.push(w);
      }
      const isLast = idx === adj.length - 1;
      steps.push({
        phase: phaseId,
        title: `检查边 ${v} — ${w}`,
        caption: isNew
          ? `首次发现未访问顶点 ${w}！标记 marked[${w}]=true，记 edgeTo[${w}]=${v} 并${isBfs ? '入队' : '压栈'}。`
          : `顶点 ${w} 已访问过，跳过该边。`,
        detail: `当前${isBfs ? '队列' : '栈'}：[${frontier.join(', ') || '空'}]。`,
        activeLines: isNew ? [5, 6, 7] : [4, 5],
        vars: [
          { name: 'v', value: v },
          { name: 'w', value: w, highlight: isNew },
          { name: isBfs ? '队列长' : '栈深', value: frontier.length },
        ],
        structures: makeStructures(v, edge.id, w, isNew),
        isPhaseEnd: isLast,
        milestone: isLast ? { id: `tr_${phaseId}`, values: [...order] } : undefined,
      });
    });
  }

  return {
    title: raw.title || `${isBfs ? 'BFS 广度优先搜索' : 'DFS 深度优先搜索'}（起点 ${g.start}）`,
    subtitle: raw.subtitle || `V = ${g.nodeIds.length}, E = ${g.edges.length}  |  时间 O(V + E)`,
    toggles: [{ id: 'showSub', label: '显示父结点', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `标记起点 ${g.start} 并放入${isBfs ? '队列' : '栈'}。`,
      detail: '点「下一步」观察搜索树边与待扩展容器的同步演化。',
      activeLines: [1],
      structures: makeStructures(null, null, null, false),
    },
    steps,
    milestones,
    milestoneTitle: '遍历序列手算表',
    milestoneSubtitle: '每次扩展顶点后的累计访问序列',
    legend: defaultLegend(['active', 'read', 'write', 'done']),
  };
}

function buildKruskal(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const g = parseGraphInput(raw, false);
  const sortedEdges = [...g.edges].sort((a, b) => a.weight - b.weight);
  const parent: Record<string, string> = {};
  for (const id of g.nodeIds) parent[id] = id;
  const find = (x: string): string => (parent[x] === x ? x : (parent[x] = find(parent[x])));

  const mstEdges: typeof sortedEdges = [];
  const rejectedIds = new Set<string>();
  const acceptedIds = new Set<string>();
  let totalWeight = 0;

  const code = [
    'edges.sortByWeightAsc();                  // 按权值从小到大排序所有边',
    'for (Edge e : edges) {',
    '    int v = e.either(), w = e.other(v);',
    '    if (uf.connected(v, w)) continue;     // 同连通分量会成环 -> 舍弃',
    '    uf.union(v, w);                       // 合并连通分量',
    '    mst.enqueue(e);                       // 选入最小生成树',
    '    if (mst.size() == V - 1) break;',
    '}',
  ].join('\n');

  const phases: PhaseSpec[] = [
    {
      id: 'kruskal_scan',
      label: '按权选边建 MST',
      codeTitle: 'Kruskal 算法 · 贪心选边与判环',
      codeLang: 'java',
      code,
    },
  ];
  const milestones: MilestoneDef[] = [];
  const steps: StepSpec[] = [];

  const makeStructures = (curEdgeId: string | null, status: 'write' | 'rejected' | null): VizStructure[] => [
    {
      kind: 'graph',
      id: 'g',
      label: '无向加权图（绿色边为已选 MST 边，虚线为成环舍弃边）',
      directed: false,
      nodes: g.nodes.map((n) => ({
        ...n,
        sub: `根${find(n.id)}`,
        state: 'default',
      })),
      edges: g.edges.map((e) => ({
        id: e.id,
        from: e.from,
        to: e.to,
        weight: e.weight,
        state:
          e.id === curEdgeId && status
            ? status
            : acceptedIds.has(e.id)
            ? 'done'
            : rejectedIds.has(e.id)
            ? 'rejected'
            : 'default',
      })),
    },
    {
      kind: 'queue',
      id: 'mst',
      label: `已选 MST 边（${mstEdges.length} / ${g.nodeIds.length - 1}，总权 ${totalWeight}）`,
      items: mstEdges.map((e) => ({
        value: `${e.from}-${e.to}`,
        sub: `w=${e.weight}`,
        state: e.id === curEdgeId ? 'write' : 'done',
      })),
    },
  ];

  for (const edge of sortedEdges) {
    if (mstEdges.length >= g.nodeIds.length - 1) break;
    const rv = find(edge.from);
    const rw = find(edge.to);
    const formsCycle = rv === rw;
    if (formsCycle) {
      rejectedIds.add(edge.id);
    } else {
      parent[rv] = rw;
      acceptedIds.add(edge.id);
      mstEdges.push(edge);
      totalWeight += edge.weight;
      milestones.push({
        id: `kr_${mstEdges.length}`,
        label: `第 ${mstEdges.length} 条树边：${edge.from}-${edge.to}（权 ${edge.weight}）`,
      });
    }
    const doneNow = mstEdges.length === g.nodeIds.length - 1;
    steps.push({
      phase: 'kruskal_scan',
      title: formsCycle
        ? `舍弃边 ${edge.from}-${edge.to}（权 ${edge.weight}）`
        : `选入边 ${edge.from}-${edge.to}（权 ${edge.weight}）`,
      caption: formsCycle
        ? `${edge.from} 与 ${edge.to} 同属连通分量（根均为 ${rv}），加入会形成环，舍弃。`
        : `${edge.from}（根 ${rv}）与 ${edge.to}（根 ${rw}）不连通，选入 MST！当前总权 = ${totalWeight}。`,
      detail: doneNow
        ? `已集齐 V - 1 = ${g.nodeIds.length - 1} 条边，最小生成树构建完成，总权 ${totalWeight}。`
        : `Kruskal 借助并查集在 O(α(V)) 内判环，总复杂度 O(E log E)。`,
      activeLines: formsCycle ? [3, 4] : [5, 6, ...(doneNow ? [7] : [])],
      vars: [
        { name: '候选边', value: `${edge.from}-${edge.to}(${edge.weight})` },
        { name: '已选边数', value: `${mstEdges.length}/${g.nodeIds.length - 1}` },
        { name: '总权', value: totalWeight, highlight: !formsCycle },
      ],
      structures: makeStructures(edge.id, formsCycle ? 'rejected' : 'write'),
      isPhaseEnd: doneNow,
      milestone: !formsCycle
        ? {
            id: `kr_${mstEdges.length}`,
            summary: `MST = { ${mstEdges.map((e) => `${e.from}-${e.to}(${e.weight})`).join(', ')} }，累计总权 = ${totalWeight}`,
          }
        : undefined,
    });
  }

  return {
    title: raw.title || 'Kruskal 最小生成树（MST）：按权贪心 + 并查集判环',
    subtitle: raw.subtitle || `V = ${g.nodeIds.length}, E = ${g.edges.length}  |  目标选出 V-1 = ${g.nodeIds.length - 1} 条边`,
    toggles: [{ id: 'showSub', label: '显示并查集根', defaultValue: true, controls: 'sub' }],
    phases,
    initial: {
      title: '尚未开始',
      caption: `将全部 ${g.edges.length} 条边按权升序排列，依次检查是否成环。`,
      detail: '点「下一步」观察每条候选边被采纳（橙→绿）或成环舍弃（虚线）。',
      activeLines: [1],
      structures: makeStructures(null, null),
    },
    steps,
    milestones,
    milestoneTitle: 'MST 选边手算表',
    milestoneSubtitle: '每次采纳树边后的 MST 集合与累计总权',
    legend: defaultLegend(['write', 'done', 'stale']),
  };
}

function buildPrim(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const g = parseGraphInput(raw, false);
  const inMst = new Set<string>([g.start]);
  const mstEdges: typeof g.edges = [];
  const acceptedIds = new Set<string>();
  let totalWeight = 0;

  const code = [
    'visit(G, s);                              // 起点加入树并把横切边入队',
    'while (!pq.isEmpty() && mst.size() < V - 1) {',
    '    Edge e = pq.delMin();                 // 选出权最小的横切边',
    '    if (marked[v] && marked[w]) continue; // 失效内部边跳过',
    '    mst.enqueue(e);',
    '    if (!marked[v]) visit(G, v);          // 扩展新顶点并更新横切边',
    '    if (!marked[w]) visit(G, w);',
    '}',
  ].join('\n');

  const phases: PhaseSpec[] = [];
  const milestones: MilestoneDef[] = [];
  const steps: StepSpec[] = [];

  const getCutEdges = () =>
    g.edges
      .filter((e) => (inMst.has(e.from) && !inMst.has(e.to)) || (!inMst.has(e.from) && inMst.has(e.to)))
      .sort((a, b) => a.weight - b.weight);

  const makeStructures = (pickEdgeId: string | null, newNode: string | null): VizStructure[] => {
    const cut = getCutEdges();
    const cutIds = new Set(cut.map((e) => e.id));
    return [
      {
        kind: 'graph',
        id: 'g',
        label: 'Prim 最小生成树（蓝色为当前横切边，绿色为树边）',
        directed: false,
        nodes: g.nodes.map((n) => ({
          ...n,
          state: n.id === newNode ? 'write' : inMst.has(n.id) ? 'done' : 'default',
          pointer: n.id === newNode ? '新入树' : null,
        })),
        edges: g.edges.map((e) => ({
          id: e.id,
          from: e.from,
          to: e.to,
          weight: e.weight,
          state:
            e.id === pickEdgeId
              ? 'write'
              : acceptedIds.has(e.id)
              ? 'done'
              : cutIds.has(e.id)
              ? 'read'
              : 'default',
        })),
      },
      {
        kind: 'pq',
        id: 'cut_pq',
        label: '当前横切边最小优先队列',
        items: cut.map((e, idx) => ({
          value: `${e.from}-${e.to}`,
          sub: `w=${e.weight}`,
          state: idx === 0 ? 'active' : 'default',
        })),
      },
    ];
  };

  while (inMst.size < g.nodeIds.length) {
    const cut = getCutEdges();
    if (cut.length === 0) break;
    const best = cut[0];
    const newNode = inMst.has(best.from) ? best.to : best.from;
    const stepNo = mstEdges.length + 1;
    const phaseId = `pr_${stepNo}`;
    phases.push({
      id: phaseId,
      label: `扩点 ${newNode}`,
      codeTitle: `Prim 第 ${stepNo} 步 · 吸纳顶点 ${newNode}`,
      codeLang: 'java',
      code,
    });
    milestones.push({
      id: `prm_${stepNo}`,
      label: `${stepNo}. 选横切边 ${best.from}-${best.to}(${best.weight}) 吸纳 ${newNode}`,
    });

    inMst.add(newNode);
    acceptedIds.add(best.id);
    mstEdges.push(best);
    totalWeight += best.weight;

    steps.push({
      phase: phaseId,
      title: `选最小横切边 ${best.from}-${best.to}（权 ${best.weight}）`,
      caption: `由切分定理，当前横切边中权最小的 ${best.from}-${best.to}（权 ${best.weight}）必属 MST，将顶点 ${newNode} 加入树，总权 = ${totalWeight}。`,
      detail: `树内顶点数：${inMst.size}/${g.nodeIds.length}，随后刷新横切边优先队列。`,
      activeLines: [3, 5, 6],
      vars: [
        { name: '最小横切边', value: `${best.from}-${best.to}(${best.weight})`, highlight: true },
        { name: '新顶点', value: newNode },
        { name: '累计总权', value: totalWeight },
      ],
      structures: makeStructures(best.id, newNode),
      isPhaseEnd: true,
      milestone: {
        id: `prm_${stepNo}`,
        summary: `树顶点 = { ${Array.from(inMst).join(', ')} }，MST 总权 = ${totalWeight}`,
      },
    });
  }

  return {
    title: raw.title || `Prim 最小生成树（从顶点 ${g.start} 生长）`,
    subtitle: raw.subtitle || `切分定理  |  每次贪心选连接树内与树外的最小权横切边`,
    phases,
    initial: {
      title: '尚未开始',
      caption: `顶点 ${g.start} 首先进入树，蓝色边为当前所有横切边。`,
      detail: '点「下一步」逐次吸纳权值最小的横切边与新顶点。',
      activeLines: [1],
      structures: makeStructures(null, null),
    },
    steps,
    milestones,
    milestoneTitle: 'Prim 生长手算表',
    milestoneSubtitle: '每次吸纳新顶点后的 MST 顶点集与累计权值',
    legend: defaultLegend(['read', 'write', 'done']),
  };
}

// ---------------------------------------------------------------------------
// 10. Visual Shortest-Path Family (Dijkstra vs DAG vs Bellman-Ford, Topo, Floyd)
// ---------------------------------------------------------------------------
const SP_LEGEND: LegendItem[] = [
  { state: 'empty', shape: 'circle', label: '暂定距离 = ∞' },
  { state: 'read', shape: 'circle', label: '有暂定距离、未确定' },
  { state: 'done', shape: 'circle', label: '已确定' },
  { state: 'active', shape: 'circle', label: '本步正在处理' },
  { state: 'write', shape: 'circle', label: '本步被更新' },
  { state: 'rejected', shape: 'dashed_circle', label: '更新被拒绝' },
];

const SP_LEGEND_NOTE =
  '圆内三行：顶点名 / 暂定距离 / 前驱（←x）。边的颜色：绿 = 候选优于当前值（更新）；灰 = 不更新；红虚线 = 被拒绝。\n候选值 = dist[u] + w(u,v)；当前暂定值（incumbent）= 目前存在 dist[v] 里的最好方案。只有「候选 < 当前值」才更新。';

function fmtDistVal(v: number): string {
  return Number.isFinite(v) ? String(v) : '∞';
}

function fmtDistSummary(nodeIds: string[], dist: Record<string, number>): string {
  return nodeIds.map((id) => `${id}=${fmtDistVal(dist[id])}`).join(', ');
}

function computeGroundTruthSP(
  nodeIds: string[],
  edges: { from: string; to: string; weight: number }[],
  start: string
): { dist: Record<string, number>; hasNegCycle: boolean } {
  const dist: Record<string, number> = {};
  for (const id of nodeIds) dist[id] = Infinity;
  dist[start] = 0;
  for (let round = 0; round < nodeIds.length - 1; round += 1) {
    let changed = false;
    for (const e of edges) {
      if (Number.isFinite(dist[e.from]) && dist[e.from] + e.weight < dist[e.to]) {
        dist[e.to] = dist[e.from] + e.weight;
        changed = true;
      }
    }
    if (!changed) break;
  }
  let hasNegCycle = false;
  for (const e of edges) {
    if (Number.isFinite(dist[e.from]) && dist[e.from] + e.weight < dist[e.to]) {
      hasNegCycle = true;
      break;
    }
  }
  return { dist, hasNegCycle };
}

function computeTopoOrder(
  nodeIds: string[],
  edges: { from: string; to: string; weight: number }[]
): string[] | null {
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) {
    indeg.set(id, 0);
    adj.set(id, []);
  }
  for (const e of edges) {
    if (!indeg.has(e.from) || !indeg.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const queue = nodeIds.filter((id) => (indeg.get(id) ?? 0) === 0).sort();
  const order: string[] = [];
  while (queue.length > 0) {
    const u = queue.shift()!;
    order.push(u);
    const nexts = (adj.get(u) ?? []).slice().sort();
    for (const v of nexts) {
      const nd = (indeg.get(v) ?? 1) - 1;
      indeg.set(v, nd);
      if (nd === 0) {
        queue.push(v);
        queue.sort();
      }
    }
  }
  return order.length === nodeIds.length ? order : null;
}

function getDiamondOrCustomGraph(raw: RawAlgoVizSpec): ParsedGraphInput & { negWeight: number | null } {
  if (Array.isArray(raw.edges) && raw.edges.length > 0) {
    const g = parseGraphInput(raw, true);
    const negEdge = g.edges.find((e) => e.weight < 0);
    return { ...g, negWeight: negEdge ? negEdge.weight : null };
  }
  const nodes: GraphNode[] = [
    { id: 's', x: 75, y: 148 },
    { id: 'a', x: 255, y: 58 },
    { id: 'b', x: 255, y: 238 },
    { id: 't', x: 435, y: 148 },
  ];
  const baWeight = raw.altEdge?.negWeight ?? 1;
  const edges = [
    { id: 'a-t', from: 'a', to: 't', weight: 2 },
    { id: 'b-a', from: 'b', to: 'a', weight: baWeight },
    { id: 's-a', from: 's', to: 'a', weight: 2 },
    { id: 's-b', from: 's', to: 'b', weight: 5 },
  ];
  return {
    nodeIds: nodes.map((n) => n.id),
    nodes,
    edges,
    directed: true,
    start: raw.start || 's',
    negWeight: baWeight < 0 ? baWeight : null,
  };
}

function makeRichGraphStruct(
  g: ParsedGraphInput,
  dist: Record<string, number>,
  prev: Record<string, string | null>,
  opts: {
    activeNodes?: Set<string>;
    settledNodes?: Set<string>;
    updatedNodes?: Set<string>;
    rejectedNodes?: Set<string>;
    activeEdgeId?: string | null;
    activeEdgeState?: GraphEdge['state'];
    treeEdgeIds?: Set<string>;
    label?: string;
  }
): VizStructure {
  return {
    kind: 'graph',
    id: 'g',
    label: opts.label ?? '有向加权图',
    directed: true,
    nodes: g.nodes.map((n) => {
      const d = dist[n.id];
      const p = prev[n.id];
      let state: GraphNode['state'] = Number.isFinite(d) ? 'read' : 'empty';
      if (opts.settledNodes?.has(n.id)) state = 'done';
      if (opts.activeNodes?.has(n.id)) state = 'active';
      if (opts.updatedNodes?.has(n.id)) state = 'write';
      if (opts.rejectedNodes?.has(n.id)) state = 'rejected';
      return {
        ...n,
        label: n.label ?? n.id,
        value: fmtDistVal(d),
        meta: p ? `←${p}` : null,
        state,
      };
    }),
    edges: g.edges.map((e) => {
      let state: GraphEdge['state'] = 'default';
      if (opts.treeEdgeIds?.has(e.id)) state = 'done';
      if (e.id === opts.activeEdgeId) state = opts.activeEdgeState ?? 'read';
      return {
        id: e.id,
        from: e.from,
        to: e.to,
        weight: e.weight,
        state,
      };
    }),
  };
}

function buildDijkstraCompareVariant(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const g = getDiamondOrCustomGraph(raw);
  const truth = computeGroundTruthSP(g.nodeIds, g.edges, g.start);
  const hasNeg = g.edges.some((e) => e.weight < 0);
  const negEdge = g.edges.find((e) => e.weight < 0);
  const banner = hasNeg && negEdge
    ? {
        tone: 'warning' as const,
        title: `负权边：${negEdge.from}→${negEdge.to} = ${negEdge.weight}`,
        text: 'Dijkstra 假设边权非负，顶点一旦确定就永不回头更新，遇到负权边可能得出错误最短距离。',
      }
    : {
        tone: 'info' as const,
        title: '非负权场景',
        text: '所有边权 ≥ 0，Dijkstra 每次弹出的最近未确定顶点都已是全局最优，可安全锁定。',
      };

  const dist: Record<string, number> = {};
  const prev: Record<string, string | null> = {};
  for (const id of g.nodeIds) {
    dist[id] = Infinity;
    prev[id] = null;
  }
  dist[g.start] = 0;
  const initialGraphStruct = makeRichGraphStruct(g, dist, prev, { label: '有向加权图' });
  const settled = new Set<string>();
  const pq: string[] = [g.start];
  const steps: StepSpec[] = [];

  const getScanItems = (activeId: string | null, statusMap: Record<string, 'active' | 'updated' | 'skipped' | 'rejected' | 'done'>) =>
    g.edges.map((e, i) => ({
      id: e.id,
      label: `${i + 1}. ${e.from}→${e.to} (${e.weight})`,
      state: statusMap[e.id] ?? (e.id === activeId ? 'active' : 'pending'),
    }));

  while (pq.length > 0) {
    pq.sort((a, b) => dist[a] - dist[b] || a.localeCompare(b));
    const u = pq.shift()!;
    if (settled.has(u)) continue;
    settled.add(u);
    const outEdges = g.edges.filter((e) => e.from === u);

    steps.push({
      badgeLabel: 'Dijkstra',
      banner,
      title: `确定顶点 ${u}（dist[${u}] = ${fmtDistVal(dist[u])}）`,
      detail: `从当前未确定顶点中选出暂定距离最小的 ${u}，永久锁定为「已确定」，随后检查其 ${outEdges.length} 条出边。`,
      scanTitle: '已确定顶点',
      scanSubtitle: Array.from(settled).join(' → '),
      scanItems: outEdges.map((e, i) => ({
        id: e.id,
        label: `${i + 1}. ${e.from}→${e.to} (${e.weight})`,
        state: 'pending',
      })),
      structures: [
        makeRichGraphStruct(g, dist, prev, {
          settledNodes: new Set(settled),
          activeNodes: new Set([u]),
        }),
      ],
    });

    outEdges.forEach((e, eIdx) => {
      const oldV = dist[e.to];
      const cand = dist[u] + e.weight;
      const alreadySettled = settled.has(e.to);
      const isBetter = cand < oldV;
      const statusMap: Record<string, 'active' | 'updated' | 'skipped' | 'rejected' | 'done'> = {};

      if (alreadySettled && isBetter) {
        statusMap[e.id] = 'rejected';
        steps.push({
          badgeLabel: 'Dijkstra',
          banner,
          title: `发现更短路径，但 ${e.to} 已被锁定（拒绝更新）`,
          detail: `经过 ${u}→${e.to} 得到候选值 ${dist[u]} + (${e.weight}) = ${cand}，严格小于当前 dist[${e.to}] = ${fmtDistVal(oldV)}！但由于 Dijkstra 认为「已确定」顶点不会再被改善，这次更新被直接拒绝。`,
          comparison: {
            candidateLabel: `候选值 dist[${u}] + w(${u},${e.to})`,
            candidateValue: `${dist[u]} + (${e.weight}) = ${cand}`,
            incumbentLabel: `已锁定 dist[${e.to}]`,
            incumbentValue: fmtDistVal(oldV),
            outcome: 'reject',
            outcomeText: '更新被拒绝',
            note: `因 ${e.to} 已确定，Dijkstra 跳过此次松弛`,
          },
          scanTitle: `${u} 的出边检查`,
          scanItems: outEdges.map((oe, oi) => ({
            id: oe.id,
            label: `${oi + 1}. ${oe.from}→${oe.to} (${oe.weight})`,
            state: oi === eIdx ? 'rejected' : oi < eIdx ? 'skipped' : 'pending',
          })),
          structures: [
            makeRichGraphStruct(g, dist, prev, {
              settledNodes: new Set(settled),
              activeNodes: new Set([u]),
              rejectedNodes: new Set([e.to]),
              activeEdgeId: e.id,
              activeEdgeState: 'rejected',
            }),
          ],
        });
      } else if (isBetter && !alreadySettled) {
        dist[e.to] = cand;
        prev[e.to] = u;
        if (!pq.includes(e.to)) pq.push(e.to);
        statusMap[e.id] = 'updated';
        steps.push({
          badgeLabel: 'Dijkstra',
          banner,
          title: `松弛 ${e.from}→${e.to}：更新 dist[${e.to}] = ${cand}`,
          detail: `候选值 ${cand} 优于当前暂定值 ${fmtDistVal(oldV)}，更新 ${e.to} 的暂定距离并记录前驱 ←${u}。`,
          comparison: {
            candidateLabel: `候选值 dist[${u}] + w(${u},${e.to})`,
            candidateValue: `${dist[u]} + (${e.weight}) = ${cand}`,
            incumbentLabel: `原暂定值 dist[${e.to}]`,
            incumbentValue: fmtDistVal(oldV),
            outcome: 'update',
            outcomeText: '候选更优 · 更新',
          },
          scanTitle: `${u} 的出边检查`,
          scanItems: outEdges.map((oe, oi) => ({
            id: oe.id,
            label: `${oi + 1}. ${oe.from}→${oe.to} (${oe.weight})`,
            state: oi === eIdx ? 'updated' : oi < eIdx ? 'skipped' : 'pending',
          })),
          structures: [
            makeRichGraphStruct(g, dist, prev, {
              settledNodes: new Set(settled),
              activeNodes: new Set([u]),
              updatedNodes: new Set([e.to]),
              activeEdgeId: e.id,
              activeEdgeState: 'write',
            }),
          ],
        });
      } else {
        steps.push({
          badgeLabel: 'Dijkstra',
          banner,
          title: `检查 ${e.from}→${e.to}：不更新`,
          detail: `候选值 ${cand} ≥ 当前 dist[${e.to}] = ${fmtDistVal(oldV)}，保持原暂定值不变。`,
          comparison: {
            candidateLabel: `候选值 dist[${u}] + w(${u},${e.to})`,
            candidateValue: `${dist[u]} + (${e.weight}) = ${cand}`,
            incumbentLabel: `当前暂定值 dist[${e.to}]`,
            incumbentValue: fmtDistVal(oldV),
            outcome: 'skip',
            outcomeText: '未更优 · 不更新',
          },
          scanTitle: `${u} 的出边检查`,
          scanItems: outEdges.map((oe, oi) => ({
            id: oe.id,
            label: `${oi + 1}. ${oe.from}→${oe.to} (${oe.weight})`,
            state: oi === eIdx ? 'active' : oi < eIdx ? 'skipped' : 'pending',
          })),
          structures: [
            makeRichGraphStruct(g, dist, prev, {
              settledNodes: new Set(settled),
              activeNodes: new Set([u]),
              activeEdgeId: e.id,
              activeEdgeState: 'default',
            }),
          ],
        });
      }
    });
  }

  const mismatch = g.nodeIds.some((id) => dist[id] !== truth.dist[id]);
  const rejectedOnEnd = hasNeg && mismatch
    ? new Set(g.nodeIds.filter((id) => dist[id] !== truth.dist[id]))
    : new Set<string>();
  const rejectedEdge = hasNeg && mismatch && negEdge ? negEdge.id : null;

  steps.push({
    badgeLabel: 'Dijkstra',
    banner,
    title: '算法结束',
    detail: mismatch
      ? `Dijkstra 提前锁定了顶点，导致最终距离与真正最短距离不一致。`
      : `所有顶点均已确定：${fmtDistSummary(g.nodeIds, dist)}。`,
    scanTitle: '已处理边序列',
    scanItems: getScanItems(null, rejectedEdge ? { [rejectedEdge]: 'rejected' } : {}),
    verdict: mismatch
      ? {
          status: 'mismatch',
          title: '结果与真正最短距离不一致（负权边陷阱）',
          computedLabel: '本算法给出的距离',
          computed: fmtDistSummary(g.nodeIds, dist),
          expectedLabel: '真正的最短距离',
          expected: fmtDistSummary(g.nodeIds, truth.dist),
          note: 'Dijkstra 不能保证处理含负权边的图。',
        }
      : {
          status: 'ok',
          title: '结果与真正的最短距离一致',
          computedLabel: '本算法给出的距离',
          computed: fmtDistSummary(g.nodeIds, dist),
          expectedLabel: '真正的最短距离',
          expected: fmtDistSummary(g.nodeIds, truth.dist),
        },
    structures: [
      makeRichGraphStruct(g, dist, prev, {
        settledNodes: new Set(settled),
        rejectedNodes: rejectedOnEnd,
        activeEdgeId: rejectedEdge,
        activeEdgeState: rejectedEdge ? 'rejected' : undefined,
      }),
    ],
  });

  return {
    title: raw.title || 'Dijkstra 最短路可视化',
    legendNote: SP_LEGEND_NOTE,
    initial: {
      badgeLabel: 'Dijkstra',
      banner,
      title: '初始化',
      detail: `将起点 ${g.start} 的距离设为 0，其余顶点设为 ∞。点击「下一步」开始贪心选取距离最小的顶点。`,
      scanTitle: '待处理顶点',
      scanItems: g.nodeIds.map((id) => ({
        id,
        label: id === g.start ? `${id} (0)` : `${id} (∞)`,
        state: id === g.start ? 'active' : 'pending',
      })),
      structures: [initialGraphStruct],
    },
    steps,
    legend: SP_LEGEND,
  };
}

function buildDagShortestPath(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const g = getDiamondOrCustomGraph(raw);
  const topo = computeTopoOrder(g.nodeIds, g.edges);
  const truth = computeGroundTruthSP(g.nodeIds, g.edges, g.start);
  const hasNeg = g.edges.some((e) => e.weight < 0);
  const negEdge = g.edges.find((e) => e.weight < 0);

  const banner = hasNeg && negEdge
    ? {
        tone: 'warning' as const,
        title: `负权边：${negEdge.from}→${negEdge.to} = ${negEdge.weight}`,
        text: 'DAG 最短路按拓扑序松弛：只要没有环，负权边也可以一次扫描精确求解！',
      }
    : {
        tone: 'info' as const,
        title: '有向无环图（DAG）',
        text: '按拓扑序扫描每个顶点，处理某顶点时它的所有入边都已经松弛完毕，无需优先队列。',
      };

  const dist: Record<string, number> = {};
  const prev: Record<string, string | null> = {};
  for (const id of g.nodeIds) {
    dist[id] = Infinity;
    prev[id] = null;
  }
  dist[g.start] = 0;

  if (!topo) {
    return {
      title: raw.title || 'DAG 最短路',
      legendNote: SP_LEGEND_NOTE,
      initial: {
        badgeLabel: 'DAG 最短路',
        banner: {
          tone: 'error',
          title: '检测到有向环',
          text: '当前图不是 DAG，无法生成拓扑排序，请改用 Bellman-Ford。',
        },
        title: '无法执行拓扑松弛',
        detail: '拓扑排序仅适用于有向无环图（DAG）。',
        structures: [makeRichGraphStruct(g, dist, prev, {})],
      },
      steps: [],
      legend: SP_LEGEND,
    };
  }

  const settled = new Set<string>();
  const initialDagStruct = makeRichGraphStruct(g, dist, prev, { label: '有向无环图（DAG）' });
  const steps: StepSpec[] = [];

  const topoItems = (curIdx: number) =>
    topo.map((id, i) => ({
      id,
      label: `${i + 1}. ${id}`,
      state: (i < curIdx ? 'done' : i === curIdx ? 'active' : 'pending') as
        | 'done'
        | 'active'
        | 'pending',
    }));

  topo.forEach((u, tIdx) => {
    const outEdges = g.edges.filter((e) => e.from === u);
    steps.push({
      badgeLabel: 'DAG 最短路',
      banner,
      title: `拓扑序第 ${tIdx + 1} 个顶点：${u}`,
      detail: Number.isFinite(dist[u])
        ? `顶点 ${u} 的所有前驱均已处理完毕，dist[${u}] = ${dist[u]} 已是最终值。接下来松弛其 ${outEdges.length} 条出边。`
        : `顶点 ${u} 不可从起点 ${g.start} 到达（dist = ∞），跳过其出边。`,
      scanTitle: '拓扑排序顺序',
      scanSubtitle: topo.join(' → '),
      scanItems: topoItems(tIdx),
      structures: [
        makeRichGraphStruct(g, dist, prev, {
          settledNodes: new Set(settled),
          activeNodes: new Set([u]),
        }),
      ],
    });

    if (Number.isFinite(dist[u])) {
      for (const e of outEdges) {
        const oldV = dist[e.to];
        const cand = dist[u] + e.weight;
        const better = cand < oldV;
        if (better) {
          dist[e.to] = cand;
          prev[e.to] = u;
        }
        steps.push({
          badgeLabel: 'DAG 最短路',
          banner,
          title: better
            ? `松弛 ${e.from}→${e.to}：更新 dist[${e.to}] = ${cand}`
            : `检查 ${e.from}→${e.to}：不更新`,
          detail: better
            ? `候选值 ${cand} < 原暂定值 ${fmtDistVal(oldV)}，更新 ${e.to} 的距离与前驱 ←${u}。`
            : `候选值 ${cand} ≥ 当前 dist[${e.to}] = ${fmtDistVal(oldV)}，保持不变。`,
          comparison: {
            candidateLabel: `候选值 dist[${u}] + w(${u},${e.to})`,
            candidateValue: `${dist[u]} + (${e.weight}) = ${cand}`,
            incumbentLabel: `当前暂定值 dist[${e.to}]`,
            incumbentValue: fmtDistVal(oldV),
            outcome: better ? 'update' : 'skip',
            outcomeText: better ? '候选更优 · 更新' : '未更优 · 不更新',
          },
          scanTitle: '拓扑排序顺序',
          scanSubtitle: topo.join(' → '),
          scanItems: topoItems(tIdx),
          structures: [
            makeRichGraphStruct(g, dist, prev, {
              settledNodes: new Set(settled),
              activeNodes: new Set([u]),
              updatedNodes: better ? new Set([e.to]) : undefined,
              activeEdgeId: e.id,
              activeEdgeState: better ? 'write' : 'default',
            }),
          ],
        });
      }
    }
    settled.add(u);
  });

  steps.push({
    badgeLabel: 'DAG 最短路',
    banner,
    title: '算法结束',
    detail: `按拓扑序 ${topo.join(' → ')} 单趟松弛完成！结果：${fmtDistSummary(g.nodeIds, dist)}。`,
    scanTitle: '拓扑排序顺序',
    scanSubtitle: '已全部处理完毕',
    scanItems: topoItems(topo.length),
    verdict: {
      status: 'ok',
      title: '结果与真正的最短距离一致',
      computedLabel: '本算法给出的距离',
      computed: fmtDistSummary(g.nodeIds, dist),
      expectedLabel: '真正的最短距离',
      expected: fmtDistSummary(g.nodeIds, truth.dist),
    },
    structures: [makeRichGraphStruct(g, dist, prev, { settledNodes: new Set(settled) })],
  });

  return {
    title: raw.title || 'DAG 最短路（拓扑序单趟松弛）',
    legendNote: SP_LEGEND_NOTE,
    initial: {
      badgeLabel: 'DAG 最短路',
      banner,
      title: '初始化与拓扑排序',
      detail: `先求得拓扑序 ${topo.join(' → ')}（确保每条边 u→v 都有 u 排在 v 前面），再将 dist[${g.start}] 设为 0。`,
      scanTitle: '拓扑排序顺序',
      scanItems: topoItems(-1),
      structures: [initialDagStruct],
    },
    steps,
    legend: SP_LEGEND,
  };
}

function buildBellmanFord(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const g = getDiamondOrCustomGraph(raw);
  const truth = computeGroundTruthSP(g.nodeIds, g.edges, g.start);
  const hasNeg = g.edges.some((e) => e.weight < 0);
  const negEdge = g.edges.find((e) => e.weight < 0);
  const banner = hasNeg && negEdge
    ? {
        tone: 'warning' as const,
        title: `负权边：${negEdge.from}→${negEdge.to} = ${negEdge.weight}`,
        text: '本标签页的算法可以正确处理负权边（只要图中没有负权环）。',
      }
    : {
        tone: 'info' as const,
        title: '通用单源最短路（Bellman-Ford）',
        text: '对所有边重复扫描 V−1 轮，第 V 轮额外检查是否还能松弛以检测负权环。',
      };

  const dist: Record<string, number> = {};
  const prev: Record<string, string | null> = {};
  for (const id of g.nodeIds) {
    dist[id] = Infinity;
    prev[id] = null;
  }
  dist[g.start] = 0;
  const initialBfStruct = makeRichGraphStruct(g, dist, prev, { label: '有向加权图' });

  const edgeLabels = g.edges.map((e, i) => `${i + 1}. ${e.from}→${e.to} (${e.weight})`);
  const scanNote =
    '边按这个固定顺序扫描，原地更新：一旦某条边更新了 dist，同一轮里排在后面的边立刻能看到新值。';
  const V = g.nodeIds.length;
  const steps: StepSpec[] = [];

  for (let round = 1; round <= V - 1; round += 1) {
    g.edges.forEach((e, eIdx) => {
      const canRelax = Number.isFinite(dist[e.from]);
      const oldV = dist[e.to];
      const cand = canRelax ? dist[e.from] + e.weight : Infinity;
      const updated = canRelax && cand < oldV;
      if (updated) {
        dist[e.to] = cand;
        prev[e.to] = e.from;
      }

      steps.push({
        badgeLabel: 'Bellman-Ford',
        banner,
        title: `第 ${round}/${V - 1} 轮 · 扫描 ${e.from}→${e.to}（${e.weight}）`,
        detail: !canRelax
          ? `起点侧 dist[${e.from}] 仍为 ∞，无法松弛到达 ${e.to}。`
          : updated
          ? `候选值 ${dist[e.from]} + (${e.weight}) = ${cand} < 原暂定值 ${fmtDistVal(oldV)}，原地更新 dist[${e.to}] = ${cand}（←${e.from}）。`
          : `候选值 ${cand} ≥ 当前 dist[${e.to}] = ${fmtDistVal(oldV)}，不更新。`,
        comparison: canRelax
          ? {
              candidateLabel: `候选值 dist[${e.from}] + w(${e.from},${e.to})`,
              candidateValue: `${dist[e.from]} + (${e.weight}) = ${cand}`,
              incumbentLabel: `当前暂定值 dist[${e.to}]`,
              incumbentValue: fmtDistVal(oldV),
              outcome: updated ? 'update' : 'skip',
              outcomeText: updated ? '候选更优 · 更新' : '未更优 · 不更新',
            }
          : undefined,
        scanTitle: '扫描轮次',
        scanSubtitle: `第 ${round} / ${V - 1} 轮`,
        scanNote,
        scanItems: edgeLabels.map((lbl, i) => ({
          id: g.edges[i].id,
          label: lbl,
          state: i === eIdx ? (updated ? 'updated' : 'active') : i < eIdx ? 'done' : 'pending',
        })),
        structures: [
          makeRichGraphStruct(g, dist, prev, {
            activeNodes: new Set([e.from]),
            updatedNodes: updated ? new Set([e.to]) : undefined,
            activeEdgeId: e.id,
            activeEdgeState: updated ? 'write' : 'default',
          }),
        ],
      });
    });
  }

  // Round V: Negative-cycle detection
  let negCycleEdge: { id: string; from: string; to: string; weight: number } | null = null;
  for (const e of g.edges) {
    if (Number.isFinite(dist[e.from]) && dist[e.from] + e.weight < dist[e.to]) {
      negCycleEdge = e;
      break;
    }
  }

  steps.push({
    badgeLabel: 'Bellman-Ford',
    banner,
    title: negCycleEdge ? '检测到负权环！' : '算法结束',
    detail: negCycleEdge
      ? `第 ${V} 轮检查时边 ${negCycleEdge.from}→${negCycleEdge.to} 仍可继续松弛，说明图中存在从起点可达的负权环，最短距离无下界！`
      : `完成 V−1 = ${V - 1} 轮后，第 ${V} 轮检查没有发现可松弛的边：不存在负权环。结果：${fmtDistSummary(g.nodeIds, dist)}。\n\n本步没有需要检查的边。`,
    scanTitle: '扫描轮次',
    scanSubtitle: negCycleEdge ? '发现负权环' : '扫描已完成',
    scanNote,
    scanItems: edgeLabels.map((lbl, i) => ({
      id: g.edges[i].id,
      label: lbl,
      state: negCycleEdge && g.edges[i].id === negCycleEdge.id ? 'rejected' : 'pending',
    })),
    verdict: negCycleEdge
      ? {
          status: 'cycle',
          title: '检测到负权环（最短路径不存在）',
          computedLabel: '触发边',
          computed: `${negCycleEdge.from}→${negCycleEdge.to} (${negCycleEdge.weight})`,
        }
      : {
          status: 'ok',
          title: '结果与真正的最短距离一致',
          computedLabel: '本算法给出的距离',
          computed: fmtDistSummary(g.nodeIds, dist),
          expectedLabel: '真正的最短距离',
          expected: fmtDistSummary(g.nodeIds, truth.dist),
        },
    structures: [
      makeRichGraphStruct(g, dist, prev, {
        activeEdgeId: negCycleEdge?.id ?? null,
        activeEdgeState: negCycleEdge ? 'rejected' : undefined,
        rejectedNodes: negCycleEdge ? new Set([negCycleEdge.to]) : undefined,
      }),
    ],
  });

  return {
    title: raw.title || 'Bellman-Ford 最短路（V−1 轮松弛 + 负环检测）',
    legendNote: SP_LEGEND_NOTE,
    initial: {
      badgeLabel: 'Bellman-Ford',
      banner,
      title: '初始化',
      detail: `将 dist[${g.start}] = 0，其余顶点设为 ∞。接下来按固定边序执行 V−1 = ${V - 1} 轮全边松弛。`,
      scanTitle: '扫描轮次',
      scanSubtitle: '尚未开始',
      scanNote,
      scanItems: edgeLabels.map((lbl, i) => ({
        id: g.edges[i].id,
        label: lbl,
        state: 'pending',
      })),
      structures: [initialBfStruct],
    },
    steps,
    legend: SP_LEGEND,
  };
}

function buildShortestPathCompare(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const nonnegW = raw.altEdge?.nonnegWeight ?? 1;
  const negW = raw.altEdge?.negWeight ?? -4;
  const basePass: RawAlgoVizSpec = {};
  if (raw.nodes) basePass.nodes = raw.nodes;
  if (raw.edges) basePass.edges = raw.edges;
  if (raw.start) basePass.start = raw.start;
  return {
    title: raw.title || '最短路：Dijkstra、DAG 与 Bellman-Ford',
    legendNote: SP_LEGEND_NOTE,
    defaultTab: raw.defaultTab || 'bellman_ford',
    defaultScenario: raw.defaultScenario || 'neg',
    scenarios: [
      {
        id: 'nonneg',
        label: `非负权: ${nonnegW}`,
        overrides: {
          altEdge: { from: 'b', to: 'a', nonnegWeight: nonnegW, negWeight: nonnegW },
        },
      },
      {
        id: 'neg',
        label: `有负边: ${negW}`,
        overrides: {
          altEdge: { from: 'b', to: 'a', nonnegWeight: nonnegW, negWeight: negW },
        },
      },
    ],
    tabs: [
      {
        id: 'dijkstra',
        label: 'Dijkstra',
        spec: { ...basePass, preset: 'dijkstra_sp' },
      },
      {
        id: 'dag',
        label: 'DAG 最短路',
        spec: { ...basePass, preset: 'dag_shortest_path' },
      },
      {
        id: 'bellman_ford',
        label: 'Bellman-Ford',
        spec: { ...basePass, preset: 'bellman_ford' },
      },
    ],
  };
}

function buildTopologicalSort(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const g: ParsedGraphInput =
    Array.isArray(raw.edges) && raw.edges.length > 0
      ? parseGraphInput(raw, true)
      : {
          nodeIds: ['A', 'B', 'C', 'D', 'E', 'F'],
          nodes: [
            { id: 'A' },
            { id: 'B' },
            { id: 'C' },
            { id: 'D' },
            { id: 'E' },
            { id: 'F' },
          ],
          edges: [
            { id: 'A-C', from: 'A', to: 'C', weight: 1 },
            { id: 'B-C', from: 'B', to: 'C', weight: 1 },
            { id: 'B-D', from: 'B', to: 'D', weight: 1 },
            { id: 'C-E', from: 'C', to: 'E', weight: 1 },
            { id: 'D-F', from: 'D', to: 'F', weight: 1 },
            { id: 'E-F', from: 'E', to: 'F', weight: 1 },
          ],
          directed: true,
          start: 'A',
        };

  const indeg: Record<string, number> = {};
  for (const id of g.nodeIds) indeg[id] = 0;
  for (const e of g.edges) indeg[e.to] = (indeg[e.to] ?? 0) + 1;

  const queue = g.nodeIds.filter((id) => indeg[id] === 0);
  const done = new Set<string>();
  const order: string[] = [];
  const steps: StepSpec[] = [];

  const makeStructs = (activeU: string | null, activeEdge: string | null, zeroed: string | null): VizStructure[] => [
    {
      kind: 'graph',
      id: 'dag',
      label: 'DAG 分层依赖图（圆内：顶点 / 当前入度）',
      directed: true,
      nodes: g.nodes.map((n) => ({
        ...n,
        value: `in=${indeg[n.id]}`,
        state:
          n.id === zeroed
            ? 'write'
            : n.id === activeU
            ? 'active'
            : done.has(n.id)
            ? 'done'
            : indeg[n.id] === 0
            ? 'read'
            : 'empty',
      })),
      edges: g.edges.map((e) => ({
        ...e,
        weight: undefined,
        state: e.id === activeEdge ? 'write' : done.has(e.from) ? 'done' : 'default',
      })),
    },
    {
      kind: 'queue',
      id: 'q',
      label: '零入度队列 queue',
      items: queue.map((id, i) => ({ value: id, state: i === 0 ? 'active' : 'read' })),
    },
    {
      kind: 'array',
      id: 'order',
      label: '拓扑输出 order[]',
      showIndexRow: false,
      cells: g.nodeIds.map((_, i) => ({
        value: order[i] ?? null,
        state: order[i] ? (i === order.length - 1 ? 'write' : 'done') : 'empty',
      })),
    },
  ];

  while (queue.length > 0) {
    const u = queue.shift()!;
    done.add(u);
    order.push(u);
    steps.push({
      badgeLabel: 'Kahn 拓扑排序',
      title: `出队零入度顶点 ${u}`,
      detail: `将 ${u} 加入拓扑序末尾（第 ${order.length} 个），并移除其所有出边（令后继入度减 1）。`,
      scanTitle: '当前拓扑序',
      scanItems: order.map((id, i) => ({ id, label: `${i + 1}. ${id}`, state: i === order.length - 1 ? 'updated' : 'done' })),
      structures: makeStructs(u, null, null),
    });

    for (const e of g.edges.filter((ed) => ed.from === u)) {
      indeg[e.to] -= 1;
      const becameZero = indeg[e.to] === 0;
      if (becameZero) queue.push(e.to);
      steps.push({
        badgeLabel: 'Kahn 拓扑排序',
        title: `删除依赖 ${e.from}→${e.to}（in[${e.to}] = ${indeg[e.to]}）`,
        detail: becameZero
          ? `${e.to} 的前置依赖已全部清零（入度变为 0），立即入队！`
          : `${e.to} 仍剩 ${indeg[e.to]} 条入边，继续等待。`,
        structures: makeStructs(u, e.id, becameZero ? e.to : null),
      });
    }
  }

  return {
    title: raw.title || '拓扑排序（Kahn 算法）：分层 DAG + 入度队列同步',
    subtitle: `初始零入度顶点入队 → 逐个出队并削减后继入度 → 检测是否存在环`,
    initial: {
      badgeLabel: 'Kahn 拓扑排序',
      title: '统计入度并初始化零入度队列',
      detail: `初始入度为 0 的顶点：${queue.join(', ') || '无（存在环！）'}。`,
      structures: makeStructs(null, null, null),
    },
    steps,
    legend: [
      { state: 'read', shape: 'circle', label: '入度为 0（可出队）' },
      { state: 'active', shape: 'circle', label: '当前出队顶点' },
      { state: 'write', shape: 'circle', label: '刚清零入队' },
      { state: 'done', shape: 'circle', label: '已输出到拓扑序' },
    ],
  };
}

function buildFloydWarshall(raw: RawAlgoVizSpec): RawAlgoVizSpec {
  const g: ParsedGraphInput =
    Array.isArray(raw.edges) && raw.edges.length > 0
      ? parseGraphInput(raw, true)
      : {
          nodeIds: ['0', '1', '2', '3'],
          nodes: [
            { id: '0', x: 100, y: 70 },
            { id: '1', x: 340, y: 70 },
            { id: '2', x: 340, y: 210 },
            { id: '3', x: 100, y: 210 },
          ],
          edges: [
            { id: '0-1', from: '0', to: '1', weight: 3 },
            { id: '0-3', from: '0', to: '3', weight: 7 },
            { id: '1-0', from: '1', to: '0', weight: 8 },
            { id: '1-2', from: '1', to: '2', weight: 2 },
            { id: '2-0', from: '2', to: '0', weight: 5 },
            { id: '2-3', from: '2', to: '3', weight: 1 },
            { id: '3-0', from: '3', to: '0', weight: 2 },
          ],
          directed: true,
          start: '0',
        };

  const n = g.nodeIds.length;
  const idxMap = new Map<string, number>();
  g.nodeIds.forEach((id, i) => idxMap.set(id, i));
  const d: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity))
  );
  for (const e of g.edges) {
    const u = idxMap.get(e.from);
    const v = idxMap.get(e.to);
    if (u !== undefined && v !== undefined) d[u][v] = Math.min(d[u][v], e.weight);
  }

  const makeStructs = (k: number, changed: [number, number][] = []): VizStructure[] => {
    const changedSet = new Set(changed.map(([r, c]) => `${r},${c}`));
    return [
      {
        kind: 'graph',
        id: 'fg',
        label: '有向加权图',
        directed: true,
        nodes: g.nodes.map((nd, i) => ({
          ...nd,
          state: i === k ? 'active' : 'default',
          pointer: i === k ? 'k' : null,
        })),
        edges: g.edges.map((e) => ({
          ...e,
          state: k >= 0 && (e.from === g.nodeIds[k] || e.to === g.nodeIds[k]) ? 'read' : 'default',
        })),
      },
      {
        kind: 'matrix',
        id: 'dist',
        label: '全源最短距离矩阵 dist[i][j]',
        rowHeaders: g.nodeIds,
        colHeaders: g.nodeIds,
        highlightRow: k >= 0 ? k : null,
        highlightCol: k >= 0 ? k : null,
        rows: d.map((row, i) =>
          row.map((val, j) => ({
            value: fmtDistVal(val),
            state: changedSet.has(`${i},${j}`)
              ? 'write'
              : i === k || j === k
              ? 'read'
              : val === 0 && i === j
              ? 'done'
              : Number.isFinite(val)
              ? 'default'
              : 'empty',
          }))
        ),
      },
    ];
  };

  const steps: StepSpec[] = [];
  for (let k = 0; k < n; k += 1) {
    const changed: [number, number][] = [];
    const logs: string[] = [];
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        if (Number.isFinite(d[i][k]) && Number.isFinite(d[k][j]) && d[i][k] + d[k][j] < d[i][j]) {
          const old = d[i][j];
          d[i][j] = d[i][k] + d[k][j];
          changed.push([i, j]);
          logs.push(`dist[${g.nodeIds[i]}][${g.nodeIds[j]}]: ${fmtDistVal(old)}→${d[i][j]}`);
        }
      }
    }
    steps.push({
      badgeLabel: `Floyd · k=${g.nodeIds[k]}`,
      title: `允许经由中转点 k = ${g.nodeIds[k]}`,
      detail:
        changed.length > 0
          ? `通过 k = ${g.nodeIds[k]} 缩短了 ${changed.length} 对顶点距离：${logs.slice(0, 6).join('，')}${logs.length > 6 ? '…' : ''}。`
          : `经由 k = ${g.nodeIds[k]} 没有缩短任何顶点对的距离。`,
      scanTitle: '中转点进度',
      scanItems: g.nodeIds.map((id, i) => ({
        id,
        label: `k=${id}`,
        state: i < k ? 'done' : i === k ? 'active' : 'pending',
      })),
      structures: makeStructs(k, changed),
    });
  }

  return {
    title: raw.title || 'Floyd-Warshall 全源最短路：图与距离矩阵同步',
    subtitle: '三重循环逐个释放中转点 k ∈ V：dist[i][j] = min(dist[i][j], dist[i][k] + dist[k][j])',
    initial: {
      badgeLabel: 'Floyd-Warshall',
      title: '初始化直接边矩阵',
      detail: '对角线为 0，有直接边填权值，无直接边填 ∞。',
      structures: makeStructs(-1),
    },
    steps,
    legend: [
      { state: 'active', shape: 'circle', label: '当前中转点 k' },
      { state: 'read', label: '第 k 行/列参考值' },
      { state: 'write', label: '本轮被缩短的距离' },
      { state: 'done', label: '对角线 dist[i][i] = 0' },
    ],
  };
}

export function expandPreset(raw: RawAlgoVizSpec): RawAlgoVizSpec | null {
  if (!raw.preset) return null;
  const key = normalizePresetKey(raw.preset);
  switch (key) {
    case 'shortest_path_compare':
    case 'shortest_paths':
    case 'dijkstra_vs_bellman_ford':
    case '最短路对比':
      return buildShortestPathCompare(raw);
    case 'dijkstra_sp':
      return buildDijkstraCompareVariant(raw);
    case 'bellman_ford':
    case 'bf':
    case '贝尔曼福特':
      return buildBellmanFord(raw);
    case 'dag_shortest_path':
    case 'dag_sp':
    case 'dag最短路':
      return buildDagShortestPath(raw);
    case 'topological_sort':
    case 'topo_sort':
    case 'kahn':
    case '拓扑排序':
      return buildTopologicalSort(raw);
    case 'floyd_warshall':
    case 'floyd':
    case '全源最短路':
      return buildFloydWarshall(raw);
    case 'key_indexed_counting':
    case 'counting_sort':
    case '键索引计数':
      return buildKeyIndexedCounting(raw);
    case 'lsd_radix_sort':
    case 'lsd':
    case 'radix_sort':
    case '基数排序':
    case '低位优先':
      return buildLsdRadixSort(raw);
    case 'insertion_sort':
    case 'insertion':
    case '插入排序':
      return buildInsertionSort(raw);
    case 'selection_sort':
    case 'selection':
    case '选择排序':
      return buildSelectionSort(raw);
    case 'shell_sort':
    case 'shell':
    case '希尔排序':
      return buildShellSort(raw);
    case 'merge_sort':
    case 'mergesort':
    case '归并排序':
      return buildMergeSort(raw);
    case 'quick_sort':
    case 'quicksort':
    case '快速排序':
      return buildQuickSort(raw);
    case 'heap_sort':
    case 'heapsort':
    case '堆排序':
      return buildHeapSort(raw);
    case 'union_find':
    case 'uf':
    case 'disjoint_set':
    case '并查集':
      return buildUnionFind(raw);
    case 'bst':
    case 'binary_search_tree':
    case '二叉查找树':
      return buildBst(raw);
    case 'dijkstra':
    case 'shortest_path':
    case '最短路径':
      return buildDijkstra(raw);
    case 'bfs':
    case 'breadth_first_search':
    case '广度优先':
      return buildBfsOrDfs(raw, 'bfs');
    case 'dfs':
    case 'depth_first_search':
    case '深度优先':
      return buildBfsOrDfs(raw, 'dfs');
    case 'kruskal':
    case 'mst':
    case '最小生成树':
      return buildKruskal(raw);
    case 'prim':
      return buildPrim(raw);
    default:
      return null;
  }
}

export const SUPPORTED_PRESETS = [
  'key_indexed_counting',
  'lsd_radix_sort',
  'insertion_sort',
  'selection_sort',
  'shell_sort',
  'merge_sort',
  'quick_sort',
  'heap_sort',
  'union_find',
  'bst',
  'dijkstra',
  'bfs',
  'dfs',
  'prim',
  'kruskal',
  'shortest_path_compare',
  'bellman_ford',
  'dag_shortest_path',
  'topological_sort',
  'floyd_warshall',
] as const;
