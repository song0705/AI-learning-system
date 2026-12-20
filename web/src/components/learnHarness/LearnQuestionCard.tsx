import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Loader2,
} from 'lucide-react';
import {
  DEFAULT_CONFIDENCE,
  QUESTION_KIND_LABELS,
  formatAnswerFollowupMessage,
  gradeLearnQuestion,
  hashString,
  isGradedChoiceQuestion,
  optionLetterAt,
  parseLearnQuestion,
  questionNeedsReveal,
  shuffleOptionsDeterministic,
  type PersistedQuestionAnswer,
} from '../../utils/learnHarness';
import { ConfidenceControl, ConfidenceReadout } from './ConfidenceRail';
import { InlineRichText } from './InlineRichText';
import { useLearnHarness } from './LearnHarnessContext';

interface LearnQuestionCardProps {
  source: string;
  isDark: boolean;
}

export const LearnQuestionCard: React.FC<LearnQuestionCardProps> = React.memo(
  ({ source, isDark }) => {
    const ctx = useLearnHarness();
    const parsed = useMemo(() => parseLearnQuestion(source), [source]);
    const questionKey = useMemo(
      () => `${ctx.messageId || 'preview'}:q:${hashString(source.trim())}`,
      [ctx.messageId, source]
    );
    const savedAnswer: PersistedQuestionAnswer | undefined =
      ctx.questionAnswers[questionKey];

    const [revealed, setRevealed] = useState(false);
    const [selectedValues, setSelectedValues] = useState<string[]>([]);
    const [dontKnow, setDontKnow] = useState(false);
    const [otherChecked, setOtherChecked] = useState(false);
    const [otherText, setOtherText] = useState('');
    const [freeText, setFreeText] = useState('');
    const [thinking, setThinking] = useState('');
    const [confidence, setConfidence] = useState<number>(DEFAULT_CONFIDENCE);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [thinkingOpen, setThinkingOpen] = useState(true);

    const shuffledOptions = useMemo(() => {
      if (!parsed.ok) return [];
      // Keep `ask` option order intact; deterministically shuffle graded quiz options
      if (parsed.data.kind === 'ask') return parsed.data.options;
      return shuffleOptionsDeterministic(parsed.data.options, questionKey);
    }, [parsed, questionKey]);

    if (!parsed.ok) {
      return (
        <div className="not-prose my-3 rounded-md border border-line bg-muted/70 p-3 text-xs text-warn">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn" />
            <span>交互题目解析失败：{parsed.error}</span>
          </div>
          <pre className="mt-2 max-h-40 overflow-auto rounded bg-panel/80 p-2 font-mono text-[11px]">
            {source}
          </pre>
        </div>
      );
    }

    const q = parsed.data;
    const kindMeta = QUESTION_KIND_LABELS[q.kind];
    const isGraded = isGradedChoiceQuestion(q);
    const hasOptions = shuffledOptions.length > 0;
    const isFreeTextMode = q.kind === 'recall' || (!hasOptions && q.kind === 'ask');
    const needsReveal = questionNeedsReveal(q);
    const interactive = Boolean(ctx.onSubmitAnswer);

    // ------------------------------------------------------------------
    // State C: Answered / Dismissed Record Card (LearnHarness AnsweredCard)
    // ------------------------------------------------------------------
    if (savedAnswer) {
      if (savedAnswer.dismissed) {
        return (
          <details
            data-testid="learn-question-dismissed"
            className="not-prose my-3 rounded-md border border-line bg-paper px-3.5 py-2.5 text-xs"
          >
            <summary className="flex cursor-pointer items-center justify-between gap-2 text-ink-2">
              <span className="truncate font-medium">
                {kindMeta.zh}（已跳过）· {q.question}
              </span>
              <span className="shrink-0 text-[11px]">查看原题</span>
            </summary>
            <div className="mt-2.5 border-t border-line pt-2.5 text-[13px] text-ink-2">
              <InlineRichText text={q.question} />
              {q.explanation && (
                <div className="mt-2 rounded bg-panel px-3 py-2 text-xs text-ink-2">
                  <span className="font-semibold text-ink">解析：</span>
                  <InlineRichText text={q.explanation} inline />
                </div>
              )}
            </div>
          </details>
        );
      }

      const selectedSet = new Set(savedAnswer.selected_values ?? []);
      const correctSet = new Set(q.correctAnswers);

      return (
        <div
          data-testid="learn-question-answered"
          className="not-prose my-3 rounded-md border border-line bg-panel p-3.5"
        >
          {/* Eyebrow + Verdict */}
          <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px]">
            <span className="font-semibold text-ink-3">
              {kindMeta.zh}
            </span>
            {q.nodeId && (
              <span className="font-mono text-ink-3">
                · {q.nodeId}
              </span>
            )}
            {isGraded &&
              (savedAnswer.dont_know ? (
                <span className="text-ink-3">· 不确定</span>
              ) : savedAnswer.correct ? (
                <span className="font-medium text-ok">· 正确</span>
              ) : (
                <span className="font-medium text-bad">· 错误</span>
              ))}
          </div>

          <div className="mb-2.5 font-body text-[14px] leading-relaxed text-ink">
            <InlineRichText text={q.question} />
          </div>

          {hasOptions && (
            <div className="mb-2.5 space-y-1.5">
              {shuffledOptions.map((opt, idx) => {
                const isSel = selectedSet.has(opt.value);
                const isKey = isGraded && correctSet.has(opt.value);
                let rowCls = 'border-line bg-panel text-ink-2';
                let ltrCls = 'text-ink-3';
                if (isKey) {
                  rowCls = 'border-ok/60 bg-panel text-ink';
                  ltrCls = 'text-ok';
                } else if (isSel && isGraded && !isKey) {
                  rowCls = 'border-bad/50 bg-bad-soft text-bad';
                  ltrCls = 'text-bad';
                } else if (isSel) {
                  rowCls = 'border-accent bg-panel text-ink';
                  ltrCls = 'text-accent';
                }
                return (
                  <div
                    key={opt.value}
                    className={`flex items-baseline gap-2.5 rounded border px-3 py-1.5 text-[13px] leading-snug ${rowCls}`}
                  >
                    <span className={`w-4 shrink-0 font-mono text-[12px] font-semibold ${ltrCls}`}>
                      {isKey ? '✓' : isSel && isGraded ? '×' : optionLetterAt(idx)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <InlineRichText text={opt.label} inline />
                    </div>
                  </div>
                );
              })}
              {savedAnswer.other_text && (
                <div className="rounded border border-accent bg-panel px-3 py-1.5 text-[12.5px] text-ink">
                  「{savedAnswer.other_text}」
                </div>
              )}
              {savedAnswer.dont_know && (
                <p className="m-0 text-xs text-ink-3">
                  已选「不确定」
                </p>
              )}
            </div>
          )}

          {savedAnswer.free_text && (
            <div className="mb-2.5 rounded-md border border-line bg-paper px-3 py-2 text-[12.5px] text-ink">
              <div className="mb-0.5 text-[10.5px] font-semibold text-ink-2">
                你的回答
              </div>
              <div className="whitespace-pre-wrap">{savedAnswer.free_text}</div>
            </div>
          )}

          {isGraded && typeof savedAnswer.confidence === 'number' && (
            <div className="mb-2.5">
              <ConfidenceReadout value={savedAnswer.confidence} isDark={isDark} />
            </div>
          )}

          {savedAnswer.thinking && (
            <div className="mb-2.5 rounded-md border border-line bg-paper">
              <button
                type="button"
                onClick={() => setThinkingOpen((v) => !v)}
                className="flex w-full items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-ink-2"
              >
                {thinkingOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>你的思路</span>
              </button>
              {thinkingOpen && (
                <div className="border-t border-line px-3 py-2 text-[12px] leading-relaxed text-ink-2 whitespace-pre-wrap">
                  {savedAnswer.thinking}
                </div>
              )}
            </div>
          )}

          {q.explanation && (
            <div className="border-l-2 border-line-strong pl-3 py-0.5 text-[12.5px] leading-relaxed text-ink-2">
              <span className="font-semibold text-ink">解析：</span>
              <InlineRichText text={q.explanation} inline />
            </div>
          )}

          {q.committed && (
            <div className="mt-2 border-l-2 border-line-strong pl-3 py-0.5 text-[12.5px] leading-relaxed text-ink-2">
              <span className="font-semibold text-ink">参考答案：</span>
              <InlineRichText text={q.committed} inline />
            </div>
          )}
        </div>
      );
    }

    // ------------------------------------------------------------------
    // State A: Collapsed Reveal Bar for `check` questions (LearnHarness law!)
    // ------------------------------------------------------------------
    if (needsReveal && !revealed && interactive) {
      return (
        <button
          type="button"
          data-testid="learn-question-reveal-bar"
          onClick={() => setRevealed(true)}
          className="not-prose group my-3 flex w-full items-center justify-between gap-2 rounded border border-line bg-panel px-3 py-2 text-left transition hover:border-line-strong hover:bg-muted"
        >
          <span className="text-[12px] font-medium text-ink">
            检验理解{q.nodeId ? ` · ${q.nodeId}` : ''}
          </span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-3 transition group-hover:text-ink" />
        </button>
      );
    }

    // ------------------------------------------------------------------
    // State B: Pending Interactive Card (with Confidence + Thinking field)
    // ------------------------------------------------------------------
    const canSubmit =
      interactive &&
      !ctx.isStreaming &&
      !isSubmitting &&
      (dontKnow ||
        selectedValues.length > 0 ||
        (otherChecked && otherText.trim().length > 0) ||
        (isFreeTextMode && freeText.trim().length > 0));

    const toggleVal = (val: string) => {
      setDontKnow(false);
      if (q.multiSelect) {
        setSelectedValues((prev) =>
          prev.includes(val) ? prev.filter((x) => x !== val) : [...prev, val]
        );
      } else {
        setOtherChecked(false);
        setSelectedValues([val]);
      }
    };

    const handleSubmit = async () => {
      if (!canSubmit || !ctx.onSubmitAnswer) return;
      setIsSubmitting(true);
      try {
        const answer = gradeLearnQuestion(q, {
          selectedValues,
          dontKnow,
          otherText: otherChecked ? otherText : '',
          freeText: isFreeTextMode ? freeText : '',
          thinking,
          confidence: isGraded && !dontKnow ? confidence : null,
        });
        const followup = formatAnswerFollowupMessage(q, answer);
        await ctx.onSubmitAnswer(questionKey, answer, followup);
      } finally {
        setIsSubmitting(false);
      }
    };

    const handleDismiss = async () => {
      if (!ctx.onSubmitAnswer || isSubmitting) return;
      setIsSubmitting(true);
      try {
        const dismissedAns = gradeLearnQuestion(q, {
          selectedValues: [],
          dismissed: true,
        });
        await ctx.onSubmitAnswer(questionKey, dismissedAns, undefined);
      } finally {
        setIsSubmitting(false);
      }
    };

    const handleCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!interactive || isSubmitting) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSubmit) {
        e.preventDefault();
        void handleSubmit();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName?.toLowerCase();
      const inputType = tag === 'input' ? (targetEl as HTMLInputElement).type : '';
      if (
        tag === 'textarea' ||
        (tag === 'input' && inputType !== 'radio' && inputType !== 'checkbox' && inputType !== 'range')
      ) {
        return;
      }
      if (isFreeTextMode) return;
      if (e.key === '0' && isGraded) {
        e.preventDefault();
        setDontKnow((prev) => {
          const next = !prev;
          if (next) {
            setSelectedValues([]);
            setOtherChecked(false);
          }
          return next;
        });
        return;
      }
      let idx = -1;
      if (/^[1-9]$/.test(e.key)) {
        idx = Number(e.key) - 1;
      } else if (/^[a-i]$/i.test(e.key)) {
        idx = e.key.toLowerCase().charCodeAt(0) - 97;
      }
      if (idx >= 0 && idx < shuffledOptions.length) {
        e.preventDefault();
        toggleVal(shuffledOptions[idx].value);
      }
    };

    return (
      <div
        data-testid="learn-question-pending"
        data-question-kind={q.kind}
        tabIndex={-1}
        onKeyDown={handleCardKeyDown}
        className="not-prose my-3 border-t border-line pt-3 outline-none"
      >
        {/* Kicker row */}
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-ink-3">
            <span>{kindMeta.zh}</span>
            {q.multiSelect && <span className="font-normal">· 可多选</span>}
            {q.nodeId && <span className="font-mono font-normal">· {q.nodeId}</span>}
          </div>

          {interactive && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void handleDismiss()}
              className="rounded px-1.5 py-0.5 text-[11px] text-ink-3 transition hover:bg-muted hover:text-ink"
            >
              跳过
            </button>
          )}
        </div>

        {/* Question stem */}
        <div className="mb-2 font-body text-[14.5px] leading-relaxed text-ink">
          <InlineRichText text={q.question} />
        </div>
        {q.details && (
          <div className="mb-2.5 text-[12px] leading-relaxed text-ink-2">
            <InlineRichText text={q.details} />
          </div>
        )}

        {/* Options list: clean letter + plain text, selected = border-accent + accent letter, NO colored fill */}
        {hasOptions && (
          <div className="mb-3 space-y-1.5">
            {shuffledOptions.map((opt, idx) => {
              const selected = !dontKnow && selectedValues.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={!interactive || isSubmitting}
                  data-testid={`learn-option-${idx}`}
                  onClick={() => toggleVal(opt.value)}
                  className={`flex w-full items-baseline gap-2.5 rounded border px-3 py-2 text-left text-[13px] leading-snug transition ${
                    selected
                      ? 'border-accent bg-panel text-ink'
                      : 'border-line bg-panel text-ink-2 hover:border-line-strong hover:text-ink'
                  }`}
                >
                  <span
                    className={`w-4 shrink-0 font-mono text-[12px] font-semibold ${
                      selected ? 'text-accent' : 'text-ink-3'
                    }`}
                  >
                    {selected && q.multiSelect ? '✓' : optionLetterAt(idx)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <InlineRichText text={opt.label} inline />
                    {opt.description && (
                      <div className="mt-0.5 text-[11.5px] text-ink-3">
                        <InlineRichText text={opt.description} inline />
                      </div>
                    )}
                  </div>
                </button>
              );
            })}

            {/* Built-in dashed "I don't know" row for graded quizzes */}
            {isGraded && (
              <button
                type="button"
                disabled={!interactive || isSubmitting}
                data-testid="learn-option-dont-know"
                onClick={() => {
                  setDontKnow((prev) => {
                    if (!prev) setSelectedValues([]);
                    return !prev;
                  });
                }}
                className={`flex w-full items-baseline gap-2.5 rounded border border-dashed px-3 py-2 text-left text-[12.5px] transition ${
                  dontKnow
                    ? 'border-accent bg-panel font-medium text-ink'
                    : 'border-line-strong bg-transparent text-ink-3 hover:text-ink-2'
                }`}
              >
                <span className={`w-4 shrink-0 font-mono text-[12px] font-semibold ${dontKnow ? 'text-accent' : 'text-ink-3'}`}>
                  ?
                </span>
                <span>不确定</span>
              </button>
            )}

            {/* Inline "Other…" editable row for ungraded ask questions */}
            {q.kind === 'ask' && (
              <div
                className={`flex items-center gap-2.5 rounded border border-dashed px-3 py-1.5 text-[12.5px] transition ${
                  otherChecked
                    ? 'border-accent bg-panel'
                    : 'border-line-strong'
                }`}
              >
                <input
                  type={q.multiSelect ? 'checkbox' : 'radio'}
                  checked={otherChecked}
                  onChange={(e) => {
                    setOtherChecked(e.target.checked);
                    if (e.target.checked && !q.multiSelect) setSelectedValues([]);
                  }}
                  aria-label="其他自定义回答"
                  className="h-3.5 w-3.5 accent-accent"
                />
                <input
                  type="text"
                  value={otherText}
                  onFocus={() => {
                    setOtherChecked(true);
                    if (!q.multiSelect) setSelectedValues([]);
                  }}
                  onChange={(e) => setOtherText(e.target.value)}
                  placeholder="其他…"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink placeholder:text-ink-3 focus:outline-none"
                />
              </div>
            )}
          </div>
        )}

        {/* Free-text response box for `recall` or optionless `ask` */}
        {isFreeTextMode && (
          <textarea
            rows={2}
            value={freeText}
            disabled={!interactive || isSubmitting}
            onChange={(e) => setFreeText(e.target.value)}
            placeholder={
              q.kind === 'recall'
                ? '试着用自己的话写出结论与关键依据…'
                : '输入你的回答…'
            }
            className="mb-3 w-full resize-none rounded-md border border-line bg-paper px-3 py-2 text-[12.5px] leading-relaxed text-ink placeholder:text-ink-3 focus:border-accent focus:bg-panel focus:outline-none focus:ring-2 focus:ring-accent/12"
          />
        )}

        {/* LearnHarness 6-stop Confidence Slider */}
        {isGraded && (
          <div className="mb-3 px-0.5">
            <ConfidenceControl
              value={confidence}
              disabled={dontKnow || !interactive || isSubmitting}
              isDark={isDark}
              onChange={setConfidence}
            />
          </div>
        )}

        {/* Signature LearnHarness "Your thinking" transfer field + docked Submit */}
        {interactive && (
          <div className="rounded-md border border-line bg-paper p-2.5 transition focus-within:border-accent/60 focus-within:bg-panel">
            <div className="mb-1 text-[10.5px] font-bold uppercase tracking-wider text-ink-2">
              写下你的思路
            </div>
            <textarea
              rows={q.kind === 'probe' ? 1 : 2}
              value={thinking}
              disabled={isSubmitting}
              onChange={(e) => setThinking(e.target.value)}
              placeholder="为什么选这个？哪里拿不准？直接说出来有助于 AI 精准诊断…"
              data-testid="learn-thinking-input"
              className="w-full resize-none bg-transparent text-[12.5px] leading-relaxed text-ink placeholder:text-ink-3 focus:outline-none"
            />
            <div className="mt-1.5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={!canSubmit}
                data-testid="learn-question-submit"
                onClick={() => void handleSubmit()}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-solid px-2.5 text-[12px] font-medium text-solid-fg transition hover:bg-solid-hover disabled:cursor-not-allowed disabled:bg-line disabled:text-ink-3"
              >
                {isSubmitting && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>提交</span>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }
);
LearnQuestionCard.displayName = 'LearnQuestionCard';
