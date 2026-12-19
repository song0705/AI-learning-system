import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  GitBranch,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

interface MermaidBlockProps {
  code: string;
  isDark: boolean;
}

interface ParsedDiagram {
  inlineSvg: string;
  modalSvg: string;
  vbW: number;
  vbH: number;
}

let mermaidRenderCounter = 0;
let mermaidRenderQueue: Promise<void> = Promise.resolve();

const INLINE_MIN_ZOOM = 0.5;
const INLINE_MAX_ZOOM = 2.5;
const INLINE_ZOOM_STEP = 0.25;

const MODAL_MIN_ZOOM = 0.5;
const MODAL_MAX_ZOOM = 3.0;
const MODAL_ZOOM_STEP = 0.25;

const DEFAULT_CARD_WIDTH = 760;

const FONT_STACK =
  'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

const LIGHT_THEME_VARIABLES = {
  background: '#FFFFFF',
  primaryColor: '#F0F9FF',
  primaryBorderColor: '#38BDF8',
  primaryTextColor: '#0F172A',
  secondaryColor: '#F7F9FB',
  secondaryBorderColor: '#CBD5E1',
  secondaryTextColor: '#1E293B',
  tertiaryColor: '#F8FAFC',
  tertiaryBorderColor: '#CBD5E1',
  tertiaryTextColor: '#1E293B',
  lineColor: '#64748B',
  textColor: '#0F172A',
  mainBkg: '#F0F9FF',
  nodeBorder: '#38BDF8',
  clusterBkg: '#F7F9FB',
  clusterBorder: '#CBD5E1',
  edgeLabelBackground: '#FFFFFF',
  fontSize: '15px',
  fontFamily: FONT_STACK,
};

const DARK_THEME_VARIABLES = {
  background: '#131C2E',
  primaryColor: '#16263E',
  primaryBorderColor: '#38BDF8',
  primaryTextColor: '#F1F5F9',
  secondaryColor: '#1E293B',
  secondaryBorderColor: '#475569',
  secondaryTextColor: '#E2E8F0',
  tertiaryColor: '#0F172A',
  tertiaryBorderColor: '#334155',
  tertiaryTextColor: '#E2E8F0',
  lineColor: '#94A3B8',
  textColor: '#F1F5F9',
  mainBkg: '#16263E',
  nodeBorder: '#38BDF8',
  clusterBkg: '#0F172A',
  clusterBorder: '#334155',
  edgeLabelBackground: '#131C2E',
  fontSize: '15px',
  fontFamily: FONT_STACK,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parsePositiveNumber(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith('%')) return null;
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * Namespace all internal SVG IDs and references (`id`, `url(#...)`, `href="#..."`, `<style>`)
 * so inline and fullscreen lightbox instances never collide in the DOM.
 */
function namespaceSvgIds(svgString: string, suffix: string): string {
  const ids = new Set<string>();
  const idAttrRe = /\bid=(["'])([^"']+)\1/g;
  let match: RegExpExecArray | null;
  while ((match = idAttrRe.exec(svgString)) !== null) {
    if (match[2]) ids.add(match[2]);
  }
  if (ids.size === 0) return svgString;

  const sortedIds = Array.from(ids).sort((a, b) => b.length - a.length);
  let out = svgString;

  for (const id of sortedIds) {
    const escaped = escapeRegExp(id);
    const nextId = `${id}${suffix}`;
    out = out.replace(new RegExp(`(\\bid=["'])${escaped}(["'])`, 'g'), `$1${nextId}$2`);
    out = out.replace(
      new RegExp(`(url\\(\\s*["']?#)${escaped}(["']?\\s*\\))`, 'g'),
      `$1${nextId}$2`
    );
    out = out.replace(
      new RegExp(`((?:xlink:)?href=["']#)${escaped}(["'])`, 'g'),
      `$1${nextId}$2`
    );
    out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (styleBlock) =>
      styleBlock.replace(new RegExp(`#${escaped}(?![A-Za-z0-9_:-])`, 'g'), `#${nextId}`)
    );
  }

  return out;
}

/**
 * Parse Mermaid's rendered SVG via HTML5 parsing (handles `<foreignObject>` HTML like `<br>`
 * cleanly without XML parser errors), extract `viewBox` dimensions, and strip Mermaid's
 * cramped `max-width` / `width="100%"` sizing so we control exact crisp vector dimensions.
 */
function parseAndNormalizeSvg(rawSvg: string): ParsedDiagram {
  let vbW = 640;
  let vbH = 360;
  let normalized = rawSvg;

  if (typeof document !== 'undefined') {
    const container = document.createElement('div');
    container.innerHTML = rawSvg;
    const svgEl = container.querySelector('svg');

    if (svgEl) {
      const viewBoxAttr = svgEl.getAttribute('viewBox') ?? svgEl.getAttribute('viewbox');
      let parsedFromViewBox = false;

      if (viewBoxAttr) {
        const parts = viewBoxAttr
          .trim()
          .split(/[\s,]+/)
          .map((n) => Number.parseFloat(n));
        if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
          vbW = parts[2];
          vbH = parts[3];
          parsedFromViewBox = true;
        }
      }

      if (!parsedFromViewBox) {
        const attrW = parsePositiveNumber(svgEl.getAttribute('width'));
        const attrH = parsePositiveNumber(svgEl.getAttribute('height'));
        const styleMaxW = parsePositiveNumber(svgEl.style.maxWidth);
        vbW = attrW ?? styleMaxW ?? 640;
        vbH = attrH ?? 360;
        svgEl.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
      }

      // Strip cramped inline constraints & responsive 100% width so SVG never shrink-wraps
      svgEl.removeAttribute('width');
      svgEl.removeAttribute('height');
      svgEl.style.removeProperty('max-width');
      svgEl.style.removeProperty('max-height');
      svgEl.style.removeProperty('width');
      svgEl.style.removeProperty('height');
      svgEl.style.display = 'block';
      if (!svgEl.getAttribute('preserveAspectRatio')) {
        svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      }

      normalized = svgEl.outerHTML;
    }
  }

  return {
    inlineSvg: normalized,
    modalSvg: namespaceSvgIds(normalized, '-fs'),
    vbW,
    vbH,
  };
}

/**
 * Compute comfortable default inline display dimensions:
 * - Narrow/medium diagrams scale up gently (up to 1.35x natural width, capped at 94% of inner card width)
 *   so vertical flowcharts render large and immediately legible without zooming.
 * - Wide diagrams fit inner card width cleanly down to a minimum readable scale of 0.62x
 *   (eliminating right-edge clipping for standard 3–4 node diagrams in 3-pane 1280×800), enabling
 *   smooth horizontal scrolling only for genuinely ultra-wide diagrams where availW / vbW < 0.62.
 */
function computeInlineBaseSize(
  vbW: number,
  vbH: number,
  availWidth: number
): { baseWidth: number; baseHeight: number } {
  const safeW = Math.max(1, vbW);
  const safeH = Math.max(1, vbH);
  const safeAvail = Math.max(200, Math.floor(availWidth));
  const minScale = 0.62;

  let scale: number;
  if (safeW <= safeAvail) {
    const maxUpscaleWidth = safeAvail * 0.94;
    const upscaledWidth = Math.min(safeW * 1.35, maxUpscaleWidth);
    const targetWidth = Math.max(safeW, upscaledWidth);
    scale = targetWidth / safeW;

    // Keep tall narrow vertical diagrams comfortable without ballooning height excessively
    const maxUpscaledHeight = 920;
    if (safeH * scale > maxUpscaledHeight && safeH <= maxUpscaledHeight) {
      scale = Math.max(1, maxUpscaledHeight / safeH);
    }
  } else {
    scale = Math.max(minScale, safeAvail / safeW);
  }

  const fitsCard = safeW <= safeAvail || safeAvail / safeW >= minScale;
  const rawWidth = Math.max(1, Math.round(safeW * scale));
  const baseWidth = fitsCard ? Math.min(safeAvail, rawWidth) : rawWidth;
  const baseHeight = Math.max(1, Math.round(safeH * (baseWidth / safeW)));

  return { baseWidth, baseHeight };
}

function applySvgPixelSize(host: HTMLElement | null, width: number, height: number): void {
  const svgEl = host?.querySelector('svg');
  if (!svgEl) return;
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  svgEl.setAttribute('width', String(w));
  svgEl.setAttribute('height', String(h));
  svgEl.style.width = `${w}px`;
  svgEl.style.height = `${h}px`;
  svgEl.style.maxWidth = 'none';
  svgEl.style.display = 'block';
}

export const MermaidBlock: React.FC<MermaidBlockProps> = ({ code, isDark }) => {
  const [diagram, setDiagram] = useState<ParsedDiagram | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Inline sizing & zoom state
  const [cardWidth, setCardWidth] = useState<number>(DEFAULT_CARD_WIDTH);
  const [zoom, setZoom] = useState<number>(1.0);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const inlineSvgHostRef = useRef<HTMLDivElement | null>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  // Fullscreen pan & zoom lightbox state
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [modalStageSize, setModalStageSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? Math.round(window.innerWidth * 0.92) : 1100,
    height: typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.88 - 52) : 680,
  }));
  const [modalZoom, setModalZoom] = useState<number>(1.0);
  const [modalPan, setModalPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const modalStageRef = useRef<HTMLDivElement | null>(null);
  const modalSvgHostRef = useRef<HTMLDivElement | null>(null);
  const modalViewRef = useRef<{ zoom: number; pan: { x: number; y: number } }>({
    zoom: 1.0,
    pan: { x: 0, y: 0 },
  });
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    startX: number;
    startY: number;
  } | null>(null);

  // Reset inline zoom when diagram source changes
  useEffect(() => {
    setZoom(1.0);
  }, [code]);

  // Measure available inline card inner width (padding excluded) via ResizeObserver
  const isBodyMounted = !error;
  useLayoutEffect(() => {
    if (!isBodyMounted) return;
    const el = bodyRef.current;
    if (!el) return;

    const measureInnerWidth = (): number => {
      const computed = window.getComputedStyle(el);
      const padX =
        (Number.parseFloat(computed.paddingLeft) || 0) +
        (Number.parseFloat(computed.paddingRight) || 0);
      const borderX =
        (Number.parseFloat(computed.borderLeftWidth) || 0) +
        (Number.parseFloat(computed.borderRightWidth) || 0);
      const rectInner = el.getBoundingClientRect().width - padX - borderX;
      const clientInner = el.clientWidth - padX;
      return Math.floor(Math.min(rectInner, clientInner));
    };

    const updateWidth = (rawW: number) => {
      const floored = Math.floor(rawW);
      if (floored > 0) {
        const next = Math.max(200, floored);
        setCardWidth((prev) => (prev !== next ? next : prev));
      }
    };

    updateWidth(measureInnerWidth());

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const contentW = entry.contentRect.width;
        const measuredW = measureInnerWidth();
        const effectiveW = measuredW > 0 ? Math.min(contentW, measuredW) : contentW;
        updateWidth(effectiveW);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isBodyMounted]);

  // Render Mermaid diagram (serialized to avoid global mermaid.initialize race across blocks)
  useEffect(() => {
    let cancelled = false;
    const trimmed = code.trim();
    if (!trimmed) {
      setDiagram(null);
      setError(null);
      return;
    }

    const renderTask = async () => {
      if (cancelled) return;
      try {
        const { default: mermaid } = await import('mermaid');
        if (cancelled) return;

        mermaid.initialize({
          startOnLoad: false,
          theme: 'base',
          darkMode: isDark,
          themeVariables: isDark ? DARK_THEME_VARIABLES : LIGHT_THEME_VARIABLES,
          securityLevel: 'loose',
          suppressErrorRendering: true,
          fontFamily: FONT_STACK,
          htmlLabels: true,
          flowchart: {
            useMaxWidth: false,
            htmlLabels: true,
            padding: 14,
            nodeSpacing: 34,
            rankSpacing: 46,
            curve: 'basis',
          },
          sequence: { useMaxWidth: false },
          class: { useMaxWidth: false },
          state: { useMaxWidth: false },
          er: { useMaxWidth: false },
        });

        const renderId = `mermaid-svg-${++mermaidRenderCounter}`;
        const { svg: renderedSvg } = await mermaid.render(renderId, trimmed);
        if (!cancelled) {
          setDiagram(parseAndNormalizeSvg(renderedSvg));
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Mermaid 图表语法解析失败');
          setDiagram(null);
        }
      }
    };

    mermaidRenderQueue = mermaidRenderQueue.then(renderTask, renderTask);

    return () => {
      cancelled = true;
    };
  }, [code, isDark]);

  // Compute crisp inline display dimensions
  const { inlineWidth, inlineHeight } = useMemo(() => {
    if (!diagram) return { inlineWidth: 0, inlineHeight: 0 };
    const { baseWidth, baseHeight } = computeInlineBaseSize(diagram.vbW, diagram.vbH, cardWidth);
    return {
      inlineWidth: Math.round(baseWidth * zoom),
      inlineHeight: Math.round(baseHeight * zoom),
    };
  }, [diagram, cardWidth, zoom]);

  // Apply explicit pixel width & height directly to inline <svg> so vector text stays razor-sharp
  useLayoutEffect(() => {
    if (!diagram || inlineWidth <= 0 || inlineHeight <= 0) return;
    applySvgPixelSize(inlineSvgHostRef.current, inlineWidth, inlineHeight);
  }, [diagram, inlineWidth, inlineHeight]);

  // Compute generous auto-fit base size for fullscreen lightbox (accounting for card padding & margin)
  const { modalWidth, modalHeight } = useMemo(() => {
    if (!diagram) return { modalWidth: 0, modalHeight: 0 };
    const padW = Math.max(300, modalStageSize.width - 96);
    const padH = Math.max(240, modalStageSize.height - 96);
    const rawFit = Math.min(padW / Math.max(1, diagram.vbW), padH / Math.max(1, diagram.vbH));
    const fitScale = clamp(rawFit, 0.35, 2.2);
    const fitBaseW = diagram.vbW * fitScale;
    const fitBaseH = diagram.vbH * fitScale;
    return {
      modalWidth: Math.round(fitBaseW * modalZoom),
      modalHeight: Math.round(fitBaseH * modalZoom),
    };
  }, [diagram, modalStageSize.width, modalStageSize.height, modalZoom]);

  // Apply explicit pixel width & height directly to modal <svg>
  useLayoutEffect(() => {
    if (!isFullscreen || !diagram || modalWidth <= 0 || modalHeight <= 0) return;
    applySvgPixelSize(modalSvgHostRef.current, modalWidth, modalHeight);
  }, [isFullscreen, diagram, modalWidth, modalHeight]);

  const resetModalView = useCallback(() => {
    const next = { zoom: 1.0, pan: { x: 0, y: 0 } };
    modalViewRef.current = next;
    setModalZoom(next.zoom);
    setModalPan(next.pan);
  }, []);

  const stepModalZoom = useCallback((delta: number) => {
    const prev = modalViewRef.current;
    const nextZoom = clamp(
      Math.round((prev.zoom + delta) * 100) / 100,
      MODAL_MIN_ZOOM,
      MODAL_MAX_ZOOM
    );
    const ratio = nextZoom / prev.zoom;
    const nextPan = { x: prev.pan.x * ratio, y: prev.pan.y * ratio };
    modalViewRef.current = { zoom: nextZoom, pan: nextPan };
    setModalZoom(nextZoom);
    setModalPan(nextPan);
  }, []);

  const openFullscreen = useCallback(() => {
    resetModalView();
    setIsFullscreen(true);
  }, [resetModalView]);

  const closeFullscreen = useCallback(() => {
    setIsFullscreen(false);
    setIsDragging(false);
    dragStartRef.current = null;
  }, []);

  // Measure fullscreen modal stage via ResizeObserver
  useEffect(() => {
    if (!isFullscreen) return;
    const stage = modalStageRef.current;
    if (!stage) return;

    const updateStage = (w: number, h: number) => {
      if (w > 0 && h > 0) {
        setModalStageSize((prev) =>
          Math.abs(prev.width - w) >= 2 || Math.abs(prev.height - h) >= 2
            ? { width: w, height: h }
            : prev
        );
      }
    };

    updateStage(stage.clientWidth, stage.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        updateStage(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [isFullscreen]);

  // Fullscreen keyboard shortcuts (ESC to close, +/- to zoom, 0 to fit) & scroll lock
  useEffect(() => {
    if (!isFullscreen) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFullscreen();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        stepModalZoom(MODAL_ZOOM_STEP);
      } else if (e.key === '-') {
        e.preventDefault();
        stepModalZoom(-MODAL_ZOOM_STEP);
      } else if (e.key === '0') {
        e.preventDefault();
        resetModalView();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFullscreen, closeFullscreen, stepModalZoom, resetModalView]);

  // Smooth non-passive wheel zoom toward mouse cursor inside fullscreen stage
  useEffect(() => {
    if (!isFullscreen) return;
    const stage = modalStageRef.current;
    if (!stage) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const prev = modalViewRef.current;
      const clampedDelta = clamp(e.deltaY, -120, 120);
      const factor = Math.exp(-clampedDelta * 0.0022);
      const nextZoom = clamp(prev.zoom * factor, MODAL_MIN_ZOOM, MODAL_MAX_ZOOM);
      if (Math.abs(nextZoom - prev.zoom) < 0.0005) return;

      const rect = stage.getBoundingClientRect();
      const mx = e.clientX - rect.left - rect.width / 2;
      const my = e.clientY - rect.top - rect.height / 2;
      const ratio = nextZoom / prev.zoom;
      const nextPan = {
        x: mx - (mx - prev.pan.x) * ratio,
        y: my - (my - prev.pan.y) * ratio,
      };

      modalViewRef.current = { zoom: nextZoom, pan: nextPan };
      setModalZoom(nextZoom);
      setModalPan(nextPan);
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [isFullscreen]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      startX: modalViewRef.current.pan.x,
      startY: modalViewRef.current.pan.y,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const nextPan = {
      x: dragStartRef.current.startX + (e.clientX - dragStartRef.current.clientX),
      y: dragStartRef.current.startY + (e.clientY - dragStartRef.current.clientY),
    };
    modalViewRef.current = { ...modalViewRef.current, pan: nextPan };
    setModalPan(nextPan);
  };

  const handleStagePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setIsDragging(false);
    dragStartRef.current = null;
  };

  const handleInlineMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleInlineDiagramClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // Do not open fullscreen when the user dragged or selected text inside diagram nodes
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) {
      return;
    }
    const down = pointerDownPosRef.current;
    if (down && (Math.abs(e.clientX - down.x) > 5 || Math.abs(e.clientY - down.y) > 5)) {
      return;
    }
    openFullscreen();
  };

  const stepInlineZoom = (delta: number) => {
    setZoom((prev) =>
      clamp(Math.round((prev + delta) * 100) / 100, INLINE_MIN_ZOOM, INLINE_MAX_ZOOM)
    );
  };

  if (error) {
    return (
      <div className="my-4 rounded-xl border border-[#EFECE4] border-l-[3px] border-l-[#D97706] bg-[#FFFDF7] p-4 text-sm dark:border-slate-800 dark:border-l-amber-500/80 dark:bg-amber-950/15">
        <div className="mb-2 flex items-center gap-2 font-medium text-[#1E293B] dark:text-slate-100">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[#D97706] dark:text-amber-400" />
          <span>Mermaid 渲染回退（可切换至源码编辑微调节点引号）</span>
        </div>
        <pre className="overflow-x-auto rounded-lg border border-[#E5EAF0] bg-white p-3 font-mono text-xs text-[#334155] dark:border-slate-800 dark:bg-[#0F172A] dark:text-slate-300">
          {code}
        </pre>
      </div>
    );
  }

  const inlineZoomPct = Math.round(zoom * 100);
  const modalZoomPct = Math.round(modalZoom * 100);

  return (
    <>
      <div className="not-prose my-5 overflow-hidden rounded-xl border border-[#E5EAF0] bg-white dark:border-slate-800 dark:bg-[#131C2E]">
        {/* Header Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-[#EDF1F5] bg-[#F8FAFC] px-3.5 py-2 text-xs text-[#64748B] dark:border-slate-800 dark:bg-[#0D1525] dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#334155] dark:text-slate-200">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-[#0284C7] dark:text-sky-400" />
            知识框架图 · Mermaid
          </span>

          {diagram && (
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => stepInlineZoom(-INLINE_ZOOM_STEP)}
                disabled={zoom <= INLINE_MIN_ZOOM}
                title="缩小图表 (最小 50%)"
                aria-label="缩小图表"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#64748B] transition hover:bg-[#EEF2F6] hover:text-[#0F172A] disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => setZoom(1.0)}
                title="点击重置缩放至 100%"
                aria-label="重置缩放"
                className="min-w-[44px] rounded-md px-1.5 py-0.5 text-center font-mono text-[11px] font-medium tabular-nums text-[#475569] transition hover:bg-[#EEF2F6] hover:text-[#0284C7] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-sky-400"
              >
                {inlineZoomPct}%
              </button>

              <button
                type="button"
                onClick={() => stepInlineZoom(INLINE_ZOOM_STEP)}
                disabled={zoom >= INLINE_MAX_ZOOM}
                title="放大图表 (最大 250%)"
                aria-label="放大图表"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#64748B] transition hover:bg-[#EEF2F6] hover:text-[#0F172A] disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>

              <span className="mx-1 h-3.5 w-px bg-[#E2E8F0] dark:bg-slate-700" />

              <button
                type="button"
                data-testid="mermaid-fullscreen-btn"
                onClick={openFullscreen}
                title="全屏查看（支持拖拽平移与滚轮缩放）"
                aria-label="全屏查看图表"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#475569] transition hover:bg-[#F0F9FF] hover:text-[#0284C7] dark:text-slate-300 dark:hover:bg-sky-950/50 dark:hover:text-sky-400"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span>全屏</span>
              </button>
            </div>
          )}
        </div>

        {/* Inline Diagram Body */}
        <div
          ref={bodyRef}
          className="group relative w-full overflow-x-auto bg-white px-3.5 py-4 dark:bg-[#131C2E]"
        >
          {diagram ? (
            <>
              <div
                ref={inlineSvgHostRef}
                onMouseDown={handleInlineMouseDown}
                onClick={handleInlineDiagramClick}
                title="点击全屏查看图表"
                style={{ width: inlineWidth, height: inlineHeight }}
                className="mermaid-svg-container mx-auto cursor-zoom-in"
                dangerouslySetInnerHTML={{ __html: diagram.inlineSvg }}
              />
              <span className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-white/90 px-2 py-0.5 text-[11px] font-medium text-[#64748B] opacity-0 shadow-sm backdrop-blur-sm transition group-hover:opacity-100 dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-300">
                <Maximize2 className="h-3 w-3 text-[#0284C7] dark:text-sky-400" />
                点击放大
              </span>
            </>
          ) : (
            <div className="py-8 text-center text-xs text-[#94A3B8]">正在渲染 Mermaid 图表...</div>
          )}
        </div>
      </div>

      {/* Fullscreen Pan & Zoom Lightbox Modal */}
      {isFullscreen &&
        diagram &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-testid="mermaid-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label="Mermaid 知识框架图全屏预览"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
            onClick={closeFullscreen}
          >
            <div
              className="relative flex h-[88vh] w-[92vw] flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl dark:border-slate-800 dark:bg-[#131C2E]"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Lightbox Top Bar */}
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#EDF1F5] bg-[#F8FAFC] px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-[#0D1525]">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F172A] dark:text-slate-100">
                    <GitBranch className="h-4 w-4 text-[#0284C7] dark:text-sky-400" />
                    知识框架图 · Mermaid
                  </span>
                  <span className="hidden text-[11px] text-[#94A3B8] sm:inline dark:text-slate-500">
                    拖拽平移 · 滚轮缩放 · ESC 退出
                  </span>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => stepModalZoom(-MODAL_ZOOM_STEP)}
                    disabled={modalZoom <= MODAL_MIN_ZOOM}
                    title="缩小 (-)"
                    aria-label="全屏缩小图表"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#64748B] transition hover:bg-[#EEF2F6] hover:text-[#0F172A] disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={resetModalView}
                    title="点击重置至适应窗口 (0)"
                    aria-label="重置全屏缩放"
                    className="min-w-[48px] rounded-md px-1.5 py-1 text-center font-mono text-xs font-medium tabular-nums text-[#334155] transition hover:bg-[#EEF2F6] hover:text-[#0284C7] dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-sky-400"
                  >
                    {modalZoomPct}%
                  </button>

                  <button
                    type="button"
                    onClick={() => stepModalZoom(MODAL_ZOOM_STEP)}
                    disabled={modalZoom >= MODAL_MAX_ZOOM}
                    title="放大 (+)"
                    aria-label="全屏放大图表"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#64748B] transition hover:bg-[#EEF2F6] hover:text-[#0F172A] disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={resetModalView}
                    title="重置位置并适应窗口 (0)"
                    className="ml-1 inline-flex items-center gap-1 rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#475569] transition hover:border-[#BAE6FD] hover:bg-[#F0F9FF] hover:text-[#0284C7] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-sky-800 dark:hover:bg-sky-950/40 dark:hover:text-sky-400"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>适应窗口</span>
                  </button>

                  <span className="mx-1.5 h-4 w-px bg-[#E2E8F0] dark:bg-slate-700" />

                  <button
                    type="button"
                    onClick={closeFullscreen}
                    title="关闭全屏 (ESC)"
                    aria-label="关闭全屏预览"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#64748B] transition hover:bg-[#EEF2F6] hover:text-[#0F172A] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Interactive Pan & Zoom Stage */}
              <div
                ref={modalStageRef}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerEnd}
                onPointerCancel={handleStagePointerEnd}
                className={`relative flex flex-1 select-none items-center justify-center overflow-hidden bg-[#F7F9FB] dark:bg-[#0F172A] ${
                  isDragging ? 'cursor-grabbing' : 'cursor-grab'
                }`}
              >
                <div
                  style={{
                    transform: `translate3d(${modalPan.x}px, ${modalPan.y}px, 0)`,
                  }}
                  className="rounded-xl border border-[#E5EAF0]/80 bg-white p-5 shadow-sm will-change-transform dark:border-slate-800 dark:bg-[#131C2E]"
                >
                  <div
                    ref={modalSvgHostRef}
                    style={{ width: modalWidth, height: modalHeight }}
                    className="mermaid-svg-container"
                    dangerouslySetInnerHTML={{ __html: diagram.modalSvg }}
                  />
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
