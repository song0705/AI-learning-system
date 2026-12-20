import type { ThreadMeta } from '../types';

export const ACTIVE_THREAD_MAP_STORAGE_KEY = 'study.layout.activeThreadBySubject';
export const LEGACY_ACTIVE_THREAD_STORAGE_KEY = 'study.layout.activeThreadId';
export const UNSCOPED_THREAD_KEY = '__global__';

export type HistoryScope = 'subject' | 'all';

export function normalizeThreadSubject(subject: string | null | undefined): string {
  const trimmed = (subject ?? '').trim();
  if (!trimmed || trimmed === '未分类') return '';
  return trimmed;
}

export function getThreadScopeKey(subject: string | null | undefined): string {
  return normalizeThreadSubject(subject) || UNSCOPED_THREAD_KEY;
}

/**
 * Safely parse a JSON map of `{ [subjectKey]: threadId }` from localStorage.
 */
export function readThreadMap(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && typeof v === 'string' && v.trim()) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Return a new map with `subject`'s remembered active thread updated (or cleared when null).
 */
export function updateThreadMap(
  map: Record<string, string>,
  subject: string | null | undefined,
  threadId: string | null
): Record<string, string> {
  const key = getThreadScopeKey(subject);
  const next = { ...map };
  if (threadId && threadId.trim()) {
    next[key] = threadId.trim();
  } else {
    delete next[key];
  }
  return next;
}

/**
 * Pick the active thread for a given subject:
 * 1. Check `map[subjectKey]`; only accept if that thread exists AND matches the subject.
 * 2. One-time fallback to legacy global `legacyThreadId`; only accept if it matches the subject.
 * 3. Otherwise return `null` (so UI opens a clean fresh draft instead of leaking another subject).
 */
export function pickThreadForSubject(
  map: Record<string, string>,
  subject: string | null | undefined,
  threads: ThreadMeta[],
  legacyThreadId?: string | null
): ThreadMeta | null {
  const targetSubject = normalizeThreadSubject(subject);
  const key = getThreadScopeKey(subject);
  const byId = new Map<string, ThreadMeta>();
  for (const t of threads) byId.set(t.id, t);

  const matchesSubject = (t: ThreadMeta): boolean =>
    normalizeThreadSubject(t.subject) === targetSubject;

  const mappedId = map[key];
  if (mappedId) {
    const candidate = byId.get(mappedId);
    if (candidate && matchesSubject(candidate)) {
      return candidate;
    }
  }

  if (legacyThreadId && legacyThreadId.trim()) {
    const legacy = byId.get(legacyThreadId.trim());
    if (legacy && matchesSubject(legacy)) {
      return legacy;
    }
  }

  return null;
}

/**
 * Filter threads for the history sidebar:
 * - In `'subject'` scope, keep only threads matching `subject` (normalized).
 * - Hide 0-message empty draft threads unless it is the currently open thread.
 */
export function filterThreadsForHistory(
  threads: ThreadMeta[],
  subject: string | null | undefined,
  scope: HistoryScope,
  activeThreadId: string | null
): ThreadMeta[] {
  const targetSubject = normalizeThreadSubject(subject);
  return threads.filter((t) => {
    const isActive = Boolean(activeThreadId) && t.id === activeThreadId;
    if ((t.message_count ?? 0) === 0 && !isActive) {
      return false;
    }
    if (scope === 'subject') {
      return normalizeThreadSubject(t.subject) === targetSubject;
    }
    return true;
  });
}
