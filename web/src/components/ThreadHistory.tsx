import { useMemo, useState } from 'react';
import { Loader2, PanelLeftClose, Search, SquarePen, Trash2 } from 'lucide-react';
import type { ThreadMeta } from '../types';
import { groupHistory } from '../utils/threadHistory';
import {
  filterThreadsForHistory,
  type HistoryScope,
  normalizeThreadSubject,
} from '../utils/threadScope';

interface Props {
  threads: ThreadMeta[];
  activeThreadId: string | null;
  currentSubject: string | null;
  runningIds: string[];
  overlay: boolean;
  onClose: () => void;
  onSelectThread: (id: string) => void;
  onCreateNewThread: () => void;
  onDeleteThread: (id: string) => void;
}

export function ThreadHistory({
  threads, activeThreadId, currentSubject, runningIds, overlay, onClose, onSelectThread, onCreateNewThread, onDeleteThread,
}: Props) {
  const [query, setQuery] = useState('');
  const normalizedSubject = normalizeThreadSubject(currentSubject);
  const [scope, setScope] = useState<HistoryScope>(normalizedSubject ? 'subject' : 'all');
  const effectiveScope: HistoryScope = normalizedSubject ? scope : 'all';

  const scopedThreads = useMemo(
    () => filterThreadsForHistory(threads, normalizedSubject, effectiveScope, activeThreadId),
    [threads, normalizedSubject, effectiveScope, activeThreadId]
  );
  const groups = useMemo(() => groupHistory(scopedThreads, query), [scopedThreads, query]);
  const finish = () => {
    setQuery('');
    if (overlay) onClose();
  };

  return (
    <>
      {overlay && <div className="absolute inset-0 z-40 bg-solid/20" onClick={onClose} />}
      <aside
        id="thread-history"
        aria-label="对话历史"
        className={`flex shrink-0 flex-col border-r border-line bg-paper ${
          overlay ? 'absolute inset-y-0 left-0 z-50 w-72 max-w-[86%] shadow-pop' : 'w-60'
        }`}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pl-4 pr-2">
          <h2 className="text-[13px] font-semibold text-ink">对话历史</h2>
          <button
            type="button"
            aria-label="收起对话历史"
            title="收起对话历史"
            onClick={onClose}
            className="rounded p-1.5 text-ink-2 transition hover:bg-muted hover:text-ink"
          >
            <PanelLeftClose size={15} />
          </button>
        </div>

        {normalizedSubject && (
          <div
            role="tablist"
            aria-label="历史对话范围"
            data-testid="history-scope-toggle"
            className="flex shrink-0 items-stretch gap-4 border-b border-line px-4"
          >
            {([
              ['subject', '当前学科'],
              ['all', '全部'],
            ] as const).map(([value, label]) => {
              const active = effectiveScope === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`history-scope-${value}`}
                  onClick={() => setScope(value)}
                  className={`-mb-px border-b-[1.5px] py-2 text-[12px] transition ${
                    active
                      ? 'border-accent font-semibold text-ink'
                      : 'border-transparent text-ink-3 hover:text-ink-2'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        <div className="space-y-2 px-3 pb-2 pt-2.5">
          <button
            type="button"
            onClick={() => { finish(); onCreateNewThread(); }}
            className="flex h-8 w-full items-center gap-2 rounded border border-line-strong bg-panel px-2.5 text-xs font-medium text-ink transition hover:bg-muted"
          >
            <SquarePen size={14} className="text-ink-2" />
            <span>新建对话</span>
          </button>
          <label className="flex items-center gap-2 rounded border border-line bg-panel px-2.5 py-1.5 text-ink-3 focus-within:border-accent">
            <Search size={13} />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={effectiveScope === 'subject' ? `搜索「${normalizedSubject}」对话` : '搜索标题或学科'}
              aria-label="搜索标题或学科"
              className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-ink-3"
            />
          </label>
        </div>

        <nav aria-label="历史对话" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
          {!groups.length && (
            <p className="px-2 py-6 text-center text-xs text-ink-3">
              {scopedThreads.length ? '没有匹配的对话' : effectiveScope === 'subject' ? `「${normalizedSubject}」暂无历史对话` : '暂无历史对话'}
            </p>
          )}
          {groups.map(([label, items]) => (
            <div key={label}>
              <h3 className="px-2 pb-1 pt-3 text-[11px] font-medium text-ink-3">{label}</h3>
              {items.map(thread => {
                const active = thread.id === activeThreadId;
                const running = runningIds.includes(thread.id);
                const title = thread.title.trim() || '新对话';
                const metaParts: React.ReactNode[] = [];
                if (thread.mode === 'teach') metaParts.push(<span key="mode">教学</span>);
                if (thread.mode === 'practice') metaParts.push(<span key="mode">刷题</span>);
                if (thread.plan_summary && thread.plan_summary.total > 0) {
                  metaParts.push(
                    <span key="plan" className="font-mono tabular-nums">
                      {thread.plan_summary.done}/{thread.plan_summary.total}
                    </span>
                  );
                }
                if (thread.subject && thread.subject !== '未分类') {
                  metaParts.push(<span key="subj" className="truncate">{thread.subject}</span>);
                }
                metaParts.push(<span key="cnt" className="shrink-0">{thread.message_count} 条</span>);

                return (
                  <div
                    key={thread.id}
                    className={`group flex items-center border-l-2 pr-1 transition ${
                      active
                        ? 'border-accent bg-selected text-ink'
                        : 'border-transparent text-ink-2 hover:bg-muted hover:text-ink'
                    }`}
                  >
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      title={title}
                      onClick={() => { finish(); if (!active) onSelectThread(thread.id); }}
                      className="min-w-0 flex-1 px-2 py-1.5 text-left"
                    >
                      <span className={`block truncate text-[12.5px] ${active ? 'font-semibold text-ink' : 'font-medium'}`}>
                        {title}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-1 text-[11px] text-ink-3">
                        {running && (
                          <span className="inline-flex shrink-0 items-center gap-1 text-accent">
                            <Loader2 size={11} className="animate-spin" />
                            <span>生成中</span>
                          </span>
                        )}
                        {metaParts.map((part, idx) => (
                          <span key={idx} className="inline-flex min-w-0 items-center gap-1">
                            {(idx > 0 || running) && <span aria-hidden="true">·</span>}
                            {part}
                          </span>
                        ))}
                      </span>
                    </button>
                    <button
                      type="button"
                      title="删除对话"
                      aria-label={`删除对话 ${title}`}
                      onClick={() => {
                        if (window.confirm(`确定删除对话「${title}」吗？${running ? '正在生成的回复也会停止。' : ''}`)) onDeleteThread(thread.id);
                      }}
                      className="rounded p-1.5 text-ink-3 hover:bg-bad-soft hover:text-bad focus:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>
    </>
  );
}
