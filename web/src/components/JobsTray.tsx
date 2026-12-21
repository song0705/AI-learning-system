import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronUp, X } from 'lucide-react';
import type { BookSummary, JobRecord } from '../types';
import { isJobActive } from '../utils/jobProgress';

/**
 * Background jobs = one quiet status line in the sidebar footer (VS Code status-bar style)
 * + an on-demand panel with the full list. Nothing squeezes the file tree any more.
 */

const DISMISS_KEY = 'study.dismissedJobIds';
const MAX_FINISHED = 12;

const KIND_LABEL: Record<string, string> = {
  ingest_new: '导入',
  append_merge: '追加合并',
  smart_ingest: '智能归并',
};

export function jobStatusText(job: JobRecord): string {
  if (job.status === 'failed') return job.error?.trim() || job.stage_label || '执行失败';
  if (job.status === 'cancelled') return '已取消';
  if (job.status === 'completed') {
    if (job.resolution === 'auto_merged' && job.matched_title) return `已归并至《${job.matched_title}》`;
    return job.stage_label || '已完成';
  }
  if (
    job.status === 'parsing' &&
    job.progress_total > 0 &&
    job.progress_current >= job.progress_total &&
    job.stage_label?.startsWith('解析第')
  ) {
    return '页面已解析，等待后续处理';
  }
  if (job.stage_label?.trim()) return job.stage_label.trim();
  if (job.status === 'parsing') {
    return job.progress_total > 0
      ? `解析第 ${job.progress_current}/${job.progress_total} 页`
      : '正在解析';
  }
  if (job.status === 'generating') {
    return job.cli_agent && job.cli_agent !== 'auto' ? `${job.cli_agent} 生成笔记中` : '生成笔记中';
  }
  return '排队中';
}

/** Determinate percent, or null when the backend gives no measurable progress. */
export function jobPercent(job: JobRecord): number | null {
  if (job.status === 'completed') return 100;
  if (job.progress_total > 0) {
    return Math.min(100, Math.max(0, Math.round((job.progress_current / job.progress_total) * 100)));
  }
  return null;
}

function shortVerb(job: JobRecord): string {
  if (job.status === 'queued') return '排队';
  if (job.status === 'generating') return '生成';
  return '解析';
}

function relativeTime(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 45) return '刚刚';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const d = new Date(t);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function elapsed(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.round((now - t) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function useDismissedJobs(): [string[], (ids: string[]) => void] {
  const [ids, setIds] = useState<string[]>(() => loadDismissed());
  useEffect(() => {
    try {
      window.localStorage.setItem(DISMISS_KEY, JSON.stringify(ids.slice(-200)));
    } catch {
      // ignore quota / private mode
    }
  }, [ids]);
  const dismiss = useCallback(
    (more: string[]) => setIds((prev) => Array.from(new Set([...prev, ...more]))),
    []
  );
  return [ids, dismiss];
}

function loadDismissed(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').slice(-200) : [];
  } catch {
    return [];
  }
}

/** Small determinate ring; falls back to a slow indeterminate arc when progress is unknown. */
const ProgressRing: React.FC<{ pct: number | null; tone?: 'accent' | 'ink' }> = ({ pct, tone = 'accent' }) => {
  const r = 5;
  const c = 2 * Math.PI * r;
  const stroke = tone === 'accent' ? 'rgb(var(--c-accent))' : 'rgb(var(--c-ink-3))';
  return (
    <svg
      viewBox="0 0 14 14"
      className={`h-3.5 w-3.5 shrink-0 ${pct === null ? 'animate-[spin_1.6s_linear_infinite]' : ''}`}
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r={r} fill="none" stroke="rgb(var(--c-line-strong))" strokeWidth="1.6" />
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray={`${pct === null ? c * 0.28 : (c * pct) / 100} ${c}`}
        transform="rotate(-90 7 7)"
        style={{ transition: 'stroke-dasharray 300ms ease' }}
      />
    </svg>
  );
};

function StatusMark({ job }: { job: JobRecord }) {
  const base = 'mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full';
  if (job.status === 'queued') return <span className={`${base} border border-ink-3`} />;
  if (isJobActive(job)) return <span className={`${base} bg-accent`} />;
  if (job.status === 'completed') return <span className={`${base} bg-ok`} />;
  if (job.status === 'failed') return <span className={`${base} bg-bad`} />;
  return <span className={`${base} bg-line-strong`} />;
}

interface JobsTrayProps {
  jobs: JobRecord[];
  dismissedIds: string[];
  onDismiss: (ids: string[]) => void;
  /** Jobs of this subject are already shown inline in the 资料 tree, so the tray skips them. */
  excludeSubject?: string;
  books: BookSummary[];
  activeSubjectName?: string;
  onCancelJob: (jobId: string) => Promise<void>;
  onSelectChapter: (slug: string, chapterId: string, openAs?: 'note' | 'source') => void;
}

export const JobsTray: React.FC<JobsTrayProps> = ({
  jobs: allJobs,
  dismissedIds: dismissed,
  onDismiss,
  excludeSubject,
  books,
  activeSubjectName,
  onCancelJob,
  onSelectChapter,
}) => {
  const [open, setOpen] = useState(false);
  const jobs = useMemo(
    () => (excludeSubject ? allJobs.filter((j) => j.subject !== excludeSubject) : allJobs),
    [allJobs, excludeSubject]
  );
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number; width: number } | null>(null);

  const active = useMemo(
    () => jobs.filter(isJobActive).sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '')),
    [jobs]
  );
  const finished = useMemo(() => {
    const hidden = new Set(dismissed);
    return jobs
      .filter((j) => !isJobActive(j) && !hidden.has(j.job_id))
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
      .slice(0, MAX_FINISHED);
  }, [jobs, dismissed]);
  const failedCount = finished.filter((j) => j.status === 'failed').length;
  const doneCount = finished.filter((j) => j.status === 'completed').length;

  // Tick once a second only while something is running or the panel is open
  useEffect(() => {
    if (active.length === 0 && !open) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active.length, open]);

  const place = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(380, Math.max(320, rect.width - 12), window.innerWidth - 16);
    setPos({ left: Math.max(8, rect.left + 6), bottom: window.innerHeight - rect.top + 6, width });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Nothing to report → the tray disappears entirely
  if (active.length === 0 && finished.length === 0) return null;

  const findTarget = (job: JobRecord) => {
    const slug = job.book_slug || job.target_slug;
    const book = slug ? books.find((b) => b.slug === slug) : null;
    if (!book || book.chapters.length === 0) return null;
    const chapter =
      (job.target_chapter_id && book.chapters.find((c) => c.chapter_id === job.target_chapter_id)) ||
      book.chapters[0];
    const openAs: 'note' | 'source' = chapter?.has_note || book.notes_completed > 0 ? 'note' : 'source';
    return { slug: book.slug, chapterId: chapter.chapter_id, openAs };
  };

  const cancel = async (jobId: string) => {
    setCancellingId(jobId);
    try {
      await onCancelJob(jobId);
    } finally {
      setCancellingId(null);
    }
  };

  const clearFinished = () => {
    const ids = finished.map((j) => j.job_id);
    if (ids.length) onDismiss(ids);
  };

  const dismissOne = (jobId: string) => onDismiss([jobId]);

  // ---- Footer summary line ----
  const lead = active.find((j) => j.status !== 'queued') || active[0];
  let summary: React.ReactNode;
  if (lead) {
    const pct = jobPercent(lead);
    summary = (
      <>
        <ProgressRing pct={pct} />
        <span className="min-w-0 flex-1 truncate text-ink-2">
          <span className="text-ink-3">{shortVerb(lead)}</span> {lead.file_name}
        </span>
        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-3">
          {pct !== null ? `${pct}%` : elapsed(lead.created_at, now)}
          {active.length > 1 ? ` +${active.length - 1}` : ''}
        </span>
      </>
    );
  } else if (failedCount > 0) {
    summary = (
      <>
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-bad" />
        <span className="min-w-0 flex-1 truncate text-bad">{failedCount} 个任务失败</span>
        <span className="shrink-0 text-[10.5px] text-ink-3">查看</span>
      </>
    );
  } else {
    summary = (
      <>
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ok" />
        <span className="min-w-0 flex-1 truncate text-ink-2">{doneCount || finished.length} 个任务已完成</span>
        <span className="shrink-0 text-[10.5px] text-ink-3">查看</span>
      </>
    );
  }

  const renderRow = (job: JobRecord) => {
    const running = isJobActive(job);
    const pct = jobPercent(job);
    const failed = job.status === 'failed';
    const target = job.status === 'completed' ? findTarget(job) : null;
    const expanded = expandedId === job.job_id;
    const meta = [
      KIND_LABEL[job.kind] || '任务',
      job.auto_generate ? '生成笔记' : '',
      job.subject && job.subject !== activeSubjectName ? job.subject : '',
    ].filter(Boolean);

    return (
      <li key={job.job_id} data-testid="job-row" data-status={job.status} className="group px-3 py-2.5">
        <div className="flex items-start gap-2">
          <StatusMark job={job} />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span
                title={job.file_name}
                className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink"
              >
                {job.file_name}
              </span>
              <span
                className={`shrink-0 text-[10.5px] tabular-nums text-ink-3 ${running ? 'font-mono' : ''}`}
              >
                {running ? elapsed(job.created_at, now) : relativeTime(job.updated_at || job.created_at, now)}
              </span>
            </div>
            <div className="mt-0.5 truncate text-[11px] text-ink-3">{meta.join(' · ')}</div>

            {running && job.status !== 'queued' && (
              <div className="mt-1.5 flex items-center gap-2">
                <div className="relative h-[3px] flex-1 overflow-hidden rounded-sm bg-line">
                  {pct !== null ? (
                    <div
                      className="absolute inset-y-0 left-0 bg-accent transition-[width] duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  ) : (
                    <div className="absolute inset-y-0 left-0 w-1/4 animate-[jobslide_1.8s_ease-in-out_infinite] bg-accent/70" />
                  )}
                </div>
                {job.progress_total > 0 && (
                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-3">
                    {job.progress_current}/{job.progress_total}
                  </span>
                )}
              </div>
            )}

            <div className="mt-1 flex items-start gap-2">
              <p
                className={`m-0 min-w-0 flex-1 text-[11.5px] leading-relaxed ${
                  failed ? 'text-bad' : 'text-ink-2'
                } ${failed && !expanded ? 'line-clamp-2' : running ? 'truncate' : ''} ${
                  failed ? 'whitespace-pre-wrap break-words' : ''
                }`}
              >
                {jobStatusText(job)}
              </p>
              <div className="flex shrink-0 items-center gap-2 text-[11px]">
                {running && (
                  <button
                    type="button"
                    disabled={cancellingId === job.job_id}
                    onClick={() => void cancel(job.job_id)}
                    aria-label={`取消任务 ${job.file_name}`}
                    className="text-ink-3 transition-colors hover:text-bad disabled:opacity-40"
                  >
                    {cancellingId === job.job_id ? '取消中' : '取消'}
                  </button>
                )}
                {target && (
                  <button
                    type="button"
                    onClick={() => {
                      onSelectChapter(target.slug, target.chapterId, target.openAs);
                      setOpen(false);
                    }}
                    className="text-accent transition-colors hover:text-accent-hover"
                  >
                    打开
                  </button>
                )}
                {failed && (job.error?.length ?? 0) > 60 && (
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : job.job_id)}
                    className="text-ink-3 transition-colors hover:text-ink"
                  >
                    {expanded ? '收起' : '展开'}
                  </button>
                )}
                {failed && job.error && (
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard?.writeText(job.error).catch(() => undefined)}
                    className="text-ink-3 transition-colors hover:text-ink"
                  >
                    复制
                  </button>
                )}
                {!running && (
                  <button
                    type="button"
                    onClick={() => dismissOne(job.job_id)}
                    title="从列表移除"
                    aria-label="从列表移除"
                    className="text-ink-3 opacity-0 transition hover:text-ink group-hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </li>
    );
  };

  return (
    <>
      <div className="relative shrink-0 border-t border-line">
        {/* Hairline progress across the footer while a measurable job runs */}
        {lead && jobPercent(lead) !== null && (
          <div className="absolute inset-x-0 top-0 h-px bg-transparent" aria-hidden="true">
            <div
              className="h-px bg-accent/70 transition-[width] duration-300"
              style={{ width: `${jobPercent(lead)}%` }}
            />
          </div>
        )}
        <button
          ref={anchorRef}
          type="button"
          data-testid="jobs-tray-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          title="后台任务"
          className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11.5px] transition-colors hover:bg-muted ${
            open ? 'bg-muted' : ''
          }`}
        >
          {summary}
          <ChevronUp
            className={`h-3 w-3 shrink-0 text-ink-3 transition-transform ${open ? '' : 'rotate-180'}`}
          />
        </button>
      </div>

      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="后台任务"
            data-testid="jobs-panel"
            style={{ left: pos.left, bottom: pos.bottom, width: pos.width }}
            className="fixed z-50 flex max-h-[min(70vh,560px)] flex-col overflow-hidden rounded-md border border-line bg-panel shadow-pop"
          >
            <div className="flex items-center gap-2 border-b border-line px-3 py-2">
              <span className="text-[12.5px] font-semibold text-ink">后台任务</span>
              <span className="text-[11px] text-ink-3">
                {[
                  active.length ? `${active.length} 进行中` : '',
                  failedCount ? `${failedCount} 失败` : '',
                  doneCount ? `${doneCount} 完成` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <span className="flex-1" />
              {finished.length > 0 && (
                <button
                  type="button"
                  onClick={clearFinished}
                  className="text-[11px] text-ink-3 transition-colors hover:text-ink"
                >
                  清除已结束
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="关闭"
                className="rounded p-0.5 text-ink-3 transition-colors hover:bg-muted hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {active.length > 0 && (
                <section>
                  <div className="px-3 pb-0.5 pt-2 text-[10.5px] font-medium text-ink-3">进行中</div>
                  <ul className="m-0 list-none divide-y divide-line p-0">{active.map(renderRow)}</ul>
                </section>
              )}
              {finished.length > 0 && (
                <section className={active.length > 0 ? 'border-t border-line' : ''}>
                  <div className="px-3 pb-0.5 pt-2 text-[10.5px] font-medium text-ink-3">已结束</div>
                  <ul className="m-0 list-none divide-y divide-line p-0">{finished.map(renderRow)}</ul>
                </section>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

export default JobsTray;
