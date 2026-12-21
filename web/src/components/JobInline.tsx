import React, { useEffect, useState } from 'react';
import { FileCode2, FileText, Image as ImageIcon, Presentation, X } from 'lucide-react';
import type { JobRecord } from '../types';
import { isJobActive } from '../utils/jobProgress';
import { jobPercent, jobStatusText } from './JobsTray';

/**
 * Inline job display inside the 资料 explorer:
 * - a new upload shows up immediately as a file row with a thin progress bar under its name;
 * - a job that targets an existing file shows the same bar under that file's row.
 */

function FileGlyph({ name }: { name: string }) {
  const cls = 'h-3.5 w-3.5 shrink-0 text-ink-3';
  if (/\.pptx?$/i.test(name)) return <Presentation className={cls} />;
  if (/\.(png|jpe?g|webp)$/i.test(name)) return <ImageIcon className={cls} />;
  if (/\.(md|markdown|ipynb|html?|tex|rst)$/i.test(name)) return <FileCode2 className={cls} />;
  return <FileText className={cls} />;
}

function useSecondTick(enabled: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [enabled]);
  return now;
}

function elapsedLabel(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.round((now - t) / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** 2px bar; indeterminate slide when progress is unknown. */
export const ThinBar: React.FC<{ pct: number | null; tone?: 'accent' | 'bad' }> = ({ pct, tone = 'accent' }) => (
  <div className="relative h-[2px] w-full overflow-hidden rounded-sm bg-line" aria-hidden="true">
    {pct !== null ? (
      <div
        className={`absolute inset-y-0 left-0 transition-[width] duration-300 ${tone === 'bad' ? 'bg-bad' : 'bg-accent'}`}
        style={{ width: `${pct}%` }}
      />
    ) : (
      <div className="absolute inset-y-0 left-0 w-1/4 animate-[jobslide_1.8s_ease-in-out_infinite] bg-accent/70" />
    )}
  </div>
);

/** Progress + status line rendered under a file name (left-aligned with the name text). */
const ProgressUnderName: React.FC<{
  job: JobRecord;
  now: number;
  onCancel?: () => void;
  onDismiss?: () => void;
}> = ({ job, now, onCancel, onDismiss }) => {
  const running = isJobActive(job);
  const failed = job.status === 'failed';
  const queued = job.status === 'queued';
  const pct = jobPercent(job);
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="pb-1 pl-[26px] pr-2">
      {running && !queued && <ThinBar pct={pct} />}
      <div className="mt-[3px] flex items-start gap-1.5 text-[10.5px] leading-snug">
        <button
          type="button"
          onClick={() => failed && setExpanded((v) => !v)}
          title={failed ? job.error || undefined : undefined}
          className={`min-w-0 flex-1 text-left ${failed ? 'cursor-pointer text-bad' : 'cursor-default text-ink-3'} ${
            failed && expanded ? 'whitespace-pre-wrap break-words' : 'truncate'
          }`}
        >
          {failed ? `失败：${jobStatusText(job)}` : jobStatusText(job)}
        </button>
        {running && (
          <span className="shrink-0 font-mono tabular-nums text-ink-3">
            {pct !== null ? `${pct}%` : elapsedLabel(job.created_at, now)}
          </span>
        )}
        {running && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            title="取消"
            aria-label={`取消任务 ${job.file_name}`}
            className="hidden shrink-0 text-ink-3 transition-colors hover:text-bad group-hover/job:inline"
          >
            取消
          </button>
        )}
        {failed && onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            title="移除"
            aria-label={`移除失败任务 ${job.file_name}`}
            className="shrink-0 text-ink-3 transition-colors hover:text-ink"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
};

/** A not-yet-existing file: looks like a regular explorer row, muted, with progress under the name. */
export const PendingJobRow: React.FC<{
  job: JobRecord;
  depth?: number;
  onCancel?: (jobId: string) => void;
  onDismiss?: (jobId: string) => void;
}> = ({ job, depth = 0, onCancel, onDismiss }) => {
  const now = useSecondTick(isJobActive(job));
  return (
    <div
      role="listitem"
      data-testid="pending-job-row"
      data-status={job.status}
      style={depth > 0 ? { paddingLeft: `${depth * 14}px` } : undefined}
      className="group/job rounded"
    >
      <div className="flex items-center gap-1.5 px-2 pb-0.5 pt-[5px]">
        <FileGlyph name={job.file_name} />
        <span
          title={job.file_name}
          className={`min-w-0 flex-1 truncate text-[12.5px] leading-snug ${
            job.status === 'failed' ? 'text-ink-3 line-through decoration-ink-3/50' : 'text-ink-2'
          }`}
        >
          {job.file_name}
        </span>
      </div>
      <ProgressUnderName
        job={job}
        now={now}
        onCancel={onCancel ? () => onCancel(job.job_id) : undefined}
        onDismiss={onDismiss ? () => onDismiss(job.job_id) : undefined}
      />
    </div>
  );
};

/** Before the backend has created a job (path check / upload request in flight). */
export const StagingRow: React.FC<{ name: string }> = ({ name }) => (
  <div role="listitem" data-testid="staging-upload-row" className="rounded">
    <div className="flex items-center gap-1.5 px-2 pb-0.5 pt-[5px]">
      <FileGlyph name={name} />
      <span className="min-w-0 flex-1 truncate text-[12.5px] leading-snug text-ink-2">{name}</span>
    </div>
    <div className="pb-1 pl-[26px] pr-2">
      <ThinBar pct={null} />
      <div className="mt-[3px] text-[10.5px] text-ink-3">正在检查文件</div>
    </div>
  </div>
);

/** Job attached to an existing file row (e.g. 追加合并 / 重新生成). */
export const BookJobProgress: React.FC<{
  job: JobRecord;
  onCancel?: (jobId: string) => void;
  onDismiss?: (jobId: string) => void;
}> = ({ job, onCancel, onDismiss }) => {
  const now = useSecondTick(isJobActive(job));
  return (
    <div className="group/job" data-testid="book-job-progress" data-status={job.status}>
      <ProgressUnderName
        job={job}
        now={now}
        onCancel={onCancel ? () => onCancel(job.job_id) : undefined}
        onDismiss={onDismiss ? () => onDismiss(job.job_id) : undefined}
      />
    </div>
  );
};
