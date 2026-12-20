import yaml from 'js-yaml';

export type ThreadMode = 'chat' | 'teach' | 'practice';

export const CONFIDENCE_STOPS = [0, 30, 50, 70, 90, 100] as const;
export const DEFAULT_CONFIDENCE = 50;
export const CONFIDENCE_COLORS = [
  '#ef4444', // 0
  '#f97316', // 30
  '#eab308', // 50
  '#84cc16', // 70
  '#22c55e', // 90
  '#10b981', // 100
] as const;

export function nearestConfidenceStop(value: number): number {
  let best = 0;
  for (let i = 1; i < CONFIDENCE_STOPS.length; i += 1) {
    if (
      Math.abs(CONFIDENCE_STOPS[i] - value) < Math.abs(CONFIDENCE_STOPS[best] - value)
    ) {
      best = i;
    }
  }
  return CONFIDENCE_STOPS[best];
}

export function getConfidenceColor(value: number): string {
  const stop = nearestConfidenceStop(value);
  const idx = CONFIDENCE_STOPS.indexOf(stop as (typeof CONFIDENCE_STOPS)[number]);
  return CONFIDENCE_COLORS[idx >= 0 ? idx : 2];
}

/**
 * Deterministic 32-bit FNV-1a hash (used for stable option shuffling & block keys).
 */
export function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function hashSeedInt(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// 1. Interactive Question Contract (adapted from LearnHarness question-core.ts)
// ---------------------------------------------------------------------------

export type LearnQuestionKind = 'probe' | 'predict' | 'check' | 'recall' | 'ask';

export interface LearnOption {
  label: string;
  value: string;
  description?: string;
}

export interface ParsedLearnQuestion {
  kind: LearnQuestionKind;
  question: string;
  details?: string;
  options: LearnOption[];
  multiSelect: boolean;
  correctAnswers: string[];
  explanation?: string;
  committed?: string;
  nodeId?: string;
}

export interface PersistedQuestionAnswer {
  kind: LearnQuestionKind | 'problem';
  question_text?: string;
  node_id?: string;
  selected_values?: string[];
  selected_labels?: string[];
  other_text?: string;
  free_text?: string;
  dont_know?: boolean;
  dismissed?: boolean;
  confidence?: number | null;
  correct?: boolean | null;
  thinking?: string;
  concluded?: boolean;
  hints_used?: number;
  answered_at?: string;
}

export const QUESTION_KIND_LABELS: Record<
  LearnQuestionKind,
  { zh: string; en: string }
> = {
  probe: { zh: '摸底', en: 'PROBE' },
  predict: { zh: '预测', en: 'PREDICT' },
  check: { zh: '检验', en: 'CHECK' },
  recall: { zh: '回忆', en: 'RECALL' },
  ask: { zh: '提问', en: 'QUESTION' },
};

const DONT_KNOW_OPTION_RE = /^(?:i\s+don'?t\s+know|don'?t\s+know|我不确定|不知道|不清楚|跳过猜测|不会)$/i;

function normalizeQuestionKind(raw: unknown): LearnQuestionKind {
  const s = String(raw || 'check').trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (s === 'probe' || s === 'predict' || s === 'check' || s === 'recall' || s === 'ask') {
    return s;
  }
  if (s === 'quiz') return 'check';
  if (s === 'explain') return 'recall';
  return 'check';
}

function coerceOptions(rawOptions: unknown): LearnOption[] {
  let list: unknown = rawOptions;
  // Guard against models emitting options as a JSON-encoded string (from LearnHarness question-core)
  if (typeof list === 'string') {
    try {
      const parsed = JSON.parse(list);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];

  const out: LearnOption[] = [];
  const seenValues = new Set<string>();
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    let label = '';
    let value = '';
    let description: string | undefined;

    if (typeof item === 'string' || typeof item === 'number') {
      label = String(item).trim();
      value = label;
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      label = String(obj.label ?? obj.text ?? obj.value ?? '').trim();
      value = String(obj.value ?? label).trim() || label;
      if (typeof obj.description === 'string' && obj.description.trim()) {
        description = obj.description.trim();
      }
    }
    if (!label) continue;
    // Strip accidental model-authored "I don't know" — UI injects it deterministically
    if (DONT_KNOW_OPTION_RE.test(label) || DONT_KNOW_OPTION_RE.test(value)) continue;
    if (seenValues.has(value)) continue;
    seenValues.add(value);
    out.push({ label, value, description });
  }
  return out;
}

function coerceCorrectAnswers(raw: unknown, options: LearnOption[]): string[] {
  if (raw === undefined || raw === null) return [];
  let entries: string[] = [];
  if (Array.isArray(raw)) {
    entries = raw.map((x) => String(x).trim()).filter(Boolean);
  } else {
    const s = String(raw).trim();
    if (!s) return [];
    if (s.startsWith('[') && s.endsWith(']')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) {
          entries = parsed.map((x) => String(x).trim()).filter(Boolean);
        }
      } catch {
        entries = [s];
      }
    } else {
      entries = [s];
    }
  }

  const resolved: string[] = [];
  for (const entry of entries) {
    const byVal = options.find((o) => o.value === entry);
    if (byVal) {
      if (!resolved.includes(byVal.value)) resolved.push(byVal.value);
      continue;
    }
    const byLabel = options.find((o) => o.label === entry);
    if (byLabel) {
      if (!resolved.includes(byLabel.value)) resolved.push(byLabel.value);
      continue;
    }
    // Single letter fallback (e.g. "A" / "b")
    const byLetter = options.find(
      (o) => o.value.toLowerCase() === entry.toLowerCase()
    );
    if (byLetter) {
      if (!resolved.includes(byLetter.value)) resolved.push(byLetter.value);
    } else if (!resolved.includes(entry)) {
      resolved.push(entry);
    }
  }
  return resolved;
}

export function parseLearnQuestion(
  source: string
): { ok: true; data: ParsedLearnQuestion } | { ok: false; error: string } {
  const trimmed = source.trim();
  if (!trimmed) {
    return { ok: false, error: '题目块为空' };
  }
  let parsed: unknown;
  try {
    parsed = yaml.load(trimmed, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    return {
      ok: false,
      error: `YAML/JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'learn-question 顶层必须是对象' };
  }

  const obj = parsed as Record<string, unknown>;
  const question = String(obj.question ?? obj.prompt ?? '').trim();
  if (!question) {
    return { ok: false, error: '缺少 question 题干字段' };
  }

  const kind = normalizeQuestionKind(obj.kind ?? obj.type);
  const details =
    typeof obj.details === 'string' && obj.details.trim() ? obj.details.trim() : undefined;
  const options = coerceOptions(obj.options);
  const multiSelect = Boolean(obj.multiSelect ?? obj.multi_select ?? false);
  const rawCorrect = obj.correctAnswer ?? obj.correct_answer ?? obj.answer;
  const correctAnswers = coerceCorrectAnswers(rawCorrect, options);
  const explanation =
    typeof obj.explanation === 'string' && obj.explanation.trim()
      ? obj.explanation.trim()
      : undefined;
  const committed =
    typeof obj.committed === 'string' && obj.committed.trim()
      ? obj.committed.trim()
      : typeof obj.modelAnswer === 'string' && obj.modelAnswer.trim()
      ? obj.modelAnswer.trim()
      : undefined;
  const nodeId =
    typeof obj.nodeId === 'string' && obj.nodeId.trim()
      ? obj.nodeId.trim()
      : typeof obj.node_id === 'string' && obj.node_id.trim()
      ? obj.node_id.trim()
      : undefined;

  // Graded choice checks must match at least one real option
  const isChoiceGraded =
    (kind === 'check' || kind === 'predict' || kind === 'probe') && options.length > 0;
  if (isChoiceGraded) {
    const validKeys = new Set(options.map((o) => o.value));
    if (correctAnswers.length === 0) {
      return { ok: false, error: '选择题缺少有效的 correctAnswer 字段' };
    }
    for (const ans of correctAnswers) {
      if (!validKeys.has(ans)) {
        return {
          ok: false,
          error: `correctAnswer "${ans}" 与任何选项 value 不匹配`,
        };
      }
    }
  }

  // Strip reasoning description from graded quiz options (LearnHarness anti-leak law)
  const cleanOptions =
    kind === 'ask'
      ? options
      : options.map(({ label, value }) => ({ label, value }));

  return {
    ok: true,
    data: {
      kind,
      question,
      details,
      options: cleanOptions,
      multiSelect: multiSelect || (isChoiceGraded && correctAnswers.length > 1),
      correctAnswers,
      explanation,
      committed,
      nodeId,
    },
  };
}

/**
 * Exact LearnHarness reveal law:
 * Only teach-phase `check` cards arrive collapsed behind "检验理解".
 * `predict`, `probe`, `ask`, and `recall` arrive open.
 */
export function questionNeedsReveal(q: ParsedLearnQuestion): boolean {
  return q.kind === 'check';
}

export function isGradedChoiceQuestion(q: ParsedLearnQuestion): boolean {
  return (
    (q.kind === 'probe' || q.kind === 'predict' || q.kind === 'check') &&
    q.options.length > 0 &&
    q.correctAnswers.length > 0
  );
}

/**
 * Deterministic Fisher-Yates shuffle keyed by questionKey so option order never
 * jumps across re-renders and is not biased toward A/B.
 */
export function shuffleOptionsDeterministic<T>(options: T[], seed: string): T[] {
  const arr = [...options];
  const rand = mulberry32(hashSeedInt(seed));
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function optionLetterAt(index: number): string {
  if (index >= 0 && index < 26) {
    return String.fromCharCode(65 + index);
  }
  return String(index + 1);
}

export function gradeLearnQuestion(
  q: ParsedLearnQuestion,
  selection: {
    selectedValues: string[];
    dontKnow?: boolean;
    otherText?: string;
    freeText?: string;
    thinking?: string;
    confidence?: number | null;
    dismissed?: boolean;
  }
): PersistedQuestionAnswer {
  const now = new Date().toISOString();
  const thinking = (selection.thinking ?? '').trim();
  const freeText = (selection.freeText ?? '').trim();
  const otherText = (selection.otherText ?? '').trim();
  const dontKnow = Boolean(selection.dontKnow);
  const dismissed = Boolean(selection.dismissed);

  if (dismissed) {
    return {
      kind: q.kind,
      question_text: q.question,
      node_id: q.nodeId,
      dismissed: true,
      selected_values: [],
      selected_labels: [],
      dont_know: false,
      confidence: null,
      correct: null,
      thinking: '',
      answered_at: now,
    };
  }

  const labelByVal = new Map(q.options.map((o) => [o.value, o.label]));
  const selectedValues = dontKnow ? [] : [...new Set(selection.selectedValues)];
  const selectedLabels = selectedValues.map((v) => labelByVal.get(v) ?? v);
  const isGraded = isGradedChoiceQuestion(q);

  let correct: boolean | null = null;
  if (isGraded && !dontKnow) {
    const expected = new Set(q.correctAnswers);
    correct =
      selectedValues.length === expected.size &&
      selectedValues.every((v) => expected.has(v));
  }

  const confidence =
    isGraded && !dontKnow && typeof selection.confidence === 'number'
      ? nearestConfidenceStop(selection.confidence)
      : null;

  return {
    kind: q.kind,
    question_text: q.question,
    node_id: q.nodeId,
    selected_values: selectedValues,
    selected_labels: selectedLabels,
    other_text: otherText || undefined,
    free_text: freeText || undefined,
    dont_know: dontKnow,
    dismissed: false,
    confidence,
    correct,
    thinking: thinking || undefined,
    answered_at: now,
  };
}

export function formatAnswerFollowupMessage(
  q: ParsedLearnQuestion,
  ans: PersistedQuestionAnswer
): string {
  const kindInfo = QUESTION_KIND_LABELS[q.kind];
  const header = `【${kindInfo.zh}作答${q.nodeId ? ` · ${q.nodeId}` : ''}】${q.question}`;
  const lines = [header];

  if (ans.dont_know) {
    lines.push('我的选择：我不确定（跳过猜测，请帮我补上这个缺口）');
  } else if (ans.selected_labels && ans.selected_labels.length > 0) {
    lines.push(`我的选择：${ans.selected_labels.join('；')}`);
  }
  if (ans.other_text) {
    lines.push(`我的自定义选项：${ans.other_text}`);
  }
  if (ans.free_text) {
    lines.push(`我的回答：${ans.free_text}`);
  }

  if (ans.correct === true) {
    lines.push('判定结果：正确');
  } else if (ans.correct === false) {
    lines.push('判定结果：错误');
  }

  if (typeof ans.confidence === 'number' && !ans.dont_know) {
    lines.push(`自评信心度：${ans.confidence}%`);
  }
  if (ans.thinking) {
    lines.push(`我的思路：${ans.thinking}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 2. Learning Plan DAG Parser & Topological Layer Layout
// ---------------------------------------------------------------------------

export interface LearnPlanNode {
  id: string;
  title: string;
  status: 'pending' | 'current' | 'done';
}

export interface LearnPlanEdge {
  from: string;
  to: string;
}

export interface ParsedLearnPlan {
  goal: string;
  nodes: LearnPlanNode[];
  edges: LearnPlanEdge[];
}

export function parseLearnPlan(
  source: string
): { ok: true; data: ParsedLearnPlan } | { ok: false; error: string } {
  const trimmed = source.trim();
  if (!trimmed) return { ok: false, error: '路线图为空' };
  let parsed: unknown;
  try {
    parsed = yaml.load(trimmed, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    return {
      ok: false,
      error: `YAML 解析失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'learn-plan 顶层必须是对象' };
  }
  const obj = parsed as Record<string, unknown>;
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  if (rawNodes.length === 0) return { ok: false, error: '路线图缺少 nodes 节点' };

  const nodes: LearnPlanNode[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const item = rawNodes[i];
    let id = '';
    let title = '';
    let status: LearnPlanNode['status'] = 'pending';
    if (typeof item === 'string') {
      id = `n${i + 1}`;
      title = item.trim();
    } else if (item && typeof item === 'object') {
      const no = item as Record<string, unknown>;
      id = String(no.id ?? `n${i + 1}`).trim();
      title = String(no.title ?? no.label ?? id).trim();
      const rawSt = String(no.status ?? 'pending').trim().toLowerCase();
      if (rawSt === 'done' || rawSt === 'current' || rawSt === 'pending') {
        status = rawSt;
      }
    }
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    nodes.push({ id, title, status });
  }
  if (nodes.length === 0) return { ok: false, error: '路线图没有有效节点' };

  const edges: LearnPlanEdge[] = [];
  if (Array.isArray(obj.edges)) {
    for (const e of obj.edges) {
      let from = '';
      let to = '';
      if (Array.isArray(e) && e.length >= 2) {
        from = String(e[0]).trim();
        to = String(e[1]).trim();
      } else if (e && typeof e === 'object') {
        const eo = e as Record<string, unknown>;
        from = String(eo.from ?? eo.src ?? '').trim();
        to = String(eo.to ?? eo.dst ?? '').trim();
      }
      if (seen.has(from) && seen.has(to) && from !== to) {
        edges.push({ from, to });
      }
    }
  }

  return {
    ok: true,
    data: {
      goal: String(obj.goal ?? '').trim(),
      nodes,
      edges,
    },
  };
}

export interface DagNodeBox {
  node: LearnPlanNode;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
}

export function layoutLearnPlanDag(plan: ParsedLearnPlan): {
  boxes: DagNodeBox[];
  edges: { from: DagNodeBox; to: DagNodeBox }[];
  width: number;
  height: number;
} {
  const nodes = plan.nodes;
  if (nodes.length === 0) {
    return { boxes: [], edges: [], width: 280, height: 80 };
  }

  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  const layer = new Map<string, number>();
  for (const n of nodes) {
    indeg.set(n.id, 0);
    out.set(n.id, []);
    layer.set(n.id, 0);
  }
  for (const e of plan.edges) {
    out.get(e.from)?.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }

  // Kahn's topological longest-path layer assignment
  const queue: string[] = [];
  for (const n of nodes) {
    if ((indeg.get(n.id) ?? 0) === 0) queue.push(n.id);
  }
  const visited = new Set<string>();
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited.add(cur);
    const curLayer = layer.get(cur) ?? 0;
    for (const nxt of out.get(cur) ?? []) {
      if ((layer.get(nxt) ?? 0) < curLayer + 1) {
        layer.set(nxt, curLayer + 1);
      }
      const nextIndeg = (indeg.get(nxt) ?? 1) - 1;
      indeg.set(nxt, nextIndeg);
      if (nextIndeg === 0) queue.push(nxt);
    }
  }
  // Fallback for any disconnected/cyclic nodes
  let maxLayer = 0;
  for (const l of layer.values()) {
    if (l > maxLayer) maxLayer = l;
  }
  nodes.forEach((n, idx) => {
    if (!visited.has(n.id)) {
      layer.set(n.id, Math.min(maxLayer + 1, Math.floor(idx / 2)));
    }
  });
  maxLayer = 0;
  for (const l of layer.values()) {
    if (l > maxLayer) maxLayer = l;
  }

  const layers: LearnPlanNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const n of nodes) {
    layers[layer.get(n.id) ?? 0].push(n);
  }

  const NODE_W = 148;
  const NODE_H = 42;
  const GAP_X = 20;
  const GAP_Y = 30;
  const PAD_X = 20;
  const PAD_Y = 18;

  const maxRowCount = Math.max(...layers.map((r) => r.length), 1);
  const width = Math.max(300, PAD_X * 2 + maxRowCount * NODE_W + (maxRowCount - 1) * GAP_X);
  const height = Math.max(96, PAD_Y * 2 + layers.length * NODE_H + (layers.length - 1) * GAP_Y);

  const boxes: DagNodeBox[] = [];
  const boxMap = new Map<string, DagNodeBox>();

  layers.forEach((row, lIdx) => {
    const rowW = row.length * NODE_W + (row.length - 1) * GAP_X;
    const startX = (width - rowW) / 2;
    const y = PAD_Y + lIdx * (NODE_H + GAP_Y);
    row.forEach((node, cIdx) => {
      const box: DagNodeBox = {
        node,
        x: startX + cIdx * (NODE_W + GAP_X),
        y,
        width: NODE_W,
        height: NODE_H,
        layer: lIdx,
      };
      boxes.push(box);
      boxMap.set(node.id, box);
    });
  });

  const resolvedEdges: { from: DagNodeBox; to: DagNodeBox }[] = [];
  for (const e of plan.edges) {
    const f = boxMap.get(e.from);
    const t = boxMap.get(e.to);
    if (f && t) resolvedEdges.push({ from: f, to: t });
  }

  return { boxes, edges: resolvedEdges, width, height };
}

// ---------------------------------------------------------------------------
// 3. Practice Problem Contract & R0-R5 Hint Ladder
// ---------------------------------------------------------------------------

export type PracticeMode = 'recall' | 'discrimination' | 'composition';

export interface ParsedLearnProblem {
  statement: string;
  mode?: PracticeMode;
  target?: string;
  difficulty: number;
  solution?: string;
  keyMoves: string[];
  hints: string[];
}

export const HINT_RUNG_LABELS = [
  'R0 注意力重定向',
  'R1 模式重述',
  'R2 候选概念族',
  'R3 点出核心命题',
  'R4 关键一步思路',
  'R5 当前步演算',
] as const;

export function parseLearnProblem(
  source: string
): { ok: true; data: ParsedLearnProblem } | { ok: false; error: string } {
  const trimmed = source.trim();
  if (!trimmed) return { ok: false, error: '题目块为空' };
  let parsed: unknown;
  try {
    parsed = yaml.load(trimmed, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    return {
      ok: false,
      error: `YAML 解析失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'learn-problem 顶层必须是对象' };
  }
  const obj = parsed as Record<string, unknown>;
  const statement = String(obj.statement ?? obj.question ?? obj.problem ?? '').trim();
  if (!statement) return { ok: false, error: '缺少 statement 题干字段' };

  const rawMode = String(obj.mode ?? '').trim().toLowerCase();
  const mode: PracticeMode | undefined =
    rawMode === 'recall' || rawMode === 'discrimination' || rawMode === 'composition'
      ? rawMode
      : undefined;

  const rawDiff = Number(obj.difficulty ?? 2);
  const difficulty = Number.isFinite(rawDiff) ? Math.min(3, Math.max(1, Math.round(rawDiff))) : 2;
  const target = typeof obj.target === 'string' && obj.target.trim() ? obj.target.trim() : undefined;
  const solution =
    typeof obj.solution === 'string' && obj.solution.trim() ? obj.solution.trim() : undefined;
  const keyMoves = Array.isArray(obj.keyMoves)
    ? obj.keyMoves.map((m) => String(m).trim()).filter(Boolean)
    : Array.isArray(obj.key_moves)
    ? obj.key_moves.map((m) => String(m).trim()).filter(Boolean)
    : [];
  const hints = Array.isArray(obj.hints)
    ? obj.hints.map((h) => String(h).trim()).filter(Boolean)
    : [];

  return {
    ok: true,
    data: { statement, mode, target, difficulty, solution, keyMoves, hints },
  };
}

export function formatPracticeSubmitMessage(
  problem: ParsedLearnProblem,
  thinking: string,
  action: 'attempt' | 'hint' | 'next',
  hintRung = 0
): string {
  const shortStmt =
    problem.statement.length > 100
      ? `${problem.statement.slice(0, 99)}…`
      : problem.statement;
  if (action === 'hint') {
    const rungIdx = Math.min(HINT_RUNG_LABELS.length - 1, Math.max(0, hintRung));
    const lines = [
      `【请求最小提示 · ${HINT_RUNG_LABELS[rungIdx]}】`,
      `题目：${shortStmt}`,
    ];
    if (thinking.trim()) {
      lines.push(`我目前的思路：${thinking.trim()}`);
    } else {
      lines.push('我目前暂时卡住了，请只给我这一级的最小提示，不要直接给答案。');
    }
    return lines.join('\n');
  }
  if (action === 'next') {
    return '这道题我复盘完了，请结合我之前的掌握情况，换一个新情境出下一道强化题。';
  }
  return [
    '【刷题作答与思路】',
    `题目：${shortStmt}`,
    `我的推导与解答：${thinking.trim() || '（请帮我检查当前思路）'}`,
    '请直接判定对错、定位第一处断点，并按需分类错因（先不要直接给完整答案，除非我已经解对）。',
  ].join('\n');
}

export function formatPlanNodeFocusMessage(node: { id: string; title: string }): string {
  return `请把学习重心切到路线图节点「${node.title}」（id: ${node.id}），继续用互动卡片带我学这个节点。`;
}

export interface ParsedProbeSummary {
  goal: string;
  solidGround: string[];
  gaps: string[];
  startingPoint: string;
}

export interface ParsedLearnConclude {
  target: string;
  verdict: 'correct' | 'partial' | 'wrong';
  errorType: string;
  hintsUsed: number;
  takeaway: string;
  needsRetest: boolean;
}

function coerceStringList(raw: unknown): string[] {
  if (typeof raw === 'string') {
    return raw
      .split(/[\n;；]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x).trim()).filter(Boolean);
  }
  return [];
}

export function parseProbeSummary(
  source: string
): { ok: true; data: ParsedProbeSummary } | { ok: false; error: string } {
  const trimmed = source.trim();
  if (!trimmed) return { ok: false, error: '摸底诊断块为空' };
  let parsed: unknown;
  try {
    parsed = yaml.load(trimmed, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    return {
      ok: false,
      error: `YAML 解析失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'probe-summary 顶层必须是对象' };
  }
  const obj = parsed as Record<string, unknown>;
  const goal = String(obj.goal ?? '').trim();
  const solidGround = coerceStringList(obj.solid_ground ?? obj.solidGround ?? obj.floor);
  const gaps = coerceStringList(obj.gaps ?? obj.ceiling ?? obj.weaknesses);
  const startingPoint = String(
    obj.starting_point ?? obj.startingPoint ?? obj.start ?? ''
  ).trim();
  if (!goal && solidGround.length === 0 && gaps.length === 0 && !startingPoint) {
    return { ok: false, error: '摸底诊断卡缺少有效字段' };
  }
  return {
    ok: true,
    data: { goal, solidGround, gaps, startingPoint },
  };
}

export function parseLearnConclude(
  source: string
): { ok: true; data: ParsedLearnConclude } | { ok: false; error: string } {
  const trimmed = source.trim();
  if (!trimmed) return { ok: false, error: '结题块为空' };
  let parsed: unknown;
  try {
    parsed = yaml.load(trimmed, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    return {
      ok: false,
      error: `YAML 解析失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'learn-conclude 顶层必须是对象' };
  }
  const obj = parsed as Record<string, unknown>;
  const target = String(obj.target ?? obj.concept ?? '').trim() || '刷题考点';
  const rawVerdict = String(obj.verdict ?? 'partial').trim().toLowerCase();
  const verdict: 'correct' | 'partial' | 'wrong' =
    rawVerdict === 'correct' || rawVerdict === 'wrong' ? rawVerdict : 'partial';
  const rawErr = String(obj.errorType ?? obj.error_type ?? '').trim();
  const errorType = rawErr === '无' || rawErr.toLowerCase() === 'none' ? '' : rawErr;
  const rawHints = Number(obj.hintsUsed ?? obj.hints_used ?? 0);
  const hintsUsed = Number.isFinite(rawHints) ? Math.max(0, Math.round(rawHints)) : 0;
  const takeaway = String(obj.takeaway ?? obj.summary ?? '').trim();
  const needsRetest =
    obj.needsRetest !== undefined
      ? Boolean(obj.needsRetest)
      : obj.needs_retest !== undefined
      ? Boolean(obj.needs_retest)
      : verdict !== 'correct' || hintsUsed >= 2;
  return {
    ok: true,
    data: { target, verdict, errorType, hintsUsed, takeaway, needsRetest },
  };
}

export function formatRetestPrompt(concept: string, errorType?: string): string {
  const reason = errorType ? `（此前失误类型：${errorType}）` : '';
  return `请针对我的薄弱考点「${concept}」${reason}，换一个新数据/新情境出一道强化刷题（learn-problem）进行定向复测，题干不要直接泄露解法名称。`;
}

export function formatConceptStudyPrompt(concept: string): string {
  return `我想重点巩固「${concept}」，请先定位我的理解断点，再用单步互动卡片带我把这个概念彻底打通。`;
}
