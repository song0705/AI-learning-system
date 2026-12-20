import React, { useId, useMemo } from 'react';
import type {
  GraphNode,
  GraphStructure,
  TreeNode,
  TreeStructure,
} from '../../utils/algoViz/types';
import { getSvgEdgeStyle, getSvgNodePalette } from './theme';

interface PositionedNode {
  node: TreeNode;
  x: number;
  y: number;
  width: number;
  isPill: boolean;
}

function layoutTree(structure: TreeStructure): {
  positioned: PositionedNode[];
  width: number;
  height: number;
} {
  const nodes = structure.nodes;
  if (nodes.length === 0) {
    return { positioned: [], width: 320, height: 110 };
  }

  const byId = new Map<string, TreeNode>();
  for (const n of nodes) byId.set(n.id, n);

  const childrenMap = new Map<string, TreeNode[]>();
  const roots: TreeNode[] = [];
  for (const n of nodes) {
    if (!n.parent || !byId.has(n.parent)) {
      roots.push(n);
    } else {
      const list = childrenMap.get(n.parent) ?? [];
      list.push(n);
      childrenMap.set(n.parent, list);
    }
  }

  const isBinaryLike =
    structure.variant === 'binary' ||
    structure.variant === 'heap' ||
    structure.variant === 'rbtree' ||
    nodes.some((n) => n.side === 'left' || n.side === 'right');

  const NODE_UNIT_X = 62;
  const LEVEL_Y = 74;
  const PAD_X = 44;
  const PAD_TOP = 38;
  const PAD_BOTTOM = 38;

  const coords = new Map<string, { x: number; depth: number }>();
  let cursorX = 0;

  // Measure subtree width in logical units for multiway / forest, or inorder X for binary
  const assignBinary = (node: TreeNode, depth: number) => {
    const kids = childrenMap.get(node.id) ?? [];
    const left = kids.find((k) => k.side === 'left') ?? (kids.length >= 1 && !kids[0].side ? kids[0] : undefined);
    const right =
      kids.find((k) => k.side === 'right') ??
      (kids.length >= 2 && !kids[1].side ? kids[1] : undefined);
    const extra = kids.filter((k) => k !== left && k !== right);

    if (left) {
      assignBinary(left, depth + 1);
    } else if (right) {
      // Reserve slight left offset so single right child leans clearly right
      cursorX += 0.45;
    }

    const myX = cursorX;
    cursorX += 1;
    coords.set(node.id, { x: myX, depth });

    if (right) {
      assignBinary(right, depth + 1);
    } else if (left) {
      cursorX += 0.45;
    }

    for (const ex of extra) {
      assignBinary(ex, depth + 1);
    }
  };

  const assignMultiway = (node: TreeNode, depth: number): number => {
    const kids = childrenMap.get(node.id) ?? [];
    if (kids.length === 0) {
      const x = cursorX;
      cursorX += node.label.length > 4 ? 1.45 : 1;
      coords.set(node.id, { x, depth });
      return x;
    }
    const childXs = kids.map((k) => assignMultiway(k, depth + 1));
    const midX = (childXs[0] + childXs[childXs.length - 1]) / 2;
    coords.set(node.id, { x: midX, depth });
    return midX;
  };

  roots.forEach((root, rIdx) => {
    if (rIdx > 0) cursorX += 0.8;
    if (isBinaryLike && roots.length === 1) {
      assignBinary(root, 0);
    } else {
      assignMultiway(root, 0);
    }
  });

  // Fallback for disconnected cycles/orphans
  for (const n of nodes) {
    if (!coords.has(n.id)) {
      coords.set(n.id, { x: cursorX, depth: 0 });
      cursorX += 1;
    }
  }

  let maxX = 0;
  let maxDepth = 0;
  for (const c of coords.values()) {
    if (c.x > maxX) maxX = c.x;
    if (c.depth > maxDepth) maxDepth = c.depth;
  }

  const totalW = Math.max(360, PAD_X * 2 + Math.max(1, maxX) * NODE_UNIT_X + 24);
  const contentW = maxX * NODE_UNIT_X;
  const offsetX = (totalW - contentW) / 2;
  const totalH = Math.max(128, PAD_TOP + maxDepth * LEVEL_Y + PAD_BOTTOM + 14);

  const positioned: PositionedNode[] = nodes.map((node) => {
    const c = coords.get(node.id)!;
    const isPill = node.label.includes('|') || node.label.length > 3;
    const width = isPill ? Math.max(54, node.label.length * 10 + 18) : 38;
    return {
      node,
      x: offsetX + c.x * NODE_UNIT_X,
      y: PAD_TOP + c.depth * LEVEL_Y,
      width,
      isPill,
    };
  });

  return { positioned, width: totalW, height: totalH };
}

export const TreeView: React.FC<{
  structure: TreeStructure;
  showSub: boolean;
  isDark: boolean;
}> = ({ structure, showSub, isDark }) => {
  const layout = useMemo(() => layoutTree(structure), [structure]);
  const posById = useMemo(() => {
    const m = new Map<string, PositionedNode>();
    for (const p of layout.positioned) m.set(p.node.id, p);
    return m;
  }, [layout.positioned]);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-mono text-[12.5px] font-bold text-[#0F172A] dark:text-slate-100">
          {structure.label}
        </span>
        {structure.description && (
          <span className="text-[11.5px] text-[#64748B] dark:text-slate-400">
            {structure.description}
          </span>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-[#E2E8F0] bg-[#FAFBFD] p-2 dark:border-slate-800 dark:bg-[#0D1525]">
        {structure.nodes.length === 0 ? (
          <div className="flex h-24 items-center justify-center text-xs text-[#94A3B8] dark:text-slate-500">
            （空树）
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            style={{ width: '100%', maxWidth: `${layout.width}px`, height: 'auto', minHeight: '112px' }}
            className="mx-auto block select-none"
            role="img"
            aria-label={structure.label}
          >
            {/* Edges */}
            {layout.positioned.map(({ node, x, y }) => {
              if (!node.parent) return null;
              const parentPos = posById.get(node.parent);
              if (!parentPos) return null;
              const edgeStyle = getSvgEdgeStyle(node.edgeStyle, isDark);
              const mx = (parentPos.x + x) / 2;
              const my = (parentPos.y + y) / 2;
              return (
                <g key={`edge-${node.parent}-${node.id}`}>
                  <line
                    x1={parentPos.x}
                    y1={parentPos.y}
                    x2={x}
                    y2={y}
                    stroke={edgeStyle.stroke}
                    strokeWidth={edgeStyle.width}
                    strokeDasharray={edgeStyle.dash}
                    strokeLinecap="round"
                  />
                  {node.edgeLabel && (
                    <g>
                      <rect
                        x={mx - 11}
                        y={my - 9}
                        width={22}
                        height={18}
                        rx={5}
                        fill={isDark ? '#111B2E' : '#FFFFFF'}
                        stroke={edgeStyle.stroke}
                        strokeWidth={1}
                      />
                      <text
                        x={mx}
                        y={my + 4}
                        textAnchor="middle"
                        fontSize={11}
                        fontWeight={700}
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        fill={isDark ? '#E2E8F0' : '#334155'}
                      >
                        {node.edgeLabel}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Nodes */}
            {layout.positioned.map(({ node, x, y, width, isPill }) => {
              const pal = getSvgNodePalette(node.state, isDark);
              const hasSub =
                showSub && node.sub !== undefined && node.sub !== null && node.sub !== '';

              return (
                <g key={node.id}>
                  {node.pointer && (
                    <g transform={`translate(${x}, ${y - 29})`}>
                      <rect
                        x={-Math.max(16, node.pointer.length * 4.5 + 8)}
                        y={-9}
                        width={Math.max(32, node.pointer.length * 9 + 16)}
                        height={16}
                        rx={4}
                        fill={isDark ? '#0C4A6E' : '#E0F2FE'}
                        stroke={isDark ? '#38BDF8' : '#7DD3FC'}
                        strokeWidth={1}
                      />
                      <text
                        x={0}
                        y={2.5}
                        textAnchor="middle"
                        fontSize={10}
                        fontWeight={700}
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        fill={isDark ? '#BAE6FD' : '#0369A1'}
                      >
                        {node.pointer}
                      </text>
                    </g>
                  )}

                  {isPill ? (
                    <rect
                      x={x - width / 2}
                      y={y - 18}
                      width={width}
                      height={36}
                      rx={10}
                      fill={pal.fill}
                      stroke={pal.stroke}
                      strokeWidth={2}
                      strokeDasharray={pal.dash}
                    />
                  ) : (
                    <circle
                      cx={x}
                      cy={y}
                      r={19}
                      fill={pal.fill}
                      stroke={pal.stroke}
                      strokeWidth={2}
                      strokeDasharray={pal.dash}
                    />
                  )}

                  <text
                    x={x}
                    y={y + 4.5}
                    textAnchor="middle"
                    fontSize={13}
                    fontWeight={700}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    fill={pal.text}
                  >
                    {node.label}
                  </text>

                  {hasSub && (
                    <text
                      x={x}
                      y={y + 31}
                      textAnchor="middle"
                      fontSize={10.5}
                      fontWeight={600}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      fill={pal.sub}
                    >
                      {String(node.sub)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Weighted / Directed / Undirected Graph SVG Renderer
// ---------------------------------------------------------------------------
function resolveGraphPositions(
  nodes: GraphNode[],
  edges: GraphStructure['edges'],
  directed: boolean,
  hasRichNodes: boolean
): {
  pos: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
} {
  const pos = new Map<string, { x: number; y: number }>();
  const allHaveCoords =
    nodes.length > 0 && nodes.every((n) => typeof n.x === 'number' && typeof n.y === 'number');
  const padX = hasRichNodes ? 68 : 56;
  const padY = hasRichNodes ? 56 : 48;

  if (allHaveCoords) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x!);
      maxX = Math.max(maxX, n.x!);
      minY = Math.min(minY, n.y!);
      maxY = Math.max(maxY, n.y!);
    }
    const width = Math.max(460, maxX - minX + padX * 2);
    const height = Math.max(hasRichNodes ? 260 : 210, maxY - minY + padY * 2);
    const shiftX = padX - minX + (width - (maxX - minX + padX * 2)) / 2;
    const shiftY = padY - minY + (height - (maxY - minY + padY * 2)) / 2;
    for (const n of nodes) {
      pos.set(n.id, { x: n.x! + shiftX, y: n.y! + shiftY });
    }
    return { pos, width, height };
  }

  // Left-to-right layered DAG layout for directed acyclic graphs without explicit coords
  if (directed && nodes.length >= 2) {
    const indeg = new Map<string, number>();
    const adj = new Map<string, string[]>();
    const layer = new Map<string, number>();
    for (const n of nodes) {
      indeg.set(n.id, 0);
      adj.set(n.id, []);
      layer.set(n.id, 0);
    }
    for (const e of edges) {
      if (!indeg.has(e.from) || !indeg.has(e.to) || e.from === e.to) continue;
      adj.get(e.from)!.push(e.to);
      indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    }
    const queue: string[] = [];
    for (const [id, d] of indeg.entries()) {
      if (d === 0) queue.push(id);
    }
    let visited = 0;
    while (queue.length > 0) {
      const u = queue.shift()!;
      visited += 1;
      const ul = layer.get(u) ?? 0;
      for (const v of adj.get(u) ?? []) {
        if ((layer.get(v) ?? 0) < ul + 1) layer.set(v, ul + 1);
        const nd = (indeg.get(v) ?? 1) - 1;
        indeg.set(v, nd);
        if (nd === 0) queue.push(v);
      }
    }
    if (visited === nodes.length) {
      const cols = new Map<number, GraphNode[]>();
      let maxCol = 0;
      for (const n of nodes) {
        const c = layer.get(n.id) ?? 0;
        maxCol = Math.max(maxCol, c);
        const list = cols.get(c) ?? [];
        list.push(n);
        cols.set(c, list);
      }
      const maxRows = Math.max(...Array.from(cols.values()).map((r) => r.length), 1);
      const colGap = hasRichNodes ? 168 : 140;
      const rowGap = hasRichNodes ? 124 : 96;
      const width = Math.max(460, padX * 2 + maxCol * colGap);
      const height = Math.max(hasRichNodes ? 260 : 210, padY * 2 + (maxRows - 1) * rowGap);
      const startX = (width - maxCol * colGap) / 2;
      for (let c = 0; c <= maxCol; c += 1) {
        const list = cols.get(c) ?? [];
        const spanY = (list.length - 1) * rowGap;
        const startY = (height - spanY) / 2;
        list.forEach((n, rIdx) => {
          pos.set(n.id, { x: startX + c * colGap, y: startY + rIdx * rowGap });
        });
      }
      return { pos, width, height };
    }
  }

  const width = 560;
  const height = hasRichNodes ? 290 : 250;
  const cx = width / 2;
  const cy = height / 2;
  const rx = 200;
  const ry = hasRichNodes ? 96 : 82;
  nodes.forEach((n, idx) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * idx) / Math.max(1, nodes.length);
    pos.set(n.id, {
      x: cx + rx * Math.cos(angle),
      y: cy + ry * Math.sin(angle),
    });
  });
  return { pos, width, height };
}

export const GraphView: React.FC<{
  structure: GraphStructure;
  showSub: boolean;
  isDark: boolean;
}> = ({ structure, showSub, isDark }) => {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
  const hasRichNodes = useMemo(
    () => structure.nodes.some((n) => n.value !== undefined || n.meta !== undefined),
    [structure.nodes]
  );
  const layout = useMemo(
    () =>
      resolveGraphPositions(
        structure.nodes,
        structure.edges,
        Boolean(structure.directed),
        hasRichNodes
      ),
    [structure.nodes, structure.edges, structure.directed, hasRichNodes]
  );

  const edgeDirSet = useMemo(() => {
    const s = new Set<string>();
    for (const e of structure.edges) s.add(`${e.from}->${e.to}`);
    return s;
  }, [structure.edges]);

  const nodeR = hasRichNodes ? 33 : 22;

  return (
    <div className="space-y-1.5">
      {(structure.label || structure.description) && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {structure.label && (
            <span className="font-mono text-[12.5px] font-bold text-[#0F172A] dark:text-slate-100">
              {structure.label}
            </span>
          )}
          {structure.description && (
            <span className="text-[11.5px] text-[#64748B] dark:text-slate-400">
              {structure.description}
            </span>
          )}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-[#E2E8F0] bg-[#FAFBFD] p-2.5 dark:border-slate-800 dark:bg-[#0D1525]">
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          style={{
            width: '100%',
            maxWidth: `${layout.width}px`,
            height: 'auto',
            minHeight: hasRichNodes ? '248px' : '176px',
          }}
          className="mx-auto block select-none"
          role="img"
          aria-label={structure.label || '图结构演示'}
        >
          {structure.directed && (
            <defs>
              {(['default', 'read', 'write', 'done', 'compare', 'swap', 'rejected'] as const).map(
                (st) => {
                  const style = getSvgEdgeStyle(st, isDark);
                  return (
                    <marker
                      key={st}
                      id={`arrow-${uid}-${st}`}
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="6.5"
                      markerHeight="6.5"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={style.stroke} />
                    </marker>
                  );
                }
              )}
            </defs>
          )}

          {/* Edges */}
          {structure.edges.map((edge, idx) => {
            const p1 = layout.pos.get(edge.from);
            const p2 = layout.pos.get(edge.to);
            if (!p1 || !p2) return null;

            const dx = p2.x - p1.x;
            const dy = p2.y - p1.y;
            const dist = Math.hypot(dx, dy) || 1;
            const ux = dx / dist;
            const uy = dy / dist;

            const isBidirectional =
              Boolean(structure.directed) && edgeDirSet.has(`${edge.to}->${edge.from}`);
            const curveOffset = isBidirectional ? 22 : 0;

            const sx = p1.x + ux * nodeR;
            const sy = p1.y + uy * nodeR;
            const ex = p2.x - ux * (nodeR + (structure.directed ? 5 : 0));
            const ey = p2.y - uy * (nodeR + (structure.directed ? 5 : 0));

            const nx = -uy;
            const ny = ux;
            const cx = (sx + ex) / 2 + nx * curveOffset;
            const cy = (sy + ey) / 2 + ny * curveOffset;

            const labelX = (sx + 2 * cx + ex) / 4;
            const labelY = (sy + 2 * cy + ey) / 4;

            const edgeStateKey =
              edge.state &&
              ['read', 'write', 'done', 'compare', 'swap', 'rejected'].includes(edge.state)
                ? edge.state
                : 'default';
            const edgeStyle = getSvgEdgeStyle(
              edge.dashed ? 'dashed' : edgeStateKey,
              isDark
            );
            const weightText =
              edge.label ??
              (edge.weight !== undefined && edge.weight !== null ? String(edge.weight) : '');
            const badgeW = Math.max(26, weightText.length * 8 + 14);
            const badgeH = 22;

            return (
              <g key={edge.id || `${edge.from}-${edge.to}-${idx}`}>
                <path
                  d={`M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`}
                  fill="none"
                  stroke={edgeStyle.stroke}
                  strokeWidth={edgeStyle.width}
                  strokeDasharray={edgeStyle.dash}
                  strokeLinecap="round"
                  markerEnd={structure.directed ? `url(#arrow-${uid}-${edgeStateKey})` : undefined}
                />
                {weightText && (
                  <g transform={`translate(${labelX}, ${labelY})`}>
                    <rect
                      x={-badgeW / 2}
                      y={-badgeH / 2}
                      width={badgeW}
                      height={badgeH}
                      rx={11}
                      fill={
                        edgeStateKey === 'rejected'
                          ? isDark
                            ? '#450A0A'
                            : '#FEF2F2'
                          : edgeStateKey === 'write' || edgeStateKey === 'done'
                          ? isDark
                            ? '#064E3B'
                            : '#ECFDF5'
                          : isDark
                          ? '#111B2E'
                          : '#FFFFFF'
                      }
                      stroke={
                        edgeStateKey === 'default'
                          ? isDark
                            ? '#334155'
                            : '#CBD5E1'
                          : edgeStyle.stroke
                      }
                      strokeWidth={edgeStateKey === 'default' ? 1.1 : 1.5}
                      strokeDasharray={edgeStateKey === 'rejected' ? '3 2' : undefined}
                    />
                    <text
                      x={0}
                      y={4}
                      textAnchor="middle"
                      fontSize={11}
                      fontWeight={700}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      fill={
                        edgeStateKey === 'default'
                          ? isDark
                            ? '#E2E8F0'
                            : '#0F172A'
                          : edgeStyle.stroke
                      }
                    >
                      {weightText}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Nodes */}
          {structure.nodes.map((node) => {
            const pt = layout.pos.get(node.id);
            if (!pt) return null;
            const pal = getSvgNodePalette(node.state, isDark);
            const hasSub =
              !hasRichNodes &&
              showSub &&
              node.sub !== undefined &&
              node.sub !== null &&
              node.sub !== '';
            const showRing =
              node.state === 'write' ||
              node.state === 'rejected' ||
              node.state === 'active';
            const valueText =
              node.value !== undefined && node.value !== null ? String(node.value) : '∞';
            const metaText =
              node.meta !== undefined && node.meta !== null ? String(node.meta) : '';

            return (
              <g key={node.id}>
                {node.pointer && (
                  <g transform={`translate(${pt.x}, ${pt.y - nodeR - 14})`}>
                    <rect
                      x={-Math.max(14, node.pointer.length * 4.5 + 7)}
                      y={-9}
                      width={Math.max(28, node.pointer.length * 9 + 14)}
                      height={16}
                      rx={4}
                      fill={isDark ? '#0C4A6E' : '#E0F2FE'}
                      stroke={isDark ? '#38BDF8' : '#7DD3FC'}
                      strokeWidth={1}
                    />
                    <text
                      x={0}
                      y={2.5}
                      textAnchor="middle"
                      fontSize={10}
                      fontWeight={700}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      fill={isDark ? '#BAE6FD' : '#0369A1'}
                    >
                      {node.pointer}
                    </text>
                  </g>
                )}

                {showRing && (
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={nodeR + 4.5}
                    fill="none"
                    stroke={pal.stroke}
                    strokeOpacity={0.28}
                    strokeWidth={3}
                    strokeDasharray={node.state === 'rejected' ? '5 3' : undefined}
                  />
                )}

                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={nodeR}
                  fill={pal.fill}
                  stroke={pal.stroke}
                  strokeWidth={2.4}
                  strokeDasharray={pal.dash}
                />

                {hasRichNodes ? (
                  <>
                    <text
                      x={pt.x}
                      y={pt.y - (metaText ? 12 : 7)}
                      textAnchor="middle"
                      fontSize={12.5}
                      fontWeight={800}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      fill={pal.text}
                    >
                      {node.label ?? node.id}
                    </text>
                    <text
                      x={pt.x}
                      y={pt.y + (metaText ? 5 : 11)}
                      textAnchor="middle"
                      fontSize={13.5}
                      fontWeight={700}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      fill={pal.text}
                    >
                      {valueText}
                    </text>
                    {metaText && (
                      <text
                        x={pt.x}
                        y={pt.y + 19}
                        textAnchor="middle"
                        fontSize={10}
                        fontWeight={600}
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        fill={pal.sub}
                      >
                        {metaText}
                      </text>
                    )}
                  </>
                ) : (
                  <>
                    <text
                      x={pt.x}
                      y={pt.y + 4.5}
                      textAnchor="middle"
                      fontSize={13.5}
                      fontWeight={700}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      fill={pal.text}
                    >
                      {node.label ?? node.id}
                    </text>
                    {hasSub && (
                      <text
                        x={pt.x}
                        y={pt.y + nodeR + 14}
                        textAnchor="middle"
                        fontSize={10.5}
                        fontWeight={600}
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        fill={pal.sub}
                      >
                        {String(node.sub)}
                      </text>
                    )}
                  </>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
