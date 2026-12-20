import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { remarkMathProse } from '../../utils/remarkMathProse';
import { markdownUrl } from '../../utils/markdownUrl';

const MathMarkdown = React.lazy(() => import('../MathMarkdown'));
const PLUGINS = [remarkGfm, remarkMath, remarkMathProse];

export const InlineRichText: React.FC<{
  text: string;
  inline?: boolean;
  className?: string;
}> = ({ text, inline = false, className = '' }) => {
  const components = inline
    ? {
        p: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
      }
    : undefined;
  const props = {
    urlTransform: markdownUrl,
    remarkPlugins: PLUGINS,
    components,
    children: text,
  };
  const plain = <ReactMarkdown {...props} />;
  return (
    <div
      className={`${
        inline ? 'inline' : 'prose prose-sm prose-slate max-w-none dark:prose-invert [&>*:first-child]:mt-0 [&>*:last-child]:mb-0'
      } ${className}`}
    >
      {/\$|\bmath\b/i.test(text) ? (
        <React.Suspense fallback={plain}>
          <MathMarkdown {...props} />
        </React.Suspense>
      ) : (
        plain
      )}
    </div>
  );
};
