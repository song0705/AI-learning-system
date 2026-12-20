import React, { useMemo } from 'react';
import { parseLearnConclude } from '../../utils/learnHarness';
import { useLearnHarness } from './LearnHarnessContext';
import { InlineRichText } from './InlineRichText';

interface LearnConcludeCardProps {
  source: string;
}

const VERDICT_META: Record<
  'correct' | 'partial' | 'wrong',
  { label: string; borderClass: string; textClass: string }
> = {
  correct: {
    label: '已解对',
    borderClass: 'border-l-ok',
    textClass: 'text-ok',
  },
  partial: {
    label: '部分正确',
    borderClass: 'border-l-warn',
    textClass: 'text-warn',
  },
  wrong: {
    label: '待巩固',
    borderClass: 'border-l-bad',
    textClass: 'text-bad',
  },
};

export const LearnConcludeCard: React.FC<LearnConcludeCardProps> = React.memo(({ source }) => {
  const harness = useLearnHarness();
  const result = useMemo(() => parseLearnConclude(source), [source]);

  if (!result.ok) {
    return (
      <div className="not-prose my-3 rounded-md border border-line bg-paper px-3.5 py-2.5 text-xs text-ink-3">
        结题记录解析失败：{result.error}
      </div>
    );
  }

  const { target, verdict, errorType, hintsUsed, takeaway, needsRetest } = result.data;
  const meta = VERDICT_META[verdict];

  return (
    <div
      data-testid="learn-conclude-card"
      className={`not-prose my-3 rounded-md border border-line border-l-2 ${meta.borderClass} bg-paper px-4 py-3 text-[12.5px]`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-semibold ${meta.textClass}`}>{meta.label}</span>
          <span className="text-ink-3">·</span>
          <span className="font-medium text-ink">{target}</span>
          {errorType && (
            <>
              <span className="text-ink-3">·</span>
              <span className="text-warn">{errorType}</span>
            </>
          )}
          {hintsUsed > 0 && (
            <>
              <span className="text-ink-3">·</span>
              <span className="font-mono text-[11px] text-ink-3">
                提示 {hintsUsed} 级
              </span>
            </>
          )}
        </div>
        {needsRetest && (
          <span className="text-[11px] text-warn">已加入错题复测队列</span>
        )}
      </div>

      {takeaway && (
        <div className="mt-2 leading-relaxed text-ink-2">
          <InlineRichText text={takeaway} />
        </div>
      )}

      {harness?.onPracticeAction && (
        <div className="mt-2.5 flex justify-end border-t border-line/70 pt-2">
          <button
            type="button"
            disabled={harness.isStreaming}
            onClick={() =>
              void harness.onPracticeAction?.(
                `conclude:${target}`,
                '这道题我复盘完了，请结合我之前的掌握情况与待复测错题队列，换一个新情境出下一道强化题。'
              )
            }
            className="rounded bg-solid px-3 py-1 text-[11.5px] font-medium text-solid-fg transition hover:bg-solid-hover disabled:opacity-45"
          >
            继续下一题
          </button>
        </div>
      )}
    </div>
  );
});

LearnConcludeCard.displayName = 'LearnConcludeCard';
