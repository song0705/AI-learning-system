import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownUrl } from '../src/utils/markdownUrl.ts';
import { findDocument } from '../src/utils/documentLinks.ts';
import { linkedHeading } from '../src/utils/noteOutline.ts';

const subjects = ['算法','数据库'].map(name => ({
  name, moc_filename: '00-' + name + '-MOC.md', rel_dir: '笔记/' + name,
  standalone_notes: [{filename:'概述.md'}], books: [{
    slug:name, file_name:'讲义.pdf', has_moc:true, obsidian_rel_dir:'笔记/'+name+'/书',
    chapters:[{chapter_id:'1', note_filename:'第一章.md',title:'绪论'}],
  }],
}));

test('file paths, Obsidian and relative URLs route to local documents only', () => {
  for (const href of ['file:///笔记/算法/概述.md#L8-L10', '../算法/概述.md', 'obsidian://open?file=算法%2F概述.md']) {
    const url = markdownUrl(encodeURI(href).replace('%252F','%2F'), 'href');
    assert.ok(url.startsWith('#wikilink:'));
    const path = decodeURIComponent(url.slice(10)).split('#')[0];
    assert.equal(findDocument(path, subjects, '数据库').name, '算法');
  }
  assert.equal(markdownUrl('https://example.org/a.md','href'),'https://example.org/a.md');
  assert.equal(markdownUrl('javascript:alert(1)','href'),'');
  assert.equal(markdownUrl('file:///test.md','src'),'');
});

test('ambiguous links, exact chapter, source and missing files', () => {
  assert.equal(findDocument('概述.md', subjects, null), 'ambiguous');
  assert.equal(findDocument('概述.md', subjects, '算法').name, '算法');
  assert.equal(findDocument('算法/书/第一章.md', subjects, '数据库').slug, '算法');
  assert.equal(findDocument('算法/讲义.pdf', subjects, '数据库').kind, 'source');
  assert.equal(findDocument('未知.md', subjects, '数据库'), null);
});

test('a line range or heading anchor locates the section after frontmatter', () => {
  const md = '---\nx: 1\n---\n# 排序\n## 快排\n说明\n## 归并';
  assert.equal(linkedHeading(md,'L6-L8'),1);
  assert.equal(linkedHeading(md,'归并'),2);
  assert.equal(linkedHeading(md,'L100'),-1);
});
