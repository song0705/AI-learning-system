import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Check,
  Code2,
  Columns2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  History,
  Loader2,
  MoreHorizontal,
  PanelLeftOpen,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  Save,
  ScanText,
  Scissors,
  Sigma,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getPageImageUrl, getSupplementPageImageUrl } from '../api';
import type {
  BookSummary,
  ChapterContent,
  ChapterNoteStatus,
  NoteDocument,
  ObsidianStatus,
  SnapshotMeta,
  StandaloneNoteItem,
  SubjectDirectory,
} from '../types';
import {
  buildObsidianNotePath,
  isSingleNoteKind,
  normalizeSourceKind,
  normalizeSubject,
} from '../utils/taxonomy';
import { NoteOutline } from './NoteOutline';
import { ObsidianMarkdown } from './LazyMarkdown';

export type CanvasViewMode = 'preview' | 'edit' | 'compare' | 'source';

interface CanvasPaneProps {
  style?: React.CSSProperties;
  isHidden?: boolean;
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
  chatCollapsed?: boolean;
  onExpandChat?: () => void;
  subjectLoadFailed: boolean;
  selectedSubject: string | null;
  activeSubjectDir: SubjectDirectory | null;
  activeStandaloneNote: StandaloneNoteItem | null;
  book: BookSummary | null;
  chapter: ChapterNoteStatus | null;
  chapterDetail: ChapterContent | null;
  note: NoteDocument | null;
  snapshots: SnapshotMeta[];
  isLoadingSnapshots: boolean;
  rollingBackSnapshotId: string | null;
  obsidianStatus: ObsidianStatus | null;
  obsidianSubdir: string;
  draftContent: string;
  isDirty: boolean;
  isSaving: boolean;
  isRebuildingMoc: boolean;
  isSyncingObsidian: boolean;
  isOpeningObsidian: boolean;
  splittingSupplementKey?: string | null;
  justReloaded: boolean;
  isDark: boolean;
  noteJump: { fragment: string } | null;
  viewMode: CanvasViewMode;
  onChangeViewMode: (mode: CanvasViewMode) => void;
  onChangeDraft: (value: string) => void;
  onSave: () => Promise<void>;
  onRefreshSnapshots: () => Promise<void>;
  onRollbackSnapshot: (snapshotId: string) => Promise<void>;
  onRebuildMoc: () => Promise<void>;
  onSyncObsidian: () => Promise<void>;
  onOpenInObsidian: () => Promise<void>;
  onSplitSupplement?: (slug: string, supplementId: string) => Promise<boolean>;
  onAskSelectedText: (selectedText: string) => void;
  onWikilinkClick: (target: string) => void;
}

interface FloatingSelection {
  text: string;
  top: number;
  left: number;
}

interface ViewerPageItem {
  page: number;
  imageUrl: string | null;
  isScanned: boolean;
  hasFormulas: boolean;
  text: string;
  ocrText: string;
  ocrEngine: string;
}

function formatSnapshotReason(reason: string): string {
  const clean = (reason || '').trim();
  if (!clean || clean === 'auto') return '自动备份';
  if (clean === 'before_cli') return 'CLI 改写前';
  if (clean.startsWith('before_cli:')) {
    const agent = clean.slice('before_cli:'.length).trim();
    return agent ? `CLI 改写前 (${agent})` : 'CLI 改写前';
  }
  if (clean === 'before_merge') return '自动合并前';
  if (clean.startsWith('before_merge:')) {
    const source = clean.slice('before_merge:'.length).trim();
    return source ? `自动合并前 (${source})` : '自动合并前';
  }
  if (clean === 'before_canvas_apply') return '应用画布前';
  if (clean === 'before_rollback') return '回滚前备份';
  if (clean === 'before_save' || clean === 'manual_save' || clean === 'before_manual_save') {
    return '手动保存前';
  }
  return clean;
}

function formatSnapshotTime(iso: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(
    dt.getMinutes()
  )}:${pad(dt.getSeconds())}`;
}

function formatCharDelta(delta: number): string {
  if (delta > 0) return `+${delta.toLocaleString()} 字`;
  if (delta < 0) return `${delta.toLocaleString()} 字`;
  return '0 字';
}

const COMPARE_LEFT_RATIO_STORAGE_KEY = 'study.layout.compareLeftRatio';
const COMPARE_LEFT_DEFAULT_RATIO = 0.5;
const COMPARE_LEFT_MIN_RATIO = 0.25;
const COMPARE_LEFT_MAX_RATIO = 0.75;

const READING_POS_STORAGE_KEY = 'study.canvas.readingPos.v1';
const READING_POS_MAX_DOCS = 50;

interface StoredReadingPos {
  scrollTop: number;
  ratio: number;
  blockIndex: number;
  blockFrac: number;
  slideIdx?: number;
  updatedAt: number;
}

function readAllReadingPos(): Record<string, StoredReadingPos> {
  try {
    const raw = localStorage.getItem(READING_POS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredReadingPos>) : {};
  } catch {
    return {};
  }
}

function readStoredReadingPos(docKey: string): StoredReadingPos | null {
  if (!docKey) return null;
  const all = readAllReadingPos();
  const entry = all[docKey];
  if (!entry || typeof entry.scrollTop !== 'number') return null;
  return entry;
}

function writeStoredReadingPos(docKey: string, pos: StoredReadingPos): void {
  if (!docKey) return;
  try {
    const all = readAllReadingPos();
    all[docKey] = pos;
    const keys = Object.keys(all);
    if (keys.length > READING_POS_MAX_DOCS) {
      keys
        .sort((a, b) => (all[a]?.updatedAt ?? 0) - (all[b]?.updatedAt ?? 0))
        .slice(0, keys.length - READING_POS_MAX_DOCS)
        .forEach((k) => {
          delete all[k];
        });
    }
    localStorage.setItem(READING_POS_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore storage quota errors
  }
}

function clampCompareLeftRatio(raw: number): number {
  const normalized = raw > 1 && raw <= 100 ? raw / 100 : raw;
  const clamped = Math.min(
    COMPARE_LEFT_MAX_RATIO,
    Math.max(COMPARE_LEFT_MIN_RATIO, normalized)
  );
  return Math.round(clamped * 1000) / 1000;
}

function readStoredCompareLeftRatio(): number {
  try {
    const raw = localStorage.getItem(COMPARE_LEFT_RATIO_STORAGE_KEY);
    if (raw === null) return COMPARE_LEFT_DEFAULT_RATIO;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed)
      ? clampCompareLeftRatio(parsed)
      : COMPARE_LEFT_DEFAULT_RATIO;
  } catch {
    return COMPARE_LEFT_DEFAULT_RATIO;
  }
}

export const CanvasPane: React.FC<CanvasPaneProps> = ({
  style,
  isHidden = false,
  sidebarCollapsed = false,
  onExpandSidebar,
  chatCollapsed = false,
  onExpandChat,
  subjectLoadFailed,
  selectedSubject,
  activeSubjectDir,
  activeStandaloneNote,
  book,
  chapter,
  chapterDetail,
  note,
  snapshots,
  isLoadingSnapshots,
  rollingBackSnapshotId,
  obsidianStatus,
  obsidianSubdir,
  draftContent,
  isDirty,
  isSaving,
  isRebuildingMoc,
  isSyncingObsidian,
  isOpeningObsidian,
  splittingSupplementKey = null,
  justReloaded,
  isDark,
  noteJump,
  viewMode,
  onChangeViewMode,
  onChangeDraft,
  onSave,
  onRefreshSnapshots,
  onRollbackSnapshot,
  onRebuildMoc,
  onSyncObsidian,
  onOpenInObsidian,
  onSplitSupplement,
  onAskSelectedText,
  onWikilinkClick,
}) => {
  const [copiedMd, setCopiedMd] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [activeSourceId, setActiveSourceId] = useState<string>('main');
  const [compareLayout, setCompareLayout] = useState<'split' | 'source_only'>('split');
  const [compareLeftRatio, setCompareLeftRatio] = useState<number>(() =>
    readStoredCompareLeftRatio()
  );
  const [isDraggingCompareSplit, setIsDraggingCompareSplit] = useState(false);
  const [visiblePageIdx, setVisiblePageIdx] = useState(0);
  const [pageInputValue, setPageInputValue] = useState('1');
  const [isEditingPageInput, setIsEditingPageInput] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [expandedRawTextCards, setExpandedRawTextCards] = useState<Record<string, boolean>>({});
  const [floatingSel, setFloatingSel] = useState<FloatingSelection | null>(null);
  const selectingInPreviewRef = useRef(false);
  const lastPreviewSelectionRef = useRef<{ text: string; range: Range; ts: number } | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const previewWrapRef = useRef<HTMLDivElement | null>(null);
  const noteScrollAnchorRef = useRef<{
    scrollTop: number;
    ratio: number;
    blockIndex: number;
    blockFrac: number;
  } | null>(null);
  const restoringNoteScrollRef = useRef(false);
  const prevPreviewLayoutKeyRef = useRef<string>('');
  const restoredDocKeyRef = useRef<string>('');
  const savePosTimerRef = useRef<number | null>(null);
  const floatingSelBtnRef = useRef<HTMLButtonElement | null>(null);
  const compareBodyRef = useRef<HTMLDivElement | null>(null);
  const activeCompareResizeCleanupRef = useRef<(() => void) | null>(null);
  const slideStreamRef = useRef<HTMLDivElement | null>(null);
  const slideCardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const visiblePageIdxRef = useRef<number>(0);
  const programmaticScrollUntilRef = useRef<number>(0);
  const activeJumpTargetRef = useRef<{ idx: number; expiresAt: number } | null>(null);
  const historyPopoverRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  const supplements = useMemo(() => book?.supplements ?? [], [book?.supplements]);

  const activeSupplement = useMemo(() => {
    if (activeSourceId === 'main') return null;
    return supplements.find((s) => s.supplement_id === activeSourceId) ?? null;
  }, [activeSourceId, supplements]);

  // Build unified list of rendered PDF/slide pages (main file OR selected supplement)
  const pageList = useMemo<ViewerPageItem[]>(() => {
    if (!book) return [];

    if (activeSupplement) {
      if (activeSupplement.page_images.length > 0) {
        return activeSupplement.page_images.map((img, i) => {
          const pageNum = i + 1;
          return {
            page: pageNum,
            imageUrl: getSupplementPageImageUrl(
              book.slug,
              activeSupplement.supplement_id,
              img
            ),
            isScanned: activeSupplement.ocr_pages.includes(pageNum),
            hasFormulas: activeSupplement.formula_heavy_pages.includes(pageNum),
            text: '',
            ocrText: '',
            ocrEngine: 'none',
          };
        });
      }
      return [];
    }

    if (chapterDetail?.pages?.length) {
      const rendered = chapterDetail.pages
        .filter((p) => Boolean(p.page_image))
        .map((p) => ({
          page: p.page,
          imageUrl: p.page_image ? getPageImageUrl(book.slug, p.page_image) : null,
          isScanned: p.is_scanned,
          hasFormulas: p.has_formulas,
          text: p.text,
          ocrText: p.ocr_text,
          ocrEngine: p.ocr_engine,
        }));
      if (rendered.length > 0) return rendered;

      // Text-only slide/page fallback (e.g., native .pptx without LibreOffice page PNGs)
      return chapterDetail.pages.map((p) => ({
        page: p.page,
        imageUrl: null,
        isScanned: p.is_scanned,
        hasFormulas: p.has_formulas,
        text: p.text,
        ocrText: p.ocr_text,
        ocrEngine: p.ocr_engine,
      }));
    }
    if (chapter?.page_images?.length) {
      return chapter.page_images.map((img, i) => {
        const pageNum = chapter.start_page + i;
        return {
          page: pageNum,
          imageUrl: img ? getPageImageUrl(book.slug, img) : null,
          isScanned: chapter.scanned_pages.includes(pageNum),
          hasFormulas: chapter.formula_heavy_pages.includes(pageNum),
          text: '',
          ocrText: '',
          ocrEngine: 'none',
        };
      });
    }
    return [];
  }, [book, activeSupplement, chapterDetail, chapter]);

  const docStorageKey = useMemo(() => {
    const fname = note?.filename || activeStandaloneNote?.filename || '';
    if (book && chapter) {
      return `book:${book.slug}:${chapter.chapter_id}:${fname}`;
    }
    if (selectedSubject && fname) {
      return `subj:${selectedSubject}:${fname}`;
    }
    return '';
  }, [book, chapter, note?.filename, activeStandaloneNote?.filename, selectedSubject]);

  const docStorageKeyRef = useRef(docStorageKey);
  docStorageKeyRef.current = docStorageKey;

  const persistCurrentReadingPos = useCallback((immediate = false) => {
    const key = docStorageKeyRef.current;
    if (!key || restoringNoteScrollRef.current) return;
    const anchor = noteScrollAnchorRef.current;
    const slideIdx = visiblePageIdxRef.current;
    const payload: StoredReadingPos = {
      scrollTop: anchor?.scrollTop ?? 0,
      ratio: anchor?.ratio ?? 0,
      blockIndex: anchor?.blockIndex ?? 0,
      blockFrac: anchor?.blockFrac ?? 0,
      slideIdx,
      updatedAt: Date.now(),
    };
    if (savePosTimerRef.current !== null) {
      window.clearTimeout(savePosTimerRef.current);
      savePosTimerRef.current = null;
    }
    if (immediate) {
      writeStoredReadingPos(key, payload);
    } else {
      savePosTimerRef.current = window.setTimeout(() => {
        savePosTimerRef.current = null;
        writeStoredReadingPos(key, payload);
      }, 160);
    }
  }, []);

  useEffect(() => {
    setActiveSourceId('main');
    activeJumpTargetRef.current = null;
    programmaticScrollUntilRef.current = 0;
    setIsEditingPageInput(false);
    setZoom(100);
    setExpandedRawTextCards({});
    setFloatingSel(null);
    setPreservedHighlight(null);
    setHistoryOpen(false);
    setMoreMenuOpen(false);

    const saved = readStoredReadingPos(docStorageKey);
    const initialSlideIdx = saved?.slideIdx && saved.slideIdx > 0 ? saved.slideIdx : 0;
    visiblePageIdxRef.current = initialSlideIdx;
    setVisiblePageIdx(initialSlideIdx);

    if (saved && saved.scrollTop > 2) {
      noteScrollAnchorRef.current = {
        scrollTop: saved.scrollTop,
        ratio: saved.ratio,
        blockIndex: saved.blockIndex,
        blockFrac: saved.blockFrac,
      };
    } else {
      noteScrollAnchorRef.current = null;
      previewWrapRef.current?.scrollTo({ top: 0 });
    }
    if (initialSlideIdx === 0) {
      slideStreamRef.current?.scrollTo({ top: 0 });
    }
    editorRef.current?.scrollTo({ top: 0 });
  }, [book?.slug, chapter?.chapter_id, selectedSubject, note?.filename, docStorageKey]);

  const captureNoteScrollAnchor = useCallback(() => {
    if (restoringNoteScrollRef.current) return;
    const pane = previewWrapRef.current;
    if (!pane || pane.clientHeight === 0) return;
    const scrollTop = pane.scrollTop;
    if (scrollTop <= 2) {
      noteScrollAnchorRef.current = { scrollTop: 0, ratio: 0, blockIndex: 0, blockFrac: 0 };
      persistCurrentReadingPos(false);
      return;
    }
    const maxScroll = Math.max(1, pane.scrollHeight - pane.clientHeight);
    const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
    const paneRect = pane.getBoundingClientRect();
    const prose = pane.querySelector('.obsidian-prose');
    let blockIndex = -1;
    let blockFrac = 0;
    if (prose) {
      const children = prose.children;
      for (let i = 0; i < children.length; i += 1) {
        const rect = children[i].getBoundingClientRect();
        if (rect.bottom > paneRect.top + 4) {
          blockIndex = i;
          blockFrac =
            rect.height > 0
              ? Math.min(1, Math.max(0, (paneRect.top - rect.top) / rect.height))
              : 0;
          break;
        }
      }
    }
    noteScrollAnchorRef.current = { scrollTop, ratio, blockIndex, blockFrac };
    persistCurrentReadingPos(false);
  }, [persistCurrentReadingPos]);

  // Flush reading position immediately on browser refresh / tab close
  useEffect(() => {
    const flush = () => {
      captureNoteScrollAnchor();
      persistCurrentReadingPos(true);
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      if (savePosTimerRef.current !== null) {
        window.clearTimeout(savePosTimerRef.current);
        savePosTimerRef.current = null;
      }
    };
  }, [captureNoteScrollAnchor, persistCurrentReadingPos]);

  // Restore saved reading position on page refresh or reopening a document (tracks async Mermaid/image/KaTeX layout)
  useEffect(() => {
    if (!docStorageKey || !draftContent.trim()) return;
    if (noteJump) {
      restoredDocKeyRef.current = docStorageKey;
      return;
    }
    if (restoredDocKeyRef.current === docStorageKey) return;
    const saved = readStoredReadingPos(docStorageKey);
    restoredDocKeyRef.current = docStorageKey;
    if (!saved || saved.scrollTop <= 2) return;

    const pane = previewWrapRef.current;
    if (!pane) return;

    let cancelled = false;
    restoringNoteScrollRef.current = true;
    noteScrollAnchorRef.current = {
      scrollTop: saved.scrollTop,
      ratio: saved.ratio,
      blockIndex: saved.blockIndex,
      blockFrac: saved.blockFrac,
    };

    const applySaved = () => {
      if (cancelled) return;
      const el = previewWrapRef.current;
      if (!el || el.clientHeight === 0) return;
      const prose = el.querySelector('.obsidian-prose');
      const block =
        prose && saved.blockIndex >= 0
          ? (prose.children[saved.blockIndex] as HTMLElement | undefined)
          : undefined;
      if (block) {
        const paneRect = el.getBoundingClientRect();
        const blockRect = block.getBoundingClientRect();
        const targetTop =
          el.scrollTop + (blockRect.top - paneRect.top) + blockRect.height * saved.blockFrac;
        el.scrollTop = Math.max(0, Math.round(targetTop));
      } else {
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        el.scrollTop = Math.min(maxScroll, Math.round(saved.scrollTop));
      }
    };

    const stopRestoring = () => {
      if (cancelled) return;
      cancelled = true;
      restoringNoteScrollRef.current = false;
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      window.clearTimeout(deadlineTimer);
      pane.removeEventListener('wheel', stopRestoring);
      pane.removeEventListener('touchstart', stopRestoring);
      pane.removeEventListener('pointerdown', stopRestoring);
    };

    pane.addEventListener('wheel', stopRestoring, { passive: true });
    pane.addEventListener('touchstart', stopRestoring, { passive: true });
    pane.addEventListener('pointerdown', stopRestoring, { passive: true });

    let mutationObserver: MutationObserver | undefined;
    let resizeObserver: ResizeObserver | undefined;
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => applySaved());
      mutationObserver.observe(pane, { childList: true, subtree: true });
    }
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => applySaved());
      resizeObserver.observe(pane);
      const prose = pane.querySelector('.obsidian-prose');
      if (prose) resizeObserver.observe(prose);
    }

    applySaved();
    const rafId = requestAnimationFrame(applySaved);
    const deadlineTimer = window.setTimeout(stopRestoring, 1500);

    return () => {
      cancelAnimationFrame(rafId);
      stopRestoring();
    };
  }, [docStorageKey, draftContent, noteJump]);

  // Also persist slide page changes in 对照 / 原件 mode
  useEffect(() => {
    if (!docStorageKey) return;
    if (visiblePageIdx === 0 && !noteScrollAnchorRef.current) return;
    persistCurrentReadingPos(false);
  }, [visiblePageIdx, docStorageKey, persistCurrentReadingPos]);

  // Only follow explicit clicks, never re-scroll on edits or background refreshes.
  useEffect(() => {
    const pane = previewWrapRef.current;
    if (!pane || !noteJump) return;
    noteScrollAnchorRef.current = null;
    pane.scrollTop = 0;
    if (!noteJump.fragment) return;
    let cancelled = false;
    let observer: MutationObserver | undefined;
    void import('../utils/noteOutline').then(({ linkedHeading }) => {
      if (cancelled) return;
      const index = linkedHeading(draftContent, noteJump.fragment);
      if (index < 0) return;
      const jump = () => {
        const prose = pane.querySelector('.obsidian-prose');
        if (!prose) return;
        observer?.disconnect();
        const heading = prose.querySelectorAll(':scope > :is(h1,h2,h3,h4,h5,h6)')[index];
        if (heading) pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16;
      };
      observer = new MutationObserver(jump);
      observer.observe(pane, { childList: true, subtree: true });
      jump();
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [noteJump]);

  useEffect(() => {
    visiblePageIdxRef.current = 0;
    activeJumpTargetRef.current = null;
    programmaticScrollUntilRef.current = 0;
    setVisiblePageIdx(0);
    setIsEditingPageInput(false);
    setExpandedRawTextCards({});
    slideStreamRef.current?.scrollTo({ top: 0 });
  }, [activeSourceId]);

  useEffect(() => {
    if (!isEditingPageInput) {
      const displayNum =
        pageList.length > 0 ? Math.min(visiblePageIdx + 1, pageList.length) : 0;
      setPageInputValue(String(displayNum));
    }
  }, [visiblePageIdx, isEditingPageInput, pageList.length]);

  useEffect(() => {
    if (
      activeSourceId !== 'main' &&
      !supplements.some((s) => s.supplement_id === activeSourceId)
    ) {
      setActiveSourceId('main');
    }
  }, [activeSourceId, supplements]);

  // Close snapshot history popover on outside click or Escape
  useEffect(() => {
    if (!historyOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        historyPopoverRef.current &&
        !historyPopoverRef.current.contains(e.target as Node)
      ) {
        setHistoryOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHistoryOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [historyOpen]);

  // Close overflow ··· menu on outside click or Escape
  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [moreMenuOpen]);

  const hasActiveDocument = Boolean(book || selectedSubject);
  const activeFilename = book
    ? note?.filename || chapter?.note_filename || ''
    : selectedSubject
    ? note?.filename ||
      activeStandaloneNote?.filename ||
      activeSubjectDir?.moc_filename ||
      `00-${selectedSubject}-MOC.md`
    : '';

  const effectiveViewMode: CanvasViewMode =
    (viewMode === 'compare' || viewMode === 'source') && !book ? 'preview' : viewMode;

  // Global Cmd/Ctrl+S shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (!hasActiveDocument || !activeFilename || effectiveViewMode === 'source') return;
        e.preventDefault();
        void onSave();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasActiveDocument, activeFilename, effectiveViewMode, onSave]);

  const handleCopyMarkdown = async () => {
    if (!draftContent) return;
    try {
      await navigator.clipboard.writeText(draftContent);
    } catch {
      const el = document.createElement('textarea');
      el.value = draftContent;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopiedMd(true);
    setTimeout(() => setCopiedMd(false), 1800);
  };

  const setPreservedHighlight = useCallback((range: Range | null) => {
    try {
      const highlights = (typeof CSS !== 'undefined'
        ? (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
        : undefined);
      const HighlightCtor = (typeof window !== 'undefined'
        ? (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
        : undefined);
      if (!highlights) return;
      if (!range || !HighlightCtor) {
        highlights.delete('study-selection');
        return;
      }
      highlights.set('study-selection', new HighlightCtor(range));
    } catch {
      // Ignore unsupported Custom Highlight API or detached ranges
    }
  }, []);

  const clearFloatingSelection = useCallback(() => {
    setFloatingSel((prev) => (prev ? null : prev));
    setPreservedHighlight(null);
  }, [setPreservedHighlight]);

  const commitFloatingSelection = useCallback(
    (text: string, range: Range, container: HTMLElement) => {
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        clearFloatingSelection();
        return;
      }
      const cloned = range.cloneRange();
      setPreservedHighlight(cloned);

      // Position below the selection by default so browser extensions (which pop up above) don't collide
      const paneRect = container.getBoundingClientRect();
      const belowTop = rect.bottom + 8;
      const fitsBelow = belowTop + 36 <= Math.min(window.innerHeight - 10, paneRect.bottom - 6);
      const top = fitsBelow ? belowTop : Math.max(12, rect.top - 40);
      const maxLeft = Math.max(12, window.innerWidth - 156);
      const left = Math.min(Math.max(12, rect.right - 110), maxLeft);
      setFloatingSel({ text, top, left });
    },
    [clearFloatingSelection, setPreservedHighlight]
  );

  const handlePreviewMouseUp = useCallback(() => {
    const startedHere = selectingInPreviewRef.current;
    selectingInPreviewRef.current = false;
    const container = previewWrapRef.current;
    if (!container) return;

    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      const text = selection.toString().trim();
      const range = selection.getRangeAt(0);
      if (text.length >= 2 && container.contains(range.commonAncestorContainer)) {
        lastPreviewSelectionRef.current = null;
        commitFloatingSelection(text, range, container);
        return;
      }
    }

    // Fallback: if a browser extension cleared window.getSelection() synchronously on mouseup,
    // recover the range cached by selectionchange right before mouseup and keep it highlighted.
    const cached = lastPreviewSelectionRef.current;
    lastPreviewSelectionRef.current = null;
    if (
      startedHere &&
      cached &&
      Date.now() - cached.ts < 800 &&
      cached.text.length >= 2 &&
      container.contains(cached.range.commonAncestorContainer)
    ) {
      commitFloatingSelection(cached.text, cached.range, container);
      return;
    }

    clearFloatingSelection();
  }, [clearFloatingSelection, commitFloatingSelection]);

  // Cache live preview selection during drag & handle mouseup even if pointer leaves previewWrapRef
  useEffect(() => {
    const handleSelectionChange = () => {
      if (!selectingInPreviewRef.current) return;
      const container = previewWrapRef.current;
      if (!container) return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        return;
      }
      const text = selection.toString().trim();
      if (text.length < 2) return;
      const range = selection.getRangeAt(0);
      if (!container.contains(range.commonAncestorContainer)) return;
      try {
        lastPreviewSelectionRef.current = {
          text,
          range: range.cloneRange(),
          ts: Date.now(),
        };
      } catch {
        // ignore
      }
    };

    const handleWindowMouseUp = () => {
      if (selectingInPreviewRef.current) {
        handlePreviewMouseUp();
      }
    };

    document.addEventListener('selectionchange', handleSelectionChange);
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [handlePreviewMouseUp]);

  // Clean up custom highlight on unmount
  useEffect(() => () => setPreservedHighlight(null), [setPreservedHighlight]);

  const sourceKind = normalizeSourceKind(book?.source_kind);
  const singleNote = isSingleNoteKind(sourceKind);
  const viewerIsSlides = activeSupplement
    ? normalizeSourceKind(activeSupplement.source_kind) === 'slides'
    : sourceKind === 'slides';

  const handleStartManualNote = () => {
    if (!book || !chapter) {
      onChangeViewMode('edit');
      return;
    }
    if (!draftContent.trim()) {
      const today = new Date().toISOString().slice(0, 10);
      const subjectVal = normalizeSubject(book.subject);
      const courseLine = `\ncourse: "${book.course?.trim() ?? ''}"`;
      const mocLink = singleNote ? `[[00-${subjectVal}-MOC]]` : '[[00-总览-MOC]]';
      const skeleton = `---
title: "${chapter.title}"
book: "${book.title}"
book_slug: "${book.slug}"
subject: "${subjectVal}"${courseLine}
template_profile: "${book.template_profile || 'stem_math'}"
source_kind: "${sourceKind}"
chapter_id: "${chapter.chapter_id}"
pages: "P${chapter.start_page}-P${chapter.end_page}"
mastery: 待复习
concepts:
  - 核心概念1
tags:
  - AI复习笔记/${subjectVal}
updated: ${today}
---

# ${chapter.title}

> [!abstract] 学习目标
> 学完本节，能独立解决什么具体问题？（返回 ${mocLink}）

## 1. 基本概念与适用条件

### 1.1 必要前提

用一个具体情境说明原有方法的局限，解释首次出现的术语和符号。

## 2. 核心原理与实例

### 2.1 典型例题

列出已知条件。每一步写明依据和结果，图中指出关键位置。

## 3. 适用边界与易错点

只改变例题中的一个条件，说明原结论在哪一步失效。

## 4. 主动回忆自测题

> [!question]- 自测 1 · 概念辨析（填写两个容易混淆的概念与具体情境）
> 给出区分依据和常见误判。

> [!question]- 自测 2 · 独立推演（更换数据，给出完整题干）
> 写出关键步骤、依据和验算结果。

> [!question]- 自测 3 · 条件变式（改变一项前提）
> 指出结论是否变化、原因和对应知识点。

## 引用资料

- 《${book.title}》${chapter.title}

## 个人批注与错题补充
<!-- user-notes:start -->
<!-- 在此处记录你的个人理解与错题复盘，重复同步到 Obsidian 时会自动保留 -->
<!-- user-notes:end -->
`;
      onChangeDraft(skeleton);
    }
    onChangeViewMode('edit');
  };

  const hasAnyPageImage = useMemo(
    () => pageList.some((p) => Boolean(p.imageUrl)),
    [pageList]
  );

  const obsidianConnected = Boolean(obsidianStatus?.connected);
  const showObsidianButton = Boolean(
    obsidianConnected && hasActiveDocument && activeFilename
  );

  const resolvedSubdir = obsidianStatus?.configured_subdir || obsidianSubdir;
  const exactObsidianPath = useMemo(() => {
    if (book && activeFilename) {
      return buildObsidianNotePath(resolvedSubdir, book, activeFilename);
    }
    if (selectedSubject && activeFilename) {
      const baseDir = (
        activeSubjectDir?.rel_dir || `${resolvedSubdir}/${selectedSubject}`
      )
        .trim()
        .replace(/^[/\\]+|[/\\]+$/g, '')
        .split('/')
        .filter(Boolean)
        .join(' / ');
      return `${baseDir} / ${activeFilename}`;
    }
    return '';
  }, [book, activeFilename, resolvedSubdir, selectedSubject, activeSubjectDir?.rel_dir]);

  useEffect(() => {
    if (effectiveViewMode !== 'preview' && !(effectiveViewMode === 'compare' && compareLayout === 'split')) {
      clearFloatingSelection();
    }
    if (effectiveViewMode === 'source') {
      setHistoryOpen(false);
      setMoreMenuOpen(false);
    }
    setIsEditingPageInput(false);
    if (effectiveViewMode === 'source' || effectiveViewMode === 'compare') {
      const savedPageIdx = visiblePageIdxRef.current;
      if (savedPageIdx > 0 && savedPageIdx < pageList.length) {
        requestAnimationFrame(() => {
          const streamEl = slideStreamRef.current;
          const cardEl = slideCardRefs.current[savedPageIdx];
          if (!streamEl || !cardEl) return;
          const now = Date.now();
          programmaticScrollUntilRef.current = now + 500;
          activeJumpTargetRef.current = { idx: savedPageIdx, expiresAt: now + 1200 };
          const streamRect = streamEl.getBoundingClientRect();
          const cardRect = cardEl.getBoundingClientRect();
          const targetTop = streamEl.scrollTop + (cardRect.top - streamRect.top) - 12;
          streamEl.scrollTo({ top: Math.max(0, targetTop), behavior: 'auto' });
        });
      }
    }
  }, [effectiveViewMode, compareLayout, pageList.length]);

  // Preserve reading position (exact block/paragraph anchor) when toggling 预览 ↔ 对照 ↔ 仅看原件 ↔ 源码 or restoring from maximized AI chat
  useLayoutEffect(() => {
    const previewVisible =
      !isHidden &&
      hasActiveDocument &&
      (effectiveViewMode === 'preview' ||
        (effectiveViewMode === 'compare' && compareLayout === 'split'));
    const layoutKey = `${effectiveViewMode}:${compareLayout}:${previewVisible ? '1' : '0'}`;
    const prevKey = prevPreviewLayoutKeyRef.current;
    prevPreviewLayoutKeyRef.current = layoutKey;

    if (!previewVisible || !prevKey || prevKey === layoutKey) return;
    const anchor = noteScrollAnchorRef.current;
    if (!anchor || anchor.scrollTop <= 2) return;

    const applyAnchor = () => {
      const pane = previewWrapRef.current;
      if (!pane || pane.clientHeight === 0) return;
      const prose = pane.querySelector('.obsidian-prose');
      const block =
        prose && anchor.blockIndex >= 0
          ? (prose.children[anchor.blockIndex] as HTMLElement | undefined)
          : undefined;
      if (block) {
        const paneRect = pane.getBoundingClientRect();
        const blockRect = block.getBoundingClientRect();
        const targetTop =
          pane.scrollTop + (blockRect.top - paneRect.top) + blockRect.height * anchor.blockFrac;
        pane.scrollTop = Math.max(0, Math.round(targetTop));
      } else {
        const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
        pane.scrollTop = Math.round(maxScroll * anchor.ratio);
      }
    };

    restoringNoteScrollRef.current = true;
    applyAnchor();
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      applyAnchor();
      raf2 = requestAnimationFrame(() => {
        restoringNoteScrollRef.current = false;
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      restoringNoteScrollRef.current = false;
    };
  }, [effectiveViewMode, compareLayout, hasActiveDocument, isHidden]);

  const syncVisiblePageFromLayout = useCallback(() => {
    const rootEl = slideStreamRef.current;
    if (!rootEl || pageList.length === 0) return;
    if (Date.now() < programmaticScrollUntilRef.current) return;

    let bestIdx = 0;
    if (rootEl.scrollTop > 8) {
      const rootRect = rootEl.getBoundingClientRect();
      if (rootRect.height <= 0) return;

      let bestOverlap = -1;
      bestIdx = -1;
      const count = Math.min(pageList.length, slideCardRefs.current.length);
      for (let i = 0; i < count; i += 1) {
        const cardEl = slideCardRefs.current[i];
        if (!cardEl) continue;
        const cardRect = cardEl.getBoundingClientRect();
        if (cardRect.bottom <= rootRect.top) continue;
        if (cardRect.top >= rootRect.bottom) {
          if (bestIdx >= 0) break;
          continue;
        }
        const overlap = Math.max(
          0,
          Math.min(cardRect.bottom, rootRect.bottom) -
            Math.max(cardRect.top, rootRect.top)
        );
        if (overlap > 0 && (bestIdx === -1 || overlap > bestOverlap + 1)) {
          bestOverlap = overlap;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) return;
    }

    if (visiblePageIdxRef.current !== bestIdx) {
      visiblePageIdxRef.current = bestIdx;
      setVisiblePageIdx(bestIdx);
    }
  }, [pageList.length]);

  // Track currently visible slide/page in the vertical continuous scroll stream
  useEffect(() => {
    if (
      (effectiveViewMode !== 'compare' && effectiveViewMode !== 'source') ||
      !book ||
      pageList.length === 0
    ) {
      return;
    }
    const rootEl = slideStreamRef.current;
    if (!rootEl) return;

    slideCardRefs.current.length = pageList.length;

    let rafId: number | null = null;
    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncVisiblePageFromLayout();
      });
    };

    syncVisiblePageFromLayout();

    rootEl.addEventListener('scroll', scheduleSync, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        scheduleSync();
      });
      resizeObserver.observe(rootEl);
      if (rootEl.firstElementChild) {
        resizeObserver.observe(rootEl.firstElementChild);
      }
    }

    return () => {
      rootEl.removeEventListener('scroll', scheduleSync);
      resizeObserver?.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [
    effectiveViewMode,
    book?.slug,
    activeSourceId,
    pageList,
    compareLayout,
    syncVisiblePageFromLayout,
  ]);

  const scrollToPageIndex = (targetIdx: number) => {
    if (pageList.length === 0) return;
    const clamped = Math.min(pageList.length - 1, Math.max(0, targetIdx));
    visiblePageIdxRef.current = clamped;
    setVisiblePageIdx(clamped);
    setIsEditingPageInput(false);
    setPageInputValue(String(clamped + 1));

    const streamEl = slideStreamRef.current;
    const cardEl = slideCardRefs.current[clamped];
    if (streamEl && cardEl) {
      const now = Date.now();
      programmaticScrollUntilRef.current = now + 650;
      activeJumpTargetRef.current = { idx: clamped, expiresAt: now + 900 };
      const streamRect = streamEl.getBoundingClientRect();
      const cardRect = cardEl.getBoundingClientRect();
      const targetTop = streamEl.scrollTop + (cardRect.top - streamRect.top) - 12;
      streamEl.scrollTo({
        top: Math.max(0, targetTop),
        behavior: 'smooth',
      });
    }
  };

  const handleSlideImageLoad = (loadedIdx: number) => {
    const target = activeJumpTargetRef.current;
    if (target) {
      if (Date.now() <= target.expiresAt) {
        if (loadedIdx < target.idx) {
          const streamEl = slideStreamRef.current;
          const cardEl = slideCardRefs.current[target.idx];
          if (streamEl && cardEl) {
            const streamRect = streamEl.getBoundingClientRect();
            const cardRect = cardEl.getBoundingClientRect();
            const targetTop = streamEl.scrollTop + (cardRect.top - streamRect.top) - 12;
            streamEl.scrollTo({ top: Math.max(0, targetTop), behavior: 'auto' });
          }
        }
        return;
      }
      activeJumpTargetRef.current = null;
    }
    syncVisiblePageFromLayout();
  };

  const handleJumpToPage = () => {
    if (pageList.length === 0) return;
    const parsed = Number.parseInt(pageInputValue.trim(), 10);
    if (Number.isNaN(parsed)) {
      setIsEditingPageInput(false);
      setPageInputValue(String(Math.min(visiblePageIdx + 1, pageList.length)));
      return;
    }
    let targetIdx = pageList.findIndex((p) => p.page === parsed);
    if (targetIdx < 0) {
      targetIdx = Math.min(pageList.length - 1, Math.max(0, parsed - 1));
    }
    scrollToPageIndex(targetIdx);
  };

  const toggleCardRawText = (cardKey: string) => {
    setExpandedRawTextCards((prev) => ({
      ...prev,
      [cardKey]: !prev[cardKey],
    }));
  };

  // Dismiss fixed floating selection pill on preview scroll, window resize, in-app outside click, or Escape.
  // Ignores clicks on browser extension popups mounted outside #root so extensions never kill our selection/button.
  useEffect(() => {
    if (!floatingSel) return;
    const dismiss = () => clearFloatingSelection();
    const handleOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (floatingSelBtnRef.current?.contains(target)) return;
      const appRoot = document.getElementById('root');
      if (appRoot && !appRoot.contains(target)) {
        // Click landed on a browser extension overlay (e.g., Immersive Translate / dictionary) — keep selection!
        return;
      }
      clearFloatingSelection();
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clearFloatingSelection();
    };
    const handleCopy = (e: ClipboardEvent) => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      if (e.clipboardData && floatingSel.text) {
        e.clipboardData.setData('text/plain', floatingSel.text);
        e.preventDefault();
      }
    };
    const container = previewWrapRef.current;
    container?.addEventListener('scroll', dismiss, { passive: true });
    window.addEventListener('resize', dismiss);
    document.addEventListener('mousedown', handleOutsideMouseDown);
    window.addEventListener('keydown', handleEsc);
    document.addEventListener('copy', handleCopy);
    return () => {
      container?.removeEventListener('scroll', dismiss);
      window.removeEventListener('resize', dismiss);
      document.removeEventListener('mousedown', handleOutsideMouseDown);
      window.removeEventListener('keydown', handleEsc);
      document.removeEventListener('copy', handleCopy);
    };
  }, [floatingSel, clearFloatingSelection]);

  useEffect(() => {
    return () => {
      activeCompareResizeCleanupRef.current?.();
    };
  }, []);

  const persistCompareLeftRatio = (nextRatio: number) => {
    const clamped = clampCompareLeftRatio(nextRatio);
    setCompareLeftRatio(clamped);
    try {
      localStorage.setItem(COMPARE_LEFT_RATIO_STORAGE_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  };

  const handleCompareResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const bodyEl = compareBodyRef.current;
    if (!bodyEl) return;
    e.preventDefault();
    activeCompareResizeCleanupRef.current?.();

    const handleEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      handleEl.setPointerCapture(pointerId);
    } catch {
      // ignore synthetic events
    }

    let latestRatio = compareLeftRatio;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    document.body.dataset.resizing = 'true';
    setIsDraggingCompareSplit(true);

    const onMove = (ev: PointerEvent) => {
      const rect = bodyEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const raw = (ev.clientX - rect.left) / rect.width;
      const next = clampCompareLeftRatio(raw);
      latestRatio = next;
      setCompareLeftRatio(next);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      try {
        if (handleEl.hasPointerCapture(pointerId)) handleEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      delete document.body.dataset.resizing;
      setIsDraggingCompareSplit(false);
      activeCompareResizeCleanupRef.current = null;
      try {
        localStorage.setItem(COMPARE_LEFT_RATIO_STORAGE_KEY, String(latestRatio));
      } catch {
        // ignore storage errors
      }
    };

    activeCompareResizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const sourceDisplayTitle = book
    ? singleNote
      ? book.title
      : chapter
      ? `${book.title} · ${chapter.title}`
      : book.title
    : '';
  const hasExistingNote = Boolean(note?.exists && draftContent.trim());

  const renderSupplementSwitcher = () => {
    if (!book || supplements.length === 0) return null;
    return (
      <div className="flex shrink-0 items-center gap-1">
        <select
          aria-label="原页来源切换"
          value={activeSourceId}
          onChange={(e) => setActiveSourceId(e.target.value)}
          className="max-w-[132px] truncate rounded-md border border-line bg-paper px-2 py-0.5 text-[11px] font-medium text-ink-2 transition focus:border-accent focus:outline-none"
        >
          <option value="main">
            {sourceKind === 'slides' ? '主课件' : '主教材'}
          </option>
          {supplements.map((sup, idx) => (
            <option key={sup.supplement_id} value={sup.supplement_id}>
              补充 {idx + 1}: {sup.file_name || sup.title}
            </option>
          ))}
        </select>

        {activeSupplement && onSplitSupplement && (
          <button
            type="button"
            disabled={splittingSupplementKey !== null}
            onClick={() =>
              void onSplitSupplement(book.slug, activeSupplement.supplement_id)
            }
            title={`将「${activeSupplement.file_name || activeSupplement.title}」拆出为独立笔记`}
            className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md border border-line bg-panel px-1.5 py-0.5 text-[11px] font-medium text-ink-2 transition hover:border-line-strong hover:bg-selected hover:text-accent disabled:cursor-wait disabled:opacity-50"
          >
            {splittingSupplementKey ===
            `${book.slug}:${activeSupplement.supplement_id}` ? (
              <Loader2 className="h-3 w-3 animate-spin text-accent" />
            ) : (
              <Scissors className="h-3 w-3" />
            )}
            <span>拆出</span>
          </button>
        )}
      </div>
    );
  };

  const renderPageJumper = () =>
    pageList.length > 0 ? (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleJumpToPage();
        }}
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11.5px] text-ink-2"
      >
        <span>第</span>
        <input
          type="text"
          inputMode="numeric"
          value={pageInputValue}
          onChange={(e) => {
            setPageInputValue(e.target.value);
            setIsEditingPageInput(true);
          }}
          onFocus={(e) => {
            setIsEditingPageInput(true);
            e.currentTarget.select();
          }}
          onBlur={() => {
            setIsEditingPageInput(false);
            setPageInputValue(
              String(Math.min(visiblePageIdxRef.current + 1, pageList.length))
            );
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleJumpToPage();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              setIsEditingPageInput(false);
              setPageInputValue(
                String(Math.min(visiblePageIdxRef.current + 1, pageList.length))
              );
              e.currentTarget.blur();
            }
          }}
          aria-label="跳转页码"
          className="w-10 rounded-md border border-line bg-paper px-1 py-0.5 text-center text-[11.5px] font-medium tabular-nums text-ink transition focus:border-accent focus:bg-panel focus:outline-none focus:ring-2 focus:ring-accent/15"
        />
        <span className="tabular-nums text-ink-2">
          / {pageList.length} 页
        </span>
      </form>
    ) : (
      <span className="truncate text-[11.5px] text-ink-3">
        暂无原页
      </span>
    );

  const renderZoomControls = () =>
    hasAnyPageImage ? (
      <div className="inline-flex items-center rounded-md border border-line bg-paper p-0.5">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(60, z - 15))}
          title="缩小"
          aria-label="缩小原件"
          className="rounded p-0.5 text-ink-2 transition hover:bg-panel hover:text-ink"
        >
          <ZoomOut className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={() => setZoom(100)}
          title="重置缩放为 100%"
          className="min-w-[36px] rounded px-1 py-0.5 text-[11px] font-medium tabular-nums text-ink-2 transition hover:bg-panel"
        >
          {zoom}%
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(200, z + 15))}
          title="放大"
          aria-label="放大原件"
          className="rounded p-0.5 text-ink-2 transition hover:bg-panel hover:text-ink"
        >
          <ZoomIn className="h-3 w-3" />
        </button>
      </div>
    ) : null;

  const renderSlideStream = (isSplit: boolean) =>
    pageList.length > 0 ? (
      <div
        className={`flex flex-col ${isSplit ? 'gap-3 p-3' : 'gap-4 p-4'} ${
          zoom > 100 ? 'items-start' : 'items-center'
        }`}
      >
        {pageList.map((p, idx) => {
          const cardKey = `${activeSourceId}-${p.page}-${idx}`;
          const isRawTextOpen = Boolean(expandedRawTextCards[cardKey]);
          const hasExtractedText = Boolean(p.text || p.ocrText);

          return (
            <div
              key={cardKey}
              ref={(el) => {
                slideCardRefs.current[idx] = el;
              }}
              data-slide-index={idx}
              data-page-number={p.page}
              style={{
                width: `${zoom}%`,
                maxWidth: zoom <= 100 ? (isSplit ? '100%' : '960px') : 'none',
              }}
              className="shrink-0 overflow-hidden rounded-md border border-line bg-panel"
            >
              {/* Quiet Card Mini Header */}
              <div className="flex items-center justify-between gap-2 border-b border-line bg-paper px-3 py-1.5 text-[11px]">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="font-semibold tabular-nums text-ink-2">
                    {viewerIsSlides ? `Slide ${p.page}` : `第 ${p.page} 页`}
                  </span>
                  {p.hasFormulas && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-ink-2">
                      <Sigma className="h-2.5 w-2.5" />
                      公式
                    </span>
                  )}
                  {p.isScanned && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-ink-2">
                      <ScanText className="h-2.5 w-2.5" />
                      OCR
                    </span>
                  )}
                </div>

                {p.imageUrl && hasExtractedText && (
                  <button
                    type="button"
                    onClick={() => toggleCardRawText(cardKey)}
                    aria-expanded={isRawTextOpen}
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium transition ${
                      isRawTextOpen
                        ? 'bg-selected text-accent'
                        : 'text-ink-2 hover:bg-line/60 hover:text-ink'
                    }`}
                  >
                    {isRawTextOpen ? '收起文本' : '提取文本'}
                  </button>
                )}
              </div>

              {/* Slide/Page Image or Text-Only Fallback */}
              {p.imageUrl ? (
                <>
                  <img
                    src={p.imageUrl}
                    alt={
                      activeSupplement
                        ? `${activeSupplement.file_name} 第 ${p.page} 页`
                        : viewerIsSlides
                        ? `Slide ${p.page}`
                        : `原页第 ${p.page} 页`
                    }
                    loading="lazy"
                    decoding="async"
                    onLoad={() => handleSlideImageLoad(idx)}
                    className="block h-auto min-h-[100px] w-full bg-panel object-contain"
                  />
                  {isRawTextOpen && hasExtractedText && (
                    <pre className="max-h-52 overflow-auto whitespace-pre-wrap border-t border-line bg-paper px-3.5 py-2.5 font-mono text-[11.5px] leading-relaxed text-ink-2">
                      {[
                        p.text,
                        p.ocrText
                          ? `\n--- [离线 OCR (${p.ocrEngine})] ---\n${p.ocrText}`
                          : '',
                      ]
                        .filter(Boolean)
                        .join('\n')}
                    </pre>
                  )}
                </>
              ) : /\.(md|markdown|docx|ipynb|html?|csv|tex|rst)$/i.test(
                  activeSupplement?.file_name || book?.file_name || ''
                ) ? (
                <div className="px-4 py-3 text-[13px]">
                  <ObsidianMarkdown
                    markdown={
                      [
                        p.text,
                        p.ocrText
                          ? `\n\n---\n\n${p.ocrText}`
                          : '',
                      ]
                        .filter(Boolean)
                        .join('\n') || '（本节暂无提取文本）'
                    }
                    bookSlug={book?.slug}
                    isDark={isDark}
                    showFrontmatter={false}
                    compact
                  />
                </div>
              ) : (
                <pre className="whitespace-pre-wrap px-3.5 py-3 font-sans text-xs leading-relaxed text-ink-2">
                  {[
                    p.text,
                    p.ocrText
                      ? `\n--- [离线 OCR (${p.ocrEngine})] ---\n${p.ocrText}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join('\n') || '（本页暂无提取文本）'}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    ) : (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-ink-2">
        <BookOpen className="mb-2 h-7 w-7 opacity-40" />
        <p className="font-medium">
          {activeSupplement
            ? `补充资料《${activeSupplement.file_name}》暂无整页渲染图`
            : '当前视图暂无原页内容'}
        </p>
      </div>
    );

  const renderEmptyNotePlaceholder = () => (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center px-6 py-8 text-center">
      <FileText className="mb-3 h-7 w-7 text-ink-3" />
      <p className="text-sm font-medium text-ink-2">
        尚未生成笔记
      </p>
      {exactObsidianPath && (
        <p
          title={exactObsidianPath}
          className="mt-1.5 max-w-full truncate font-mono text-[11px] text-ink-3"
        >
          {exactObsidianPath}
        </p>
      )}
      <p className="mt-3 text-xs text-ink-2">
        {chatCollapsed && onExpandChat ? (
          <button
            type="button"
            onClick={onExpandChat}
            className="font-medium text-accent underline-offset-4 transition hover:text-accent hover:underline"
          >
            展开 AI 对话栏让 AI 生成
          </button>
        ) : (
          '在右侧对话中让 AI 生成'
        )}
        ，或{' '}
        <button
          type="button"
          onClick={handleStartManualNote}
          className="font-medium text-accent underline-offset-4 transition hover:text-accent hover:underline"
        >
          手动编写
        </button>
      </p>
    </div>
  );

  return (
    <section
      style={style}
      className={`flex h-full min-w-[360px] flex-1 flex-col overflow-clip bg-panel${
        chatCollapsed ? '' : 'border-r border-line'
      }`}
    >
      {/* Single 48px Minimalist Toolbar Row */}
      {effectiveViewMode === 'source' && book ? (
        <header className="relative flex h-12 min-w-0 shrink-0 items-center justify-between gap-2 border-b border-line bg-paper px-3">
          {/* Left: Optional Expand Sidebar + Source Icon & Title + Optional Supplement Switcher */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {sidebarCollapsed && onExpandSidebar && (
              <button
                type="button"
                onClick={onExpandSidebar}
                title="展开左侧学科目录栏"
                aria-label="展开侧边栏"
                className="shrink-0 rounded p-1.5 text-ink-2 transition hover:bg-line/60 hover:text-ink"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-accent" />
            <span
              title={sourceDisplayTitle}
              className="min-w-0 truncate text-[12.5px] font-semibold text-ink"
            >
              {sourceDisplayTitle}
            </span>
            {renderSupplementSwitcher()}
          </div>

          {/* Right: Page Jumper + Zoom Controls + Optional Open Note Button + Optional Expand Chat */}
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            {renderPageJumper()}
            {renderZoomControls()}
            {hasExistingNote && (
              <button
                type="button"
                data-testid="source-open-note-btn"
                onClick={() => {
              captureNoteScrollAnchor();
              onChangeViewMode('preview');
            }}
                title="查看已生成的对应复习笔记"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-line-strong bg-selected px-2 py-1 text-xs font-medium text-accent transition hover:bg-selected"
              >
                <FileText className="h-3.5 w-3.5 shrink-0" />
                <span>笔记</span>
              </button>
            )}
            {chatCollapsed && onExpandChat && (
              <button
                type="button"
                onClick={onExpandChat}
                data-testid="expand-chat-pane"
                title="展开 AI 对话栏 (Cmd/Ctrl + J)"
                aria-label="展开 AI 对话栏"
                className="rounded p-1.5 text-ink-2 transition hover:bg-line/60 hover:text-ink"
              >
                <PanelRightOpen className="h-4 w-4" />
              </button>
            )}
          </div>
        </header>
      ) : (
      <header className="note-toolbar relative z-30 flex h-12 min-w-0 shrink-0 items-center justify-between gap-1.5 border-b border-line bg-paper px-3">
        {/* Left: Optional Expand Sidebar Button (when collapsed) + Compact Segmented Control (预览 | 源码 | 对照) */}
        <div className="flex shrink-0 items-center gap-1.5">
          {sidebarCollapsed && onExpandSidebar && (
            <button
              type="button"
              onClick={onExpandSidebar}
              title="展开左侧学科目录栏 (Cmd/Ctrl + B)"
              aria-label="展开侧边栏"
              className="rounded p-1.5 text-ink-2 transition hover:bg-line/60 hover:text-ink"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
          <div className="inline-flex h-12 shrink-0 items-stretch gap-4 whitespace-nowrap text-xs">
          <button
            type="button"
            onClick={() => {
              captureNoteScrollAnchor();
              onChangeViewMode('preview');
            }}
            className={`-mb-px inline-flex items-center gap-1 whitespace-nowrap border-b-[1.5px] px-0.5 font-medium transition ${
              effectiveViewMode === 'preview'
                ? 'border-accent font-semibold text-ink'
                : 'border-transparent text-ink-3 hover:text-ink-2'
            }`}
          >
            <Eye className="h-3.5 w-3.5 shrink-0" />
            <span className="toolbar-label">预览</span>
          </button>
          <button
            type="button"
            onClick={() => {
              captureNoteScrollAnchor();
              onChangeViewMode('edit');
            }}
            className={`-mb-px inline-flex items-center gap-1 whitespace-nowrap border-b-[1.5px] px-0.5 font-medium transition ${
              effectiveViewMode === 'edit'
                ? 'border-accent font-semibold text-ink'
                : 'border-transparent text-ink-3 hover:text-ink-2'
            }`}
          >
            <Code2 className="h-3.5 w-3.5 shrink-0" />
            <span className="toolbar-label">源码</span>
          </button>
          {book && (
            <button
              type="button"
              onClick={() => {
                captureNoteScrollAnchor();
                onChangeViewMode('compare');
              }}
              className={`-mb-px inline-flex items-center gap-1 whitespace-nowrap border-b-[1.5px] px-0.5 font-medium transition ${
                effectiveViewMode === 'compare'
                  ? 'border-accent font-semibold text-ink'
                  : 'border-transparent text-ink-3 hover:text-ink-2'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5 shrink-0" />
              <span className="toolbar-label">对照</span>
            </button>
          )}
          </div>
        </div>

        {/* Right: Conditional Save (only when dirty) + History + Obsidian + Overflow ··· + Optional Expand Chat Button */}
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          {isDirty && hasActiveDocument && activeFilename && (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void onSave()}
              title="保存修改 (Cmd/Ctrl + S)"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded bg-solid px-2 py-1 text-xs font-medium text-solid-fg transition hover:bg-solid-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span className="toolbar-label">保存</span>
            </button>
          )}

          {hasActiveDocument && !(effectiveViewMode === 'compare' && compareLayout === 'source_only') && (
            <NoteOutline
              key={JSON.stringify([book?.slug, chapter?.chapter_id, selectedSubject, activeFilename, effectiveViewMode])}
              preview={previewWrapRef}
              editor={editorRef}
              markdown={draftContent}
            />
          )}

          {/* High-Frequency Icon 1: 历史 (Snapshot Rollback Popover) */}
          {book && (
            <div ref={historyPopoverRef}>
              <button
                type="button"
                disabled={!activeFilename}
                onClick={() => {
                  const next = !historyOpen;
                  setHistoryOpen(next);
                  setMoreMenuOpen(false);
                  if (next) {
                    void onRefreshSnapshots();
                  }
                }}
                title="查看历史快照与一键回滚"
                aria-label="历史快照"
                aria-expanded={historyOpen}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  historyOpen
                    ? 'bg-selected text-accent'
                    : 'text-ink-2 hover:bg-line/60 hover:text-ink'
                }`}
              >
                <History className="h-3.5 w-3.5 shrink-0" />
                <span className="toolbar-label">历史</span>
                {snapshots.length > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-ink-3">
                    {snapshots.length}
                  </span>
                )}
              </button>

              {historyOpen && (
                <div
                  role="dialog"
                  aria-label="笔记历史快照"
                  className="absolute right-3 top-full z-40 mt-1.5 w-[320px] max-w-[calc(100%-1.5rem)] overflow-hidden rounded-md border border-line bg-panel shadow-pop"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-line bg-paper px-3.5 py-2.5">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-ink">
                        历史快照
                      </div>
                      <div className="mt-0.5 truncate text-[10.5px] text-ink-2">
                        改写前自动备份，恢复时也会保留当前版本
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setHistoryOpen(false)}
                      aria-label="关闭历史快照"
                      className="rounded-md p-1 text-ink-3 transition hover:bg-muted hover:text-ink-2"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="max-h-[320px] overflow-y-auto">
                    {isLoadingSnapshots && snapshots.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-ink-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                        <span>正在加载历史快照…</span>
                      </div>
                    ) : snapshots.length === 0 ? (
                      <div className="px-4 py-8 text-center">
                        <History className="mx-auto mb-2 h-6 w-6 text-ink-3" />
                        <div className="text-xs font-medium text-ink-2">
                          暂无历史快照
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-ink-3">
                          CLI 改写、自动合并或手动保存更新笔记时将自动记录备份。
                        </p>
                      </div>
                    ) : (
                      <div className="divide-y divide-line">
                        {snapshots.map((snap) => {
                          const reasonLabel = formatSnapshotReason(snap.reason);
                          const isRestoring = rollingBackSnapshotId === snap.snapshot_id;
                          return (
                            <div
                              key={snap.snapshot_id}
                              className="flex items-start justify-between gap-2.5 px-3.5 py-2.5 transition hover:bg-paper"
                            >
                              <div className="min-w-0 flex-1">
                                <div
                                  title={reasonLabel}
                                  className="truncate text-xs font-medium text-ink"
                                >
                                  {reasonLabel}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-ink-2">
                                  <span className="tabular-nums">
                                    {formatSnapshotTime(snap.created_at)}
                                  </span>
                                  <span>·</span>
                                  <span className="tabular-nums">
                                    {snap.char_count.toLocaleString()} 字
                                  </span>
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                                      snap.delta_chars > 0
                                        ? 'bg-selected text-accent'
                                        : 'bg-muted text-ink-2'
                                    }`}
                                  >
                                    {formatCharDelta(snap.delta_chars)}
                                  </span>
                                </div>
                              </div>

                              <button
                                type="button"
                                disabled={rollingBackSnapshotId !== null}
                                onClick={async () => {
                                  await onRollbackSnapshot(snap.snapshot_id);
                                  setHistoryOpen(false);
                                }}
                                className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded border border-line-strong bg-selected px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-selected disabled:cursor-wait disabled:opacity-50"
                              >
                                {isRestoring ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <RotateCcw className="h-3 w-3" />
                                )}
                                <span>{isRestoring ? '恢复中' : '恢复'}</span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* High-Frequency Icon 2: Obsidian */}
          {showObsidianButton && (
            <button
              type="button"
              disabled={isOpeningObsidian}
              onClick={() => void onOpenInObsidian()}
              title={
                exactObsidianPath
                  ? `在 Obsidian 中打开：${exactObsidianPath}`
                  : '在 Obsidian 中打开'
              }
              aria-label="在 Obsidian 中打开"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-1.5 text-xs font-medium text-ink-2 transition hover:bg-line/60 hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isOpeningObsidian ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="toolbar-label">Obsidian</span>
            </button>
          )}

          {/* Overflow Menu ··· (复制 Markdown, 刷新 MOC / 同步 Obsidian) */}
          {hasActiveDocument && (
            <div ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen((v) => !v);
                  setHistoryOpen(false);
                }}
                title="更多操作"
                aria-label="更多操作"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                className={`rounded p-1.5 transition ${
                  moreMenuOpen
                    ? 'bg-selected text-accent'
                    : 'text-ink-2 hover:bg-line/60 hover:text-ink'
                }`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>

              {moreMenuOpen && (
                <div
                  role="menu"
                  aria-label="画布更多操作"
                  className="absolute right-3 top-full z-40 mt-1.5 w-52 max-w-[calc(100%-1.5rem)] overflow-hidden rounded-md border border-line bg-panel py-1 shadow-pop"
                >
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!draftContent}
                    onClick={() => {
                      void handleCopyMarkdown();
                      setMoreMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-ink-2 transition hover:bg-paper hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {copiedMd ? (
                      <Check className="h-3.5 w-3.5 text-accent" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-ink-2" />
                    )}
                    <span>{copiedMd ? '已复制 Markdown' : '复制 Markdown'}</span>
                  </button>

                  {book && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={isSyncingObsidian}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void onSyncObsidian();
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-ink-2 transition hover:bg-paper hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 text-ink-2  ${
                          isSyncingObsidian ? 'animate-spin text-accent' : ''
                        }`}
                      />
                      <span>刷新 MOC / 同步 Obsidian</span>
                    </button>
                  )}

                  {book && !singleNote && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={isRebuildingMoc}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void onRebuildMoc();
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-ink-2 transition hover:bg-paper hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 text-ink-2  ${
                          isRebuildingMoc ? 'animate-spin text-accent' : ''
                        }`}
                      />
                      <span>刷新单书 MOC</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {chatCollapsed && onExpandChat && (
            <button
              type="button"
              onClick={onExpandChat}
              data-testid="expand-chat-pane"
              title="展开 AI 对话栏 (Cmd/Ctrl + J)"
              aria-label="展开 AI 对话栏"
              className="rounded p-1.5 text-ink-2 transition hover:bg-line/60 hover:text-ink"
            >
              <PanelRightOpen className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>
      )}

      {/* Main Canvas Body */}
      {!hasActiveDocument ? (
        <div
          key="empty"
          className="flex flex-1 flex-col items-center justify-center p-8 text-center"
        >
          <BookOpen className="mb-3 h-7 w-7 text-ink-3" />
          <p className="text-sm font-medium text-ink-2">
            Obsidian 复习笔记画布
          </p>
          <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-ink-3">
            在左侧选择学科或课件即可实时预览与编辑笔记。
          </p>
        </div>
      ) : selectedSubject && !book && !note ? (
        <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-ink-2">
          {!subjectLoadFailed && <Loader2 className="h-4 w-4 animate-spin text-accent" />}
          {subjectLoadFailed
            ? '目录加载失败，点击学科重试或直接选择左侧笔记'
            : `正在读取「${selectedSubject}」目录…`}
        </div>
      ) : effectiveViewMode === 'source' && book ? (
        /* Direct Full-Width Source Reading Mode (Zero Split / Zero Empty Note Panel) */
        <div
          key="source"
          ref={slideStreamRef}
          data-testid="canvas-source-viewer"
          aria-label="原件竖向连续浏览区"
          className="min-h-0 min-w-0 flex-1 overflow-auto bg-paper"
        >
          {renderSlideStream(false)}
        </div>
      ) : effectiveViewMode === 'edit' ? (
        /* Source Editor Mode (Clean, Zero Extra Toolbar Stack) */
        <div
          key="edit"
          className="flex flex-1 flex-col overflow-hidden bg-panel"
        >
          {exactObsidianPath && (
            <div className="flex shrink-0 items-center justify-between gap-2 px-6 pt-3 pb-1 text-[11px] font-mono text-ink-3">
              <span title={exactObsidianPath} className="truncate">
                {exactObsidianPath}
              </span>
              {isDirty && (
                <span className="shrink-0 font-sans text-accent">
                  未保存 · ⌘S
                </span>
              )}
            </div>
          )}
          <textarea
            ref={editorRef}
            value={draftContent}
            onChange={(e) => onChangeDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                e.preventDefault();
                const target = e.currentTarget;
                const start = target.selectionStart;
                const end = target.selectionEnd;
                const next = draftContent.slice(0, start) + '  ' + draftContent.slice(end);
                onChangeDraft(next);
                requestAnimationFrame(() => {
                  target.selectionStart = target.selectionEnd = start + 2;
                });
              }
            }}
            spellCheck={false}
            placeholder="在此编写 Obsidian Markdown 复习笔记（支持 YAML Frontmatter、LaTeX 公式、Mermaid 与 Callout）..."
            className="flex-1 resize-none bg-transparent px-6 py-3 font-mono text-[13.5px] leading-7 text-ink focus:outline-none"
          />
        </div>
      ) : (
        /* Unified Preview + Compare Stage (keeps previewWrapRef & ObsidianMarkdown mounted across toggles) */
        <div key="note-preview-stage" className="flex min-h-0 flex-1 flex-col overflow-clip">
          {/* Compact 36px Control Bar (Only in Compare Mode) */}
          {effectiveViewMode === 'compare' && book && (
            <div className="flex h-9 min-w-0 shrink-0 items-center justify-between gap-2 border-b border-line bg-panel px-3 text-xs">
              {/* Left: Optional Supplement Source Switcher + Compact Page Jumper */}
              <div className="flex min-w-0 items-center gap-2">
                {renderSupplementSwitcher()}
                {renderPageJumper()}
              </div>

              {/* Right: Compact Zoom (- 100% +) + Layout Switch (左右对照 | 仅看原件) */}
              <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                {renderZoomControls()}

                <div
                  role="tablist"
                  aria-label="对照布局切换"
                  className="inline-flex items-center rounded-md bg-muted p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={compareLayout === 'split'}
                    onClick={() => {
                      captureNoteScrollAnchor();
                      setCompareLayout('split');
                    }}
                    className={`whitespace-nowrap rounded px-2 py-0.5 font-medium transition ${
                      compareLayout === 'split'
                        ? 'bg-panel text-accent'
                        : 'text-ink-2 hover:text-ink'
                    }`}
                  >
                    左右对照
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={compareLayout === 'source_only'}
                    onClick={() => {
                      captureNoteScrollAnchor();
                      setCompareLayout('source_only');
                    }}
                    className={`whitespace-nowrap rounded px-2 py-0.5 font-medium transition ${
                      compareLayout === 'source_only'
                        ? 'bg-panel text-accent'
                        : 'text-ink-2 hover:text-ink'
                    }`}
                  >
                    仅看原件
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Body: Optional Left Slide Stream + Persistent Right Note Preview Pane */}
          <div
            ref={compareBodyRef}
            className="flex min-h-0 flex-1 flex-row overflow-clip"
          >
            {effectiveViewMode === 'compare' && book && (
              <>
                {/* Left Pane: Vertical Continuous Slide/Page Stream */}
                <div
                  ref={slideStreamRef}
                  aria-label="原件竖向连续浏览区"
                  style={
                    compareLayout === 'split'
                      ? { flex: `${compareLeftRatio} 1 0%` }
                      : undefined
                  }
                  className={
                    compareLayout === 'source_only'
                      ? 'min-h-0 min-w-0 flex-1 overflow-auto bg-paper'
                      : 'min-h-0 min-w-0 overflow-auto bg-paper'
                  }
                >
                  {renderSlideStream(compareLayout === 'split')}
                </div>

                {/* Tactile 6px Left-Right Split Resize Handle */}
                {compareLayout === 'split' && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="调整原件与笔记左右宽度比例"
                    aria-valuenow={Math.round(compareLeftRatio * 100)}
                    aria-valuemin={Math.round(COMPARE_LEFT_MIN_RATIO * 100)}
                    aria-valuemax={Math.round(COMPARE_LEFT_MAX_RATIO * 100)}
                    tabIndex={0}
                    data-testid="resize-compare-horizontal"
                    title="拖动调整左右分栏宽度（双击恢复默认）"
                    onPointerDown={handleCompareResizePointerDown}
                    onDoubleClick={() => persistCompareLeftRatio(COMPARE_LEFT_DEFAULT_RATIO)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        persistCompareLeftRatio(compareLeftRatio - 0.04);
                      } else if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        persistCompareLeftRatio(compareLeftRatio + 0.04);
                      }
                    }}
                    className="group relative z-20 -mx-[3px] flex h-full w-[6px] shrink-0 cursor-col-resize select-none touch-none items-center justify-center focus:outline-none"
                  >
                    <span
                      className={`h-full transition-colors ${
                        isDraggingCompareSplit
                          ? 'w-[2px] bg-accent'
                          : 'w-px bg-line group-hover:w-[2px] group-hover:bg-accent group-focus-visible:w-[2px] group-focus-visible:bg-accent'
                      }`}
                    />
                    <span
                      className={`pointer-events-none absolute h-8 w-[3px] rounded-full transition-colors ${
                        isDraggingCompareSplit
                          ? 'bg-accent'
                          : 'bg-line-strong group-hover:bg-accent group-focus-visible:bg-accent'
                      }`}
                    />
                  </div>
                )}
              </>
            )}

            {/* Persistent Note Preview Pane (never unmounted when opening/closing 对照) */}
            <div
              ref={previewWrapRef}
              aria-label={effectiveViewMode === 'compare' ? '对照笔记预览区' : undefined}
              onScroll={captureNoteScrollAnchor}
              onMouseUp={handlePreviewMouseUp}
              onMouseDown={() => {
                selectingInPreviewRef.current = true;
                lastPreviewSelectionRef.current = null;
                clearFloatingSelection();
              }}
              style={
                effectiveViewMode === 'compare' && book && compareLayout === 'split'
                  ? { flex: `${1 - compareLeftRatio} 1 0%` }
                  : undefined
              }
              className={
                effectiveViewMode === 'compare' && book && compareLayout === 'source_only'
                  ? 'hidden'
                  : effectiveViewMode === 'compare' && book
                  ? 'note-pane-container relative min-h-0 min-w-0 overflow-x-hidden overflow-y-auto bg-panel px-4 py-4 [scrollbar-gutter:stable] lg:px-5'
                  : 'note-pane-container relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-7 py-5 [scrollbar-gutter:stable] lg:px-10'
              }
            >
              {draftContent.trim() ? (
                <div
                  className={`note-reading-col mx-auto ${
                    effectiveViewMode === 'compare' && book ? 'pb-12' : 'pb-16'
                  }`}
                >
                  {exactObsidianPath && (
                    <div className="mb-3 flex items-center gap-2 text-[11px] font-mono text-ink-3">
                      <span title={exactObsidianPath} className="truncate">
                        {exactObsidianPath}
                      </span>
                      {justReloaded && effectiveViewMode !== 'compare' && (
                        <span className="shrink-0 font-sans text-accent">
                          · 已热刷新
                        </span>
                      )}
                    </div>
                  )}
                  <ObsidianMarkdown
                    markdown={draftContent}
                    bookSlug={book?.slug}
                    isDark={isDark}
                    onWikilinkClick={onWikilinkClick}
                  />
                </div>
              ) : (
                renderEmptyNotePlaceholder()
              )}
            </div>
          </div>
        </div>
      )}

      {/* Floating Ask-AI Button on Text Selection (Portaled outside previewWrapRef so it never shifts scrollWidth/scrollHeight) */}
      {floatingSel &&
        typeof document !== 'undefined' &&
        createPortal(
          <button
            ref={floatingSelBtnRef}
            type="button"
            style={{ top: floatingSel.top, left: floatingSel.left }}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onMouseUp={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onAskSelectedText(floatingSel.text);
              clearFloatingSelection();
              window.getSelection()?.removeAllRanges();
            }}
            className="fixed z-40 inline-flex items-center gap-1.5 whitespace-nowrap rounded bg-solid px-3 py-1.5 text-xs font-medium text-solid-fg shadow-pop transition-colors hover:bg-solid-hover"
          >
            <span>追问选中内容</span>
          </button>,
          document.body
        )}
    </section>
  );
};
