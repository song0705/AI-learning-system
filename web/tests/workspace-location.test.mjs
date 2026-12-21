import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLocation } from '../src/utils/workspaceLocation.ts';

const subjects = [
  { name: '数据库', standalone_notes: [] },
  { name: '算法', standalone_notes: [{ filename: '并查集.md' }] },
  { name: '新学科', standalone_notes: [] },
];
const books = [
  { slug: 'sql', subject: '数据库', chapters: [{ chapter_id: 'ch01' }] },
  { slug: 'uf', subject: '算法', chapters: [{ chapter_id: 'ch01' }] },
];
const restore = fields => resolveLocation(JSON.stringify({subject:'算法', ...fields}), subjects, books);

test('restore the last subject even if empty or later in the list', () => {
  assert.equal(restore({}).subject.name, '算法');
  assert.equal(restore({subject:'新学科'}).subject.name, '新学科');
  assert.equal(restore({filename:'并查集.md'}).kind, 'note');
  const source = restore({slug:'uf', chapterId:'ch01', source:true});
  assert.equal(source.kind, 'chapter');
  assert.equal(source.source, true);
  assert.equal(source.compare, false);
  const compare = restore({slug:'uf', chapterId:'ch01', compare:true});
  assert.equal(compare.kind, 'chapter');
  assert.equal(compare.compare, true);
});

test('deleted or moved documents fall back to their original subject', () => {
  assert.equal(restore({filename:'旧笔记.md'}).kind, 'subject');
  assert.equal(restore({slug:'sql', chapterId:'ch01'}).kind, 'subject');
  assert.equal(restore({slug:'uf', chapterId:'removed'}).kind, 'subject');
});

test('invalid or missing preferences use the initial selection logic', () => {
  for (const raw of [null,'{}','null','{']) assert.equal(resolveLocation(raw, subjects, books), null);
  assert.equal(restore({subject:'已删除'}), null);
});
