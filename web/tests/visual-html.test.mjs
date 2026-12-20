import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VISUAL_HTML_CSP,
  buildVisualHtmlDocument,
  extractVisualHtmlTitle,
} from '../src/utils/visualHtml.ts';

test('extractVisualHtmlTitle reads HTML comment, title tag, data-title, and falls back cleanly', () => {
  assert.equal(
    extractVisualHtmlTitle('<!-- title: 红黑树左旋演示 -->\n<div>hi</div>'),
    '红黑树左旋演示'
  );
  assert.equal(
    extractVisualHtmlTitle('<!doctype html><html><head><title>B+ 树分裂</title></head></html>'),
    'B+ 树分裂'
  );
  assert.equal(
    extractVisualHtmlTitle('<div data-title="TCP 滑动窗口"></div>'),
    'TCP 滑动窗口'
  );
  assert.equal(extractVisualHtmlTitle('<svg></svg>'), '交互可视化演示');
});

test('buildVisualHtmlDocument wraps snippets with CSP, CSS theme variables, and height bridge', () => {
  const doc = buildVisualHtmlDocument('<div><svg id="s"></svg></div>', {
    instanceId: 'vh_test_1',
    isDark: true,
  });
  assert.match(doc, /^<!DOCTYPE html>/i);
  assert.match(doc, /data-theme="dark"/);
  assert.ok(doc.includes(VISUAL_HTML_CSP));
  assert.ok(doc.includes('--surface:'));
  assert.ok(doc.includes('study-visual-height'));
  assert.ok(doc.includes('study-visual-theme'));
  assert.ok(doc.includes('vh_test_1'));
});

test('buildVisualHtmlDocument injects bridge into full HTML documents without losing body', () => {
  const input = '<!doctype html><html lang="zh"><head><title>Demo</title></head><body><p>Hello</p></body></html>';
  const doc = buildVisualHtmlDocument(input, { instanceId: 'vh_full', isDark: false });
  assert.match(doc, /data-theme="light"/);
  assert.ok(doc.includes(VISUAL_HTML_CSP));
  assert.ok(doc.includes('<p>Hello</p>'));
  assert.ok(doc.includes('vh_full'));
});
