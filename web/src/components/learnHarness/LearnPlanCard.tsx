import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  layoutLearnPlanDag,
  parseLearnPlan,
  type LearnPlanNode,
  type ParsedLearnPlan,
} from '../../utils/learnHarness';
import { useLearnHarness } from './LearnHarnessContext';

function wrapSvgTitle(title: string, maxPerLine = 10): string[] {
  const clean = title.trim();
  if (clean.length <= maxPerLine) return [clean];
  const line1 = clean.slice(0, maxPerLine);
  const rest = clean.slice(maxPerLine);
  if (rest.length <= maxPerLine) return [line1, rest];
  return [line1, `${rest.slice(0, maxPerLine - 1)}…`];
}

function getOrderedPlanStages(plan: ParsedLearnPlan): {
  stages: { phase: number; nodes: LearnPlanNode[] }[];
  orderedNodes: LearnPlanNode[];
} {
  const layout = layoutLearnPlanDag(plan);
  const sorted = [...layout.boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const stages: { phase: number; nodes: LearnPlanNode[] }[] = [];
  let lastY: number | null = null;
  for (const box of sorted) {
    if (lastY === null || Math.abs(box.y - lastY) > 4) {
      stages.push({ phase: stages.length + 1, nodes: [box.node] });
      lastY = box.y;
    } else {
      stages[stages.length - 1].nodes.push(box.node);
    }
  }
  return { stages, orderedNodes: stages.flatMap((g) => g.nodes) };
}

function statusGlyph(status: LearnPlanNode['status']): string {
  if (status === 'done') return '✓';
  if (status === 'current') return '▸';
  return '○';
}

function statusText(status: LearnPlanNode['status']): string {
  if (status === 'done') return '已掌握';
  if (status === 'current') return '当前';
  return '待学';
}

export const LearnPlanDagView: React.FC<{
  plan: ParsedLearnPlan;
  isDark: boolean;
  onFocusNode?: (node: { id: string; title: string }) => void;
  selectedId?: string | null;
  compact?: boolean;
  fullLabels?: boolean;
  hint?: string;
}> = ({
  plan,
  onFocusNode,
  selectedId = null,
  compact = false,
  fullLabels = false,
  hint,
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const layout = useMemo(() => layoutLearnPlanDag(plan), [plan]);

  const doneCount = plan.nodes.filter((n) => n.status === 'done').length;
  const viewPadY = fullLabels ? 10 : 0;

  return (
    <div className="space-y-2">
      {!fullLabels && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="truncate text-xs font-semibold text-ink">
            {plan.goal || '学习路线图'}
          </span>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-3">
            {doneCount}/{plan.nodes.length}
          </span>
        </div>
      )}

      <div
        className={`${
          fullLabels ? 'overflow-auto' : 'overflow-x-auto'
        } rounded border border-line bg-paper p-2`}
      >
        <svg
          viewBox={`0 ${-viewPadY} ${layout.width} ${layout.height + viewPadY * 2}`}
          style={
            fullLabels
              ? {
                  width: `${layout.width}px`,
                  height: `${layout.height + viewPadY * 2}px`,
                  maxWidth: 'none',
                }
              : {
                  width: '100%',
                  maxWidth: `${layout.width}px`,
                  height: 'auto',
                  minHeight: compact ? '96px' : '116px',
                }
          }
          className={`${fullLabels ? '' : 'mx-auto '}block select-none`}
          role="img"
          aria-label={plan.goal || '学习路线图'}
        >
          <defs>
            <marker
              id={`plan-arrow-${uid}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path
                d="M 0 1.5 L 9 5 L 0 8.5 z"
                style={{ fill: 'rgb(var(--c-ink-3))' }}
              />
            </marker>
          </defs>

          {layout.edges.map(({ from, to }, idx) => {
            const x1 = from.x + from.width / 2;
            const y1 = from.y + from.height + (fullLabels ? 7 : 0);
            const x2 = to.x + to.width / 2;
            const y2 = to.y - (fullLabels ? 9 : 2);
            const midY = (y1 + y2) / 2;
            const isDone = from.node.status === 'done' && to.node.status === 'done';
            return (
              <path
                key={idx}
                d={`M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`}
                fill="none"
                style={{
                  stroke: isDone ? 'rgb(var(--c-ink-3))' : 'rgb(var(--c-line-strong))',
                }}
                strokeWidth={isDone ? 1.5 : 1.25}
                markerEnd={`url(#plan-arrow-${uid})`}
              />
            );
          })}

          {layout.boxes.map(({ node, x, y, width, height }) => {
            const isSelected = selectedId !== null && node.id === selectedId;
            const lines = fullLabels
              ? wrapSvgTitle(node.title, 10)
              : [node.title.length > 10 ? `${node.title.slice(0, 9)}…` : node.title];
            const isTwoLine = fullLabels && lines.length > 1;
            const rectY = isTwoLine ? y - 7 : y;
            const rectH = isTwoLine ? height + 14 : height;
            const cy = rectY + rectH / 2;

            const strokeCss =
              isSelected || node.status === 'current'
                ? 'rgb(var(--c-accent))'
                : node.status === 'done'
                ? 'rgb(var(--c-ink-3))'
                : 'rgb(var(--c-line-strong))';
            const fillCss = isSelected
              ? 'rgb(var(--c-selected))'
              : 'rgb(var(--c-panel))';
            const textCss =
              isSelected || node.status === 'current'
                ? 'rgb(var(--c-ink))'
                : 'rgb(var(--c-ink-2))';
            const glyphCss =
              isSelected || node.status === 'current'
                ? 'rgb(var(--c-accent))'
                : 'rgb(var(--c-ink-3))';

            return (
              <g
                key={node.id}
                onClick={onFocusNode ? () => onFocusNode({ id: node.id, title: node.title }) : undefined}
                style={{ cursor: onFocusNode ? 'pointer' : 'default' }}
                data-plan-svg-node={node.id}
              >
                <title>{`${node.title}（${statusText(node.status)}）`}</title>
                <rect
                  x={x}
                  y={rectY}
                  width={width}
                  height={rectH}
                  rx={6}
                  style={{ fill: fillCss, stroke: strokeCss }}
                  strokeWidth={isSelected ? 2 : node.status === 'current' ? 1.6 : 1.15}
                />
                <text
                  x={x + 12}
                  y={cy + 4}
                  fontSize={11}
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  style={{ fill: glyphCss }}
                >
                  {statusGlyph(node.status)}
                </text>
                <text
                  x={x + 25}
                  y={isTwoLine ? cy - 3.5 : cy + 4}
                  fontSize={11.5}
                  fontWeight={isSelected || node.status === 'current' ? 600 : 500}
                  fontFamily='Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif'
                  style={{ fill: textCss }}
                >
                  {isTwoLine ? (
                    <>
                      <tspan x={x + 25} dy="0">{lines[0]}</tspan>
                      <tspan x={x + 25} dy="14">{lines[1]}</tspan>
                    </>
                  ) : (
                    lines[0]
                  )}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {onFocusNode && hint && (
        <div className="text-[11px] text-ink-3">{hint}</div>
      )}
    </div>
  );
};

export const LearnPlanCard: React.FC<{ source: string; isDark: boolean }> = React.memo(
  ({ source }) => {
    const ctx = useLearnHarness();
    const parsed = useMemo(() => parseLearnPlan(source), [source]);
    if (!parsed.ok) {
      return (
        <div className="not-prose my-3 border-l-2 border-warn/70 py-1 pl-3 text-xs text-ink-2">
          学习路线图解析失败：{parsed.error}
        </div>
      );
    }

    // Prefer live thread plan status when IDs align
    const livePlan = ctx.learningPlan;
    const planToRender: ParsedLearnPlan =
      livePlan && livePlan.nodes.length === parsed.data.nodes.length
        ? {
            ...parsed.data,
            nodes: parsed.data.nodes.map((n) => {
              const liveNode = livePlan.nodes.find((ln) => ln.id === n.id);
              return liveNode ? { ...n, status: liveNode.status } : n;
            }),
          }
        : parsed.data;

    const { orderedNodes } = getOrderedPlanStages(planToRender);
    const doneCount = planToRender.nodes.filter((n) => n.status === 'done').length;

    return (
      <div
        data-testid="learn-plan-card"
        className="not-prose my-3 border-y border-line py-2.5"
      >
        <div className="mb-2 flex items-baseline justify-between gap-2 text-[12px]">
          <strong className="min-w-0 truncate font-semibold text-ink">
            {planToRender.goal || '学习路线图'}
          </strong>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-3">
            {doneCount}/{planToRender.nodes.length}
          </span>
        </div>

        <ul className="m-0 list-none space-y-0.5 p-0">
          {orderedNodes.map((node, idx) => {
            const isCurr = node.status === 'current';
            return (
              <li key={node.id}>
                <button
                  type="button"
                  data-plan-node={node.id}
                  onClick={() => ctx.onFocusPlanNode?.({ id: node.id, title: node.title })}
                  className={`flex w-full items-baseline gap-2 rounded px-1.5 py-1 text-left text-[12.5px] transition hover:bg-muted ${
                    isCurr ? 'font-semibold text-ink' : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  <span
                    className={`w-3 shrink-0 text-center font-mono text-[11.5px] ${
                      isCurr ? 'text-accent' : 'text-ink-3'
                    }`}
                  >
                    {statusGlyph(node.status)}
                  </span>
                  <span className="w-4 shrink-0 font-mono text-[11px] tabular-nums text-ink-3">
                    {idx + 1}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{node.title}</span>
                  {node.status !== 'pending' && (
                    <span className="shrink-0 text-[11px] font-normal text-ink-3">
                      {statusText(node.status)}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }
);
LearnPlanCard.displayName = 'LearnPlanCard';

export const LearnPlanPopover: React.FC<{
  plan: ParsedLearnPlan;
  isDark: boolean;
  onClose: () => void;
  onFocusNode?: (node: { id: string; title: string }) => void;
  onFillComposer?: (node: { id: string; title: string }) => void;
  sendDisabled?: boolean;
}> = ({
  plan,
  isDark,
  onClose,
  onFocusNode,
  onFillComposer,
  sendDisabled = false,
}) => {
  const [view, setView] = useState<'steps' | 'graph'>('steps');
  const selectedRowRef = useRef<HTMLButtonElement | null>(null);

  const { stages, prereqMap, counts, pct, defaultSelectedId, orderedNodes } = useMemo(() => {
    const { stages: grouped, orderedNodes: ordered } = getOrderedPlanStages(plan);
    const titleById = new Map(plan.nodes.map((n) => [n.id, n.title]));
    const prereqs = new Map<string, string[]>();
    for (const e of plan.edges) {
      const fromTitle = titleById.get(e.from);
      if (!fromTitle) continue;
      const arr = prereqs.get(e.to) ?? [];
      if (!arr.includes(fromTitle)) arr.push(fromTitle);
      prereqs.set(e.to, arr);
    }

    const done = plan.nodes.filter((n) => n.status === 'done').length;
    const current = plan.nodes.filter((n) => n.status === 'current').length;
    const pending = plan.nodes.length - done - current;
    const total = plan.nodes.length;
    const progressPct = total > 0 ? Math.round((done / total) * 100) : 0;

    const currentNode = ordered.find((n) => n.status === 'current') ?? null;
    const firstPending = ordered.find((n) => n.status === 'pending') ?? null;
    const defId = (currentNode ?? firstPending ?? ordered[0])?.id ?? null;

    return {
      stages: grouped,
      prereqMap: prereqs,
      counts: { done, current, pending, total },
      pct: progressPct,
      defaultSelectedId: defId,
      orderedNodes: ordered,
    };
  }, [plan]);

  const [selectedId, setSelectedId] = useState<string | null>(defaultSelectedId);

  useEffect(() => {
    if (!selectedId || !orderedNodes.some((n) => n.id === selectedId)) {
      setSelectedId(defaultSelectedId);
    }
  }, [defaultSelectedId, orderedNodes, selectedId]);

  const selectedNode =
    orderedNodes.find((n) => n.id === selectedId) ?? orderedNodes[0] ?? null;

  useEffect(() => {
    if (view !== 'steps') return;
    selectedRowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [view]);

  const handleFill = () => {
    if (!selectedNode || !onFillComposer) return;
    onFillComposer({ id: selectedNode.id, title: selectedNode.title });
    onClose();
  };

  const handleStartNow = () => {
    if (!selectedNode || !onFocusNode || sendDisabled) return;
    onFocusNode({ id: selectedNode.id, title: selectedNode.title });
    onClose();
  };

  const allDone = counts.total > 0 && counts.done === counts.total;

  return (
    <div
      role="dialog"
      aria-label="当前学习路线图"
      data-testid="learn-plan-popover"
      className="absolute right-3 top-full z-40 mt-1.5 flex max-h-[min(74vh,660px)] w-[440px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-md border border-line-strong bg-panel shadow-pop"
    >
      {/* Fixed Header */}
      <div className="shrink-0 border-b border-line px-4 pt-3">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 flex-1 line-clamp-2 text-[13.5px] font-semibold leading-snug text-ink">
            {plan.goal || '学习路线图'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭路线图"
            className="shrink-0 rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Plain monochrome progress summary + 2px hairline progress bar */}
        <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-ink-3">
          <span>
            已掌握 {counts.done} · 学习中 {counts.current} · 待学 {counts.pending}
          </span>
          <span className="font-mono tabular-nums">
            {counts.done}/{counts.total} · {pct}%
          </span>
        </div>
        <div className="mt-1.5 h-[2px] w-full overflow-hidden bg-line">
          <div
            className="h-full bg-ink transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>

        {/* Underline View Switcher: 步骤 | 依赖图 */}
        <div
          role="tablist"
          aria-label="路线图视图切换"
          className="mt-2 flex items-stretch gap-4"
        >
          {([
            ['steps', '步骤'],
            ['graph', '依赖图'],
          ] as const).map(([key, label]) => {
            const active = view === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`learn-plan-tab-${key}`}
                onClick={() => setView(key)}
                className={`-mb-px border-b-[1.5px] py-2 text-[12px] transition ${
                  active
                    ? 'border-accent font-semibold text-ink'
                    : 'border-transparent font-medium text-ink-3 hover:text-ink-2'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        {view === 'steps' ? (
          <div className="space-y-3" data-testid="learn-plan-steps">
            {stages.map((stage) => (
              <div key={stage.phase}>
                <div className="flex items-center justify-between gap-2 px-4 py-1 text-[11px] text-ink-3">
                  <span>第 {stage.phase} 阶段</span>
                  {stage.nodes.length > 1 && <span>并行 {stage.nodes.length} 项</span>}
                </div>

                <div>
                  {stage.nodes.map((node) => {
                    const prereqs = prereqMap.get(node.id) ?? [];
                    const isSelected = selectedNode?.id === node.id;
                    const isCurr = node.status === 'current';

                    return (
                      <button
                        key={node.id}
                        ref={isSelected ? selectedRowRef : undefined}
                        type="button"
                        data-testid="learn-plan-node-row"
                        data-selected={isSelected ? 'true' : 'false'}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedId(node.id)}
                        className={`flex w-full items-baseline gap-2.5 border-l-2 py-2 pl-3.5 pr-4 text-left transition ${
                          isSelected
                            ? 'border-accent bg-selected text-ink'
                            : 'border-transparent hover:bg-muted'
                        }`}
                      >
                        <span
                          className={`w-3 shrink-0 text-center font-mono text-[11.5px] ${
                            isSelected || isCurr ? 'text-accent' : 'text-ink-3'
                          }`}
                        >
                          {statusGlyph(node.status)}
                        </span>

                        <span className="min-w-0 flex-1">
                          <span
                            data-testid="learn-plan-node-title"
                            className={`block break-words text-[13px] leading-snug ${
                              isSelected || isCurr
                                ? 'font-semibold text-ink'
                                : 'font-medium text-ink-2'
                            }`}
                          >
                            {node.title}
                          </span>
                          {prereqs.length > 0 && (
                            <span className="mt-0.5 block text-[11px] leading-snug text-ink-3">
                              前置：{prereqs.join('、')}
                            </span>
                          )}
                        </span>

                        <span className="shrink-0 text-[11px] text-ink-3">
                          {statusText(node.status)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div data-testid="learn-plan-graph" className="px-4 py-1">
            <LearnPlanDagView
              plan={plan}
              isDark={isDark}
              fullLabels
              selectedId={selectedNode?.id ?? null}
              onFocusNode={(node) => setSelectedId(node.id)}
            />
          </div>
        )}
      </div>

      {/* Fixed Selected-Node Action Footer */}
      {(onFocusNode || onFillComposer) && (
        <div
          data-testid="learn-plan-footer"
          className="shrink-0 space-y-2 border-t border-line bg-paper px-4 py-2.5"
        >
          {allDone && (
            <div className="text-[11px] text-ink-3">
              全部已掌握
            </div>
          )}

          {selectedNode && (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-1.5">
                  <span className="shrink-0 text-[11px] text-ink-3">已选：</span>
                  <span
                    data-testid="learn-plan-selected-title"
                    className="truncate text-[12px] font-semibold text-ink"
                  >
                    {selectedNode.title}
                  </span>
                </div>
                {(prereqMap.get(selectedNode.id) ?? []).length > 0 && (
                  <p className="mt-0.5 truncate text-[11px] text-ink-3">
                    前置：{(prereqMap.get(selectedNode.id) ?? []).join('、')}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {onFillComposer && (
                  <button
                    type="button"
                    data-testid="learn-plan-fill-btn"
                    onClick={handleFill}
                    className="inline-flex h-7 items-center rounded px-2 text-[12px] font-medium text-ink-2 transition hover:bg-muted hover:text-ink"
                  >
                    填入输入框
                  </button>
                )}
                {onFocusNode && (
                  <button
                    type="button"
                    disabled={sendDisabled}
                    data-testid="learn-plan-start-btn"
                    onClick={handleStartNow}
                    className="inline-flex h-7 items-center rounded bg-solid px-2.5 text-[12px] font-medium text-solid-fg transition hover:bg-solid-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    开始学这个
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
