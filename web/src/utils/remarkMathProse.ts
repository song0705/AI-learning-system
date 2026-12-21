import type { Content, Parent, Root } from 'mdast';
import type { Processor } from 'unified';

function isDoubleDollarMath(node: Content, source: string): boolean {
  if ((node as { type?: string }).type !== 'inlineMath') return false;
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start == null || end == null || end - start < 4) return false;
  const raw = source.slice(start, end);
  return raw.startsWith('$$') && raw.endsWith('$$');
}

function makeDisplayMathNode(value: string, position?: Content['position']): Content {
  return {
    type: 'math',
    meta: null,
    value,
    position,
    data: {
      hName: 'pre',
      hChildren: [
        {
          type: 'element',
          tagName: 'code',
          properties: { className: ['language-math', 'math-display'] },
          children: [{ type: 'text', value }],
        },
      ],
    },
  } as unknown as Content;
}

function promoteDoubleDollarBlocks(parent: Parent, source: string): void {
  const nextChildren: Content[] = [];
  for (const child of parent.children) {
    if (child.type === 'paragraph' && Array.isArray(child.children)) {
      const hasDoubleDollar = child.children.some((c) => isDoubleDollarMath(c, source));
      if (hasDoubleDollar) {
        let inlineBuf: Content[] = [];
        const flushInline = () => {
          // Trim leading/trailing pure-whitespace text nodes created around $$ blocks
          while (inlineBuf.length > 0) {
            const first = inlineBuf[0];
            if (first.type === 'text' && !first.value.trim()) {
              inlineBuf.shift();
            } else {
              break;
            }
          }
          while (inlineBuf.length > 0) {
            const last = inlineBuf[inlineBuf.length - 1];
            if (last.type === 'text' && !last.value.trim()) {
              inlineBuf.pop();
            } else {
              break;
            }
          }
          if (inlineBuf.length > 0) {
            nextChildren.push({
              type: 'paragraph',
              children: inlineBuf as never,
            });
            inlineBuf = [];
          }
        };

        for (const sub of child.children) {
          if (isDoubleDollarMath(sub, source)) {
            flushInline();
            const val = String((sub as { value?: string }).value ?? '').trim();
            nextChildren.push(makeDisplayMathNode(val, sub.position));
          } else {
            inlineBuf.push(sub);
          }
        }
        flushInline();
        continue;
      }
    }

    if ('children' in child && Array.isArray((child as Parent).children)) {
      promoteDoubleDollarBlocks(child as Parent, source);
    }
    nextChildren.push(child);
  }
  parent.children = nextChildren;
}

// 1) Recover indented formula explanations accidentally parsed as 4-space code blocks.
// 2) Promote Obsidian-style single-line `$$...$$` into true display-math blocks so
//    KaTeX renders them centered in display mode (full-size fractions/sums/integrals).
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

    promoteDoubleDollarBlocks(tree, source);
  };
}
