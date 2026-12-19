import type { ThreadMeta } from '../types';

// Preserve the workbench's most-recent-first order inside each group.
export function groupHistory(threads: ThreadMeta[], query: string, now = new Date()) {
  const start = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset).getTime();
  const today = start(0), yesterday = start(1), week = start(6);
  const groups: Record<string, ThreadMeta[]> = { 今天: [], 昨天: [], 近七天: [], 更早: [] };
  const term = query.trim().toLowerCase();
  for (const thread of threads) {
    const title = thread.title.trim() || '新对话';
    if (term && ![title, thread.subject].some(value => value?.toLowerCase().includes(term))) continue;
    const date = Date.parse(thread.updated_at || thread.created_at);
    const label = date >= today ? '今天' : date >= yesterday ? '昨天' : date >= week ? '近七天' : '更早';
    groups[label].push(thread);
  }
  return Object.entries(groups).filter(([, items]) => items.length);
}
