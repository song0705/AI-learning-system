import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';
import { parseAlgoVizBlock, resolveNavStep } from '../../utils/algoViz/engine';
import type {
  CompiledAlgoViz,
  LegendItem,
  VizStructure,
} from '../../utils/algoViz/types';
import { ArrayView } from './ArrayView';
import { LinearView } from './LinearView';
import { MatrixView } from './MatrixView';
import { GraphView, TreeView } from './TreeGraphView';

interface AlgoVizBlockProps {
  source: string;
  isDark: boolean;
}

const SPEEDS = [
  { label: '0.75x', ms: 1350 },
  { label: '1x', ms: 900 },
  { label: '1.5x', ms: 580 },
  { label: '2x', ms: 360 },
] as const;

function LegendSwatch({ state, shape }: { state: LegendItem['state']; shape?: LegendItem['shape'] }) {
  if (shape === 'circle' || shape === 'dashed_circle') {
    const circleCls =
      state === 'empty'
        ? 'border-line-strong bg-paper'
        : state === 'read'
        ? 'border-accent bg-accent/[0.07]'
        : state === 'done'
        ? 'border-ok bg-ok/[0.08]'
        : state === 'active'
        ? 'border-warn bg-warn/[0.08]'
        : state === 'write'
        ? 'border-warn bg-warn/[0.08]'
        : state === 'rejected'
        ? 'border-dashed border-bad bg-bad/[0.07]'
        : 'border-line-strong bg-panel';
    return (
      <span
        className={`inline-block h-3 w-3 shrink-0 rounded-full border-[1.5px] ${
          shape === 'dashed_circle' ? 'border-dashed' : ''
        } ${circleCls}`}
      />
    );
  }
  switch (state) {
    case 'read':
      return (
        <span className="inline-block h-3 w-3 shrink-0 rounded border-[1.5px] border-accent bg-accent/[0.07]" />
      );
    case 'write':
      return (
        <span className="inline-block h-3 w-3 shrink-0 rounded border-[1.5px] border-warn bg-warn/[0.08]" />
      );
    case 'compare':
      return (
        <span className="inline-block h-3 w-3 shrink-0 rounded border-[1.5px] border-dashed border-accent bg-panel" />
      );
    case 'swap':
      return (
        <span className="inline-block h-3 w-3 shrink-0 rounded border-[1.5px] border-bad bg-bad/[0.07]" />
      );
    case 'rejected':
      return (
        <span className="inline-block h-3 w-3 shrink-0 rounded-full border-[1.5px] border-dashed border-bad bg-bad/[0.07]" />
      );
    case 'done':
      return (
        <span className="inline-block h-3 w-3 shrink-0 rounded border-[1.5px] border-ok bg-ok/[0.08]" />
      );
    case 'active':
      return (
        <span className="inline-block h-3 w-3 shrink-0 rounded border-[1.5px] border-warn bg-warn/[0.08]" />
      );
    case 'stale':
    case 'empty':
      return (
        <span className="inline-block h-3 w-3 shrink-0 rounded border-[1.5px] border-dashed border-line-strong bg-paper" />
      );
    case 'red_edge':
      return (
        <span className="inline-block h-0.5 w-4 shrink-0 rounded-full bg-bad" />
      );
    case 'sub':
    default:
      return (
        <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center rounded border border-line-strong bg-panel font-mono text-[8px] text-ink-3">
          0
        </span>
      );
  }
}

function renderStructure(
  structure: VizStructure,
  showSub: boolean,
  isDark: boolean
): React.ReactNode {
  switch (structure.kind) {
    case 'array':
      return <ArrayView key={structure.id} structure={structure} showSub={showSub} />;
    case 'matrix':
      return <MatrixView key={structure.id} structure={structure} showSub={showSub} />;
    case 'tree':
      return <TreeView key={structure.id} structure={structure} showSub={showSub} isDark={isDark} />;
    case 'graph':
      return <GraphView key={structure.id} structure={structure} showSub={showSub} isDark={isDark} />;
    case 'stack':
    case 'queue':
    case 'pq':
    case 'linked':
      return <LinearView key={structure.id} structure={structure} showSub={showSub} />;
    default:
      return null;
  }
}

interface AlgoVizInnerProps {
  compiled: CompiledAlgoViz;
  rootTitle: string;
  tabs?: { id: string; label: string }[];
  scenarios?: { id: string; label: string }[];
  selectedTabId?: string;
  selectedScenarioId?: string;
  onSelectTab: (tabId: string) => void;
  onSelectScenario: (scenarioId: string) => void;
  isDark: boolean;
  stepIndex: number;
  setStepIndex: React.Dispatch<React.SetStateAction<number>>;
  granularity: 'step' | 'phase';
  setGranularity: React.Dispatch<React.SetStateAction<'step' | 'phase'>>;
  isPlaying: boolean;
  setIsPlaying: React.Dispatch<React.SetStateAction<boolean>>;
  speedIdx: number;
  setSpeedIdx: React.Dispatch<React.SetStateAction<number>>;
  toggleValues: Record<string, boolean>;
  onToggleChange: (id: string, value: boolean) => void;
  isWide: boolean;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

const AlgoVizSurface: React.FC<AlgoVizInnerProps> = ({
  compiled,
  rootTitle,
  tabs,
  scenarios,
  selectedTabId,
  selectedScenarioId,
  onSelectTab,
  onSelectScenario,
  isDark,
  stepIndex,
  setStepIndex,
  granularity,
  setGranularity,
  isPlaying,
  setIsPlaying,
  speedIdx,
  setSpeedIdx,
  toggleValues,
  onToggleChange,
  isWide,
  isFullscreen,
  onToggleFullscreen,
}) => {
  const totalFrames = compiled.frames.length;
  const maxStep = Math.max(0, totalFrames - 1);
  const clampedStep = Math.min(maxStep, Math.max(0, stepIndex));
  const frame = compiled.frames[clampedStep];
  const hasPhases = compiled.phases.length > 0;
  const hasCode = Boolean(frame.code && frame.code.trim());
  const hasInspector = Boolean(
    frame.banner ||
      frame.scanItems?.length ||
      frame.comparison ||
      frame.verdict ||
      frame.badgeLabel ||
      frame.detail
  );
  const hasRightPanel = hasCode || hasInspector;
  const showSub = toggleValues.showSub ?? true;

  const canPrev = clampedStep > 0;
  const canNext = clampedStep < maxStep;

  const handlePrev = useCallback(() => {
    setIsPlaying(false);
    setStepIndex((cur) => resolveNavStep(compiled, cur, 'prev', granularity));
  }, [compiled, granularity, setIsPlaying, setStepIndex]);

  const handleNext = useCallback(() => {
    setStepIndex((cur) => {
      const next = resolveNavStep(compiled, cur, 'next', granularity);
      if (next >= maxStep) setIsPlaying(false);
      return next;
    });
  }, [compiled, granularity, maxStep, setIsPlaying, setStepIndex]);

  const handleReset = useCallback(() => {
    setIsPlaying(false);
    setStepIndex(0);
  }, [setIsPlaying, setStepIndex]);

  const handlePhaseClick = (phaseIdx: number) => {
    setIsPlaying(false);
    const target =
      granularity === 'phase'
        ? compiled.phaseEndSteps[phaseIdx] ?? compiled.phaseStartSteps[phaseIdx]
        : compiled.phaseStartSteps[phaseIdx];
    if (typeof target === 'number' && target >= 0) {
      setStepIndex(target);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (canNext) handleNext();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (canPrev) handlePrev();
    } else if (e.key === ' ') {
      e.preventDefault();
      if (clampedStep >= maxStep) {
        setStepIndex(0);
        setIsPlaying(true);
      } else {
        setIsPlaying((p) => !p);
      }
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      handleReset();
    }
  };

  const progressPct = maxStep > 0 ? Math.round((clampedStep / maxStep) * 100) : 100;
  const phaseStatusText = hasPhases
    ? `${clampedStep}/${maxStep} · 阶段 ${Math.max(0, frame.phaseIndex + 1)}/${compiled.phases.length}`
    : `${clampedStep}/${maxStep}`;

  const codeLines = useMemo(() => (frame.code ? frame.code.split('\n') : []), [frame.code]);
  const activeLineSet = useMemo(() => new Set(frame.activeLines), [frame.activeLines]);

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      data-testid="algo-viz-card"
      className={`not-prose flex flex-col rounded-md border border-line bg-figure text-ink outline-none focus-visible:border-line-strong ${
        isFullscreen ? 'h-full overflow-y-auto' : ''
      }`}
    >
      {/* Header: plain title + data line, scenario switch, fullscreen */}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5 px-4 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          <h4 className="m-0 text-[14px] font-semibold leading-snug text-ink">{rootTitle}</h4>
          {compiled.subtitle && (
            <p className="m-0 mt-0.5 font-mono text-[11.5px] leading-relaxed text-ink-3">
              {compiled.subtitle}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {scenarios && scenarios.length > 1 && (
            <div
              role="group"
              aria-label="切换测试场景"
              data-testid="algo-viz-scenarios"
              className="inline-flex items-center divide-x divide-line overflow-hidden rounded border border-line text-[12px]"
            >
              {scenarios.map((sc) => {
                const active = sc.id === selectedScenarioId;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    data-testid={`algo-viz-scenario-${sc.id}`}
                    aria-pressed={active}
                    onClick={() => onSelectScenario(sc.id)}
                    className={`px-2 py-0.5 transition-colors ${
                      active ? 'bg-panel font-medium text-ink' : 'text-ink-3 hover:text-ink'
                    }`}
                  >
                    {sc.label}
                  </button>
                );
              })}
            </div>
          )}
          <button
            type="button"
            onClick={onToggleFullscreen}
            title={isFullscreen ? '退出全屏 (ESC)' : '全屏演示'}
            aria-label={isFullscreen ? '退出全屏' : '全屏演示'}
            data-testid={isFullscreen ? 'algo-viz-close-fs' : 'algo-viz-open-fs'}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] text-ink-3 transition-colors hover:bg-panel hover:text-ink"
          >
            {isFullscreen ? <X className="h-3.5 w-3.5" /> : <Maximize2 className="h-3 w-3" />}
            <span>{isFullscreen ? '关闭' : '全屏'}</span>
          </button>
        </div>
      </div>

      {/* Algorithm tabs: underline style, no filled pills */}
      {tabs && tabs.length > 1 && (
        <div
          role="tablist"
          aria-label="切换算法"
          data-testid="algo-viz-tabs"
          className="flex flex-wrap items-end gap-x-4 border-b border-line px-4"
        >
          {tabs.map((tab) => {
            const active = tab.id === selectedTabId;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-testid={`algo-viz-tab-${tab.id}`}
                aria-selected={active}
                onClick={() => onSelectTab(tab.id)}
                className={`-mb-px border-b-2 pb-1.5 pt-0.5 text-[12.5px] transition-colors ${
                  active
                    ? 'border-ink font-medium text-ink'
                    : 'border-transparent text-ink-3 hover:text-ink-2'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Toolbar: one quiet row */}
      <div
        className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 print:hidden ${
          tabs && tabs.length > 1 ? '' : 'border-t border-line'
        }`}
      >
        {hasPhases && (
          <div
            role="group"
            aria-label="步进粒度"
            className="inline-flex items-center divide-x divide-line overflow-hidden rounded border border-line text-[12px]"
          >
            <button
              type="button"
              data-testid="algo-viz-mode-step"
              onClick={() => setGranularity('step')}
              className={`px-2 py-0.5 transition-colors ${
                granularity === 'step' ? 'bg-panel font-medium text-ink' : 'text-ink-3 hover:text-ink'
              }`}
            >
              逐步
            </button>
            <button
              type="button"
              data-testid="algo-viz-mode-phase"
              onClick={() => setGranularity('phase')}
              className={`px-2 py-0.5 transition-colors ${
                granularity === 'phase' ? 'bg-panel font-medium text-ink' : 'text-ink-3 hover:text-ink'
              }`}
            >
              按阶段
            </button>
          </div>
        )}

        <div className="inline-flex items-center divide-x divide-line overflow-hidden rounded border border-line text-[12px]">
          <button
            type="button"
            disabled={!canPrev}
            onClick={handlePrev}
            data-testid="algo-viz-prev"
            title="上一步（←）"
            className="inline-flex items-center gap-0.5 px-2 py-0.5 text-ink-2 transition-colors enabled:hover:bg-panel enabled:hover:text-ink disabled:cursor-not-allowed disabled:text-ink-3/60"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>上一步</span>
          </button>
          <button
            type="button"
            disabled={!canNext}
            onClick={handleNext}
            data-testid="algo-viz-next"
            title="下一步（→）"
            className="inline-flex items-center gap-0.5 px-2 py-0.5 font-medium text-ink transition-colors enabled:hover:bg-panel disabled:cursor-not-allowed disabled:font-normal disabled:text-ink-3/60"
          >
            <span>下一步</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="inline-flex items-center gap-0.5 text-[12px]">
          <button
            type="button"
            onClick={() => {
              if (clampedStep >= maxStep) {
                setStepIndex(0);
                setIsPlaying(true);
              } else {
                setIsPlaying((p) => !p);
              }
            }}
            data-testid="algo-viz-play"
            title="自动播放（空格）"
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-panel ${
              isPlaying ? 'text-accent' : 'text-ink-2 hover:text-ink'
            }`}
          >
            {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            <span>{isPlaying ? '暂停' : '播放'}</span>
          </button>
          <button
            type="button"
            onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
            title="切换自动播放倍速"
            className="rounded px-1.5 py-0.5 font-mono text-[11px] text-ink-3 transition-colors hover:bg-panel hover:text-ink"
          >
            {SPEEDS[speedIdx].label}
          </button>
          <button
            type="button"
            onClick={handleReset}
            data-testid="algo-viz-reset"
            title="重置（R）"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ink-2 transition-colors hover:bg-panel hover:text-ink"
          >
            <RotateCcw className="h-3 w-3" />
            <span>重置</span>
          </button>
        </div>

        {compiled.toggles.map((toggle) => {
          const checked = toggleValues[toggle.id] ?? toggle.defaultValue;
          return (
            <label
              key={toggle.id}
              className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[12px] text-ink-2"
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => onToggleChange(toggle.id, e.target.checked)}
                data-testid={`algo-viz-toggle-${toggle.id}`}
                className="h-3 w-3 accent-accent"
              />
              <span>{toggle.label}</span>
            </label>
          );
        })}

        <span
          data-testid="algo-viz-status"
          className="ml-auto font-mono text-[11px] tabular-nums text-ink-3"
        >
          {phaseStatusText}
        </span>
      </div>

      {/* Progress: a single hairline instead of a rounded pill bar */}
      <div className="relative h-px bg-line" aria-hidden="true">
        <div
          className="absolute inset-y-0 left-0 bg-ink-3 transition-[width] duration-200"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Phase stepper: numbered text, no pills or dots */}
      {hasPhases && (
        <div
          className="flex flex-wrap items-center gap-x-1 gap-y-1 px-4 pt-2.5 text-[12px]"
          role="tablist"
          aria-label="算法阶段"
        >
          {compiled.phases.map((phase, pIdx) => {
            const isActive =
              frame.phaseIndex === pIdx || (clampedStep === 0 && frame.phaseIndex < 0 && pIdx === 0);
            const isDone =
              frame.phaseIndex > pIdx ||
              (frame.phaseIndex === pIdx && frame.isPhaseEnd && clampedStep === maxStep);
            return (
              <React.Fragment key={phase.id}>
                {pIdx > 0 && <span className="select-none text-ink-3/70">/</span>}
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => handlePhaseClick(pIdx)}
                  data-testid={`algo-viz-phase-${pIdx}`}
                  className={`inline-flex items-baseline gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-panel ${
                    isActive
                      ? 'bg-panel font-medium text-ink'
                      : isDone
                      ? 'text-ink-2'
                      : 'text-ink-3 hover:text-ink-2'
                  }`}
                >
                  <span
                    className={`font-mono text-[11px] tabular-nums ${isDone ? 'text-ok' : ''}`}
                  >
                    {pIdx + 1}
                  </span>
                  <span>{phase.label}</span>
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}

      {/* Main: figure on the left, code + step notes on the right, divided by a hairline */}
      <div
        className={`grid ${
          hasRightPanel && (isWide || isFullscreen)
            ? 'grid-cols-[minmax(0,1.4fr)_minmax(270px,1fr)]'
            : 'grid-cols-1'
        }`}
      >
        <div className="flex min-w-0 flex-col justify-between gap-3 px-4 py-3">
          <div className="space-y-3.5">
            {compiled.hint && (
              <p className="m-0 text-[11.5px] leading-relaxed text-ink-3">{compiled.hint}</p>
            )}

            <div className="space-y-4">
              {frame.structures.map((st) => renderStructure(st, showSub, isDark))}
            </div>

            {frame.vars.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-t border-line pt-2 font-mono text-[11.5px]">
                {frame.vars.map((v, idx) => (
                  <span
                    key={`${v.name}-${idx}`}
                    className={v.highlight ? 'font-semibold text-warn' : 'text-ink-2'}
                  >
                    <span className={v.highlight ? '' : 'text-ink-3'}>{v.name}</span>
                    <span className="mx-0.5 text-ink-3">=</span>
                    <span>{String(v.value)}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {compiled.legendNote ? (
            <div className="space-y-1.5 border-t border-line pt-2.5">
              {compiled.legend.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-3">
                  {compiled.legend.map((item, idx) => (
                    <span key={`${item.state}-${idx}`} className="inline-flex items-center gap-1.5">
                      <LegendSwatch state={item.state} shape={item.shape} />
                      <span>{item.label}</span>
                    </span>
                  ))}
                </div>
              )}
              <p className="m-0 whitespace-pre-line text-[11.5px] leading-relaxed text-ink-3">
                {compiled.legendNote}
              </p>
            </div>
          ) : (
            frame.caption && (
              <p
                aria-live="polite"
                className="m-0 border-l-2 border-line-strong pl-2.5 text-[12.5px] leading-relaxed text-ink-2"
              >
                {frame.caption}
              </p>
            )
          )}
        </div>

        {hasRightPanel && (
          <div
            className={`flex min-w-0 flex-col gap-3 px-4 py-3 ${
              isWide || isFullscreen ? 'border-l border-line' : 'border-t border-line'
            }`}
          >
            {hasCode && (
              <div className="flex flex-col">
                <div className="mb-1.5 flex items-baseline justify-between gap-2 text-[11.5px] text-ink-3">
                  <span>{frame.codeTitle}</span>
                  {frame.codeLang && (
                    <span className="font-mono text-[10px] uppercase">{frame.codeLang}</span>
                  )}
                </div>

                <div className="overflow-x-auto rounded border border-line bg-panel py-1.5 font-mono text-[12px] leading-6">
                  {codeLines.map((line, idx) => {
                    const lineNo = idx + 1;
                    const isActiveLine = activeLineSet.has(lineNo);
                    return (
                      <div
                        key={lineNo}
                        data-active-line={isActiveLine ? 'true' : undefined}
                        className={`flex items-baseline gap-2.5 whitespace-pre border-l-2 px-3 transition-colors ${
                          isActiveLine
                            ? 'border-l-accent bg-accent/[0.07] text-ink'
                            : 'border-l-transparent text-ink-2'
                        }`}
                      >
                        <span className="w-4 shrink-0 select-none text-right text-[10.5px] tabular-nums text-ink-3">
                          {lineNo}
                        </span>
                        <span className="flex-1">{line || ' '}</span>
                      </div>
                    );
                  })}
                </div>
                {frame.lineNote && (
                  <div className="mt-1.5 truncate font-mono text-[11px] text-ink-3">
                    {frame.lineNote}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-1 flex-col gap-2.5">
              {frame.banner && (
                <div
                  className={`border-l-2 pl-2.5 text-[12px] leading-relaxed text-ink-2 ${
                    frame.banner.tone === 'warning'
                      ? 'border-l-warn'
                      : frame.banner.tone === 'error'
                      ? 'border-l-bad'
                      : frame.banner.tone === 'success'
                      ? 'border-l-ok'
                      : 'border-l-accent'
                  }`}
                >
                  {frame.banner.title && (
                    <span
                      className={`mr-1 font-semibold ${
                        frame.banner.tone === 'warning'
                          ? 'text-warn'
                          : frame.banner.tone === 'error'
                          ? 'text-bad'
                          : frame.banner.tone === 'success'
                          ? 'text-ok'
                          : 'text-ink'
                      }`}
                    >
                      {frame.banner.title}：
                    </span>
                  )}
                  <span>{frame.banner.text}</span>
                </div>
              )}

              <div>
                {(frame.badgeLabel || maxStep > 0) && (
                  <div className="mb-0.5 font-mono text-[11px] tabular-nums text-ink-3">
                    {frame.badgeLabel ? `${frame.badgeLabel} · ` : ''}
                    {clampedStep + 1}/{totalFrames}
                  </div>
                )}
                <div className="text-[13.5px] font-semibold text-ink">{frame.title}</div>
                {(frame.detail || frame.caption) && (
                  <p className="m-0 mt-1 whitespace-pre-line text-[12.5px] leading-relaxed text-ink-2">
                    {frame.detail || frame.caption}
                  </p>
                )}
              </div>

              {frame.comparison && (
                <div
                  className={`rounded border px-2.5 py-2 font-mono text-[11.5px] ${
                    frame.comparison.outcome === 'reject'
                      ? 'border-dashed border-bad/50'
                      : 'border-line'
                  }`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-ink-2">
                      {frame.comparison.candidateLabel || '候选值'}：
                      <span className="font-semibold text-ink">{frame.comparison.candidateValue}</span>
                    </span>
                    <span
                      className={`text-[11px] font-semibold ${
                        frame.comparison.outcome === 'update'
                          ? 'text-warn'
                          : frame.comparison.outcome === 'reject'
                          ? 'text-bad'
                          : 'text-ink-3'
                      }`}
                    >
                      {frame.comparison.outcomeText ||
                        (frame.comparison.outcome === 'update'
                          ? '更新'
                          : frame.comparison.outcome === 'reject'
                          ? '被拒绝'
                          : '不更新')}
                    </span>
                  </div>
                  <div className="mt-0.5 text-ink-3">
                    {frame.comparison.incumbentLabel || '当前暂定值'}：
                    <span className="text-ink-2">{frame.comparison.incumbentValue}</span>
                  </div>
                  {frame.comparison.note && (
                    <div className="mt-1 font-sans text-[11px] text-ink-3">{frame.comparison.note}</div>
                  )}
                </div>
              )}

              {frame.scanItems && frame.scanItems.length > 0 && (
                <div className="space-y-1.5 border-t border-line pt-2">
                  {(frame.scanTitle || frame.scanSubtitle) && (
                    <div className="flex flex-wrap items-baseline gap-x-2 text-[11.5px]">
                      {frame.scanTitle && <span className="text-ink-3">{frame.scanTitle}</span>}
                      {frame.scanSubtitle && (
                        <span className="font-medium text-ink-2">{frame.scanSubtitle}</span>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1">
                    {frame.scanItems.map((item, idx) => (
                      <span
                        key={item.id || `${item.label}-${idx}`}
                        className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] transition-colors ${
                          item.state === 'active'
                            ? 'border-warn text-warn'
                            : item.state === 'updated'
                            ? 'border-warn/50 bg-warn/[0.06] text-warn'
                            : item.state === 'rejected'
                            ? 'border-dashed border-bad/60 text-bad'
                            : item.state === 'done'
                            ? 'border-line text-ok'
                            : item.state === 'skipped'
                            ? 'border-line text-ink-3'
                            : 'border-line text-ink-2'
                        }`}
                      >
                        {item.label}
                      </span>
                    ))}
                  </div>
                  {frame.scanNote && (
                    <p className="m-0 text-[11.5px] leading-relaxed text-ink-3">{frame.scanNote}</p>
                  )}
                </div>
              )}

              {frame.verdict && (
                <div
                  data-testid="algo-viz-verdict"
                  className={`mt-auto border-l-2 pl-2.5 text-[12px] leading-relaxed ${
                    frame.verdict.status === 'ok' ? 'border-l-ok' : 'border-l-bad'
                  }`}
                >
                  <div
                    className={`font-semibold ${
                      frame.verdict.status === 'ok' ? 'text-ok' : 'text-bad'
                    }`}
                  >
                    {frame.verdict.title}
                  </div>
                  {frame.verdict.computed && (
                    <div className="mt-0.5 font-mono text-[11.5px] text-ink-2">
                      {frame.verdict.computedLabel || '本算法输出'}：{frame.verdict.computed}
                    </div>
                  )}
                  {frame.verdict.expected && (
                    <div className="font-mono text-[11.5px] text-ink-2">
                      {frame.verdict.expectedLabel || '正确结果'}：{frame.verdict.expected}
                    </div>
                  )}
                  {frame.verdict.note && (
                    <div className="mt-0.5 text-[11.5px] text-ink-3">{frame.verdict.note}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Hand-calculation table: plain rows under a hairline */}
      {compiled.milestones.length > 0 && (
        <div data-testid="algo-viz-milestones" className="border-t border-line px-4 py-3">
          <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-[12.5px] font-semibold text-ink">{compiled.milestoneTitle}</span>
            {compiled.milestoneSubtitle && (
              <span className="text-[11.5px] text-ink-3">{compiled.milestoneSubtitle}</span>
            )}
          </div>

          <div className="divide-y divide-line">
            {compiled.milestones.map((m) => {
              const snap = compiled.milestoneSnapshots[m.id];
              const reached = Boolean(snap && clampedStep >= snap.capturedAtStep);
              const justCaptured = Boolean(snap && clampedStep === snap.capturedAtStep);

              return (
                <div
                  key={m.id}
                  data-reached={reached ? 'true' : 'false'}
                  onClick={() => {
                    if (snap) {
                      setIsPlaying(false);
                      setStepIndex(snap.capturedAtStep);
                    }
                  }}
                  title={snap ? `点击跳转到第 ${snap.capturedAtStep} 步` : undefined}
                  className={`-mx-2 flex flex-wrap items-center justify-between gap-3 px-2 py-1.5 text-[12px] transition-colors ${
                    snap ? 'cursor-pointer hover:bg-panel' : ''
                  } ${justCaptured ? 'bg-panel' : ''}`}
                >
                  <span
                    className={`min-w-[200px] shrink-0 ${
                      justCaptured ? 'font-medium text-ink' : reached ? 'text-ink-2' : 'text-ink-3'
                    }`}
                  >
                    {m.label}
                  </span>

                  <div className="min-w-0 flex-1 overflow-x-auto">
                    {!reached || !snap ? (
                      <span className="text-[11.5px] text-ink-3">—</span>
                    ) : snap.values && snap.values.length > 0 ? (
                      <div className="inline-flex items-center gap-1">
                        {snap.values.map((v, vIdx) => {
                          const isChanged = snap.changedIndices?.includes(vIdx);
                          const subVal = snap.subs?.[vIdx];
                          const headerVal = snap.headers?.[vIdx];
                          return (
                            <div
                              key={vIdx}
                              className={`inline-flex min-w-[28px] flex-col items-center rounded-sm border px-1.5 py-0.5 font-mono leading-tight ${
                                isChanged
                                  ? 'border-warn/60 text-warn'
                                  : 'border-line text-ink'
                              }`}
                            >
                              {headerVal !== undefined && (
                                <span className="text-[9px] text-ink-3">{headerVal}</span>
                              )}
                              <span className="text-[11.5px] font-medium">
                                {v === null || v === undefined ? '·' : String(v)}
                              </span>
                              {showSub && subVal !== undefined && subVal !== null && (
                                <span className="text-[9px] text-ink-3">{String(subVal)}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="font-mono text-[11.5px] text-ink-2">
                        {snap.summary || '已完成'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Legend: one muted line at the bottom */}
      {!compiled.legendNote && compiled.legend.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-[11.5px] text-ink-3">
          {compiled.legend.map((item, idx) => (
            <span key={`${item.state}-${idx}`} className="inline-flex items-center gap-1.5">
              <LegendSwatch state={item.state} shape={item.shape} />
              <span>{item.label}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export const AlgoVizBlock: React.FC<AlgoVizBlockProps> = React.memo(({ source, isDark }) => {
  const parsed = useMemo(() => parseAlgoVizBlock(source), [source]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(820);
  const [selectedTabId, setSelectedTabId] = useState<string | undefined>(undefined);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | undefined>(undefined);
  const [stepIndex, setStepIndex] = useState(0);
  const [granularity, setGranularity] = useState<'step' | 'phase'>('step');
  const [isPlaying, setIsPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [toggleValues, setToggleValues] = useState<Record<string, boolean>>({});

  // Reset tab, scenario, step & toggle defaults whenever the source spec changes
  useEffect(() => {
    setStepIndex(0);
    setIsPlaying(false);
    if (parsed.ok) {
      setSelectedTabId(parsed.data.activeTabId);
      setSelectedScenarioId(parsed.data.activeScenarioId);
      const defaults: Record<string, boolean> = {};
      for (const t of parsed.data.toggles) {
        defaults[t.id] = t.defaultValue;
      }
      setToggleValues(defaults);
    }
  }, [parsed]);

  const activeCompiled = useMemo(() => {
    if (!parsed.ok) return null;
    if (parsed.data.variants) {
      const tId = selectedTabId ?? parsed.data.activeTabId ?? 'default';
      const sId = selectedScenarioId ?? parsed.data.activeScenarioId ?? 'default';
      const v = parsed.data.variants[`${tId}::${sId}`];
      if (v) return v;
    }
    return parsed.data;
  }, [parsed, selectedTabId, selectedScenarioId]);

  const handleSelectTab = useCallback((tabId: string) => {
    setSelectedTabId(tabId);
    setStepIndex(0);
    setIsPlaying(false);
  }, []);

  const handleSelectScenario = useCallback((scenarioId: string) => {
    setSelectedScenarioId(scenarioId);
    setStepIndex(0);
    setIsPlaying(false);
  }, []);

  // Measure actual card width (not viewport!) so narrow 3-pane Canvas stacks cleanly
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (typeof w === 'number' && w > 0) setContainerWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-play interval
  useEffect(() => {
    if (!isPlaying || !activeCompiled) return;
    const maxStep = Math.max(0, activeCompiled.frames.length - 1);
    const delay = SPEEDS[speedIdx].ms;
    const timer = window.setInterval(() => {
      setStepIndex((cur) => {
        const next = resolveNavStep(activeCompiled, cur, 'next', granularity);
        if (next >= maxStep || next === cur) {
          setIsPlaying(false);
          return maxStep;
        }
        return next;
      });
    }, delay);
    return () => window.clearInterval(timer);
  }, [isPlaying, activeCompiled, speedIdx, granularity]);

  // Close fullscreen on Escape
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  const handleToggleChange = useCallback((id: string, value: boolean) => {
    setToggleValues((prev) => ({ ...prev, [id]: value }));
  }, []);

  if (!parsed.ok || !activeCompiled) {
    return (
      <div className="not-prose my-4 rounded-md border border-warn/40 bg-panel p-3.5 text-xs text-warn">
        <div className="flex items-center gap-2 font-semibold">
          <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />
          <span>交互演示解析失败：{!parsed.ok ? parsed.error : '缺少可用演示视图'}</span>
        </div>
        <details className="mt-2">
          <summary className="cursor-pointer text-[11px] opacity-80">查看原始定义</summary>
          <pre className="mt-2 max-h-56 overflow-auto rounded bg-paper p-2.5 font-mono text-[11px] text-ink-2">
            {source}
          </pre>
        </details>
      </div>
    );
  }

  const isWide = containerWidth >= 700;

  return (
    <div ref={containerRef} className="my-5">
      <AlgoVizSurface
        compiled={activeCompiled}
        rootTitle={parsed.data.title}
        tabs={parsed.data.tabs}
        scenarios={parsed.data.scenarios}
        selectedTabId={selectedTabId ?? parsed.data.activeTabId}
        selectedScenarioId={selectedScenarioId ?? parsed.data.activeScenarioId}
        onSelectTab={handleSelectTab}
        onSelectScenario={handleSelectScenario}
        isDark={isDark}
        stepIndex={stepIndex}
        setStepIndex={setStepIndex}
        granularity={granularity}
        setGranularity={setGranularity}
        isPlaying={isPlaying}
        setIsPlaying={setIsPlaying}
        speedIdx={speedIdx}
        setSpeedIdx={setSpeedIdx}
        toggleValues={toggleValues}
        onToggleChange={handleToggleChange}
        isWide={isWide}
        isFullscreen={false}
        onToggleFullscreen={() => setIsFullscreen(true)}
      />

      {isFullscreen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={parsed.data.title}
            className="fixed inset-0 z-50 flex items-center justify-center bg-solid/50 p-4"
            onClick={() => setIsFullscreen(false)}
          >
            <div
              className="h-[90vh] w-[94vw] max-w-[1440px] overflow-hidden rounded-md"
              onClick={(e) => e.stopPropagation()}
            >
              <AlgoVizSurface
                compiled={activeCompiled}
                rootTitle={parsed.data.title}
                tabs={parsed.data.tabs}
                scenarios={parsed.data.scenarios}
                selectedTabId={selectedTabId ?? parsed.data.activeTabId}
                selectedScenarioId={selectedScenarioId ?? parsed.data.activeScenarioId}
                onSelectTab={handleSelectTab}
                onSelectScenario={handleSelectScenario}
                isDark={isDark}
                stepIndex={stepIndex}
                setStepIndex={setStepIndex}
                granularity={granularity}
                setGranularity={setGranularity}
                isPlaying={isPlaying}
                setIsPlaying={setIsPlaying}
                speedIdx={speedIdx}
                setSpeedIdx={setSpeedIdx}
                toggleValues={toggleValues}
                onToggleChange={handleToggleChange}
                isWide={true}
                isFullscreen={true}
                onToggleFullscreen={() => setIsFullscreen(false)}
              />
            </div>
          </div>,
          document.body
        )}
    </div>
  );
});
AlgoVizBlock.displayName = 'AlgoVizBlock';

export default AlgoVizBlock;
