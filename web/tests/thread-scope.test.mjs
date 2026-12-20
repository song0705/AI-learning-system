import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UNSCOPED_THREAD_KEY,
  filterThreadsForHistory,
  getThreadScopeKey,
  normalizeThreadSubject,
  pickThreadForSubject,
  readThreadMap,
  updateThreadMap,
} from '../src/utils/threadScope.ts';

const mkThread = (id, subject, message_count = 2) => ({
  id,
  title: `T-${id}`,
  subject,
  mode: 'chat',
  message_count,
  last_cli: 'agy',
  last_model_label: '',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
});

test('normalizeThreadSubject and getThreadScopeKey handle blank and unclassified values', () => {
  assert.equal(normalizeThreadSubject(' 数据库系统 '), '数据库系统');
  assert.equal(normalizeThreadSubject('未分类'), '');
  assert.equal(normalizeThreadSubject(null), '');
  assert.equal(getThreadScopeKey('算法设计与分析'), '算法设计与分析');
  assert.equal(getThreadScopeKey(''), UNSCOPED_THREAD_KEY);
});

test('readThreadMap safely parses valid maps and rejects malformed input', () => {
  assert.deepEqual(readThreadMap(null), {});
  assert.deepEqual(readThreadMap('not-json'), {});
  assert.deepEqual(readThreadMap('["a"]'), {});
  assert.deepEqual(
    readThreadMap(JSON.stringify({ 数据库系统: 't1', 算法: '  ', 数: 123 })),
    { 数据库系统: 't1' }
  );
});

test('updateThreadMap sets and deletes per-subject entries without mutating input', () => {
  const base = { 数据库系统: 't1' };
  const added = updateThreadMap(base, '算法设计与分析', 't2');
  assert.deepEqual(base, { 数据库系统: 't1' });
  assert.deepEqual(added, { 数据库系统: 't1', 算法设计与分析: 't2' });
  const cleared = updateThreadMap(added, '数据库系统', null);
  assert.deepEqual(cleared, { 算法设计与分析: 't2' });
});

test('pickThreadForSubject never leaks a thread from another subject', () => {
  const threads = [
    mkThread('db1', '数据库系统', 5),
    mkThread('algo1', '算法设计与分析', 3),
    mkThread('empty1', '计算机网络', 0),
  ];

  // Cross-subject mapped id must be rejected
  assert.equal(
    pickThreadForSubject({ 数据库系统: 'algo1' }, '数据库系统', threads, 'algo1'),
    null
  );
  // Matching mapped id is returned
  assert.equal(
    pickThreadForSubject({ 数据库系统: 'db1' }, '数据库系统', threads)?.id,
    'db1'
  );
  // Legacy id only matches when its subject agrees
  assert.equal(
    pickThreadForSubject({}, '算法设计与分析', threads, 'algo1')?.id,
    'algo1'
  );
  assert.equal(
    pickThreadForSubject({}, '数据库系统', threads, 'algo1'),
    null
  );
  // Missing subject returns null (clean draft)
  assert.equal(pickThreadForSubject({}, '操作系统', threads), null);
});

test('filterThreadsForHistory scopes by subject and hides zero-message drafts except active', () => {
  const threads = [
    mkThread('db1', '数据库系统', 4),
    mkThread('db_empty', '数据库系统', 0),
    mkThread('db_active_empty', '数据库系统', 0),
    mkThread('algo1', '算法设计与分析', 2),
    mkThread('algo_empty', '算法设计与分析', 0),
  ];

  assert.deepEqual(
    filterThreadsForHistory(threads, '数据库系统', 'subject', 'db_active_empty').map((t) => t.id),
    ['db1', 'db_active_empty']
  );
  assert.deepEqual(
    filterThreadsForHistory(threads, '数据库系统', 'all', 'db_active_empty').map((t) => t.id),
    ['db1', 'db_active_empty', 'algo1']
  );
  assert.deepEqual(
    filterThreadsForHistory(threads, '数据库系统', 'subject', null).map((t) => t.id),
    ['db1']
  );
});
