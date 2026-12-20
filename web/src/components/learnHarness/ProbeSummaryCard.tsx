import React, { useMemo } from 'react';
import { parseProbeSummary } from '../../utils/learnHarness';
import { InlineRichText } from './InlineRichText';

interface ProbeSummaryCardProps {
  source: string;
}

export const ProbeSummaryCard: React.FC<ProbeSummaryCardProps> = React.memo(({ source }) => {
  const result = useMemo(() => parseProbeSummary(source), [source]);

  if (!result.ok) {
    return (
      <div className="not-prose my-3 rounded-md border border-line bg-paper px-3.5 py-2.5 text-xs text-ink-3">
        摸底诊断块解析失败：{result.error}
      </div>
    );
  }

  const { goal, solidGround, gaps, startingPoint } = result.data;

  return (
    <div
      data-testid="probe-summary-card"
      className="not-prose my-3 rounded-md border border-line bg-paper px-4 py-3 text-[13px]"
    >
      <div className="mb-2 flex items-center justify-between border-b border-line pb-1.5">
        <span className="text-[11.5px] font-semibold tracking-wide text-ink-2">
          摸底诊断结论 · 切入教学
        </span>
        <span className="font-mono text-[10.5px] text-ok">PROBE DONE</span>
      </div>

      <div className="space-y-2 text-[12.5px] leading-relaxed">
        {goal && (
          <div>
            <span className="text-ink-3">学习目标：</span>
            <span className="font-medium text-ink">
              <InlineRichText text={goal} />
            </span>
          </div>
        )}

        {solidGround.length > 0 && (
          <div>
            <div className="text-[11.5px] font-medium text-ok">已稳固掌握（起点下界）</div>
            <ul className="mt-0.5 space-y-0.5 pl-4 text-ink-2 list-disc">
              {solidGround.map((item, idx) => (
                <li key={idx}>
                  <InlineRichText text={item} />
                </li>
              ))}
            </ul>
          </div>
        )}

        {gaps.length > 0 && (
          <div>
            <div className="text-[11.5px] font-medium text-warn">待补缺口（卡壳上界）</div>
            <ul className="mt-0.5 space-y-0.5 pl-4 text-ink-2 list-disc">
              {gaps.map((item, idx) => (
                <li key={idx}>
                  <InlineRichText text={item} />
                </li>
              ))}
            </ul>
          </div>
        )}

        {startingPoint && (
          <div className="border-t border-line/80 pt-2 text-ink-2">
            <span className="text-ink-3">第一步切入：</span>
            <InlineRichText text={startingPoint} />
          </div>
        )}
      </div>
    </div>
  );
});

ProbeSummaryCard.displayName = 'ProbeSummaryCard';
