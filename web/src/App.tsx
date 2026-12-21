import { findDocument } from './utils/documentLinks';
import { LOCATION_KEY, resolveLocation } from './utils/workspaceLocation';
import { isJobActive, mergeJobs } from './utils/jobProgress';
import { canFollowFileChange, canOpenImportedBook } from './utils/canvasUpdates';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelJob,
  cancelThreadChat,
  clearSubjectMemory,
  recallTurn,
  connectObsidian,
  createSourceFolder,
  createSubject,
  createSubjectFolder,
  createSubjectNote,
  createThread,
  deleteBook,
  deleteSourceFolder,
  deleteSubjectConcept,
  deleteSubjectFolder,
  deleteSubjectNote,
  deleteThread,
  fetchAvailableClis,
  fetchBooks,
  fetchChapterBundle,
  fetchConfig,
  fetchJobs,
  fetchNote,
  fetchNoteSnapshots,
  fetchObsidianStatus,
  fetchSubjectMemory,
  fetchSubjectNote,
  fetchSubjects,
  fetchTaxonomy,
  fetchThread,
  fetchThreads,
  linkBooksBatch,
  moveBookSourceFolder,
  moveSubjectNote,
  openNoteInObsidian,
  rebuildMoc,
  renameSourceFolder,
  renameSubjectFolder,
  resolveSubjectReviewItem,
  rollbackNoteSnapshot,
  saveNoteContent,
  saveSubjectNote,
  saveThreadAnswer,
  splitBookSupplement,
  streamThreadChat,
  syncBookToObsidian,
  updateBookTaxonomy,
  updateConfig,
  updateThreadMode,
  updateThreadPhase,
} from './api';
import { CanvasPane, type CanvasViewMode } from './components/CanvasPane';
import { ChatPane, getContextRefKey } from './components/ChatPane';
import { EditBookModal } from './components/EditBookModal';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { ToastStack } from './components/ToastStack';
import type {
  BookSummary,
  BookTaxonomyUpdatePayload,
  ChapterContent,
  ChatMessage,
  CliDriverInfo,
  CliMetaEvent,
  CliToolEvent,
  ConfigUpdatePayload,
  ExtraContextRef,
  FsChangeEvent,
  JobRecord,
  LiveCliTrace,
  NoteDocument,
  ObsidianConnectPayload,
  ObsidianStatus,
  OcrMode,
  ParsedLearnPlan,
  PersistedQuestionAnswer,
  PublicConfig,
  SnapshotMeta,
  StandaloneNoteItem,
  SubjectDirectory,
  SubjectLearnerMemory,
  TaxonomyConfig,
  TeachPhase,
  ThreadMeta,
  ThreadMode,
  ToastItem,
  UploadSourceKind,
} from './types';
import {
  formatCliWithModel,
  getPillCliLabel,
  getPillCliLabelById,
  lookupModelOptionLabel,
  resolveDriverModel,
} from './utils/cliModels';
import { formatPlanNodeFocusMessage } from './utils/learnHarness';
import {
  DEFAULT_TAXONOMY,
  compareNaturalChinese,
  formatObsidianSyncFeedback,
  formatSubjectDisplay,
  getTemplateLabel,
  mergeSubjectSuggestions,
  normalizeSubject,
} from './utils/taxonomy';
import {
  ACTIVE_THREAD_MAP_STORAGE_KEY,
  LEGACY_ACTIVE_THREAD_STORAGE_KEY,
  normalizeThreadSubject,
  pickThreadForSubject,
  readThreadMap,
  updateThreadMap,
} from './utils/threadScope';

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function resolvePreferredCli(
  clis: CliDriverInfo[],
  preferred?: string | null,
  llmConfigured?: boolean
): string {
  if (preferred && preferred !== 'auto') {
    if (preferred === 'manual') return 'manual';
    const exact = clis.find((c) => c.id === preferred);
    if (exact && (exact.installed || (exact.id === 'llm_api' && llmConfigured))) {
      return exact.id;
    }
  }
  const firstLocal = clis.find(
    (c) => c.installed && c.id !== 'manual' && c.id !== 'llm_api'
  );
  if (firstLocal) return firstLocal.id;
  const cloud = clis.find((c) => c.id === 'llm_api' && (c.installed || llmConfigured));
  if (cloud) return cloud.id;
  return 'manual';
}

function mergeToolEvent(list: CliToolEvent[], incoming: CliToolEvent): CliToolEvent[] {
  if (incoming.status === 'done') {
    let idx = list.findIndex(
      (item) =>
        item.status === 'running' &&
        item.tool === incoming.tool &&
        (!incoming.summary ||
          !item.summary ||
          item.summary === incoming.summary ||
          incoming.summary.startsWith(item.summary))
    );
    if (idx < 0) {
      idx = list.findIndex(
        (item) => item.status === 'running' && item.tool === incoming.tool
      );
    }
    if (idx >= 0) {
      const next = [...list];
      next[idx] = {
        ...next[idx],
        summary: incoming.summary || next[idx].summary,
        status: 'done',
      };
      return next;
    }
  }
  return [...list, incoming];
}

const SIDEBAR_WIDTH_STORAGE_KEY = 'study.layout.sidebarWidth';
const CANVAS_CHAT_RATIO_STORAGE_KEY = 'study.layout.canvasChatRatio';
const CHAT_COLLAPSED_STORAGE_KEY = 'study.layout.chatCollapsed';
const CHAT_MAXIMIZED_STORAGE_KEY = 'study.layout.chatMaximized';
const SIDEBAR_DEFAULT_WIDTH = 256;
const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 440;
const CHAT_MIN_WIDTH = 320;
const CANVAS_MIN_WIDTH = 380;
const CANVAS_CHAT_DEFAULT_RATIO = 0.56;
const CANVAS_CHAT_MIN_RATIO = 0.32;
const CANVAS_CHAT_MAX_RATIO = 0.72;

function clampSidebarWidth(
  raw: number,
  viewportWidth: number,
  chatCollapsed = false
): number {
  const reservedMainMin = chatCollapsed
    ? CANVAS_MIN_WIDTH
    : CHAT_MIN_WIDTH + CANVAS_MIN_WIDTH;
  const maxAllowed = Math.min(
    SIDEBAR_MAX_WIDTH,
    Math.max(SIDEBAR_MIN_WIDTH, viewportWidth - reservedMainMin)
  );
  return Math.round(Math.min(maxAllowed, Math.max(SIDEBAR_MIN_WIDTH, raw)));
}

function clampCanvasChatRatio(raw: number, mainWidth: number): number {
  let minR = CANVAS_CHAT_MIN_RATIO;
  let maxR = CANVAS_CHAT_MAX_RATIO;
  if (mainWidth > 0) {
    const minByPx = CANVAS_MIN_WIDTH / mainWidth;
    const maxByPx = (mainWidth - CHAT_MIN_WIDTH) / mainWidth;
    if (minByPx <= maxByPx) {
      minR = Math.max(CANVAS_CHAT_MIN_RATIO, minByPx);
      maxR = Math.min(CANVAS_CHAT_MAX_RATIO, maxByPx);
    } else {
      minR = 0.5;
      maxR = 0.56;
    }
  }
  const clamped = Math.min(maxR, Math.max(minR, raw));
  return Math.round(clamped * 1000) / 1000;
}

function readStoredNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function readStoredBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function readStoredString(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function sortThreadsDesc(list: ThreadMeta[]): ThreadMeta[] {
  return [...list].sort((a, b) => {
    const ta = a.updated_at || a.created_at || '';
    const tb = b.updated_at || b.created_at || '';
    return tb.localeCompare(ta);
  });
}

export default function App() {
  // Theme (default crisp light theme)
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ai-study-theme') === 'dark';
    } catch {
      return false;
    }
  });

  // Layout & Modals
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [chatCollapsed, setChatCollapsed] = useState<boolean>(() =>
    readStoredBoolean(CHAT_COLLAPSED_STORAGE_KEY, false)
  );
  const [chatMaximized, setChatMaximized] = useState<boolean>(() =>
    readStoredBoolean(CHAT_MAXIMIZED_STORAGE_KEY, false)
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(() =>
    readStoredNumber(SIDEBAR_WIDTH_STORAGE_KEY, SIDEBAR_DEFAULT_WIDTH)
  );
  const [canvasChatRatio, setCanvasChatRatio] = useState<number>(() =>
    readStoredNumber(CANVAS_CHAT_RATIO_STORAGE_KEY, CANVAS_CHAT_DEFAULT_RATIO)
  );
  const [draggingDivider, setDraggingDivider] = useState<'sidebar' | 'canvas-chat' | null>(
    null
  );
  const mainSplitRef = useRef<HTMLElement | null>(null);
  const activeResizeCleanupRef = useRef<(() => void) | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editingBookSlug, setEditingBookSlug] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Core data state
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [obsidianStatus, setObsidianStatus] = useState<ObsidianStatus | null>(null);
  const [clis, setClis] = useState<CliDriverInfo[]>([]);
  const [selectedCli, setSelectedCli] = useState<string>('manual');
  const selectedCliRef = useRef<string>('manual');
  const applySelectedCli = useCallback((id: string) => {
    selectedCliRef.current = id;
    setSelectedCli(id);
  }, []);
  const [cliModels, setCliModels] = useState<Record<string, string>>({});
  const [detectingClis, setDetectingClis] = useState(true);
  const detectingClisRef = useRef(true);
  const cliDiscoveryRef = useRef<Promise<Awaited<ReturnType<typeof fetchAvailableClis>> | null> | null>(null);
  const applyDetectingClis = useCallback((flag: boolean) => {
    detectingClisRef.current = flag;
    setDetectingClis(flag);
  }, []);
  const cliChoiceRevision = useRef(0);
  const [isRefreshingClis, setIsRefreshingClis] = useState(false);
  const [taxonomy, setTaxonomy] = useState<TaxonomyConfig>(DEFAULT_TAXONOMY);
  const [subjects, setSubjects] = useState<SubjectDirectory[]>([]);
  const [books, setBooks] = useState<BookSummary[]>([]);
  const [jobs, setJobs] = useState<JobRecord[]>([]);

  // Active workspace selection state
  const [noteJump, setNoteJump] = useState<{ fragment: string } | null>(null);
  const [subjectLoadFailed, setSubjectLoadFailed] = useState(false);
  const subjectRequest = useRef<AbortController | null>(null);
  const importNavigation = useRef(new Map<string, number>());
  const [selectedSubject, setSelectedSubject] = useState<string | null>(null);
  const [activeStandaloneNote, setActiveStandaloneNote] =
    useState<StandaloneNoteItem | null>(null);
  const [activeBookSlug, setActiveBookSlug] = useState<string | null>(null);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [chapterDetail, setChapterDetail] = useState<ChapterContent | null>(null);
  const [activeNote, setActiveNote] = useState<NoteDocument | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [isLoadingSnapshots, setIsLoadingSnapshots] = useState(false);
  const [rollingBackSnapshotId, setRollingBackSnapshotId] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [isDirty, setIsDirty] = useState(false);

  // Canvas & Independent Thread Chat state
  const [canvasViewMode, setCanvasViewMode] = useState<CanvasViewMode>('preview');
  const [threads, setThreads] = useState<ThreadMeta[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [isLoadingThread, setIsLoadingThread] = useState(false);
  const [attachActiveContext, setAttachActiveContext] = useState(false);
  const [extraRefs, setExtraRefs] = useState<ExtraContextRef[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [threadMode, setThreadMode] = useState<ThreadMode>('chat');
  const [threadTeachPhase, setThreadTeachPhase] = useState<TeachPhase>('probing');
  const [threadLearningPlan, setThreadLearningPlan] = useState<ParsedLearnPlan | null>(null);
  const [subjectMemory, setSubjectMemory] = useState<SubjectLearnerMemory | null>(null);
  const [threadQuestionAnswers, setThreadQuestionAnswers] = useState<
    Record<string, PersistedQuestionAnswer>
  >({});
  const [streamingText, setStreamingText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [liveTrace, setLiveTrace] = useState<LiveCliTrace | null>(null);
  const [selectedText, setSelectedText] = useState('');

  // Async action flags
  const [isCreatingSubject, setIsCreatingSubject] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgressLabel, setUploadProgressLabel] = useState('');
  const [uploadingNames, setUploadingNames] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [isRebuildingMoc, setIsRebuildingMoc] = useState(false);
  const [isSyncingObsidian, setIsSyncingObsidian] = useState(false);
  const [isConnectingObsidian, setIsConnectingObsidian] = useState(false);
  const [isOpeningObsidian, setIsOpeningObsidian] = useState(false);
  const [splittingSupplementKey, setSplittingSupplementKey] = useState<string | null>(
    null
  );

  // Live SSE state
  const [justReloaded, setJustReloaded] = useState(false);

  const activeThreadIdRef = useRef<string | null>(null);
  const activeThreadMapRef = useRef<Record<string, string>>(
    readThreadMap(readStoredString(ACTIVE_THREAD_MAP_STORAGE_KEY))
  );
  const threadsRef = useRef<ThreadMeta[]>([]);
  // Each SSE connection owns its transcript, including the interval before the first token.
  const runs = useRef(new Map<string, {
    controller: AbortController;
    messages: ChatMessage[];
    text: string;
    trace: LiveCliTrace | null;
  }>());
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const [recallingThread, setRecallingThread] = useState<string | null>(null);
  const [creatingDraft, setCreatingDraft] = useState(false);
  // The server only saves completed assistant messages. Keep failed turns retryable locally.
  const failedTurns = useRef(new Map<string, ChatMessage[]>());
  const threadLoadSeqRef = useRef(0);
  const docLoadSeqRef = useRef(0);
  // A write may finish after another document opened or the user kept typing.
  const draftRevision = useRef(0);
  const reloadFlashTimerRef = useRef<number | null>(null);
  const fsDebounceTimerRef = useRef<number | null>(null);
  const jobsRef = useRef<JobRecord[]>([]);
  const modelUpdateSeqRef = useRef(0);

  useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  useEffect(() => {
    threadsRef.current = threads;
  }, [threads]);

  // Latest active state ref for SSE handler & async callbacks
  const latestRef = useRef({
    selectedSubject,
    activeBookSlug,
    activeChapterId,
    activeStandaloneFilename: activeStandaloneNote?.filename ?? null,
    activeNoteFilename: activeNote?.filename ?? null,
    isDirty,
    subjects,
    books,
  });

  useEffect(() => {
    latestRef.current = {
      selectedSubject,
      activeBookSlug,
      activeChapterId,
      activeStandaloneFilename: activeStandaloneNote?.filename ?? null,
      activeNoteFilename: activeNote?.filename ?? null,
      isDirty,
      subjects,
      books,
    };
  }, [
    selectedSubject,
    activeBookSlug,
    activeChapterId,
    activeStandaloneNote?.filename,
    activeNote?.filename,
    isDirty,
    subjects,
    books,
  ]);

  useEffect(() => {
    if (!isDirty) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [isDirty]);

  // Sync dark class onto <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('ai-study-theme', isDark ? 'dark' : 'light');
    } catch {
      // ignore storage failure
    }
  }, [isDark]);

  // Sync reading typography preferences (font, size, width) onto <html>
  useEffect(() => {
    const applyBodyFont = (value: string | null | undefined) => {
      document.documentElement.dataset.bodyFont = value === 'serif' ? 'serif' : 'sans';
    };
    const applyProseSize = (value: string | null | undefined) => {
      document.documentElement.dataset.proseSize =
        value === 'sm' || value === 'lg' ? value : 'md';
    };
    const applyProseWidth = (value: string | null | undefined) => {
      document.documentElement.dataset.proseWidth =
        value === 'narrow' || value === 'wide' ? value : 'standard';
    };
    try {
      applyBodyFont(localStorage.getItem('study.ui.bodyFont.v2'));
      applyProseSize(localStorage.getItem('study.ui.proseSize'));
      applyProseWidth(localStorage.getItem('study.ui.proseWidth'));
    } catch {
      applyBodyFont('sans');
      applyProseSize('md');
      applyProseWidth('standard');
    }
    const onBodyFontChange = (event: Event) => {
      applyBodyFont((event as CustomEvent<string>).detail);
    };
    const onProseSizeChange = (event: Event) => {
      applyProseSize((event as CustomEvent<string>).detail);
    };
    const onProseWidthChange = (event: Event) => {
      applyProseWidth((event as CustomEvent<string>).detail);
    };
    window.addEventListener('study:body-font', onBodyFontChange);
    window.addEventListener('study:prose-size', onProseSizeChange);
    window.addEventListener('study:prose-width', onProseWidthChange);
    return () => {
      window.removeEventListener('study:body-font', onBodyFontChange);
      window.removeEventListener('study:prose-size', onProseSizeChange);
      window.removeEventListener('study:prose-width', onProseWidthChange);
    };
  }, []);

  const updateChatMaximized = useCallback((next: boolean) => {
    setChatMaximized(next);
    try {
      localStorage.setItem(CHAT_MAXIMIZED_STORAGE_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  }, []);

  const updateChatCollapsed = useCallback((next: boolean) => {
    setChatCollapsed(next);
    try {
      localStorage.setItem(CHAT_COLLAPSED_STORAGE_KEY, String(next));
    } catch {
      // ignore storage errors
    }
    if (next) {
      updateChatMaximized(false);
    }
  }, [updateChatMaximized]);

  // Global keyboard shortcuts: Cmd/Ctrl+K focus chat, Cmd/Ctrl+B toggle sidebar, Cmd/Ctrl+J toggle AI pane, Cmd/Ctrl+Shift+M toggle maximize AI pane
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();

      // Cmd/Ctrl+Shift+M toggles AI pane maximize (works even inside inputs)
      if (e.shiftKey && key === 'm') {
        e.preventDefault();
        setChatCollapsed(false);
        try {
          localStorage.setItem(CHAT_COLLAPSED_STORAGE_KEY, 'false');
        } catch {
          // ignore storage errors
        }
        setChatMaximized((prev) => {
          const next = !prev;
          try {
            localStorage.setItem(CHAT_MAXIMIZED_STORAGE_KEY, String(next));
          } catch {
            // ignore storage errors
          }
          return next;
        });
        return;
      }

      if (e.shiftKey) return;
      if (key !== 'k' && key !== 'b' && key !== 'j') return;

      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        Boolean(target?.isContentEditable);

      if (key === 'k') {
        e.preventDefault();
        updateChatCollapsed(false);
        window.requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent('study:focus-chat-input'));
        });
        return;
      }

      if (isEditable) return;

      if (key === 'b') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (key === 'j') {
        e.preventDefault();
        setChatCollapsed((prev) => {
          const next = !prev;
          try {
            localStorage.setItem(CHAT_COLLAPSED_STORAGE_KEY, String(next));
          } catch {
            // ignore storage errors
          }
          if (next) {
            setChatMaximized(false);
            try {
              localStorage.setItem(CHAT_MAXIMIZED_STORAGE_KEY, 'false');
            } catch {
              // ignore storage errors
            }
          }
          return next;
        });
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [updateChatCollapsed]);

  const pushToast = useCallback(
    (type: ToastItem['type'], title: string, description?: string) => {
      const id = makeId();
      setToasts((prev) => [...prev.slice(-3), { id, type, title, description }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleResetLayout = useCallback(() => {
    setSidebarOpen(true);
    setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    setCanvasChatRatio(CANVAS_CHAT_DEFAULT_RATIO);
    setChatCollapsed(false);
    setChatMaximized(false);
    try {
      localStorage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
      localStorage.removeItem(CANVAS_CHAT_RATIO_STORAGE_KEY);
      localStorage.removeItem(CHAT_COLLAPSED_STORAGE_KEY);
      localStorage.removeItem(CHAT_MAXIMIZED_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    pushToast('success', '已恢复默认布局', '侧边栏宽度与画布/对话分栏比例已重置');
  }, [pushToast]);

  const flashReloaded = useCallback(() => {
    setJustReloaded(true);
    if (reloadFlashTimerRef.current) {
      window.clearTimeout(reloadFlashTimerRef.current);
    }
    reloadFlashTimerRef.current = window.setTimeout(() => {
      setJustReloaded(false);
    }, 3200);
  }, []);

  const activeBook = useMemo(
    () => books.find((b) => b.slug === activeBookSlug) ?? null,
    [books, activeBookSlug]
  );

  const activeSubjectDir = useMemo(
    () =>
      selectedSubject
        ? subjects.find((s) => s.name === selectedSubject) ?? null
        : null,
    [subjects, selectedSubject]
  );

  const editingBook = useMemo(
    () => books.find((b) => b.slug === editingBookSlug) ?? null,
    [books, editingBookSlug]
  );

  const subjectSuggestions = useMemo(
    () =>
      mergeSubjectSuggestions(
        taxonomy.subjects,
        books,
        Array.from(
          new Set([
            ...(taxonomy.vault_subjects ?? []),
            ...subjects.map((s) => s.name),
          ])
        )
      ),
    [taxonomy.subjects, taxonomy.vault_subjects, books, subjects]
  );

  const activeChapter = useMemo(() => {
    if (!activeBook) return null;
    return (
      activeBook.chapters.find((c) => c.chapter_id === activeChapterId) ??
      null
    );
  }, [activeBook, activeChapterId]);

  const refreshBooks = useCallback(async (): Promise<BookSummary[]> => {
    const list = await fetchBooks();
    setBooks(list);
    return list;
  }, []);

  const refreshSubjects = useCallback(async (): Promise<SubjectDirectory[]> => {
    const list = await fetchSubjects();
    setSubjects(list);
    return list;
  }, []);

  const refreshTaxonomy = useCallback(async () => {
    try {
      const taxCfg = await fetchTaxonomy();
      setTaxonomy(taxCfg);
    } catch {
      // Non-fatal if taxonomy endpoint is transiently unavailable
    }
  }, []);

  const loadSnapshotsForNote = useCallback(
    async (slug: string | null, filename: string | null) => {
      if (!slug || !filename) {
        setSnapshots([]);
        return;
      }
      setIsLoadingSnapshots(true);
      try {
        const list = await fetchNoteSnapshots(slug, filename);
        const cur = latestRef.current;
        if (cur.activeBookSlug === slug && cur.activeNoteFilename === filename) {
          setSnapshots(list);
        }
      } catch {
        // Non-fatal if snapshot endpoint has no history yet
      } finally {
        setIsLoadingSnapshots(false);
      }
    },
    []
  );

  const upsertJobsList = useCallback((incoming: JobRecord[], atRequest?: JobRecord[]) => {
    const next = mergeJobs(jobsRef.current, incoming, atRequest);
    if (next === jobsRef.current) return;
    jobsRef.current = next;
    setJobs(next);
  }, []);

  const persistActiveThreadId = useCallback(
    (id: string | null, subjectOverride?: string | null) => {
      activeThreadIdRef.current = id;
      setActiveThreadId(id);
      const scopeSubject =
        subjectOverride !== undefined ? subjectOverride : latestRef.current.selectedSubject;
      const nextMap = updateThreadMap(activeThreadMapRef.current, scopeSubject, id);
      activeThreadMapRef.current = nextMap;
      try {
        localStorage.setItem(ACTIVE_THREAD_MAP_STORAGE_KEY, JSON.stringify(nextMap));
      } catch {
        // ignore storage errors
      }
    },
    []
  );

  const upsertThreadMeta = useCallback((incoming: ThreadMeta) => {
    const cleanMeta: ThreadMeta = {
      id: incoming.id,
      title: incoming.title || '新对话',
      subject: incoming.subject || '',
      mode: incoming.mode ?? 'chat',
      plan_summary: incoming.plan_summary ?? null,
      message_count: incoming.message_count ?? 0,
      last_cli: incoming.last_cli || '',
      last_model_label: incoming.last_model_label || '',
      created_at: incoming.created_at,
      updated_at: incoming.updated_at,
    };
    setThreads((prev) => {
      const filtered = prev.filter((t) => t.id !== cleanMeta.id);
      return sortThreadsDesc([cleanMeta, ...filtered]);
    });
  }, []);

  // A manual focus applies only to this document, never to the next one.
  useEffect(() => {
    setAttachActiveContext(false);
  }, [selectedSubject, activeBookSlug, activeChapterId, activeNote?.filename]);

  // Automatically load snapshots when active book/note changes
  useEffect(() => {
    setSnapshots([]);
    void loadSnapshotsForNote(activeBookSlug, activeNote?.filename ?? null);
  }, [activeBookSlug, activeNote?.filename, loadSnapshotsForNote]);

  // Sidebar file/chapter navigation ONLY switches the Center Canvas document —
  // it NEVER clears, replaces, aborts, or resets the active conversation in Right AI Panel.
  const loadChapter = useCallback(
    async (
      slug: string,
      chapterId: string,
      knownBooks?: BookSummary[],
      openAs?: 'note' | 'source',
      fragment?: string
    ) => {
      if (latestRef.current.isDirty && !window.confirm('切换笔记会丢弃未保存的修改，继续吗？')) return;
      const seq = ++docLoadSeqRef.current;
      try {
        setSelectedText('');

        const bundle = await fetchChapterBundle(slug, chapterId);
        if (docLoadSeqRef.current !== seq) return;
        const lookup = knownBooks ?? latestRef.current.books;
        const matchedBook = lookup.find((b) => b.slug === slug);
        if (matchedBook) {
          setSelectedSubject(normalizeSubject(matchedBook.subject));
        }
        setActiveStandaloneNote(null);
        setActiveBookSlug(slug);
        setActiveChapterId(chapterId);
        setChapterDetail(bundle.chapter);
        draftRevision.current++;
        setActiveNote(bundle.note);
        setDraftContent(bundle.note.content || '');
        setIsDirty(false);
        if (fragment !== undefined) {
          setNoteJump({ fragment });
          setCanvasViewMode('preview');
        } else if (openAs === 'source') {
          setCanvasViewMode('source');
        } else if (openAs === 'note') {
          setCanvasViewMode((prev) => (prev === 'source' ? 'preview' : prev));
        }
      } catch (err) {
        if (docLoadSeqRef.current !== seq) return;
        pushToast(
          'error',
          '加载章节失败',
          err instanceof Error ? err.message : '无法读取章节内容'
        );
      }
    },
    [pushToast]
  );

  const loadMoc = useCallback(
    async (slug: string) => {
      if (latestRef.current.isDirty && !window.confirm('切换笔记会丢弃未保存的修改，继续吗？')) return;
      const seq = ++docLoadSeqRef.current;
      try {
        setSelectedText('');

        let mocNote = await fetchNote(slug, '00-总览-MOC.md');
        if (docLoadSeqRef.current !== seq) return;
        if (!mocNote.exists) {
          mocNote = await rebuildMoc(slug);
          if (docLoadSeqRef.current !== seq) return;
        }
        const targetBook = latestRef.current.books.find((b) => b.slug === slug);
        if (targetBook) {
          setSelectedSubject(normalizeSubject(targetBook.subject));
        }
        setActiveStandaloneNote(null);
        setActiveBookSlug(slug);
        setActiveChapterId(null);
        setChapterDetail(null);
        draftRevision.current++;
        setActiveNote(mocNote);
        setDraftContent(mocNote.content || '');
        setIsDirty(false);
        setCanvasViewMode('preview');
      } catch (err) {
        if (docLoadSeqRef.current !== seq) return;
        pushToast(
          'error',
          '打开 MOC 总览失败',
          err instanceof Error ? err.message : '无法加载 00-总览-MOC.md'
        );
      }
    },
    [pushToast]
  );

  const switchThreadViewForSubject = useCallback(
    async (subjectName: string) => {
      const seq = ++threadLoadSeqRef.current;
      const currentThreads = threadsRef.current;
      const matched = pickThreadForSubject(
        activeThreadMapRef.current,
        subjectName,
        currentThreads
      );

      setAttachActiveContext(false);
      setExtraRefs([]);
      setSelectedText('');

      if (!matched) {
        setIsLoadingThread(false);
        activeThreadIdRef.current = null;
        setActiveThreadId(null);
        setChatMessages([]);
        setStreamingText('');
        setLiveTrace(null);
        setIsStreaming(false);
        setThreadMode('chat');
        setThreadLearningPlan(null);
        setThreadQuestionAnswers({});
        return;
      }

      if (matched.id === activeThreadIdRef.current) {
        return;
      }

      activeThreadIdRef.current = matched.id;
      setActiveThreadId(matched.id);
      setThreadMode(matched.mode ?? 'chat');
      setThreadLearningPlan(null);
      setThreadQuestionAnswers({});
      const run = runs.current.get(matched.id);
      setChatMessages(run?.messages ?? failedTurns.current.get(matched.id) ?? []);
      setStreamingText(run?.text ?? '');
      setLiveTrace(run?.trace ?? null);
      setIsStreaming(!!run);

      if (run || failedTurns.current.has(matched.id)) {
        setIsLoadingThread(false);
        void fetchThread(matched.id)
          .then((record) => {
            if (seq !== threadLoadSeqRef.current) return;
            setThreadMode(record.mode ?? 'chat');
            setThreadLearningPlan(record.learning_plan ?? null);
            setThreadQuestionAnswers(record.question_answers ?? {});
            upsertThreadMeta(record);
          })
          .catch(() => {});
        return;
      }

      setIsLoadingThread(true);
      try {
        const record = await fetchThread(matched.id);
        if (seq !== threadLoadSeqRef.current) return;
        setChatMessages(record.messages || []);
        setThreadMode(record.mode ?? 'chat');
        setThreadLearningPlan(record.learning_plan ?? null);
        setThreadQuestionAnswers(record.question_answers ?? {});
        upsertThreadMeta(record);
      } catch {
        if (seq !== threadLoadSeqRef.current) return;
        persistActiveThreadId(null, subjectName);
        setChatMessages([]);
        setThreadMode('chat');
        setThreadLearningPlan(null);
        setThreadQuestionAnswers({});
      } finally {
        if (seq === threadLoadSeqRef.current) setIsLoadingThread(false);
      }
    },
    [persistActiveThreadId, upsertThreadMeta]
  );

  const loadSubject = useCallback(
    async (
      subjectName: string,
      knownSubjects?: SubjectDirectory[],
      options?: { keepThread?: boolean }
    ) => {
      if (latestRef.current.isDirty && !window.confirm('切换笔记会丢弃未保存的修改，继续吗？')) return;
      const isSwitchingSubject =
        !options?.keepThread &&
        normalizeThreadSubject(subjectName) !==
          normalizeThreadSubject(latestRef.current.selectedSubject);
      const seq = ++docLoadSeqRef.current;
      subjectRequest.current?.abort();
      const controller = new AbortController();
      subjectRequest.current = controller;
      // Switch the shelf immediately. Never expose the previous note under the new subject.
      setSelectedText('');
      setSubjectLoadFailed(false);
      setActiveNote(null);
      setDraftContent('');
      setIsDirty(false);
      setSelectedSubject(subjectName);
      setActiveBookSlug(null);
      setActiveChapterId(null);
      setChapterDetail(null);
      setActiveStandaloneNote(null);
      setSnapshots([]);
      setCanvasViewMode((prev) =>
        prev === 'compare' || prev === 'source' ? 'preview' : prev
      );
      draftRevision.current++;
      if (isSwitchingSubject) {
        void switchThreadViewForSubject(subjectName);
      }
      try {
        const list = knownSubjects ?? latestRef.current.subjects;
        const dir = list.find((s) => s.name === subjectName) ?? null;
        const mocFilename = dir?.moc_filename || `00-${subjectName}-MOC.md`;

        const mocNote: NoteDocument = dir?.has_moc
          ? await fetchSubjectNote(subjectName, mocFilename, controller.signal)
          : {
              book_slug: '',
              filename: mocFilename,
              path: '',
              exists: false,
              content: '',
              frontmatter: {},
              updated_at: null,
            };

        if (docLoadSeqRef.current !== seq) return;
        setActiveNote(mocNote);
        setDraftContent(mocNote.content || '');
      } catch (err) {
        if (docLoadSeqRef.current !== seq || controller.signal.aborted) return;
        setSubjectLoadFailed(true);
        pushToast(
          'error',
          '打开学科目录失败',
          err instanceof Error ? err.message : '无法加载学科 MOC'
        );
      }
    },
    [pushToast]
  );

  const loadStandaloneNote = useCallback(
    async (subjectName: string, noteItem: StandaloneNoteItem, fragment?: string) => {
      if (latestRef.current.isDirty && !window.confirm('切换笔记会丢弃未保存的修改，继续吗？')) return;
      const seq = ++docLoadSeqRef.current;
      try {
        setSelectedText('');

        const doc = await fetchSubjectNote(subjectName, noteItem.filename);
        if (docLoadSeqRef.current !== seq) return;

        setSelectedSubject(subjectName);
        setActiveBookSlug(null);
        setActiveChapterId(null);
        setChapterDetail(null);
        setActiveStandaloneNote(noteItem);
        setSnapshots([]);
        if (fragment !== undefined) {
          setNoteJump({ fragment });
          setCanvasViewMode('preview');
        } else {
          setCanvasViewMode(prev => prev === 'compare' || prev === 'source' ? 'preview' : prev);
        }
        draftRevision.current++;
        setActiveNote(doc);
        setDraftContent(doc.content || '');
        setIsDirty(false);
      } catch (err) {
        if (docLoadSeqRef.current !== seq) return;
        pushToast(
          'error',
          '加载独立笔记失败',
          err instanceof Error ? err.message : '无法读取该 Markdown 笔记'
        );
      }
    },
    [pushToast]
  );

  const viewingSource = canvasViewMode === 'source';
  const viewingCompare = canvasViewMode === 'compare';
  useEffect(() => {
    // During bootstrap and failed directory requests, retain the last valid location.
    if (!selectedSubject || !subjects.some(s => s.name === selectedSubject)) return;
    try {
      localStorage.setItem(LOCATION_KEY, JSON.stringify({
        subject: selectedSubject,
        slug: activeBookSlug,
        chapterId: activeChapterId,
        filename: activeStandaloneNote?.filename,
        source: viewingSource,
        compare: viewingCompare,
      }));
    } catch {
      // Storage may be disabled by the browser.
    }
  }, [selectedSubject, activeBookSlug, activeChapterId, activeStandaloneNote?.filename, viewingSource, viewingCompare, subjects]);

  // Initial load: config + obsidian status + local CLIs + subjects + books + taxonomy + jobs + independent threads
  useEffect(() => {
    let cancelled = false;

    // CLI discovery can take seconds. Start it alongside the library, without
    // making the canvas or conversation history wait for installed tools.
    const choiceAtStart = cliChoiceRevision.current;
    const discovery = fetchAvailableClis(false).catch(() => null);
    cliDiscoveryRef.current = discovery;
    const bootstrap = async () => {
      try {
        const [
          cfg,
          subjectList,
          bookList,
          taxCfg,
          obsStatus,
          threadList,
        ] = await Promise.all([
          fetchConfig(),
          fetchSubjects().catch(() => [] as SubjectDirectory[]),
          fetchBooks().catch(() => [] as BookSummary[]),
          fetchTaxonomy().catch(() => DEFAULT_TAXONOMY),
          fetchObsidianStatus().catch(() => null),
          fetchThreads().catch(() => [] as ThreadMeta[]),
        ]);
        if (cancelled) return;

        setConfig(cfg);
        // Optimistically show the saved CLI immediately instead of flashing "手动复制" while probing binaries
        const preferredCfgCli = (cfg.default_cli_agent || '').trim();
        if (
          cliChoiceRevision.current === choiceAtStart &&
          preferredCfgCli &&
          preferredCfgCli !== 'auto'
        ) {
          applySelectedCli(preferredCfgCli);
        }
        setTaxonomy(taxCfg);
        setSubjects(subjectList);
        setBooks(bookList);
        if (obsStatus) {
          setObsidianStatus(obsStatus);
        }
        setCliModels(cfg.cli_models ?? {});
        void discovery.then((result) => {
          if (cancelled) return;
          applyDetectingClis(false);
          if (!result) return;
          if (modelUpdateSeqRef.current === 0) {
            setClis(result.clis ?? []);
            setCliModels({ ...cfg.cli_models, ...result.cli_models });
          }
          if (cliChoiceRevision.current === choiceAtStart) {
            const preferred = result.default_cli || cfg.default_cli_agent;
            const resolved = resolvePreferredCli(
              result.clis ?? [],
              preferred,
              cfg.llm_configured
            );
            applySelectedCli(resolved);
            if (
              preferredCfgCli &&
              preferredCfgCli !== 'auto' &&
              preferredCfgCli !== 'manual' &&
              resolved !== preferredCfgCli
            ) {
              const targetLabel = getPillCliLabelById(preferredCfgCli, preferredCfgCli);
              const fallbackLabel = getPillCliLabelById(resolved, resolved);
              pushToast(
                'error',
                `未检测到 ${targetLabel}`,
                `已临时切换为 ${fallbackLabel}，可在右上角重新选择`
              );
            }
          }
        });

        // 1. Determine initial Center Canvas document & subject first so thread scope matches it
        const sortedThreads = sortThreadsDesc(threadList);
        threadsRef.current = sortedThreads;
        setThreads(sortedThreads);

        let openCanvasPromise: Promise<void> = Promise.resolve();
        let initialSubjectName = '';
        const location = resolveLocation(readStoredString(LOCATION_KEY), subjectList, bookList);
        if (location) {
          const { name } = location.subject;
          initialSubjectName = name;
          setSelectedSubject(name);
          if (location.kind === 'chapter') {
            openCanvasPromise = loadChapter(
              location.book.slug,
              location.chapter.chapter_id,
              bookList,
              location.source ? 'source' : 'note'
            ).then(() => {
              if (!cancelled && location.compare && !location.source) {
                setCanvasViewMode('compare');
              }
            });
          } else if (location.kind === 'note') {
            openCanvasPromise = loadStandaloneNote(name, location.note);
          } else {
            openCanvasPromise = loadSubject(name, subjectList, { keepThread: true });
          }
        } else if (bookList.length > 0) {
          const sortedBooks = [...bookList].sort((a, b) =>
            compareNaturalChinese(
              a.title || a.file_name.replace(/\.(pdf|pptx)$/i, ''),
              b.title || b.file_name.replace(/\.(pdf|pptx)$/i, '')
            )
          );
          const firstBook =
            sortedBooks.find((b) => b.notes_completed > 0) ?? sortedBooks[0];
          const preferredChapter =
            firstBook.chapters.find((c) => c.has_note) ?? firstBook.chapters[0];
          initialSubjectName = normalizeSubject(firstBook.subject);
          if (preferredChapter) {
            openCanvasPromise = loadChapter(
              firstBook.slug,
              preferredChapter.chapter_id,
              bookList,
              preferredChapter.has_note || firstBook.notes_completed > 0
                ? 'note'
                : 'source'
            );
          } else {
            setSelectedSubject(initialSubjectName);
            setActiveBookSlug(firstBook.slug);
          }
        } else if (subjectList.length > 0) {
          initialSubjectName = subjectList[0].name;
          openCanvasPromise = loadSubject(subjectList[0].name, subjectList, { keepThread: true });
        }

        // 2. Restore active conversation thread strictly matching the initial subject (migrate legacy key once)
        const legacyThreadId = readStoredString(LEGACY_ACTIVE_THREAD_STORAGE_KEY);
        if (legacyThreadId) {
          try {
            localStorage.removeItem(LEGACY_ACTIVE_THREAD_STORAGE_KEY);
          } catch {
            // ignore storage errors
          }
        }
        const initialThreadMeta = pickThreadForSubject(
          activeThreadMapRef.current,
          initialSubjectName,
          sortedThreads,
          legacyThreadId
        );

        const restoreThreadPromise = initialThreadMeta
          ? fetchThread(initialThreadMeta.id)
              .then((record) => {
                if (cancelled || threadLoadSeqRef.current) return;
                persistActiveThreadId(record.id, record.subject || initialSubjectName);
                setChatMessages(record.messages || []);
                setThreadMode(record.mode ?? 'chat');
                setThreadLearningPlan(record.learning_plan ?? null);
                setThreadQuestionAnswers(record.question_answers ?? {});
                upsertThreadMeta(record);
              })
              .catch(() => {
                if (cancelled || threadLoadSeqRef.current) return;
                persistActiveThreadId(null, initialSubjectName);
                setChatMessages([]);
                setThreadMode('chat');
                setThreadLearningPlan(null);
                setThreadQuestionAnswers({});
              })
          : (() => {
              activeThreadIdRef.current = null;
              setActiveThreadId(null);
              setChatMessages([]);
              setThreadMode('chat');
              setThreadLearningPlan(null);
              setThreadQuestionAnswers({});
              return Promise.resolve();
            })();

        await Promise.all([restoreThreadPromise, openCanvasPromise]);
      } catch (err) {
        if (!cancelled) {
          applyDetectingClis(false);
          pushToast(
            'error',
            '连接后端服务失败',
            err instanceof Error ? err.message : '请确认已运行 uv run study serve'
          );
        }
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [loadChapter, loadStandaloneNote, loadSubject, persistActiveThreadId, upsertThreadMeta, pushToast]);

  // /subjects already includes all book summaries. Coalesce bursts of watcher and
  // completion events, allowing one trailing read for changes arriving mid-request.
  const libraryQueue = useRef<Promise<BookSummary[]> | null>(null);
  const trailingRead = useRef<Promise<BookSummary[]> | null>(null);
  const refreshLibrary = useCallback(() => {
    const read = async () => {
      const dirs = await fetchSubjects();
      const list = dirs.flatMap(dir => dir.books);
      setSubjects(dirs);
      setBooks(list);
      return list;
    };
    if (!libraryQueue.current) {
      libraryQueue.current = read().finally(() => {
        if (!trailingRead.current) libraryQueue.current = null;
      });
    } else if (!trailingRead.current) {
      const next = () => {
        trailingRead.current = null;
        return read();
      };
      trailingRead.current = libraryQueue.current.then(next, next).finally(() => {
        if (!trailingRead.current) libraryQueue.current = null;
      });
      libraryQueue.current = trailingRead.current;
    }
    return libraryQueue.current;
  }, []);

  // Real-time SSE file watcher & background job stream (/api/events)
  useEffect(() => {
    const es = new EventSource('/api/events');

    const handleFsChange = (event: MessageEvent) => {
      let payload: FsChangeEvent | null = null;
      try {
        payload = JSON.parse(event.data) as FsChangeEvent;
      } catch {
        return;
      }
      if (!payload) return;

      if (fsDebounceTimerRef.current) {
        window.clearTimeout(fsDebounceTimerRef.current);
      }

      const change = payload;
      fsDebounceTimerRef.current = window.setTimeout(() => {
        void (async () => {
          try {
            await refreshLibrary();

            const cur = latestRef.current;

            if (cur.activeBookSlug) {
              const sameBook =
                !change.book_slug || change.book_slug === cur.activeBookSlug;
              const matchesNote =
                cur.activeNoteFilename &&
                (!change.filename || change.filename === cur.activeNoteFilename);

              if (change.kind === 'note' && sameBook && matchesNote) {
                if (cur.isDirty) {
                  pushToast(
                    'info',
                    '检测到笔记文件更新',
                    '当前画布有未保存的本地编辑，已保留你的草稿'
                  );
                  return;
                }
                const seqAtFetch = docLoadSeqRef.current;
                const targetBookSlug = cur.activeBookSlug;
                const targetNoteFilename = cur.activeNoteFilename!;
                const fresh = await fetchNote(targetBookSlug, targetNoteFilename);
                if (
                  docLoadSeqRef.current !== seqAtFetch ||
                  latestRef.current.activeBookSlug !== targetBookSlug ||
                  latestRef.current.activeNoteFilename !== targetNoteFilename ||
                  latestRef.current.isDirty
                ) {
                  return;
                }
                setActiveNote(fresh);
                setDraftContent(fresh.content || '');
                flashReloaded();
                void loadSnapshotsForNote(targetBookSlug, targetNoteFilename);
                pushToast('info', '检测到笔记更新，已自动热刷新', fresh.filename);
              }
            } else if (cur.selectedSubject && cur.activeNoteFilename) {
              const sameSubject =
                !change.subject || change.subject === cur.selectedSubject;
              const matchesNote =
                !change.filename || change.filename === cur.activeNoteFilename;

              if (change.kind === 'note' && sameSubject && matchesNote) {
                if (cur.isDirty) {
                  pushToast(
                    'info',
                    '检测到 Obsidian 笔记更新',
                    '当前画布有未保存的本地编辑，已保留你的草稿'
                  );
                  return;
                }
                const seqAtFetch = docLoadSeqRef.current;
                const targetSubject = cur.selectedSubject;
                const targetNoteFilename = cur.activeNoteFilename;
                const fresh = await fetchSubjectNote(targetSubject, targetNoteFilename);
                if (
                  docLoadSeqRef.current !== seqAtFetch ||
                  latestRef.current.activeBookSlug !== null ||
                  latestRef.current.selectedSubject !== targetSubject ||
                  latestRef.current.activeNoteFilename !== targetNoteFilename ||
                  latestRef.current.isDirty
                ) {
                  return;
                }
                setActiveNote(fresh);
                setDraftContent(fresh.content || '');
                flashReloaded();
                pushToast('info', '检测到笔记更新，已自动热刷新', fresh.filename);
              }
            }
          } catch {
            // Silent ignore transient SSE refresh failures
          }
        })();
      }, 260);
    };

    const handleJobUpdate = (event: MessageEvent) => {
      let job: JobRecord | null = null;
      try {
        job = JSON.parse(event.data) as JobRecord;
      } catch {
        return;
      }
      if (!job || !job.job_id) return;

      const prevStatus = jobsRef.current.find(j => j.job_id === job.job_id)?.status;
      upsertJobsList([job]);
      if (!jobsRef.current.includes(job)) return;

      const incoming = job;
      if (incoming.status === 'failed' || incoming.status === 'cancelled') {
        importNavigation.current.delete(incoming.job_id);
      }
      if (incoming.status === 'completed' && prevStatus !== 'completed') {
        void (async () => {
          try {
            const submittedAt = importNavigation.current.get(incoming.job_id);
            importNavigation.current.delete(incoming.job_id);
            const updatedBooks = await refreshLibrary();
            const cur = latestRef.current;
            const targetSlug = incoming.book_slug || incoming.target_slug;

            if (incoming.resolution === 'auto_merged') {
              const matchedTitle =
                incoming.matched_title ||
                updatedBooks.find((b) => b.slug === targetSlug)?.title ||
                incoming.file_name;
              pushToast(
                'success',
                `已自动识别并合并到《${matchedTitle}》（随时可在历史快照撤回）`,
                incoming.match_reason || incoming.file_name
              );
            } else if (incoming.kind === 'append_merge') {
              pushToast('success', '补充资料合并完成', incoming.file_name);
            } else {
              pushToast('success', '资料解析完成', incoming.file_name);
            }

            // Auto-select newly ingested book when workspace wasn't already inside a book
            if (submittedAt === docLoadSeqRef.current && !cur.activeBookSlug && targetSlug) {
              const targetBook = updatedBooks.find((b) => b.slug === targetSlug);
              if (targetBook && targetBook.chapters.length > 0 &&
                  canOpenImportedBook(cur, normalizeSubject(targetBook.subject))) {
                await loadChapter(
                  targetBook.slug,
                  targetBook.chapters[0].chapter_id,
                  updatedBooks,
                  targetBook.chapters[0].has_note || targetBook.notes_completed > 0
                    ? 'note'
                    : 'source'
                );
                return;
              }
            }

            // Auto-refresh active note & snapshots if this job affected the active book
            if (
              cur.activeBookSlug &&
              targetSlug &&
              cur.activeBookSlug === targetSlug &&
              cur.activeNoteFilename &&
              !cur.isDirty
            ) {
              const seqAtFetch = docLoadSeqRef.current;
              const activeSlug = cur.activeBookSlug;
              const activeFilename = cur.activeNoteFilename;
              const fresh = await fetchNote(activeSlug, activeFilename);
              if (
                docLoadSeqRef.current !== seqAtFetch ||
                latestRef.current.activeBookSlug !== activeSlug ||
                latestRef.current.activeNoteFilename !== activeFilename ||
                latestRef.current.isDirty
              ) {
                return;
              }
              setActiveNote(fresh);
              setDraftContent(fresh.content || '');
              flashReloaded();
              void loadSnapshotsForNote(activeSlug, activeFilename);
            }
          } catch {
            // ignore transient refresh failures
          }
        })();
      } else if (incoming.status === 'failed' && prevStatus !== 'failed') {
        pushToast(
          'error',
          incoming.resolution === 'auto_merged' || incoming.kind === 'append_merge'
            ? '自动合并任务失败'
            : '资料解析失败',
          incoming.error || incoming.file_name
        );
      }
    };

    // SSE is best-effort. A dropped final event must not leave a permanent spinner.
    let disposed = false;
    let syncing = false;
    const syncJobs = async () => {
      if (disposed || syncing) return;
      syncing = true;
      const before = jobsRef.current;
      try {
        const snapshot = await fetchJobs();
        if (disposed) return;
        const current = jobsRef.current;
        upsertJobsList(snapshot, before);
        const after = jobsRef.current;
        let refresh = false;
        let missing = false;
        for (const old of current) {
          if (!isJobActive(old)) continue;
          const latest = after.find(j => j.job_id === old.job_id);
          if (latest && isJobActive(latest)) continue;
          importNavigation.current.delete(old.job_id);
          if (!latest) missing = true;
          if (!latest || latest.status === 'completed') refresh = true;
          if (latest?.status === 'failed') pushToast('error', '资料处理失败', latest.error || latest.file_name);
        }
        if (missing) pushToast('info', '后台队列已更新', '部分任务记录已失效，请在资料列表核对导入结果');
        if (refresh) void refreshLibrary().catch(() => {});
      } catch {
        // A network error is not an empty queue. Retry on the next tick.
      } finally {
        syncing = false;
      }
    };
    const onVisible = () => { if (!document.hidden) void syncJobs(); };
    void syncJobs();
    const timer = window.setInterval(() => {
      if (jobsRef.current.some(isJobActive) || es.readyState !== EventSource.OPEN) void syncJobs();
    }, 4000);
    document.addEventListener('visibilitychange', onVisible);
    es.addEventListener('open', syncJobs);
    es.addEventListener('fs_change', handleFsChange as EventListener);
    es.addEventListener('job_update', handleJobUpdate as EventListener);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      es.removeEventListener('open', syncJobs);
      es.removeEventListener('fs_change', handleFsChange as EventListener);
      es.removeEventListener('job_update', handleJobUpdate as EventListener);
      es.close();
      if (fsDebounceTimerRef.current) window.clearTimeout(fsDebounceTimerRef.current);
      if (reloadFlashTimerRef.current) window.clearTimeout(reloadFlashTimerRef.current);
    };
  }, [
    refreshLibrary,
    upsertJobsList,
    pushToast,
    flashReloaded,
    loadChapter,
    loadSnapshotsForNote,
  ]);

  // Handlers
  const handleRefreshObsidianStatus = useCallback(async (refreshModels = false) => {
    try {
      const [obsStatus, clisRes, cfg] = await Promise.all([
        fetchObsidianStatus().catch(() => null),
        fetchAvailableClis(refreshModels).catch(() => null),
        fetchConfig().catch(() => null),
      ]);
      if (obsStatus) setObsidianStatus(obsStatus);
      if (cfg) setConfig(cfg);
      if (clisRes) {
        setClis(clisRes.clis ?? []);
      }
      if (clisRes?.cli_models || cfg?.cli_models) {
        setCliModels({
          ...(cfg?.cli_models ?? {}),
          ...(clisRes?.cli_models ?? {}),
        });
      }
      void refreshSubjects();
      void refreshTaxonomy();
    } catch {
      // ignore transient refresh failure
    }
  }, [refreshSubjects, refreshTaxonomy]);

  const handleRefreshClis = useCallback(async () => {
    setIsRefreshingClis(true);
    try {
      const clisRes = await fetchAvailableClis(true);
      setClis(clisRes.clis ?? []);
      if (clisRes.cli_models) {
        setCliModels(clisRes.cli_models);
      }
    } catch (err) {
      pushToast(
        'error',
        '刷新 CLI 模型列表失败',
        err instanceof Error ? err.message : '请稍后重试'
      );
    } finally {
      setIsRefreshingClis(false);
    }
  }, [pushToast]);

  const handleConnectObsidian = async (payload: ObsidianConnectPayload) => {
    setIsConnectingObsidian(true);
    try {
      const res = await connectObsidian(payload);
      setObsidianStatus(res.status);
      setConfig(res.config);
      const [updatedSubjects, updatedBooks] = await Promise.all([
        refreshSubjects(),
        refreshBooks(),
      ]);
      void refreshTaxonomy();

      if (activeBookSlug && activeChapterId) {
        await loadChapter(activeBookSlug, activeChapterId, updatedBooks);
      } else if (!selectedSubject && updatedSubjects.length > 0) {
        await loadSubject(updatedSubjects[0].name, updatedSubjects);
      }

      const vaultLabel =
        res.status.configured_vault_name ||
        res.status.active_vault?.name ||
        res.status.configured_vault_path;
      pushToast(
        'success',
        '已直连 Obsidian 仓库',
        `${vaultLabel} / ${res.status.configured_subdir || 'AI复习笔记'}`
      );
    } catch (err) {
      pushToast(
        'error',
        '连接 Obsidian 仓库失败',
        err instanceof Error ? err.message : '请确认 Obsidian 已打开或手动填写本地仓库路径'
      );
      throw err;
    } finally {
      setIsConnectingObsidian(false);
    }
  };

  const handleCreateSubject = async (rawName: string): Promise<boolean> => {
    const cleaned = rawName.trim();
    if (!cleaned) return false;

    const obsidianConnected = Boolean(
      obsidianStatus
        ? obsidianStatus.connected
        : config?.obsidian_connected ?? config?.vault_exists
    );
    if (!obsidianConnected) {
      setSettingsOpen(true);
      pushToast('info', '请先连接 Obsidian 仓库', '连接后即可直接在仓库中创建学科目录');
      return false;
    }

    setIsCreatingSubject(true);
    try {
      const res = await createSubject(cleaned);
      setSubjects(res.subjects);
      void refreshTaxonomy();
      await loadSubject(res.subject.name, res.subjects);
      pushToast(
        'success',
        `已创建学科目录「${res.subject.name}」`,
        `已在 Obsidian 生成 ${res.subject.moc_filename}`
      );
      return true;
    } catch (err) {
      pushToast(
        'error',
        '创建学科目录失败',
        err instanceof Error ? err.message : '无法写入 Obsidian 仓库目录'
      );
      return false;
    } finally {
      setIsCreatingSubject(false);
    }
  };

  const handleCreateFolder = async (
    subjectName: string,
    folderPath: string
  ): Promise<boolean> => {
    try {
      const res = await createSubjectFolder(subjectName, folderPath);
      setSubjects(res.subjects);
      pushToast('success', `已新建文件夹「${res.folder.path}」`);
      return true;
    } catch (err) {
      pushToast(
        'error',
        '新建文件夹失败',
        err instanceof Error ? err.message : '无法创建目录'
      );
      return false;
    }
  };

  const handleRenameFolder = async (
    subjectName: string,
    oldPath: string,
    newPath: string
  ): Promise<boolean> => {
    try {
      const res = await renameSubjectFolder(subjectName, oldPath, newPath);
      setSubjects(res.subjects);
      if (
        selectedSubject === subjectName &&
        activeStandaloneNote &&
        activeStandaloneNote.filename.startsWith(`${oldPath}/`)
      ) {
        const nextFilename = `${newPath}${activeStandaloneNote.filename.slice(oldPath.length)}`;
        const subj = res.subjects.find((s) => s.name === subjectName);
        const matched = subj?.standalone_notes.find((n) => n.filename === nextFilename);
        if (matched) {
          void loadStandaloneNote(subjectName, matched);
        }
      }
      pushToast('success', `已重命名为「${res.folder.new_path}」`);
      return true;
    } catch (err) {
      pushToast(
        'error',
        '重命名文件夹失败',
        err instanceof Error ? err.message : '无法重命名目录'
      );
      return false;
    }
  };

  const handleDeleteFolder = async (
    subjectName: string,
    folderPath: string,
    recursive: boolean
  ): Promise<boolean> => {
    try {
      const res = await deleteSubjectFolder(subjectName, folderPath, recursive);
      setSubjects(res.subjects);
      if (
        selectedSubject === subjectName &&
        activeStandaloneNote &&
        (activeStandaloneNote.filename === folderPath ||
          activeStandaloneNote.filename.startsWith(`${folderPath}/`))
      ) {
        void loadSubject(subjectName, res.subjects, { keepThread: true });
      }
      pushToast(
        'success',
        `已删除文件夹「${res.result.deleted}」`,
        res.result.removed_notes > 0
          ? `同时移除了其中的 ${res.result.removed_notes} 篇笔记`
          : undefined
      );
      return true;
    } catch (err) {
      pushToast(
        'error',
        '删除文件夹失败',
        err instanceof Error ? err.message : '无法删除目录'
      );
      return false;
    }
  };

  const handleCreateNote = async (
    subjectName: string,
    notePath: string
  ): Promise<boolean> => {
    try {
      const res = await createSubjectNote(subjectName, notePath);
      setSubjects(res.subjects);
      const subj = res.subjects.find((s) => s.name === subjectName);
      const matched = subj?.standalone_notes.find((n) => n.filename === res.note.filename);
      if (matched) {
        updateChatMaximized(false);
        void loadStandaloneNote(subjectName, matched);
      }
      pushToast('success', `已新建笔记「${res.note.filename}」`);
      return true;
    } catch (err) {
      pushToast(
        'error',
        '新建笔记失败',
        err instanceof Error ? err.message : '无法创建笔记'
      );
      return false;
    }
  };

  const handleMoveNote = async (
    subjectName: string,
    oldPath: string,
    newPath: string
  ): Promise<boolean> => {
    try {
      const res = await moveSubjectNote(subjectName, oldPath, newPath);
      setSubjects(res.subjects);
      if (
        selectedSubject === subjectName &&
        activeStandaloneNote?.filename === oldPath
      ) {
        const subj = res.subjects.find((s) => s.name === subjectName);
        const matched = subj?.standalone_notes.find((n) => n.filename === res.note.filename);
        if (matched) {
          void loadStandaloneNote(subjectName, matched);
        }
      }
      pushToast('success', `已移动到「${res.note.filename}」`);
      return true;
    } catch (err) {
      pushToast(
        'error',
        '移动/重命名笔记失败',
        err instanceof Error ? err.message : '无法移动笔记'
      );
      return false;
    }
  };

  const handleDeleteNote = async (
    subjectName: string,
    notePath: string
  ): Promise<boolean> => {
    try {
      const res = await deleteSubjectNote(subjectName, notePath);
      setSubjects(res.subjects);
      if (
        selectedSubject === subjectName &&
        activeStandaloneNote?.filename === notePath
      ) {
        void loadSubject(subjectName, res.subjects, { keepThread: true });
      }
      pushToast('success', `已删除笔记「${res.result.deleted}」`);
      return true;
    } catch (err) {
      pushToast(
        'error',
        '删除笔记失败',
        err instanceof Error ? err.message : '无法删除笔记'
      );
      return false;
    }
  };

  const handleMoveNotesToFolder = async (
    subjectName: string,
    notePaths: string[],
    targetFolder: string
  ): Promise<boolean> => {
    const cleanTarget = targetFolder.replace(/^\/+|\/+$/g, '');
    const toMove = notePaths.filter((p) => {
      const idx = p.lastIndexOf('/');
      const parent = idx >= 0 ? p.slice(0, idx) : '';
      return parent !== cleanTarget;
    });
    if (toMove.length === 0) return true;
    if (toMove.length === 1) {
      const src = toMove[0];
      const base = src.includes('/') ? src.slice(src.lastIndexOf('/') + 1) : src;
      return handleMoveNote(
        subjectName,
        src,
        cleanTarget ? `${cleanTarget}/${base}` : base
      );
    }

    let movedCount = 0;
    let lastSubjects: SubjectDirectory[] | null = null;
    let movedActiveNewPath: string | null = null;
    let lastError = '';

    for (const src of toMove) {
      const base = src.includes('/') ? src.slice(src.lastIndexOf('/') + 1) : src;
      const dst = cleanTarget ? `${cleanTarget}/${base}` : base;
      try {
        const res = await moveSubjectNote(subjectName, src, dst);
        lastSubjects = res.subjects;
        movedCount += 1;
        if (
          selectedSubject === subjectName &&
          activeStandaloneNote?.filename === src
        ) {
          movedActiveNewPath = res.note.filename;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : '部分笔记移动失败';
      }
    }

    if (lastSubjects) {
      setSubjects(lastSubjects);
      if (movedActiveNewPath) {
        const subj = lastSubjects.find((s) => s.name === subjectName);
        const matched = subj?.standalone_notes.find(
          (n) => n.filename === movedActiveNewPath
        );
        if (matched) {
          void loadStandaloneNote(subjectName, matched);
        }
      }
    }

    if (movedCount > 0) {
      pushToast(
        'success',
        cleanTarget
          ? `已将 ${movedCount} 篇笔记移入「${cleanTarget}」`
          : `已将 ${movedCount} 篇笔记移回根目录`,
        movedCount < toMove.length && lastError ? lastError : undefined
      );
      return true;
    }
    pushToast('error', '批量移动笔记失败', lastError || '无法移动所选笔记');
    return false;
  };

  const handleDeleteNotes = async (
    subjectName: string,
    notePaths: string[]
  ): Promise<boolean> => {
    if (notePaths.length === 0) return false;
    if (notePaths.length === 1) {
      return handleDeleteNote(subjectName, notePaths[0]);
    }
    let deletedCount = 0;
    let lastSubjects: SubjectDirectory[] | null = null;
    let deletedActive = false;
    let lastError = '';

    for (const notePath of notePaths) {
      try {
        const res = await deleteSubjectNote(subjectName, notePath);
        lastSubjects = res.subjects;
        deletedCount += 1;
        if (
          selectedSubject === subjectName &&
          activeStandaloneNote?.filename === notePath
        ) {
          deletedActive = true;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : '部分笔记删除失败';
      }
    }

    if (lastSubjects) {
      setSubjects(lastSubjects);
      if (deletedActive) {
        void loadSubject(subjectName, lastSubjects, { keepThread: true });
      }
    }

    if (deletedCount > 0) {
      pushToast(
        'success',
        `已删除 ${deletedCount} 篇笔记`,
        deletedCount < notePaths.length && lastError ? lastError : undefined
      );
      return true;
    }
    pushToast('error', '批量删除笔记失败', lastError || '无法删除所选笔记');
    return false;
  };

  const handleCreateSourceFolder = async (
    subjectName: string,
    folderPath: string
  ): Promise<boolean> => {
    try {
      const res = await createSourceFolder(subjectName, folderPath);
      setSubjects(res.subjects);
      pushToast('success', `已新建资料文件夹「${res.folder.path}」`);
      return true;
    } catch (err) {
      pushToast(
        'error',
        '新建资料文件夹失败',
        err instanceof Error ? err.message : '无法创建目录'
      );
      return false;
    }
  };

  const handleRenameSourceFolder = async (
    subjectName: string,
    oldPath: string,
    newPath: string
  ): Promise<boolean> => {
    try {
      const res = await renameSourceFolder(subjectName, oldPath, newPath);
      setSubjects(res.subjects);
      setBooks(res.books);
      pushToast('success', `资料文件夹已重命名为「${res.folder.new_path}」`);
      return true;
    } catch (err) {
      pushToast(
        'error',
        '重命名资料文件夹失败',
        err instanceof Error ? err.message : '无法重命名目录'
      );
      return false;
    }
  };

  const handleDeleteSourceFolder = async (
    subjectName: string,
    folderPath: string
  ): Promise<boolean> => {
    try {
      const res = await deleteSourceFolder(subjectName, folderPath);
      setSubjects(res.subjects);
      setBooks(res.books);
      pushToast(
        'success',
        `已删除资料文件夹「${res.result.deleted}」`,
        res.result.lifted_books > 0
          ? `其中 ${res.result.lifted_books} 份资料已安全移回上级目录`
          : undefined
      );
      return true;
    } catch (err) {
      pushToast(
        'error',
        '删除资料文件夹失败',
        err instanceof Error ? err.message : '无法删除目录'
      );
      return false;
    }
  };

  const handleMoveBookToFolder = async (
    slug: string,
    folderPath: string
  ): Promise<boolean> => {
    try {
      const res = await moveBookSourceFolder(slug, folderPath);
      setSubjects(res.subjects);
      setBooks(res.books);
      pushToast(
        'success',
        res.source_folder
          ? `已移入资料夹「${res.source_folder}」`
          : '已移回资料根目录'
      );
      return true;
    } catch (err) {
      pushToast(
        'error',
        '移动资料失败',
        err instanceof Error ? err.message : '无法移动资料'
      );
      return false;
    }
  };

  const handleMoveBooksToFolder = async (
    slugs: string[],
    folderPath: string
  ): Promise<boolean> => {
    const cleanTarget = folderPath.replace(/^\/+|\/+$/g, '');
    const uniqueSlugs = Array.from(new Set(slugs)).filter((slug) => {
      const b = books.find((item) => item.slug === slug);
      return !b || (b.source_folder || '') !== cleanTarget;
    });
    if (uniqueSlugs.length === 0) return true;
    if (uniqueSlugs.length === 1) {
      return handleMoveBookToFolder(uniqueSlugs[0], cleanTarget);
    }

    let movedCount = 0;
    let lastSubjects: SubjectDirectory[] | null = null;
    let lastBooks: BookSummary[] | null = null;
    let lastError = '';

    for (const slug of uniqueSlugs) {
      try {
        const res = await moveBookSourceFolder(slug, cleanTarget);
        lastSubjects = res.subjects;
        lastBooks = res.books;
        movedCount += 1;
      } catch (err) {
        lastError = err instanceof Error ? err.message : '部分资料移动失败';
      }
    }

    if (lastSubjects) setSubjects(lastSubjects);
    if (lastBooks) setBooks(lastBooks);

    if (movedCount > 0) {
      pushToast(
        'success',
        cleanTarget
          ? `已将 ${movedCount} 份资料移入「${cleanTarget}」`
          : `已将 ${movedCount} 份资料移回根目录`,
        movedCount < uniqueSlugs.length && lastError ? lastError : undefined
      );
      return true;
    }
    pushToast('error', '批量移动资料失败', lastError || '无法移动所选资料');
    return false;
  };

  const handleOpenInObsidian = async () => {
    const filename = activeNote?.filename;
    if (!filename) return;
    setIsOpeningObsidian(true);
    try {
      let res;
      if (activeBookSlug) {
        res = await openNoteInObsidian({ book_slug: activeBookSlug, filename });
      } else if (selectedSubject) {
        const configuredSubdir =
          obsidianStatus?.configured_subdir || config?.obsidian_subdir || 'AI复习笔记';
        const relPath =
          activeStandaloneNote?.rel_path ||
          `${activeSubjectDir?.rel_dir || `${configuredSubdir}/${selectedSubject}`}/${filename}`;
        res = await openNoteInObsidian({ rel_path: relPath, filename });
      } else {
        return;
      }

      if (res.opened) {
        pushToast('success', '已在 Obsidian 中打开', res.path || filename);
      } else {
        pushToast('error', '无法在 Obsidian 中打开', res.detail || '请检查 Obsidian 是否已启动');
      }
    } catch (err) {
      pushToast(
        'error',
        '打开 Obsidian 失败',
        err instanceof Error ? err.message : '请确认 Obsidian CLI 可用'
      );
    } finally {
      setIsOpeningObsidian(false);
    }
  };

  const handleSelectCli = (cliId: string) => {
    cliChoiceRevision.current++;
    applyDetectingClis(false);
    applySelectedCli(cliId);
    void updateConfig({ default_cli_agent: cliId })
      .then((updated) => {
        setConfig(updated);
      })
      .catch(() => {
        // Non-fatal: selection still applies to current session
      });
  };

  const handleSelectCliModel = async (cliId: string, modelId: string) => {
    const trimmed = modelId.trim();
    const seq = ++modelUpdateSeqRef.current;

    setCliModels((prev) => ({
      ...prev,
      [cliId]: trimmed,
    }));

    setClis((prev) =>
      prev.map((driver) => {
        if (driver.id !== cliId) return driver;
        if (!trimmed) {
          return {
            ...driver,
            selected_model: driver.default_model ?? '',
            selected_model_label:
              driver.default_model_label ?? driver.default_model ?? '',
          };
        }
        const matched = (driver.available_models ?? []).find((m) => m.id === trimmed);
        return {
          ...driver,
          selected_model: trimmed,
          selected_model_label: matched?.label || trimmed,
        };
      })
    );

    try {
      const updated = await updateConfig({ cli_models: { [cliId]: trimmed } });
      if (seq !== modelUpdateSeqRef.current) return;
      setConfig(updated);
      if (updated.cli_models) {
        setCliModels(updated.cli_models);
      }
      const refreshed = await fetchAvailableClis(false).catch(() => null);
      if (seq !== modelUpdateSeqRef.current) return;
      if (refreshed) {
        setClis(refreshed.clis ?? []);
        if (refreshed.cli_models) {
          setCliModels(refreshed.cli_models);
        }
      }
    } catch (err) {
      pushToast(
        'error',
        '保存模型选择失败',
        err instanceof Error ? err.message : '请稍后重试'
      );
    }
  };

  const handleLinkLocalPaths = async (
    paths: string[],
    ocrMode: OcrMode,
    meta: {
      subject?: string;
      course?: string;
      sourceKind?: UploadSourceKind;
      smartMerge: boolean;
      autoGenerate: boolean;
    }
  ): Promise<boolean> => {
    const cleanedPaths = paths.map((p) => p.trim()).filter(Boolean);
    if (cleanedPaths.length === 0) return false;
    const firstBasename =
      cleanedPaths[0].replace(/[/\\]+$/, '').split(/[/\\]/).pop() || cleanedPaths[0];
    setIsUploading(true);
    setUploadingNames(
      cleanedPaths.map((p) => p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p)
    );
    setUploadProgressLabel(
      cleanedPaths.length === 1
        ? `正在检查 ${firstBasename}…`
        : `正在检查 ${cleanedPaths.length} 个本地路径…`
    );
    try {
      const submittedAt = docLoadSeqRef.current;
      const queuedJobs = await linkBooksBatch({
        paths: cleanedPaths,
        ocr_mode: ocrMode,
        source_kind: meta.sourceKind ?? 'auto',
        render_pages: true,
        subject: meta.subject,
        course: meta.course,
        smart_merge: meta.smartMerge,
        auto_generate: meta.autoGenerate,
        cli_agent: detectingClis ? config?.default_cli_agent || 'auto' : selectedCli,
      });
      for (const job of queuedJobs) importNavigation.current.set(job.job_id, submittedAt);
      upsertJobsList(queuedJobs);
      const count = queuedJobs.length || cleanedPaths.length;
      const filePreview =
        cleanedPaths.length === 1
          ? firstBasename
          : `${firstBasename} 等 ${count} 份资料`;
      const modeHint = meta.smartMerge ? '自动识别新建或合并' : '独立导入';
      const cliHint = meta.autoGenerate ? ' · 自动调用 CLI' : '';
      pushToast(
        'success',
        `已添加 ${count} 份本地资料到解析队列`,
        `${filePreview} · ${modeHint}${cliHint}`
      );
      return true;
    } catch (err) {
      pushToast(
        'error',
        '软链接导入失败',
        err instanceof Error ? err.message : '请确认文件路径有效、已连接 Obsidian 且为 PDF/PPTX'
      );
      return false;
    } finally {
      setIsUploading(false);
      setUploadProgressLabel('');
      setUploadingNames([]);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      const res = await cancelJob(jobId);
      if (res.job) {
        upsertJobsList([res.job]);
      }
      if (res.cancelled) {
        pushToast('info', '已取消后台任务', res.job?.file_name);
      }
    } catch (err) {
      pushToast(
        'error',
        '取消任务失败',
        err instanceof Error ? err.message : '该任务可能已完成'
      );
    }
  };

  const handleUpdateBookTaxonomy = async (
    slug: string,
    payload: BookTaxonomyUpdatePayload
  ) => {
    const updated = await updateBookTaxonomy(slug, payload);
    setBooks((prev) => prev.map((b) => (b.slug === slug ? updated : b)));
    if (slug === latestRef.current.activeBookSlug) {
      setSelectedSubject(normalizeSubject(updated.subject));
    }
    void refreshSubjects();
    void refreshTaxonomy();
    const subjectDisplay = formatSubjectDisplay(updated.subject, updated.course);
    const tplLabel = getTemplateLabel(updated.template_profile, taxonomy.templates);
    pushToast(
      'success',
      '资料分类已更新',
      `《${updated.title}》→ ${subjectDisplay} · ${tplLabel}`
    );
  };

  const handleDeleteBook = async (slug: string) => {
    if (slug === activeBookSlug && (isDirty || isSaving)) {
      pushToast('info', '请先保存当前笔记', '保存完成后再移除资料缓存');
      return;
    }
    try {
      const deletedBook = books.find((b) => b.slug === slug);
      await deleteBook(slug, false);
      const [nextBooks, nextSubjects] = await Promise.all([
        refreshBooks(),
        refreshSubjects(),
      ]);
      void refreshTaxonomy();
      pushToast('success', '已移除解析缓存', '已保留对应 Markdown 复习笔记文件');

      setExtraRefs((prev) => prev.filter((r) => r.book_slug !== slug));

      if (slug === latestRef.current.activeBookSlug) {
        const sameSubject = deletedBook
          ? nextSubjects.find((s) => s.name === normalizeSubject(deletedBook.subject))
          : null;
        if (sameSubject) {
          await loadSubject(sameSubject.name, nextSubjects);
        } else if (nextBooks.length > 0 && nextBooks[0].chapters.length > 0) {
          const fallbackBook = nextBooks[0];
          const fallbackChapter = fallbackBook.chapters[0];
          await loadChapter(
            fallbackBook.slug,
            fallbackChapter.chapter_id,
            nextBooks,
            fallbackChapter.has_note || fallbackBook.notes_completed > 0
              ? 'note'
              : 'source'
          );
        } else if (nextSubjects.length > 0) {
          await loadSubject(nextSubjects[0].name, nextSubjects);
        } else {
          docLoadSeqRef.current += 1;
          draftRevision.current++;
          setSelectedSubject(null);
          setActiveStandaloneNote(null);
          setActiveBookSlug(null);
          setActiveChapterId(null);
          setChapterDetail(null);
          setActiveNote(null);
          setDraftContent('');
        }
      }
    } catch (err) {
      pushToast('error', '删除失败', err instanceof Error ? err.message : '操作未成功');
    }
  };

  const handleDeleteBooks = async (slugs: string[]): Promise<boolean> => {
    const uniqueSlugs = Array.from(new Set(slugs));
    if (uniqueSlugs.length === 0) return false;
    if (uniqueSlugs.length === 1) {
      await handleDeleteBook(uniqueSlugs[0]);
      return true;
    }
    if (
      activeBookSlug &&
      uniqueSlugs.includes(activeBookSlug) &&
      (isDirty || isSaving)
    ) {
      pushToast('info', '请先保存当前笔记', '保存完成后再移除资料缓存');
      return false;
    }

    const firstDeleted = books.find((b) => uniqueSlugs.includes(b.slug));
    let deletedCount = 0;
    let lastError = '';
    for (const slug of uniqueSlugs) {
      try {
        await deleteBook(slug, false);
        deletedCount += 1;
      } catch (err) {
        lastError = err instanceof Error ? err.message : '部分资料移除失败';
      }
    }

    if (deletedCount === 0) {
      pushToast('error', '批量移除失败', lastError || '操作未成功');
      return false;
    }

    const [, nextSubjects] = await Promise.all([
      refreshBooks(),
      refreshSubjects(),
    ]);
    void refreshTaxonomy();
    const deletedSet = new Set(uniqueSlugs);
    setExtraRefs((prev) =>
      prev.filter((r) => !r.book_slug || !deletedSet.has(r.book_slug))
    );

    if (
      latestRef.current.activeBookSlug &&
      deletedSet.has(latestRef.current.activeBookSlug)
    ) {
      const sameSubject = firstDeleted
        ? nextSubjects.find(
            (s) => s.name === normalizeSubject(firstDeleted.subject)
          )
        : null;
      if (sameSubject) {
        await loadSubject(sameSubject.name, nextSubjects);
      } else if (nextSubjects.length > 0) {
        await loadSubject(nextSubjects[0].name, nextSubjects);
      } else {
        docLoadSeqRef.current += 1;
        draftRevision.current++;
        setSelectedSubject(null);
        setActiveStandaloneNote(null);
        setActiveBookSlug(null);
        setActiveChapterId(null);
        setChapterDetail(null);
        setActiveNote(null);
        setDraftContent('');
      }
    }

    pushToast(
      'success',
      `已移除 ${deletedCount} 份资料缓存`,
      deletedCount < uniqueSlugs.length && lastError
        ? lastError
        : '已保留对应 Markdown 复习笔记文件'
    );
    return true;
  };

  const handleSplitSupplement = async (
    slug: string,
    supplementId: string
  ): Promise<boolean> => {
    const key = `${slug}:${supplementId}`;
    setSplittingSupplementKey(key);
    try {
      const res = await splitBookSupplement(slug, supplementId);
      setSubjects(res.subjects);
      await refreshBooks().catch(() => {
        setBooks(res.subjects.flatMap((s) => s.books));
      });
      void refreshTaxonomy();
      pushToast(
        'success',
        `已拆出为独立资料《${res.new_book.title}》`,
        `已归入「${normalizeSubject(res.new_book.subject)}」目录`
      );
      return true;
    } catch (err) {
      pushToast(
        'error',
        '拆出失败',
        err instanceof Error ? err.message : '无法拆出该合并文件'
      );
      return false;
    } finally {
      setSplittingSupplementKey(null);
    }
  };

  const handleSaveNote = useCallback(async () => {
    const revision = draftRevision.current;
    if (!activeNote?.filename || isSaving) return;
    if (!activeBookSlug && !selectedSubject) return;

    setIsSaving(true);
    try {
      if (activeBookSlug) {
        const res = await saveNoteContent(
          activeBookSlug,
          activeNote.filename,
          draftContent,
          'before_save'
        );
        if (revision === draftRevision.current) {
          setActiveNote(res.note);
          setDraftContent(res.note.content);
          setIsDirty(false);
        }
        await Promise.all([refreshBooks(), refreshSubjects()]);
        void loadSnapshotsForNote(activeBookSlug, activeNote.filename);
        pushToast(
          'success',
          '笔记已保存',
          res.obsidian_sync
            ? formatObsidianSyncFeedback(res.obsidian_sync)
            : res.note.filename
        );
      } else if (selectedSubject) {
        const saved = await saveSubjectNote(
          selectedSubject,
          activeNote.filename,
          draftContent
        );
        if (revision === draftRevision.current) {
          setActiveNote(saved);
          setDraftContent(saved.content);
          setIsDirty(false);
        }
        await refreshSubjects();
        pushToast('success', '已保存至 Obsidian', saved.filename);
      }
    } catch (err) {
      pushToast('error', '保存笔记失败', err instanceof Error ? err.message : '写入失败');
    } finally {
      setIsSaving(false);
    }
  }, [
    activeBookSlug,
    selectedSubject,
    activeNote?.filename,
    isSaving,
    draftContent,
    refreshBooks,
    refreshSubjects,
    loadSnapshotsForNote,
    pushToast,
  ]);

  const handleRefreshSnapshots = useCallback(async () => {
    await loadSnapshotsForNote(activeBookSlug, activeNote?.filename ?? null);
  }, [activeBookSlug, activeNote?.filename, loadSnapshotsForNote]);

  const handleRollbackSnapshot = useCallback(
    async (snapshotId: string) => {
      const slug = activeBookSlug;
      const filename = activeNote?.filename || activeChapter?.note_filename;
      if (!slug || !filename || !snapshotId) return;

      const revision = draftRevision.current;
      setRollingBackSnapshotId(snapshotId);
      try {
        const res = await rollbackNoteSnapshot(slug, filename, snapshotId);
        if (revision === draftRevision.current) {
          setActiveNote(res.note);
          setDraftContent(res.note.content || '');
          setIsDirty(false);
          setSnapshots(res.snapshots ?? []);
          flashReloaded();
        }
        void refreshBooks();
        void refreshSubjects();
        pushToast(
          'success',
          '已恢复历史快照',
          `${res.note.filename}（当前版本已自动备份）`
        );
      } catch (err) {
        pushToast(
          'error',
          '恢复历史快照失败',
          err instanceof Error ? err.message : '无法回滚该版本'
        );
      } finally {
        setRollingBackSnapshotId(null);
      }
    },
    [
      activeBookSlug,
      activeNote?.filename,
      activeChapter?.note_filename,
      flashReloaded,
      refreshBooks,
      refreshSubjects,
      pushToast,
    ]
  );

  const handleRebuildMoc = async () => {
    const revision = draftRevision.current;
    if (!activeBookSlug) return;
    setIsRebuildingMoc(true);
    try {
      const mocNote = await rebuildMoc(activeBookSlug);
      await Promise.all([refreshBooks(), refreshSubjects()]);
      if (revision === draftRevision.current && !latestRef.current.isDirty && activeNote?.filename === '00-总览-MOC.md') {
        setActiveNote(mocNote);
        setDraftContent(mocNote.content);
        setIsDirty(false);
      }
      pushToast('success', 'MOC 总览索引已刷新', '00-总览-MOC.md 已更新章节进度与概念索引');
    } catch (err) {
      pushToast('error', '刷新 MOC 失败', err instanceof Error ? err.message : '操作失败');
    } finally {
      setIsRebuildingMoc(false);
    }
  };

  const handleSyncObsidian = async (slug?: string) => {
    const targetSlug = slug || activeBookSlug;
    if (!targetSlug) return;
    const isReady = Boolean(obsidianStatus?.connected ?? config?.vault_exists);
    if (!isReady) {
      setSettingsOpen(true);
      pushToast('info', '请先连接本地 Obsidian 仓库');
      return;
    }

    setIsSyncingObsidian(true);
    try {
      const sync = await syncBookToObsidian(targetSlug);
      void refreshSubjects();
      void refreshTaxonomy();
      pushToast(
        'success',
        '已同步并刷新 Obsidian MOC',
        formatObsidianSyncFeedback(sync)
      );
    } catch (err) {
      pushToast(
        'error',
        '同步 Obsidian 失败',
        err instanceof Error ? err.message : '请检查 Vault 路径权限'
      );
    } finally {
      setIsSyncingObsidian(false);
    }
  };

  const handleSaveConfig = async (payload: ConfigUpdatePayload) => {
    const updated = await updateConfig(payload);
    cliChoiceRevision.current++;
    setConfig(updated);
    const [obsStatus, clisRes] = await Promise.all([
      fetchObsidianStatus().catch(() => null),
      fetchAvailableClis(false).catch(() => null),
    ]);
    if (obsStatus) setObsidianStatus(obsStatus);
    if (clisRes) {
      setClis(clisRes.clis ?? []);
      applySelectedCli(
        resolvePreferredCli(
          clisRes.clis ?? [],
          payload.default_cli_agent || clisRes.default_cli || updated.default_cli_agent,
          updated.llm_configured
        )
      );
    }
    if (clisRes?.cli_models || updated.cli_models) {
      setCliModels({
        ...(updated.cli_models ?? {}),
        ...(clisRes?.cli_models ?? {}),
      });
    }
    await Promise.all([refreshSubjects(), refreshBooks(), refreshTaxonomy()]);
    pushToast('success', '配置已保存', '设置已即时生效');
    return updated;
  };

  const showThread = useCallback((id: string, messages: ChatMessage[] = []) => {
    const run = runs.current.get(id);
    setChatMessages(run?.messages ?? failedTurns.current.get(id) ?? messages);
    setStreamingText(run?.text ?? '');
    setLiveTrace(run?.trace ?? null);
    setIsStreaming(!!run);
  }, []);

  const stopThread = useCallback((id: string, notifyServer = true) => {
    const run = runs.current.get(id);
    if (!run) return;
    runs.current.delete(id);
    setRunningIds([...runs.current.keys()]);
    run.controller.abort();
    // Keep whatever was already streamed instead of throwing it away
    const partial = run.text.trim();
    if (partial) {
      const tr = run.trace;
      run.messages = [
        ...run.messages,
        {
          id: `stopped-${makeId()}`,
          role: 'assistant',
          content: run.text,
          stopped: true,
          cli_agent: tr?.cli || undefined,
          cli_label: tr?.label || undefined,
          cli_model: tr?.model || undefined,
          cli_model_label: tr?.modelLabel || undefined,
          tool_events: tr && tr.toolEvents.length > 0
            ? tr.toolEvents.map(ev => ({ ...ev, status: 'done' as const }))
            : undefined,
          context_pack: tr?.contextPack ?? null,
          created_at: new Date().toISOString(),
        },
      ];
    }
    if (activeThreadIdRef.current === id) {
      showThread(id, run.messages.map(m => m.retryImages ? { ...m, retryImages: undefined } : m));
    }
    if (notifyServer) void cancelThreadChat(id).catch(() => {});
  }, [showThread]);

  const handleStopStreaming = useCallback(() => {
    if (activeThreadIdRef.current) stopThread(activeThreadIdRef.current);
  }, [stopThread]);

  const handleSelectThread = useCallback(
    async (threadId: string) => {
      if (!threadId) return;
      if (threadId === activeThreadIdRef.current && !isLoadingThread) return;

      const seq = ++threadLoadSeqRef.current;
      const meta = threads.find((t) => t.id === threadId);
      setIsLoadingThread(true);
      setAttachActiveContext(false);
      setExtraRefs([]);
      setSelectedText('');
      setThreadMode(meta?.mode ?? 'chat');
      setThreadLearningPlan(null);
      setThreadQuestionAnswers({});
      persistActiveThreadId(threadId, meta?.subject);
      showThread(threadId);
      if (runs.current.has(threadId) || failedTurns.current.has(threadId)) {
        setIsLoadingThread(false);
        void fetchThread(threadId)
          .then((record) => {
            if (seq !== threadLoadSeqRef.current) return;
            setThreadMode(record.mode ?? 'chat');
            setThreadLearningPlan(record.learning_plan ?? null);
            setThreadQuestionAnswers(record.question_answers ?? {});
            upsertThreadMeta(record);
          })
          .catch(() => {
            // Non-fatal: keep running/failed view responsive
          });
        return;
      }

      try {
        const record = await fetchThread(threadId);
        if (seq !== threadLoadSeqRef.current) return;
        setChatMessages(record.messages || []);
        setThreadMode(record.mode ?? 'chat');
        setThreadLearningPlan(record.learning_plan ?? null);
        setThreadQuestionAnswers(record.question_answers ?? {});
        upsertThreadMeta(record);
      } catch (err) {
        if (seq !== threadLoadSeqRef.current) return;
        pushToast(
          'error',
          '加载历史对话失败',
          err instanceof Error ? err.message : '无法读取该对话'
        );
      } finally {
        if (seq === threadLoadSeqRef.current) {
          setIsLoadingThread(false);
        }
      }
    },
    [isLoadingThread, threads, showThread, persistActiveThreadId, upsertThreadMeta, pushToast]
  );

  const handleCreateNewThread = useCallback(async () => {
    if (isLoadingThread) return;
    const seq = ++threadLoadSeqRef.current;
    setSelectedText('');
    setExtraRefs([]);
    setAttachActiveContext(false);

    // Avoid spawning duplicate empty threads if already sitting on an empty saved thread
    if (activeThreadIdRef.current !== null && chatMessages.length === 0) {
      return;
    }

    try {
      setIsLoadingThread(true);
      const initialSubject = selectedSubject || activeBook?.subject || '';
      const created = await createThread({ subject: initialSubject, mode: 'chat' });
      upsertThreadMeta(created);
      if (seq !== threadLoadSeqRef.current) return;
      persistActiveThreadId(created.id, created.subject || initialSubject);
      setThreadMode(created.mode ?? 'chat');
      setThreadLearningPlan(created.learning_plan ?? null);
      setThreadQuestionAnswers(created.question_answers ?? {});
      showThread(created.id, created.messages || []);
    } catch (err) {
      pushToast(
        'error',
        '新建对话失败',
        err instanceof Error ? err.message : '无法创建新对话'
      );
    } finally {
      if (seq === threadLoadSeqRef.current) setIsLoadingThread(false);
    }
  }, [
    isLoadingThread,
    showThread,
    chatMessages.length,
    activeBook,
    selectedSubject,
    upsertThreadMeta,
    persistActiveThreadId,
    pushToast,
  ]);

  const handleDeleteThread = useCallback(
    async (threadId: string) => {
      if (!threadId) return;
      stopThread(threadId);
      try {
        await deleteThread(threadId);
        failedTurns.current.delete(threadId);
        const deletedMeta = threads.find((t) => t.id === threadId);
        const remaining = threads.filter((t) => t.id !== threadId);
        setThreads((prev) => prev.filter((t) => t.id !== threadId));

        if (activeThreadIdRef.current === threadId) {
          const targetSubject = normalizeThreadSubject(
            deletedMeta?.subject || latestRef.current.selectedSubject
          );
          const sameSubjectNext = remaining.find(
            (t) =>
              normalizeThreadSubject(t.subject) === targetSubject &&
              (t.message_count ?? 0) > 0
          );
          if (sameSubjectNext) {
            await handleSelectThread(sameSubjectNext.id);
          } else {
            ++threadLoadSeqRef.current;
            setIsLoadingThread(false);
            persistActiveThreadId(null, targetSubject);
            setChatMessages([]);
            setThreadMode('chat');
            setThreadLearningPlan(null);
            setThreadQuestionAnswers({});
          }
        }
        pushToast('info', '已删除对话');
      } catch (err) {
        pushToast(
          'error',
          '删除对话失败',
          err instanceof Error ? err.message : '操作未成功'
        );
      }
    },
    [
      stopThread,
      threads,
      handleSelectThread,
      persistActiveThreadId,
      pushToast,
    ]
  );

  const handleAddExtraRef = useCallback((ref: ExtraContextRef) => {
    const key = getContextRefKey(ref);
    setExtraRefs((prev) => {
      if (prev.some((item) => getContextRefKey(item) === key)) {
        return prev;
      }
      return [...prev, ref];
    });
  }, []);

  const handleRemoveExtraRef = useCallback((ref: ExtraContextRef) => {
    const key = getContextRefKey(ref);
    setExtraRefs((prev) => prev.filter((item) => getContextRefKey(item) !== key));
  }, []);

  const handleSendMessage = async (
    message: string,
    options?: {
      screenshots?: File[];
      selectedTextOverride?: string;
      retryErrorId?: string;
      replaceUserId?: string;
      clientMessageId?: string;
      modeOverride?: ThreadMode;
    }
  ) => {
    if ((recallingThread && recallingThread === activeThreadIdRef.current) || (!activeThreadIdRef.current && creatingDraft) || isLoadingThread || isStreaming || runs.current.has(activeThreadIdRef.current ?? '')) return;
    let sendCli = selectedCliRef.current;
    if (detectingClisRef.current && cliDiscoveryRef.current) {
      await cliDiscoveryRef.current.catch(() => null);
      sendCli = selectedCliRef.current;
    }
    let followSeq = docLoadSeqRef.current;
    const seq = ++threadLoadSeqRef.current;
    const clientMessageId = (options?.clientMessageId || '').trim() || `msg_${makeId()}`;
    if (chatCollapsed) {
      updateChatCollapsed(false);
    }

    const currentSelected = (options?.selectedTextOverride ?? selectedText).trim();

    // Always preserve the active course (`subject`) so the AI can freely browse all
    // slides & Obsidian notes in the current course even when single-file focus is detached.
    // `attachActiveContext === false` ONLY detaches the single focused book/chapter/note.
    const effectiveSubject = selectedSubject || activeBook?.subject || '';
    const attachedBook = attachActiveContext && activeBook && activeChapter ? activeBook : null;
    const attachedChapter =
      attachActiveContext && activeBook && activeChapter ? activeChapter : null;
    const attachedNoteFilename = attachActiveContext
      ? attachedChapter
        ? activeNote?.filename || attachedChapter.note_filename || ''
        : activeNote?.filename || activeStandaloneNote?.filename || ''
      : '';

    const activeDocKey = attachedBook && attachedChapter
      ? getContextRefKey({
          book_slug: attachedBook.slug,
          chapter_id: attachedChapter.chapter_id,
        })
      : attachActiveContext && !activeBook && activeStandaloneNote && selectedSubject
      ? getContextRefKey({
          subject: selectedSubject,
          filename: activeStandaloneNote.filename,
        })
      : null;

    const cleanedExtraRefs: ExtraContextRef[] = extraRefs
      .filter((ref) => !(activeDocKey && getContextRefKey(ref) === activeDocKey))
      .map((ref) => {
        const entry: ExtraContextRef = {};
        if (ref.kind) entry.kind = ref.kind;
        if (ref.supplement_id) entry.supplement_id = ref.supplement_id;
        if (ref.book_slug) entry.book_slug = ref.book_slug;
        if (ref.chapter_id) entry.chapter_id = ref.chapter_id;
        if (ref.subject) entry.subject = ref.subject;
        if (ref.filename) entry.filename = ref.filename;
        if (ref.label) entry.label = ref.label;
        return entry;
      });

    const effectiveMode: ThreadMode = options?.modeOverride ?? threadMode;
    // Auto-create a persistent thread on first message if starting from clean draft state
    let targetThreadId = activeThreadIdRef.current;
    if (!targetThreadId) {
      setCreatingDraft(true);
      try {
        const created = await createThread({ subject: effectiveSubject, mode: effectiveMode });
        targetThreadId = created.id;
        upsertThreadMeta(created);
        if (seq === threadLoadSeqRef.current) {
          persistActiveThreadId(created.id, created.subject || effectiveSubject);
          setThreadMode(created.mode ?? effectiveMode);
          setThreadLearningPlan(created.learning_plan ?? null);
          setThreadQuestionAnswers(created.question_answers ?? {});
        }
      } catch (err) {
        pushToast(
          'error',
          '创建对话失败',
          err instanceof Error ? err.message : '无法初始化新对话'
        );
        return;
      } finally {
        setCreatingDraft(false);
      }
    }

    const optimisticUser: ChatMessage = {
      id: clientMessageId,
      screenshot_count: options?.screenshots?.length,
      retryImages: options?.screenshots,
      role: 'user',
      content: message,
      selected_text: currentSelected,
      created_at: new Date().toISOString(),
    };

    const chosenDriver = clis.find((c) => c.id === sendCli);
    const resolvedModel = resolveDriverModel(chosenDriver, cliModels, config);
    const initialCliLabel = chosenDriver
      ? getPillCliLabel(chosenDriver)
      : getPillCliLabelById(sendCli, sendCli);
    const initialModelId = resolvedModel.effectiveModelId;
    const initialModelLabel = resolvedModel.pillLabel;
    const initialDisplayTarget = formatCliWithModel(initialCliLabel, initialModelLabel);

    const optimisticMessages = (() => {
      const prev = chatMessages;
      let next = prev;
      if (options?.retryErrorId || options?.replaceUserId) {
        next = prev.filter(
          (m) => m.id !== options.retryErrorId && m.id !== options.replaceUserId
        );
        // Clean up any trailing blank error or legacy empty assistant messages on retry
        while (next.length > 0) {
          const last = next[next.length - 1];
          const isTrailingBlankAssistant =
            last.role === 'assistant' &&
            !last.content?.trim() &&
            !last.terminal_prompt &&
            !last.note_updated_on_disk;
          if (isTrailingBlankAssistant) {
            next = next.slice(0, -1);
          } else {
            break;
          }
        }
      }
      return [...next, optimisticUser];
    })();

    const traceAcc: LiveCliTrace = {
      cli: sendCli,
      label: initialCliLabel,
      model: initialModelId || null,
      modelLabel: initialModelLabel || null,
      sessionId: null,
      resumed: false,
      phase: 'starting',
      phaseLabel:
        sendCli === 'manual'
          ? '正在生成终端 Skill 协作指令卡…'
          : `正在调用 ${initialDisplayTarget}…`,
      toolEvents: [],
      fileChangedFilename: null,
      contextPack: null,
      snapshotId: null,
    };

    const controller = new AbortController();
    const run = {
      controller, messages: optimisticMessages, text: '',
      trace: sendCli === 'manual' ? null : { ...traceAcc } as LiveCliTrace | null,
    };
    failedTurns.current.delete(targetThreadId);
    runs.current.set(targetThreadId, run);
    setThreads(prev => sortThreadsDesc(prev.map(t => t.id === targetThreadId ? {
      ...t,
      title: t.title === '新对话' ? message.slice(0, 32) : t.title,
      updated_at: optimisticUser.created_at,
      message_count: run.messages.length,
    } : t)));
    setRunningIds([...runs.current.keys()]);
    const isStillActiveThread = () =>
      !controller.signal.aborted && activeThreadIdRef.current === targetThreadId;
    if (isStillActiveThread()) {
      showThread(targetThreadId);
      if (options?.selectedTextOverride === undefined) setSelectedText('');
    }
    const updateMessages = (update: (prev: ChatMessage[]) => ChatMessage[]) => {
      run.messages = update(run.messages);
      if (isStillActiveThread()) setChatMessages(run.messages);
    };
    const publishTrace = () => {
      run.trace = { ...traceAcc, toolEvents: [...traceAcc.toolEvents] };
      if (isStillActiveThread()) setLiveTrace(run.trace);
    };

    let fileChangedDuringRun = false;
    let streamCompleted = false;
    let inlineErrorId: string | null = null;

    const appendInlineError = (rawDetail: string) => {
      if (controller.signal.aborted) return;
      const cleanDetail = (rawDetail || '').trim() || '执行过程中发生未知错误，请点击重试。';
      const errId = inlineErrorId ?? `error-${makeId()}`;
      inlineErrorId = errId;
      const runtimeDriver = clis.find((c) => c.id === traceAcc.cli) ?? chosenDriver;
      const errModel =
        traceAcc.model || (sendCli !== 'manual' ? initialModelId || undefined : undefined);
      const errModelLabel =
        traceAcc.modelLabel ||
        (errModel
          ? lookupModelOptionLabel(runtimeDriver, errModel)
          : sendCli !== 'manual'
          ? initialModelLabel || undefined
          : undefined);
      const errorMessage: ChatMessage = {
        id: errId,
        role: 'assistant',
        // Keep the partial answer above the error card
        content: run.text.trim() ? run.text : '',
        error: cleanDetail,
        cli_agent: sendCli !== 'manual' ? traceAcc.cli : undefined,
        cli_label: sendCli !== 'manual' ? traceAcc.label : undefined,
        cli_model: errModel,
        cli_model_label: errModelLabel,
        tool_events:
          traceAcc.toolEvents.length > 0
            ? traceAcc.toolEvents.map((ev) => ({ ...ev, status: 'done' }))
            : undefined,
        context_pack: traceAcc.contextPack ?? null,
        created_at: new Date().toISOString(),
      };

      updateMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === errId);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = errorMessage;
          return copy;
        }
        return [...prev, errorMessage];
      });
    };

    const upsertAssistantMessage = (incoming?: ChatMessage) => {
      if (!incoming || controller.signal.aborted) return;
      const resolvedMsgModel =
        incoming.cli_model ||
        incoming.model ||
        (sendCli !== 'manual' ? traceAcc.model || undefined : undefined);
      const resolvedMsgModelLabel =
        incoming.cli_model_label ||
        incoming.model_label ||
        (sendCli !== 'manual' ? traceAcc.modelLabel || undefined : undefined);
      const enriched: ChatMessage = {
        ...incoming,
        cli_agent: incoming.cli_agent || (sendCli !== 'manual' ? traceAcc.cli : undefined),
        cli_label: incoming.cli_label || (sendCli !== 'manual' ? traceAcc.label : undefined),
        cli_model: resolvedMsgModel,
        cli_model_label: resolvedMsgModelLabel,
        tool_events:
          incoming.tool_events && incoming.tool_events.length > 0
            ? incoming.tool_events
            : traceAcc.toolEvents.length > 0
            ? traceAcc.toolEvents
            : undefined,
        note_updated_on_disk: Boolean(incoming.note_updated_on_disk || fileChangedDuringRun),
        context_pack: incoming.context_pack ?? traceAcc.contextPack ?? null,
        snapshot_id: incoming.snapshot_id ?? traceAcc.snapshotId ?? null,
      };

      updateMessages((prev) => {
        const base = inlineErrorId ? prev.filter((m) => m.id !== inlineErrorId) : prev;
        const idx = base.findIndex((m) => m.id === enriched.id);
        if (idx >= 0) {
          const copy = [...base];
          copy[idx] = enriched;
          return copy;
        }
        return [...base, enriched];
      });
      inlineErrorId = null;
    };

    try {
      await streamThreadChat(
        targetThreadId,
        {
          message,
          selected_text: currentSelected,
          cli_agent: sendCli,
          cli_model: initialModelId,
          subject: effectiveSubject,
          book_slug: attachedBook?.slug || '',
          chapter_id: attachedChapter?.chapter_id || '',
          note_filename: attachedNoteFilename,
          attach_active_context: attachActiveContext,
          extra_refs: cleanedExtraRefs,
          screenshots: await Promise.all((options?.screenshots ?? []).map(file =>
            new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(new Error('读取截图失败，请重新选择'));
              reader.readAsDataURL(file);
            })
          )),
          client_message_id: clientMessageId,
          mode: effectiveMode,
        },
        {
          onCliMeta: (meta: CliMetaEvent) => {
            const nextCli = meta.cli || traceAcc.cli;
            const runtimeDriver = clis.find((c) => c.id === nextCli) ?? chosenDriver;
            traceAcc.cli = nextCli;
            traceAcc.label = getPillCliLabelById(nextCli, meta.label || traceAcc.label);

            const incomingModel = (meta.model || meta.cli_model || '').trim();
            const incomingModelLabel = (meta.model_label || meta.cli_model_label || '').trim();
            if (incomingModel) {
              traceAcc.model = incomingModel;
            }
            if (incomingModelLabel) {
              traceAcc.modelLabel = incomingModelLabel;
            } else if (incomingModel) {
              traceAcc.modelLabel = lookupModelOptionLabel(runtimeDriver, incomingModel);
            }

            if (meta.session_id !== undefined) {
              traceAcc.sessionId = meta.session_id ?? traceAcc.sessionId;
            }
            traceAcc.resumed = Boolean(meta.resumed || traceAcc.resumed);
            if (meta.context_pack) {
              traceAcc.contextPack = meta.context_pack;
            }
            if (meta.snapshot_id) {
              traceAcc.snapshotId = meta.snapshot_id;
            }

            const displayTarget = formatCliWithModel(
              traceAcc.label,
              traceAcc.modelLabel || traceAcc.model
            );
            if (traceAcc.phase === 'starting' || traceAcc.phase === 'thinking') {
              traceAcc.phaseLabel = traceAcc.resumed
                ? `已续接 ${displayTarget} 会话，正在处理…`
                : `正在调用 ${displayTarget}…`;
            }
            publishTrace();
          },
          onStatus: (st: { phase: string; label: string }) => {
            traceAcc.phase = st.phase || traceAcc.phase;
            if (st.label) {
              traceAcc.phaseLabel = st.label;
            }
            publishTrace();
          },
          onToolEvent: (ev: CliToolEvent) => {
            traceAcc.toolEvents = mergeToolEvent(traceAcc.toolEvents, ev);
            if (ev.status === 'running' && ev.summary) {
              traceAcc.phase = 'tool';
              traceAcc.phaseLabel = `${traceAcc.label}：${ev.summary}`;
            }
            publishTrace();
          },
          onToken: (delta: string) => {
            run.text += delta;
            if (isStillActiveThread()) setStreamingText(run.text);
          },
          onTerminalPrompt: ({ message: assistantMsg }: { prompt: string; message: ChatMessage }) => {
            streamCompleted = true;
            upsertAssistantMessage(assistantMsg);
          },
          onFileChanged: (ev) => {
            fileChangedDuringRun = true;
            const changedFilename = ev.filename || '';
            traceAcc.fileChangedFilename = changedFilename;
            if (ev.snapshot_id) {
              traceAcc.snapshotId = ev.snapshot_id;
            }
            publishTrace();

            const cur = latestRef.current;
            if (!canFollowFileChange(isStillActiveThread(), cur.isDirty, followSeq, docLoadSeqRef.current)) {
              if (cur.isDirty) pushToast('info', 'AI 已更新磁盘文件', '已保留当前草稿，保存前请核对文件变化');
              return;
            }
            const changedSubject =
              ev.subject && ev.subject !== '__general__'
                ? ev.subject
                : cur.selectedSubject;

            // Resolve whether the modified/created file belongs to a parsed book/slide or standalone Obsidian note
            let targetBook: BookSummary | undefined;
            if (ev.book_slug) {
              targetBook = cur.books.find((b) => b.slug === ev.book_slug);
            }
            if (!ev.book_slug && changedFilename) {
              if (cur.activeBookSlug) {
                const currentBook = cur.books.find((b) => b.slug === cur.activeBookSlug);
                if (
                  currentBook && (!changedSubject || normalizeSubject(currentBook.subject) === changedSubject) &&
                  (currentBook.chapters.some((ch) => ch.note_filename === changedFilename) ||
                    changedFilename === '00-总览-MOC.md')
                ) {
                  targetBook = currentBook;
                }
              }
              if (!targetBook) {
                targetBook = cur.books.find(
                  (b) =>
                    (!changedSubject || normalizeSubject(b.subject) === changedSubject) &&
                    b.chapters.some((ch) => ch.note_filename === changedFilename)
                );
              }
            }

            const targetBookSlug = ev.book_slug || targetBook?.slug || '';
            const liveSeq = ++docLoadSeqRef.current;
            followSeq = liveSeq;
            draftRevision.current++;

            if (targetBookSlug) {
              const matchedChapter =
                targetBook?.chapters.find((ch) => ch.note_filename === changedFilename) ??
                (!changedFilename ? targetBook?.chapters[0] : null) ??
                null;
              const resolvedFilename =
                changedFilename || matchedChapter?.note_filename || cur.activeNoteFilename || '';

              if (targetBook) {
                setSelectedSubject(normalizeSubject(targetBook.subject));
              } else if (changedSubject) {
                setSelectedSubject(changedSubject);
              }
              setActiveStandaloneNote(null);
              setActiveBookSlug(targetBookSlug);
              setActiveChapterId(matchedChapter?.chapter_id ?? null);
              if (!matchedChapter || targetBookSlug !== cur.activeBookSlug ||
                  matchedChapter.chapter_id !== cur.activeChapterId) setChapterDetail(null);
              setActiveNote((prev) => ({
                book_slug: targetBookSlug,
                filename: resolvedFilename,
                path: ev.path || prev?.path || '',
                exists: true,
                content: ev.content,
                frontmatter: prev?.book_slug === targetBookSlug ? prev.frontmatter : {},
                updated_at: new Date().toISOString(),
              }));
              setDraftContent(ev.content);
              setIsDirty(false);
              setCanvasViewMode('preview');
              flashReloaded();

              // If AI modified a different book/chapter than currently open, refresh its slide metadata without disturbing chat
              if (
                matchedChapter &&
                (targetBookSlug !== cur.activeBookSlug ||
                  matchedChapter.chapter_id !== cur.activeChapterId)
              ) {
                void fetchChapterBundle(targetBookSlug, matchedChapter.chapter_id)
                  .then((bundle) => {
                    if (
                      docLoadSeqRef.current === liveSeq &&
                      latestRef.current.activeBookSlug === targetBookSlug
                    ) {
                      setChapterDetail(bundle.chapter);
                    }
                  })
                  .catch(() => {
                    // ignore
                  });
              }

              void refreshBooks();
              void refreshSubjects();
              if (resolvedFilename) {
                void loadSnapshotsForNote(targetBookSlug, resolvedFilename);
              }
            } else {
              // Standalone or subject-level Obsidian note created/updated
              setActiveBookSlug(null);
              setActiveChapterId(null);
              setChapterDetail(null);
              setSnapshots([]);
              setActiveNote({
                book_slug: '',
                filename: changedFilename,
                path: ev.path || '',
                exists: true,
                content: ev.content,
                frontmatter: {},
                updated_at: new Date().toISOString(),
              });
              setDraftContent(ev.content);
              setIsDirty(false);
              setCanvasViewMode('preview');
              flashReloaded();

              if (changedSubject) {
                setSelectedSubject(changedSubject);
                const expectedMoc = `00-${changedSubject}-MOC.md`;
                if (changedFilename && changedFilename !== expectedMoc) {
                  const configuredSubdir =
                    obsidianStatus?.configured_subdir ||
                    config?.obsidian_subdir ||
                    'AI复习笔记';
                  setActiveStandaloneNote({
                    filename: changedFilename,
                    rel_path: `${configuredSubdir}/${changedSubject}/${changedFilename}`,
                    updated_at: new Date().toISOString(),
                    size: ev.content.length,
                  });
                } else {
                  setActiveStandaloneNote(null);
                }
              }

              void refreshBooks();
              void refreshSubjects().then((freshSubjects) => {
                if (docLoadSeqRef.current !== liveSeq) return;
                if (changedSubject && changedFilename) {
                  const dir = freshSubjects.find((s) => s.name === changedSubject);
                  const matched = dir?.standalone_notes.find(
                    (n) => n.filename === changedFilename
                  );
                  if (matched) {
                    setActiveStandaloneNote(matched);
                  }
                }
              });
            }
          },
          onDone: ({
            message: assistantMsg,
            note_updated_on_disk,
            snapshot_id,
            context_pack,
            model: doneModel,
            model_label: doneModelLabel,
            cli_model: doneCliModel,
            cli_model_label: doneCliModelLabel,
            thread: doneThread,
            learning_plan: doneLearningPlan,
          }) => {
            if (controller.signal.aborted) return;
            streamCompleted = true;
            const receivedFileChangedEvent = fileChangedDuringRun;
            if (note_updated_on_disk) {
              fileChangedDuringRun = true;
            }
            if (snapshot_id) {
              traceAcc.snapshotId = snapshot_id;
            }
            if (context_pack) {
              traceAcc.contextPack = context_pack;
            }
            const runtimeDriver = clis.find((c) => c.id === traceAcc.cli) ?? chosenDriver;
            const finalModel =
              assistantMsg?.cli_model ||
              assistantMsg?.model ||
              doneCliModel ||
              doneModel ||
              traceAcc.model ||
              undefined;
            const finalModelLabel =
              assistantMsg?.cli_model_label ||
              assistantMsg?.model_label ||
              doneCliModelLabel ||
              doneModelLabel ||
              (finalModel
                ? lookupModelOptionLabel(runtimeDriver, finalModel)
                : traceAcc.modelLabel || undefined);

            if (assistantMsg) {
              upsertAssistantMessage({
                ...assistantMsg,
                cli_model: finalModel,
                cli_model_label: finalModelLabel,
                note_updated_on_disk: Boolean(
                  assistantMsg?.note_updated_on_disk ||
                    note_updated_on_disk ||
                    fileChangedDuringRun
                ),
                snapshot_id: snapshot_id ?? assistantMsg?.snapshot_id ?? traceAcc.snapshotId ?? null,
                context_pack:
                  context_pack ?? assistantMsg?.context_pack ?? traceAcc.contextPack ?? null,
              });
            }

            if (doneThread) {
              upsertThreadMeta(doneThread);
              if (isStillActiveThread() && doneThread.mode) {
                setThreadMode(doneThread.mode);
              }
              if (isStillActiveThread() && doneThread.teach_phase) {
                setThreadTeachPhase(doneThread.teach_phase);
              }
            } else {
              void fetchThreads()
                .then((list) => setThreads(sortThreadsDesc(list)))
                .catch(() => {
                  // ignore
                });
            }
            if (isStillActiveThread() && doneLearningPlan) {
              setThreadLearningPlan(doneLearningPlan);
              setThreadTeachPhase('teaching');
            }
            const memSubject = (effectiveSubject || '').trim() || '__general__';
            void fetchSubjectMemory(memSubject)
              .then((freshMem) => {
                const curSubj = (latestRef.current.selectedSubject || '').trim() || '__general__';
                if (curSubj === memSubject) {
                  setSubjectMemory(freshMem);
                }
              })
              .catch(() => {});

            if (isStillActiveThread()) {
              setStreamingText('');
              setLiveTrace(null);
            }

            if (note_updated_on_disk || receivedFileChangedEvent) {
              void refreshBooks();
              void refreshSubjects();
              const cur = latestRef.current;
              if (!receivedFileChangedEvent && canFollowFileChange(isStillActiveThread(), cur.isDirty, followSeq, docLoadSeqRef.current)) {
                if (cur.activeBookSlug && cur.activeNoteFilename) {
                  const seqAtFetch = docLoadSeqRef.current;
                  const targetBookSlug = cur.activeBookSlug;
                  const targetNoteFilename = cur.activeNoteFilename;
                  void loadSnapshotsForNote(targetBookSlug, targetNoteFilename);
                  void fetchNote(targetBookSlug, targetNoteFilename)
                    .then((fresh) => {
                      if (
                        latestRef.current.isDirty || !isStillActiveThread() ||
                        docLoadSeqRef.current !== seqAtFetch ||
                        latestRef.current.activeBookSlug !== targetBookSlug ||
                        latestRef.current.activeNoteFilename !== targetNoteFilename
                      ) {
                        return;
                      }
                      setActiveNote(fresh);
                      setDraftContent(fresh.content || '');
                      setIsDirty(false);
                      if (fresh.exists && fresh.content.trim()) {
                        setCanvasViewMode((prev) =>
                          prev === 'source' ? 'preview' : prev
                        );
                      }
                      flashReloaded();
                    })
                    .catch(() => {
                      // ignore
                    });
                } else if (cur.selectedSubject && cur.activeNoteFilename) {
                  const seqAtFetch = docLoadSeqRef.current;
                  const targetSubject = cur.selectedSubject;
                  const targetNoteFilename = cur.activeNoteFilename;
                  void fetchSubjectNote(targetSubject, targetNoteFilename)
                    .then((fresh) => {
                      if (
                        latestRef.current.isDirty || !isStillActiveThread() ||
                        docLoadSeqRef.current !== seqAtFetch ||
                        latestRef.current.activeBookSlug !== null ||
                        latestRef.current.selectedSubject !== targetSubject ||
                        latestRef.current.activeNoteFilename !== targetNoteFilename
                      ) {
                        return;
                      }
                      setActiveNote(fresh);
                      setDraftContent(fresh.content || '');
                      setIsDirty(false);
                      if (fresh.exists && fresh.content.trim()) {
                        setCanvasViewMode((prev) =>
                          prev === 'source' ? 'preview' : prev
                        );
                      }
                      flashReloaded();
                    })
                    .catch(() => {
                      // ignore
                    });
                }
              }
            }
          },
          onError: (detail: string) => {
            const messageDetail = (detail || '').trim() || '执行过程中发生未知错误';
            pushToast('error', 'AI 对话出错', messageDetail);
            appendInlineError(messageDetail);
          },
        },
        controller.signal
      );

      if (!controller.signal.aborted && !streamCompleted && !inlineErrorId) {
        const fallbackDetail = '流式连接提前结束，未收到完整回复，请点击重试。';
        pushToast('error', 'AI 对话中断', fallbackDetail);
        appendInlineError(fallbackDetail);
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const rawMsg = err instanceof Error ? err.message.trim() : '';
        const isGenericNetworkDrop = /^(network error|failed to fetch|load failed)$/i.test(rawMsg);
        const messageDetail = isGenericNetworkDrop
          ? '连接在回答过程中中断（network error）：可能是后端 `study serve --reload` 触发了热重载，或长会话空闲断流。可点击重试，或新建对话减少上下文压力。'
          : rawMsg || '网络请求中断，请检查本地服务是否正常运行';
        pushToast('error', '发送失败', messageDetail);
        appendInlineError(messageDetail);
      }
    } finally {
      if (runs.current.get(targetThreadId) === run) {
        runs.current.delete(targetThreadId);
        setRunningIds([...runs.current.keys()]);
        if (inlineErrorId) {
          failedTurns.current.set(targetThreadId, run.messages);
        } else if (streamCompleted) {
          run.messages = run.messages.map(m => m.id === optimisticUser.id ? { ...m, retryImages: undefined } : m);
        }
        if (isStillActiveThread()) showThread(targetThreadId, run.messages);
      }
    }
  };

  const handleRecallMessage = async (message: ChatMessage): Promise<boolean> => {
    const id = activeThreadId;
    const lastUser = [...chatMessages].reverse().find(m => m.role === 'user');
    if (!id || !lastUser || recallingThread || isLoadingThread) return false;
    const later = lastUser.id !== message.id;
    const scope = later ? '将撤回这条消息和之后的全部问答。' : '将撤回这条消息和本轮回复。';
    if (!window.confirm(scope + (isStreaming ? '当前生成也会停止。' : '') +
      '\n原文会回到输入框，已写入笔记的修改会保留。')) return false;
    setRecallingThread(id);
    try {
      const saved = await recallTurn(id, message.id, lastUser.id);
      stopThread(id, false);
      failedTurns.current.delete(id);
      upsertThreadMeta(saved);
      if (activeThreadIdRef.current === id) {
        ++threadLoadSeqRef.current;
        setIsLoadingThread(false);
        setThreadQuestionAnswers(saved.question_answers ?? {});
        setThreadLearningPlan(saved.learning_plan ?? null);
        showThread(id, saved.messages);
        if (message.selected_text) setSelectedText(message.selected_text);
      }
      pushToast('success', '已撤回，原文已放回输入框',
        message.screenshot_count ? '临时截图需要重新添加' : undefined);
      return true;
    } catch (err) {
      pushToast('error', '撤回失败', err instanceof Error ? err.message : '请重试');
      return false;
    } finally {
      setRecallingThread(null);
    }
  };

  const activeMemorySubject = useMemo(
    () => (selectedSubject || activeBook?.subject || '').trim() || '__general__',
    [selectedSubject, activeBook?.subject]
  );

  useEffect(() => {
    let cancelled = false;
    void fetchSubjectMemory(activeMemorySubject)
      .then((mem) => {
        if (!cancelled) setSubjectMemory(mem);
      })
      .catch(() => {
        if (!cancelled) setSubjectMemory(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeMemorySubject]);

  // Keep teachPhase aligned with active thread metadata & plan
  useEffect(() => {
    const activeMeta = threads.find((t) => t.id === activeThreadId);
    if (threadLearningPlan) {
      setThreadTeachPhase('teaching');
    } else if (activeMeta?.teach_phase) {
      setThreadTeachPhase(activeMeta.teach_phase);
    } else {
      setThreadTeachPhase('probing');
    }
  }, [activeThreadId, threads, threadLearningPlan]);

  const handleChangeThreadMode = useCallback(
    async (nextMode: ThreadMode) => {
      setThreadMode(nextMode);
      const id = activeThreadIdRef.current;
      if (!id) return;
      try {
        const meta = await updateThreadMode(id, nextMode);
        upsertThreadMeta(meta);
        if (activeThreadIdRef.current === id) {
          setThreadMode(meta.mode ?? nextMode);
          if (meta.teach_phase) {
            setThreadTeachPhase(meta.teach_phase);
          }
        }
      } catch (err) {
        pushToast(
          'error',
          '切换学习模式失败',
          err instanceof Error ? err.message : '操作未成功'
        );
      }
    },
    [upsertThreadMeta, pushToast]
  );

  const handleChangeTeachPhase = useCallback(
    async (nextPhase: TeachPhase) => {
      setThreadTeachPhase(nextPhase);
      const id = activeThreadIdRef.current;
      if (!id) return;
      try {
        const meta = await updateThreadPhase(id, nextPhase);
        upsertThreadMeta(meta);
        if (activeThreadIdRef.current === id && meta.teach_phase) {
          setThreadTeachPhase(meta.teach_phase);
        }
        pushToast(
          'info',
          nextPhase === 'teaching' ? '已跳过摸底，进入单步讲授' : '已切换为摸底定位阶段'
        );
      } catch (err) {
        pushToast(
          'error',
          '切换教学阶段失败',
          err instanceof Error ? err.message : '操作未成功'
        );
      }
    },
    [upsertThreadMeta, pushToast]
  );

  const handleResolveReviewItem = useCallback(
    async (itemId: string) => {
      try {
        const mem = await resolveSubjectReviewItem(activeMemorySubject, itemId);
        setSubjectMemory(mem);
      } catch (err) {
        pushToast(
          'error',
          '更新错题状态失败',
          err instanceof Error ? err.message : '请重试'
        );
      }
    },
    [activeMemorySubject, pushToast]
  );

  const handleDeleteMemoryConcept = useCallback(
    async (conceptId: string) => {
      try {
        const mem = await deleteSubjectConcept(activeMemorySubject, conceptId);
        setSubjectMemory(mem);
      } catch (err) {
        pushToast(
          'error',
          '移除概念记录失败',
          err instanceof Error ? err.message : '请重试'
        );
      }
    },
    [activeMemorySubject, pushToast]
  );

  const handleClearSubjectMemory = useCallback(async () => {
    try {
      const mem = await clearSubjectMemory(activeMemorySubject);
      setSubjectMemory(mem);
      pushToast('info', '已清空当前学科学习画像');
    } catch (err) {
      pushToast(
        'error',
        '清空学习画像失败',
        err instanceof Error ? err.message : '请重试'
      );
    }
  }, [activeMemorySubject, pushToast]);

  const handleSubmitQuestionAnswer = useCallback(
    async (
      questionKey: string,
      answer: PersistedQuestionAnswer,
      followupText?: string
    ) => {
      setThreadQuestionAnswers((prev) => ({ ...prev, [questionKey]: answer }));
      const id = activeThreadIdRef.current;
      if (id) {
        try {
          const { thread: saved, memory: updatedMem } = await saveThreadAnswer(
            id,
            questionKey,
            answer
          );
          upsertThreadMeta(saved);
          if (updatedMem) {
            setSubjectMemory(updatedMem);
          }
          if (activeThreadIdRef.current === id) {
            setThreadQuestionAnswers(saved.question_answers ?? {});
            if (saved.learning_plan) {
              setThreadLearningPlan(saved.learning_plan);
            }
          }
        } catch (err) {
          pushToast(
            'error',
            '保存作答记录失败',
            err instanceof Error ? err.message : '作答仍保留在当前视图中'
          );
        }
      }
      if (followupText && followupText.trim()) {
        await handleSendMessage(followupText.trim());
      }
    },
    [upsertThreadMeta, pushToast, handleSendMessage]
  );

  const handlePracticeAction = useCallback(
    async (
      questionKey: string,
      followupText: string,
      concludeAnswer?: PersistedQuestionAnswer
    ) => {
      if (concludeAnswer) {
        setThreadQuestionAnswers((prev) => ({ ...prev, [questionKey]: concludeAnswer }));
        const id = activeThreadIdRef.current;
        if (id) {
          try {
            const { thread: saved, memory: updatedMem } = await saveThreadAnswer(
              id,
              questionKey,
              concludeAnswer
            );
            upsertThreadMeta(saved);
            if (updatedMem) {
              setSubjectMemory(updatedMem);
            }
            if (activeThreadIdRef.current === id) {
              setThreadQuestionAnswers(saved.question_answers ?? {});
              if (saved.learning_plan) {
                setThreadLearningPlan(saved.learning_plan);
              }
            }
          } catch {
            // Non-fatal: still proceed with follow-up prompt
          }
        }
      }
      if (followupText && followupText.trim()) {
        await handleSendMessage(followupText.trim());
      }
    },
    [upsertThreadMeta, handleSendMessage]
  );

  const handleFocusPlanNode = useCallback(
    (node: { id: string; title: string }) => {
      void handleSendMessage(formatPlanNodeFocusMessage(node));
    },
    [handleSendMessage]
  );

  const handleRetryMessage = async (errorMessageId: string) => {
    if ((recallingThread && recallingThread === activeThreadIdRef.current) || (!activeThreadIdRef.current && creatingDraft) || isLoadingThread || isStreaming || runs.current.has(activeThreadIdRef.current ?? '')) return;
    const errIdx = chatMessages.findIndex((m) => m.id === errorMessageId);
    if (errIdx < 0) return;

    let userIdx = -1;
    for (let i = errIdx - 1; i >= 0; i -= 1) {
      if (chatMessages[i].role === 'user' && chatMessages[i].content.trim()) {
        userIdx = i;
        break;
      }
    }
    if (userIdx < 0) return;

    const targetUser = chatMessages[userIdx];
    const onlyBlankErrorsAfterUser = chatMessages
      .slice(userIdx + 1)
      .every(
        (m) =>
          m.role === 'assistant' &&
          !m.content?.trim() &&
          !m.terminal_prompt &&
          !m.note_updated_on_disk
      );

    if (targetUser.screenshot_count && !targetUser.retryImages) {
      pushToast('info', '临时截图已清除，请重新附图发送');
      return;
    }
    await handleSendMessage(targetUser.content, {
      screenshots: targetUser.retryImages,
      selectedTextOverride: targetUser.selected_text ?? '',
      retryErrorId: errorMessageId,
      replaceUserId: onlyBlankErrorsAfterUser ? targetUser.id : undefined,
      clientMessageId: `retry_${makeId()}`,
    });
  };

  const handleApplyCanvasMarkdown = async (markdown: string) => {
    const revision = draftRevision.current;
    if (isSaving || (isDirty && !window.confirm('应用内容将覆盖未保存的修改，继续吗？'))) return;
    if (activeBookSlug) {
      const targetFilename = activeNote?.filename;
      if (!targetFilename) return;
      setIsSaving(true);
      try {
        const res = await saveNoteContent(
          activeBookSlug,
          targetFilename,
          markdown,
          'before_canvas_apply'
        );
        if (revision === draftRevision.current) {
          setActiveNote(res.note);
          setDraftContent(res.note.content);
          setIsDirty(false);
          setCanvasViewMode('preview');
        }
        await Promise.all([refreshBooks(), refreshSubjects()]);
        void loadSnapshotsForNote(activeBookSlug, targetFilename);
        pushToast('success', '已应用并保存到中间 Canvas', targetFilename);
      } catch (err) {
        pushToast(
          'error',
          '应用到 Canvas 失败',
          err instanceof Error ? err.message : '写入笔记出错'
        );
      } finally {
        setIsSaving(false);
      }
      return;
    }

    if (selectedSubject) {
      const targetFilename =
        activeNote?.filename ||
        activeSubjectDir?.moc_filename ||
        `00-${selectedSubject}-MOC.md`;
      setIsSaving(true);
      try {
        const saved = await saveSubjectNote(selectedSubject, targetFilename, markdown);
        if (revision === draftRevision.current) {
          setActiveNote(saved);
          setDraftContent(saved.content);
          setIsDirty(false);
          setCanvasViewMode('preview');
        }
        await refreshSubjects();
        pushToast('success', '已应用并保存到 Obsidian', targetFilename);
      } catch (err) {
        pushToast(
          'error',
          '应用到 Canvas 失败',
          err instanceof Error ? err.message : '写入笔记出错'
        );
      } finally {
        setIsSaving(false);
      }
    }
  };

  const handleWikilinkClickImpl = (rawTarget: string) => {
    const [path, fragment = ''] = rawTarget.split('#', 2);
    const target = findDocument(path.trim(), subjects, selectedSubject, activeBook?.slug);
    if (target === 'ambiguous') {
      pushToast('info', '有多份同名文档', '请在链接中注明学科和目录，或从左侧选择文档。');
      return;
    }
    if (target) {
      switch (target.kind) {
        case 'subject': void loadSubject(target.name); break;
        case 'standalone': void loadStandaloneNote(target.name, target.note, fragment); break;
        case 'chapter': void loadChapter(target.slug, target.id, undefined, 'note', fragment); break;
        case 'source': void loadChapter(target.slug, target.id, undefined, 'source'); break;
        case 'moc': void loadMoc(target.slug); break;
      }
      return;
    }
    // Short Obsidian links can omit the chapter number within the current book.
    const short = path.trim();
    if (activeBook && short && !/[\/]/.test(short) && !/\.(md|pdf|pptx?)$/i.test(short)) {
      const candidates = activeBook.chapters.filter(ch => {
        const stem = ch.note_filename.replace(/\.md$/i, '');
        return stem && (stem.endsWith(short) || short.endsWith(stem));
      });
      if (candidates.length === 1) {
        void loadChapter(activeBook.slug, candidates[0].chapter_id, undefined, 'note', fragment);
        return;
      }
    }
    pushToast('info', '工作台中未找到文档', short.split('/').pop() || rawTarget);
  };
  const handleWikilinkClickRef = useRef(handleWikilinkClickImpl);
  handleWikilinkClickRef.current = handleWikilinkClickImpl;

  const handleWikilinkClick = useCallback((rawTarget: string) => {
    updateChatMaximized(false);
    handleWikilinkClickRef.current(rawTarget);
  }, [updateChatMaximized]);

  // Track viewport width for safe dynamic resize clamping & clean up active drag on unmount
  useEffect(() => {
    const handleResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      activeResizeCleanupRef.current?.();
    };
  }, []);

  const effectiveSidebarWidth = clampSidebarWidth(
    sidebarWidth,
    viewportWidth,
    chatCollapsed
  );
  const estimatedMainWidth = Math.max(
    0,
    viewportWidth - (sidebarOpen ? effectiveSidebarWidth : 0)
  );
  const effectiveCanvasRatio = clampCanvasChatRatio(canvasChatRatio, estimatedMainWidth);

  const persistSidebarWidth = (nextWidth: number) => {
    const clamped = clampSidebarWidth(
      nextWidth,
      window.innerWidth || viewportWidth,
      chatCollapsed
    );
    setSidebarWidth(clamped);
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  };

  const persistCanvasChatRatio = (nextRatio: number, mainWidthPx?: number) => {
    const measuredWidth =
      mainWidthPx ?? mainSplitRef.current?.getBoundingClientRect().width ?? estimatedMainWidth;
    const clamped = clampCanvasChatRatio(nextRatio, measuredWidth);
    setCanvasChatRatio(clamped);
    try {
      localStorage.setItem(CANVAS_CHAT_RATIO_STORAGE_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  };

  const handleSidebarResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    activeResizeCleanupRef.current?.();

    const handleEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      handleEl.setPointerCapture(pointerId);
    } catch {
      // ignore synthetic events
    }

    const startX = e.clientX;
    const startWidth = effectiveSidebarWidth;
    let latestWidth = startWidth;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    document.body.dataset.resizing = 'true';
    setDraggingDivider('sidebar');

    const onMove = (ev: PointerEvent) => {
      const next = clampSidebarWidth(
        startWidth + (ev.clientX - startX),
        window.innerWidth || viewportWidth,
        chatCollapsed
      );
      latestWidth = next;
      setSidebarWidth(next);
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
      setDraggingDivider(null);
      activeResizeCleanupRef.current = null;
      try {
        localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(latestWidth));
      } catch {
        // ignore storage errors
      }
    };

    activeResizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const handleCanvasChatResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const mainEl = mainSplitRef.current;
    if (!mainEl) return;
    e.preventDefault();
    activeResizeCleanupRef.current?.();

    const handleEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      handleEl.setPointerCapture(pointerId);
    } catch {
      // ignore synthetic events
    }

    let latestRatio = effectiveCanvasRatio;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    document.body.dataset.resizing = 'true';
    setDraggingDivider('canvas-chat');

    const onMove = (ev: PointerEvent) => {
      const rect = mainEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawRatio = (ev.clientX - rect.left) / rect.width;
      const next = clampCanvasChatRatio(rawRatio, rect.width);
      latestRatio = next;
      setCanvasChatRatio(next);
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
      setDraggingDivider(null);
      activeResizeCleanupRef.current = null;
      try {
        localStorage.setItem(CANVAS_CHAT_RATIO_STORAGE_KEY, String(latestRatio));
      } catch {
        // ignore storage errors
      }
    };

    activeResizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  return (
    <div className="flex h-screen w-screen max-w-full overflow-clip bg-panel text-ink">
      {/* Left Collapsible Subject Directory Sidebar */}
      {sidebarOpen && (
        <>
          <Sidebar
            width={effectiveSidebarWidth}
            subjects={subjects}
            books={books}
            jobs={jobs}
            selectedSubject={selectedSubject}
            activeBookSlug={activeBookSlug}
            activeChapterId={activeChapter?.chapter_id ?? null}
            activeNoteFilename={activeNote?.filename ?? null}
            activeStandaloneFilename={activeStandaloneNote?.filename ?? null}
            config={config}
            obsidianStatus={obsidianStatus}
            selectedCli={selectedCli}
            isDark={isDark}
            isCreatingSubject={isCreatingSubject}
            isConnectingObsidian={isConnectingObsidian}
            isUploading={isUploading}
            uploadProgressLabel={uploadProgressLabel}
            uploadingNames={uploadingNames}
            splittingSupplementKey={splittingSupplementKey}
            onToggleTheme={() => setIsDark((d) => !d)}
            onOpenSettings={() => {
              setSettingsOpen(true);
              void handleRefreshObsidianStatus();
            }}
            onCollapse={() => setSidebarOpen(false)}
            onConnectObsidian={handleConnectObsidian}
            onCreateSubject={handleCreateSubject}
            onSelectSubject={(name) => void loadSubject(name)}
            onSelectStandaloneNote={(subjName, item) => {
              updateChatMaximized(false);
              void loadStandaloneNote(subjName, item);
            }}
            onSelectChapter={(slug, chId, openAs) => {
              updateChatMaximized(false);
              void loadChapter(slug, chId, undefined, openAs);
            }}
            onSelectMoc={(slug) => {
              updateChatMaximized(false);
              void loadMoc(slug);
            }}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onDeleteFolder={handleDeleteFolder}
            onCreateNote={handleCreateNote}
            onMoveNote={handleMoveNote}
            onMoveNotesToFolder={handleMoveNotesToFolder}
            onDeleteNote={handleDeleteNote}
            onDeleteNotes={handleDeleteNotes}
            onCreateSourceFolder={handleCreateSourceFolder}
            onRenameSourceFolder={handleRenameSourceFolder}
            onDeleteSourceFolder={handleDeleteSourceFolder}
            onMoveBooksToFolder={handleMoveBooksToFolder}
            onCancelJob={handleCancelJob}
            onEditBook={(book) => setEditingBookSlug(book.slug)}
            onDeleteBook={handleDeleteBook}
            onDeleteBooks={handleDeleteBooks}
            onSplitSupplement={handleSplitSupplement}
            onLinkLocalPaths={handleLinkLocalPaths}
            onRequireObsidianConnect={() => {
              setSettingsOpen(true);
              pushToast('info', '请先连接 Obsidian 仓库', '连接后再导入 PDF / PPT 课件');
            }}
          />

          {/* Tactile 4px Sidebar Width Resize Handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整左侧边栏宽度"
            aria-valuenow={effectiveSidebarWidth}
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={SIDEBAR_MAX_WIDTH}
            tabIndex={0}
            data-testid="resize-sidebar"
            title="拖动调整侧边栏宽度（双击恢复默认）"
            onPointerDown={handleSidebarResizePointerDown}
            onDoubleClick={() => persistSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                persistSidebarWidth(effectiveSidebarWidth - 16);
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                persistSidebarWidth(effectiveSidebarWidth + 16);
              }
            }}
            className="group relative z-20 -mx-[2px] flex w-1 shrink-0 cursor-col-resize select-none touch-none items-center justify-center focus:outline-none"
          >
            <span
              className={`h-full transition-colors ${
                draggingDivider === 'sidebar'
                  ? 'w-[2px] bg-accent'
                  : 'w-px bg-transparent group-hover:w-[2px] group-hover:bg-accent group-focus-visible:w-[2px] group-focus-visible:bg-accent'
              }`}
            />
          </div>
        </>
      )}

      {/* VS Code Ergonomics: Center Obsidian Canvas + Collapsible Right AI Copilot Chat */}
      <main ref={mainSplitRef} className="flex min-w-0 flex-1 overflow-clip">
        <CanvasPane
          isHidden={chatMaximized && !chatCollapsed}
          style={
            chatMaximized && !chatCollapsed
              ? { display: 'none' }
              : chatCollapsed
              ? undefined
              : { flex: `${effectiveCanvasRatio} 1 0%` }
          }
          sidebarCollapsed={!sidebarOpen}
          onExpandSidebar={() => setSidebarOpen(true)}
          chatCollapsed={chatCollapsed}
          onExpandChat={() => updateChatCollapsed(false)}
          selectedSubject={selectedSubject}
          subjectLoadFailed={subjectLoadFailed}
          activeSubjectDir={activeSubjectDir}
          activeStandaloneNote={activeStandaloneNote}
          book={activeBook}
          chapter={activeChapter}
          chapterDetail={chapterDetail}
          note={activeNote}
          snapshots={snapshots}
          isLoadingSnapshots={isLoadingSnapshots}
          rollingBackSnapshotId={rollingBackSnapshotId}
          obsidianStatus={obsidianStatus}
          obsidianSubdir={config?.obsidian_subdir || 'AI复习笔记'}
          draftContent={draftContent}
          isDirty={isDirty}
          isSaving={isSaving}
          isRebuildingMoc={isRebuildingMoc}
          isSyncingObsidian={isSyncingObsidian}
          isOpeningObsidian={isOpeningObsidian}
          splittingSupplementKey={splittingSupplementKey}
          justReloaded={justReloaded}
          isDark={isDark}
          noteJump={noteJump}
          viewMode={canvasViewMode}
          onChangeViewMode={setCanvasViewMode}
          onChangeDraft={(val) => {
            docLoadSeqRef.current++;
            draftRevision.current++;
            setDraftContent(val);
            setIsDirty(true);
          }}
          onSave={handleSaveNote}
          onRefreshSnapshots={handleRefreshSnapshots}
          onRollbackSnapshot={handleRollbackSnapshot}
          onRebuildMoc={handleRebuildMoc}
          onSyncObsidian={() => handleSyncObsidian()}
          onOpenInObsidian={handleOpenInObsidian}
          onSplitSupplement={handleSplitSupplement}
          onAskSelectedText={(text) => {
            setSelectedText(text);
            setAttachActiveContext(false);
            updateChatCollapsed(false);
          }}
          onWikilinkClick={handleWikilinkClick}
        />

        {!chatCollapsed && (
          <>
            {/* Tactile 4px Canvas ↔ Chat Horizontal Resize Handle */}
            {!chatMaximized && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="调整画布区与对话区宽度比例"
                aria-valuenow={Math.round(effectiveCanvasRatio * 100)}
                aria-valuemin={Math.round(CANVAS_CHAT_MIN_RATIO * 100)}
                aria-valuemax={Math.round(CANVAS_CHAT_MAX_RATIO * 100)}
                tabIndex={0}
                data-testid="resize-chat-canvas"
                title="拖动调整画布与对话比例（双击恢复默认）"
                onPointerDown={handleCanvasChatResizePointerDown}
                onDoubleClick={() => persistCanvasChatRatio(CANVAS_CHAT_DEFAULT_RATIO)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    persistCanvasChatRatio(effectiveCanvasRatio - 0.03);
                  } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    persistCanvasChatRatio(effectiveCanvasRatio + 0.03);
                  }
                }}
                className="group relative z-20 -mx-[2px] flex w-1 shrink-0 cursor-col-resize select-none touch-none items-center justify-center focus:outline-none"
              >
                <span
                  className={`h-full transition-colors ${
                    draggingDivider === 'canvas-chat'
                      ? 'w-[2px] bg-accent'
                      : 'w-px bg-transparent group-hover:w-[2px] group-hover:bg-accent group-focus-visible:w-[2px] group-focus-visible:bg-accent'
                  }`}
                />
              </div>
            )}

            <ChatPane
              style={{ flex: chatMaximized ? '1 1 0%' : `${1 - effectiveCanvasRatio} 1 0%` }}
              onCollapse={() => updateChatCollapsed(true)}
              isMaximized={chatMaximized}
              onToggleMaximize={() => updateChatMaximized(!chatMaximized)}
              threads={threads}
              activeThreadId={activeThreadId}
              runningIds={runningIds}
              isLoadingThread={isLoadingThread || (!activeThreadId && creatingDraft)}
              subjects={subjects}
              books={books}
              selectedSubject={selectedSubject}
              activeSubjectDir={activeSubjectDir}
              activeStandaloneNote={activeStandaloneNote}
              book={activeBook}
              chapter={activeChapter}
              activeNoteFilename={activeNote?.filename ?? null}
              attachActiveContext={attachActiveContext}
              extraRefs={extraRefs}
              config={config}
              obsidianStatus={obsidianStatus}
              clis={clis}
              selectedCli={selectedCli}
              cliModels={cliModels}
              detectingClis={detectingClis}
              isRefreshingClis={isRefreshingClis || detectingClis}
              messages={chatMessages}
              streamingText={streamingText}
              isStreaming={isStreaming}
              liveTrace={liveTrace}
              selectedText={selectedText}
              rollingBackSnapshotId={rollingBackSnapshotId}
              isDark={isDark}
              threadMode={threadMode}
              teachPhase={threadTeachPhase}
              learningPlan={threadLearningPlan}
              subjectMemory={subjectMemory}
              questionAnswers={threadQuestionAnswers}
              onChangeThreadMode={handleChangeThreadMode}
              onChangeTeachPhase={handleChangeTeachPhase}
              onResolveReviewItem={handleResolveReviewItem}
              onDeleteMemoryConcept={handleDeleteMemoryConcept}
              onClearSubjectMemory={handleClearSubjectMemory}
              onSubmitQuestionAnswer={handleSubmitQuestionAnswer}
              onPracticeAction={handlePracticeAction}
              onFocusPlanNode={handleFocusPlanNode}
              onSelectThread={handleSelectThread}
              onCreateNewThread={handleCreateNewThread}
              onDeleteThread={handleDeleteThread}
              onToggleAttachActiveContext={setAttachActiveContext}
              onAddExtraRef={handleAddExtraRef}
              onRemoveExtraRef={handleRemoveExtraRef}
              onSelectCli={handleSelectCli}
              onSelectCliModel={handleSelectCliModel}
              onRefreshClis={handleRefreshClis}
              onClearSelectedText={() => setSelectedText('')}
              onSendMessage={handleSendMessage}
              onRecallMessage={handleRecallMessage}
              recalling={recallingThread === activeThreadId && !!activeThreadId}
              onRetryMessage={handleRetryMessage}
              onStopStreaming={handleStopStreaming}
              onApplyCanvasMarkdown={handleApplyCanvasMarkdown}
              onRollbackSnapshot={handleRollbackSnapshot}
              onWikilinkClick={handleWikilinkClick}
            />
          </>
        )}
      </main>

      {/* Edit Book Taxonomy Modal */}
      <EditBookModal
        book={editingBook}
        taxonomy={taxonomy}
        subjectSuggestions={subjectSuggestions}
        obsidianSubdir={
          obsidianStatus?.configured_subdir || config?.obsidian_subdir || 'AI复习笔记'
        }
        onClose={() => setEditingBookSlug(null)}
        onSave={handleUpdateBookTaxonomy}
      />

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        config={config}
        obsidianStatus={obsidianStatus}
        clis={clis}
        cliModels={cliModels}
        isDark={isDark}
        isConnectingObsidian={isConnectingObsidian}
        isRefreshingClis={isRefreshingClis || detectingClis}
        onSetDark={setIsDark}
        onResetLayout={handleResetLayout}
        onSelectCliModel={handleSelectCliModel}
        onRefreshClis={handleRefreshClis}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveConfig}
        onConnectObsidian={handleConnectObsidian}
        onRefreshObsidianStatus={() => handleRefreshObsidianStatus(true)}
      />

      {/* Toast Notifications */}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
