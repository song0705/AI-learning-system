import React, { useState } from 'react';
import { Check, Trash2, X } from 'lucide-react';
import type { ConceptMasteryStatus, SubjectLearnerMemory } from '../../types';

interface LearnerMemoryPopoverProps {
  memory: SubjectLearnerMemory | null;
  subjectLabel: string;
  onClose: () => void;
  onResolveReview: (itemId: string) => Promise<void>;
  onDeleteConcept: (conceptId: string) => Promise<void>;
  onClearMemory: () => Promise<void>;
  onRetestReview: (concept: string, errorType: string) => void;
  onStudyConcept: (concept: string) => void;
}

const STATUS_META: Record<
  ConceptMasteryStatus,
  { glyph: string; label: string; textClass: string }
> = {
  misconception: { glyph: '!', label: '高信心误解', textClass: 'text-bad' },
  fragile: { glyph: '~', label: '脆弱掌握', textClass: 'text-warn' },
  learning: { glyph: '▸', label: '学习中', textClass: 'text-ink-2' },
  mastered: { glyph: '✓', label: '已稳固', textClass: 'text-ok' },
};

export const LearnerMemoryPopover: React.FC<LearnerMemoryPopoverProps> = ({
  memory,
  subjectLabel,
  onClose,
  onResolveReview,
  onDeleteConcept,
  onClearMemory,
  onRetestReview,
  onStudyConcept,
}) => {
  const pendingReviews = (memory?.review_queue ?? []).filter((r) => !r.resolved);
  const concepts = memory?.concepts ?? [];
  const [tab, setTab] = useState<'reviews' | 'concepts'>(
    pendingReviews.length > 0 ? 'reviews' : 'concepts'
  );
  const [confirmClear, setConfirmClear] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const stats = memory?.stats;

  return (
    <div
      role="dialog"
      aria-label="跨会话学习画像与错题复测"
      data-testid="learner-memory-popover"
      className="absolute right-3 top-full z-40 mt-1.5 flex max-h-[74vh] w-[420px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-md border border-line bg-panel shadow-pop"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink">
            学习画像 · {subjectLabel || '通用对话'}
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-ink-3">
            已稳固 {stats?.mastered_count ?? 0} · 脆弱 {stats?.fragile_count ?? 0} · 误解{' '}
            {stats?.misconception_count ?? 0} · 待复测 {pendingReviews.length}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭学习画像"
          className="rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Underline Tabs */}
      <div className="flex items-center gap-5 border-b border-line px-4">
        <button
          type="button"
          data-testid="memory-tab-reviews"
          onClick={() => setTab('reviews')}
          className={`-mb-px border-b-[1.5px] py-2 text-[12px] transition ${
            tab === 'reviews'
              ? 'border-ink font-medium text-ink'
              : 'border-transparent text-ink-3 hover:text-ink-2'
          }`}
        >
          待复测错题 ({pendingReviews.length})
        </button>
        <button
          type="button"
          data-testid="memory-tab-concepts"
          onClick={() => setTab('concepts')}
          className={`-mb-px border-b-[1.5px] py-2 text-[12px] transition ${
            tab === 'concepts'
              ? 'border-ink font-medium text-ink'
              : 'border-transparent text-ink-3 hover:text-ink-2'
          }`}
        >
          掌握图谱 ({concepts.length})
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        {tab === 'reviews' ? (
          pendingReviews.length === 0 ? (
            <div className="py-6 text-center text-xs leading-relaxed text-ink-3">
              当前学科暂无待复测错题。
              <div className="mt-1">
                在「教学」或「刷题」模式中做错、标记不确定或高提示通过的考点会自动收入此处。
              </div>
            </div>
          ) : (
            <div className="divide-y divide-line">
              {pendingReviews.map((item) => (
                <div key={item.id} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                        <span className="font-medium text-ink">{item.concept}</span>
                        <span
                          className={`text-[11px] ${
                            item.priority >= 2 ? 'text-bad font-medium' : 'text-warn'
                          }`}
                        >
                          {item.error_type}
                        </span>
                        {item.confidence !== null && (
                          <span className="font-mono text-[10.5px] text-ink-3">
                            信心 {item.confidence}%
                          </span>
                        )}
                      </div>
                      {item.question_text && item.question_text !== item.concept && (
                        <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-ink-2">
                          {item.question_text}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={async () => {
                        setBusyId(item.id);
                        try {
                          await onResolveReview(item.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-ink-3 transition hover:bg-muted hover:text-ok"
                    >
                      <Check className="h-3 w-3" />
                      <span>标为已掌握</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onRetestReview(item.concept, item.error_type);
                        onClose();
                      }}
                      className="rounded bg-solid px-2.5 py-0.5 text-[11px] font-medium text-solid-fg transition hover:bg-solid-hover"
                    >
                      定向复测
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : concepts.length === 0 ? (
          <div className="py-6 text-center text-xs leading-relaxed text-ink-3">
            尚未沉淀本学科概念掌握记录。
            <div className="mt-1">
              完成摸底、路线图检验或刷题后，这里会自动跨会话记住你的掌握边界。
            </div>
          </div>
        ) : (
          <div className="divide-y divide-line">
            {concepts.map((c) => {
              const meta = STATUS_META[c.status] ?? STATUS_META.learning;
              return (
                <div key={c.id} className="group flex items-start justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[12.5px]">
                      <span className={`w-3 shrink-0 text-center font-mono font-semibold ${meta.textClass}`}>
                        {meta.glyph}
                      </span>
                      <span className="truncate font-medium text-ink" title={c.title}>
                        {c.title}
                      </span>
                      <span className={`shrink-0 text-[11px] ${meta.textClass}`}>
                        {meta.label}
                      </span>
                    </div>
                    <div className="mt-0.5 pl-5 font-mono text-[10.5px] text-ink-3">
                      {c.attempts > 0
                        ? `作答 ${c.correct_count}/${c.attempts}${
                            c.avg_confidence !== null ? ` · 均信心 ${Math.round(c.avg_confidence)}%` : ''
                          }`
                        : '来自路线图 / 摸底诊断'}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        onStudyConcept(c.title);
                        onClose();
                      }}
                      className="rounded px-2 py-0.5 text-[11px] text-ink-2 transition hover:bg-muted hover:text-accent"
                    >
                      巩固
                    </button>
                    <button
                      type="button"
                      disabled={busyId === c.id}
                      onClick={async () => {
                        setBusyId(c.id);
                        try {
                          await onDeleteConcept(c.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      title="移除此记录"
                      aria-label={`移除 ${c.title}`}
                      className="rounded p-1 text-ink-3 opacity-0 transition hover:bg-bad-soft hover:text-bad group-hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer */}
      {(concepts.length > 0 || pendingReviews.length > 0) && (
        <div className="flex items-center justify-between border-t border-line bg-paper/60 px-4 py-2 text-[11px]">
          <span className="text-ink-3">跨会话自动注入教学与刷题</span>
          {confirmClear ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  await onClearMemory();
                  setConfirmClear(false);
                }}
                className="rounded bg-bad px-2 py-0.5 text-[10.5px] font-medium text-white"
              >
                确认清空
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="rounded bg-line px-2 py-0.5 text-[10.5px] text-ink-2"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="text-ink-3 transition hover:text-bad"
            >
              清空画像
            </button>
          )}
        </div>
      )}
    </div>
  );
};
