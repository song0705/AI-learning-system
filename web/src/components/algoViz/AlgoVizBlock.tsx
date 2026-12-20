import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  X,
  XCircle,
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
        ? 'border-[#CBD5E1] bg-[#F8FAFC] dark:border-slate-600 dark:bg-slate-900'
        : state === 'read'
        ? 'border-[#2563EB] bg-[#EFF6FF] dark:border-blue-400 dark:bg-blue-950/60'
        : state === 'done'
        ? 'border-[#10B981] bg-[#ECFDF5] dark:border-emerald-500 dark:bg-emerald-950/60'
        : state === 'active'
        ? 'border-[#B45309] bg-[#FFFBEB] dark:border-amber-400 dark:bg-amber-950/60'
        : state === 'write'
        ? 'border-[#059669] bg-[#ECFDF5] dark:border-emerald-400 dark:bg-emerald-950/60'
        : state === 'rejected'
        ? 'border-dashed border-[#EF4444] bg-[#FEF2F2] dark:border-rose-400 dark:bg-rose-950/60'
        : 'border-[#94A3B8] bg-white dark:border-slate-500 dark:bg-slate-800';
    return (
      <span
        className={`inline-block h-3.5 w-3.5 shrink-0 rounded-full border-[2px] ${
          shape === 'dashed_circle' ? 'border-dashed' : ''
        } ${circleCls}`}
      />
    );
  }
  switch (state) {
    case 'read':
      return (
        <span className="inline-block h-3.5 w-3.5 shrink-0 rounded border-[1.5px] border-[#3B82F6] bg-[#EFF6FF] dark:border-blue-400 dark:bg-blue-950/60" />
      );
    case 'write':
      return (
        <span className="inline-block h-3.5 w-3.5 shrink-0 rounded border-[1.5px] border-[#F97316] bg-[#FFF7ED] dark:border-orange-400 dark:bg-orange-950/60" />
      );
    case 'compare':
      return (
        <span className="inline-block h-3.5 w-3.5 shrink-0 rounded border-[1.5px] border-[#8B5CF6] bg-[#F5F3FF] dark:border-violet-400 dark:bg-violet-950/60" />
      );
    case 'swap':
      return (
        <span className="inline-block h-3.5 w-3.5 shrink-0 rounded border-[1.5px] border-[#EF4444] bg-[#FEF2F2] dark:border-rose-400 dark:bg-rose-950/60" />
      );
    case 'rejected':
      return (
        <span className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border-[2px] border-dashed border-[#EF4444] bg-[#FEF2F2] dark:border-rose-400 dark:bg-rose-950/60" />
      );
    case 'done':
      return (
        <span className="inline-block h-3.5 w-3.5 shrink-0 rounded border-[1.5px] border-[#10B981] bg-[#ECFDF5] dark:border-emerald-500 dark:bg-emerald-950/60" />
      );
    case 'active':
      return (
        <span className="inline-block h-3.5 w-3.5 shrink-0 rounded border-[1.5px] border-[#B45309] bg-[#FFFBEB] dark:border-amber-400 dark:bg-amber-950/60" />
      );
    case 'stale':
    case 'empty':
      return (
        <span className="inline-block h-3.5 w-3.5 shrink-0 rounded border-[1.5px] border-dashed border-[#94A3B8] bg-[#F8FAFC] dark:border-slate-600 dark:bg-slate-900/60" />
      );
    case 'red_edge':
      return (
        <span className="inline-block h-0.5 w-4 shrink-0 rounded-full bg-[#DC2626] dark:bg-rose-400" />
      );
    case 'sub':
    default:
      return (
        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border border-[#CBD5E1] bg-white font-mono text-[8px] text-[#64748B] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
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
    ? clampedStep === 0 && frame.phaseIndex < 0
      ? `尚未开始  |  阶段 0/${compiled.phases.length}`
      : `第 ${clampedStep}/${maxStep} 步  |  阶段 ${Math.max(1, frame.phaseIndex + 1)}/${compiled.phases.length}`
    : frame.badgeLabel
    ? `第 ${clampedStep + 1} / ${totalFrames} 步`
    : clampedStep === 0
    ? `初始状态  |  0/${maxStep}`
    : `第 ${clampedStep}/${maxStep} 步`;

  const codeLines = useMemo(() => (frame.code ? frame.code.split('\n') : []), [frame.code]);
  const activeLineSet = useMemo(() => new Set(frame.activeLines), [frame.activeLines]);

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      data-testid="algo-viz-card"
      className={`not-prose flex flex-col gap-3 rounded-2xl border border-[#DCE4EE] bg-[#F6F8FB] p-4 text-[#0F172A] outline-none focus-visible:ring-2 focus-visible:ring-[#0284C7]/35 dark:border-slate-800 dark:bg-[#0C1424] dark:text-slate-100 ${
        isFullscreen ? 'h-full overflow-y-auto p-5' : ''
      }`}
    >
      {/* Row 1: Title + Subtitle + Scenario Toggle + Fullscreen Trigger */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h4 className="m-0 text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-slate-100">
            {rootTitle}
          </h4>
          {compiled.subtitle && (
            <p className="mt-1 m-0 font-mono text-[12px] leading-relaxed text-[#64748B] dark:text-slate-400">
              {compiled.subtitle}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {scenarios && scenarios.length > 1 && (
            <div
              role="group"
              aria-label="切换测试场景"
              data-testid="algo-viz-scenarios"
              className="inline-flex items-center rounded-xl border border-[#DCE4EE] bg-white p-0.5 text-[12px] shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-700 dark:bg-[#131C2E]"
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
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      active
                        ? 'bg-[#1D4ED8] font-semibold text-white shadow-sm dark:bg-sky-500 dark:text-slate-950'
                        : 'text-[#475569] hover:text-[#0F172A] dark:text-slate-300 dark:hover:text-white'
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
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#DCE4EE] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#475569] shadow-[0_1px_1px_rgba(15,23,42,0.03)] transition hover:border-[#BAE6FD] hover:bg-[#F0F9FF] hover:text-[#0369A1] dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-300 dark:hover:border-sky-800 dark:hover:text-sky-300"
          >
            {isFullscreen ? <X className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span>{isFullscreen ? '关闭' : '全屏'}</span>
          </button>
        </div>
      </div>

      {/* Algorithm Comparison Tabs (when multi-tab spec is active) */}
      {tabs && tabs.length > 1 && (
        <div
          role="tablist"
          aria-label="切换算法"
          data-testid="algo-viz-tabs"
          className="inline-flex w-fit flex-wrap items-center gap-1 rounded-xl border border-[#DCE4EE] bg-white p-1 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-700 dark:bg-[#131C2E]"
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
                className={`rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium transition ${
                  active
                    ? 'bg-[#1D4ED8] font-semibold text-white shadow-sm dark:bg-sky-500 dark:text-slate-950'
                    : 'text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Row 2: Controls Strip (逐步|按阶段 + Transport + Toggles + Progress) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          {/* Granularity Segmented Switch */}
          {hasPhases && (
            <div
              role="group"
              aria-label="步进粒度"
              className="inline-flex items-center rounded-lg border border-[#DCE4EE] bg-[#EDF2F7] p-0.5 text-[12px] dark:border-slate-700 dark:bg-slate-800/90"
            >
              <button
                type="button"
                data-testid="algo-viz-mode-step"
                onClick={() => setGranularity('step')}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  granularity === 'step'
                    ? 'bg-[#E0F2FE] text-[#0369A1] shadow-sm dark:bg-sky-900/70 dark:text-sky-200'
                    : 'text-[#64748B] hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                逐步
              </button>
              <button
                type="button"
                data-testid="algo-viz-mode-phase"
                onClick={() => setGranularity('phase')}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  granularity === 'phase'
                    ? 'bg-[#E0F2FE] text-[#0369A1] shadow-sm dark:bg-sky-900/70 dark:text-sky-200'
                    : 'text-[#64748B] hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                按阶段
              </button>
            </div>
          )}

          {/* Step Transport */}
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              disabled={!canPrev}
              onClick={handlePrev}
              data-testid="algo-viz-prev"
              className="inline-flex items-center gap-1 rounded-lg border border-[#DCE4EE] bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#334155] transition enabled:hover:border-[#CBD5E1] enabled:hover:bg-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-200 dark:enabled:hover:bg-slate-800"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>上一步</span>
            </button>
            <button
              type="button"
              disabled={!canNext}
              onClick={handleNext}
              data-testid="algo-viz-next"
              className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0F172A] shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition enabled:hover:border-[#0284C7] enabled:hover:bg-[#F0F9FF] enabled:hover:text-[#0369A1] disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-600 dark:bg-[#162235] dark:text-white dark:enabled:hover:border-sky-500 dark:enabled:hover:bg-sky-950/60"
            >
              <span>下一步</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>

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
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition ${
                isPlaying
                  ? 'border-[#0284C7] bg-[#E0F2FE] text-[#0369A1] dark:border-sky-500 dark:bg-sky-950/70 dark:text-sky-200'
                  : 'border-[#DCE4EE] bg-white text-[#334155] hover:bg-[#F8FAFC] dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{isPlaying ? '暂停' : '自动播放'}</span>
            </button>

            <button
              type="button"
              onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
              title="切换自动播放倍速"
              className="rounded-lg border border-[#DCE4EE] bg-white px-2 py-1.5 font-mono text-[11px] font-semibold text-[#475569] transition hover:bg-[#F8FAFC] dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {SPEEDS[speedIdx].label}
            </button>

            <button
              type="button"
              onClick={handleReset}
              data-testid="algo-viz-reset"
              className="inline-flex items-center gap-1 rounded-lg border border-[#DCE4EE] bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#475569] transition hover:bg-[#F8FAFC] hover:text-[#0F172A] dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重置</span>
            </button>
          </div>

          {/* Dynamic Toggles (e.g. 显示原下标) */}
          {compiled.toggles.map((toggle) => {
            const checked = toggleValues[toggle.id] ?? toggle.defaultValue;
            return (
              <label
                key={toggle.id}
                className="inline-flex cursor-pointer select-none items-center gap-1.5 rounded-lg border border-[#DCE4EE] bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#334155] transition hover:border-[#BAE6FD] dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-200"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => onToggleChange(toggle.id, e.target.checked)}
                  data-testid={`algo-viz-toggle-${toggle.id}`}
                  className="h-3.5 w-3.5 rounded border-[#CBD5E1] accent-[#0284C7]"
                />
                <span>{toggle.label}</span>
              </label>
            );
          })}
        </div>

        {/* Right Progress Counter + Bar */}
        <div className="flex min-w-[165px] flex-col items-end gap-1">
          <span
            data-testid="algo-viz-status"
            className="text-[11.5px] font-medium tabular-nums text-[#64748B] dark:text-slate-400"
          >
            {phaseStatusText}
          </span>
          <div className="h-1.5 w-full max-w-[190px] overflow-hidden rounded-full bg-[#E2E8F0] dark:bg-slate-800">
            <div
              className="h-full rounded-full bg-[#0284C7] transition-all duration-200 dark:bg-sky-400"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Row 3: Clickable Phase Pills */}
      {hasPhases && (
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="算法阶段">
          {compiled.phases.map((phase, pIdx) => {
            const isActive =
              frame.phaseIndex === pIdx || (clampedStep === 0 && frame.phaseIndex < 0 && pIdx === 0);
            const isDone = frame.phaseIndex > pIdx || (frame.phaseIndex === pIdx && frame.isPhaseEnd && clampedStep === maxStep);
            return (
              <button
                key={phase.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handlePhaseClick(pIdx)}
                data-testid={`algo-viz-phase-${pIdx}`}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-medium transition ${
                  isActive
                    ? 'border-[#FDBA74] bg-[#FFF7ED] font-semibold text-[#C2410C] shadow-[0_1px_2px_rgba(234,88,12,0.08)] dark:border-orange-500/70 dark:bg-orange-950/60 dark:text-orange-200'
                    : isDone
                    ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7] dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : 'border-[#E2E8F0] bg-white text-[#64748B] hover:border-[#CBD5E1] hover:text-[#334155] dark:border-slate-800 dark:bg-[#131C2E] dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    isActive
                      ? 'bg-[#EA580C] dark:bg-orange-400'
                      : isDone
                      ? 'bg-[#10B981] dark:bg-emerald-400'
                      : 'bg-[#CBD5E1] dark:bg-slate-600'
                  }`}
                />
                <span>
                  {pIdx + 1} {phase.label}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Row 4: Main Synchronized 2-Column Workspace */}
      <div
        className={`grid gap-3 ${
          hasRightPanel && (isWide || isFullscreen)
            ? 'grid-cols-[minmax(0,1.35fr)_minmax(290px,1fr)]'
            : 'grid-cols-1'
        }`}
      >
        {/* Left White Panel: Hint + Multi-Structure Canvas + Vars + Caption */}
        <div className="flex min-w-0 flex-col justify-between gap-3.5 rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-[#111B2E]">
          <div className="space-y-4">
            {compiled.hint && (
              <div className="rounded-lg border border-[#E5EAF0] bg-[#F8FAFC] px-3 py-2 text-[11.5px] leading-relaxed text-[#64748B] dark:border-slate-800 dark:bg-[#0D1525] dark:text-slate-400">
                {compiled.hint}
              </div>
            )}

            {/* Synchronized Structures */}
            <div className="space-y-4">
              {frame.structures.map((st) => renderStructure(st, showSub, isDark))}
            </div>

            {/* Live Variable Watch Bar */}
            {frame.vars.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-[#EDF1F5] pt-2.5 dark:border-slate-800">
                {frame.vars.map((v, idx) => (
                  <span
                    key={`${v.name}-${idx}`}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11.5px] ${
                      v.highlight
                        ? 'border-[#FDBA74] bg-[#FFF7ED] font-semibold text-[#C2410C] dark:border-orange-700/80 dark:bg-orange-950/50 dark:text-orange-200'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] dark:border-slate-700/80 dark:bg-[#0D1525] dark:text-slate-300'
                    }`}
                  >
                    <span className="text-[#64748B] dark:text-slate-400">{v.name}</span>
                    <span className="opacity-50">=</span>
                    <span>{String(v.value)}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Step Caption Banner (Blue Left Bar) or Rich Legend + LegendNote */}
          {compiled.legendNote ? (
            <div className="space-y-2 border-t border-[#EDF1F5] pt-3 dark:border-slate-800">
              {compiled.legend.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[11.5px] text-[#475569] dark:text-slate-300">
                  {compiled.legend.map((item, idx) => (
                    <span key={`${item.state}-${idx}`} className="inline-flex items-center gap-1.5">
                      <LegendSwatch state={item.state} shape={item.shape} />
                      <span>{item.label}</span>
                    </span>
                  ))}
                </div>
              )}
              <p className="m-0 whitespace-pre-line text-[11.5px] leading-relaxed text-[#64748B] dark:text-slate-400">
                {compiled.legendNote}
              </p>
            </div>
          ) : (
            frame.caption && (
              <div
                aria-live="polite"
                className="rounded-r-lg border-l-[3px] border-l-[#0284C7] bg-[#F8FBFF] px-3 py-2 text-[12.5px] leading-relaxed text-[#334155] dark:border-l-sky-400 dark:bg-sky-950/25 dark:text-slate-200"
              >
                {frame.caption}
              </div>
            )
          )}
        </div>

        {/* Right White Panel: Synchronized Phase Code + Rich Inspector Card */}
        {hasRightPanel && (
          <div className="flex min-w-0 flex-col gap-3">
            {hasCode && (
              <div className="flex flex-col overflow-hidden rounded-xl border border-[#E2E8F0] bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-[#111B2E]">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[#0F172A] dark:text-slate-100">
                    {frame.codeTitle}
                  </span>
                  {frame.codeLang && (
                    <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#64748B] dark:bg-slate-800 dark:text-slate-400">
                      {frame.codeLang}
                    </span>
                  )}
                </div>

                <div className="overflow-x-auto rounded-lg border border-[#E5EAF0] bg-[#F8FAFC] py-2 font-mono text-[12px] leading-6 dark:border-slate-800 dark:bg-[#0B1220]">
                  {codeLines.map((line, idx) => {
                    const lineNo = idx + 1;
                    const isActiveLine = activeLineSet.has(lineNo);
                    return (
                      <div
                        key={lineNo}
                        data-active-line={isActiveLine ? 'true' : undefined}
                        className={`flex items-baseline gap-2.5 whitespace-pre px-3 transition-colors ${
                          isActiveLine
                            ? 'border-l-[2.5px] border-l-[#F59E0B] bg-[#FEF3C7]/75 font-medium text-[#0F172A] dark:border-l-amber-400 dark:bg-amber-500/15 dark:text-amber-100'
                            : 'border-l-[2.5px] border-l-transparent text-[#334155] dark:text-slate-300'
                        }`}
                      >
                        <span className="w-4 shrink-0 select-none text-right text-[10.5px] tabular-nums text-[#94A3B8] dark:text-slate-600">
                          {lineNo}
                        </span>
                        <span className="flex-1">{line || ' '}</span>
                      </div>
                    );
                  })}
                </div>
                {frame.lineNote && (
                  <div className="mt-2 flex items-center gap-1.5 rounded-md border border-[#FED7AA] bg-[#FFF7ED] px-2.5 py-1 font-mono text-[11px] font-medium text-[#C2410C] dark:border-orange-800/70 dark:bg-orange-950/45 dark:text-orange-200">
                    <span className="shrink-0 opacity-70">本步状态</span>
                    <span className="truncate">{frame.lineNote}</span>
                  </div>
                )}
              </div>
            )}

            {/* Rich Step Inspector Card */}
            <div className="flex flex-1 flex-col gap-3 rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-[#111B2E]">
              {frame.banner && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed ${
                    frame.banner.tone === 'warning'
                      ? 'border-[#F3D8A8] bg-[#FDF5E6] text-[#78350F] dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200'
                      : frame.banner.tone === 'error'
                      ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B] dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-200'
                      : frame.banner.tone === 'success'
                      ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#14532D] dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200'
                      : 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1E3A8A] dark:border-sky-800/70 dark:bg-sky-950/40 dark:text-sky-200'
                  }`}
                >
                  {frame.banner.title && (
                    <span className="mr-1.5 font-bold">{frame.banner.title}：</span>
                  )}
                  <span>{frame.banner.text}</span>
                </div>
              )}

              {(frame.badgeLabel || maxStep > 0) && (
                <div className="flex flex-wrap items-center gap-2">
                  {frame.badgeLabel && (
                    <span className="inline-flex items-center rounded-full border border-[#93C5FD] bg-[#EFF6FF] px-2.5 py-0.5 text-[11px] font-semibold text-[#1D4ED8] dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                      {frame.badgeLabel}
                    </span>
                  )}
                  <span className="inline-flex items-center rounded-full border border-[#E2E8F0] bg-[#F1F5F9] px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-[#475569] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    第 {clampedStep + 1} / {totalFrames} 步
                  </span>
                </div>
              )}

              <div>
                <div className="text-[14.5px] font-bold text-[#0F172A] dark:text-slate-100">
                  {frame.title}
                </div>
                <p className="mt-1.5 m-0 whitespace-pre-line text-[12.5px] leading-relaxed text-[#475569] dark:text-slate-300">
                  {frame.detail || frame.caption}
                </p>
              </div>

              {frame.comparison && (
                <div
                  className={`rounded-xl border px-3 py-2.5 text-[12px] ${
                    frame.comparison.outcome === 'update'
                      ? 'border-[#86EFAC] bg-[#F0FDF4] dark:border-emerald-800/70 dark:bg-emerald-950/35'
                      : frame.comparison.outcome === 'reject'
                      ? 'border-dashed border-[#FCA5A5] bg-[#FEF2F2] dark:border-rose-800/70 dark:bg-rose-950/35'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] dark:border-slate-700 dark:bg-[#0D1525]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11.5px] text-[#334155] dark:text-slate-200">
                      {frame.comparison.candidateLabel || '候选值'}：
                      <strong className="font-bold">{frame.comparison.candidateValue}</strong>
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                        frame.comparison.outcome === 'update'
                          ? 'bg-[#DCFCE7] text-[#15803D] dark:bg-emerald-900/70 dark:text-emerald-200'
                          : frame.comparison.outcome === 'reject'
                          ? 'bg-[#FEE2E2] text-[#B91C1C] dark:bg-rose-900/70 dark:text-rose-200'
                          : 'bg-[#E2E8F0] text-[#475569] dark:bg-slate-800 dark:text-slate-300'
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
                  <div className="mt-1 font-mono text-[11.5px] text-[#64748B] dark:text-slate-400">
                    {frame.comparison.incumbentLabel || '当前暂定值'}：
                    <span className="font-semibold text-[#334155] dark:text-slate-200">
                      {frame.comparison.incumbentValue}
                    </span>
                  </div>
                  {frame.comparison.note && (
                    <div className="mt-1 text-[11px] text-[#64748B] dark:text-slate-400">
                      {frame.comparison.note}
                    </div>
                  )}
                </div>
              )}

              {frame.scanItems && frame.scanItems.length > 0 && (
                <div className="space-y-1.5 border-t border-[#EDF1F5] pt-2.5 dark:border-slate-800">
                  {frame.scanTitle && (
                    <div className="text-[11.5px] font-semibold text-[#64748B] dark:text-slate-400">
                      {frame.scanTitle}
                    </div>
                  )}
                  {frame.scanSubtitle && (
                    <div className="text-[12.5px] font-bold text-[#1D4ED8] dark:text-sky-300">
                      {frame.scanSubtitle}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {frame.scanItems.map((item, idx) => (
                      <span
                        key={item.id || `${item.label}-${idx}`}
                        className={`inline-flex items-center rounded-lg border px-2 py-1 font-mono text-[11px] font-semibold transition ${
                          item.state === 'active'
                            ? 'border-[#F59E0B] bg-[#FFFBEB] text-[#B45309] dark:border-amber-500 dark:bg-amber-950/60 dark:text-amber-200'
                            : item.state === 'updated'
                            ? 'border-[#10B981] bg-[#ECFDF5] text-[#047857] dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-200'
                            : item.state === 'rejected'
                            ? 'border-dashed border-[#EF4444] bg-[#FEF2F2] text-[#B91C1C] dark:border-rose-500 dark:bg-rose-950/60 dark:text-rose-200'
                            : item.state === 'done'
                            ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D] dark:border-emerald-800/70 dark:bg-emerald-950/35 dark:text-emerald-300'
                            : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] dark:border-slate-700 dark:bg-[#0D1525] dark:text-slate-300'
                        }`}
                      >
                        {item.label}
                      </span>
                    ))}
                  </div>
                  {frame.scanNote && (
                    <p className="m-0 pt-0.5 text-[11.5px] leading-relaxed text-[#64748B] dark:text-slate-400">
                      {frame.scanNote}
                    </p>
                  )}
                </div>
              )}

              {frame.verdict && (
                <div
                  data-testid="algo-viz-verdict"
                  className={`mt-auto rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed ${
                    frame.verdict.status === 'ok'
                      ? 'border-[#86EFAC] bg-[#F0FDF4] text-[#14532D] dark:border-emerald-800/80 dark:bg-emerald-950/40 dark:text-emerald-200'
                      : 'border-[#FCA5A5] bg-[#FEF2F2] text-[#7F1D1D] dark:border-rose-800/80 dark:bg-rose-950/40 dark:text-rose-200'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-bold">
                    {frame.verdict.status === 'ok' ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[#16A34A] dark:text-emerald-400" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 text-[#DC2626] dark:text-rose-400" />
                    )}
                    <span>{frame.verdict.title}</span>
                  </div>
                  {frame.verdict.computed && (
                    <div className="mt-1 font-mono text-[11.5px]">
                      {frame.verdict.computedLabel || '本算法输出'}：{frame.verdict.computed}
                    </div>
                  )}
                  {frame.verdict.expected && (
                    <div className="mt-0.5 font-mono text-[11.5px]">
                      {frame.verdict.expectedLabel || '正确结果'}：{frame.verdict.expected}
                    </div>
                  )}
                  {frame.verdict.note && (
                    <div className="mt-1 text-[11.5px] opacity-85">{frame.verdict.note}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Row 5: Cumulative Hand-Calculation / Milestone Table (手算表) */}
      {compiled.milestones.length > 0 && (
        <div
          data-testid="algo-viz-milestones"
          className="rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-[#111B2E]"
        >
          <div className="mb-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <span className="text-[13px] font-bold text-[#0F172A] dark:text-slate-100">
              {compiled.milestoneTitle}
            </span>
            {compiled.milestoneSubtitle && (
              <span className="text-[11.5px] text-[#64748B] dark:text-slate-400">
                {compiled.milestoneSubtitle}
              </span>
            )}
          </div>

          <div className="divide-y divide-[#EDF1F5] dark:divide-slate-800/80">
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
                  className={`flex flex-wrap items-center justify-between gap-3 py-2 text-[12px] transition ${
                    snap ? 'cursor-pointer hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40' : ''
                  } ${
                    justCaptured
                      ? '-mx-2 rounded-lg bg-[#F0F9FF]/90 px-2 dark:bg-sky-950/35'
                      : ''
                  }`}
                >
                  <span
                    className={`min-w-[200px] shrink-0 font-medium ${
                      justCaptured
                        ? 'font-semibold text-[#0369A1] dark:text-sky-300'
                        : reached
                        ? 'text-[#1E293B] dark:text-slate-200'
                        : 'text-[#64748B] dark:text-slate-400'
                    }`}
                  >
                    {m.label}
                  </span>

                  <div className="min-w-0 flex-1 overflow-x-auto">
                    {!reached || !snap ? (
                      <span className="text-[11.5px] text-[#94A3B8] dark:text-slate-500">
                        — 尚未到达 —
                      </span>
                    ) : snap.values && snap.values.length > 0 ? (
                      <div className="inline-flex items-center gap-1">
                        {snap.values.map((v, vIdx) => {
                          const isChanged = snap.changedIndices?.includes(vIdx);
                          const subVal = snap.subs?.[vIdx];
                          const headerVal = snap.headers?.[vIdx];
                          return (
                            <div
                              key={vIdx}
                              className={`inline-flex min-w-[30px] flex-col items-center rounded-md border px-1.5 py-0.5 font-mono leading-tight ${
                                isChanged
                                  ? 'border-[#FDBA74] bg-[#FFF7ED] text-[#C2410C] dark:border-orange-600/80 dark:bg-orange-950/50 dark:text-orange-200'
                                  : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] dark:border-slate-700 dark:bg-[#0D1525] dark:text-slate-200'
                              }`}
                            >
                              {headerVal !== undefined && (
                                <span className="text-[9px] text-[#94A3B8] dark:text-slate-500">
                                  {headerVal}
                                </span>
                              )}
                              <span className="text-[11.5px] font-bold">
                                {v === null || v === undefined ? '·' : String(v)}
                              </span>
                              {showSub && subVal !== undefined && subVal !== null && (
                                <span className="text-[9px] text-[#94A3B8] dark:text-slate-500">
                                  {String(subVal)}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="font-mono text-[11.5px] text-[#334155] dark:text-slate-200">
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

      {/* Row 6: Semantic Color Legend (hidden when embedded with legendNote inside left card) */}
      {!compiled.legendNote && compiled.legend.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-0.5 text-[11.5px] text-[#64748B] dark:text-slate-400">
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
      <div className="not-prose my-4 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
        <div className="flex items-center gap-2 font-semibold">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>交互演示解析失败：{!parsed.ok ? parsed.error : '缺少可用演示视图'}</span>
        </div>
        <details className="mt-2">
          <summary className="cursor-pointer text-[11px] opacity-80">查看原始定义</summary>
          <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-white/80 p-2.5 font-mono text-[11px] text-slate-700 dark:bg-slate-900/70 dark:text-slate-300">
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
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
            onClick={() => setIsFullscreen(false)}
          >
            <div
              className="h-[90vh] w-[94vw] max-w-[1440px] overflow-hidden rounded-2xl shadow-2xl"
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
