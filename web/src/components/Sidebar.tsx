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
  FileCode2,
  FileText,
  FileUp,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  Map as MapIcon,
  Moon,
  PanelLeftClose,
  Pencil,
  Plus,
  Presentation,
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
import { SubjectSwitcher } from './SubjectSwitcher';
import { NoteExplorerTree } from './NoteExplorerTree';
import { SourceExplorerTree } from './SourceExplorerTree';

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
  onCreateFolder: (subjectName: string, folderPath: string) => Promise<boolean>;
  onRenameFolder: (subjectName: string, oldPath: string, newPath: string) => Promise<boolean>;
  onDeleteFolder: (subjectName: string, folderPath: string, recursive: boolean) => Promise<boolean>;
  onCreateNote: (subjectName: string, notePath: string) => Promise<boolean>;
  onMoveNote: (subjectName: string, oldPath: string, newPath: string) => Promise<boolean>;
  onMoveNotesToFolder: (
    subjectName: string,
    notePaths: string[],
    targetFolder: string
  ) => Promise<boolean>;
  onDeleteNote: (subjectName: string, notePath: string) => Promise<boolean>;
  onDeleteNotes: (subjectName: string, notePaths: string[]) => Promise<boolean>;
  onCreateSourceFolder: (subjectName: string, folderPath: string) => Promise<boolean>;
  onRenameSourceFolder: (subjectName: string, oldPath: string, newPath: string) => Promise<boolean>;
  onDeleteSourceFolder: (subjectName: string, folderPath: string) => Promise<boolean>;
  onMoveBooksToFolder: (slugs: string[], folderPath: string) => Promise<boolean>;
  onCancelJob: (jobId: string) => Promise<void>;
  onEditBook: (book: BookSummary) => void;
  onDeleteBook: (slug: string) => Promise<void>;
  onDeleteBooks: (slugs: string[]) => Promise<boolean>;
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
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onCreateNote,
  onMoveNote,
  onMoveNotesToFolder,
  onDeleteNote,
  onDeleteNotes,
  onCreateSourceFolder,
  onRenameSourceFolder,
  onDeleteSourceFolder,
  onMoveBooksToFolder,
  onCancelJob,
  onEditBook,
  onDeleteBook,
  onDeleteBooks,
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
      const base = noteItem.filename.includes('/')
        ? noteItem.filename.slice(noteItem.filename.lastIndexOf('/') + 1)
        : noteItem.filename;
      const displayTitle = base.replace(/\.md$/i, '');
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

  // Sync default OCR mode from backend config
  useEffect(() => {
    if (config?.default_ocr_mode) {
      setOcrMode(config.default_ocr_mode);
    }
  }, [config?.default_ocr_mode]);

  // Close import popover whenever active subject changes
  useEffect(() => {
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
      <div className="ml-4 mt-1 space-y-1 border-l border-line pl-2.5">
        {list.map((sup) => {
          const isSplittingThis =
            splittingSupplementKey === `${book.slug}:${sup.supplement_id}`;
          const displayName = sup.file_name || sup.title;

          return (
            <div
              key={sup.supplement_id}
              className="flex items-center justify-between gap-1.5 rounded bg-panel/80 px-2 py-1 text-[11px]"
            >
              <span
                title={`${displayName} · ${sup.page_count} 页`}
                className="min-w-0 flex-1 truncate text-ink-2"
              >
                {displayName}
              </span>
              <button
                type="button"
                disabled={splittingSupplementKey !== null}
                onClick={() => void onSplitSupplement(book.slug, sup.supplement_id)}
                title={`将「${displayName}」拆出为独立资料`}
                aria-label={`拆出 ${displayName}`}
                className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-ink-2 transition hover:bg-selected hover:text-accent disabled:cursor-wait disabled:opacity-45"
              >
                {isSplittingThis ? (
                  <Loader2 className="h-2.5 w-2.5 animate-spin text-accent" />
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
      className="flex h-full shrink-0 flex-col overflow-hidden border-r border-line bg-paper"
    >
      {/* Single Compact 48px Header */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-line-strong/80 bg-selected text-accent">
            <BookMarked className="h-3.5 w-3.5" />
          </div>
          <span className="truncate text-[13.5px] font-semibold tracking-tight text-ink">
            AI 复习工作台
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleTheme}
            title={isDark ? '切换浅色主题' : '切换深色主题'}
            aria-label={isDark ? '切换浅色主题' : '切换深色主题'}
            className="rounded p-1.5 text-ink-2 transition hover:bg-line/60 hover:text-ink"
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            title="工作台与 Obsidian 设置"
            aria-label="打开设置"
            className="rounded p-1.5 text-ink-2 transition hover:bg-line/60 hover:text-ink"
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            title="收起侧边栏 (Cmd/Ctrl + B)"
            aria-label="收起侧边栏"
            className="rounded p-1.5 text-ink-2 transition hover:bg-line/60 hover:text-ink"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Zone A: Compact Searchable Subject Switcher Dropdown */}
      <div className="shrink-0 border-b border-line px-3 py-2.5">
        <SubjectSwitcher
          subjects={subjects}
          activeSubjectName={activeSubjectName}
          isCreatingSubject={isCreatingSubject}
          onSelectSubject={onSelectSubject}
          onOpenNewSubject={() => setShowNewSubjectForm(true)}
        />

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
              className="min-w-0 flex-1 rounded border border-line bg-panel px-2.5 py-1 text-[12px] text-ink placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/12 disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={!newSubjectName.trim() || isCreatingSubject}
              className="inline-flex shrink-0 items-center justify-center rounded bg-solid px-2.5 py-1 text-[11.5px] font-medium text-solid-fg transition hover:bg-solid-hover disabled:cursor-not-allowed disabled:opacity-45"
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
              className="shrink-0 rounded p-1 text-ink-3 transition hover:bg-line/60 hover:text-ink-2"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        )}
      </div>

      {/* Zone A2: Quiet Underline Switcher (笔记 | 资料) */}
      {activeSubjectObj && (
        <div
          role="tablist"
          aria-label="笔记与资料切换"
          className="flex shrink-0 items-stretch gap-4 border-b border-line px-3.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'notes'}
            onClick={() => {
              setActiveTab('notes');
              setConfirmDeleteSlug(null);
              setAddPopoverOpen(false);
            }}
            className={`-mb-px inline-flex items-center gap-1 border-b-[1.5px] py-2 text-[12px] whitespace-nowrap transition ${
              activeTab === 'notes'
                ? 'border-accent font-semibold text-ink'
                : 'border-transparent font-medium text-ink-3 hover:text-ink-2'
            }`}
          >
            <span>笔记</span>
            <span className="text-[11px] font-normal tabular-nums text-ink-3">
              ({notesCount})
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
            className={`-mb-px inline-flex items-center gap-1 border-b-[1.5px] py-2 text-[12px] whitespace-nowrap transition ${
              activeTab === 'sources'
                ? 'border-accent font-semibold text-ink'
                : 'border-transparent font-medium text-ink-3 hover:text-ink-2'
            }`}
          >
            <span>资料</span>
            <span className="text-[11px] font-normal tabular-nums text-ink-3">
              ({sourcesCount})
            </span>
          </button>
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
            <p className="text-xs font-medium text-ink-2">
              还没有学科目录
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-3">
              点击上方「+ 新建学科」，或在右侧直接自由提问。
            </p>
          </div>
        ) : activeTab === 'notes' ? (
          /* Tab 1: 笔记 (VS Code-style Folder & Note Explorer) */
          <NoteExplorerTree
            subject={activeSubjectObj}
            entries={sortedNoteEntries}
            isSubjectMocSelected={isSubjectMocSelected}
            activeBookSlug={activeBookSlug}
            activeChapterId={activeChapterId}
            activeNoteFilename={activeNoteFilename}
            activeStandaloneFilename={activeStandaloneFilename}
            onSelectSubjectMoc={() => onSelectSubject(activeSubjectObj.name)}
            onSelectStandaloneNote={onSelectStandaloneNote}
            onSelectChapter={onSelectChapter}
            onCreateFolder={onCreateFolder}
            onRenameFolder={onRenameFolder}
            onDeleteFolder={onDeleteFolder}
            onCreateNote={onCreateNote}
            onMoveNote={onMoveNote}
            onMoveNotesToFolder={onMoveNotesToFolder}
            onDeleteNote={onDeleteNote}
            onDeleteNotes={onDeleteNotes}
            onSwitchToSources={() => setActiveTab('sources')}
          />
        ) : (
          /* Tab 2: 资料 (VS Code-style Source Folder Tree + Imported PDFs / PPTs) */
          <SourceExplorerTree
            subjectName={activeSubjectObj.name}
            sourceFolders={activeSubjectObj.source_folders ?? []}
            books={sortedBooks}
            onCreateFolder={onCreateSourceFolder}
            onRenameFolder={onRenameSourceFolder}
            onDeleteFolder={onDeleteSourceFolder}
            onMoveBooksToFolder={onMoveBooksToFolder}
            onDeleteBooks={onDeleteBooks}
            onOpenBook={(book) => {
              const soleChapter = book.chapters[0] ?? null;
              if (soleChapter) {
                onSelectChapter(book.slug, soleChapter.chapter_id, 'source');
              } else {
                onSelectMoc(book.slug);
              }
            }}
            onEditBook={onEditBook}
            headerRightActions={
              <div
                ref={addSplitBtnRef}
                className={`inline-flex shrink-0 items-center overflow-hidden rounded border transition ${
                  addPopoverOpen
                    ? 'border-accent bg-selected'
                    : 'border-line-strong bg-selected hover:border-line-strong'
                }`}
              >
                <button
                  type="button"
                  disabled={isUploading || isPickingLocal}
                  data-testid="sidebar-add-source-btn"
                  onClick={() => void handleNativeSymlinkPick()}
                  title={`选择学习资料（PDF/PPTX/MD/Word/TXT/Notebook/HTML/图片）添加到「${activeSubjectObj.name}」（不复制）`}
                  aria-label={`添加本地文件到 ${activeSubjectObj.name}`}
                  className="inline-flex h-6 items-center gap-1 whitespace-nowrap px-2 text-[11px] font-medium text-accent transition hover:bg-selected disabled:cursor-wait disabled:opacity-55"
                >
                  {isPickingLocal || isUploading ? (
                    <Loader2 className="h-3 w-3 animate-spin text-accent" />
                  ) : (
                    <Plus className="h-3 w-3 text-accent" />
                  )}
                  <span>
                    {isPickingLocal ? '选择中…' : isUploading ? '导入中…' : '添加'}
                  </span>
                </button>
                <span className="h-3.5 w-px bg-selected" />
                <button
                  type="button"
                  data-testid="sidebar-add-source-options-btn"
                  onClick={handleToggleAddPopover}
                  aria-haspopup="dialog"
                  aria-expanded={addPopoverOpen}
                  aria-label="展开添加资料选项"
                  title="导入文件夹、粘贴路径、自动合并与 OCR 选项"
                  className={`inline-flex h-6 items-center gap-0.5 px-1.5 text-accent transition hover:bg-selected   ${
                    addPopoverOpen ? 'bg-selected' : ''
                  }`}
                >
                  {(smartMerge || autoGenerate) && (
                    <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                  )}
                  <ChevronDown className="h-3 w-3" />
                </button>
              </div>
            }
            statusBanner={
              isUploading && uploadProgressLabel ? (
                <div
                  role="status"
                  data-testid="sidebar-upload-status"
                  className="mb-2 flex items-center gap-1.5 rounded border border-line-strong/80 bg-selected px-2.5 py-1.5 text-[11px] font-medium text-accent"
                >
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" />
                  <span className="min-w-0 flex-1 truncate">{uploadProgressLabel}</span>
                </div>
              ) : null
            }
            emptyPlaceholder={
              <div className="mt-1 flex flex-col items-center rounded-md border border-dashed border-line-strong bg-panel/85 px-3 py-5 text-center transition hover:border-line-strong">
                <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-md border border-line-strong/80 bg-selected text-accent">
                  <FileUp className="h-4 w-4" />
                </div>
                <div className="text-[12px] font-medium text-ink-2">
                  当前学科暂无资料
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-ink-3">
                  支持 PDF、PPTX、Markdown、Word、TXT、Notebook 等，可整夹导入
                </p>
                <button
                  type="button"
                  disabled={isUploading || isPickingLocal}
                  data-testid="sidebar-empty-add-source-btn"
                  onClick={() => void handleNativeSymlinkPick()}
                  className="mt-3 inline-flex items-center justify-center gap-1 rounded bg-solid px-3 py-1.5 text-[11.5px] font-medium text-solid-fg transition hover:bg-solid-hover disabled:cursor-wait disabled:opacity-55"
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
                  className="ml-2 text-[11.5px] text-accent hover:underline disabled:opacity-55"
                >
                  导入文件夹
                </button>
              </div>
            }
            renderBookItem={(book, itemState) => {
                  const sourceKindNorm = normalizeSourceKind(book.source_kind);
                  const singleNote = isSingleNoteKind(sourceKindNorm);
                  const isActiveBook = book.slug === activeBookSlug;
                  const supplementsCount = book.supplements?.length ?? 0;
                  const supplementsExpanded = isSupplementsExpanded(book.slug);
                  const isSlidesFile =
                    /\.pptx?$/i.test(book.file_name || '') ||
                    sourceKindNorm === 'slides';
                  const isMarkupCodeFile = /\.(md|markdown|ipynb|html?|tex|rst)$/i.test(
                    book.file_name || ''
                  );
                  const isImageFile = /\.(png|jpe?g|webp)$/i.test(
                    book.file_name || ''
                  );

                  /* Single-note slides / single-chapter -> VS Code Compact File Row */
                  if (singleNote) {
                    const soleChapter = book.chapters[0] ?? null;
                    const hasNote = Boolean(
                      soleChapter?.has_note || book.notes_completed > 0
                    );
                    const isActiveItem =
                      isActiveBook &&
                      (!soleChapter || activeChapterId === soleChapter.chapter_id);

                    return (
                      <div key={book.slug} role="listitem">
                        <div
                          onContextMenu={itemState.onItemContextMenu}
                          className={`group relative flex items-center gap-1.5 rounded px-2 py-[5px] transition-colors duration-75 ${
                            itemState.isMultiSelected
                              ? 'bg-accent/[0.11] ring-1 ring-inset ring-accent/45 text-ink'
                              : isActiveItem
                              ? 'bg-selected font-semibold text-ink'
                              : 'text-ink-2 hover:bg-muted hover:text-ink'
                          }`}
                        >
                          {isActiveItem && !itemState.isMultiSelected && (
                            <span className="absolute inset-y-1 left-0 w-[2px] bg-accent" />
                          )}

                          <button
                            type="button"
                            onClick={(e) =>
                              itemState.onItemClick(e, () => {
                                if (soleChapter) {
                                  onSelectChapter(
                                    book.slug,
                                    soleChapter.chapter_id,
                                    'source'
                                  );
                                }
                              })
                            }
                            title={`${book.title} · ${book.page_count}页${hasNote ? ' · 已生成笔记' : ''}（支持 Cmd/Shift 多选与拖拽）`}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            <span className="relative flex shrink-0 items-center justify-center">
                              {isSlidesFile ? (
                                <Presentation
                                  className={`h-3.5 w-3.5 ${
                                    isActiveItem || itemState.isMultiSelected
                                      ? 'text-accent'
                                      : 'text-ink-3'
                                  }`}
                                />
                              ) : isImageFile ? (
                                <ImageIcon
                                  className={`h-3.5 w-3.5 ${
                                    isActiveItem || itemState.isMultiSelected
                                      ? 'text-accent'
                                      : 'text-ink-3'
                                  }`}
                                />
                              ) : isMarkupCodeFile ? (
                                <FileCode2
                                  className={`h-3.5 w-3.5 ${
                                    isActiveItem || itemState.isMultiSelected
                                      ? 'text-accent'
                                      : 'text-ink-3'
                                  }`}
                                />
                              ) : (
                                <FileText
                                  className={`h-3.5 w-3.5 ${
                                    isActiveItem || itemState.isMultiSelected
                                      ? 'text-accent'
                                      : 'text-ink-3'
                                  }`}
                                />
                              )}
                              {hasNote && (
                                <span
                                  aria-hidden="true"
                                  className="absolute -right-0.5 -bottom-0.5 h-1.5 w-1.5 rounded-full bg-accent ring-1 ring-paper"
                                />
                              )}
                            </span>
                            <div
                              className={`min-w-0 flex-1 truncate text-[12.5px] leading-snug ${
                                isActiveItem ? 'font-semibold' : 'font-normal'
                              }`}
                            >
                              {book.title}
                            </div>
                          </button>

                          {/* Right slot: subtle page count by default, swaps on hover to edit/delete */}
                          {confirmDeleteSlug === book.slug ? (
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteSlug(null);
                                  await onDeleteBook(book.slug);
                                }}
                                className="rounded bg-bad px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-bad"
                              >
                                确认
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteSlug(null);
                                }}
                                className="rounded bg-line/80 px-1.5 py-0.5 text-[10px] text-ink-2 hover:bg-line"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <>
                              <span
                                className={`shrink-0 font-mono text-[10.5px] tabular-nums group-hover:hidden group-has-[:focus-visible]:hidden ${
                                  isActiveItem || itemState.isMultiSelected
                                    ? 'text-ink-2'
                                    : 'text-ink-3'
                                }`}
                              >
                                {book.page_count}p
                              </span>
                              <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-has-[:focus-visible]:flex">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onEditBook(book);
                                  }}
                                  title="编辑学科与笔记模板"
                                  aria-label={`编辑 ${book.title} 分类`}
                                  className="rounded p-0.5 text-ink-3 transition hover:bg-panel hover:text-ink"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteSlug(book.slug);
                                  }}
                                  title="移除此资料缓存"
                                  aria-label={`删除 ${book.title}`}
                                  className="rounded p-0.5 text-ink-3 transition hover:bg-bad-soft hover:text-bad"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </>
                          )}
                        </div>

                        {/* Merged source chip ONLY when actually merged */}
                        {supplementsCount > 0 && (
                          <div className="mt-0.5 pl-5">
                            <button
                              type="button"
                              onClick={() => toggleSupplementsExpand(book.slug)}
                              aria-expanded={supplementsExpanded}
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-ink-2 transition hover:bg-selected hover:text-accent"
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

                        {renderMergedSupplementsSublist(book)}
                      </div>
                    );
                  }

                  /* Multi-chapter textbook -> VS Code Expandable File Row */
                  const expanded = isBookExpanded(book.slug);
                  const isMocActive =
                    isActiveBook && activeNoteFilename === '00-总览-MOC.md';

                  return (
                    <div key={book.slug} role="listitem">
                      <div
                        onContextMenu={itemState.onItemContextMenu}
                        className={`group relative flex items-center gap-1 rounded px-1.5 py-[5px] transition-colors duration-75 ${
                          itemState.isMultiSelected
                            ? 'bg-accent/[0.11] ring-1 ring-inset ring-accent/45 text-ink'
                            : isActiveBook
                            ? 'bg-muted/80 font-medium text-ink'
                            : 'text-ink-2 hover:bg-muted hover:text-ink'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleBookExpand(book.slug);
                          }}
                          aria-label={expanded ? '折叠章节' : '展开章节'}
                          className="shrink-0 rounded p-0.5 text-ink-3 hover:text-ink-2"
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={(e) =>
                            itemState.onItemClick(e, () => {
                              setExpandedBooks((prev) => ({
                                ...prev,
                                [book.slug]: true,
                              }));
                              if (book.chapters.length > 0) {
                                onSelectChapter(
                                  book.slug,
                                  book.chapters[0].chapter_id,
                                  'source'
                                );
                              } else {
                                onSelectMoc(book.slug);
                              }
                            })
                          }
                          title={`${book.title} · ${book.page_count}页 · ${book.notes_completed}/${book.chapters_total}章`}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <FileText
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isActiveBook || itemState.isMultiSelected
                                ? 'text-accent'
                                : 'text-ink-3'
                            }`}
                          />
                          <div className="min-w-0 flex-1 truncate text-[12.5px] leading-snug">
                            {book.title}
                          </div>
                        </button>

                        {confirmDeleteSlug === book.slug ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                setConfirmDeleteSlug(null);
                                await onDeleteBook(book.slug);
                              }}
                              className="rounded bg-bad px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-bad"
                            >
                              确认
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setConfirmDeleteSlug(null);
                              }}
                              className="rounded bg-line/80 px-1.5 py-0.5 text-[10px] text-ink-2 hover:bg-line"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-3 group-hover:hidden group-has-[:focus-visible]:hidden">
                              {book.notes_completed}/{book.chapters_total}章
                            </span>
                            <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-has-[:focus-visible]:flex">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEditBook(book);
                                }}
                                title="编辑学科与笔记模板"
                                aria-label={`编辑 ${book.title} 分类`}
                                className="rounded p-0.5 text-ink-3 transition hover:bg-panel hover:text-ink"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteSlug(book.slug);
                                }}
                                title="删除此书缓存"
                                aria-label={`删除 ${book.title}`}
                                className="rounded p-0.5 text-ink-3 transition hover:bg-bad-soft hover:text-bad"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>

                      {supplementsCount > 0 && (
                        <div className="mt-0.5 pl-5">
                          <button
                            type="button"
                            onClick={() => toggleSupplementsExpand(book.slug)}
                            aria-expanded={supplementsExpanded}
                            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-ink-2 transition hover:bg-selected hover:text-accent"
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

                      {renderMergedSupplementsSublist(book)}

                      {expanded && (
                        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-line pl-2">
                          <button
                            type="button"
                            onClick={() => onSelectMoc(book.slug)}
                            className={`relative flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11.5px] font-medium transition ${
                              isMocActive
                                ? 'bg-selected text-accent'
                                : 'text-ink-2 hover:bg-line/50 hover:text-ink'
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
                                className={`relative flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition ${
                                  isChapterSelected
                                    ? 'bg-selected text-accent'
                                    : 'text-ink-2 hover:bg-line/50 hover:text-ink'
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    ch.has_note
                                      ? 'bg-accent'
                                      : 'bg-line-strong'
                                  }`}
                                />
                                <span
                                  className={`min-w-0 flex-1 truncate text-[12px] ${
                                    isChapterSelected ? 'font-semibold' : 'font-medium'
                                  }`}
                                >
                                  {ch.title}
                                </span>
                                <span className="shrink-0 text-[10.5px] tabular-nums text-ink-3">
                                  P{ch.start_page}–{ch.end_page}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                }}
          />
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
            className="z-50 w-[288px] max-w-[calc(100vw-24px)] max-h-[calc(100vh-24px)] overflow-y-auto rounded-md border border-line bg-panel p-3 shadow-pop"
          >
            {/* 1) Header */}
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span
                title={`添加资料到「${activeSubjectObj.name}」`}
                className="min-w-0 truncate text-xs font-semibold text-ink"
              >
                添加资料到「{activeSubjectObj.name}」
              </span>
              <button
                type="button"
                onClick={() => setAddPopoverOpen(false)}
                aria-label="关闭添加资料选项"
                className="shrink-0 rounded p-0.5 text-ink-3 transition hover:bg-muted hover:text-ink-2"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* 2) Primary Action: Native Symlink Picker */}
            <button
              type="button"
              disabled={isUploading || isPickingLocal}
              onClick={() => void handleNativeSymlinkPick()}
              className="flex w-full items-center justify-center gap-1.5 rounded bg-solid px-3 py-1.5 text-[11.5px] font-semibold text-solid-fg transition hover:bg-solid-hover disabled:cursor-wait disabled:opacity-55"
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

            <div className="mt-2 flex justify-between text-xs text-accent">
              <button type="button" disabled={isUploading || isPickingLocal}
                onClick={() => void handleNativeSymlinkPick('folders')}>导入文件夹</button>
              <button type="button" disabled={isUploading || isPickingLocal}
                onClick={() => void handleNativeSymlinkPick('mixed')}>混选文件和文件夹</button>
            </div>
            <p className="mt-1.5 text-[11px] text-ink-2">
              整夹导入会查找子文件夹中的 PDF、PPTX、Markdown、Word、TXT、Notebook、HTML 与图片。仅链接本地文件，不复制。
            </p>
            {pickerError && <p role="alert" className="mt-2 text-xs text-warn">{pickerError}</p>}

            {/* 4) Local Path Paste Input */}
            <div className="mt-2.5 border-t border-line pt-2.5">
              <label
                htmlFor="sidebar-local-symlink-path-input"
                className="mb-1 block text-[10.5px] font-medium text-ink-2"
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
                  className="min-w-0 flex-1 rounded border border-line bg-paper px-2.5 py-1.5 font-mono text-[11px] text-ink placeholder:font-sans placeholder:text-ink-3 transition focus:border-accent focus:bg-panel focus:outline-none focus:ring-2 focus:ring-accent/12 disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={!localPathInput.trim() || isUploading || isPickingLocal}
                  onClick={() => void handleSubmitLocalPath()}
                  title="以软链接方式导入本地路径"
                  className="shrink-0 rounded border border-line-strong bg-selected px-2.5 py-1.5 text-[11px] font-medium text-accent transition hover:bg-selected disabled:cursor-not-allowed disabled:opacity-45"
                >
                  导入
                </button>
              </div>
            </div>

            {/* 5) Compact Options */}
            <div className="mt-2.5 space-y-2 border-t border-line pt-2.5">
              <label className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-ink-2">
                <span>智能识别自动合并</span>
                <input
                  type="checkbox"
                  checked={smartMerge}
                  onChange={(e) => setSmartMerge(e.target.checked)}
                  className="h-3.5 w-3.5 shrink-0 rounded border-line-strong accent-accent"
                />
              </label>

              <div>
                <label
                  title={cliAutoGenerateHint || undefined}
                  className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-ink-2"
                >
                  <span>导入后自动调用 CLI 生成笔记</span>
                  <input
                    type="checkbox"
                    checked={autoGenerate}
                    onChange={(e) => setAutoGenerate(e.target.checked)}
                    className="h-3.5 w-3.5 shrink-0 rounded border-line-strong accent-accent"
                  />
                </label>
                {autoGenerate && cliAutoGenerateHint && (
                  <div className="mt-0.5 text-[10px] text-ink-2">
                    {cliAutoGenerateHint}
                  </div>
                )}
              </div>

              <div className="pt-0.5">
                <div className="mb-1 text-[10.5px] font-medium text-ink-2">
                  OCR 模式
                </div>
                <div className="grid grid-cols-3 gap-1 rounded bg-muted p-0.5">
                  {OCR_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setOcrMode(opt.value)}
                      className={`rounded-md py-0.5 text-[10.5px] font-medium transition ${
                        ocrMode === opt.value
                          ? 'bg-panel text-accent'
                          : 'text-ink-2 hover:text-ink'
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
        <div className="shrink-0 border-t border-line bg-paper px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {activeJobCount > 0 ? (
                <Loader2 className="h-3 w-3 animate-spin text-accent" />
              ) : (
                <Layers className="h-3 w-3 text-ink-2" />
              )}
              <span className="text-[11px] font-semibold text-ink-2">
                后台任务
              </span>
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[9.5px] font-medium leading-none text-ink-2">
                {activeJobCount > 0 ? `${activeJobCount} 进行中` : visibleJobs.length}
              </span>
            </div>
            {hasDismissibleJobs && (
              <button
                type="button"
                onClick={handleDismissFinishedJobs}
                className="text-[10.5px] font-medium text-ink-2 transition hover:text-ink"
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
                  className={`rounded border px-2 py-1.5 transition ${
                    completed && targetBook
                      ? 'cursor-pointer border-line bg-panel hover:border-line-strong'
                      : 'border-line bg-panel'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    {job.status === 'parsing' || job.status === 'generating' ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" />
                    ) : job.status === 'queued' ? (
                      <Clock className="h-3 w-3 shrink-0 text-ink-2" />
                    ) : completed ? (
                      <CheckCircle2 className="h-3 w-3 shrink-0 text-accent" />
                    ) : failed ? (
                      <AlertCircle className="h-3 w-3 shrink-0 text-bad" />
                    ) : (
                      <X className="h-3 w-3 shrink-0 text-ink-3" />
                    )}

                    <span
                      title={[job.subject, job.file_name].filter(Boolean).join(" · ")}
                      className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink"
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
                        className="shrink-0 rounded p-0.5 text-ink-3 transition hover:bg-bad-soft hover:text-bad disabled:opacity-40"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div
                    className={`mt-0.5 flex items-center justify-between gap-2 text-[10px] ${
                      failed
                        ? 'text-bad'
                        : 'text-ink-2'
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
                    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-line">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          failed
                            ? 'bg-bad'
                            : cancelled
                            ? 'bg-line-strong'
                            : 'bg-accent'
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
      <div className="shrink-0 border-t border-line px-3 py-2">
        {obsidianConnected ? (
          <button
            type="button"
            onClick={onOpenSettings}
            title={`Obsidian 仓库：${connectedVaultName}/${configuredSubdir}（点击配置或切换）`}
            className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[11px] text-ink-3 transition hover:bg-muted hover:text-ink-2"
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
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
            className="flex w-full items-center justify-center gap-1.5 rounded bg-solid px-2.5 py-1.5 text-[11.5px] font-semibold text-solid-fg transition hover:bg-solid-hover disabled:cursor-wait disabled:opacity-60"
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
