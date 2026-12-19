import { useState } from 'react';
import { Loader2, PanelLeftClose, Search, SquarePen, Trash2 } from 'lucide-react';
import type { ThreadMeta } from '../types';
import { groupHistory } from '../utils/threadHistory';

interface Props {
  threads: ThreadMeta[];
  activeThreadId: string | null;
  runningIds: string[];
  overlay: boolean;
  onClose: () => void;
  onSelectThread: (id: string) => void;
  onCreateNewThread: () => void;
  onDeleteThread: (id: string) => void;
}

export function ThreadHistory({
  threads, activeThreadId, runningIds, overlay, onClose, onSelectThread, onCreateNewThread, onDeleteThread,
}: Props) {
  const [query, setQuery] = useState('');
  const groups = groupHistory(threads, query);
  const finish = () => {
    setQuery('');
    if (overlay) onClose();
  };

  return (
    <>
      {overlay && <div className="absolute inset-0 z-40 bg-slate-950/20" onClick={onClose} />}
      <aside
        id="thread-history"
        aria-label="对话历史"
        className={`flex shrink-0 flex-col border-r border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-[#11192B] ${
          overlay ? 'absolute inset-y-0 left-0 z-50 w-72 max-w-[86%] shadow-xl' : 'w-60'
        }`}
      >
        <div className="flex h-12 shrink-0 items-center justify-between pl-4 pr-2">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">对话历史</h2>
          <button type="button" aria-label="收起对话历史" title="收起对话历史" onClick={onClose}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-200 dark:text-slate-400 dark:hover:bg-slate-800">
            <PanelLeftClose size={16} />
          </button>
        </div>
        <div className="space-y-2 px-3 pb-2">
          <button type="button" onClick={() => { finish(); onCreateNewThread(); }}
            className="flex w-full items-center gap-2 rounded-lg bg-sky-100/80 px-3 py-2 text-xs font-medium text-sky-800 hover:bg-sky-100 dark:bg-sky-900/50 dark:text-sky-200">
            <SquarePen size={15} />新建对话
          </button>
          <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-400 focus-within:border-sky-500 dark:border-slate-700 dark:bg-slate-900">
            <Search size={14} />
            <input type="search" value={query} onChange={e => setQuery(e.target.value)}
              placeholder="搜索标题或学科" aria-label="搜索标题或学科"
              className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none dark:text-slate-100" />
          </label>
        </div>
        <nav aria-label="历史对话" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
          {!groups.length && <p className="px-2 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            {threads.length ? '没有匹配的对话' : '暂无历史对话'}
          </p>}
          {groups.map(([label, items]) => (
            <div key={label}>
              <h3 className="px-2 pb-1 pt-3 text-[11px] font-medium text-slate-500 dark:text-slate-400">{label}</h3>
              {items.map(thread => {
                const active = thread.id === activeThreadId;
                const running = runningIds.includes(thread.id);
                const title = thread.title.trim() || '新对话';
                return (
                  <div key={thread.id} className={`group flex items-center rounded-lg pr-1 ${active
                    ? 'bg-sky-100/80 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200'
                    : 'text-slate-700 hover:bg-slate-200/60 dark:text-slate-200 dark:hover:bg-slate-800'}`}>
                    <button type="button" aria-current={active ? 'page' : undefined} title={title}
                      onClick={() => { finish(); if (!active) onSelectThread(thread.id); }}
                      className="min-w-0 flex-1 rounded-lg px-2 py-2 text-left">
                      <span className="block truncate text-[13px] font-medium">{title}</span>
                      <span className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {running && <span className="flex shrink-0 items-center gap-1 text-sky-600 dark:text-sky-400"><Loader2 size={12} className="animate-spin" />生成中</span>}
                        {thread.subject && thread.subject !== '未分类' && <span className="truncate">{thread.subject}</span>}
                        <span className="shrink-0">{thread.message_count} 条</span>
                      </span>
                    </button>
                    <button type="button" title="删除对话" aria-label={`删除对话 ${title}`}
                      onClick={() => {
                        if (window.confirm(`确定删除对话「${title}」吗？${running ? '正在生成的回复也会停止。' : ''}`)) onDeleteThread(thread.id);
                      }}
                      className="rounded-md p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600 focus:opacity-100 group-hover:opacity-100 dark:hover:bg-rose-950 [@media(hover:hover)]:opacity-0">
                      <Trash2 size={14} />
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
