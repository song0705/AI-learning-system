import test from 'node:test';
import assert from 'node:assert/strict';
import { canOpenImportedBook, canFollowFileChange } from '../src/utils/canvasUpdates.ts';

test('completed imports only open in an idle matching subject', () => {
  const idle = { selectedSubject: '数据库', activeBookSlug: null, activeStandaloneFilename: null, isDirty: false };
  assert.ok(canOpenImportedBook(idle, '数据库'));
  assert.ok(!canOpenImportedBook(idle, '数学'));
  for (const state of [{ isDirty: true }, { activeStandaloneFilename: '草稿.md' }, { activeBookSlug: 'book' }]) {
    assert.ok(!canOpenImportedBook({ ...idle, ...state }, '数据库'));
  }
});

test('AI updates respect thread changes, drafts and navigation', () => {
  assert.ok(canFollowFileChange(true, false, 1, 1));
  assert.ok(!canFollowFileChange(false, false, 1, 1));
  assert.ok(!canFollowFileChange(true, true, 1, 1));
  assert.ok(!canFollowFileChange(true, false, 1, 2));
});
