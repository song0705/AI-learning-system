import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Code2, Eye, Loader2, Maximize2, RotateCcw, X } from 'lucide-react';
import { buildVisualHtmlDocument, extractVisualHtmlTitle } from '../utils/visualHtml';
import { useLearnHarness } from './learnHarness/LearnHarnessContext';

interface VisualHtmlBlockProps {
  source: string;
  isDark: boolean;
}

const MIN_IFRAME_H = 260;
const MAX_IFRAME_H = 1100;

export const VisualHtmlBlock: React.FC<VisualHtmlBlockProps> = React.memo(
  ({ source, isDark }) => {
    const rawId = useId();
    const instanceId = useMemo(
      () => `vh_${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
      [rawId]
    );
    const { isStreaming } = useLearnHarness();
    const [showSource, setShowSource] = useState(false);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [remountKey, setRemountKey] = useState(0);
    const [frameHeight, setFrameHeight] = useState(420);
    const inlineFrameRef = useRef<HTMLIFrameElement | null>(null);
    const fsFrameRef = useRef<HTMLIFrameElement | null>(null);
    const initialDarkRef = useRef(isDark);

    const title = useMemo(() => extractVisualHtmlTitle(source), [source]);

    // Build srcDoc once per source/remount so theme toggles preserve interactive state via postMessage
    const srcDoc = useMemo(
      () =>
        buildVisualHtmlDocument(source, {
          instanceId,
          isDark: initialDarkRef.current,
        }),
      [source, instanceId, remountKey]
    );

    // Sync live light/dark theme changes into sandboxed iframe without resetting state
    useEffect(() => {
      initialDarkRef.current = isDark;
      const msg = { type: 'study-visual-theme', id: instanceId, isDark };
      try {
        inlineFrameRef.current?.contentWindow?.postMessage(msg, '*');
      } catch {
        // ignore sandboxed postMessage error
      }
      try {
        fsFrameRef.current?.contentWindow?.postMessage(msg, '*');
      } catch {
        // ignore
      }
    }, [isDark, instanceId, remountKey, isFullscreen]);

    // Listen for height reports strictly scoped to this instanceId
    useEffect(() => {
      const handleMsg = (ev: MessageEvent) => {
        const d = ev.data;
        if (!d || d.type !== 'study-visual-height' || d.id !== instanceId) return;
        const h = Number(d.height);
        if (Number.isFinite(h) && h > 0) {
          setFrameHeight(Math.min(MAX_IFRAME_H, Math.max(MIN_IFRAME_H, Math.ceil(h))));
        }
      };
      window.addEventListener('message', handleMsg);
      return () => window.removeEventListener('message', handleMsg);
    }, [instanceId]);

    useEffect(() => {
      if (!isFullscreen) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setIsFullscreen(false);
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }, [isFullscreen]);

    // Avoid thrashing iframe while chat tokens are still streaming incomplete HTML/JS
    if (isStreaming && !/<\/(?:html|script|svg|div)>/i.test(source.trim().slice(-24))) {
      return (
        <div
          data-testid="visual-html-streaming"
          className="not-prose my-4 flex h-44 flex-col items-center justify-center gap-2 rounded-md border border-line bg-paper text-xs text-ink-2"
        >
          <Loader2 className="h-4 w-4 animate-spin text-ink-3" />
          <span>正在生成可视化图：{title}…</span>
        </div>
      );
    }

    return (
      <div
        data-testid="visual-html-card"
        className="not-prose my-5 overflow-hidden rounded-md border border-line bg-panel"
      >
        {/* Clean Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-[11px] font-medium text-ink-3">
              可视化
            </span>
            <span className="truncate text-[12.5px] font-semibold text-ink">
              {title}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 print:hidden">
            <button
              type="button"
              onClick={() => setShowSource((v) => !v)}
              data-testid="visual-html-source-toggle"
              className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-1 text-[11px] font-medium text-ink-2 transition hover:bg-muted"
            >
              {showSource ? <Eye className="h-3 w-3" /> : <Code2 className="h-3 w-3" />}
              <span>{showSource ? '视图' : '源码'}</span>
            </button>
            <button
              type="button"
              onClick={() => setRemountKey((k) => k + 1)}
              title="重置交互状态"
              data-testid="visual-html-reset"
              className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-1 text-[11px] font-medium text-ink-2 transition hover:bg-muted"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重置</span>
            </button>
            <button
              type="button"
              onClick={() => setIsFullscreen(true)}
              title="全屏查看交互可视化图"
              data-testid="visual-html-open-fs"
              className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2 py-1 text-[11px] font-medium text-ink-2 transition hover:border-line-strong hover:bg-selected hover:text-accent"
            >
              <Maximize2 className="h-3 w-3" />
              <span>全屏</span>
            </button>
          </div>
        </div>

        {/* Sandboxed Canvas OR Source Code */}
        {showSource ? (
          <pre className="m-0 max-h-[520px] overflow-auto bg-paper p-4 font-mono text-[12px] leading-relaxed text-ink-2">
            {source}
          </pre>
        ) : (
          <iframe
            key={remountKey}
            ref={inlineFrameRef}
            title={title}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            onLoad={() => {
              try {
                inlineFrameRef.current?.contentWindow?.postMessage(
                  { type: 'study-visual-theme', id: instanceId, isDark },
                  '*'
                );
              } catch {
                // ignore
              }
            }}
            style={{ height: `${frameHeight}px` }}
            className="block w-full border-0 bg-paper transition-[height] duration-150"
          />
        )}

        {/* Fullscreen Modal */}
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
                className="flex h-[90vh] w-[94vw] max-w-[1440px] flex-col overflow-hidden rounded-md border border-line bg-panel shadow-pop"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-line bg-paper px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium text-ink-3">
                      可视化
                    </span>
                    <span className="text-sm font-semibold text-ink">
                      {title}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsFullscreen(false)}
                    data-testid="visual-html-close-fs"
                    className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2.5 py-1 text-xs font-medium text-ink-2 hover:bg-muted"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>关闭</span>
                  </button>
                </div>
                <iframe
                  key={`fs-${remountKey}`}
                  ref={fsFrameRef}
                  title={`${title}（全屏）`}
                  sandbox="allow-scripts"
                  srcDoc={srcDoc}
                  onLoad={() => {
                    try {
                      fsFrameRef.current?.contentWindow?.postMessage(
                        { type: 'study-visual-theme', id: instanceId, isDark },
                        '*'
                      );
                    } catch {
                      // ignore
                    }
                  }}
                  className="block w-full flex-1 border-0 bg-paper"
                />
              </div>
            </div>,
            document.body
          )}
      </div>
    );
  }
);
VisualHtmlBlock.displayName = 'VisualHtmlBlock';

export default VisualHtmlBlock;
