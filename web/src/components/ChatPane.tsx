import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRightToLine,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCheck2,
  FileText,
  ImagePlus,
  Loader2,
  PanelLeftOpen,
  PanelRightClose,
  Quote,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  SquarePen,
  Target,
  Terminal,
  Undo2,
  User,
  Wrench,
  X,
} from 'lucide-react';
import type {
  BookSummary,
  ChapterNoteStatus,
  ChatMessage,
  CliDriverInfo,
  CliToolEvent,
  ContextPackSummary,
  ExtraContextRef,
  LiveCliTrace,
  ObsidianStatus,
  PublicConfig,
  StandaloneNoteItem,
  SubjectDirectory,
  ThreadMeta,
} from '../types';
import {
  formatCliWithModel,
  formatMessageModelCaption,
  getMenuCliLabel,
  getPillCliLabel,
  getPillCliLabelById,
  resolveDriverModel,
} from '../utils/cliModels';
import {
  buildObsidianNotePath,
  compareNaturalChinese,
  isSingleNoteKind,
  normalizeSourceKind,
  normalizeSubject,
} from '../utils/taxonomy';
import { ThreadHistory } from './ThreadHistory';
import { ObsidianMarkdown } from './LazyMarkdown';

export function getContextRefKey(ref: ExtraContextRef): string {
  if (ref.book_slug) {
    return JSON.stringify([ref.kind || 'book', ref.book_slug, ref.chapter_id, ref.supplement_id]);
  }
  return `note:${ref.subject || ''}:${ref.filename || ''}`;
}

interface ChatPaneProps {
  style?: React.CSSProperties;
  onCollapse?: () => void;
  threads: ThreadMeta[];
  activeThreadId: string | null;
  runningIds: string[];
  isLoadingThread: boolean;
  subjects: SubjectDirectory[];
  books: BookSummary[];
  selectedSubject: string | null;
  activeSubjectDir: SubjectDirectory | null;
  activeStandaloneNote: StandaloneNoteItem | null;
  book: BookSummary | null;
  chapter: ChapterNoteStatus | null;
  activeNoteFilename: string | null;
  attachActiveContext: boolean;
  extraRefs: ExtraContextRef[];
  config: PublicConfig | null;
  obsidianStatus: ObsidianStatus | null;
  clis: CliDriverInfo[];
  selectedCli: string;
  cliModels: Record<string, string>;
  detectingClis: boolean;
  isRefreshingClis: boolean;
  messages: ChatMessage[];
  streamingText: string;
  isStreaming: boolean;
  liveTrace: LiveCliTrace | null;
  selectedText: string;
  rollingBackSnapshotId: string | null;
  isDark: boolean;
  onSelectThread: (threadId: string) => void | Promise<void>;
  onCreateNewThread: () => void | Promise<void>;
  onDeleteThread: (threadId: string) => void | Promise<void>;
  onToggleAttachActiveContext: (next: boolean) => void;
  onAddExtraRef: (ref: ExtraContextRef) => void;
  onRemoveExtraRef: (ref: ExtraContextRef) => void;
  onSelectCli: (cliId: string) => void;
  onSelectCliModel: (cliId: string, modelId: string) => void | Promise<void>;
  onRefreshClis: () => Promise<void>;
  onClearSelectedText: () => void;
  onSendMessage: (message: string, options?: { screenshots?: File[] }) => Promise<void>;
  recalling: boolean;
  onRecallMessage: (message: ChatMessage) => Promise<boolean>;
  onRetryMessage?: (errorMessageId: string) => Promise<void>;
  onStopStreaming: () => void;
  onApplyCanvasMarkdown: (markdown: string) => Promise<void>;
  onRollbackSnapshot: (snapshotId: string) => Promise<void>;
  onWikilinkClick?: (target: string) => void;
}

function formatPrecisionContextLabel(pack?: ContextPackSummary | null): string | null {
  if (!pack || pack.mode !== 'precision') return null;
  if (pack.summary_label?.trim()) return pack.summary_label.trim();
  const pages = pack.matched_pages.map((p) => `P${p}`).join(', ');
  if (pack.total_pages > 0 && pages) {
    return `精准上下文 · 已定位 ${pack.matched_pages.length}/${pack.total_pages} 页 (${pages})`;
  }
  return '精准上下文';
}

const SELECTION_ACTIONS = [
  ['分步讲解', '我第一次学这段。请先补齐必要概念，用一个具体例子逐步讲清每一步的依据，最后用一句话概括。'],
  ['拆解符号', '逐个解释选中式子的符号和下标，把整式读成一句中文，再用最小数据按实际运算顺序写出中间结果，最后给一道相似题让我判断该用哪个运算。'],
  ['换个例子', '请换一个具体情境解释选中内容，再只改变一个条件，比较结论并说明原因。'],
  ['图解这段', '请为选中内容选一种合适的图解，标出关键关系，带我按图读一遍。'],
  ['考考我', '请根据选中内容换一组数据出一道能独立作答的变式题。先只发题干，等我作答后指出第一处错误或解释正确的依据。'],
] as const;

const SLIDES_QUICK_PROMPTS = [
  '融合本节 PPT 生成复习笔记，适合首次学习',
  '用实例和图解讲透本节难点',
  '出 5 道折叠自测题，含推演和变式',
  '补全跳过的公式推导',
];

const TEXTBOOK_QUICK_PROMPTS = [
  '生成本章完整复习笔记，适合首次学习',
  '用实例和图解讲透本章难点',
  '出 5 道折叠自测题，含推演和变式',
  '推导本章重点公式',
];

const SUBJECT_QUICK_PROMPTS = [
  '梳理本学科核心知识框架',
  '通俗讲解一个重难点概念',
  '出 5 道本学科考前自测题',
  '帮我新建一篇专题笔记写入 Obsidian',
];

const GENERAL_QUICK_PROMPTS = [
  '帮我制定高效复习计划',
  '用费曼学习法讲解一个核心概念',
  '整理一份考前错题复盘模板',
  '如何把分散课件整理成知识框架',
];

const TerminalSkillCard: React.FC<{
  prompt: string;
  targetPath: string;
}> = ({ prompt, targetPath }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const el = document.createElement('textarea');
      el.value = prompt;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-700/80 dark:bg-[#131C2E]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5EAF0] bg-[#F8FAFC] px-3.5 py-2.5 dark:border-slate-800 dark:bg-[#0D1525]">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg border border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0284C7] dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-400">
            <Terminal className="h-3.5 w-3.5" />
          </span>
          <div className="flex items-baseline gap-2">
            <span className="text-xs font-semibold text-[#0F172A] dark:text-slate-100">
              终端 Skill 协作指令卡
            </span>
            <span className="text-[11px] text-[#64748B] dark:text-slate-400">
              手动复制模式
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0284C7] px-2.5 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-[#0369A1] dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? '已复制指令' : '复制给终端 Agent'}</span>
        </button>
      </div>

      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words bg-white px-3.5 py-3 font-mono text-[12px] leading-relaxed text-[#334155] dark:bg-[#0F172A]/70 dark:text-slate-200">
        {prompt}
      </pre>

      <div className="flex items-center gap-2 border-t border-[#EDF1F5] bg-[#F8FAFC] px-3.5 py-2 text-[11px] text-[#64748B] dark:border-slate-800 dark:bg-[#0D1525] dark:text-slate-400">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#0284C7] dark:bg-sky-400" />
        <span className="leading-snug">
          粘贴给 Antigravity / Claude Code / Codex / Cursor 执行；写入{' '}
          <code className="font-mono font-medium text-[#334155] dark:text-slate-300">
            {targetPath}
          </code>{' '}
          后，中间 Canvas 自动热刷新。
        </span>
      </div>
    </div>
  );
};

const ToolEventRow: React.FC<{ event: CliToolEvent }> = ({ event }) => {
  const isDone = event.status === 'done';
  return (
    <div className="flex items-start gap-2 rounded-lg bg-white/90 px-2.5 py-1.5 text-[11.5px] dark:bg-[#0F172A]/70">
      {isDone ? (
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0284C7] dark:text-sky-400" />
      ) : (
        <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[#0284C7] dark:text-sky-400" />
      )}
      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#475569] dark:bg-slate-800 dark:text-slate-300">
        {event.tool}
      </span>
      <span className="min-w-0 flex-1 break-words text-[#334155] dark:text-slate-200">
        {event.summary || '执行中...'}
      </span>
    </div>
  );
};

const HistoricalTraceDisclosure: React.FC<{
  cliLabel?: string | null;
  toolEvents: CliToolEvent[];
}> = ({ cliLabel, toolEvents }) => {
  const [open, setOpen] = useState(false);

  if (toolEvents.length === 0) return null;

  return (
    <div className="mb-2.5 overflow-hidden rounded-xl border border-[#E5EAF0] bg-[#F8FAFC] dark:border-slate-800 dark:bg-[#11192B]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11.5px] text-[#64748B] transition hover:text-[#0F172A] dark:text-slate-400 dark:hover:text-slate-200"
      >
        <span className="inline-flex items-center gap-1.5">
          <Wrench className="h-3 w-3 text-[#0284C7] dark:text-sky-400" />
          <span className="font-medium">
            {cliLabel ? `${cliLabel} 执行轨迹` : 'CLI 执行轨迹'} · {toolEvents.length} 步
          </span>
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        )}
      </button>
      {open && (
        <div className="space-y-1 border-t border-[#EDF1F5] px-2.5 py-2 dark:border-slate-800">
          {toolEvents.map((ev, idx) => (
            <ToolEventRow key={`${ev.tool}-${idx}`} event={ev} />
          ))}
        </div>
      )}
    </div>
  );
};

export const ChatPane: React.FC<ChatPaneProps> = ({
  style,
  onCollapse,
  threads,
  activeThreadId,
  runningIds,
  isLoadingThread,
  subjects,
  books,
  selectedSubject,
  activeSubjectDir,
  activeStandaloneNote,
  book,
  chapter,
  activeNoteFilename,
  attachActiveContext,
  extraRefs,
  config,
  obsidianStatus,
  clis,
  selectedCli,
  cliModels,
  detectingClis,
  isRefreshingClis,
  messages,
  streamingText,
  isStreaming,
  liveTrace,
  selectedText,
  rollingBackSnapshotId,
  isDark,
  onSelectThread,
  onCreateNewThread,
  onDeleteThread,
  onToggleAttachActiveContext,
  onAddExtraRef,
  onRemoveExtraRef,
  onSelectCli,
  onSelectCliModel,
  onRefreshClis,
  onClearSelectedText,
  onSendMessage,
  recalling,
  onRecallMessage,
  onRetryMessage,
  onStopStreaming,
  onApplyCanvasMarkdown,
  onRollbackSnapshot,
  onWikilinkClick,
}) => {
  const filePicker = useRef<HTMLInputElement>(null);
  const draftKey = activeThreadId ?? 'draft';
  type Draft = { input: string; images: File[]; error: string };
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const { input, images, error } = drafts[draftKey] ?? { input: '', images: [], error: '' };
  const patchDraft = (patch: Partial<Draft>) => setDrafts(prev => ({
    ...prev, [draftKey]: { input, images, error, ...patch },
  }));
  const [previews, setPreviews] = useState<string[]>([]);
  useEffect(() => {
    const urls = (drafts[draftKey]?.images ?? []).map(file => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [draftKey, drafts[draftKey]?.images]);
  const addImages = (files: FileList) => {
    const incoming = Array.from(files);
    if (!incoming.length) return;
    if (incoming.length + images.length > 4 ||
        incoming.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
          file.size > 5 * 1024 * 1024)) {
      patchDraft({ error: '最多 4 张 PNG、JPEG 或 WebP，每张不超过 5 MB' });
      return;
    }
    patchDraft({ images: [...images, ...incoming], error: '' });
  };
  const manualImages = images.length > 0 && selectedCli === 'manual';
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [traceExpanded, setTraceExpanded] = useState(true);
  const [cliDropdownOpen, setCliDropdownOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyOverlay, setHistoryOverlay] = useState(true);
  const [refPickerOpen, setRefPickerOpen] = useState(false);
  const [refTab, setRefTab] = useState<'source' | 'note'>('source');
  const [refFilter, setRefFilter] = useState('');
  const [customModelInput, setCustomModelInput] = useState('');

  const cliDropdownRef = useRef<HTMLDivElement | null>(null);
  const paneRef = useRef<HTMLElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const chatBodyRef = useRef<HTMLDivElement>(null);
  const refPickerRef = useRef<HTMLDivElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingText, liveTrace?.toolEvents.length]);

  useEffect(() => {
    if (selectedText && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [selectedText]);

  useEffect(() => {
    if (isStreaming) {
      setTraceExpanded(true);
      setCliDropdownOpen(false);
      setRefPickerOpen(false);
    }
  }, [isStreaming]);

  useEffect(() => {
    if (!refPickerOpen) {
      setRefFilter('');
    }
  }, [refPickerOpen]);

  useEffect(() => {
    if (!cliDropdownOpen) {
      setCustomModelInput('');
    }
  }, [cliDropdownOpen, selectedCli]);

  // Close CLI dropdown on outside click / Escape
  useEffect(() => {
    if (!cliDropdownOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        cliDropdownRef.current &&
        !cliDropdownRef.current.contains(e.target as Node)
      ) {
        setCliDropdownOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCliDropdownOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [cliDropdownOpen]);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      // Leave at least 400px for messages beside the 240px sidebar.
      setHistoryOverlay(entry.contentRect.width < 640);
    });
    observer.observe(paneRef.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!historyOpen) return;
    const body = chatBodyRef.current!;
    body.inert = historyOverlay;
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (historyOverlay || paneRef.current?.contains(e.target as Node))) {
        setHistoryOpen(false);
        historyButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      body.inert = false;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [historyOpen, historyOverlay]);

  // Close extra reference picker popover on outside click / Escape
  useEffect(() => {
    if (!refPickerOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        refPickerRef.current &&
        !refPickerRef.current.contains(e.target as Node)
      ) {
        setRefPickerOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRefPickerOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [refPickerOpen]);

  // Build ordered selectable CLI options
  const selectableClis = useMemo<CliDriverInfo[]>(() => {
    const localInstalled: CliDriverInfo[] = [];
    let cloudDriver: CliDriverInfo | null = null;
    let manualDriver: CliDriverInfo | null = null;

    for (const driver of clis) {
      if (driver.id === 'manual') {
        manualDriver = driver;
      } else if (driver.id === 'llm_api') {
        if (driver.installed || config?.llm_configured) {
          cloudDriver = driver;
        }
      } else if (driver.installed) {
        localInstalled.push(driver);
      }
    }

    const ordered: CliDriverInfo[] = [...localInstalled];
    if (cloudDriver) ordered.push(cloudDriver);
    if (manualDriver) {
      ordered.push(manualDriver);
    } else if (ordered.length === 0) {
      ordered.push({
        id: 'manual',
        name: '仅生成 Skill 指令（手动复制）',
        command: 'manual',
        installed: true,
        supports_resume: false,
        description: '生成可直接粘贴给本地终端 Agent 的规范任务卡',
      });
    }
    return ordered;
  }, [clis, config?.llm_configured]);

  const activeDriver = useMemo(() => {
    return (
      selectableClis.find((d) => d.id === selectedCli) ??
      clis.find((d) => d.id === selectedCli) ??
      selectableClis[0] ??
      null
    );
  }, [selectableClis, clis, selectedCli]);

  const activeModelInfo = useMemo(
    () => resolveDriverModel(activeDriver, cliModels, config),
    [activeDriver, cliModels, config]
  );

  const activeCliPillName = activeDriver ? getPillCliLabel(activeDriver) : 'AI';
  const activeCliCompactName = activeDriver ? getMenuCliLabel(activeDriver) : 'AI';
  const activeModelPillLabel = activeModelInfo.pillLabel;
  const activeCliWithModel = formatCliWithModel(activeCliPillName, activeModelPillLabel);

  const hasCustomOverrideNotInList = Boolean(
    activeModelInfo.isOverride &&
      activeModelInfo.overrideId &&
      !activeModelInfo.availableModels.some((m) => m.id === activeModelInfo.overrideId)
  );

  const pillTooltip = useMemo(() => {
    if (!activeDriver) return '切换 CLI 引擎与模型';
    if (activeDriver.id === 'manual') return `${activeDriver.name} — 点击切换 CLI 引擎`;
    const modelPart = activeModelInfo.isOverride
      ? `当前模型：${activeModelPillLabel}（手动指定）`
      : activeModelInfo.defaultFullLabel
      ? `当前模型：${activeModelInfo.defaultFullLabel}（本机默认）`
      : '当前模型：本机默认';
    const versionPart = activeDriver.version_hint ? ` (${activeDriver.version_hint})` : '';
    return `${activeDriver.name}${versionPart} · ${modelPart} — 点击切换`;
  }, [activeDriver, activeModelInfo, activeModelPillLabel]);

  const handleApplyCustomModel = () => {
    if (!activeDriver) return;
    const trimmed = customModelInput.trim();
    if (!trimmed) return;
    void onSelectCliModel(activeDriver.id, trimmed);
    setCustomModelInput('');
    setCliDropdownOpen(false);
  };

  const sourceKind = normalizeSourceKind(book?.source_kind);
  const singleNote = isSingleNoteKind(sourceKind);

  const activeThread = useMemo(
    () => (activeThreadId ? threads.find((t) => t.id === activeThreadId) ?? null : null),
    [threads, activeThreadId]
  );
  const activeThreadTitle = (activeThread?.title || '').trim() || '新对话';

  const effectiveSubject = useMemo(() => {
    if (selectedSubject && selectedSubject.trim()) return selectedSubject.trim();
    if (book?.subject && book.subject.trim()) return normalizeSubject(book.subject);
    return '';
  }, [selectedSubject, book?.subject]);

  const courseMaterialCount = useMemo(() => {
    if (!effectiveSubject) return 0;
    const dir =
      activeSubjectDir && activeSubjectDir.name === effectiveSubject
        ? activeSubjectDir
        : subjects.find((s) => s.name === effectiveSubject) ?? null;
    if (dir) {
      const seenBookSlugs = new Set(dir.books.map((b) => b.slug));
      let extraBooks = 0;
      for (const b of books) {
        if (normalizeSubject(b.subject) === effectiveSubject && !seenBookSlugs.has(b.slug)) {
          extraBooks += 1;
        }
      }
      return dir.books.length + extraBooks + dir.standalone_notes.length;
    }
    return books.filter((b) => normalizeSubject(b.subject) === effectiveSubject).length;
  }, [effectiveSubject, activeSubjectDir, subjects, books]);

  const activeDocInfo = useMemo(() => {
    if (book && chapter) {
      const cleanBookTitle =
        (book.title || '').trim() || book.file_name.replace(/\.(pdf|pptx)$/i, '');
      const isMoc = activeNoteFilename === '00-总览-MOC.md';
      const label = isMoc
        ? `${cleanBookTitle} · 总览`
        : singleNote
        ? cleanBookTitle
        : chapter.title || cleanBookTitle;
      const tooltip =
        singleNote || isMoc ? cleanBookTitle : `${cleanBookTitle} · ${chapter.title}`;
      return {
        key: getContextRefKey({ book_slug: book.slug, chapter_id: chapter.chapter_id }),
        label,
        tooltip,
        kind: 'chapter' as const,
      };
    }
    if (!book && activeStandaloneNote && selectedSubject) {
      const label = activeStandaloneNote.filename.replace(/\.md$/i, '');
      return {
        key: getContextRefKey({
          subject: selectedSubject,
          filename: activeStandaloneNote.filename,
        }),
        label,
        tooltip: `${selectedSubject} / ${activeStandaloneNote.filename}`,
        kind: 'standalone' as const,
      };
    }
    return null;
  }, [book, chapter, singleNote, activeNoteFilename, activeStandaloneNote, selectedSubject]);

  const displayedExtraRefs = useMemo(() => {
    if (!attachActiveContext || !activeDocInfo) return extraRefs;
    return extraRefs.filter((ref) => getContextRefKey(ref) !== activeDocInfo.key);
  }, [extraRefs, attachActiveContext, activeDocInfo]);

  const extraRefKeySet = useMemo(
    () => new Set(extraRefs.map((ref) => getContextRefKey(ref))),
    [extraRefs]
  );

  // Build candidate list for `+ 引用` picker (prioritizing current subject, sorted naturally)
  const { refCandidateGroups, totalRefCandidates, hasAnyWorkspaceDocs } = useMemo(() => {
    const currentSubjectName = book
      ? normalizeSubject(book.subject)
      : selectedSubject
      ? normalizeSubject(selectedSubject)
      : null;

    type RefCandidateItem = ExtraContextRef & {
      key: string;
      subtitle?: string;
      isSelected: boolean;
    };

    const grouped = new Map<string, RefCandidateItem[]>();
    const seenKeys = new Set<string>();
    let anyDocs = false;

    const pushCandidate = (subjName: string, ref: ExtraContextRef, subtitle?: string) => {
      anyDocs = true;
      const key = getContextRefKey(ref);
      if (seenKeys.has(key)) return;
      if (attachActiveContext && activeDocInfo && key === activeDocInfo.key) return;
      seenKeys.add(key);
      const list = grouped.get(subjName) ?? [];
      list.push({
        ...ref,
        key,
        subtitle,
        isSelected: extraRefKeySet.has(key),
      });
      grouped.set(subjName, list);
    };

    const addBookItems = (subjName: string, b: BookSummary) => {
      const name = b.file_name || b.title;
      const title = b.title || name;
      const base = { book_slug: b.slug, subject: subjName };
      const multi = b.chapters.length > 1;
      if (multi) {
        pushCandidate(subjName, { ...base, kind: 'source', label: name }, '整本');
      }
      for (const ch of b.chapters) {
        const chapterRef = { ...base, chapter_id: ch.chapter_id };
        pushCandidate(subjName, {
          ...chapterRef, kind: 'source', label: multi ? `${name} · ${ch.title}` : name,
        }, multi ? `P${ch.start_page}–${ch.end_page}` : `${b.page_count} 页`);
        if (ch.has_note) {
          pushCandidate(subjName, {
            ...chapterRef, kind: 'note', filename: ch.note_filename,
            label: ch.note_filename.replace(/\.md$/i, '') || title,
          }, '笔记');
        }
      }
      for (const sup of b.supplements ?? []) {
        pushCandidate(subjName, {
          ...base, kind: 'source', supplement_id: sup.supplement_id,
          label: sup.file_name || sup.title,
        }, '补充资料');
      }
    };

    for (const subj of subjects) {
      const sortedBooks = [...subj.books].sort((a, b) =>
        compareNaturalChinese(
          a.title || a.file_name.replace(/\.(pdf|pptx)$/i, ''),
          b.title || b.file_name.replace(/\.(pdf|pptx)$/i, '')
        )
      );
      for (const b of sortedBooks) {
        addBookItems(subj.name, b);
      }
      const sortedNotes = [...subj.standalone_notes].sort((a, b) =>
        compareNaturalChinese(
          a.filename.replace(/\.md$/i, ''),
          b.filename.replace(/\.md$/i, '')
        )
      );
      for (const note of sortedNotes) {
        pushCandidate(
          subj.name,
          {
            subject: subj.name,
            kind: 'note',
            filename: note.filename,
            label: note.filename.replace(/\.md$/i, ''),
          },
          '笔记'
        );
      }
    }

    // Fallback: include any books not listed under subjects
    const sortedFallbackBooks = [...books].sort((a, b) =>
      compareNaturalChinese(
        a.title || a.file_name.replace(/\.(pdf|pptx)$/i, ''),
        b.title || b.file_name.replace(/\.(pdf|pptx)$/i, '')
      )
    );
    for (const b of sortedFallbackBooks) {
      addBookItems(normalizeSubject(b.subject), b);
    }

    const groups: {
      subject: string;
      isCurrentSubject: boolean;
      items: RefCandidateItem[];
    }[] = [];

    for (const [subjName, items] of grouped.entries()) {
      if (items.length === 0) continue;
      groups.push({
        subject: subjName,
        isCurrentSubject: Boolean(currentSubjectName && subjName === currentSubjectName),
        items,
      });
    }

    groups.sort((a, b) => {
      if (a.isCurrentSubject !== b.isCurrentSubject) {
        return a.isCurrentSubject ? -1 : 1;
      }
      return compareNaturalChinese(a.subject, b.subject);
    });

    const total = groups.reduce((acc, g) => acc + g.items.length, 0);
    return {
      refCandidateGroups: groups,
      totalRefCandidates: total,
      hasAnyWorkspaceDocs: anyDocs,
    };
  }, [subjects, books, book, selectedSubject, attachActiveContext, activeDocInfo, extraRefKeySet]);

  const filteredRefGroups = useMemo(() => {
    const q = refFilter.trim().toLowerCase();

    return refCandidateGroups
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (item) => item.kind === refTab && (
            (item.label || '').toLowerCase().includes(q) ||
            g.subject.toLowerCase().includes(q)
          )
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [refCandidateGroups, refFilter, refTab]);

  const hasAttachedChapter = Boolean(attachActiveContext && book && chapter);
  const hasAttachedStandalone = Boolean(attachActiveContext && !book && activeStandaloneNote);
  const hasCourseScope = Boolean(effectiveSubject);
  const hasExtraRefs = displayedExtraRefs.length > 0;

  const quickPrompts = useMemo(() => {
    if (hasAttachedChapter) {
      const base = sourceKind === 'slides' ? SLIDES_QUICK_PROMPTS : TEXTBOOK_QUICK_PROMPTS;
      if (hasExtraRefs) {
        return ['对比融合已引用的多份资料核心考点', ...base.slice(0, 3)];
      }
      return base;
    }
    if (hasExtraRefs) {
      return [
        '对比融合已引用的多份资料核心考点',
        '提炼引用资料中的高频考点与自测题',
        '帮我串联这些资料的知识框架图',
        '整理易混淆概念对照表',
      ];
    }
    if (hasAttachedStandalone || hasCourseScope) {
      return SUBJECT_QUICK_PROMPTS;
    }
    return GENERAL_QUICK_PROMPTS;
  }, [hasAttachedChapter, hasAttachedStandalone, hasCourseScope, hasExtraRefs, sourceKind]);

  const obsidianConnected = Boolean(
    obsidianStatus
      ? obsidianStatus.connected
      : config?.obsidian_connected ?? config?.vault_exists
  );
  const configuredSubdir =
    obsidianStatus?.configured_subdir || config?.obsidian_subdir || 'AI复习笔记';

  const targetNotePath = useMemo(() => {
    if (attachActiveContext && book && chapter) {
      return obsidianConnected
        ? buildObsidianNotePath(configuredSubdir, book, chapter.note_filename)
        : `notes/${book.slug}/${chapter.note_filename}`;
    }
    if (effectiveSubject) {
      const base =
        (activeSubjectDir?.name === effectiveSubject ? activeSubjectDir.rel_dir : '') ||
        `${configuredSubdir}/${effectiveSubject}`;
      return attachActiveContext && activeNoteFilename ? `${base}/${activeNoteFilename}` : `${base}/`;
    }
    return `${configuredSubdir}/`;
  }, [
    attachActiveContext,
    book,
    chapter,
    obsidianConnected,
    configuredSubdir,
    effectiveSubject,
    activeSubjectDir?.name,
    activeSubjectDir?.rel_dir,
    activeNoteFilename,
  ]);

  const handleRecall = async (message: ChatMessage) => {
    if (!await onRecallMessage(message)) return;
    setDrafts(prev => {
      const draft = prev[draftKey] ?? { input: '', images: [], error: '' };
      return { ...prev, [draftKey]: {
        ...draft,
        input: [message.content, draft.input].filter(Boolean).join('\n\n'),
      } };
    });
  };

  const handleSubmit = async (customText?: string) => {
    const attachments = customText ? [] : images;
    const text = (customText ?? input).trim() || (attachments.length ? '请分析这次附上的截图。' : '');
    if (!text || recalling || isLoadingThread || isStreaming || detectingClis || (!customText && manualImages)) return;
    if (!customText) patchDraft({ input: '', images: [], error: '' });
    await onSendMessage(text, { screenshots: attachments });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const isManualMode = activeDriver?.id === 'manual';
  const livePrecisionLabel = formatPrecisionContextLabel(liveTrace?.contextPack);

  const composerPlaceholder = detectingClis
    ? '正在检测 AI 工具，可先输入问题…'
    : selectedText
    ? '说说你卡在哪一步，或直接写下你的理解…'
    : hasAttachedChapter
    ? `向 ${activeCliCompactName} 提问或生成复习笔记…`
    : hasExtraRefs
    ? `结合已引用的 ${displayedExtraRefs.length} 份资料向 ${activeCliCompactName} 提问…`
    : hasCourseScope
    ? `在「${effectiveSubject}」课程下自由提问（AI 可翻阅全部资料）…`
    : `向 ${activeCliCompactName} 自由提问，或点击上方 + 引用资料…`;

  return (
    <section
      ref={paneRef}
      style={style}
      className="relative flex h-full min-w-[320px] flex-1 overflow-hidden bg-white dark:bg-[#0F172A]"
    >
      {historyOpen && (
        <ThreadHistory
          threads={threads}
          activeThreadId={activeThreadId}
          runningIds={runningIds}
          overlay={historyOverlay}
          onClose={() => setHistoryOpen(false)}
          onSelectThread={onSelectThread}
          onCreateNewThread={onCreateNewThread}
          onDeleteThread={onDeleteThread}
        />
      )}
      <div ref={chatBodyRef} className="relative flex min-w-0 flex-1 flex-col">
      <header className="relative flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#E5EAF0] bg-white px-3 dark:border-slate-800 dark:bg-[#0F172A]">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <button
            ref={historyButtonRef}
            type="button"
            onClick={() => {
              setCliDropdownOpen(false);
              setRefPickerOpen(false);
              setHistoryOpen(v => !v);
            }}
            data-testid="thread-switcher"
            aria-expanded={historyOpen}
            aria-controls={historyOpen ? 'thread-history' : undefined}
            aria-label={historyOpen ? '隐藏对话历史' : '展开对话历史'}
            title={historyOpen ? '隐藏对话历史' : '展开对话历史'}
            className="flex min-w-7 items-center gap-2 rounded-lg p-1.5 text-[13px] font-semibold text-slate-800 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            <PanelLeftOpen className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
            <span className="truncate" title={activeThreadTitle}>{activeThreadTitle}</span>
          </button>
          <button
            type="button"
            onClick={() => void onCreateNewThread()}
            data-testid="new-thread-btn"
            title="新建对话"
            aria-label="新建对话"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#64748B] transition hover:bg-slate-100 hover:text-[#0284C7] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-400"
          >
            <SquarePen className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {/* Unified CLI · Model Pill & Picker Popover */}
          <div ref={cliDropdownRef}>
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => {
                setRefPickerOpen(false);
                setCliDropdownOpen((v) => !v);
              }}
              aria-haspopup="dialog"
              aria-expanded={cliDropdownOpen}
              aria-label="切换 CLI 引擎与模型"
              title={pillTooltip}
              className={`inline-flex max-w-[184px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                cliDropdownOpen
                  ? 'border-[#0284C7] bg-[#EBF5FF] text-[#0369A1] dark:border-sky-500/70 dark:bg-sky-950/60 dark:text-sky-300'
                  : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#BAE6FD] hover:bg-[#F0F9FF] hover:text-[#0369A1] dark:border-slate-700/80 dark:bg-[#131C2E] dark:text-slate-200 dark:hover:border-sky-800 dark:hover:text-sky-300'
              }`}
            >
              {activeDriver?.id !== 'manual' && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#0284C7] dark:bg-sky-400" />
              )}
              <span className="shrink-0">{activeCliPillName}</span>
              {activeModelPillLabel && (
                <>
                  <span className="shrink-0 opacity-45">·</span>
                  <span
                    className={`max-w-[92px] truncate font-normal ${
                      cliDropdownOpen
                        ? 'text-[#0369A1] dark:text-sky-300'
                        : 'text-[#475569] dark:text-slate-300'
                    }`}
                  >
                    {activeModelPillLabel}
                  </span>
                </>
              )}
              <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-65" />
            </button>

            {cliDropdownOpen && (
              <div
                role="dialog"
                aria-label="CLI 与模型选择面板"
                className="absolute right-3 top-full z-40 mt-1.5 w-[292px] max-w-[calc(100%-1.5rem)] overflow-hidden rounded-xl border border-[#DCE4EE] bg-white shadow-lg dark:border-slate-700 dark:bg-[#11192B]"
              >
                {/* Top Section: CLI 引擎 */}
                <div className="px-2 pt-2 pb-1.5">
                  <div className="flex items-center justify-between px-2 pb-1.5">
                    <span className="text-[11px] font-semibold tracking-wide text-[#64748B] dark:text-slate-400">
                      CLI 引擎
                    </span>
                    <span className="text-[10.5px] text-[#94A3B8] dark:text-slate-500">
                      {selectableClis.filter((c) => c.installed && c.id !== 'manual').length} 个已就绪
                    </span>
                  </div>

                  <div role="listbox" aria-label="选择本地 CLI 引擎" className="space-y-0.5">
                    {selectableClis.map((driver) => {
                      const active = activeDriver?.id === driver.id;
                      const menuLabel = getMenuCliLabel(driver);
                      const driverModel = resolveDriverModel(driver, cliModels, config);
                      const subtitle =
                        driver.id === 'manual'
                          ? '生成终端 Skill 任务卡（手动复制）'
                          : driver.id === 'llm_api'
                          ? driverModel.pillLabel
                            ? `模型：${driverModel.pillLabel}`
                            : '使用设置中的云端 API'
                          : driverModel.pillLabel
                          ? `${driverModel.isOverride ? '已选模型' : '默认模型'}：${driverModel.pillLabel}`
                          : driver.description;
                      return (
                        <button
                          key={driver.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            onSelectCli(driver.id);
                            if (!driverModel.supportsModelSelect) {
                              setCliDropdownOpen(false);
                            }
                          }}
                          className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                            active
                              ? 'bg-[#F0F9FF] text-[#0369A1] dark:bg-sky-950/50 dark:text-sky-300'
                              : 'text-[#334155] hover:bg-[#F8FAFC] dark:text-slate-200 dark:hover:bg-slate-800/70'
                          }`}
                        >
                          <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                            {active && (
                              <Check className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-xs font-medium">{menuLabel}</span>
                              {driver.id !== 'manual' && driver.installed && (
                                <span className="shrink-0 text-[10px] text-[#64748B] dark:text-slate-400">
                                  已就绪
                                </span>
                              )}
                            </div>
                            {subtitle && (
                              <div className="mt-0.5 truncate text-[10.5px] text-[#64748B] dark:text-slate-400">
                                {subtitle}
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Bottom Section: 当前 CLI 模型 */}
                {activeDriver && activeModelInfo.supportsModelSelect && (
                  <div className="border-t border-[#EDF1F5] dark:border-slate-800">
                    <div className="flex items-center justify-between px-3.5 pt-2.5 pb-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="text-[11px] font-semibold tracking-wide text-[#64748B] dark:text-slate-400">
                          模型选择
                        </span>
                        <span className="truncate text-[10.5px] text-[#94A3B8] dark:text-slate-500">
                          · {activeCliPillName}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={isRefreshingClis}
                        onClick={() => void onRefreshClis()}
                        title="刷新可用模型列表"
                        aria-label="刷新模型列表"
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-[#64748B] transition hover:bg-[#F1F5F9] hover:text-[#0284C7] disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-400"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${
                            isRefreshingClis ? 'animate-spin text-[#0284C7] dark:text-sky-400' : ''
                          }`}
                        />
                        <span>刷新</span>
                      </button>
                    </div>

                    <div className="px-2 pb-2">
                      {/* Option 0: Follow CLI Local Default */}
                      <button
                        type="button"
                        onClick={() => {
                          void onSelectCliModel(activeDriver.id, '');
                          setCliDropdownOpen(false);
                        }}
                        className={`mb-1 flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                          !activeModelInfo.isOverride
                            ? 'bg-[#F0F9FF] text-[#0369A1] dark:bg-sky-950/50 dark:text-sky-300'
                            : 'text-[#334155] hover:bg-[#F8FAFC] dark:text-slate-200 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                          {!activeModelInfo.isOverride && (
                            <Check className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium">跟随 CLI 本机默认</div>
                          <div className="mt-0.5 truncate text-[10.5px] text-[#64748B] dark:text-slate-400">
                            {activeModelInfo.defaultFullLabel}
                          </div>
                        </div>
                      </button>

                      {/* Scrollable Available Models */}
                      <div
                        role="listbox"
                        aria-label="可用模型列表"
                        className="max-h-48 space-y-0.5 overflow-y-auto border-t border-[#F1F5F9] pt-1 dark:border-slate-800/80"
                      >
                        {hasCustomOverrideNotInList && (
                          <button
                            type="button"
                            role="option"
                            aria-selected={true}
                            onClick={() => {
                              void onSelectCliModel(activeDriver.id, activeModelInfo.overrideId);
                              setCliDropdownOpen(false);
                            }}
                            className="flex w-full items-start gap-2 rounded-lg bg-[#F0F9FF] px-2 py-1.5 text-left text-[#0369A1] transition dark:bg-sky-950/50 dark:text-sky-300"
                          >
                            <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                              <Check className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="truncate font-mono text-[11.5px] font-medium">
                                  {activeModelInfo.overrideId}
                                </span>
                                <span className="shrink-0 rounded bg-white/80 px-1.5 py-0.5 text-[10px] text-[#0369A1] dark:bg-sky-950/70 dark:text-sky-300">
                                  自定义
                                </span>
                              </div>
                            </div>
                          </button>
                        )}

                        {activeModelInfo.availableModels.length > 0 ? (
                          activeModelInfo.availableModels.map((opt) => {
                            const isSelected =
                              activeModelInfo.isOverride &&
                              activeModelInfo.overrideId === opt.id;
                            const isLocalDefault =
                              Boolean(activeDriver.default_model) &&
                              activeDriver.default_model === opt.id;
                            const showSubId = opt.label !== opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                onClick={() => {
                                  void onSelectCliModel(activeDriver.id, opt.id);
                                  setCliDropdownOpen(false);
                                }}
                                className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                                  isSelected
                                    ? 'bg-[#F0F9FF] text-[#0369A1] dark:bg-sky-950/50 dark:text-sky-300'
                                    : 'text-[#334155] hover:bg-[#F8FAFC] dark:text-slate-200 dark:hover:bg-slate-800/70'
                                }`}
                              >
                                <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                                  {isSelected && (
                                    <Check className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                                  )}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-1.5">
                                    <span className="truncate text-xs font-medium">
                                      {opt.label}
                                    </span>
                                    {isLocalDefault && (
                                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-medium text-[#64748B] dark:bg-slate-800 dark:text-slate-400">
                                        本机默认
                                      </span>
                                    )}
                                  </div>
                                  {showSubId && (
                                    <div className="truncate font-mono text-[10px] text-[#94A3B8] dark:text-slate-500">
                                      {opt.id}
                                    </div>
                                  )}
                                </div>
                              </button>
                            );
                          })
                        ) : (
                          !hasCustomOverrideNotInList && (
                            <div className="px-2 py-2 text-center text-[11px] text-[#94A3B8] dark:text-slate-500">
                              暂未扫描到可用模型，点击刷新或下方手动输入
                            </div>
                          )
                        )}
                      </div>
                    </div>

                    {/* Single-Line Custom Model ID Input */}
                    <div className="border-t border-[#EDF1F5] bg-[#FAFBFD] px-2.5 py-2 dark:border-slate-800 dark:bg-[#0D1525]">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={customModelInput}
                          onChange={(e) => setCustomModelInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              handleApplyCustomModel();
                            }
                          }}
                          placeholder="输入模型名回车切换"
                          aria-label="自定义模型 ID"
                          className="min-w-0 flex-1 rounded-lg border border-[#DCE4EE] bg-white px-2.5 py-1 font-mono text-[11px] text-[#0F172A] placeholder:font-sans placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/12 dark:border-slate-700/80 dark:bg-[#11192B] dark:text-slate-100 dark:focus:border-sky-400"
                        />
                        <button
                          type="button"
                          disabled={!customModelInput.trim()}
                          onClick={handleApplyCustomModel}
                          className="shrink-0 rounded-lg border border-[#BAE6FD] bg-[#F0F9FF] px-2 py-1 text-[11px] font-medium text-[#0369A1] transition hover:bg-[#E0F2FE] disabled:cursor-not-allowed disabled:opacity-45 dark:border-sky-800/70 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-900/60"
                        >
                          切换
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              data-testid="collapse-chat-pane"
              title="收起 AI 对话栏"
              aria-label="收起 AI 对话栏"
              className="rounded-lg p-1.5 text-[#64748B] transition hover:bg-slate-200/60 hover:text-[#0F172A] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <PanelRightClose className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* Message Feed / Always-Ready Welcome State */}
      <div className="flex-1 overflow-y-auto px-4 py-5">
        {isLoadingThread && messages.length === 0 && !isStreaming ? (
          <div className="flex h-full items-center justify-center text-xs text-[#64748B] dark:text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#0284C7] dark:text-sky-400" />
            <span>正在加载对话记录…</span>
          </div>
        ) : messages.length === 0 && !isStreaming ? (
          <div className="mx-auto flex h-full max-w-xl flex-col items-center justify-center py-6 text-center">
            <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl border border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0284C7] dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-400">
              <Sparkles className="h-5 w-5" />
            </div>

            <h2 className="text-[17px] font-semibold tracking-tight text-[#0F172A] dark:text-slate-100">
              {hasAttachedChapter && book && chapter
                ? sourceKind === 'slides'
                  ? `准备好融合课件《${book.title}》了吗？`
                  : `准备好精读《${chapter.title}》了吗？`
                : hasAttachedStandalone && activeStandaloneNote
                ? `已关联笔记《${activeStandaloneNote.filename.replace(/\.md$/i, '')}》`
                : hasExtraRefs
                ? `已引用 ${displayedExtraRefs.length} 份资料，随时开始提问`
                : hasCourseScope
                ? `关于「${effectiveSubject}」，想聊点什么？`
                : '随时开始自由学习对话'}
            </h2>

            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#64748B] dark:text-slate-400">
              {hasCourseScope && !hasAttachedChapter && !hasAttachedStandalone
                ? `AI 可在「${effectiveSubject}」课程下自由翻阅全部课件与笔记，切换左侧文件不会打断当前对话`
                : '切换左侧文件不会打断当前对话，随时可跨资料提问或新建对话'}
              {detectingClis
                ? '。正在检测可用的 AI 工具…'
                : isManualMode
                ? '；当前为手动复制模式，将生成终端 Skill 任务卡。'
                : `；当前引擎 ${activeCliWithModel || activeCliCompactName}。`}
            </p>

            {/* Adaptive Quick-Action Prompt Chips */}
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              {!selectedText && quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void handleSubmit(prompt)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#E2E8F0] bg-white px-3.5 py-2 text-xs font-medium text-[#334155] transition hover:border-[#BAE6FD] hover:bg-[#F0F9FF] hover:text-[#0369A1] dark:border-slate-700/80 dark:bg-[#131C2E] dark:text-slate-200 dark:hover:border-sky-800 dark:hover:bg-sky-950/40 dark:hover:text-sky-300"
                >
                  <Sparkles className="h-3 w-3 text-[#0284C7] dark:text-sky-400" />
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-2xl space-y-5">
            {messages.map((msg, msgIndex) => {
              const isUser = msg.role === 'user';
              const msgPrecisionLabel = !isUser
                ? formatPrecisionContextLabel(msg.context_pack)
                : null;
              const msgModelCaption = !isUser
                ? formatMessageModelCaption(msg, clis)
                : null;
              const hasContent = Boolean(msg.content && msg.content.trim());
              const errorText = (msg.error || '').trim();
              const hasError = Boolean(errorText);
              const showEmptyFallback =
                !isUser && !hasContent && !msg.terminal_prompt && !hasError;
              const hasPrecedingUser =
                !isUser &&
                messages
                  .slice(0, msgIndex)
                  .some((prev) => prev.role === 'user' && Boolean(prev.content.trim()));
              const canRetryError =
                hasError && Boolean(onRetryMessage) && hasPrecedingUser;
              const canRetryEmpty =
                showEmptyFallback &&
                !msg.note_updated_on_disk &&
                Boolean(onRetryMessage) &&
                hasPrecedingUser;
              return (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  {!isUser && (
                    <div
                      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${
                        hasError && !hasContent
                          ? 'border-[#EED3D3] bg-[#FFF8F8] text-[#B85D65] dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300'
                          : 'border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0284C7] dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-400'
                      }`}
                    >
                      <Bot className="h-4 w-4" />
                    </div>
                  )}

                  <div
                    className={`min-w-0 ${
                      isUser
                        ? 'max-w-[85%] rounded-2xl rounded-tr-sm border border-[#E8EEF4] bg-[#F4F7FA] px-4 py-2.5 text-slate-800 dark:border-slate-800 dark:bg-[#162235] dark:text-slate-100'
                        : 'flex-1 text-[#1E293B] dark:text-slate-100'
                    }`}
                  >
                    {isUser && !!msg.screenshot_count && (
                      <div className="mb-1 text-xs text-slate-500">临时截图 × {msg.screenshot_count}</div>
                    )}
                    {isUser && msg.selected_text && (
                      <div className="mb-2 flex items-start gap-1.5 rounded-lg border-l-2 border-[#0284C7] bg-white/90 px-2.5 py-1.5 text-[11.5px] text-[#475569] dark:border-sky-400 dark:bg-[#0F172A]/70 dark:text-slate-300">
                        <Quote className="mt-0.5 h-3 w-3 shrink-0 text-[#0284C7] dark:text-sky-400" />
                        <span className="line-clamp-3 whitespace-pre-wrap">
                          {msg.selected_text}
                        </span>
                      </div>
                    )}

                    {isUser ? (
                      <>
                        <div className="whitespace-pre-wrap text-[14px] leading-relaxed">{msg.content}</div>
                        <div className="mt-1 flex justify-end">
                          <button type="button" disabled={recalling || isLoadingThread}
                            onClick={() => void handleRecall(msg)}
                            title="撤回这条消息及后续问答，原文放回输入框"
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-slate-500 hover:bg-slate-200 hover:text-sky-700 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-sky-300">
                            <Undo2 className="h-3 w-3" />撤回
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        {msgPrecisionLabel && (
                          <div className="mb-2 inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#BAE6FD]/80 bg-[#F0F9FF] px-2.5 py-0.5 text-[11px] font-medium text-[#0369A1] dark:border-sky-800/60 dark:bg-sky-950/45 dark:text-sky-300">
                            <Target className="h-3 w-3 shrink-0 text-[#0284C7] dark:text-sky-400" />
                            <span className="truncate">{msgPrecisionLabel}</span>
                          </div>
                        )}

                        {msg.tool_events && msg.tool_events.length > 0 && (
                          <HistoricalTraceDisclosure
                            cliLabel={msgModelCaption || msg.cli_label || msg.cli_agent}
                            toolEvents={msg.tool_events}
                          />
                        )}

                        {hasContent ? (
                          <ObsidianMarkdown
                            markdown={msg.content}
                            bookSlug={book?.slug}
                            isDark={isDark}
                            onWikilinkClick={onWikilinkClick}
                            showFrontmatter={false}
                            compact
                          />
                        ) : showEmptyFallback ? (
                          msg.note_updated_on_disk ? (
                            <p className="text-[13px] leading-relaxed text-[#64748B] dark:text-slate-400">
                              已直接更新中间笔记画布
                            </p>
                          ) : (
                            <div
                              data-testid="chat-empty-fallback-card"
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[12.5px] leading-relaxed text-[#64748B] dark:border-slate-700/80 dark:bg-[#11192B] dark:text-slate-400"
                            >
                              <span>（CLI 已执行完成但未返回正文内容，可重试或切换 CLI）</span>
                              {canRetryEmpty && onRetryMessage && (
                                <button
                                  type="button"
                                  disabled={isStreaming}
                                  data-testid="retry-empty-message-btn"
                                  onClick={() => void onRetryMessage(msg.id)}
                                  title="重新发送上一条消息"
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#DCE4EE] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#334155] transition hover:border-[#BAE6FD] hover:bg-[#F0F9FF] hover:text-[#0369A1] disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-200 dark:hover:border-sky-800 dark:hover:bg-sky-950/50 dark:hover:text-sky-300"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>重试</span>
                                </button>
                              )}
                            </div>
                          )
                        ) : null}

                        {hasError && (
                          <div
                            role="alert"
                            data-testid="chat-error-card"
                            className={`overflow-hidden rounded-xl border border-[#EFE0DC] bg-[#FFFBF9] shadow-[0_1px_2px_rgba(15,23,42,0.02)] dark:border-rose-900/45 dark:bg-[#1A1622] ${
                              hasContent ? 'mt-3' : ''
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-[#F3D8D3] bg-[#FFF2EF] text-[#B85D65] dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300/90">
                                  <AlertCircle className="h-3.5 w-3.5" />
                                </span>
                                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                  <span className="text-xs font-semibold text-[#7C3A40] dark:text-rose-200/90">
                                    本次对话执行失败
                                  </span>
                                  {msgModelCaption && (
                                    <span className="truncate text-[11px] text-[#8C6E70] dark:text-slate-400">
                                      {msgModelCaption}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {canRetryError && onRetryMessage && (
                                <button
                                  type="button"
                                  disabled={isStreaming}
                                  data-testid="retry-error-message-btn"
                                  onClick={() => void onRetryMessage(msg.id)}
                                  title="重新发送上一条消息"
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#E8D2CD] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#7C3A40] transition hover:border-[#D9B6AE] hover:bg-[#FFF5F2] disabled:cursor-not-allowed disabled:opacity-45 dark:border-rose-900/60 dark:bg-[#131C2E] dark:text-rose-200 dark:hover:border-rose-800 dark:hover:bg-rose-950/50"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>重试</span>
                                </button>
                              )}
                            </div>

                            <div
                              data-testid="chat-error-detail"
                              className="max-h-44 overflow-auto whitespace-pre-wrap break-words border-t border-[#F4E6E2] bg-white/85 px-3.5 py-2.5 font-mono text-[11.5px] leading-relaxed text-[#475569] select-text dark:border-rose-950/60 dark:bg-[#0F172A]/65 dark:text-slate-300"
                            >
                              {errorText}
                            </div>
                          </div>
                        )}

                        {msg.note_updated_on_disk && (
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <div className="inline-flex items-center gap-1.5 rounded-xl border border-[#BAE6FD]/80 bg-[#F0F9FF] px-3 py-1.5 text-[11.5px] font-medium text-[#0369A1] dark:border-sky-800/60 dark:bg-sky-950/40 dark:text-sky-300">
                              <FileCheck2 className="h-3.5 w-3.5 shrink-0 text-[#0284C7] dark:text-sky-400" />
                              <span>
                                已由 {msgModelCaption || msg.cli_label || msg.cli_agent || '本地 CLI'} 写入 Obsidian 并同步画布
                              </span>
                            </div>
                            {msg.snapshot_id && book && (
                              <button
                                type="button"
                                disabled={rollingBackSnapshotId !== null}
                                onClick={() => void onRollbackSnapshot(msg.snapshot_id!)}
                                title="一键撤回到本次 CLI 改写前的历史快照"
                                className="inline-flex items-center gap-1 rounded-xl border border-[#BAE6FD] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#0369A1] transition hover:bg-[#F0F9FF] hover:text-[#0284C7] disabled:cursor-wait disabled:opacity-50 dark:border-sky-800/70 dark:bg-[#0F172A] dark:text-sky-300 dark:hover:bg-sky-950/60"
                              >
                                {rollingBackSnapshotId === msg.snapshot_id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <RotateCcw className="h-3 w-3" />
                                )}
                                <span>
                                  {rollingBackSnapshotId === msg.snapshot_id
                                    ? '正在撤回...'
                                    : '撤回本次改写'}
                                </span>
                              </button>
                            )}
                          </div>
                        )}

                        {msg.canvas_markdown &&
                          !msg.note_updated_on_disk &&
                          (book || selectedSubject) && (
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#BAE6FD] bg-[#F0F9FF]/75 px-3.5 py-2.5 dark:border-sky-800/60 dark:bg-sky-950/35">
                              <div className="flex items-center gap-2 text-xs font-medium text-[#0369A1] dark:text-sky-200">
                                <Sparkles className="h-4 w-4 text-[#0284C7] dark:text-sky-400" />
                                <span>已生成可落盘的 Obsidian 笔记内容</span>
                              </div>
                              <button
                                type="button"
                                disabled={applyingId === msg.id}
                                onClick={async () => {
                                  if (!msg.canvas_markdown) return;
                                  setApplyingId(msg.id);
                                  try {
                                    await onApplyCanvasMarkdown(msg.canvas_markdown);
                                  } finally {
                                    setApplyingId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0369A1] disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                              >
                                <ArrowRightToLine className="h-3.5 w-3.5" />
                                <span>
                                  {applyingId === msg.id ? '正在应用...' : '应用到中间 Canvas'}
                                </span>
                              </button>
                            </div>
                          )}

                        {msg.terminal_prompt && (
                          <TerminalSkillCard
                            prompt={msg.terminal_prompt}
                            targetPath={targetNotePath}
                          />
                        )}

                        {msgModelCaption && !hasError && (
                          <div className="mt-1.5 text-[11px] text-[#94A3B8] dark:text-slate-500">
                            {msgModelCaption}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {isUser && (
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[#64748B] dark:bg-slate-800 dark:text-slate-400">
                      <User className="h-4 w-4" />
                    </div>
                  )}
                </div>
              );
            })}

            {/* Live Streaming Assistant Message + Execution Trace Bar */}
            {isStreaming &&
              (() => {
                const liveCliTarget = liveTrace
                  ? formatCliWithModel(
                      getPillCliLabelById(liveTrace.cli, liveTrace.label),
                      liveTrace.modelLabel || liveTrace.model
                    )
                  : activeCliWithModel;
                const traceHeaderText =
                  liveTrace?.phaseLabel ||
                  (activeDriver && activeDriver.id !== 'manual'
                    ? `正在调用 ${liveCliTarget}…`
                    : '正在思考中…');
                const liveRuntimeModel = liveTrace?.modelLabel || liveTrace?.model || '';
                const showLiveModelBadge = Boolean(
                  liveTrace &&
                    liveRuntimeModel &&
                    !traceHeaderText.includes(liveRuntimeModel)
                );
                return (
                  <div className="flex gap-3">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0284C7] dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-400">
                      <Bot className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-2.5">
                      <div className="overflow-hidden rounded-xl border border-[#DCE6F2] bg-[#F8FAFC] dark:border-slate-700/80 dark:bg-[#11192B]">
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#0284C7] dark:bg-sky-400" />
                            <span className="truncate text-xs font-medium text-[#0F172A] dark:text-slate-100">
                              {traceHeaderText}
                            </span>
                            {showLiveModelBadge && (
                              <span className="hidden max-w-[180px] shrink-0 truncate rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#64748B] ring-1 ring-[#E2E8F0] sm:inline-block dark:bg-[#0F172A] dark:text-slate-400 dark:ring-slate-700">
                                {liveCliTarget}
                              </span>
                            )}
                            {liveTrace?.resumed && (
                              <span className="shrink-0 rounded bg-[#F0F9FF] px-1.5 py-0.5 text-[10px] font-medium text-[#0369A1] ring-1 ring-[#BAE6FD]/70 dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-800/60">
                                已续接会话
                              </span>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {liveTrace && liveTrace.toolEvents.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setTraceExpanded((v) => !v)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#64748B] transition hover:bg-white hover:text-[#0F172A] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                              >
                                <span>步骤 ({liveTrace.toolEvents.length})</span>
                                {traceExpanded ? (
                                  <ChevronDown className="h-3 w-3" />
                                ) : (
                                  <ChevronRight className="h-3 w-3" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={onStopStreaming}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#475569] transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-300 dark:hover:border-rose-800 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                            >
                              <Square className="h-2.5 w-2.5 fill-current" />
                              <span>停止</span>
                            </button>
                          </div>
                        </div>

                        {livePrecisionLabel && (
                          <div className="flex items-center gap-1.5 border-t border-[#EDF1F5] bg-[#F0F9FF]/70 px-3 py-1.5 text-[11px] font-medium text-[#0369A1] dark:border-slate-800 dark:bg-sky-950/35 dark:text-sky-300">
                            <Target className="h-3 w-3 shrink-0 text-[#0284C7] dark:text-sky-400" />
                            <span className="truncate">{livePrecisionLabel}</span>
                          </div>
                        )}

                        {traceExpanded && liveTrace && liveTrace.toolEvents.length > 0 && (
                          <div className="space-y-1 border-t border-[#E5EAF0] px-2.5 py-2 dark:border-slate-800">
                            {liveTrace.toolEvents.map((ev, idx) => (
                              <ToolEventRow key={`${ev.tool}-${idx}`} event={ev} />
                            ))}
                          </div>
                        )}

                        {liveTrace?.fileChangedFilename && (
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#BAE6FD]/70 bg-[#F0F9FF] px-3 py-1.5 text-[11px] font-medium text-[#0369A1] dark:border-sky-800/50 dark:bg-sky-950/40 dark:text-sky-300">
                            <span className="inline-flex items-center gap-1.5">
                              <FileCheck2 className="h-3.5 w-3.5 shrink-0 text-[#0284C7] dark:text-sky-400" />
                              <span>
                                已由 {liveCliTarget || liveTrace.label || liveTrace.cli} 写入 Obsidian 并同步画布
                              </span>
                            </span>
                            {liveTrace.snapshotId && book && (
                              <button
                                type="button"
                                disabled={rollingBackSnapshotId !== null}
                                onClick={() => void onRollbackSnapshot(liveTrace.snapshotId!)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#BAE6FD] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#0369A1] transition hover:bg-[#E0F2FE] disabled:opacity-50 dark:border-sky-800/70 dark:bg-[#0F172A] dark:text-sky-300 dark:hover:bg-sky-950/60"
                              >
                                {rollingBackSnapshotId === liveTrace.snapshotId ? (
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                ) : (
                                  <RotateCcw className="h-2.5 w-2.5" />
                                )}
                                <span>撤回本次改写</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {streamingText && (
                        <ObsidianMarkdown
                          markdown={streamingText}
                          bookSlug={book?.slug}
                          isDark={isDark}
                          onWikilinkClick={onWikilinkClick}
                          showFrontmatter={false}
                          compact
                        />
                      )}
                    </div>
                  </div>
                );
              })()}
            <div ref={scrollEndRef} />
          </div>
        )}
      </div>

      {/* Clean ChatGPT-Style Bottom Composer */}
      <div className="shrink-0 border-t border-[#E5EAF0] bg-white px-4 py-3 dark:border-slate-800 dark:bg-[#0F172A]">
        <div className="mx-auto max-w-2xl">
          {/* Compact quick chips when conversation already started */}
          {messages.length > 0 && !selectedText && (
            <div className="mb-2 flex gap-1.5 overflow-x-auto pb-0.5">
              {quickPrompts.slice(0, 3).map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={isStreaming}
                  onClick={() => void handleSubmit(prompt)}
                  className="shrink-0 rounded-full border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#475569] transition hover:border-[#BAE6FD] hover:bg-[#F0F9FF] hover:text-[#0369A1] disabled:opacity-50 dark:border-slate-700/80 dark:bg-[#131C2E] dark:text-slate-300 dark:hover:border-sky-800 dark:hover:bg-sky-950/40 dark:hover:text-sky-300"
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}

          {/* Selected text quote bar */}
          {selectedText && (
            <div className="mb-2 flex items-start justify-between gap-2 rounded-xl border border-[#BAE6FD] bg-[#F0F9FF]/80 px-3 py-2 text-xs dark:border-sky-800/60 dark:bg-sky-950/35">
              <div className="min-w-0 flex-1">
                <div className="mb-0.5 flex items-center gap-1.5 font-semibold text-[#0369A1] dark:text-sky-300">
                  <Quote className="h-3 w-3" />
                  <span>追问选中片段</span>
                </div>
                <p className="line-clamp-2 whitespace-pre-wrap text-[11.5px] text-[#475569] dark:text-slate-300">
                  {selectedText}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {SELECTION_ACTIONS.map(([label, instruction]) => (
                    <button
                      key={label}
                      type="button"
                      title={instruction}
                      disabled={isStreaming}
                      onClick={() => void handleSubmit(instruction + ' 仅在对话中回答，不修改笔记。')}
                      className="rounded-lg border border-sky-200 bg-white px-2 py-1 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50 dark:border-sky-800 dark:bg-slate-900 dark:text-sky-200 dark:hover:bg-sky-900"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={onClearSelectedText}
                aria-label="清除引用片段"
                className="rounded-md p-1 text-[#64748B] hover:bg-sky-100 hover:text-[#0F172A] dark:hover:bg-sky-900/50 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Course Scope + Removable Focus Document + Extra References Context Chip Bar */}
          {(effectiveSubject || activeDocInfo || displayedExtraRefs.length > 0 || hasAnyWorkspaceDocs) && (
            <div
              data-testid="context-chip-bar"
              className="relative mb-2 flex flex-wrap items-center gap-1.5"
            >
              {/* Persistent Active Course Scope Pill (always available even when single-file focus is detached) */}
              {effectiveSubject && (
                <span
                  data-testid="course-scope-chip"
                  title={
                    courseMaterialCount > 0
                      ? `当前课程「${effectiveSubject}」：AI 可自由翻阅本课程全部 ${courseMaterialCount} 份课件与笔记`
                      : `当前课程「${effectiveSubject}」：AI 可在该课程目录下自由问答与写入笔记`
                  }
                  className="inline-flex max-w-full items-center gap-1 rounded-lg border border-[#DCE6F2] bg-[#F7F9FB] px-2 py-0.5 text-[11px] font-medium text-[#334155] dark:border-slate-700/80 dark:bg-[#131C2E] dark:text-slate-200"
                >
                  <BookOpen className="h-3 w-3 shrink-0 text-[#0284C7] dark:text-sky-400" />
                  <span className="truncate">
                    课程: {effectiveSubject}
                    {courseMaterialCount > 0 ? ` (可自由翻阅 ${courseMaterialCount} 份资料)` : ''}
                  </span>
                </span>
              )}

              {/* Optional Removable Focused Document Chip OR Quiet + 关联当前文档 Link */}
              {activeDocInfo &&
                (attachActiveContext ? (
                  <span
                    data-testid="active-context-chip"
                    title={`当前聚焦画布文档：${activeDocInfo.tooltip}（取消聚焦后 AI 仍可自由翻阅当前课程全部资料）`}
                    className="inline-flex max-w-[240px] items-center gap-1 rounded-lg border border-[#BAE6FD] bg-[#F0F9FF] py-0.5 pl-2 pr-1 text-[11px] font-medium text-[#0369A1] dark:border-sky-800/60 dark:bg-sky-950/45 dark:text-sky-300"
                  >
                    <FileText className="h-3 w-3 shrink-0 text-[#0284C7] dark:text-sky-400" />
                    <span className="shrink-0 text-[#0284C7]/80 dark:text-sky-400/80">
                      聚焦:
                    </span>
                    <span className="truncate">{activeDocInfo.label}</span>
                    <button
                      type="button"
                      disabled={isStreaming}
                      onClick={() => onToggleAttachActiveContext(false)}
                      title="取消聚焦单篇文档（AI 仍可自由翻阅当前课程全部资料）"
                      aria-label="取消关联当前文档"
                      data-testid="detach-active-context-btn"
                      className="ml-0.5 rounded p-0.5 text-[#0284C7]/75 transition hover:bg-[#E0F2FE] hover:text-[#0369A1] disabled:opacity-40 dark:text-sky-400/75 dark:hover:bg-sky-900/60 dark:hover:text-sky-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() => onToggleAttachActiveContext(true)}
                    data-testid="reattach-active-context-btn"
                    title={`手动聚焦当前画布文档：${activeDocInfo.tooltip}`}
                    className="inline-flex items-center rounded-lg border border-dashed border-[#CBD5E1] bg-white px-2 py-0.5 text-[11px] font-medium text-[#64748B] transition hover:border-[#0284C7] hover:bg-[#F0F9FF] hover:text-[#0369A1] disabled:opacity-40 dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-400 dark:hover:border-sky-500 dark:hover:text-sky-300"
                  >
                    + 聚焦当前文档
                  </button>
                ))}

              {/* Extra Attached References Chips */}
              {displayedExtraRefs.map((ref) => {
                const refKey = getContextRefKey(ref);
                const refLabel =
                  (ref.label || '').trim() ||
                  ref.filename?.replace(/\.md$/i, '') ||
                  ref.book_slug ||
                  '引用资料';
                return (
                  <span
                    key={refKey}
                    data-testid="extra-context-chip"
                    title={`额外引用资料：${refLabel}`}
                    className="inline-flex max-w-[200px] items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-0.5 pl-2 pr-1 text-[11px] font-medium text-[#334155] dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-200"
                  >
                    <FileText className="h-3 w-3 shrink-0 text-[#64748B] dark:text-slate-400" />
                    <span className="truncate">{refLabel}</span>
                    <button
                      type="button"
                      disabled={isStreaming}
                      onClick={() => onRemoveExtraRef(ref)}
                      title={`移除引用：${refLabel}`}
                      aria-label={`移除引用 ${refLabel}`}
                      className="ml-0.5 rounded p-0.5 text-[#94A3B8] transition hover:bg-slate-200/70 hover:text-[#334155] disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}

              {/* Subtle + 引用 Picker */}
              {hasAnyWorkspaceDocs && (
                <div ref={refPickerRef}>
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() => {
                      setCliDropdownOpen(false);
                      setRefPickerOpen((v) => !v);
                    }}
                    data-testid="add-ref-btn"
                    aria-haspopup="dialog"
                    aria-expanded={refPickerOpen}
                    title="跨资料附加更多课件或笔记到本次对话"
                    className={`inline-flex items-center rounded-lg border px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                      refPickerOpen
                        ? 'border-[#0284C7] bg-[#EBF5FF] text-[#0369A1] dark:border-sky-500/70 dark:bg-sky-950/60 dark:text-sky-300'
                        : 'border-[#E2E8F0] bg-white text-[#64748B] hover:border-[#BAE6FD] hover:bg-[#F0F9FF] hover:text-[#0369A1] dark:border-slate-700 dark:bg-[#131C2E] dark:text-slate-400 dark:hover:border-sky-800 dark:hover:text-sky-300'
                    }`}
                  >
                    + 引用
                  </button>

                  {refPickerOpen && (
                    <div
                      role="dialog"
                      aria-label="选择要引用的课件或笔记"
                      data-testid="add-ref-popover"
                      className="absolute bottom-full right-0 z-30 mb-1.5 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-[#DCE4EE] bg-white shadow-lg dark:border-slate-700 dark:bg-[#11192B]"
                    >
                      <div className="flex items-center justify-between border-b border-[#EDF1F5] px-3 py-2 dark:border-slate-800">
                        <span className="text-[11.5px] font-semibold text-[#0F172A] dark:text-slate-100">
                          选择引用（可多选）
                        </span>
                        <button
                          type="button"
                          onClick={() => setRefPickerOpen(false)}
                          aria-label="关闭引用选择"
                          className="rounded p-0.5 text-[#94A3B8] hover:bg-slate-100 hover:text-[#475569] dark:hover:bg-slate-800"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="flex gap-1 px-2 pt-2">
                        {(['source', 'note'] as const).map(kind => (
                          <button type="button" key={kind} aria-pressed={refTab === kind}
                            onClick={() => { setRefTab(kind); setRefFilter(''); }}
                            className={`flex-1 rounded-lg py-1 text-xs ${refTab === kind
                              ? 'bg-sky-100 text-sky-800 dark:bg-sky-900 dark:text-sky-100'
                              : 'text-slate-500 dark:text-slate-400'}`}>
                            {kind === 'source' ? '资料' : '笔记'}
                          </button>
                        ))}
                      </div>
                      {totalRefCandidates > 0 && (
                        <div className="border-b border-[#EDF1F5] px-2.5 py-1.5 dark:border-slate-800">
                          <input
                            type="text"
                            value={refFilter}
                            onChange={(e) => setRefFilter(e.target.value)}
                            placeholder="筛选课件或笔记…"
                            aria-label="筛选可引用资料"
                            className="w-full rounded-lg border border-[#DCE4EE] bg-[#F8FAFC] px-2.5 py-1 text-[11.5px] text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#0284C7] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-[#0D1525] dark:text-slate-100"
                          />
                        </div>
                      )}

                      <div className="max-h-56 overflow-y-auto p-1.5">
                        {filteredRefGroups.length === 0 ? (
                          <div className="px-2.5 py-4 text-center text-[11px] text-[#94A3B8] dark:text-slate-500">
                            {refFilter ? '未找到匹配项' : refTab === 'source' ? '暂无已解析的 PDF 或 PPTX' : '暂无可引用的笔记'}
                          </div>
                        ) : (
                          filteredRefGroups.map((group) => (
                            <div key={group.subject} className="mb-1.5 last:mb-0">
                              <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-[#94A3B8] dark:text-slate-500">
                                {group.subject}
                              </div>
                              <div className="space-y-0.5">
                                {group.items.map((item) => (
                                  <button
                                    key={item.key}
                                    title={item.label}
                                    aria-pressed={item.isSelected}
                                    type="button"
                                    onClick={() => {
                                      const cleanRef: ExtraContextRef = {
                                        kind: item.kind,
                                        supplement_id: item.supplement_id,
                                        book_slug: item.book_slug,
                                        chapter_id: item.chapter_id,
                                        subject: item.subject,
                                        filename: item.filename,
                                        label: item.label,
                                      };
                                      if (item.isSelected) {
                                        onRemoveExtraRef(cleanRef);
                                      } else {
                                        onAddExtraRef(cleanRef);
                                      }

                                    }}
                                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ${
                                      item.isSelected
                                        ? 'bg-[#F0F9FF] text-[#0369A1] dark:bg-sky-950/50 dark:text-sky-300'
                                        : 'text-[#334155] hover:bg-[#F8FAFC] dark:text-slate-200 dark:hover:bg-slate-800/70'
                                    }`}
                                  >
                                    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                                      {item.isSelected ? (
                                        <Check className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                                      ) : (
                                        <FileText className="h-3 w-3 text-[#94A3B8] dark:text-slate-500" />
                                      )}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate text-xs font-medium">
                                      {item.label}
                                    </span>
                                    {item.subtitle && (
                                      <span className="shrink-0 text-[10px] text-[#94A3B8] dark:text-slate-500">
                                        {item.subtitle}
                                      </span>
                                    )}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Always-Enabled Rounded ChatGPT Composer */}
          <div
            onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
            onDrop={e => {
              if (!e.dataTransfer.files.length) return;
              e.preventDefault();
              e.stopPropagation();
              addImages(e.dataTransfer.files);
            }}
            className="rounded-2xl border border-[#DCE4EE] bg-[#F8FAFC] px-3 pt-2.5 pb-2 transition focus-within:border-[#0284C7]/60 focus-within:bg-white focus-within:ring-2 focus-within:ring-[#0284C7]/10 dark:border-slate-700/80 dark:bg-[#131C2E] dark:focus-within:border-sky-500/60 dark:focus-within:ring-sky-500/15">
            <input ref={filePicker} type="file" multiple hidden accept="image/png,image/jpeg,image/webp"
              onChange={e => {
                if (e.target.files) addImages(e.target.files);
                e.target.value = '';
              }} />
            {images.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {images.map((file, i) => (
                  <div className="relative" key={i}>
                    <img src={previews[i]} alt={file.name} className="h-14 w-14 rounded-lg border object-contain" />
                    <button type="button" aria-label={`移除截图 ${i + 1}`}
                      className="absolute -right-1 -top-1 rounded-full bg-slate-700 p-0.5 text-white"
                      onClick={() => patchDraft({ images: images.filter((_, n) => n !== i), error: '' })}>
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                <span className="self-center text-xs text-slate-500">仅本轮使用 · 不入资料库</span>
              </div>
            )}
            {(error || manualImages) && <div role="alert" className="mb-1 text-xs text-rose-500">
              {error || '手动模式无法读取截图，请切换到支持图片的模型'}
            </div>}
            <textarea
              ref={textareaRef}
              onPaste={e => {
                if (!e.clipboardData.files.length) return;
                e.preventDefault();
                addImages(e.clipboardData.files);
              }}
              rows={2}
              value={input}
              onChange={(e) => patchDraft({ input: e.target.value })}
              onKeyDown={handleKeyDown}
              placeholder={composerPlaceholder}
              className="max-h-36 w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />

            {/* Bottom Action Bar: Keyboard Hint + Send/Stop */}
            <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-[#E5EAF0]/70 pt-1.5 dark:border-slate-800/80">
              <button type="button" title="添加临时截图（也可直接粘贴或拖入）" aria-label="添加临时截图"
                onClick={() => filePicker.current?.click()} className="rounded-lg p-1 text-slate-500 hover:text-sky-600">
                <ImagePlus className="h-4 w-4" />
              </button>
              <span className="flex-1 select-none text-[11px] text-[#94A3B8] dark:text-slate-500">
                Enter 发送 · Shift+Enter 换行
              </span>

              <div className="flex shrink-0 items-center gap-2">
                {isStreaming ? (
                  <button
                    type="button"
                    onClick={onStopStreaming}
                    title="停止生成"
                    aria-label="停止生成"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white transition hover:bg-rose-700"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={recalling || isLoadingThread || detectingClis || manualImages || (!input.trim() && !images.length)}
                    onClick={() => void handleSubmit()}
                    title="发送消息 (Enter)"
                    aria-label="发送消息"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[#0284C7] text-white transition hover:bg-[#0369A1] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      </div>
    </section>
  );
};
