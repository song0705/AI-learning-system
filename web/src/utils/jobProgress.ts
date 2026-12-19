import type { JobRecord } from '../types';

export function isJobActive(job: JobRecord): boolean {
  return job.status === 'queued' || job.status === 'parsing' || job.status === 'generating';
}

// REST snapshots, upload responses and SSE can arrive in any order.
export function mergeJobs(current: JobRecord[], incoming: JobRecord[], atRequest?: JobRecord[]) {
  const next = new Map(current.map(j => [j.job_id, j]));
  const ids = new Set(incoming.map(j => j.job_id));
  for (const job of atRequest ?? []) {
    if (!ids.has(job.job_id) && next.get(job.job_id) === job) next.delete(job.job_id);
  }
  for (const job of incoming) {
    const old = next.get(job.job_id);
    if (old && (!isJobActive(old) || old.updated_at > job.updated_at)) continue;
    if (old && old.updated_at === job.updated_at && old.status === job.status &&
        old.stage_label === job.stage_label && old.progress_current === job.progress_current &&
        old.progress_total === job.progress_total) continue;
    next.set(job.job_id, job);
  }
  const result = [...next.values()].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  return result.length === current.length && result.every((j, i) => j === current[i]) ? current : result;
}
