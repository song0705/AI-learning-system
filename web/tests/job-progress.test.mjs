import test from 'node:test';
import assert from 'node:assert/strict';
import { isJobActive, mergeJobs } from '../src/utils/jobProgress.ts';

const parsing = {job_id: 'a', status: 'parsing', progress_current:14, progress_total:14, updated_at:'02'};
const done = {...parsing, status:'completed', updated_at:'03'};
const queued = {...parsing, status:'queued', updated_at:'01'};
test('reconciles missing completion events and rejects late progress and upload responses', () => {
  const before = [parsing];
  const after = mergeJobs(before, [done], before);
  assert.equal(after.filter(isJobActive).length, 0);
  assert.equal(mergeJobs(after, [parsing]), after);
  assert.equal(mergeJobs(after, [queued]), after);
  assert.equal(mergeJobs(before, [queued]), before);
});
test('empty queue clears stale spinners without dropping changes during the request', () => {
  const before = [parsing, {...queued,job_id:'b'}];
  const fresh = {...queued,job_id:'c'};
  const current = mergeJobs(before,[fresh,done]);
  assert.deepEqual(mergeJobs(current, [], before), [done,fresh]);
});
