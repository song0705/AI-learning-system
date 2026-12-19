import test from 'node:test';
import assert from 'node:assert/strict';
import { groupHistory } from '../src/utils/threadHistory.ts';

const now = new Date(2026, 0, 2, 0, 2);
const rows = [0, 1, 2, 6, 7].map(days => ({
  title: days ? 'BST' : '', subject: days ? '算法' : '数据库',
  updated_at: new Date(2026, 0, 2 - days).toISOString(),
}));

test('history groups by local calendar day across year boundaries', () => {
  assert.deepEqual(groupHistory(rows, '', now), [
    ['今天', rows.slice(0,1)], ['昨天', rows.slice(1,2)],
    ['近七天', rows.slice(2,4)], ['更早', rows.slice(4)],
  ]);
});

test('search by subject, title or default name hides empty groups', () => {
  assert.deepEqual(groupHistory(rows, ' 数据库 ', now), [['今天', [rows[0]]]]);
  assert.deepEqual(groupHistory(rows, '新对话', now), [['今天', [rows[0]]]]);
  assert.equal(groupHistory(rows, 'bst', now).length, 3);
  assert.deepEqual(groupHistory(rows, '不存在', now), []);
});
