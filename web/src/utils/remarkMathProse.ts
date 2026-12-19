import type { Root } from 'mdast';
import type { Processor } from 'unified';

// A blank line followed by four spaces turns a formula explanation into a
// CommonMark code block. Recover only isolated prose, never fenced examples.
export function remarkMathProse(this: Processor) {
  const parser = this;
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);
    tree.children.forEach((node, index) => {
      if (node.type !== 'code' || node.lang || node.value.includes('\n')) return;
      const offset = node.position?.start.offset;
      if (offset == null || !/^(?: {4}|\t)/.test(source.slice(offset, offset + 4))) return;
      if (!/^(?:\d+[.、)]\s*)?[\p{Script=Han}]+.*\$[^$]+\$/u.test(node.value)) return;
      const parsed = parser.parse(node.value) as Root;
      const first = parsed.children[0];
      const paragraph = first?.type === 'list' ? first.children[0]?.children[0] : first;
      if (parsed.children.length === 1 && paragraph?.type === 'paragraph' &&
          paragraph.children.some(child => child.type === 'inlineMath')) {
        tree.children[index] = first;
      }
    });
  };
}
