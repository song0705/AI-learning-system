import { isJobActive } from '../utils/jobProgress';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  FileUp,
  Layers,
  Link2,
  Loader2,
  Map as MapIcon,
  Moon,
  PanelLeftClose,
  Pencil,
  Plus,
  Scissors,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { pickLocalFiles } from '../api';
import type {
  BookSummary,
  ChapterNoteStatus,
  JobRecord,
  MergeBooksPayload,
  ObsidianConnectPayload,
  ObsidianStatus,
  OcrMode,
  PublicConfig,
  StandaloneNoteItem,
  SubjectDirectory,
  UploadSourceKind,
} from '../types';
import {
  compareNaturalChinese,
  isSingleNoteKind,
  normalizeSourceKind,
} from '../utils/taxonomy';

interface SidebarProps {
  width?: number;
  subjects: SubjectDirectory[];
  books: BookSummary[];
  jobs: JobRecord[];
  selectedSubject: string | null;
  activeBookSlug: string | null;
  activeChapterId: string | null;
  activeNoteFilename: string | null;
  activeStandaloneFilename: string | null;
  config: PublicConfig | null;
  obsidianStatus: ObsidianStatus | null;
  selectedCli?: string;
  isDark: boolean;
  isCreatingSubject: boolean;
  isConnectingObsidian: boolean;
  isUploading?: boolean;
  uploadProgressLabel?: string;
  isMergingBooks?: boolean;
  splittingSupplementKey?: string | null;
  newSubjectTrigger?: number;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onCollapse: () => void;
  onConnectObsidian: (payload: ObsidianConnectPayload) => Promise<void>;
  onCreateSubject: (name: string) => Promise<boolean>;
  onSelectSubject: (subjectName: string) => void;
  onSelectStandaloneNote: (subjectName: string, note: StandaloneNoteItem) => void;
  onSelectChapter: (slug: string, chapterId: string, openAs?: 'note' | 'source') => void;
  onSelectMoc: (slug: string) => void;
  onCancelJob: (jobId: string) => Promise<void>;
  onEditBook: (book: BookSummary) => void;
  onDeleteBook: (slug: string) => Promise<void>;
  onMergeBooks: (payload: MergeBooksPayload) => Promise<boolean>;
  onSplitSupplement: (slug: string, supplementId: string) => Promise<boolean>;
  onLinkLocalPaths: (
    paths: string[],
    ocrMode: OcrMode,
    meta: {
      subject?: string;
      sourceKind?: UploadSourceKind;
      smartMerge: boolean;
      autoGenerate: boolean;
    }
  ) => Promise<boolean>;
  onRequireObsidianConnect: () => void;
}

const OCR_OPTIONS: { value: OcrMode; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'always', label: '强制' },
  { value: 'off', label: '关闭' },
];

const ADD_POPOVER_WIDTH = 288;
const ADD_POPOVER_VIEWPORT_PADDING = 12;

function normalizePastedLocalPath(raw: string): string {
  let cleaned = raw.trim();
  if (!cleaned) return '';
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (cleaned.startsWith('file://')) {
    try {
      cleaned = decodeURIComponent(new URL(cleaned).pathname);
    } catch {
      cleaned = cleaned.replace(/^file:\/\//, '');
    }
  }
  return cleaned;
}

type SidebarTab = 'notes' | 'sources';

type SidebarNoteEntry =
  | {
      kind: 'book_chapter';
      key: string;
      displayTitle: string;
      tooltip: string;
      book: BookSummary;
      chapter: ChapterNoteStatus;
      bookSubtitle?: string;
    }
  | {
      kind: 'standalone';
      key: string;
      displayTitle: string;
      tooltip: string;
      note: StandaloneNoteItem;
    };

function formatJobStatusText(job: JobRecord): string {
  if (job.status === 'failed') {
    return job.error?.trim() || job.stage_label || '执行失败';
  }
  if (job.status === 'cancelled') {
    return job.stage_label || '已取消';
  }
  if (job.status === 'completed') {
    if (job.resolution === 'auto_merged' && job.matched_title) {
      return `已归并至《${job.matched_title}》`;
    }
    return job.stage_label || '已完成';
  }
  if (job.status === 'parsing' && job.progress_total > 0 &&
      job.progress_current >= job.progress_total && job.stage_label?.startsWith('解析第')) {
    return '页面已解析，等待后续处理';
  }
  if (job.stage_label?.trim()) {
    return job.stage_label.trim();
  }
  if (job.status === 'parsing') {
    return job.progress_total > 0
      ? `解析第 ${job.progress_current}/${job.progress_total} 页`
      : '正在解析资料…';
  }
  if (job.status === 'generating') {
    return job.cli_agent && job.cli_agent !== 'auto'
      ? `调用 ${job.cli_agent} 生成中…`
      : '调用 CLI 生成初稿…';
  }
  return '排队等待中';
}

function getJobProgressPercent(job: JobRecord): number {
  if (job.status === 'completed') return 100;
  if (job.status === 'failed' || job.status === 'cancelled') return 100;
  if (job.progress_total > 0) {
    const raw = Math.round((job.progress_current / job.progress_total) * 100);
    return Math.min(100, Math.max(6, raw));
  }
  if (job.status === 'generating') return 72;
  if (job.status === 'parsing') return 28;
  return 10;
}

function trimTitleSeparators(raw: string): string {
  return raw
    .replace(/^[\s\-_·:：,，/\\|]+/, '')
    .replace(/[\s\-_·:：,，/\\|（(【\[]+$/, '')
    .trim();
}

function stripLeadingLecturePrefix(title: string): string {
  return title
    .replace(
      /^(?:第\s*\d+(?:\s*[-~～—–]\s*\d+)?\s*(?:次课|讲|课|节)|(?:Lecture|Lec|L)\s*\d+(?:\s*[-~～]\s*\d+)?)\s*[\-_·:：,，\s]*/i,
      ''
    )
    .trim();
}

function longestCommonPrefix(strings: string[]): string {
  if (strings.length === 0) return '';
  let prefix = strings[0];
  for (let i = 1; i < strings.length; i += 1) {
    const s = strings[i];
    let j = 0;
    const limit = Math.min(prefix.length, s.length);
    while (j < limit && prefix[j] === s[j]) {
      j += 1;
    }
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  return prefix;
}

function suggestMergedTitle(selectedBooks: BookSummary[]): string {
  if (selectedBooks.length === 0) return '';
  const titles = selectedBooks
    .map((b) => (b.title || b.file_name.replace(/\.(pdf|pptx)$/i, '')).trim())
    .filter(Boolean);
  if (titles.length === 0) return '';
  if (titles.length === 1) return titles[0];

  const stripped = titles.map(stripLeadingLecturePrefix).filter(Boolean);
  if (stripped.length === titles.length) {
    const strippedCommon = trimTitleSeparators(longestCommonPrefix(stripped));
    if (strippedCommon.length >= 2 && strippedCommon !== '第') {
      return strippedCommon;
    }
  }

  const rawCommon = trimTitleSeparators(longestCommonPrefix(titles));
  if (rawCommon.length >= 2 && rawCommon !== '第' && !/^第\d*$/.test(rawCommon)) {
    return rawCommon;
  }

  return titles[0];
}

export const Sidebar: React.FC<SidebarProps> = ({
  width = 256,
  subjects,
  books,
  jobs,
  selectedSubject,
  activeBookSlug,
  activeChapterId,
  activeNoteFilename,
  activeStandaloneFilename,
  config,
  obsidianStatus,
  selectedCli,
  isDark,
  isCreatingSubject,
  isConnectingObsidian,
  isUploading = false,
  uploadProgressLabel = '',
  isMergingBooks = false,
  splittingSupplementKey = null,
  newSubjectTrigger = 0,
  onToggleTheme,
  onOpenSettings,
  onCollapse,
  onConnectObsidian,
  onCreateSubject,
  onSelectSubject,
  onSelectStandaloneNote,
  onSelectChapter,
  onSelectMoc,
  onCancelJob,
  onEditBook,
  onDeleteBook,
  onMergeBooks,
  onSplitSupplement,
  onLinkLocalPaths,
  onRequireObsidianConnect,
}) => {
  const newSubjectInputRef = useRef<HTMLInputElement | null>(null);
  const prevSubjectRef = useRef<string | null>(null);
  const addSplitBtnRef = useRef<HTMLDivElement | null>(null);
  const addPopoverRef = useRef<HTMLDivElement | null>(null);

  const [activeTab, setActiveTab] = useState<SidebarTab>('notes');
  const [showNewSubjectForm, setShowNewSubjectForm] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [expandedBooks, setExpandedBooks] = useState<Record<string, boolean>>({});
  const [expandedSupplements, setExpandedSupplements] = useState<Record<string, boolean>>({});
  const [mergeMode, setMergeMode] = useState(false);
  const [selectedMergeSlugs, setSelectedMergeSlugs] = useState<string[]>([]);
  const [mergedTitleInput, setMergedTitleInput] = useState('');
  const [titleManuallyEdited, setTitleManuallyEdited] = useState(false);
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState<string | null>(null);
  const [dismissedJobIds, setDismissedJobIds] = useState<string[]>([]);
  const [cancellingJobId, setCancellingJobId] = useState<string | null>(null);

  // Local import options
  const [addPopoverOpen, setAddPopoverOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const [smartMerge, setSmartMerge] = useState(false);
  const [autoGenerate, setAutoGenerate] = useState(false);
  const [ocrMode, setOcrMode] = useState<OcrMode>(config?.default_ocr_mode ?? 'auto');
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [localPathInput, setLocalPathInput] = useState('');
  const [isPickingLocal, setIsPickingLocal] = useState(false);

  const activeSubjectObj = useMemo(() => {
    if (subjects.length === 0) return null;
    if (selectedSubject) {
      const exact = subjects.find((s) => s.name === selectedSubject);
      if (exact) return exact;
    }
    return subjects[0];
  }, [subjects, selectedSubject]);

  const activeSubjectName = activeSubjectObj?.name ?? null;

  const sortedBooks = useMemo(() => {
    if (!activeSubjectObj) return [];
    return [...activeSubjectObj.books].sort((a, b) =>
      compareNaturalChinese(
        a.title || a.file_name.replace(/\.(pdf|pptx)$/i, ''),
        b.title || b.file_name.replace(/\.(pdf|pptx)$/i, '')
      )
    );
  }, [activeSubjectObj]);

  const sortedNoteEntries = useMemo<SidebarNoteEntry[]>(() => {
    if (!activeSubjectObj) return [];
    const entries: SidebarNoteEntry[] = [];

    for (const book of activeSubjectObj.books) {
      const sourceKindNorm = normalizeSourceKind(book.source_kind);
      const singleNote = isSingleNoteKind(sourceKindNorm);
      for (const ch of book.chapters) {
        const hasNote =
          Boolean(ch.has_note) ||
          (singleNote && book.chapters.length === 1 && book.notes_completed > 0);
        if (!hasNote) continue;
        const cleanFilename = (ch.note_filename || '').replace(/\.md$/i, '').trim();
        const displayTitle = cleanFilename || (singleNote ? book.title : ch.title);
        entries.push({
          kind: 'book_chapter',
          key: `book:${book.slug}:${ch.chapter_id}`,
          displayTitle,
          tooltip: singleNote
            ? `${ch.note_filename || displayTitle} · 来源：${book.title}`
            : `${book.title} / ${ch.note_filename || ch.title}`,
          book,
          chapter: ch,
          bookSubtitle: singleNote ? undefined : book.title,
        });
      }
    }

    for (const noteItem of activeSubjectObj.standalone_notes) {
      const displayTitle = noteItem.filename.replace(/\.md$/i, '');
      entries.push({
        kind: 'standalone',
        key: `standalone:${noteItem.rel_path || noteItem.filename}`,
        displayTitle,
        tooltip: noteItem.rel_path || noteItem.filename,
        note: noteItem,
      });
    }

    entries.sort((a, b) => compareNaturalChinese(a.displayTitle, b.displayTitle));
    return entries;
  }, [activeSubjectObj]);

  const notesCount = sortedNoteEntries.length;
  const sourcesCount = sortedBooks.length;
  const canMultiSelectMerge = sourcesCount >= 2;

  // Smart default tab ONLY when switching to a different subject (never force-jump while browsing)
  useEffect(() => {
    if (!activeSubjectName) {
      prevSubjectRef.current = null;
      return;
    }
    if (prevSubjectRef.current !== activeSubjectName) {
      prevSubjectRef.current = activeSubjectName;
      const defaultTab: SidebarTab =
        notesCount > 0 ? 'notes' : sourcesCount > 0 ? 'sources' : 'notes';
      setActiveTab(defaultTab);
    }
  }, [activeSubjectName, notesCount, sourcesCount]);

  useEffect(() => {
    if (showNewSubjectForm) {
      requestAnimationFrame(() => {
        newSubjectInputRef.current?.focus();
      });
    }
  }, [showNewSubjectForm]);

  useEffect(() => {
    if (newSubjectTrigger > 0) {
      setShowNewSubjectForm(true);
      requestAnimationFrame(() => {
        newSubjectInputRef.current?.focus();
      });
    }
  }, [newSubjectTrigger]);

  const exitMergeMode = () => {
    setMergeMode(false);
    setSelectedMergeSlugs([]);
    setMergedTitleInput('');
    setTitleManuallyEdited(false);
  };

  // Sync default OCR mode from backend config
  useEffect(() => {
    if (config?.default_ocr_mode) {
      setOcrMode(config.default_ocr_mode);
    }
  }, [config?.default_ocr_mode]);

  // Exit merge mode & close import popover whenever active subject changes
  useEffect(() => {
    exitMergeMode();
    setConfirmDeleteSlug(null);
    setAddPopoverOpen(false);
  }, [activeSubjectName]);

  const updatePopoverPosition = useCallback(() => {
    const anchor = addSplitBtnRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popoverW = Math.min(ADD_POPOVER_WIDTH, vw - ADD_POPOVER_VIEWPORT_PADDING * 2);
    const popoverH = addPopoverRef.current?.offsetHeight || 340;
    const preferredLeft = rect.right - popoverW;
    const left = Math.max(
      ADD_POPOVER_VIEWPORT_PADDING,
      Math.min(preferredLeft, vw - popoverW - ADD_POPOVER_VIEWPORT_PADDING)
    );
    let top = rect.bottom + 6;
    if (
      top + popoverH > vh - ADD_POPOVER_VIEWPORT_PADDING &&
      rect.top - popoverH - 6 >= ADD_POPOVER_VIEWPORT_PADDING
    ) {
      top = rect.top - popoverH - 6;
    } else {
      top = Math.max(
        ADD_POPOVER_VIEWPORT_PADDING,
        Math.min(top, vh - popoverH - ADD_POPOVER_VIEWPORT_PADDING)
      );
    }
    const nextTop = Math.round(top);
    const nextLeft = Math.round(left);
    setPopoverPos((prev) =>
      prev && prev.top === nextTop && prev.left === nextLeft
        ? prev
        : { top: nextTop, left: nextLeft }
    );
  }, []);

  useLayoutEffect(() => {
    if (!addPopoverOpen) return;
    updatePopoverPosition();
  }, [addPopoverOpen, width, activeSubjectName, updatePopoverPosition]);

  useEffect(() => {
    if (!addPopoverOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (addPopoverRef.current?.contains(target)) return;
      if (addSplitBtnRef.current?.contains(target)) return;
      setAddPopoverOpen(false);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAddPopoverOpen(false);
    };
    const handleReposition = () => {
      updatePopoverPosition();
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [addPopoverOpen, updatePopoverPosition]);

  useEffect(() => {
    if (!mergeMode) return;
    if (!activeSubjectObj || activeSubjectObj.books.length < 2) {
      exitMergeMode();
      return;
    }
    const validSlugs = new Set(activeSubjectObj.books.map((b) => b.slug));
    setSelectedMergeSlugs((prev) => {
      const filtered = prev.filter((s) => validSlugs.has(s));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [mergeMode, activeSubjectObj]);

  // Auto-suggest merged title from selected books unless manually edited
  useEffect(() => {
    if (!mergeMode || titleManuallyEdited) return;
    if (!activeSubjectObj || selectedMergeSlugs.length === 0) {
      setMergedTitleInput('');
      return;
    }
    const bookBySlug = new Map(activeSubjectObj.books.map((b) => [b.slug, b]));
    const selectedBooks = selectedMergeSlugs
      .map((slug) => bookBySlug.get(slug))
      .filter((b): b is BookSummary => Boolean(b));
    setMergedTitleInput(suggestMergedTitle(selectedBooks));
  }, [mergeMode, activeSubjectObj, selectedMergeSlugs, titleManuallyEdited]);

  const isBookExpanded = (slug: string) => {
    if (expandedBooks[slug] !== undefined) return expandedBooks[slug];
    return slug === activeBookSlug || sortedBooks.length === 1;
  };

  const toggleBookExpand = (slug: string) => {
    setExpandedBooks((prev) => ({
      ...prev,
      [slug]: !isBookExpanded(slug),
    }));
  };

  const isSupplementsExpanded = (slug: string) => Boolean(expandedSupplements[slug]);

  const toggleSupplementsExpand = (slug: string) => {
    setExpandedSupplements((prev) => ({
      ...prev,
      [slug]: !prev[slug],
    }));
  };

  const toggleMergeSlug = (slug: string) => {
    setSelectedMergeSlugs((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug]
    );
  };

  const handleConfirmMerge = async () => {
    if (selectedMergeSlugs.length < 2 || isMergingBooks) return;
    const [target_slug, ...source_slugs] = selectedMergeSlugs;
    const ok = await onMergeBooks({
      target_slug,
      source_slugs,
      merged_title: mergedTitleInput.trim() || undefined,
    });
    if (ok) {
      exitMergeMode();
    }
  };

  const handleSubmitNewSubject = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = newSubjectName.trim();
    if (!cleaned || isCreatingSubject) return;
    const ok = await onCreateSubject(cleaned);
    if (ok) {
      setNewSubjectName('');
      setShowNewSubjectForm(false);
    }
  };

  const renderMergedSupplementsSublist = (book: BookSummary) => {
    const list = book.supplements ?? [];
    if (list.length === 0 || !isSupplementsExpanded(book.slug)) return null;

    return (
      <div className="ml-4 mt-1 space-y-1 border-l border-[#DCE4EE] pl-2.5 dark:border-slate-800">
        {list.map((sup) => {
          const isSplittingThis =
            splittingSupplementKey === `${book.slug}:${sup.supplement_id}`;
          const displayName = sup.file_name || sup.title;

          return (
            <div
              key={sup.supplement_id}
              className="flex items-center justify-between gap-1.5 rounded-lg bg-white/80 px-2 py-1 text-[11px] dark:bg-[#11192B]/80"
            >
              <span
                title={`${displayName} · ${sup.page_count} 页`}
                className="min-w-0 flex-1 truncate text-[#475569] dark:text-slate-300"
              >
                {displayName}
              </span>
              <button
                type="button"
                disabled={splittingSupplementKey !== null}
                onClick={() => void onSplitSupplement(book.slug, sup.supplement_id)}
                title={`将「${displayName}」拆出为独立资料`}
                aria-label={`拆出 ${displayName}`}
                className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-[#64748B] transition hover:bg-[#F0F9FF] hover:text-[#0284C7] disabled:cursor-wait disabled:opacity-45 dark:text-slate-400 dark:hover:bg-sky-950/60 dark:hover:text-sky-300"
              >
                {isSplittingThis ? (
                  <Loader2 className="h-2.5 w-2.5 animate-spin text-[#0284C7] dark:text-sky-400" />
                ) : (
                  <Scissors className="h-2.5 w-2.5" />
                )}
                <span>{isSplittingThis ? '拆出中' : '拆出'}</span>
              </button>
            </div>
          );
        })}
      </div>
    );
  };

  const obsidianConnected = Boolean(
    obsidianStatus
      ? obsidianStatus.connected
      : config?.obsidian_connected ?? config?.vault_exists
  );
  const configuredSubdir =
    obsidianStatus?.configured_subdir || config?.obsidian_subdir || 'AI复习笔记';
  const vaultPathFallbackName = (
    obsidianStatus?.configured_vault_path ||
    config?.obsidian_vault_path ||
    ''
  )
    .replace(/\/+$/, '')
    .split(/[/\\]/)
    .pop();
  const connectedVaultName =
    obsidianStatus?.configured_vault_name ||
    config?.obsidian_vault_name ||
    obsidianStatus?.active_vault?.name ||
    vaultPathFallbackName ||
    'Obsidian';

  const visibleJobs = useMemo(() => {
    if (jobs.length === 0) return [];
    const dismissed = new Set(dismissedJobIds);
    const active = jobs.filter((j) => isJobActive(j));
    const finished = jobs
      .filter((j) => !isJobActive(j) && !dismissed.has(j.job_id))
      .slice(0, 3);
    return [...active, ...finished];
  }, [jobs, dismissedJobIds]);

  const activeJobCount = useMemo(
    () => jobs.filter((j) => isJobActive(j)).length,
    [jobs]
  );

  const hasDismissibleJobs = useMemo(
    () => visibleJobs.some((j) => !isJobActive(j)),
    [visibleJobs]
  );

  const handleDismissFinishedJobs = () => {
    const finishedIds = visibleJobs
      .filter((j) => !isJobActive(j))
      .map((j) => j.job_id);
    if (finishedIds.length === 0) return;
    setDismissedJobIds((prev) => Array.from(new Set([...prev, ...finishedIds])));
  };

  const handleCancelClick = async (jobId: string) => {
    setCancellingJobId(jobId);
    try {
      await onCancelJob(jobId);
    } finally {
      setCancellingJobId(null);
    }
  };

  const handleNativeSymlinkPick = async (mode: 'files' | 'folders' | 'mixed' = 'files') => {
    if (!activeSubjectObj || isUploading || isPickingLocal) return;
    if (!obsidianConnected) {
      setAddPopoverOpen(false);
      onRequireObsidianConnect();
      return;
    }

    setPickerError(null);
    setIsPickingLocal(true);
    try {
      const res = await pickLocalFiles(mode);
      if (!res.supported) {
        setPickerError(res.detail || '无法打开系统选择窗口，请粘贴本地路径。');
        setAddPopoverOpen(true);
        return;
      }
      if (res.cancelled || !res.paths.length) return;
      const ok = await onLinkLocalPaths(res.paths, ocrMode, {
        subject: activeSubjectObj.name,
        sourceKind: 'auto',
        smartMerge,
        autoGenerate,
      });
      setAddPopoverOpen(!ok);
      if (!ok) setPickerError('导入失败，请重新选择文件或文件夹，也可粘贴路径。');
    } catch (error) {
      setPickerError(error instanceof Error ? error.message : '无法打开系统选择窗口，请粘贴本地路径。');
      setAddPopoverOpen(true);
    } finally {
      setIsPickingLocal(false);
    }
  };

  const handleSubmitLocalPath = async () => {
    const cleaned = normalizePastedLocalPath(localPathInput);
    if (!cleaned || !activeSubjectObj || isUploading || isPickingLocal) return;
    if (!obsidianConnected) {
      setAddPopoverOpen(false);
      onRequireObsidianConnect();
      return;
    }
    const ok = await onLinkLocalPaths([cleaned], ocrMode, {
      subject: activeSubjectObj.name,
      sourceKind: 'auto',
      smartMerge,
      autoGenerate,
    });
    if (ok) {
      setLocalPathInput('');
      setAddPopoverOpen(false);
    }
  };

  const handleToggleAddPopover = () => {
    if (addPopoverOpen) {
      setAddPopoverOpen(false);
    } else {
      updatePopoverPosition();
      setAddPopoverOpen(true);
    }
  };

  const cliAutoGenerateHint =
    selectedCli === 'manual'
      ? '当前为手动复制模式，建议在右侧切换本地 CLI'
      : selectedCli && selectedCli !== 'auto'
      ? `导入后将调用 ${selectedCli} 生成笔记`
      : '';

  const isSubjectMocSelected = Boolean(
    activeSubjectName &&
      selectedSubject === activeSubjectName &&
      !activeBookSlug &&
      !activeStandaloneFilename
  );

  return (
    <aside
      style={{ width: `${width}px` }}
      className="flex h-full shrink-0 flex-col overflow-hidden border-r border-[#E5EAF0] bg-[#F7F9FB] dark:border-slate-800 dark:bg-[#0B1120]"
    >
      {/* Single Compact 48px Header */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#E5EAF0] px-3 dark:border-slate-800">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0284C7] dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-400">
            <BookMarked className="h-3.5 w-3.5" />
          </div>
          <span className="truncate text-[13.5px] font-semibold tracking-tight text-[#0F172A] dark:text-slate-100">
            AI 复习工作台
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleTheme}
            title={isDark ? '切换浅色主题' : '切换深色主题'}
            aria-label={isDark ? '切换浅色主题' : '切换深色主题'}
            className="rounded-lg p-1.5 text-[#64748B] transition hover:bg-slate-200/60 hover:text-[#0F172A] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            title="工作台与 Obsidian 设置"
            aria-label="打开设置"
            className="rounded-lg p-1.5 text-[#64748B] transition hover:bg-slate-200/60 hover:text-[#0F172A] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            title="收起侧边栏"
            aria-label="收起侧边栏"
            className="rounded-lg p-1.5 text-[#64748B] transition hover:bg-slate-200/60 hover:text-[#0F172A] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Zone A: Compact Subject Switcher Pill Strip */}
      <div className="shrink-0 border-b border-[#E5EAF0] px-3 py-2.5 dark:border-slate-800">
        <div
          role="tablist"
          aria-label="学科切换"
          className="flex flex-wrap items-center gap-1.5"
        >
          {subjects.map((subject) => {
            const isActive = subject.name === activeSubjectName;
            return (
              <button
                key={subject.name}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelectSubject(subject.name)}
                className={`max-w-[calc(100%-34px)] truncate rounded-full border px-2.5 py-1 text-[12px] leading-tight transition ${
                  isActive
                    ? 'border-[#0284C7] bg-[#EBF5FF] font-semibold text-[#0284C7] dark:border-sky-500/80 dark:bg-sky-500/15 dark:text-sky-300'
                    : 'border-[#E2E8F0] bg-white font-medium text-[#475569] hover:border-[#BAE6FD] hover:text-[#0F172A] dark:border-slate-800 dark:bg-[#11192B] dark:text-slate-300 dark:hover:border-slate-700 dark:hover:text-slate-100'
                }`}
              >
                {subject.name}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setShowNewSubjectForm((v) => !v)}
            aria-expanded={showNewSubjectForm}
            aria-label="新建学科"
            title="新建学科"
            className={`inline-flex items-center justify-center gap-1 rounded-full border px-2 py-1 text-[12px] font-medium leading-tight transition ${
              showNewSubjectForm
                ? 'border-[#0284C7] bg-[#EBF5FF] text-[#0284C7] dark:border-sky-500 dark:bg-sky-950/60 dark:text-sky-300'
                : 'border-dashed border-[#CBD5E1] bg-transparent text-[#64748B] hover:border-[#0284C7] hover:bg-white hover:text-[#0284C7] dark:border-slate-700 dark:text-slate-400 dark:hover:border-sky-500 dark:hover:bg-[#11192B] dark:hover:text-sky-300'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
            {subjects.length === 0 && <span>新建学科</span>}
          </button>
        </div>

        {/* Clean 1-Line Inline New-Subject Input */}
        {showNewSubjectForm && (
          <form onSubmit={handleSubmitNewSubject} className="mt-2 flex items-center gap-1.5">
            <input
              ref={newSubjectInputRef}
              type="text"
              disabled={isCreatingSubject}
              value={newSubjectName}
              onChange={(e) => setNewSubjectName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setShowNewSubjectForm(false);
                  setNewSubjectName('');
                }
              }}
              placeholder="输入学科名称，如 数据库系统"
              aria-label="新学科目录名称"
              className="min-w-0 flex-1 rounded-lg border border-[#DCE4EE] bg-white px-2.5 py-1 text-[12px] text-[#0F172A] placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/12 disabled:opacity-50 dark:border-slate-700 dark:bg-[#11192B] dark:text-slate-100 dark:focus:border-sky-400"
            />
            <button
              type="submit"
              disabled={!newSubjectName.trim() || isCreatingSubject}
              className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#0284C7] px-2.5 py-1 text-[11.5px] font-medium text-white transition hover:bg-[#0369A1] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              {isCreatingSubject ? <Loader2 className="h-3 w-3 animate-spin" /> : '创建'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowNewSubjectForm(false);
                setNewSubjectName('');
              }}
              aria-label="取消新建学科"
              className="shrink-0 rounded-lg p-1 text-[#94A3B8] transition hover:bg-slate-200/60 hover:text-[#475569] dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        )}
      </div>

      {/* Zone A2: Crisp 2-Tab Segmented Switcher (笔记 (N) | 资料 (M)) */}
      {activeSubjectObj && (
        <div className="shrink-0 border-b border-[#E5EAF0] px-3 py-2 dark:border-slate-800">
          <div
            role="tablist"
            aria-label="笔记与资料切换"
            className="grid grid-cols-2 gap-1 rounded-lg bg-[#EEF2F6] p-0.5 dark:bg-slate-800/90"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notes'}
              onClick={() => {
                setActiveTab('notes');
                exitMergeMode();
                setConfirmDeleteSlug(null);
                setAddPopoverOpen(false);
              }}
              className={`inline-flex items-center justify-center rounded-md px-2 py-1 text-[12px] leading-tight whitespace-nowrap transition ${
                activeTab === 'notes'
                  ? 'bg-white font-semibold text-[#0284C7] shadow-sm dark:bg-[#162235] dark:text-sky-300'
                  : 'font-medium text-[#64748B] hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <span>
                笔记{' '}
                <span
                  className={`text-[11px] tabular-nums ${
                    activeTab === 'notes'
                      ? 'text-[#0284C7]/80 dark:text-sky-300/80'
                      : 'text-[#94A3B8] dark:text-slate-500'
                  }`}
                >
                  ({notesCount})
                </span>
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'sources'}
              onClick={() => {
                setActiveTab('sources');
                setConfirmDeleteSlug(null);
              }}
              className={`inline-flex items-center justify-center rounded-md px-2 py-1 text-[12px] leading-tight whitespace-nowrap transition ${
                activeTab === 'sources'
                  ? 'bg-white font-semibold text-[#0284C7] shadow-sm dark:bg-[#162235] dark:text-sky-300'
                  : 'font-medium text-[#64748B] hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <span>
                资料{' '}
                <span
                  className={`text-[11px] tabular-nums ${
                    activeTab === 'sources'
                      ? 'text-[#0284C7]/80 dark:text-sky-300/80'
                      : 'text-[#94A3B8] dark:text-slate-500'
                  }`}
                >
                  ({sourcesCount})
                </span>
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Zone B: Tab Content (笔记 vs 资料) */}
      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        onDragOver={e => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'none';
        }}
        onDrop={e => e.preventDefault()}
      >
        <div className="flex-1 overflow-y-auto px-2.5 py-2.5">
        {!activeSubjectObj ? (
          <div className="px-3 py-8 text-center">
            <p className="text-xs font-medium text-[#475569] dark:text-slate-300">
              还没有学科目录
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[#94A3B8] dark:text-slate-500">
              点击上方「+ 新建学科」，或在右侧直接自由提问。
            </p>
          </div>
        ) : activeTab === 'notes' ? (
          /* Tab 1: 笔记 (Obsidian Notes Only) */
          <div role="tabpanel" aria-label={`${activeSubjectObj.name}笔记列表`}>
            {/* Pinned Top Item: 学科总览 (MOC) */}
            <button
              type="button"
              onClick={() => onSelectSubject(activeSubjectObj.name)}
              title={`查看 ${activeSubjectObj.moc_filename}`}
              className={`relative mb-1.5 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                isSubjectMocSelected
                  ? 'bg-[#EBF5FF] font-semibold text-[#0369A1] dark:bg-sky-500/15 dark:text-sky-200'
                  : 'font-medium text-[#475569] hover:bg-slate-200/55 hover:text-[#0F172A] dark:text-slate-300 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
              }`}
            >
              {isSubjectMocSelected && (
                <span className="absolute inset-y-1.5 left-0 w-[2.5px] rounded-r-full bg-[#0284C7] dark:bg-sky-400" />
              )}
              <MapIcon
                className={`h-3.5 w-3.5 shrink-0 ${
                  isSubjectMocSelected
                    ? 'text-[#0284C7] dark:text-sky-400'
                    : 'text-[#94A3B8] dark:text-slate-500'
                }`}
              />
              <span className="truncate text-[12px]">学科总览 (MOC)</span>
            </button>

            {notesCount === 0 ? (
              <div className="px-2 py-2.5 text-[11.5px] leading-relaxed text-[#94A3B8] dark:text-slate-500">
                暂无已生成笔记，可切换
                <button
                  type="button"
                  onClick={() => setActiveTab('sources')}
                  className="font-medium text-[#0284C7] underline-offset-2 transition hover:underline dark:text-sky-400"
                >
                  「资料」
                </button>
                添加或选中课件生成，或直接对话新建
              </div>
            ) : (
              <div
                className="space-y-0.5"
                role="list"
                aria-label={`${activeSubjectObj.name}已生成笔记`}
              >
                {sortedNoteEntries.map((entry) => {
                  const isSelected =
                    entry.kind === 'book_chapter'
                      ? entry.book.slug === activeBookSlug &&
                        activeChapterId === entry.chapter.chapter_id &&
                        activeNoteFilename !== '00-总览-MOC.md'
                      : selectedSubject === activeSubjectObj.name &&
                        !activeBookSlug &&
                        activeStandaloneFilename === entry.note.filename;

                  return (
                    <button
                      key={entry.key}
                      type="button"
                      role="listitem"
                      onClick={() => {
                        if (entry.kind === 'book_chapter') {
                          onSelectChapter(entry.book.slug, entry.chapter.chapter_id, 'note');
                        } else {
                          onSelectStandaloneNote(activeSubjectObj.name, entry.note);
                        }
                      }}
                      title={entry.tooltip}
                      className={`relative flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition ${
                        isSelected
                          ? 'bg-[#EBF5FF] font-semibold text-[#0369A1] dark:bg-sky-500/15 dark:text-sky-200'
                          : 'font-medium text-[#1E293B] hover:bg-slate-200/55 dark:text-slate-200 dark:hover:bg-slate-800/55'
                      }`}
                    >
                      {isSelected && (
                        <span className="absolute inset-y-1.5 left-0 w-[2.5px] rounded-r-full bg-[#0284C7] dark:bg-sky-400" />
                      )}
                      <FileText
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isSelected
                            ? 'text-[#0284C7] dark:text-sky-400'
                            : 'text-[#94A3B8] dark:text-slate-500'
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] leading-snug">
                          {entry.displayTitle}
                        </div>
                        {entry.kind === 'book_chapter' && entry.bookSubtitle && (
                          <div className="truncate text-[10.5px] font-normal text-[#94A3B8] dark:text-slate-500">
                            {entry.bookSubtitle}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* Tab 2: 资料 (Imported Source PDFs / PPTs Only) */
          <div
            role="tabpanel"
            aria-label={`${activeSubjectObj.name}导入资料列表`}
            className="min-h-full"
          >
            {/* Compact Single-Row Header: <M> 份 + [多选合并] + [+ 添加 | ⌄] */}
            <div className="mb-1.5 flex items-center justify-between gap-1.5 px-2">
              <span
                title={`${activeSubjectObj.name} · 共 ${sourcesCount} 份资料`}
                className="min-w-0 truncate whitespace-nowrap text-[11px] font-medium tabular-nums text-[#64748B] dark:text-slate-400"
              >
                {sourcesCount} 份
              </span>

              <div className="flex shrink-0 items-center gap-1.5">
                {canMultiSelectMerge && (
                  <button
                    type="button"
                    onClick={() => (mergeMode ? exitMergeMode() : setMergeMode(true))}
                    aria-pressed={mergeMode}
                    className={`shrink-0 whitespace-nowrap text-[11px] font-medium transition ${
                      mergeMode
                        ? 'text-[#0284C7] dark:text-sky-400'
                        : 'text-[#64748B] hover:text-[#0284C7] dark:text-slate-400 dark:hover:text-sky-400'
                    }`}
                  >
                    {mergeMode ? '取消合并' : '多选合并'}
                  </button>
                )}

                <div
                  ref={addSplitBtnRef}
                  className={`inline-flex shrink-0 items-center overflow-hidden rounded-lg border transition ${
                    addPopoverOpen
                      ? 'border-[#0284C7] bg-[#EBF5FF] dark:border-sky-500/80 dark:bg-sky-950/70'
                      : 'border-[#BAE6FD] bg-[#F0F9FF] hover:border-[#7DD3FC] dark:border-sky-800/70 dark:bg-sky-950/45 dark:hover:border-sky-700'
                  }`}
                >
                  <button
                    type="button"
                    disabled={isUploading || isPickingLocal}
                    data-testid="sidebar-add-source-btn"
                    onClick={() => void handleNativeSymlinkPick()}
                    title={`选择 PDF 或 PPTX 文件添加到「${activeSubjectObj.name}」（不复制）`}
                    aria-label={`添加本地文件到 ${activeSubjectObj.name}`}
                    className="inline-flex h-6 items-center gap-1 whitespace-nowrap px-2 text-[11px] font-medium text-[#0369A1] transition hover:bg-[#E0F2FE] disabled:cursor-wait disabled:opacity-55 dark:text-sky-300 dark:hover:bg-sky-900/60"
                  >
                    {isPickingLocal || isUploading ? (
                      <Loader2 className="h-3 w-3 animate-spin text-[#0284C7] dark:text-sky-400" />
                    ) : (
                      <Plus className="h-3 w-3 text-[#0284C7] dark:text-sky-400" />
                    )}
                    <span>
                      {isPickingLocal ? '选择中…' : isUploading ? '导入中…' : '添加'}
                    </span>
                  </button>
                  <span className="h-3.5 w-px bg-[#BAE6FD] dark:bg-sky-800/70" />
                  <button
                    type="button"
                    data-testid="sidebar-add-source-options-btn"
                    onClick={handleToggleAddPopover}
                    aria-haspopup="dialog"
                    aria-expanded={addPopoverOpen}
                    aria-label="展开添加资料选项"
                    title="导入文件夹、粘贴路径、自动合并与 OCR 选项"
                    className={`inline-flex h-6 items-center gap-0.5 px-1.5 text-[#0284C7] transition hover:bg-[#E0F2FE] dark:text-sky-400 dark:hover:bg-sky-900/60 ${
                      addPopoverOpen ? 'bg-[#E0F2FE] dark:bg-sky-900/60' : ''
                    }`}
                  >
                    {(smartMerge || autoGenerate) && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[#0284C7] dark:bg-sky-400" />
                    )}
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>

            {/* Inline Upload Progress Notice */}
            {isUploading && uploadProgressLabel && (
              <div
                role="status"
                data-testid="sidebar-upload-status"
                className="mb-2 flex items-center gap-1.5 rounded-lg border border-[#BAE6FD]/80 bg-[#F0F9FF] px-2.5 py-1.5 text-[11px] font-medium text-[#0369A1] dark:border-sky-800/60 dark:bg-sky-950/45 dark:text-sky-300"
              >
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#0284C7] dark:text-sky-400" />
                <span className="min-w-0 flex-1 truncate">{uploadProgressLabel}</span>
              </div>
            )}

            {/* Inline Multi-Select Merge Bar (only when mergeMode is active) */}
            {mergeMode && (
              <div className="mb-2 rounded-xl border border-[#BAE6FD] bg-[#F0F9FF]/80 p-2 dark:border-sky-800/60 dark:bg-sky-950/35">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[#0369A1] dark:text-sky-200">
                    已选 {selectedMergeSlugs.length} 份
                  </span>
                  <button
                    type="button"
                    disabled={selectedMergeSlugs.length < 2 || isMergingBooks}
                    onClick={() => void handleConfirmMerge()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0284C7] px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-[#0369A1] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                  >
                    {isMergingBooks ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Layers className="h-3 w-3" />
                    )}
                    <span>{isMergingBooks ? '合并中' : '合并为一篇'}</span>
                  </button>
                </div>
                <input
                  type="text"
                  disabled={isMergingBooks}
                  value={mergedTitleInput}
                  onChange={(e) => {
                    setMergedTitleInput(e.target.value);
                    setTitleManuallyEdited(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      exitMergeMode();
                    } else if (
                      e.key === 'Enter' &&
                      !e.nativeEvent.isComposing &&
                      selectedMergeSlugs.length >= 2 &&
                      !isMergingBooks
                    ) {
                      e.preventDefault();
                      void handleConfirmMerge();
                    }
                  }}
                  placeholder="合并后笔记标题（可选）"
                  aria-label="合并后笔记标题"
                  className="mt-1.5 w-full rounded-lg border border-[#DCE4EE] bg-white px-2 py-1 text-[11.5px] text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#0284C7] focus:outline-none dark:border-slate-700 dark:bg-[#0D1525] dark:text-slate-100"
                />
              </div>
            )}

            {/* Full-Width Naturally-Sorted Source Files List */}
            {sourcesCount === 0 ? (
              <div className="mt-1 flex flex-col items-center rounded-xl border border-dashed border-[#CBD5E1] bg-white/85 px-3 py-5 text-center transition hover:border-[#BAE6FD] dark:border-slate-700/80 dark:bg-[#11192B]/70 dark:hover:border-sky-800/80">
                <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-xl border border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0284C7] dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-400">
                  <FileUp className="h-4 w-4" />
                </div>
                <div className="text-[12px] font-medium text-[#334155] dark:text-slate-200">
                  当前学科暂无资料
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-[#94A3B8] dark:text-slate-500">
                  支持 PDF、PPTX，可整夹导入子目录中的资料
                </p>
                <button
                  type="button"
                  disabled={isUploading || isPickingLocal}
                  data-testid="sidebar-empty-add-source-btn"
                  onClick={() => void handleNativeSymlinkPick()}
                  className="mt-3 inline-flex items-center justify-center gap-1 rounded-lg bg-[#0284C7] px-3 py-1.5 text-[11.5px] font-medium text-white shadow-sm transition hover:bg-[#0369A1] disabled:cursor-wait disabled:opacity-55 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                >
                  {(isPickingLocal || isUploading) && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>
                    {isPickingLocal
                      ? '选择中…'
                      : isUploading
                      ? '导入中…'
                      : '选择文件'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={isUploading || isPickingLocal}
                  onClick={() => void handleNativeSymlinkPick('folders')}
                  className="ml-2 text-[11.5px] text-sky-700 hover:underline disabled:opacity-55 dark:text-sky-400"
                >
                  导入文件夹
                </button>
              </div>
            ) : (
              <div className="space-y-0.5" role="list" aria-label={`${activeSubjectObj.name}资料列表`}>
                {sortedBooks.map((book) => {
                  const sourceKindNorm = normalizeSourceKind(book.source_kind);
                  const singleNote = isSingleNoteKind(sourceKindNorm);
                  const isActiveBook = book.slug === activeBookSlug;
                  const supplementsCount = book.supplements?.length ?? 0;
                  const supplementsExpanded = isSupplementsExpanded(book.slug);
                  const isCheckedForMerge =
                    mergeMode && selectedMergeSlugs.includes(book.slug);

                  /* Single-note slides / single-chapter -> Calm Flat Row */
                  if (singleNote) {
                    const soleChapter = book.chapters[0] ?? null;
                    const hasNote = Boolean(
                      soleChapter?.has_note || book.notes_completed > 0
                    );
                    const isSelected =
                      !mergeMode &&
                      isActiveBook &&
                      (!soleChapter || activeChapterId === soleChapter.chapter_id);

                    return (
                      <div key={book.slug} role="listitem">
                        <div
                          className={`group relative flex items-center gap-2 rounded-lg px-2 py-2 transition ${
                            isCheckedForMerge || isSelected
                              ? 'bg-[#EBF5FF] text-[#0369A1] dark:bg-sky-500/15 dark:text-sky-200'
                              : 'text-[#1E293B] hover:bg-slate-200/55 dark:text-slate-200 dark:hover:bg-slate-800/55'
                          }`}
                        >
                          {(isSelected || isCheckedForMerge) && (
                            <span className="absolute inset-y-1.5 left-0 w-[2.5px] rounded-r-full bg-[#0284C7] dark:bg-sky-400" />
                          )}

                          {mergeMode ? (
                            <input
                              type="checkbox"
                              checked={isCheckedForMerge}
                              disabled={isMergingBooks}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggleMergeSlug(book.slug)}
                              aria-label={`选择合并 ${book.title}`}
                              className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-[#CBD5E1] accent-[#0284C7]"
                            />
                          ) : (
                            <span
                              title={hasNote ? '已生成复习笔记' : '待生成复习笔记'}
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                hasNote
                                  ? 'bg-[#0284C7] dark:bg-sky-400'
                                  : 'bg-[#CBD5E1] dark:bg-slate-600'
                              }`}
                            />
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              if (mergeMode) {
                                toggleMergeSlug(book.slug);
                              } else if (soleChapter) {
                                onSelectChapter(book.slug, soleChapter.chapter_id, 'source');
                              }
                            }}
                            title={`${book.title} · ${book.page_count}页`}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div
                              className={`truncate text-[12.5px] leading-snug ${
                                isSelected || isCheckedForMerge
                                  ? 'font-semibold'
                                  : 'font-medium'
                              }`}
                            >
                              {book.title}
                            </div>
                          </button>

                          {/* Right slot: subtle page count by default, swaps on hover to edit/delete */}
                          {!mergeMode &&
                            (confirmDeleteSlug === book.slug ? (
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    setConfirmDeleteSlug(null);
                                    await onDeleteBook(book.slug);
                                  }}
                                  className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700"
                                >
                                  确认
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSlug(null)}
                                  className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-300"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <>
                                <span
                                  className={`shrink-0 text-[11px] tabular-nums group-hover:hidden group-has-[:focus-visible]:hidden ${
                                    isSelected
                                      ? 'text-[#0369A1]/70 dark:text-sky-300/75'
                                      : 'text-[#94A3B8] dark:text-slate-500'
                                  }`}
                                >
                                  {book.page_count}页
                                </span>
                                <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-has-[:focus-visible]:flex">
                                  <button
                                    type="button"
                                    onClick={() => onEditBook(book)}
                                    title="编辑学科与笔记模板"
                                    aria-label={`编辑 ${book.title} 分类`}
                                    className="rounded p-1 text-[#64748B] transition hover:bg-white/80 hover:text-[#0284C7] dark:text-slate-400 dark:hover:bg-slate-700/70 dark:hover:text-sky-400"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSlug(book.slug)}
                                    title="移除此资料缓存"
                                    aria-label={`删除 ${book.title}`}
                                    className="rounded p-1 text-[#64748B] transition hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </>
                            ))}

                          {mergeMode && (
                            <span className="shrink-0 text-[11px] tabular-nums text-[#94A3B8] dark:text-slate-500">
                              {book.page_count}页
                            </span>
                          )}
                        </div>

                        {/* Merged source chip ONLY when actually merged */}
                        {supplementsCount > 0 && !mergeMode && (
                          <div className="mt-0.5 pl-5">
                            <button
                              type="button"
                              onClick={() => toggleSupplementsExpand(book.slug)}
                              aria-expanded={supplementsExpanded}
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-[#64748B] transition hover:bg-[#EBF5FF] hover:text-[#0284C7] dark:text-slate-400 dark:hover:bg-sky-950/50 dark:hover:text-sky-300"
                            >
                              {supplementsExpanded ? (
                                <ChevronDown className="h-3 w-3 shrink-0" />
                              ) : (
                                <ChevronRight className="h-3 w-3 shrink-0" />
                              )}
                              <span>含 {supplementsCount} 份</span>
                            </button>
                          </div>
                        )}

                        {!mergeMode && renderMergedSupplementsSublist(book)}
                      </div>
                    );
                  }

                  /* Multi-chapter textbook -> Flat Expandable Row */
                  const expanded = isBookExpanded(book.slug);
                  const isMocActive =
                    isActiveBook && activeNoteFilename === '00-总览-MOC.md';

                  return (
                    <div key={book.slug} role="listitem">
                      <div
                        className={`group relative flex items-center gap-1.5 rounded-lg px-1.5 py-2 transition ${
                          isCheckedForMerge
                            ? 'bg-[#EBF5FF] text-[#0369A1] dark:bg-sky-500/15 dark:text-sky-200'
                            : isActiveBook
                            ? 'bg-slate-200/50 text-[#0F172A] dark:bg-slate-800/60 dark:text-slate-100'
                            : 'text-[#1E293B] hover:bg-slate-200/55 dark:text-slate-200 dark:hover:bg-slate-800/55'
                        }`}
                      >
                        {mergeMode ? (
                          <input
                            type="checkbox"
                            checked={isCheckedForMerge}
                            disabled={isMergingBooks}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggleMergeSlug(book.slug)}
                            aria-label={`选择合并 ${book.title}`}
                            className="ml-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-[#CBD5E1] accent-[#0284C7]"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => toggleBookExpand(book.slug)}
                            aria-label={expanded ? '折叠章节' : '展开章节'}
                            className="shrink-0 rounded p-0.5 text-[#94A3B8] hover:text-[#475569] dark:text-slate-500 dark:hover:text-slate-200"
                          >
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            if (mergeMode) {
                              toggleMergeSlug(book.slug);
                              return;
                            }
                            setExpandedBooks((prev) => ({
                              ...prev,
                              [book.slug]: true,
                            }));
                            if (book.chapters.length > 0) {
                              onSelectChapter(book.slug, book.chapters[0].chapter_id, 'source');
                            } else {
                              onSelectMoc(book.slug);
                            }
                          }}
                          title={`${book.title} · ${book.page_count}页 · ${book.notes_completed}/${book.chapters_total}章`}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate text-[12.5px] font-medium leading-snug">
                            {book.title}
                          </div>
                        </button>

                        {!mergeMode &&
                          (confirmDeleteSlug === book.slug ? (
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  setConfirmDeleteSlug(null);
                                  await onDeleteBook(book.slug);
                                }}
                                className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700"
                              >
                                确认
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteSlug(null)}
                                className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-300"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <>
                              <span className="shrink-0 text-[11px] tabular-nums text-[#94A3B8] group-hover:hidden group-has-[:focus-visible]:hidden dark:text-slate-500">
                                {book.notes_completed}/{book.chapters_total}章
                              </span>
                              <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-has-[:focus-visible]:flex">
                                <button
                                  type="button"
                                  onClick={() => onEditBook(book)}
                                  title="编辑学科与笔记模板"
                                  aria-label={`编辑 ${book.title} 分类`}
                                  className="rounded p-1 text-[#64748B] transition hover:bg-white/80 hover:text-[#0284C7] dark:text-slate-400 dark:hover:bg-slate-700/70 dark:hover:text-sky-400"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSlug(book.slug)}
                                  title="删除此书缓存"
                                  aria-label={`删除 ${book.title}`}
                                  className="rounded p-1 text-[#64748B] transition hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </>
                          ))}
                      </div>

                      {supplementsCount > 0 && !mergeMode && (
                        <div className="mt-0.5 pl-5">
                          <button
                            type="button"
                            onClick={() => toggleSupplementsExpand(book.slug)}
                            aria-expanded={supplementsExpanded}
                            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-[#64748B] transition hover:bg-[#EBF5FF] hover:text-[#0284C7] dark:text-slate-400 dark:hover:bg-sky-950/50 dark:hover:text-sky-300"
                          >
                            {supplementsExpanded ? (
                              <ChevronDown className="h-3 w-3 shrink-0" />
                            ) : (
                              <ChevronRight className="h-3 w-3 shrink-0" />
                            )}
                            <span>含 {supplementsCount} 份</span>
                          </button>
                        </div>
                      )}

                      {!mergeMode && renderMergedSupplementsSublist(book)}

                      {!mergeMode && expanded && (
                        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-[#E5EAF0] pl-2 dark:border-slate-800">
                          <button
                            type="button"
                            onClick={() => onSelectMoc(book.slug)}
                            className={`relative flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11.5px] font-medium transition ${
                              isMocActive
                                ? 'bg-[#EBF5FF] text-[#0369A1] dark:bg-sky-500/15 dark:text-sky-300'
                                : 'text-[#64748B] hover:bg-slate-200/50 hover:text-[#0F172A] dark:text-slate-400 dark:hover:bg-slate-800/60'
                            }`}
                          >
                            <MapIcon className="h-3 w-3 shrink-0" />
                            <span className="truncate">00-总览-MOC.md</span>
                          </button>

                          {book.chapters.map((ch) => {
                            const isChapterSelected =
                              isActiveBook &&
                              activeChapterId === ch.chapter_id &&
                              activeNoteFilename !== '00-总览-MOC.md';

                            return (
                              <button
                                key={ch.chapter_id}
                                type="button"
                                onClick={() => onSelectChapter(book.slug, ch.chapter_id, 'source')}
                                className={`relative flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                                  isChapterSelected
                                    ? 'bg-[#EBF5FF] text-[#0369A1] dark:bg-sky-500/15 dark:text-sky-300'
                                    : 'text-[#334155] hover:bg-slate-200/50 hover:text-[#0F172A] dark:text-slate-300 dark:hover:bg-slate-800/60'
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    ch.has_note
                                      ? 'bg-[#0284C7] dark:bg-sky-400'
                                      : 'bg-[#CBD5E1] dark:bg-slate-600'
                                  }`}
                                />
                                <span
                                  className={`min-w-0 flex-1 truncate text-[12px] ${
                                    isChapterSelected ? 'font-semibold' : 'font-medium'
                                  }`}
                                >
                                  {ch.title}
                                </span>
                                <span className="shrink-0 text-[10.5px] tabular-nums text-[#94A3B8] dark:text-slate-500">
                                  P{ch.start_page}–{ch.end_page}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
        </div>
      </div>

      {/* Portaled Fixed Import Options Popover (never clipped by narrow sidebar) */}
      {addPopoverOpen &&
        activeSubjectObj &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={addPopoverRef}
            role="dialog"
            aria-label={`添加资料到「${activeSubjectObj.name}」`}
            data-testid="sidebar-add-source-popover"
            style={{
              position: 'fixed',
              top: popoverPos ? `${popoverPos.top}px` : undefined,
              left: popoverPos ? `${popoverPos.left}px` : undefined,
              visibility: popoverPos ? 'visible' : 'hidden',
            }}
            className="z-50 w-[288px] max-w-[calc(100vw-24px)] max-h-[calc(100vh-24px)] overflow-y-auto rounded-xl border border-[#DCE4EE] bg-white p-3 shadow-lg dark:border-slate-700 dark:bg-[#11192B]"
          >
            {/* 1) Header */}
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span
                title={`添加资料到「${activeSubjectObj.name}」`}
                className="min-w-0 truncate text-xs font-semibold text-[#0F172A] dark:text-slate-100"
              >
                添加资料到「{activeSubjectObj.name}」
              </span>
              <button
                type="button"
                onClick={() => setAddPopoverOpen(false)}
                aria-label="关闭添加资料选项"
                className="shrink-0 rounded p-0.5 text-[#94A3B8] transition hover:bg-slate-100 hover:text-[#475569] dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* 2) Primary Action: Native Symlink Picker */}
            <button
              type="button"
              disabled={isUploading || isPickingLocal}
              onClick={() => void handleNativeSymlinkPick()}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0284C7] px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-[#0369A1] disabled:cursor-wait disabled:opacity-55 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              {isPickingLocal || isUploading ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <Link2 className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">
                {isPickingLocal
                  ? '正在打开文件选择…'
                  : isUploading
                  ? '正在导入资料…'
                  : '选择文件'}
              </span>
            </button>

            <div className="mt-2 flex justify-between text-xs text-sky-700 dark:text-sky-400">
              <button type="button" disabled={isUploading || isPickingLocal}
                onClick={() => void handleNativeSymlinkPick('folders')}>导入文件夹</button>
              <button type="button" disabled={isUploading || isPickingLocal}
                onClick={() => void handleNativeSymlinkPick('mixed')}>混选文件和文件夹</button>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              整夹导入会查找子文件夹中的 PDF、PPTX。仅链接本地文件，不复制。
            </p>
            {pickerError && <p role="alert" className="mt-2 text-xs text-amber-700 dark:text-amber-400">{pickerError}</p>}

            {/* 4) Local Path Paste Input */}
            <div className="mt-2.5 border-t border-[#EDF1F5] pt-2.5 dark:border-slate-800">
              <label
                htmlFor="sidebar-local-symlink-path-input"
                className="mb-1 block text-[10.5px] font-medium text-[#64748B] dark:text-slate-400"
              >
                或粘贴本地文件或文件夹路径
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="sidebar-local-symlink-path-input"
                  type="text"
                  disabled={isUploading || isPickingLocal}
                  value={localPathInput}
                  onChange={(e) => setLocalPathInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleSubmitLocalPath();
                    }
                  }}
                  placeholder="输入绝对路径，回车导入"
                  aria-label="或粘贴本地文件或文件夹路径"
                  className="min-w-0 flex-1 rounded-lg border border-[#DCE4EE] bg-[#F8FAFC] px-2.5 py-1.5 font-mono text-[11px] text-[#0F172A] placeholder:font-sans placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0284C7]/12 disabled:opacity-50 dark:border-slate-700/80 dark:bg-[#0D1525] dark:text-slate-100 dark:focus:border-sky-400"
                />
                <button
                  type="button"
                  disabled={!localPathInput.trim() || isUploading || isPickingLocal}
                  onClick={() => void handleSubmitLocalPath()}
                  title="以软链接方式导入本地路径"
                  className="shrink-0 rounded-lg border border-[#BAE6FD] bg-[#F0F9FF] px-2.5 py-1.5 text-[11px] font-medium text-[#0369A1] transition hover:bg-[#E0F2FE] disabled:cursor-not-allowed disabled:opacity-45 dark:border-sky-800/70 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-900/60"
                >
                  导入
                </button>
              </div>
            </div>

            {/* 5) Compact Options */}
            <div className="mt-2.5 space-y-2 border-t border-[#EDF1F5] pt-2.5 dark:border-slate-800">
              <label className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-[#334155] dark:text-slate-200">
                <span>智能识别自动合并</span>
                <input
                  type="checkbox"
                  checked={smartMerge}
                  onChange={(e) => setSmartMerge(e.target.checked)}
                  className="h-3.5 w-3.5 shrink-0 rounded border-[#CBD5E1] accent-[#0284C7]"
                />
              </label>

              <div>
                <label
                  title={cliAutoGenerateHint || undefined}
                  className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-[#334155] dark:text-slate-200"
                >
                  <span>导入后自动调用 CLI 生成笔记</span>
                  <input
                    type="checkbox"
                    checked={autoGenerate}
                    onChange={(e) => setAutoGenerate(e.target.checked)}
                    className="h-3.5 w-3.5 shrink-0 rounded border-[#CBD5E1] accent-[#0284C7]"
                  />
                </label>
                {autoGenerate && cliAutoGenerateHint && (
                  <div className="mt-0.5 text-[10px] text-[#64748B] dark:text-slate-400">
                    {cliAutoGenerateHint}
                  </div>
                )}
              </div>

              <div className="pt-0.5">
                <div className="mb-1 text-[10.5px] font-medium text-[#64748B] dark:text-slate-400">
                  OCR 模式
                </div>
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#F1F5F9] p-0.5 dark:bg-slate-800/80">
                  {OCR_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setOcrMode(opt.value)}
                      className={`rounded-md py-0.5 text-[10.5px] font-medium transition ${
                        ocrMode === opt.value
                          ? 'bg-white text-[#0369A1] shadow-sm dark:bg-slate-700 dark:text-sky-300'
                          : 'text-[#64748B] hover:text-[#0F172A] dark:text-slate-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Slim Background Jobs Strip — Completely Hidden When Idle */}
      {visibleJobs.length > 0 && (
        <div className="shrink-0 border-t border-[#E5EAF0] bg-[#FAFBFD] px-3 py-2 dark:border-slate-800 dark:bg-[#0D1424]">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {activeJobCount > 0 ? (
                <Loader2 className="h-3 w-3 animate-spin text-[#0284C7] dark:text-sky-400" />
              ) : (
                <Layers className="h-3 w-3 text-[#64748B] dark:text-slate-400" />
              )}
              <span className="text-[11px] font-semibold text-[#334155] dark:text-slate-200">
                后台任务
              </span>
              <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-medium leading-none text-[#64748B] dark:bg-slate-800 dark:text-slate-400">
                {activeJobCount > 0 ? `${activeJobCount} 进行中` : visibleJobs.length}
              </span>
            </div>
            {hasDismissibleJobs && (
              <button
                type="button"
                onClick={handleDismissFinishedJobs}
                className="text-[10.5px] font-medium text-[#64748B] transition hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-slate-200"
              >
                清除
              </button>
            )}
          </div>

          <div className="max-h-32 space-y-1.5 overflow-y-auto">
            {visibleJobs.map((job) => {
              const running = isJobActive(job);
              const failed = job.status === 'failed';
              const completed = job.status === 'completed';
              const cancelled = job.status === 'cancelled';
              const pct = getJobProgressPercent(job);
              const statusText = formatJobStatusText(job);
              const targetBookSlug = job.book_slug || job.target_slug;
              const targetBook = targetBookSlug
                ? books.find((b) => b.slug === targetBookSlug)
                : null;

              return (
                <div
                  key={job.job_id}
                  onClick={() => {
                    if (completed && targetBook && targetBook.chapters.length > 0) {
                      const matchedChapter =
                        (job.target_chapter_id &&
                          targetBook.chapters.find(
                            (c) => c.chapter_id === job.target_chapter_id
                          )) ||
                        targetBook.chapters[0];
                      const openAs =
                        matchedChapter?.has_note || targetBook.notes_completed > 0
                          ? 'note'
                          : 'source';
                      onSelectChapter(targetBook.slug, matchedChapter.chapter_id, openAs);
                    }
                  }}
                  className={`rounded-lg border px-2 py-1.5 transition ${
                    completed && targetBook
                      ? 'cursor-pointer border-[#E5EAF0] bg-white hover:border-[#BAE6FD] dark:border-slate-800 dark:bg-[#11192B] dark:hover:border-sky-800'
                      : 'border-[#EDF1F5] bg-white dark:border-slate-800 dark:bg-[#11192B]'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    {job.status === 'parsing' || job.status === 'generating' ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#0284C7] dark:text-sky-400" />
                    ) : job.status === 'queued' ? (
                      <Clock className="h-3 w-3 shrink-0 text-[#64748B] dark:text-slate-400" />
                    ) : completed ? (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-[#0284C7] dark:text-sky-400" />
                    ) : failed ? (
                      <AlertCircle className="h-3 w-3 shrink-0 text-rose-500 dark:text-rose-400" />
                    ) : (
                      <X className="h-3 w-3 shrink-0 text-[#94A3B8] dark:text-slate-500" />
                    )}

                    <span
                      title={[job.subject, job.file_name].filter(Boolean).join(" · ")}
                      className="min-w-0 flex-1 truncate text-[11px] font-medium text-[#1E293B] dark:text-slate-200"
                    >
                      {job.subject && job.subject !== activeSubjectName ? `${job.subject} · ` : null}{job.file_name}
                    </span>

                    {running && (
                      <button
                        type="button"
                        disabled={cancellingJobId === job.job_id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCancelClick(job.job_id);
                        }}
                        title="取消后台任务"
                        aria-label={`取消任务 ${job.file_name}`}
                        className="shrink-0 rounded p-0.5 text-[#94A3B8] transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div
                    className={`mt-0.5 flex items-center justify-between gap-2 text-[10px] ${
                      failed
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-[#64748B] dark:text-slate-400'
                    }`}
                  >
                    <span className="min-w-0 truncate">{statusText}</span>
                    {running && job.progress_total > 0 && (
                      <span className="shrink-0 tabular-nums">
                        {job.progress_current}/{job.progress_total}
                      </span>
                    )}
                  </div>

                  {(running || failed) && (
                    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[#E2E8F0] dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          failed
                            ? 'bg-rose-500 dark:bg-rose-400'
                            : cancelled
                            ? 'bg-slate-300 dark:bg-slate-600'
                            : 'bg-[#0284C7] dark:bg-sky-400'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Single Quiet Bottom Vault Status Footer (NO duplicate gear icon!) */}
      <div className="shrink-0 border-t border-[#E5EAF0] px-3 py-2 dark:border-slate-800">
        {obsidianConnected ? (
          <button
            type="button"
            onClick={onOpenSettings}
            title={`Obsidian 仓库：${connectedVaultName}/${configuredSubdir}（点击配置或切换）`}
            className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] text-[#64748B] transition hover:bg-slate-200/50 hover:text-[#0F172A] dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-200"
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#0284C7] dark:bg-sky-400" />
            <span className="min-w-0 flex-1 truncate font-mono">
              {connectedVaultName}/{configuredSubdir}
            </span>
          </button>
        ) : (
          <button
            type="button"
            disabled={isConnectingObsidian}
            onClick={() =>
              void onConnectObsidian({
                auto_detect: true,
                subdir: configuredSubdir,
              })
            }
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0284C7] px-2.5 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-[#0369A1] disabled:cursor-wait disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
          >
            {isConnectingObsidian ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )}
            <span>{isConnectingObsidian ? '正在检测连接…' : '一键连接 Obsidian'}</span>
          </button>
        )}
      </div>
    </aside>
  );
};
