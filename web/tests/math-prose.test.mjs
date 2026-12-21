import test from 'node:test';
import assert from 'node:assert/strict';
import { unified } from 'unified';
import parse from 'remark-parse';
import math from 'remark-math';
import { remarkMathProse } from '../src/utils/remarkMathProse.ts';

const processor = unified().use(parse).use(math).use(remarkMathProse);
const render = value => processor.runSync(processor.parse(value), { value }).children.at(-1);
const sample = '其中 $x = t_r[X]$，$Y_x$ 为 $x$ 在 $R$ 中的象集。';
test('indented explanation after display math', () => {
  const node = render('$$\nx\n$$\n\n    ' + sample);
  assert.equal(node.type, 'paragraph');
  assert.equal(node.children.filter(c => c.type === 'inlineMath').length, 4);
  assert.equal(render('    3. 得出结果：$R$。').type, 'list');
});
test('literal code stays literal', () => {
  for (const value of ['```\n'+sample+'\n```', '    echo "$HOME"', '    其中 $x$\n    return x', '    价格 $10']) {
    assert.equal(render(value).type, 'code');
  }
});

test('single-line $$...$$ promotes to centered display math while single $...$ stays inline', () => {
  const singleLine = '$$C = B \\log_2(1 + \\text{SNR})$$';
  const blockNode = render(singleLine);
  assert.equal(blockNode.type, 'math');
  assert.equal(blockNode.value, 'C = B \\log_2(1 + \\text{SNR})');

  const inlineNode = render('带宽为 $B = f_{\\max} - f_{\\min}$。');
  assert.equal(inlineNode.type, 'paragraph');
  assert.equal(inlineNode.children.filter(c => c.type === 'inlineMath').length, 1);

  const inQuote = processor.runSync(processor.parse('> $$f_s \\ge 2 f_{\\max}$$'), { value: '> $$f_s \\ge 2 f_{\\max}$$' });
  assert.equal(inQuote.children[0].type, 'blockquote');
  assert.equal(inQuote.children[0].children[0].type, 'math');
});
