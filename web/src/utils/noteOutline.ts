import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';

// The textarea normalizes line endings. Offsets must include the original YAML.
export function editorHeadings(value: string) {
  const prefix = value.match(/^\uFEFF?(?:---\n[\s\S]*?\n---(?:\n|$))?/)?.[0].length ?? 0;
  return fromMarkdown(value.slice(prefix)).children.flatMap(node => {
    if (node.type !== 'heading' || node.position?.start.offset == null) return [];
    return [{
      level: node.depth,
      title: toString(node).trim() || '无标题',
      offset: prefix + node.position.start.offset,
    }];
  });
}

// The preview omits YAML and wraps paragraphs, so a source line maps to its enclosing section.
export function linkedHeading(markdown: string, fragment: string) {
  const value = markdown.replace(/\r\n?/g, '\n');
  const headings = editorHeadings(value);
  const line = /^L(\d+)(?:-L?\d+)?$/i.exec(fragment);
  if (!line) return headings.findIndex(h => h.title === fragment.trim());
  const count = Number(line[1]);
  const lines = value.split('\n');
  if (count < 1 || count > lines.length) return -1;
  const offset = lines.slice(0, count - 1).join('\n').length + (count > 1 ? 1 : 0);
  return headings.filter(h => h.offset <= offset).length - 1;
}
