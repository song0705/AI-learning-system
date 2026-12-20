import test from 'node:test';
import assert from 'node:assert/strict';
import { extractStepLabel, visualSteps } from '../src/utils/visualSteps.ts';

test('preserves table rows and ignores empty steps', () => {
  const table = '| A | B |\n|---|---|\n| 1 | 2 |';
  assert.deepEqual(visualSteps(table + '\n---\n结果\n---'), [table, '结果']);
});
test('preserves separators inside code', () => {
  const code = '~~~sql\n---\n~~~';
  assert.deepEqual(visualSteps(code + '\r\n---\r\n完成'), [code, '完成']);
});
test('extracts concise step labels from headings or bold leads', () => {
  assert.equal(extractStepLabel('#### 统计频率\n详情', 0), '统计频率');
  assert.equal(extractStepLabel('**步骤 2：合并**：说明', 1), '步骤 2：合并');
  assert.equal(extractStepLabel('普通文本说明', 2), '第 3 步');
});
