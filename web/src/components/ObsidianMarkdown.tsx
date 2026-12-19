import { markdownUrl } from '../utils/markdownUrl';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { remarkMathProse } from '../utils/remarkMathProse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Components } from 'react-markdown';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  FileText,
  Folder,
  HelpCircle,
  Info,
  Lightbulb,
  ListChecks,
  Tag,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  extractFrontmatter,
  normalizeStringArray,
  preprocessObsidianSyntax,
  splitObsidianCallouts,
  type CalloutFold,
} from '../utils/obsidianMarkdown';
import { visualSteps } from '../utils/visualSteps';
import { MermaidBlock } from './MermaidBlock';

interface ObsidianMarkdownProps {
  markdown: string;
  bookSlug?: string;
  isDark: boolean;
  onWikilinkClick?: (target: string) => void;
  onImageZoom?: (src: string, alt: string) => void;
  showFrontmatter?: boolean;
  compact?: boolean;
}

interface CalloutTheme {
  label: string;
  cardClass: string;
  summaryHoverClass?: string;
  titleColor: string;
  icon: React.ReactNode;
  isQuestionCard?: boolean;
}

function getCalloutTheme(type: string): CalloutTheme {
  switch (type) {
    case 'abstract':
    case 'summary':
    case 'tldr':
      return {
        label: type === 'summary' ? '内容摘要' : '本章脉络',
        cardClass:
          'border border-[#E2EDF8] border-l-[3px] border-l-[#0284C7] bg-[#F7FBFF] dark:border-slate-800 dark:border-l-sky-400 dark:bg-sky-950/20',
        titleColor: 'text-[#0F172A] dark:text-slate-100',
        icon: <ListChecks className="h-4 w-4 shrink-0 text-[#0284C7] dark:text-sky-400" />,
      };
    case 'info':
      return {
        label: '说明信息',
        cardClass:
          'border border-[#E2EDF8] border-l-[3px] border-l-[#0284C7] bg-[#F7FBFF] dark:border-slate-800 dark:border-l-sky-400 dark:bg-sky-950/20',
        titleColor: 'text-[#0F172A] dark:text-slate-100',
        icon: <Info className="h-4 w-4 shrink-0 text-[#0284C7] dark:text-sky-400" />,
      };
    case 'tip':
    case 'hint':
    case 'important':
      return {
        label: '推导提示',
        cardClass:
          'border border-[#E5EAF0] border-l-[3px] border-l-[#0D9488] bg-[#F8FAFC] dark:border-slate-800 dark:border-l-teal-500/80 dark:bg-[#131C2E]',
        titleColor: 'text-[#0F172A] dark:text-slate-100',
        icon: <Lightbulb className="h-4 w-4 shrink-0 text-[#0D9488] dark:text-teal-400" />,
      };
    case 'success':
    case 'check':
    case 'done':
      return {
        label: '要点确认',
        cardClass:
          'border border-[#E5EAF0] border-l-[3px] border-l-[#0D9488] bg-[#F8FAFC] dark:border-slate-800 dark:border-l-teal-500/80 dark:bg-[#131C2E]',
        titleColor: 'text-[#0F172A] dark:text-slate-100',
        icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0D9488] dark:text-teal-400" />,
      };
    case 'warning':
    case 'caution':
    case 'attention':
    case 'danger':
    case 'bug':
      return {
        label: '易错提醒',
        cardClass:
          'border border-[#EFECE4] border-l-[3px] border-l-[#D97706] bg-[#FFFDF7] dark:border-slate-800 dark:border-l-amber-500/80 dark:bg-amber-950/15',
        titleColor: 'text-[#1E293B] dark:text-slate-100',
        icon: <AlertTriangle className="h-4 w-4 shrink-0 text-[#D97706] dark:text-amber-400" />,
      };
    case 'question':
    case 'faq':
    case 'help':
      return {
        label: '主动回忆自测',
        cardClass:
          'border border-[#E2E8F0] bg-white hover:border-[#BAE6FD] open:border-[#BAE6FD] dark:border-slate-800 dark:bg-[#131C2E] dark:hover:border-sky-800/70 dark:open:border-sky-800/70',
        summaryHoverClass: 'hover:bg-[#F8FBFF] dark:hover:bg-sky-950/20',
        titleColor: 'text-[#0F172A] dark:text-slate-100',
        icon: <HelpCircle className="h-4 w-4 shrink-0 text-[#0284C7] dark:text-sky-400" />,
        isQuestionCard: true,
      };
    case 'note':
    default:
      return {
        label: '核心定义',
        cardClass:
          'border border-[#E2EDF8] border-l-[3px] border-l-[#0284C7] bg-[#F7FBFF] dark:border-slate-800 dark:border-l-sky-400 dark:bg-sky-950/20',
        titleColor: 'text-[#0F172A] dark:text-slate-100',
        icon: <BookOpen className="h-4 w-4 shrink-0 text-[#0284C7] dark:text-sky-400" />,
      };
  }
}

const REMARK_PLUGINS = [remarkGfm, remarkMath, remarkMathProse];
const MathMarkdown = React.lazy(() => import('./MathMarkdown'));

const FrontmatterHeader: React.FC<{
  data: Record<string, unknown>;
  onConceptClick?: (concept: string) => void;
}> = React.memo(({ data, onConceptClick }) => {
  const subject = typeof data.subject === 'string' ? data.subject.trim() : '';
  const course = typeof data.course === 'string' ? data.course.trim() : '';
  const subjectDisplay = subject && course ? `${subject} / ${course}` : subject || course;
  const mastery = typeof data.mastery === 'string' ? data.mastery : '';
  const pages = data.pages !== undefined && data.pages !== null ? String(data.pages) : '';
  const updated = data.updated ? String(data.updated) : '';
  const concepts = normalizeStringArray(data.concepts ?? data.key_concepts);
  const tags = normalizeStringArray(data.tags);
  const chaptersCompleted =
    typeof data.chapters_completed === 'number' ? data.chapters_completed : null;
  const chaptersTotal = typeof data.chapters_total === 'number' ? data.chapters_total : null;

  const hasAny =
    Boolean(subjectDisplay) ||
    Boolean(mastery) ||
    Boolean(pages) ||
    Boolean(updated) ||
    concepts.length > 0 ||
    tags.length > 0 ||
    chaptersTotal !== null;

  if (!hasAny) return null;

  const isMastered = mastery.includes('已掌握') || mastery.includes('精通');

  return (
    <div className="not-prose mb-6 rounded-xl border border-[#E5EAF0] bg-[#F8FAFC] px-4 py-3.5 dark:border-slate-800 dark:bg-[#131C2E]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#475569] dark:text-slate-300">
        {subjectDisplay && (
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Folder className="h-3.5 w-3.5 text-[#94A3B8] dark:text-slate-500" />
            <span className="text-[#64748B] dark:text-slate-400">学科</span>
            <span className="text-[#1E293B] dark:text-slate-100">{subjectDisplay}</span>
          </span>
        )}
        {mastery && (
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isMastered ? 'bg-[#0284C7] dark:bg-sky-400' : 'bg-[#94A3B8] dark:bg-slate-500'
              }`}
            />
            <span className="text-[#64748B] dark:text-slate-400">掌握度</span>
            <span className="text-[#1E293B] dark:text-slate-100">{mastery}</span>
          </span>
        )}
        {pages && (
          <span className="inline-flex items-center gap-1.5 font-medium">
            <FileText className="h-3.5 w-3.5 text-[#94A3B8] dark:text-slate-500" />
            <span className="text-[#64748B] dark:text-slate-400">页码</span>
            <span className="text-[#1E293B] dark:text-slate-100">{pages}</span>
          </span>
        )}
        {chaptersCompleted !== null && chaptersTotal !== null && (
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="text-[#64748B] dark:text-slate-400">进度</span>
            <span className="text-[#1E293B] dark:text-slate-100">
              {chaptersCompleted} / {chaptersTotal} 章
            </span>
          </span>
        )}
        {updated && (
          <span className="ml-auto text-[11px] text-[#94A3B8] dark:text-slate-500">
            更新于 {updated}
          </span>
        )}
      </div>

      {(concepts.length > 0 || tags.length > 0) && (
        <div className="mt-3 flex flex-col gap-2 border-t border-[#E5EAF0] pt-3 dark:border-slate-800">
          {concepts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                核心概念
              </span>
              {concepts.map((concept) => (
                <button
                  key={concept}
                  type="button"
                  onClick={() => onConceptClick?.(concept)}
                  className="inline-flex items-center rounded-md border border-[#E2E8F0] bg-white px-2 py-0.5 text-xs font-medium text-[#0284C7] transition hover:border-[#BAE6FD] hover:bg-[#F0F9FF] hover:text-[#0369A1] dark:border-slate-700/80 dark:bg-slate-800/70 dark:text-sky-400 dark:hover:border-sky-800 dark:hover:bg-sky-950/40"
                >
                  {concept}
                </button>
              ))}
            </div>
          )}

          {tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                标签
              </span>
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-md bg-[#EEF2F6] px-2 py-0.5 text-[11px] font-medium text-[#475569] dark:bg-slate-800 dark:text-slate-400"
                >
                  <Tag className="h-2.5 w-2.5 opacity-65" />#{tag.replace(/^#/, '')}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
FrontmatterHeader.displayName = 'FrontmatterHeader';

interface MarkdownRendererCoreProps {
  content: string;
  bookSlug?: string;
  isDark: boolean;
  onWikilinkClick?: (target: string) => void;
  onImageZoom?: (src: string, alt: string) => void;
  inline?: boolean;
}

const MarkdownRendererCore: React.FC<MarkdownRendererCoreProps> = React.memo(
  ({
    content,
    bookSlug,
    isDark,
    onWikilinkClick,
    onImageZoom,
    inline = false,
  }) => {
    const onWikilinkClickRef = useRef(onWikilinkClick);
    onWikilinkClickRef.current = onWikilinkClick;
    const onImageZoomRef = useRef(onImageZoom);
    onImageZoomRef.current = onImageZoom;

    const processed = useMemo(
      () => preprocessObsidianSyntax(content, bookSlug),
      [content, bookSlug]
    );

    const components: Components = useMemo(
      () => ({
        table({ children }) {
          return <div className="note-table-scroll"><table>{children}</table></div>;
        },
        pre({ children, node: _node, ...props }) {
          const childArray = React.Children.toArray(children);
          if (childArray.length === 1 && React.isValidElement(childArray[0])) {
            const codeEl = childArray[0] as React.ReactElement<{
              className?: string;
              children?: React.ReactNode;
            }>;
            const className = codeEl.props?.className ?? '';
            if (/\blanguage-mermaid\b/i.test(className)) {
              const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
              return <MermaidBlock code={codeStr} isDark={isDark} />;
            }
          }
          return <pre {...props}>{children}</pre>;
        },
        code({ className, children, node: _node, ...props }) {
          const codeStr = String(children).replace(/\n$/, '');
          const isInline = !className && !codeStr.includes('\n');
          if (isInline) {
            return (
              <code
                className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-mono text-[0.86em] font-medium text-[#1E293B] before:content-none after:content-none dark:bg-slate-800 dark:text-slate-200"
                {...props}
              >
                {children}
              </code>
            );
          }

          return (
            <code className={`${className ?? ''} font-mono text-[13px] text-inherit`} {...props}>
              {children}
            </code>
          );
        },
        a({ href, children, ...props }) {
          if (href?.startsWith('#wikilink:')) {
            const raw = href.slice('#wikilink:'.length);
            let target = raw;
            try {
              target = decodeURIComponent(raw);
            } catch {
              // A manually authored link can contain an unescaped percent sign.
            }
            return (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onWikilinkClickRef.current?.(target);
                }}
                title={`在画布打开：${target}`}
                className="inline rounded px-0.5 align-baseline font-medium text-[#0284C7] underline decoration-sky-300 decoration-[1.5px] underline-offset-4 transition hover:bg-sky-50 hover:text-[#0369A1] hover:decoration-[#0284C7] dark:text-sky-400 dark:decoration-sky-700 dark:hover:bg-sky-950/50 dark:hover:text-sky-300"
              >
                {children}
              </button>
            );
          }

          return (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-[#0284C7] underline decoration-sky-300 underline-offset-4 transition hover:text-[#0369A1] hover:decoration-[#0284C7] dark:text-sky-400 dark:decoration-sky-700 dark:hover:text-sky-300"
              {...props}
            >
              {children}
            </a>
          );
        },
        img({ src, alt }) {
          if (!src) return null;
          return (
            <span
              role="figure"
              aria-label={alt || '教材插图'}
              className="my-5 block overflow-hidden rounded-xl border border-[#E5EAF0] bg-[#F8FAFC] dark:border-slate-800 dark:bg-[#131C2E]"
            >
              <span
                className="group relative flex cursor-zoom-in items-center justify-center bg-white p-3 dark:bg-[#0F172A]/80"
                onClick={() => onImageZoomRef.current?.(src, alt || '教材插图')}
              >
                <img
                  src={src}
                  alt={alt || '教材插图'}
                  loading="lazy"
                  className="my-0 max-h-[420px] w-auto rounded-lg object-contain"
                />
                <span className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1 rounded-full bg-slate-900/75 px-2.5 py-1 text-[11px] font-medium text-white opacity-0 transition group-hover:opacity-100">
                  <ZoomIn className="h-3 w-3" />
                  查看大图
                </span>
              </span>
              {alt && (
                <span className="block border-t border-[#E5EAF0] px-3.5 py-2 text-center text-xs text-[#64748B] dark:border-slate-800 dark:text-slate-400">
                  {alt}
                </span>
              )}
            </span>
          );
        },
        p({ children }) {
          if (inline) {
            return <span>{children}</span>;
          }
          return <p>{children}</p>;
        },
      }),
      [isDark, inline]
    );

    const props = { urlTransform: markdownUrl, remarkPlugins: REMARK_PLUGINS, components, children: processed };
    const plain = <ReactMarkdown {...props} />;
    if (!/\$|\bmath\b/i.test(processed)) return plain;
    return (
      <React.Suspense fallback={plain}>
        <MathMarkdown {...props} />
      </React.Suspense>
    );
  }
);
MarkdownRendererCore.displayName = 'MarkdownRendererCore';

function VisualSteps({ title, steps, render }: {
  title: string;
  steps: string[];
  render: (step: string) => React.ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const last = index === steps.length - 1;
  return (
    <section aria-label={title} className="visual-steps my-5 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-3 dark:bg-slate-800">
        <span className="text-sm font-semibold">{title}</span>
        <div className="flex items-center gap-2 text-sm print:hidden">
          <button type="button" disabled={!index} onClick={() => setIndex(index - 1)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 enabled:hover:bg-slate-200 disabled:opacity-40 dark:border-slate-600 dark:enabled:hover:bg-slate-700">上一步</button>
          <span className="tabular-nums">{index + 1} / {steps.length}</span>
          <button type="button" onClick={() => setIndex(last ? 0 : index + 1)}
            className="rounded-lg bg-teal-700 px-3 py-1.5 text-white hover:bg-teal-800">{last ? '重新演示' : '下一步'}</button>
        </div>
      </div>
      <div className="h-1 bg-slate-100 dark:bg-slate-800 print:hidden">
        <div className="h-full bg-teal-600 motion-safe:transition-all" style={{ width: (index + 1) / steps.length * 100 + '%' }} />
      </div>
      <div aria-live="polite" aria-atomic="true">
        {steps.map((step, i) => (
          <div key={i} className={i === index ? 'p-4' : 'hidden p-4 print:block'}>
            {render(step)}
          </div>
        ))}
      </div>
    </section>
  );
}

const CalloutBlock: React.FC<{
  calloutType: string;
  fold: CalloutFold;
  title: string;
  body: string;
  bookSlug?: string;
  isDark: boolean;
  onWikilinkClick?: (target: string) => void;
  onImageZoom?: (src: string, alt: string) => void;
}> = React.memo(
  ({
    calloutType,
    fold,
    title,
    body,
    bookSlug,
    isDark,
    onWikilinkClick,
    onImageZoom,
  }) => {
  if (calloutType === 'steps') {
    const steps = visualSteps(body);
    if (steps.length > 1) {
      return <VisualSteps key={body} title={title || '分步演示'} steps={steps}
        render={step => <ObsidianMarkdown markdown={step} bookSlug={bookSlug} isDark={isDark}
          onWikilinkClick={onWikilinkClick} onImageZoom={onImageZoom} showFrontmatter={false} compact />} />;
    }
  }
  const theme = getCalloutTheme(calloutType);
  const resolvedTitle = title || theme.label;
  const isCollapsible = fold === '-' || fold === '+' || calloutType === 'question';
  const defaultOpen = fold === '+' || (fold === null && calloutType !== 'question');

  if (isCollapsible) {
    return (
      <details
        open={defaultOpen}
        data-callout-type={calloutType}
        className={`obsidian-callout group my-4 overflow-hidden rounded-xl transition ${theme.cardClass}`}
      >
        <summary
          className={`flex cursor-pointer select-none items-start gap-2.5 px-4 py-3 text-[14.5px] font-semibold leading-snug transition ${theme.titleColor} ${
            theme.summaryHoverClass ?? ''
          }`}
        >
          <ChevronRight
            className={`callout-chevron mt-0.5 h-4 w-4 shrink-0 transition-transform duration-150 ${
              theme.isQuestionCard
                ? 'text-[#94A3B8] group-hover:text-[#0284C7] dark:text-slate-500 dark:group-hover:text-sky-400'
                : 'text-[#64748B] dark:text-slate-400'
            }`}
          />
          <span className="mt-0.5">{theme.icon}</span>
          <span className="flex-1">
            <MarkdownRendererCore
              content={resolvedTitle}
              bookSlug={bookSlug}
              isDark={isDark}
              onWikilinkClick={onWikilinkClick}
              inline
            />
          </span>
          <span className="ml-2 shrink-0 text-[11px] font-medium text-[#64748B] transition group-hover:text-[#0284C7] dark:text-slate-400 dark:group-hover:text-sky-400">
            <span className="group-open:hidden">{theme.isQuestionCard ? '看解析' : '展开'}</span>
            <span className="hidden group-open:inline">收起</span>
          </span>
        </summary>
        {body && (
          <div
            className={`border-t border-[#EDF1F5] px-4 py-3 text-[14.5px] dark:border-slate-800 ${
              theme.isQuestionCard ? 'bg-[#FAFCFE]/70 dark:bg-[#0F172A]/45' : ''
            }`}
          >
            <ObsidianMarkdown
              markdown={body}
              bookSlug={bookSlug}
              isDark={isDark}
              onWikilinkClick={onWikilinkClick}
              onImageZoom={onImageZoom}
              showFrontmatter={false}
              compact
            />
          </div>
        )}
      </details>
    );
  }

  return (
    <div
      data-callout-type={calloutType}
      className={`my-4 rounded-xl px-4 py-3 ${theme.cardClass}`}
    >
      <div
        className={`mb-1.5 flex items-center gap-2 text-[14.5px] font-semibold ${theme.titleColor}`}
      >
        {theme.icon}
        <span>
          <MarkdownRendererCore
            content={resolvedTitle}
            bookSlug={bookSlug}
            isDark={isDark}
            onWikilinkClick={onWikilinkClick}
            inline
          />
        </span>
      </div>
      {body && (
        <div className="text-[14.5px] text-[#334155] dark:text-slate-300">
          <ObsidianMarkdown
            markdown={body}
            bookSlug={bookSlug}
            isDark={isDark}
            onWikilinkClick={onWikilinkClick}
            onImageZoom={onImageZoom}
            showFrontmatter={false}
            compact
          />
        </div>
      )}
    </div>
  );
});
CalloutBlock.displayName = 'CalloutBlock';

export const ObsidianMarkdown: React.FC<ObsidianMarkdownProps> = React.memo(
  ({
    markdown,
    bookSlug,
    isDark,
    onWikilinkClick,
    onImageZoom,
    showFrontmatter = true,
    compact = false,
  }) => {
    const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

    const onWikilinkClickRef = useRef(onWikilinkClick);
    onWikilinkClickRef.current = onWikilinkClick;
    const onImageZoomRef = useRef(onImageZoom);
    onImageZoomRef.current = onImageZoom;

    const { data: frontmatter, body } = useMemo(() => {
      if (!showFrontmatter) {
        return { data: {}, body: markdown };
      }
      return extractFrontmatter(markdown);
    }, [markdown, showFrontmatter]);

    const segments = useMemo(() => splitObsidianCallouts(body), [body]);

    const handleWikilinkClick = useCallback((target: string) => {
      onWikilinkClickRef.current?.(target);
    }, []);

    const handleImageZoom = useCallback((src: string, alt: string) => {
      if (onImageZoomRef.current) {
        onImageZoomRef.current(src, alt);
      } else {
        setLightbox({ src, alt });
      }
    }, []);

    return (
      <div
        className={`obsidian-prose prose prose-slate max-w-none dark:prose-invert ${
          compact
            ? 'prose-sm [&>*:first-child]:mt-0 [&>*:last-child]:mb-0'
            : 'prose-base prose-headings:font-semibold prose-p:leading-7 prose-li:leading-7'
        }`}
      >
        {showFrontmatter && (
          <FrontmatterHeader data={frontmatter} onConceptClick={handleWikilinkClick} />
        )}

        {segments.map((seg, idx) =>
          seg.kind === 'callout' ? (
            <CalloutBlock
              key={`callout-${idx}`}
              calloutType={seg.calloutType}
              fold={seg.fold}
              title={seg.title}
              body={seg.body}
              bookSlug={bookSlug}
              isDark={isDark}
              onWikilinkClick={handleWikilinkClick}
              onImageZoom={handleImageZoom}
            />
          ) : (
            <MarkdownRendererCore
              key={`md-${idx}`}
              content={seg.content}
              bookSlug={bookSlug}
              isDark={isDark}
              onWikilinkClick={handleWikilinkClick}
              onImageZoom={handleImageZoom}
            />
          )
        )}

        {lightbox && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-6 backdrop-blur-sm"
            onClick={() => setLightbox(null)}
          >
            <div
              className="relative max-h-[90vh] max-w-5xl overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white p-4 shadow-2xl dark:border-slate-800 dark:bg-[#131C2E]"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setLightbox(null)}
                className="absolute right-3 top-3 rounded-full bg-slate-900/75 p-1.5 text-white hover:bg-slate-900"
                aria-label="关闭大图"
              >
                <X className="h-4 w-4" />
              </button>
              <img
                src={lightbox.src}
                alt={lightbox.alt}
                className="max-h-[80vh] w-auto rounded-lg object-contain"
              />
              <p className="mt-2 text-center text-xs text-[#64748B] dark:text-slate-400">
                {lightbox.alt}
              </p>
            </div>
          </div>
        )}
      </div>
    );
  }
);
ObsidianMarkdown.displayName = 'ObsidianMarkdown';
