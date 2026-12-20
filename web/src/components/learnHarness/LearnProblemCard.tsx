import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  Lightbulb,
  Loader2,
  Send,
} from 'lucide-react';
import {
  HINT_RUNG_LABELS,
  formatPracticeSubmitMessage,
  hashString,
  parseLearnProblem,
  type PersistedQuestionAnswer,
} from '../../utils/learnHarness';
import { InlineRichText } from './InlineRichText';
import { useLearnHarness } from './LearnHarnessContext';

interface LearnProblemCardProps {
  source: string;
}

export const LearnProblemCard: React.FC<LearnProblemCardProps> = React.memo(({ source }) => {
  const ctx = useLearnHarness();
  const parsed = useMemo(() => parseLearnProblem(source), [source]);
  const problemKey = useMemo(
    () => `${ctx.messageId || 'preview'}:p:${hashString(source.trim())}`,
    [ctx.messageId, source]
  );
  const saved: PersistedQuestionAnswer | undefined = ctx.questionAnswers[problemKey];

  const [thinking, setThinking] = useState('');
  const [hintsUsed, setHintsUsed] = useState<number>(saved?.hints_used ?? 0);
  const [localRevealed, setLocalRevealed] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  if (!parsed.ok) {
    return (
      <div className="not-prose my-3 rounded-md border border-line bg-muted/70 p-3 text-xs text-warn">
        <div className="flex items-center gap-1.5 font-semibold">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn" />
          <span>练习题解析失败：{parsed.error}</span>
        </div>
      </div>
    );
  }

  const p = parsed.data;
  const isConcluded = Boolean(saved?.concluded || localRevealed);
  const interactive = Boolean(ctx.onPracticeAction);
  const nextRung = Math.min(hintsUsed, HINT_RUNG_LABELS.length - 1);

  const handleAttempt = async () => {
    if (!ctx.onPracticeAction || ctx.isStreaming || isBusy || !thinking.trim()) return;
    setIsBusy(true);
    try {
      const msg = formatPracticeSubmitMessage(p, thinking, 'attempt');
      setThinking('');
      await ctx.onPracticeAction(problemKey, msg);
    } finally {
      setIsBusy(false);
    }
  };

  const handleHint = async () => {
    if (!ctx.onPracticeAction || isBusy) return;
    const rung = Math.min(hintsUsed, HINT_RUNG_LABELS.length - 1);
    if (rung < p.hints.length) {
      // Reveal the next built-in local hint without spending an LLM turn
      const nextCount = rung + 1;
      setHintsUsed(nextCount);
      setIsBusy(true);
      try {
        const hintState: PersistedQuestionAnswer = {
          kind: 'problem',
          question_text: p.statement,
          hints_used: nextCount,
          concluded: false,
          answered_at: new Date().toISOString(),
        };
        await ctx.onPracticeAction(problemKey, '', hintState);
      } finally {
        setIsBusy(false);
      }
      return;
    }
    if (ctx.isStreaming) return;
    setIsBusy(true);
    try {
      setHintsUsed((h) => Math.min(HINT_RUNG_LABELS.length, h + 1));
      const msg = formatPracticeSubmitMessage(p, thinking, 'hint', rung);
      await ctx.onPracticeAction(problemKey, msg);
    } finally {
      setIsBusy(false);
    }
  };

  const handleConclude = async () => {
    setLocalRevealed(true);
    if (!ctx.onPracticeAction) return;
    setIsBusy(true);
    try {
      const concludeAns: PersistedQuestionAnswer = {
        kind: 'problem',
        question_text: p.statement,
        concluded: true,
        hints_used: hintsUsed,
        thinking: thinking.trim() || undefined,
        answered_at: new Date().toISOString(),
      };
      await ctx.onPracticeAction(problemKey, '', concludeAns);
    } finally {
      setIsBusy(false);
    }
  };

  const handleNextProblem = async () => {
    if (!ctx.onPracticeAction || ctx.isStreaming || isBusy) return;
    setIsBusy(true);
    try {
      await ctx.onPracticeAction(problemKey, formatPracticeSubmitMessage(p, '', 'next'));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div
      data-testid="learn-problem-card"
      className="not-prose my-3 rounded-md border border-line bg-panel p-3.5"
    >
      {/* Header row — intentionally hides `target` & `solution` while active! */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-ink-3">
            练习
          </span>
          <span
            title={`难度 ${p.difficulty}/3`}
            className="inline-flex items-center gap-1"
          >
            {[1, 2, 3].map((dot) => (
              <span
                key={dot}
                className={`h-1.5 w-1.5 rounded-full ${
                  dot <= p.difficulty
                    ? 'bg-ink-2'
                    : 'bg-line'
                }`}
              />
            ))}
          </span>
        </div>

        {isConcluded ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-ok">
            <CheckCircle2 className="h-3.5 w-3.5" />
            已揭晓解析
          </span>
        ) : (
          hintsUsed > 0 && (
            <span className="text-[11px] font-medium text-warn">
              已用提示 R0–R{hintsUsed - 1}
            </span>
          )
        )}
      </div>

      {/* Problem statement */}
      <div className="mb-3 text-[13.5px] font-medium leading-relaxed text-ink">
        <InlineRichText text={p.statement} />
      </div>

      {/* Optional built-in quick hint display for rungs already requested */}
      {!isConcluded && hintsUsed > 0 && p.hints.length > 0 && (
        <div className="mb-3 space-y-1.5">
          {p.hints.slice(0, hintsUsed).map((h, idx) => (
            <div
              key={idx}
              className="border-l-2 border-warn/70 py-1 pl-3 text-[12px] text-ink-2"
            >
              <span className="font-semibold">{HINT_RUNG_LABELS[idx] ?? `提示 ${idx + 1}`}：</span>
              <InlineRichText text={h} inline />
            </div>
          ))}
        </div>
      )}

      {/* Active thinking & R0–R5 hint controls */}
      {!isConcluded && interactive && (
        <div className="rounded border border-line bg-paper p-2.5 focus-within:border-accent/60 focus-within:bg-panel">
          <div className="mb-1 text-[10.5px] font-bold uppercase tracking-wider text-ink-2">
            写下你的推导 / 解法
          </div>
          <textarea
            rows={2}
            value={thinking}
            disabled={isBusy}
            onChange={(e) => setThinking(e.target.value)}
            placeholder="先自己写下解题思路，卡住了可点「最小提示」按 R0–R5 逐级解锁…"
            data-testid="learn-problem-input"
            className="w-full resize-none bg-transparent text-[12.5px] leading-relaxed text-ink placeholder:text-ink-3 focus:outline-none"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={ctx.isStreaming || isBusy || hintsUsed >= HINT_RUNG_LABELS.length}
                data-testid="learn-problem-hint-btn"
                onClick={() => void handleHint()}
                className="inline-flex items-center gap-1 rounded border border-line bg-muted px-2.5 py-1 text-[11.5px] font-medium text-warn transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Lightbulb className="h-3.5 w-3.5" />
                <span>
                  {hintsUsed >= HINT_RUNG_LABELS.length
                    ? '提示已全部展开'
                    : `最小提示 (R${nextRung})`}
                </span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                data-testid="learn-problem-reveal-btn"
                onClick={() => void handleConclude()}
                className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2.5 py-1 text-[11.5px] font-medium text-ink-2 transition hover:bg-muted"
              >
                <Eye className="h-3.5 w-3.5" />
                <span>结束并看解析</span>
              </button>
            </div>

            <button
              type="button"
              disabled={ctx.isStreaming || isBusy || !thinking.trim()}
              data-testid="learn-problem-submit"
              onClick={() => void handleAttempt()}
              className="inline-flex items-center gap-1 rounded bg-solid px-3 py-1 text-[11.5px] font-semibold text-solid-fg transition hover:bg-solid-hover disabled:cursor-not-allowed disabled:bg-line disabled:text-ink-3"
            >
              {isBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Send className="h-3 w-3" />
              )}
              <span>提交思路</span>
            </button>
          </div>
        </div>
      )}

      {/* Concluded solution reveal */}
      {isConcluded && (
        <div
          data-testid="learn-problem-solution"
          className="space-y-2.5 border-l-2 border-line-strong py-1 pl-3 text-[12.5px] leading-relaxed"
        >
          {p.target && (
            <div className="text-[11.5px] text-ink-2">
              <span className="font-semibold text-accent">考查目标：</span>
              {p.target}
            </div>
          )}
          {p.keyMoves.length > 0 && (
            <div>
              <div className="mb-1 text-[11.5px] font-semibold text-accent">
                关键决策点
              </div>
              <ol className="m-0 list-decimal space-y-0.5 pl-4 text-ink-2">
                {p.keyMoves.map((m, i) => (
                  <li key={i}>
                    <InlineRichText text={m} inline />
                  </li>
                ))}
              </ol>
            </div>
          )}
          {p.solution && (
            <div>
              <div className="mb-1 text-[11.5px] font-semibold text-accent">
                参考解答
              </div>
              <InlineRichText text={p.solution} />
            </div>
          )}
          {interactive && (
            <div className="flex justify-end pt-1">
              <button
                type="button"
                disabled={ctx.isStreaming || isBusy}
                onClick={() => void handleNextProblem()}
                className="inline-flex items-center gap-1 rounded bg-solid px-3 py-1.5 text-[11.5px] font-semibold text-solid-fg transition hover:bg-solid-hover disabled:opacity-45"
              >
                <span>下一题</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
LearnProblemCard.displayName = 'LearnProblemCard';
