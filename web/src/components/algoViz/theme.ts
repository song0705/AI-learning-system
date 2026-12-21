import type { CellState, PointerColor } from '../../utils/algoViz/types';

/**
 * Warm-paper semantic palette for algo-viz.
 * Only 4 semantic hues (accent=读, warn=写/当前, ok=完成, bad=冲突) + neutral ink/line.
 * No glow rings, no gradients, no saturated fills: state is carried by a 1.5px border
 * and a very light tint so the diagram reads like a textbook figure.
 */
export function getCellToneClass(state: CellState | undefined): string {
  switch (state) {
    case 'read':
      return 'border-accent bg-accent/[0.07] text-accent';
    case 'write':
    case 'active':
      return 'border-warn bg-warn/[0.08] text-warn';
    case 'compare':
      return 'border-dashed border-accent bg-panel text-accent';
    case 'swap':
    case 'rejected':
      return 'border-dashed border-bad bg-bad/[0.06] text-bad';
    case 'done':
      return 'border-ok/70 bg-ok/[0.07] text-ok';
    case 'empty':
      return 'border-dashed border-line-strong bg-transparent text-ink-3';
    case 'stale':
      return 'border-dashed border-line-strong bg-transparent text-ink-3 line-through decoration-ink-3/60';
    case 'default':
    default:
      return 'border-line-strong bg-panel text-ink';
  }
}

export function getPointerBadgeClass(color: PointerColor | undefined): string {
  switch (color) {
    case 'orange':
      return 'bg-transparent text-warn border-warn/50';
    case 'emerald':
      return 'bg-transparent text-ok border-ok/50';
    case 'rose':
      return 'bg-transparent text-bad border-bad/50';
    case 'slate':
    case 'violet':
      return 'bg-transparent text-ink-2 border-line-strong';
    case 'blue':
    default:
      return 'bg-transparent text-accent border-accent/50';
  }
}

type NodePalette = { fill: string; stroke: string; text: string; sub: string; dash?: string };

const LIGHT = {
  panel: '#FFFFFF',
  paper: '#F4F2ED',
  ink: '#1F1F1F',
  ink2: '#5F5E5A',
  ink3: '#9A9893',
  line: '#D5D2CA',
  accent: '#2B5797',
  accentTint: '#F0F3F8',
  warn: '#9A5B2E',
  warnTint: '#F8F1EA',
  ok: '#3F7D58',
  okTint: '#EFF5F1',
  bad: '#B23B3B',
  badTint: '#FAEFED',
};

const DARK = {
  panel: '#24231F',
  paper: '#1B1A17',
  ink: '#E8E6E1',
  ink2: '#A6A39B',
  ink3: '#75726B',
  line: '#47443C',
  accent: '#8FB3E8',
  accentTint: '#2A2F38',
  warn: '#D79A6B',
  warnTint: '#352B22',
  ok: '#7FB894',
  okTint: '#26302A',
  bad: '#C85C5C',
  badTint: '#362322',
};

export function getVizInk(isDark: boolean) {
  return isDark ? DARK : LIGHT;
}

export function getSvgNodePalette(state: CellState | undefined, isDark: boolean): NodePalette {
  const c = isDark ? DARK : LIGHT;
  switch (state) {
    case 'read':
      return { fill: c.accentTint, stroke: c.accent, text: c.ink, sub: c.accent };
    case 'write':
    case 'active':
      return { fill: c.warnTint, stroke: c.warn, text: c.ink, sub: c.warn };
    case 'compare':
      return { fill: c.panel, stroke: c.accent, text: c.ink, sub: c.accent, dash: '4 3' };
    case 'swap':
    case 'rejected':
      return { fill: c.badTint, stroke: c.bad, text: c.ink, sub: c.bad, dash: '4 3' };
    case 'done':
      return { fill: c.okTint, stroke: c.ok, text: c.ink, sub: c.ok };
    case 'empty':
    case 'stale':
      return { fill: c.paper, stroke: c.line, text: c.ink3, sub: c.ink3, dash: '4 3' };
    default:
      return { fill: c.panel, stroke: c.line, text: c.ink, sub: c.ink2 };
  }
}

export function getSvgEdgeStyle(
  state: string | undefined,
  isDark: boolean
): { stroke: string; width: number; dash?: string } {
  const c = isDark ? DARK : LIGHT;
  switch (state) {
    case 'red':
    case 'swap':
      return { stroke: c.bad, width: 2 };
    case 'rejected':
      return { stroke: c.bad, width: 1.6, dash: '5 4' };
    case 'read':
    case 'compare':
      return { stroke: c.accent, width: 2 };
    case 'write':
    case 'active':
      return { stroke: c.warn, width: 2.2 };
    case 'done':
      return { stroke: c.ok, width: 2.2 };
    case 'dashed':
    case 'stale':
      return { stroke: c.line, width: 1.2, dash: '4 4' };
    default:
      return { stroke: isDark ? '#6B675E' : '#B5B1A8', width: 1.3 };
  }
}
