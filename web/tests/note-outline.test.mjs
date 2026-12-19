import test from 'node:test';
import assert from 'node:assert/strict';
import { editorHeadings } from '../src/utils/noteOutline.ts';

test('locates repeated headings after YAML, wrapped prose and fenced examples', () => {
  const text = '\uFEFF---\n# hidden\ntags: []\n---\n# SQL\n~~~sql\n# hidden\n~~~\n## **查询**\n正文📌\n## 查询';
  assert.deepEqual(editorHeadings(text), [
    { title: 'SQL', level: 1, offset: text.indexOf('# SQL') },
    { title: '查询', level: 2, offset: text.indexOf('## **') },
    { title: '查询', level: 2, offset: text.lastIndexOf('##') },
  ]);
});

test('includes setext and deep headings, skips quotes and code', () => {
  const text = '标题\n===\n\n> ## 引用\n\n    # example\n\n###### 附录';
  assert.deepEqual(editorHeadings(text).map(h => [h.level,h.title]), [[1,'标题'],[6,'附录']]);
  assert.deepEqual(editorHeadings('普通正文'), []);
});
