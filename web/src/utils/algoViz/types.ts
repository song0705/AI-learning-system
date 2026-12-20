export type CellState =
  | 'default'
  | 'read'
  | 'write'
  | 'compare'
  | 'swap'
  | 'done'
  | 'active'
  | 'rejected'
  | 'empty'
  | 'stale';

export type PointerColor = 'blue' | 'orange' | 'emerald' | 'violet' | 'rose' | 'slate';

export interface ArrayCell {
  value: string | number | null;
  sub?: string | number | null;
  state?: CellState;
  badge?: string;
}

export interface ArrayPointer {
  index: number;
  label: string;
  color?: PointerColor;
  position?: 'top' | 'bottom';
}

export interface ArrayStructure {
  kind: 'array';
  id: string;
  label: string;
  description?: string;
  indexStart?: number;
  headers?: (string | number)[];
  showIndexRow?: boolean;
  cells: ArrayCell[];
  pointers?: ArrayPointer[];
}

export interface MatrixStructure {
  kind: 'matrix';
  id: string;
  label: string;
  description?: string;
  rowHeaders?: (string | number)[];
  colHeaders?: (string | number)[];
  rows: ArrayCell[][];
  highlightRow?: number | null;
  highlightCol?: number | null;
}

export type TreeEdgeStyle = 'default' | 'red' | 'dashed' | 'read' | 'write' | 'done';

export interface TreeNode {
  id: string;
  label: string;
  sub?: string | number | null;
  parent?: string | null;
  side?: 'left' | 'right';
  edgeLabel?: string;
  edgeStyle?: TreeEdgeStyle;
  state?: CellState;
  pointer?: string | null;
}

export interface TreeStructure {
  kind: 'tree';
  id: string;
  label: string;
  description?: string;
  variant?: 'binary' | 'multiway' | 'forest' | 'heap' | 'rbtree';
  nodes: TreeNode[];
}

export interface GraphNode {
  id: string;
  label?: string;
  value?: string | number | null;
  meta?: string | null;
  sub?: string | number | null;
  x?: number;
  y?: number;
  state?: CellState;
  pointer?: string | null;
}

export interface GraphEdge {
  id?: string;
  from: string;
  to: string;
  weight?: string | number | null;
  label?: string;
  state?: CellState | 'rejected';
  dashed?: boolean;
}

export interface GraphStructure {
  kind: 'graph';
  id: string;
  label: string;
  description?: string;
  directed?: boolean;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface LinearStructure {
  kind: 'stack' | 'queue' | 'pq' | 'linked';
  id: string;
  label: string;
  description?: string;
  items: ArrayCell[];
}

export type VizStructure =
  | ArrayStructure
  | MatrixStructure
  | TreeStructure
  | GraphStructure
  | LinearStructure;

export interface PhaseSpec {
  id: string;
  label: string;
  codeTitle?: string;
  codeLang?: string;
  code?: string;
}

export interface ToggleSpec {
  id: string;
  label: string;
  defaultValue: boolean;
  controls?: 'sub' | 'weights' | 'indices' | string;
}

export interface LegendItem {
  state: CellState | 'sub' | 'red_edge' | 'rejected';
  label: string;
  shape?: 'box' | 'circle' | 'dashed_circle' | 'line';
}

export interface VizBanner {
  tone: 'info' | 'warning' | 'success' | 'error';
  title?: string;
  text: string;
}

export interface VizScanItem {
  id?: string;
  label: string;
  state?: 'pending' | 'active' | 'updated' | 'skipped' | 'rejected' | 'done';
}

export interface VizComparison {
  title?: string;
  candidateLabel?: string;
  candidateValue: string;
  incumbentLabel?: string;
  incumbentValue: string;
  outcome: 'update' | 'skip' | 'reject';
  outcomeText?: string;
  note?: string;
}

export interface VizVerdict {
  status: 'ok' | 'mismatch' | 'cycle';
  title: string;
  computedLabel?: string;
  computed?: string;
  expectedLabel?: string;
  expected?: string;
  note?: string;
}

export interface MilestoneDef {
  id: string;
  label: string;
}

export interface MilestoneCapture {
  id: string;
  label?: string;
  values?: (string | number | null)[];
  subs?: (string | number | null)[];
  headers?: (string | number)[];
  changedIndices?: number[];
  summary?: string;
}

export interface MilestoneSnapshot {
  id: string;
  label: string;
  capturedAtStep: number;
  values?: (string | number | null)[];
  subs?: (string | number | null)[];
  headers?: (string | number)[];
  changedIndices?: number[];
  summary?: string;
}

export interface VarWatchItem {
  name: string;
  value: string | number;
  highlight?: boolean;
}

export type StepOp =
  | {
      op: 'set';
      target: string;
      index: number;
      value?: string | number | null;
      sub?: string | number | null;
      state?: CellState;
      badge?: string;
    }
  | {
      op: 'setRange';
      target: string;
      values: (string | number | null | ArrayCell)[];
      state?: CellState;
    }
  | {
      op: 'swap';
      target: string;
      i: number;
      j: number;
      state?: CellState;
    }
  | {
      op: 'cellState';
      target: string;
      indices: number[];
      state: CellState;
    }
  | {
      op: 'pointers';
      target: string;
      pointers: ArrayPointer[];
    }
  | {
      op: 'matrixSet';
      target: string;
      row: number;
      col: number;
      value?: string | number | null;
      sub?: string | number | null;
      state?: CellState;
    }
  | {
      op: 'matrixState';
      target: string;
      cells: [number, number][];
      state: CellState;
      highlightRow?: number | null;
      highlightCol?: number | null;
    }
  | {
      op: 'treeUpsert';
      target: string;
      node: TreeNode;
    }
  | {
      op: 'treeRemove';
      target: string;
      nodeId: string;
    }
  | {
      op: 'treeState';
      target: string;
      nodes?: Record<string, CellState>;
      edges?: Record<string, TreeEdgeStyle>;
      pointers?: Record<string, string | null>;
    }
  | {
      op: 'graphState';
      target: string;
      nodes?: Record<string, CellState>;
      nodeSubs?: Record<string, string | number | null>;
      pointers?: Record<string, string | null>;
      edges?: Record<string, CellState | 'rejected'>;
    }
  | {
      op: 'linearPush';
      target: string;
      item: ArrayCell | string | number;
      at?: 'front' | 'back';
    }
  | {
      op: 'linearPop';
      target: string;
      from?: 'front' | 'back';
    }
  | {
      op: 'linearSet';
      target: string;
      items: (ArrayCell | string | number)[];
    }
  | {
      op: 'clearStates';
      target?: string;
      preserve?: CellState[];
    };

export interface StepSpec {
  phase?: string;
  title?: string;
  badgeLabel?: string;
  caption?: string;
  detail?: string;
  banner?: VizBanner;
  scanTitle?: string;
  scanSubtitle?: string;
  scanNote?: string;
  scanItems?: VizScanItem[];
  comparison?: VizComparison;
  verdict?: VizVerdict;
  codeTitle?: string;
  code?: string;
  codeLang?: string;
  activeLines?: number[];
  lineNote?: string;
  vars?: Record<string, string | number> | VarWatchItem[];
  ops?: StepOp[];
  structures?: VizStructure[];
  autoClearTransient?: boolean;
  milestone?: MilestoneCapture;
  isPhaseEnd?: boolean;
}

export interface VizTabSpec {
  id: string;
  label: string;
  spec: RawAlgoVizSpec;
}

export interface VizScenarioSpec {
  id: string;
  label: string;
  overrides?: Partial<RawAlgoVizSpec>;
}

export interface RawAlgoVizSpec {
  preset?: string;
  title?: string;
  subtitle?: string;
  hint?: string;
  legendNote?: string;
  tabs?: VizTabSpec[];
  scenarios?: VizScenarioSpec[];
  defaultTab?: string;
  defaultScenario?: string;
  // Preset-specific parameters (flexible input for classic algorithms)
  input?: (string | number)[];
  alphabet?: string[];
  radix?: number;
  variant?: string;
  pathCompression?: boolean;
  n?: number;
  operations?: unknown[];
  nodes?: (string | GraphNode)[];
  edges?: unknown[];
  directed?: boolean;
  start?: string;
  target?: string | number;
  altEdge?: { from: string; to: string; nonnegWeight?: number; negWeight?: number };
  // Generic declarative trace fields
  toggles?: ToggleSpec[];
  phases?: PhaseSpec[];
  code?: string;
  codeTitle?: string;
  codeLang?: string;
  initial?: {
    title?: string;
    badgeLabel?: string;
    caption?: string;
    detail?: string;
    banner?: VizBanner;
    scanTitle?: string;
    scanSubtitle?: string;
    scanNote?: string;
    scanItems?: VizScanItem[];
    comparison?: VizComparison;
    verdict?: VizVerdict;
    activeLines?: number[];
    vars?: Record<string, string | number> | VarWatchItem[];
    structures: VizStructure[];
  };
  steps?: StepSpec[];
  milestones?: MilestoneDef[];
  milestoneTitle?: string;
  milestoneSubtitle?: string;
  legend?: LegendItem[];
}

export interface ResolvedFrame {
  index: number;
  phaseId: string | null;
  phaseIndex: number; // -1 for initial/unstarted frame, 0..phases.length-1 otherwise
  title: string;
  badgeLabel?: string;
  caption: string;
  detail: string;
  banner?: VizBanner;
  scanTitle?: string;
  scanSubtitle?: string;
  scanNote?: string;
  scanItems?: VizScanItem[];
  comparison?: VizComparison;
  verdict?: VizVerdict;
  codeTitle: string;
  codeLang: string;
  code: string;
  activeLines: number[];
  lineNote?: string;
  vars: VarWatchItem[];
  structures: VizStructure[];
  isPhaseEnd: boolean;
  capturedMilestoneId?: string;
}

export interface CompiledAlgoViz {
  title: string;
  subtitle: string;
  hint: string;
  legendNote?: string;
  toggles: ToggleSpec[];
  phases: PhaseSpec[];
  frames: ResolvedFrame[];
  milestones: MilestoneDef[];
  milestoneSnapshots: Record<string, MilestoneSnapshot>;
  milestoneTitle: string;
  milestoneSubtitle: string;
  legend: LegendItem[];
  phaseEndSteps: number[]; // step indices for "按阶段" stepping
  phaseStartSteps: number[]; // first step index of each phase
  tabs?: { id: string; label: string }[];
  scenarios?: { id: string; label: string }[];
  activeTabId?: string;
  activeScenarioId?: string;
  variants?: Record<string, CompiledAlgoViz>;
}

export type ParseAlgoVizResult =
  | { ok: true; data: CompiledAlgoViz }
  | { ok: false; error: string };
