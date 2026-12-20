import yaml from 'js-yaml';
import { expandPreset } from './presets.ts';
import type {
  ArrayCell,
  ArrayStructure,
  CellState,
  CompiledAlgoViz,
  GraphEdge,
  GraphNode,
  GraphStructure,
  LegendItem,
  LinearStructure,
  MatrixStructure,
  MilestoneDef,
  MilestoneSnapshot,
  ParseAlgoVizResult,
  PhaseSpec,
  RawAlgoVizSpec,
  ResolvedFrame,
  StepOp,
  TreeNode,
  TreeStructure,
  VarWatchItem,
  VizStructure,
} from './types.ts';

const TRANSIENT_STATES = new Set<CellState>(['read', 'write', 'compare', 'swap', 'active']);

function cloneStructures(structures: VizStructure[]): VizStructure[] {
  return structures.map((s) => {
    if (s.kind === 'array') {
      return {
        ...s,
        headers: s.headers ? [...s.headers] : undefined,
        cells: s.cells.map((c) => ({ ...c })),
        pointers: s.pointers ? s.pointers.map((p) => ({ ...p })) : undefined,
      };
    }
    if (s.kind === 'matrix') {
      return {
        ...s,
        rowHeaders: s.rowHeaders ? [...s.rowHeaders] : undefined,
        colHeaders: s.colHeaders ? [...s.colHeaders] : undefined,
        rows: s.rows.map((row) => row.map((c) => ({ ...c }))),
      };
    }
    if (s.kind === 'tree') {
      return {
        ...s,
        nodes: s.nodes.map((n) => ({ ...n })),
      };
    }
    if (s.kind === 'graph') {
      return {
        ...s,
        nodes: s.nodes.map((n) => ({ ...n })),
        edges: s.edges.map((e) => ({ ...e })),
      };
    }
    return {
      ...s,
      items: s.items.map((c) => ({ ...c })),
    };
  });
}

function normalizeCell(raw: unknown): ArrayCell {
  if (raw === null || raw === undefined) {
    return { value: null, state: 'empty' };
  }
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
    const str = String(raw);
    if (str === '' || str === '·') return { value: null, state: 'empty' };
    return { value: typeof raw === 'boolean' ? String(raw) : raw, state: 'default' };
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const val = obj.value !== undefined ? (obj.value as string | number | null) : null;
    const state = (obj.state as CellState | undefined) ?? (val === null ? 'empty' : 'default');
    return {
      value: val,
      sub: obj.sub !== undefined ? (obj.sub as string | number | null) : undefined,
      state,
      badge: typeof obj.badge === 'string' ? obj.badge : undefined,
    };
  }
  return { value: String(raw), state: 'default' };
}

function normalizeStructure(raw: unknown, idx: number): VizStructure | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const kind = String(obj.kind || 'array').toLowerCase();
  const id = String(obj.id || `s_${idx}`);
  const label = String(obj.label || id);
  const description = typeof obj.description === 'string' ? obj.description : undefined;

  if (kind === 'array') {
    const rawCells = Array.isArray(obj.cells)
      ? obj.cells
      : Array.isArray(obj.values)
      ? obj.values
      : [];
    const cells = rawCells.map(normalizeCell);
    return {
      kind: 'array',
      id,
      label,
      description,
      indexStart: typeof obj.indexStart === 'number' ? obj.indexStart : 0,
      headers: Array.isArray(obj.headers)
        ? obj.headers.map((h) => (typeof h === 'number' ? h : String(h)))
        : undefined,
      showIndexRow: typeof obj.showIndexRow === 'boolean' ? obj.showIndexRow : undefined,
      cells,
      pointers: Array.isArray(obj.pointers) ? (obj.pointers as ArrayStructure['pointers']) : undefined,
    };
  }

  if (kind === 'matrix') {
    const rawRows = Array.isArray(obj.rows) ? obj.rows : [];
    const rows = rawRows.map((row) => (Array.isArray(row) ? row.map(normalizeCell) : []));
    return {
      kind: 'matrix',
      id,
      label,
      description,
      rowHeaders: Array.isArray(obj.rowHeaders)
        ? obj.rowHeaders.map((h) => (typeof h === 'number' ? h : String(h)))
        : undefined,
      colHeaders: Array.isArray(obj.colHeaders)
        ? obj.colHeaders.map((h) => (typeof h === 'number' ? h : String(h)))
        : undefined,
      rows,
      highlightRow: typeof obj.highlightRow === 'number' ? obj.highlightRow : null,
      highlightCol: typeof obj.highlightCol === 'number' ? obj.highlightCol : null,
    };
  }

  if (kind === 'tree') {
    const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
    const nodes: TreeNode[] = rawNodes
      .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
      .map((n, nIdx) => ({
        id: String(n.id ?? `n${nIdx}`),
        label: String(n.label ?? n.value ?? n.id ?? nIdx),
        sub: n.sub !== undefined ? (n.sub as string | number | null) : undefined,
        parent: n.parent !== undefined && n.parent !== null ? String(n.parent) : null,
        side: n.side === 'left' || n.side === 'right' ? n.side : undefined,
        edgeLabel: typeof n.edgeLabel === 'string' ? n.edgeLabel : undefined,
        edgeStyle: (n.edgeStyle as TreeNode['edgeStyle']) ?? 'default',
        state: (n.state as CellState) ?? 'default',
        pointer: typeof n.pointer === 'string' ? n.pointer : null,
      }));
    return {
      kind: 'tree',
      id,
      label,
      description,
      variant: (obj.variant as TreeStructure['variant']) ?? 'binary',
      nodes,
    };
  }

  if (kind === 'graph') {
    const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
    const nodes: GraphNode[] = rawNodes.map((n, nIdx) => {
      if (typeof n === 'string' || typeof n === 'number') {
        return { id: String(n), label: String(n), state: 'default' };
      }
      const no = (n ?? {}) as Record<string, unknown>;
      return {
        id: String(no.id ?? `v${nIdx}`),
        label: no.label !== undefined ? String(no.label) : String(no.id ?? `v${nIdx}`),
        value: no.value !== undefined ? (no.value as string | number | null) : undefined,
        meta: no.meta !== undefined ? (no.meta as string | null) : undefined,
        sub: no.sub !== undefined ? (no.sub as string | number | null) : undefined,
        x: typeof no.x === 'number' ? no.x : undefined,
        y: typeof no.y === 'number' ? no.y : undefined,
        state: (no.state as CellState) ?? 'default',
        pointer: typeof no.pointer === 'string' ? no.pointer : null,
      };
    });

    const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];
    const edges: GraphEdge[] = rawEdges
      .map((e, eIdx): GraphEdge | null => {
        if (Array.isArray(e) && e.length >= 2) {
          return {
            id: `${e[0]}-${e[1]}`,
            from: String(e[0]),
            to: String(e[1]),
            weight: e.length >= 3 ? (e[2] as string | number) : undefined,
            state: 'default',
          };
        }
        if (e && typeof e === 'object') {
          const eo = e as Record<string, unknown>;
          return {
            id: eo.id ? String(eo.id) : `${eo.from}-${eo.to}-${eIdx}`,
            from: String(eo.from),
            to: String(eo.to),
            weight: eo.weight !== undefined ? (eo.weight as string | number | null) : undefined,
            label: typeof eo.label === 'string' ? eo.label : undefined,
            state: (eo.state as GraphEdge['state']) ?? 'default',
            dashed: Boolean(eo.dashed),
          };
        }
        return null;
      })
      .filter((x): x is GraphEdge => x !== null);

    return {
      kind: 'graph',
      id,
      label,
      description,
      directed: Boolean(obj.directed),
      nodes,
      edges,
    };
  }

  if (kind === 'stack' || kind === 'queue' || kind === 'pq' || kind === 'linked') {
    const rawItems = Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.cells)
      ? obj.cells
      : [];
    return {
      kind,
      id,
      label,
      description,
      items: rawItems.map(normalizeCell),
    } as LinearStructure;
  }

  return null;
}

function normalizeVars(vars?: Record<string, string | number> | VarWatchItem[]): VarWatchItem[] {
  if (!vars) return [];
  if (Array.isArray(vars)) {
    return vars.map((v) => ({
      name: String(v.name),
      value: v.value,
      highlight: Boolean(v.highlight),
    }));
  }
  return Object.entries(vars).map(([name, value]) => ({ name, value }));
}

function clearTransientStates(structures: VizStructure[], targetId?: string, preserve?: CellState[]) {
  const keep = new Set<CellState>(preserve ?? ['done', 'empty', 'stale']);
  const resetState = (st?: CellState): CellState => {
    if (!st) return 'default';
    if (keep.has(st)) return st;
    if (TRANSIENT_STATES.has(st)) return 'default';
    return st;
  };

  for (const s of structures) {
    if (targetId && s.id !== targetId) continue;
    if (s.kind === 'array') {
      s.cells.forEach((c) => {
        c.state = resetState(c.state);
      });
      s.pointers = [];
    } else if (s.kind === 'matrix') {
      s.rows.forEach((row) =>
        row.forEach((c) => {
          c.state = resetState(c.state);
        })
      );
      s.highlightRow = null;
      s.highlightCol = null;
    } else if (s.kind === 'tree') {
      s.nodes.forEach((n) => {
        n.state = resetState(n.state);
        if (n.edgeStyle === 'read' || n.edgeStyle === 'write') {
          n.edgeStyle = 'default';
        }
        n.pointer = null;
      });
    } else if (s.kind === 'graph') {
      s.nodes.forEach((n) => {
        n.state = resetState(n.state);
        n.pointer = null;
      });
      s.edges.forEach((e) => {
        if (e.state && e.state !== 'rejected' && e.state !== 'done') {
          e.state = resetState(e.state);
        }
      });
    } else {
      s.items.forEach((c) => {
        c.state = resetState(c.state);
      });
    }
  }
}

function applyOp(structures: VizStructure[], op: StepOp) {
  if (op.op === 'clearStates') {
    clearTransientStates(structures, op.target, op.preserve);
    return;
  }

  const target = structures.find((s) => s.id === op.target);
  if (!target) return;

  if (op.op === 'set' && target.kind === 'array') {
    const arr = target as ArrayStructure;
    if (op.index >= 0 && op.index < arr.cells.length) {
      const cell = arr.cells[op.index];
      if (op.value !== undefined) cell.value = op.value;
      if (op.sub !== undefined) cell.sub = op.sub;
      if (op.state !== undefined) cell.state = op.state;
      if (op.badge !== undefined) cell.badge = op.badge;
    }
    return;
  }

  if (op.op === 'setRange' && target.kind === 'array') {
    const arr = target as ArrayStructure;
    arr.cells = op.values.map((v) => {
      const c = normalizeCell(v);
      if (op.state) c.state = op.state;
      return c;
    });
    return;
  }

  if (op.op === 'swap' && target.kind === 'array') {
    const arr = target as ArrayStructure;
    if (
      op.i >= 0 &&
      op.i < arr.cells.length &&
      op.j >= 0 &&
      op.j < arr.cells.length
    ) {
      const tmp = arr.cells[op.i];
      arr.cells[op.i] = arr.cells[op.j];
      arr.cells[op.j] = tmp;
      const st = op.state ?? 'swap';
      arr.cells[op.i].state = st;
      arr.cells[op.j].state = st;
    }
    return;
  }

  if (op.op === 'cellState' && target.kind === 'array') {
    const arr = target as ArrayStructure;
    for (const idx of op.indices) {
      if (idx >= 0 && idx < arr.cells.length) {
        arr.cells[idx].state = op.state;
      }
    }
    return;
  }

  if (op.op === 'pointers' && target.kind === 'array') {
    (target as ArrayStructure).pointers = op.pointers.map((p) => ({ ...p }));
    return;
  }

  if (op.op === 'matrixSet' && target.kind === 'matrix') {
    const mat = target as MatrixStructure;
    if (mat.rows[op.row]?.[op.col]) {
      const cell = mat.rows[op.row][op.col];
      if (op.value !== undefined) cell.value = op.value;
      if (op.sub !== undefined) cell.sub = op.sub;
      if (op.state !== undefined) cell.state = op.state;
    }
    return;
  }

  if (op.op === 'matrixState' && target.kind === 'matrix') {
    const mat = target as MatrixStructure;
    for (const [r, c] of op.cells) {
      if (mat.rows[r]?.[c]) {
        mat.rows[r][c].state = op.state;
      }
    }
    if (op.highlightRow !== undefined) mat.highlightRow = op.highlightRow;
    if (op.highlightCol !== undefined) mat.highlightCol = op.highlightCol;
    return;
  }

  if (op.op === 'treeUpsert' && target.kind === 'tree') {
    const tree = target as TreeStructure;
    const idx = tree.nodes.findIndex((n) => n.id === op.node.id);
    if (idx >= 0) {
      tree.nodes[idx] = { ...tree.nodes[idx], ...op.node };
    } else {
      tree.nodes.push({ ...op.node });
    }
    return;
  }

  if (op.op === 'treeRemove' && target.kind === 'tree') {
    const tree = target as TreeStructure;
    tree.nodes = tree.nodes.filter((n) => n.id !== op.nodeId);
    return;
  }

  if (op.op === 'treeState' && target.kind === 'tree') {
    const tree = target as TreeStructure;
    for (const n of tree.nodes) {
      if (op.nodes && op.nodes[n.id] !== undefined) n.state = op.nodes[n.id];
      if (op.edges && op.edges[n.id] !== undefined) n.edgeStyle = op.edges[n.id];
      if (op.pointers && op.pointers[n.id] !== undefined) n.pointer = op.pointers[n.id];
    }
    return;
  }

  if (op.op === 'graphState' && target.kind === 'graph') {
    const gr = target as GraphStructure;
    for (const n of gr.nodes) {
      if (op.nodes && op.nodes[n.id] !== undefined) n.state = op.nodes[n.id];
      if (op.nodeSubs && op.nodeSubs[n.id] !== undefined) n.sub = op.nodeSubs[n.id];
      if (op.pointers && op.pointers[n.id] !== undefined) n.pointer = op.pointers[n.id];
    }
    if (op.edges) {
      for (const e of gr.edges) {
        const key1 = e.id || `${e.from}-${e.to}`;
        const key2 = `${e.from}-${e.to}`;
        const key3 = `${e.to}-${e.from}`;
        const matched = op.edges[key1] ?? op.edges[key2] ?? (!gr.directed ? op.edges[key3] : undefined);
        if (matched !== undefined) e.state = matched;
      }
    }
    return;
  }

  if (
    target.kind === 'stack' ||
    target.kind === 'queue' ||
    target.kind === 'pq' ||
    target.kind === 'linked'
  ) {
    const lin = target as LinearStructure;
    if (op.op === 'linearPush') {
      const item = normalizeCell(op.item);
      if (op.at === 'front') lin.items.unshift(item);
      else lin.items.push(item);
    } else if (op.op === 'linearPop') {
      if (op.from === 'front') lin.items.shift();
      else lin.items.pop();
    } else if (op.op === 'linearSet') {
      lin.items = op.items.map(normalizeCell);
    }
  }
}

function inferLegend(frames: ResolvedFrame[]): LegendItem[] {
  const seen = new Set<LegendItem['state']>();
  for (const frame of frames) {
    for (const s of frame.structures) {
      if (s.kind === 'array') {
        for (const c of s.cells) {
          if (c.state && c.state !== 'default') seen.add(c.state);
          if (c.sub !== undefined && c.sub !== null && c.sub !== '') seen.add('sub');
        }
      } else if (s.kind === 'matrix') {
        for (const row of s.rows) {
          for (const c of row) {
            if (c.state && c.state !== 'default') seen.add(c.state);
          }
        }
      } else if (s.kind === 'tree') {
        for (const n of s.nodes) {
          if (n.state && n.state !== 'default') seen.add(n.state);
          if (n.edgeStyle === 'red') seen.add('red_edge');
        }
      } else if (s.kind === 'graph') {
        for (const n of s.nodes) {
          if (n.state && n.state !== 'default') seen.add(n.state);
        }
        for (const e of s.edges) {
          if (e.state === 'rejected') seen.add('rejected');
          else if (e.state && e.state !== 'default') seen.add(e.state);
        }
      } else {
        for (const item of s.items) {
          if (item.state && item.state !== 'default') seen.add(item.state);
        }
      }
    }
  }

  const order: LegendItem['state'][] = [
    'read',
    'write',
    'compare',
    'swap',
    'active',
    'done',
    'rejected',
    'stale',
    'empty',
    'red_edge',
    'sub',
  ];
  const labels: Record<LegendItem['state'], string> = {
    read: '蓝色「读」= 本步读取 / 暂定距离',
    write: '绿色「写」= 本步被更新 / 修改',
    compare: '紫色「比」= 本步比较',
    swap: '红色「换」= 本步交换',
    active: '琥珀「焦」= 当前处理',
    done: '绿色「定」= 已完成 / 已确定',
    rejected: '红虚线 = 更新被拒绝 / 已舍弃',
    stale: '虚线 = 旧值 / 已舍弃',
    empty: '虚线空槽 = 尚未写入 / ∞',
    red_edge: '粗红边 = 红链接',
    sub: '小字 = 辅助标注 / 原下标',
    default: '常规格',
  };

  return order.filter((k) => seen.has(k)).map((state) => ({ state, label: labels[state] }));
}

function compileSingleAlgoViz(spec: RawAlgoVizSpec): ParseAlgoVizResult {

  const phases: PhaseSpec[] = Array.isArray(spec.phases)
    ? spec.phases.map((p, idx) => ({
        id: String(p.id || `phase_${idx + 1}`),
        label: String(p.label || `阶段 ${idx + 1}`),
        codeTitle: p.codeTitle,
        codeLang: p.codeLang || spec.codeLang || 'java',
        code: p.code ?? spec.code ?? '',
      }))
    : [];

  const phaseMap = new Map<string, number>();
  phases.forEach((p, idx) => phaseMap.set(p.id, idx));

  const initialStructuresRaw = spec.initial?.structures ?? [];
  const initialStructures = initialStructuresRaw
    .map((s, idx) => normalizeStructure(s, idx))
    .filter((s): s is VizStructure => s !== null);

  const rawSteps = Array.isArray(spec.steps) ? spec.steps : [];
  if (initialStructures.length === 0 && rawSteps.length === 0) {
    return {
      ok: false,
      error: '交互演示缺少 initial.structures 或 steps 定义',
    };
  }

  const firstPhase = phases[0];
  const frames: ResolvedFrame[] = [];

  if (spec.initial) {
    frames.push({
      index: 0,
      phaseId: null,
      phaseIndex: -1,
      title: spec.initial.title || '尚未开始',
      badgeLabel: spec.initial.badgeLabel,
      caption: spec.initial.caption || '初始状态已就绪，点击「下一步」开始逐步演示。',
      detail: spec.initial.detail || '',
      banner: spec.initial.banner,
      scanTitle: spec.initial.scanTitle,
      scanSubtitle: spec.initial.scanSubtitle,
      scanNote: spec.initial.scanNote,
      scanItems: spec.initial.scanItems,
      comparison: spec.initial.comparison,
      verdict: spec.initial.verdict,
      codeTitle: firstPhase?.codeTitle || spec.codeTitle || (firstPhase ? `阶段 1 代码 · ${firstPhase.label}` : '核心代码'),
      codeLang: firstPhase?.codeLang || spec.codeLang || 'java',
      code: firstPhase?.code || spec.code || '',
      activeLines: spec.initial.activeLines ?? [],
      vars: normalizeVars(spec.initial.vars),
      structures: cloneStructures(initialStructures),
      isPhaseEnd: false,
    });
  }

  let currentStructures = cloneStructures(initialStructures);
  const milestoneSnapshots: Record<string, MilestoneSnapshot> = {};
  const milestones: MilestoneDef[] = Array.isArray(spec.milestones)
    ? spec.milestones.map((m) => ({ id: String(m.id), label: String(m.label) }))
    : [];
  const milestoneMap = new Map<string, MilestoneDef>();
  milestones.forEach((m) => milestoneMap.set(m.id, m));

  for (let sIdx = 0; sIdx < rawSteps.length; sIdx += 1) {
    const step = rawSteps[sIdx];
    const frameIndex = frames.length;

    if (Array.isArray(step.structures) && step.structures.length > 0) {
      currentStructures = step.structures
        .map((st, idx) => normalizeStructure(st, idx))
        .filter((st): st is VizStructure => st !== null);
    } else if (Array.isArray(step.ops) && step.ops.length > 0) {
      currentStructures = cloneStructures(currentStructures);
      if (step.autoClearTransient !== false) {
        clearTransientStates(currentStructures);
      }
      for (const op of step.ops) {
        applyOp(currentStructures, op);
      }
    } else {
      currentStructures = cloneStructures(currentStructures);
    }

    const phaseIdx =
      step.phase && phaseMap.has(step.phase)
        ? phaseMap.get(step.phase)!
        : phases.length > 0
        ? Math.max(0, frames[frames.length - 1]?.phaseIndex ?? 0)
        : -1;
    const activePhase = phaseIdx >= 0 ? phases[phaseIdx] : undefined;

    let capturedMilestoneId: string | undefined;
    if (step.milestone) {
      const mId = String(step.milestone.id);
      if (!milestoneMap.has(mId)) {
        const def: MilestoneDef = {
          id: mId,
          label: step.milestone.label || `${milestones.length + 1}. ${step.title || mId}`,
        };
        milestones.push(def);
        milestoneMap.set(mId, def);
      }
      capturedMilestoneId = mId;
      milestoneSnapshots[mId] = {
        id: mId,
        label: step.milestone.label || milestoneMap.get(mId)!.label,
        capturedAtStep: frameIndex,
        values: step.milestone.values,
        subs: step.milestone.subs,
        headers: step.milestone.headers,
        changedIndices: step.milestone.changedIndices,
        summary: step.milestone.summary,
      };
    }

    frames.push({
      index: frameIndex,
      phaseId: activePhase?.id ?? step.phase ?? null,
      phaseIndex: phaseIdx,
      title: step.title || (activePhase ? `${activePhase.label} · 第 ${frameIndex} 步` : `第 ${frameIndex} 步`),
      badgeLabel: step.badgeLabel,
      caption: step.caption || step.detail || '',
      detail: step.detail || step.caption || '',
      banner: step.banner,
      scanTitle: step.scanTitle,
      scanSubtitle: step.scanSubtitle,
      scanNote: step.scanNote,
      scanItems: step.scanItems,
      comparison: step.comparison,
      verdict: step.verdict,
      codeTitle:
        step.codeTitle ||
        activePhase?.codeTitle ||
        spec.codeTitle ||
        (activePhase ? `阶段 ${phaseIdx + 1} 代码 · ${activePhase.label}` : '核心代码'),
      codeLang: step.codeLang || activePhase?.codeLang || spec.codeLang || 'java',
      code: step.code ?? activePhase?.code ?? spec.code ?? '',
      activeLines: step.activeLines ?? [],
      lineNote: step.lineNote,
      vars: normalizeVars(step.vars),
      structures: cloneStructures(currentStructures),
      isPhaseEnd: Boolean(step.isPhaseEnd),
      capturedMilestoneId,
    });
  }

  // Compute phase start & end step indices for "按阶段" stepping and clickable phase pills
  const phaseStartSteps: number[] = phases.map(() => -1);
  const phaseEndSteps: number[] = phases.map(() => -1);

  for (const frame of frames) {
    if (frame.phaseIndex >= 0 && frame.phaseIndex < phases.length) {
      if (phaseStartSteps[frame.phaseIndex] === -1) {
        phaseStartSteps[frame.phaseIndex] = frame.index;
      }
      phaseEndSteps[frame.phaseIndex] = frame.index;
    }
  }
  for (let p = 0; p < phases.length; p += 1) {
    if (phaseEndSteps[p] >= 0) {
      frames[phaseEndSteps[p]].isPhaseEnd = true;
    }
  }

  // Auto-detect sub-label toggle if any cell/node has `sub` and no explicit toggle provided
  const hasAnySub = frames.some((f) =>
    f.structures.some((s) => {
      if (s.kind === 'array') return s.cells.some((c) => c.sub !== undefined && c.sub !== null && c.sub !== '');
      if (s.kind === 'tree') return s.nodes.some((n) => n.sub !== undefined && n.sub !== null && n.sub !== '');
      if (s.kind === 'graph') return s.nodes.some((n) => n.sub !== undefined && n.sub !== null && n.sub !== '');
      return false;
    })
  );
  const toggles = Array.isArray(spec.toggles)
    ? spec.toggles
    : hasAnySub
    ? [{ id: 'showSub', label: '显示辅助标注', defaultValue: true, controls: 'sub' }]
    : [];

  const legend =
    Array.isArray(spec.legend) && spec.legend.length > 0 ? spec.legend : inferLegend(frames);

  return {
    ok: true,
    data: {
      title: spec.title || '算法动态交互演示',
      subtitle: spec.subtitle || '',
      hint: spec.hint || '',
      legendNote: spec.legendNote,
      toggles,
      phases,
      frames,
      milestones,
      milestoneSnapshots,
      milestoneTitle: spec.milestoneTitle || '手算表',
      milestoneSubtitle: spec.milestoneSubtitle || '关键阶段结束时的状态快照（未到达的行留空）',
      legend,
      phaseEndSteps: phaseEndSteps.filter((idx) => idx >= 0),
      phaseStartSteps,
    },
  };
}

export function compileAlgoViz(rawInput: RawAlgoVizSpec): ParseAlgoVizResult {
  const expanded = rawInput.preset ? expandPreset(rawInput) : rawInput;
  if (rawInput.preset && !expanded) {
    return {
      ok: false,
      error: `未识别的算法预设 preset: "${rawInput.preset}"`,
    };
  }
  const spec = expanded!;

  const rawTabs = Array.isArray(spec.tabs) && spec.tabs.length > 0 ? spec.tabs : null;
  const rawScenarios =
    Array.isArray(spec.scenarios) && spec.scenarios.length > 0 ? spec.scenarios : null;

  if (!rawTabs && !rawScenarios) {
    return compileSingleAlgoViz(spec);
  }

  const tabList = rawTabs ?? [{ id: 'default', label: '默认', spec }];
  const scenarioList = rawScenarios ?? [{ id: 'default', label: '默认', overrides: {} }];

  const variants: Record<string, CompiledAlgoViz> = {};
  let firstError: string | null = null;

  for (const tab of tabList) {
    for (const scenario of scenarioList) {
      const merged: RawAlgoVizSpec = {
        ...tab.spec,
        ...(scenario.overrides ?? {}),
      };
      // Inherit shared metadata when tab spec omits it
      if (!merged.title && spec.title) merged.title = spec.title;
      if (!merged.legendNote && spec.legendNote) merged.legendNote = spec.legendNote;
      const expandedVariant = merged.preset ? expandPreset(merged) : merged;
      if (merged.preset && !expandedVariant) {
        firstError = `未识别的算法预设 preset: "${merged.preset}"`;
        continue;
      }
      const res = compileSingleAlgoViz(expandedVariant!);
      if (!res.ok) {
        firstError = res.error;
        continue;
      }
      variants[`${tab.id}::${scenario.id}`] = res.data;
    }
  }

  const activeTabId =
    spec.defaultTab && tabList.some((t) => t.id === spec.defaultTab)
      ? spec.defaultTab
      : tabList[0].id;
  const activeScenarioId =
    spec.defaultScenario && scenarioList.some((s) => s.id === spec.defaultScenario)
      ? spec.defaultScenario
      : scenarioList[0].id;
  const primaryKey = `${activeTabId}::${activeScenarioId}`;
  const primary = variants[primaryKey] ?? Object.values(variants)[0];

  if (!primary) {
    return { ok: false, error: firstError || '多标签交互演示编译失败' };
  }

  return {
    ok: true,
    data: {
      ...primary,
      title: spec.title || primary.title,
      subtitle: spec.subtitle || primary.subtitle,
      legendNote: spec.legendNote ?? primary.legendNote,
      tabs: rawTabs ? rawTabs.map((t) => ({ id: t.id, label: t.label })) : undefined,
      scenarios: rawScenarios
        ? rawScenarios.map((s) => ({ id: s.id, label: s.label }))
        : undefined,
      activeTabId,
      activeScenarioId,
      variants,
    },
  };
}

export function parseAlgoVizBlock(source: string): ParseAlgoVizResult {
  const trimmed = source.trim();
  if (!trimmed) {
    return { ok: false, error: 'algo-viz 代码块为空' };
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
    return { ok: false, error: 'algo-viz 顶层必须是对象（YAML/JSON 映射）' };
  }
  return compileAlgoViz(parsed as RawAlgoVizSpec);
}

/**
 * Compute next / previous step index for "逐步" (step) vs "按阶段" (phase) granularity.
 */
export function resolveNavStep(
  compiled: CompiledAlgoViz,
  currentIndex: number,
  direction: 'next' | 'prev',
  granularity: 'step' | 'phase'
): number {
  const maxIdx = Math.max(0, compiled.frames.length - 1);
  if (granularity === 'step' || compiled.phaseEndSteps.length === 0) {
    if (direction === 'next') return Math.min(maxIdx, currentIndex + 1);
    return Math.max(0, currentIndex - 1);
  }

  // Phase granularity: stop points are [0, ...phaseEndSteps]
  const stops = Array.from(new Set([0, ...compiled.phaseEndSteps, maxIdx])).sort((a, b) => a - b);
  if (direction === 'next') {
    const nextStop = stops.find((s) => s > currentIndex);
    return nextStop !== undefined ? nextStop : maxIdx;
  }
  let prevStop = 0;
  for (const s of stops) {
    if (s < currentIndex) prevStop = s;
  }
  return prevStop;
}
