import { markdownUrl } from '../utils/markdownUrl';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import { remarkMathProse } from '../utils/remarkMathProse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Components } from 'react-markdown';
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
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
import { extractStepLabel, visualSteps } from '../utils/visualSteps';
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
        cardClass: 'border-l-2 border-line-strong pl-4 py-0.5',
        titleColor: 'text-[12px] font-semibold tracking-wide text-ink-3',
        icon: null,
      };
    case 'info':
      return {
        label: '说明信息',
        cardClass: 'border-l-2 border-line-strong pl-4 py-0.5',
        titleColor: 'text-[12px] font-semibold tracking-wide text-ink-3',
        icon: null,
      };
    case 'tip':
    case 'hint':
    case 'important':
      return {
        label: '推导提示',
        cardClass: 'border-l-2 border-line-strong pl-4 py-0.5',
        titleColor: 'text-[12px] font-semibold tracking-wide text-ink-3',
        icon: null,
      };
    case 'success':
    case 'check':
    case 'done':
      return {
        label: '要点确认',
        cardClass: 'border-l-2 border-line-strong pl-4 py-0.5',
        titleColor: 'text-[12px] font-semibold tracking-wide text-ink-3',
        icon: null,
      };
    case 'warning':
    case 'caution':
    case 'attention':
    case 'danger':
    case 'bug':
      return {
        label: '易错提醒',
        cardClass: 'border-l-2 border-warn/70 pl-4 py-0.5',
        titleColor: 'text-[12px] font-semibold tracking-wide text-warn',
        icon: null,
      };
    case 'question':
    case 'faq':
    case 'help':
      return {
        label: '主动回忆自测',
        cardClass: 'rounded-md border border-line bg-panel',
        summaryHoverClass: 'hover:bg-muted',
        titleColor: 'text-[13.5px] font-semibold text-ink',
        icon: null,
        isQuestionCard: true,
      };
    case 'note':
    default:
      return {
        label: '核心定义',
        cardClass: 'border-l-2 border-line-strong pl-4 py-0.5',
        titleColor: 'text-[12px] font-semibold tracking-wide text-ink-3',
        icon: null,
      };
  }
}

const REMARK_PLUGINS = [remarkGfm, remarkMath, remarkMathProse];
const CodeBlock = React.lazy(() => import('./CodeBlock'));
const MathMarkdown = React.lazy(() => import('./MathMarkdown'));
const AlgoVizBlock = React.lazy(() => import('./algoViz/AlgoVizBlock'));
const VisualHtmlBlock = React.lazy(() => import('./VisualHtmlBlock'));
const LearnQuestionCard = React.lazy(() =>
  import('./learnHarness/LearnQuestionCard').then((m) => ({ default: m.LearnQuestionCard }))
);
const LearnPlanCard = React.lazy(() =>
  import('./learnHarness/LearnPlanCard').then((m) => ({ default: m.LearnPlanCard }))
);
const LearnProblemCard = React.lazy(() =>
  import('./learnHarness/LearnProblemCard').then((m) => ({ default: m.LearnProblemCard }))
);
const ProbeSummaryCard = React.lazy(() =>
  import('./learnHarness/ProbeSummaryCard').then((m) => ({ default: m.ProbeSummaryCard }))
);
const LearnConcludeCard = React.lazy(() =>
  import('./learnHarness/LearnConcludeCard').then((m) => ({ default: m.LearnConcludeCard }))
);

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

  const statusParts: string[] = [];
  if (mastery) statusParts.push(mastery);
  if (pages) statusParts.push(`页码 ${pages}`);
  if (chaptersCompleted !== null && chaptersTotal !== null) {
    statusParts.push(`进度 ${chaptersCompleted}/${chaptersTotal} 章`);
  }
  if (updated) statusParts.push(`更新于 ${updated}`);

  return (
    <div className="not-prose mb-5 grid grid-cols-[72px_1fr] gap-x-3 gap-y-1 border-y border-line py-2.5 text-[12px]">
      {subjectDisplay && (
        <>
          <div className="text-ink-3">学科</div>
          <div className="text-ink-2">{subjectDisplay}</div>
        </>
      )}
      {statusParts.length > 0 && (
        <>
          <div className="text-ink-3">状态</div>
          <div className="text-ink-2">{statusParts.join(' · ')}</div>
        </>
      )}
      {concepts.length > 0 && (
        <>
          <div className="text-ink-3">概念</div>
          <div className="text-ink-2">
            {concepts.map((concept, idx) => (
              <React.Fragment key={concept}>
                {idx > 0 && <span className="text-ink-3">，</span>}
                <button
                  type="button"
                  onClick={() => onConceptClick?.(concept)}
                  className="inline text-left text-ink-2 transition hover:text-accent hover:underline"
                >
                  {concept}
                </button>
              </React.Fragment>
            ))}
          </div>
        </>
      )}
      {tags.length > 0 && (
        <>
          <div className="text-ink-3">标签</div>
          <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-ink-3">
            {tags.map((tag) => (
              <span key={tag}>#{tag.replace(/^#/, '')}</span>
            ))}
          </div>
        </>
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
            if (/\blanguage-(?:algo-viz|algoviz|algo|interactive)\b/i.test(className)) {
              const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
              return (
                <React.Suspense
                  fallback={
                    <div className="not-prose my-5 flex h-44 items-center justify-center rounded-md border border-line bg-paper text-xs text-ink-2">
                      正在加载交互演示…
                    </div>
                  }
                >
                  <AlgoVizBlock source={codeStr} isDark={isDark} />
                </React.Suspense>
              );
            }
            if (/\blanguage-(?:visual-html|interactive-html|html-viz|viz-html|visual-lab)\b/i.test(className)) {
              const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
              return (
                <React.Suspense
                  fallback={
                    <div className="not-prose my-5 flex h-44 items-center justify-center rounded-md border border-line bg-paper text-xs text-ink-2">
                      正在加载交互可视化图…
                    </div>
                  }
                >
                  <VisualHtmlBlock source={codeStr} isDark={isDark} />
                </React.Suspense>
              );
            }
            if (/\blanguage-(?:learn-question|learnquestion)\b/i.test(className)) {
              const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
              return (
                <React.Suspense
                  fallback={
                    <div className="not-prose my-3 flex h-24 items-center justify-center rounded-md border border-line bg-paper text-xs text-ink-2">
                      正在加载交互题目…
                    </div>
                  }
                >
                  <LearnQuestionCard source={codeStr} isDark={isDark} />
                </React.Suspense>
              );
            }
            if (/\blanguage-(?:learn-plan|learnplan)\b/i.test(className)) {
              const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
              return (
                <React.Suspense
                  fallback={
                    <div className="not-prose my-3 flex h-24 items-center justify-center rounded-md border border-line bg-paper text-xs text-ink-2">
                      正在加载学习路线图…
                    </div>
                  }
                >
                  <LearnPlanCard source={codeStr} isDark={isDark} />
                </React.Suspense>
              );
            }
            if (/\blanguage-(?:learn-problem|learnproblem)\b/i.test(className)) {
              const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
              return (
                <React.Suspense
                  fallback={
                    <div className="not-prose my-3 flex h-24 items-center justify-center rounded-md border border-line bg-paper text-xs text-ink-2">
                      正在加载练习题…
                    </div>
                  }
                >
                  <LearnProblemCard source={codeStr} />
                </React.Suspense>
              );
            }
            if (/\blanguage-(?:probe-summary|probesummary|probe-done)\b/i.test(className)) {
              const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
              return (
                <React.Suspense
                  fallback={
                    <div className="not-prose my-3 flex h-20 items-center justify-center rounded-md border border-line bg-paper text-xs text-ink-2">
                      正在加载摸底诊断…
                    </div>
                  }
                >
                  <ProbeSummaryCard source={codeStr} />
                </React.Suspense>
              );
            }
            if (/\blanguage-(?:learn-conclude|learnconclude)\b/i.test(className)) {
              const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
              return (
                <React.Suspense
                  fallback={
                    <div className="not-prose my-3 flex h-16 items-center justify-center rounded-md border border-line bg-paper text-xs text-ink-2">
                      正在加载结题记录…
                    </div>
                  }
                >
                  <LearnConcludeCard source={codeStr} />
                </React.Suspense>
              );
            }
            const langMatch = /\blanguage-([^\s]+)/i.exec(className);
            const codeStr = String(codeEl.props?.children ?? '').replace(/\n$/, '');
            return (
              <React.Suspense
                fallback={
                  <div className="not-prose my-4 overflow-hidden rounded-md border border-line bg-muted/85">
                    <div className="border-b border-line/80 bg-paper/70 px-3.5 py-1.5 font-mono text-[11px] text-ink-3">
                      {langMatch?.[1]?.toUpperCase() || 'Code'}
                    </div>
                    <pre className="m-0 overflow-x-auto border-0 bg-transparent px-4 py-3 font-mono text-[13px] leading-[1.68] text-ink">
                      <code>{codeStr}</code>
                    </pre>
                  </div>
                }
              >
                <CodeBlock code={codeStr} language={langMatch?.[1]} />
              </React.Suspense>
            );
          }
          return <pre {...props}>{children}</pre>;
        },
        code({ className, children, node: _node, ...props }) {
          const codeStr = String(children).replace(/\n$/, '');
          const isInline = !className && !codeStr.includes('\n');
          if (isInline) {
            return (
              <code
                className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.86em] font-medium text-ink before:content-none after:content-none"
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
                className="inline rounded px-0.5 align-baseline font-medium text-accent underline decoration-accent decoration-[1.5px] underline-offset-4 transition hover:bg-selected hover:text-accent hover:decoration-accent"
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
              className="font-medium text-accent underline decoration-accent underline-offset-4 transition hover:text-accent hover:decoration-accent"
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
              className="my-5 block overflow-hidden rounded-md border border-line bg-paper"
            >
              <span
                className="group relative flex cursor-zoom-in items-center justify-center bg-panel p-3"
                onClick={() => onImageZoomRef.current?.(src, alt || '教材插图')}
              >
                <img
                  src={src}
                  alt={alt || '教材插图'}
                  loading="lazy"
                  className="my-0 max-h-[420px] w-auto rounded object-contain"
                />
                <span className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1 rounded-full bg-solid/75 px-2.5 py-1 text-[11px] font-medium text-white opacity-0 transition group-hover:opacity-100">
                  <ZoomIn className="h-3 w-3" />
                  查看大图
                </span>
              </span>
              {alt && (
                <span className="block border-t border-line px-3.5 py-2 text-center text-xs text-ink-2">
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
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const labels = useMemo(() => steps.map((s, i) => extractStepLabel(s, i)), [steps]);
  const last = index === steps.length - 1;

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      setIndex((cur) => {
        if (cur >= steps.length - 1) {
          setIsPlaying(false);
          return cur;
        }
        return cur + 1;
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [isPlaying, steps.length]);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'ArrowRight' && index < steps.length - 1) {
      e.preventDefault();
      setIsPlaying(false);
      setIndex(index + 1);
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      setIsPlaying(false);
      setIndex(index - 1);
    } else if (e.key === ' ') {
      e.preventDefault();
      if (last) {
        setIndex(0);
        setIsPlaying(true);
      } else {
        setIsPlaying((p) => !p);
      }
    }
  };

  const renderSurface = (fullscreen: boolean) => (
    <section
      aria-label={title}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className={`visual-steps not-prose overflow-hidden rounded-md border border-line bg-paper outline-none focus-visible:ring-2 focus-visible:ring-accent/35   ${
        fullscreen ? 'flex h-full flex-col' : 'my-5'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-bold text-ink">
            {title}
          </span>
          <span className="shrink-0 rounded-full bg-selected px-2 py-0.5 text-[11px] font-semibold tabular-nums text-accent">
            {index + 1} / {steps.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs print:hidden">
          <button
            type="button"
            disabled={!index}
            onClick={() => {
              setIsPlaying(false);
              setIndex(index - 1);
            }}
            className="inline-flex items-center gap-0.5 rounded border border-line bg-panel px-2.5 py-1.5 font-medium text-ink-2 transition enabled:hover:bg-muted disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>上一步</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setIndex(last ? 0 : index + 1);
            }}
            className="inline-flex items-center gap-0.5 rounded bg-solid px-3 py-1.5 font-semibold text-solid-fg transition hover:bg-solid-hover"
          >
            <span>{last ? '重新演示' : '下一步'}</span>
            {!last && <ChevronRight className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              if (last) {
                setIndex(0);
                setIsPlaying(true);
              } else {
                setIsPlaying((p) => !p);
              }
            }}
            className={`inline-flex items-center gap-1 rounded border px-2.5 py-1.5 font-medium transition ${
              isPlaying
                ? 'border-accent bg-selected text-accent'
                : 'border-line bg-panel text-ink-2 hover:bg-muted'
            }`}
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span>{isPlaying ? '暂停' : '自动播放'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setIndex(0);
            }}
            title="重置到第一步"
            className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-1.5 font-medium text-ink-2 transition hover:bg-muted"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setIsFullscreen((f) => !f)}
            title={fullscreen ? '退出全屏' : '全屏演示'}
            className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-1.5 font-medium text-ink-2 transition hover:bg-muted"
          >
            {fullscreen ? <X className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Step Pills Navigation */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-paper px-4 py-2 print:hidden">
        {labels.map((label, i) => {
          const active = i === index;
          const done = i < index;
          return (
            <button
              key={i}
              type="button"
              onClick={() => {
                setIsPlaying(false);
                setIndex(i);
              }}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition ${
                active
                  ? 'border-line bg-muted font-semibold text-warn'
                  : done
                  ? 'border-line bg-muted text-ok'
                  : 'border-line bg-panel text-ink-2 hover:text-ink-2'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  active
                    ? 'bg-warn'
                    : done
                    ? 'bg-ok'
                    : 'bg-line-strong'
                }`}
              />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      <div className="h-1 bg-line print:hidden">
        <div
          className="h-full bg-accent motion-safe:transition-all"
          style={{ width: `${((index + 1) / steps.length) * 100}%` }}
        />
      </div>

      <div
        aria-live="polite"
        aria-atomic="true"
        className={`bg-panel  ${fullscreen ? 'flex-1 overflow-y-auto' : ''}`}
      >
        {steps.map((step, i) => (
          <div key={i} className={i === index ? 'p-4' : 'hidden p-4 print:block'}>
            {render(step)}
          </div>
        ))}
      </div>
    </section>
  );

  return (
    <>
      {renderSurface(false)}
      {isFullscreen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className="fixed inset-0 z-50 flex items-center justify-center bg-solid/70 p-4 backdrop-blur-sm"
            onClick={() => setIsFullscreen(false)}
          >
            <div
              className="h-[88vh] w-[92vw] max-w-[1280px] overflow-hidden rounded-md shadow-pop"
              onClick={(e) => e.stopPropagation()}
            >
              {renderSurface(true)}
            </div>
          </div>,
          document.body
        )}
    </>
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
        className={`obsidian-callout group my-4 overflow-hidden transition ${
          theme.isQuestionCard ? theme.cardClass : `${theme.cardClass}`
        }`}
      >
        <summary
          className={`flex cursor-pointer select-none items-start gap-2 leading-snug transition ${
            theme.isQuestionCard ? 'px-3.5 py-2.5' : 'py-1'
          } ${theme.titleColor} ${theme.summaryHoverClass ?? ''}`}
        >
          <ChevronRight
            className="callout-chevron mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform duration-150"
          />
          <span className="flex-1">
            <MarkdownRendererCore
              content={resolvedTitle}
              bookSlug={bookSlug}
              isDark={isDark}
              onWikilinkClick={onWikilinkClick}
              inline
            />
          </span>
          <span className="ml-2 shrink-0 text-[11px] font-normal text-ink-3 transition group-hover:text-ink">
            <span className="group-open:hidden">{theme.isQuestionCard ? '看解析' : '展开'}</span>
            <span className="hidden group-open:inline">收起</span>
          </span>
        </summary>
        {body && (
          <div
            className={`${
              theme.isQuestionCard
                ? 'border-t border-line px-3.5 py-2.5'
                : 'pt-1.5'
            } text-[14.5px] text-ink-2`}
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
      className={`my-4 ${theme.cardClass}`}
    >
      <div className={`mb-1 ${theme.titleColor}`}>
        <MarkdownRendererCore
          content={resolvedTitle}
          bookSlug={bookSlug}
          isDark={isDark}
          onWikilinkClick={onWikilinkClick}
          inline
        />
      </div>
      {body && (
        <div className="text-[14.5px] text-ink-2">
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
            className="fixed inset-0 z-50 flex items-center justify-center bg-solid/75 p-6 backdrop-blur-sm"
            onClick={() => setLightbox(null)}
          >
            <div
              className="relative max-h-[90vh] max-w-5xl overflow-hidden rounded-md border border-line bg-panel p-4 shadow-pop"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setLightbox(null)}
                className="absolute right-3 top-3 rounded-full bg-solid/75 p-1.5 text-white hover:bg-solid"
                aria-label="关闭大图"
              >
                <X className="h-4 w-4" />
              </button>
              <img
                src={lightbox.src}
                alt={lightbox.alt}
                className="max-h-[80vh] w-auto rounded object-contain"
              />
              <p className="mt-2 text-center text-xs text-ink-2">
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
