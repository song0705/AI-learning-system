import test from 'node:test';
import assert from 'node:assert/strict';
import { visualSteps } from '../src/utils/visualSteps.ts';

test('preserves table rows and ignores empty steps', () => {
  const table = '| A | B |\n|---|---|\n| 1 | 2 |';
  assert.deepEqual(visualSteps(table + '\n---\n结果\n---'), [table, '结果']);
});
test('preserves separators inside code', () => {
  const code = '~~~sql\n---\n~~~';
  assert.deepEqual(visualSteps(code + '\r\n---\r\n完成'), [code, '完成']);
});
