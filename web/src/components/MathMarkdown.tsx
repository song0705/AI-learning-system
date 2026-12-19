import type { ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

const plugins: ComponentProps<typeof ReactMarkdown>['rehypePlugins'] = [
  [rehypeKatex, { strict: false, throwOnError: false }],
];

export default function MathMarkdown(props: ComponentProps<typeof ReactMarkdown>) {
  return <ReactMarkdown {...props} rehypePlugins={plugins} />;
}
