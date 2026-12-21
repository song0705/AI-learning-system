import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRightToLine,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  FileCheck2,
  FileText,
  GraduationCap,
  ImagePlus,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  PanelRightClose,
  Pencil,
  Quote,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  SquarePen,
  Target,
  Terminal,
  Undo2,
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
  ParsedLearnPlan,
  PersistedQuestionAnswer,
  PublicConfig,
  StandaloneNoteItem,
  SubjectDirectory,
  SubjectLearnerMemory,
  TeachPhase,
  ThreadMeta,
  ThreadMode,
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
import { SuggestionMenu } from './SuggestionMenu';
import { ThreadHistory } from './ThreadHistory';
import { ObsidianMarkdown } from './LazyMarkdown';
import { LearnHarnessProvider } from './learnHarness/LearnHarnessContext';
import { LearnPlanPopover } from './learnHarness/LearnPlanCard';
import { LearnerMemoryPopover } from './learnHarness/LearnerMemoryPopover';
import { SideChatDrawer } from './learnHarness/SideChatDrawer';
import {
  formatConceptStudyPrompt,
  formatPlanNodeFocusMessage,
  formatRetestPrompt,
} from '../utils/learnHarness';

export function getContextRefKey(ref: ExtraContextRef): string {
  if (ref.book_slug) {
    return JSON.stringify([ref.kind || 'book', ref.book_slug, ref.chapter_id, ref.supplement_id]);
  }
  return `note:${ref.subject || ''}:${ref.filename || ''}`;
}

interface ChatPaneProps {
  style?: React.CSSProperties;
  onCollapse?: () => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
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
  threadMode: ThreadMode;
  teachPhase?: TeachPhase;
  learningPlan: ParsedLearnPlan | null;
  subjectMemory?: SubjectLearnerMemory | null;
  questionAnswers: Record<string, PersistedQuestionAnswer>;
  onChangeThreadMode: (mode: ThreadMode) => void | Promise<void>;
  onChangeTeachPhase?: (phase: TeachPhase) => void | Promise<void>;
  onResolveReviewItem?: (itemId: string) => Promise<void>;
  onDeleteMemoryConcept?: (conceptId: string) => Promise<void>;
  onClearSubjectMemory?: () => Promise<void>;
  onSubmitQuestionAnswer: (
    questionKey: string,
    answer: PersistedQuestionAnswer,
    followupText?: string
  ) => Promise<void> | void;
  onPracticeAction: (
    questionKey: string,
    followupText: string,
    concludeAnswer?: PersistedQuestionAnswer
  ) => Promise<void> | void;
  onFocusPlanNode: (node: { id: string; title: string }) => void;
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
  onSendMessage: (
    message: string,
    options?: { screenshots?: File[]; modeOverride?: ThreadMode }
  ) => Promise<void>;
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

const TEACH_QUICK_PROMPTS = [
  '先摸底测测我对本节的掌握程度',
  '按「摸底→路线图→预测→讲解→检验」带我学这节',
  '帮我攻克一个最容易混淆的概念',
];

const PRACTICE_QUICK_PROMPTS = [
  '出一道概念辨析题（R0–R5 渐进提示）',
  '出一道需要手推步骤的综合变式题',
  '针对我刚刚答错的地方出 1 道同构题',
];

const THREAD_MODE_OPTIONS: ReadonlyArray<{
  id: ThreadMode;
  label: string;
  title: string;
  activeClass: string;
}> = [
  {
    id: 'chat',
    label: '问答',
    title: '自由问答模式：答疑、解释概念、生成/修改 Obsidian 笔记',
    activeClass:
      'bg-panel text-accent',
  },
  {
    id: 'teach',
    label: '教学',
    title: '苏格拉底教学模式：先摸底、排路线图，再用「预测→讲解→检验」互动卡片带你学',
    activeClass:
      'bg-panel text-ok',
  },
  {
    id: 'practice',
    label: '刷题',
    title: '渐进刷题模式：逐题出互动题卡，提供 R0–R5 最小提示阶梯并定位首个失误点',
    activeClass:
      'bg-panel text-ink-2',
  },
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
    <div className="mt-3 overflow-hidden rounded-md border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded border border-line-strong/80 bg-selected text-accent">
            <Terminal className="h-3.5 w-3.5" />
          </span>
          <div className="flex items-baseline gap-2">
            <span className="text-xs font-semibold text-ink">
              终端 Skill 协作指令卡
            </span>
            <span className="text-[11px] text-ink-2">
              手动复制模式
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1.5 rounded bg-solid px-2.5 py-1.5 text-[11.5px] font-semibold text-solid-fg transition hover:bg-solid-hover"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? '已复制指令' : '复制给终端 Agent'}</span>
        </button>
      </div>

      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words bg-panel px-3.5 py-3 font-mono text-[12px] leading-relaxed text-ink-2">
        {prompt}
      </pre>

      <div className="flex items-center gap-2 border-t border-line bg-paper px-3.5 py-2 text-[11px] text-ink-2">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
        <span className="leading-snug">
          粘贴给 Antigravity / Claude Code / Codex / Cursor 执行；写入{' '}
          <code className="font-mono font-medium text-ink-2">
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
    <div className="flex items-start gap-2 rounded bg-panel/90 px-2.5 py-1.5 text-[11.5px]">
      {isDone ? (
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
      ) : (
        <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
      )}
      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-2">
        {event.tool}
      </span>
      <span className="min-w-0 flex-1 break-words text-ink-2">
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
    <div className="mb-2.5 overflow-hidden rounded-md border border-line bg-paper">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11.5px] text-ink-2 transition hover:text-ink"
      >
        <span className="inline-flex items-center gap-1.5">
          <Wrench className="h-3 w-3 text-accent" />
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
        <div className="space-y-1 border-t border-line px-2.5 py-2">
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
  isMaximized = false,
  onToggleMaximize,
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
  threadMode,
  teachPhase = 'probing',
  learningPlan,
  subjectMemory = null,
  questionAnswers,
  onChangeThreadMode,
  onChangeTeachPhase,
  onResolveReviewItem,
  onDeleteMemoryConcept,
  onClearSubjectMemory,
  onSubmitQuestionAnswer,
  onPracticeAction,
  onFocusPlanNode,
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
  const prefillPlanNode = (node: { id: string; title: string }) => {
    patchDraft({ input: formatPlanNodeFocusMessage(node) });
    window.requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
  };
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
  const [planPopoverOpen, setPlanPopoverOpen] = useState(false);
  const [memoryPopoverOpen, setMemoryPopoverOpen] = useState(false);
  const [sideChatOpen, setSideChatOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyOverlay, setHistoryOverlay] = useState(true);
  const [paneWidth, setPaneWidth] = useState(640);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [refPickerOpen, setRefPickerOpen] = useState(false);
  const [refTab, setRefTab] = useState<'source' | 'note'>('source');
  const [refFilter, setRefFilter] = useState('');
  const [customModelInput, setCustomModelInput] = useState('');
  const [queuedFollowup, setQueuedFollowup] = useState<{
    threadKey: string;
    text: string;
  } | null>(null);
  const prevStreamingRef = useRef<{ isStreaming: boolean; threadKey: string; msgCount: number }>({
    isStreaming,
    threadKey: draftKey,
    msgCount: messages.length,
  });

  const cliDropdownRef = useRef<HTMLDivElement | null>(null);
  const planPopoverRef = useRef<HTMLDivElement | null>(null);
  const memoryPopoverRef = useRef<HTMLDivElement | null>(null);
  const paneRef = useRef<HTMLElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const chatBodyRef = useRef<HTMLDivElement>(null);
  const refPickerRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const autoScrollUntilRef = useRef(0);
  const prevMsgCountRef = useRef(messages.length);
  const prevThreadIdRef = useRef(activeThreadId);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const handleFeedScroll = useCallback(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const distanceToBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
    const nearBottom = distanceToBottom <= 72;
    if (nearBottom) {
      autoScrollUntilRef.current = 0;
      stickToBottomRef.current = true;
      setShowJumpToBottom(false);
      return;
    }
    if (Date.now() < autoScrollUntilRef.current) return;
    stickToBottomRef.current = false;
    const canScroll = feed.scrollHeight > feed.clientHeight + 120;
    setShowJumpToBottom(canScroll);
  }, []);

  const jumpFeedToBottom = useCallback(() => {
    const feed = feedRef.current;
    if (!feed) return;
    stickToBottomRef.current = true;
    autoScrollUntilRef.current = Date.now() + 900;
    setShowJumpToBottom(false);
    feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const threadChanged = prevThreadIdRef.current !== activeThreadId;
    if (threadChanged) {
      prevThreadIdRef.current = activeThreadId;
      prevMsgCountRef.current = messages.length;
      stickToBottomRef.current = true;
      autoScrollUntilRef.current = 0;
      setShowJumpToBottom(false);
      // Instant jump when opening another thread (avoid slow 20000px smooth scroll)
      feed.scrollTop = feed.scrollHeight;
      return;
    }
    const msgAdded = messages.length > prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;
    if (msgAdded) {
      stickToBottomRef.current = true;
      if (feed.scrollHeight - feed.scrollTop - feed.clientHeight > 1600) {
        autoScrollUntilRef.current = 0;
        feed.scrollTop = feed.scrollHeight;
      } else {
        autoScrollUntilRef.current = Date.now() + 700;
        feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' });
      }
      setShowJumpToBottom(false);
      return;
    }
    if (!stickToBottomRef.current) return;
    // Instant scroll during rapid streaming tokens avoids smooth-scroll stutter
    feed.scrollTop = feed.scrollHeight;
  }, [activeThreadId, messages.length, streamingText, liveTrace?.toolEvents.length]);

  // Auto-grow composer textarea smoothly between 2 rows and 160px
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    const nextH = Math.min(160, Math.max(44, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
  }, [input, draftKey]);

  useEffect(() => {
    if (selectedText && textareaRef.current) {
      textareaRef.current.focus({ preventScroll: true });
    }
  }, [selectedText]);

  useEffect(() => {
    if (isStreaming) {
      setTraceExpanded(true);
      setCliDropdownOpen(false);
      setPlanPopoverOpen(false);
      setRefPickerOpen(false);
    }
  }, [isStreaming]);

  // Elapsed wait timer before first streamed token arrives
  useEffect(() => {
    if (!isStreaming || streamingText) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isStreaming, streamingText]);

  // Global Cmd/Ctrl+K shortcut focus hook
  useEffect(() => {
    const focusInput = () => {
      textareaRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener('study:focus-chat-input', focusInput);
    return () => window.removeEventListener('study:focus-chat-input', focusInput);
  }, []);

  // Auto-dispatch queued follow-up once the current turn finishes cleanly on the same thread
  useEffect(() => {
    const prev = prevStreamingRef.current;
    prevStreamingRef.current = { isStreaming, threadKey: draftKey, msgCount: messages.length };
    if (!queuedFollowup) return;
    if (queuedFollowup.threadKey !== draftKey) {
      setQueuedFollowup(null);
      return;
    }
    if (prev.isStreaming && !isStreaming && prev.threadKey === draftKey) {
      const lastMsg = messages[messages.length - 1];
      const finishedCleanly =
        messages.length >= prev.msgCount &&
        Boolean(lastMsg && lastMsg.role === 'assistant' && !lastMsg.error);
      if (finishedCleanly) {
        const textToSend = queuedFollowup.text;
        setQueuedFollowup(null);
        void onSendMessage(textToSend);
      } else {
        // Restore queued text into draft if turn errored or stopped
        const textToRestore = queuedFollowup.text;
        setQueuedFollowup(null);
        setDrafts((d) => {
          const cur = d[draftKey] ?? { input: '', images: [], error: '' };
          return {
            ...d,
            [draftKey]: {
              ...cur,
              input: cur.input.trim() ? `${textToRestore}\n\n${cur.input}` : textToRestore,
            },
          };
        });
      }
    }
  }, [isStreaming, draftKey, messages, queuedFollowup, onSendMessage]);

  useEffect(() => {
    if (!planPopoverOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (planPopoverRef.current && !planPopoverRef.current.contains(e.target as Node)) {
        setPlanPopoverOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlanPopoverOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [planPopoverOpen]);

  useEffect(() => {
    if (!memoryPopoverOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (memoryPopoverRef.current && !memoryPopoverRef.current.contains(e.target as Node)) {
        setMemoryPopoverOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMemoryPopoverOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [memoryPopoverOpen]);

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
      const w = entry.contentRect.width;
      setPaneWidth(w);
      // Leave at least 400px for messages beside the 240px sidebar.
      setHistoryOverlay(w < 640);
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
        historyButtonRef.current?.focus({ preventScroll: true });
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
      (selectedCli && selectedCli !== 'manual' && clis.length === 0
        ? {
            id: selectedCli,
            name: getPillCliLabelById(selectedCli, selectedCli),
            command: selectedCli,
            installed: true,
            supports_resume: false,
            description: '正在检测本地 CLI…',
          }
        : null) ??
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
    if (threadMode === 'teach') {
      return TEACH_QUICK_PROMPTS;
    }
    if (threadMode === 'practice') {
      return PRACTICE_QUICK_PROMPTS;
    }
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
  }, [threadMode, hasAttachedChapter, hasAttachedStandalone, hasCourseScope, hasExtraRefs, sourceKind]);

  const planCounts = useMemo(() => {
    if (!learningPlan?.nodes?.length) return null;
    const total = learningPlan.nodes.length;
    const done = learningPlan.nodes.filter((n) => n.status === 'done').length;
    return { done, total };
  }, [learningPlan]);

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

  const handleSubmit = async (customText?: string, modeOverride?: ThreadMode) => {
    const attachments = customText ? [] : images;
    const text = (customText ?? input).trim() || (attachments.length ? '请分析这次附上的截图。' : '');
    if (!text || recalling || isLoadingThread || detectingClis || (!customText && manualImages)) return;
    if (isStreaming) {
      // Queue follow-up message to send automatically when current turn finishes cleanly
      if (!attachments.length && !modeOverride) {
        setQueuedFollowup((prev) => ({
          threadKey: draftKey,
          text: prev && prev.threadKey === draftKey ? `${prev.text}\n${text}` : text,
        }));
        if (!customText) patchDraft({ input: '', error: '' });
      }
      return;
    }
    if (!customText) patchDraft({ input: '', images: [], error: '' });
    await onSendMessage(text, { screenshots: attachments, modeOverride });
  };

  const handleQuoteSelection = () => {
    if (!selectedText.trim()) return;
    const quoted = selectedText
      .trim()
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join('\n');
    patchDraft({
      input: input.trim() ? `${quoted}\n\n${input}` : `${quoted}\n\n`,
      error: '',
    });
    onClearSelectedText();
    requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
  };

  const handleSocraticSelection = async () => {
    if (!selectedText.trim() || isStreaming) return;
    if (threadMode !== 'teach') {
      await onChangeThreadMode('teach');
    }
    await handleSubmit(
      '我想用苏格拉底教学方式真正掌握选中片段。请先发 1 张摸底题卡（probe），不要直接剧透讲解，等我作答后按「路线图→预测→讲解→检验」一步步带我学。',
      'teach'
    );
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const livePrecisionLabel = formatPrecisionContextLabel(liveTrace?.contextPack);

  const isNarrowPane = paneWidth < 430;
  const composerPlaceholder = detectingClis
    ? '正在检测 AI 工具，可先输入问题…'
    : isStreaming
    ? '当前正在回复，继续输入并按 Enter 可排队下一条追问…'
    : selectedText
    ? '说说你卡在哪一步，或直接写下你的理解…'
    : threadMode === 'teach'
    ? `告诉 ${activeCliCompactName} 你想学什么，先摸底再按路线图互动讲解…`
    : threadMode === 'practice'
    ? `指定要练习的考点或题型，逐题刷题并提供 R0–R5 渐进提示…`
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
      className="relative flex h-full min-w-[320px] flex-1 overflow-clip bg-panel"
    >
      {historyOpen && (
        <ThreadHistory
          threads={threads}
          activeThreadId={activeThreadId}
          currentSubject={selectedSubject || book?.subject || null}
          runningIds={runningIds}
          overlay={historyOverlay}
          onClose={() => setHistoryOpen(false)}
          onSelectThread={onSelectThread}
          onCreateNewThread={onCreateNewThread}
          onDeleteThread={onDeleteThread}
        />
      )}
      <div ref={chatBodyRef} className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-clip">
      <header className="relative flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line bg-panel px-3">
        <div className="flex min-w-[60px] flex-1 items-center gap-1 overflow-hidden">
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
            className="flex min-w-0 items-center gap-2 rounded p-1.5 text-[13px] font-semibold text-ink hover:bg-muted"
          >
            <PanelLeftOpen className="h-4 w-4 shrink-0 text-ink-2" />
            <span className="truncate" title={activeThreadTitle}>{activeThreadTitle}</span>
          </button>
          <button
            type="button"
            onClick={() => void onCreateNewThread()}
            data-testid="new-thread-btn"
            title="新建对话"
            aria-label="新建对话"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-2 transition hover:bg-muted hover:text-accent"
          >
            <SquarePen className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex min-w-0 shrink items-center gap-1">
          {planCounts && learningPlan && (
            <div ref={planPopoverRef} className="shrink-0">
              <button
                type="button"
                onClick={() => {
                  setCliDropdownOpen(false);
                  setRefPickerOpen(false);
                  setMemoryPopoverOpen(false);
                  setPlanPopoverOpen((v) => !v);
                }}
                data-testid="learn-plan-toggle"
                aria-haspopup="dialog"
                aria-expanded={planPopoverOpen}
                title={`当前学习路线图：已完成 ${planCounts.done}/${planCounts.total} 节点`}
                className={`inline-flex h-7 items-center gap-1 rounded px-2 text-[12px] font-medium transition ${
                  planPopoverOpen
                    ? 'bg-muted text-ink'
                    : 'text-ink-2 hover:bg-muted hover:text-ink'
                }`}
              >
                {!isNarrowPane && <span className="whitespace-nowrap">路线图</span>}
                <span className="font-mono text-[11px] tabular-nums text-ink-3">
                  {planCounts.done}/{planCounts.total}
                </span>
              </button>
              {planPopoverOpen && (
                <LearnPlanPopover
                  plan={learningPlan}
                  isDark={isDark}
                  onClose={() => setPlanPopoverOpen(false)}
                  onFocusNode={onFocusPlanNode}
                  onFillComposer={prefillPlanNode}
                  sendDisabled={isStreaming || detectingClis || isLoadingThread}
                />
              )}
            </div>
          )}

          {/* Cross-Session Learner Memory & Spaced Review Popover */}
          <div ref={memoryPopoverRef} className="shrink-0">
            <button
              type="button"
              onClick={() => {
                setCliDropdownOpen(false);
                setRefPickerOpen(false);
                setPlanPopoverOpen(false);
                setMemoryPopoverOpen((v) => !v);
              }}
              data-testid="learner-memory-toggle"
              aria-haspopup="dialog"
              aria-expanded={memoryPopoverOpen}
              title={`跨会话学习画像：已稳固 ${subjectMemory?.stats.mastered_count ?? 0}，待复测错题 ${subjectMemory?.stats.pending_reviews_count ?? 0}`}
              className={`inline-flex h-7 items-center gap-1 rounded px-2 text-[12px] font-medium transition ${
                memoryPopoverOpen
                  ? 'bg-muted text-ink'
                  : 'text-ink-2 hover:bg-muted hover:text-ink'
              }`}
            >
              <span className="whitespace-nowrap">
                {(subjectMemory?.stats.pending_reviews_count ?? 0) > 0 ? '错题' : '画像'}
              </span>
              {(subjectMemory?.stats.pending_reviews_count ?? 0) > 0 ? (
                <span className="font-mono text-[11px] tabular-nums text-warn">
                  {subjectMemory?.stats.pending_reviews_count}
                </span>
              ) : (subjectMemory?.stats.total_concepts ?? 0) > 0 ? (
                <span className="font-mono text-[11px] tabular-nums text-ink-3">
                  {subjectMemory?.stats.mastered_count ?? 0}/{subjectMemory?.stats.total_concepts ?? 0}
                </span>
              ) : null}
            </button>
            {memoryPopoverOpen && (
              <LearnerMemoryPopover
                memory={subjectMemory}
                subjectLabel={effectiveSubject || '通用对话'}
                onClose={() => setMemoryPopoverOpen(false)}
                onResolveReview={async (id) => {
                  await onResolveReviewItem?.(id);
                }}
                onDeleteConcept={async (id) => {
                  await onDeleteMemoryConcept?.(id);
                }}
                onClearMemory={async () => {
                  await onClearSubjectMemory?.();
                }}
                onRetestReview={(concept, errorType) => {
                  if (threadMode !== 'practice') {
                    void onChangeThreadMode('practice');
                  }
                  patchDraft({ input: formatRetestPrompt(concept, errorType) });
                  requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
                }}
                onStudyConcept={(concept) => {
                  if (threadMode !== 'teach') {
                    void onChangeThreadMode('teach');
                  }
                  patchDraft({ input: formatConceptStudyPrompt(concept) });
                  requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
                }}
              />
            )}
          </div>

          {/* Unified CLI · Model Pill & Picker Popover */}
          <div ref={cliDropdownRef} className="min-w-0 shrink">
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
              className={`inline-flex h-7 max-w-full items-center gap-1 overflow-hidden rounded px-1.5 text-[12px] transition disabled:cursor-not-allowed disabled:opacity-50 ${
                cliDropdownOpen
                  ? 'bg-muted text-ink'
                  : 'text-ink-2 hover:bg-muted hover:text-ink'
              }`}
            >
              <span className="shrink-0 truncate max-w-[100px]">{activeCliPillName}</span>
              {activeModelPillLabel && (
                <>
                  <span className="shrink-0 text-ink-3">—</span>
                  <span
                    data-testid="cli-model-label"
                    className="min-w-0 truncate text-ink-2"
                  >
                    {activeModelPillLabel}
                  </span>
                </>
              )}
              <ChevronDown className="h-3 w-3 shrink-0 text-ink-3" />
            </button>

            {cliDropdownOpen && (
              <div
                role="dialog"
                aria-label="CLI 与模型选择面板"
                className="absolute right-3 top-full z-40 mt-1.5 w-[292px] max-w-[calc(100%-1.5rem)] overflow-hidden rounded-md border border-line bg-panel shadow-pop"
              >
                {/* Top Section: CLI 引擎 */}
                <div className="px-2 pt-2 pb-1.5">
                  <div className="flex items-center justify-between px-2 pb-1.5">
                    <span className="text-[11px] font-semibold tracking-wide text-ink-2">
                      CLI 引擎
                    </span>
                    <span className="text-[10.5px] text-ink-3">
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
                          className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition ${
                            active
                              ? 'bg-selected text-accent'
                              : 'text-ink-2 hover:bg-paper'
                          }`}
                        >
                          <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                            {active && (
                              <Check className="h-3.5 w-3.5 text-accent" />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-xs font-medium">{menuLabel}</span>
                              {driver.id !== 'manual' && driver.installed && (
                                <span className="shrink-0 text-[10px] text-ink-2">
                                  已就绪
                                </span>
                              )}
                            </div>
                            {subtitle && (
                              <div className="mt-0.5 truncate text-[10.5px] text-ink-2">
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
                  <div className="border-t border-line">
                    <div className="flex items-center justify-between px-3.5 pt-2.5 pb-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="text-[11px] font-semibold tracking-wide text-ink-2">
                          模型选择
                        </span>
                        <span className="truncate text-[10.5px] text-ink-3">
                          · {activeCliPillName}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={isRefreshingClis}
                        onClick={() => void onRefreshClis()}
                        title="刷新可用模型列表"
                        aria-label="刷新模型列表"
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-ink-2 transition hover:bg-muted hover:text-accent disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${
                            isRefreshingClis ? 'animate-spin text-accent' : ''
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
                        className={`mb-1 flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition ${
                          !activeModelInfo.isOverride
                            ? 'bg-selected text-accent'
                            : 'text-ink-2 hover:bg-paper'
                        }`}
                      >
                        <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                          {!activeModelInfo.isOverride && (
                            <Check className="h-3.5 w-3.5 text-accent" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium">跟随 CLI 本机默认</div>
                          <div className="mt-0.5 truncate text-[10.5px] text-ink-2">
                            {activeModelInfo.defaultFullLabel}
                          </div>
                        </div>
                      </button>

                      {/* Scrollable Available Models */}
                      <div
                        role="listbox"
                        aria-label="可用模型列表"
                        className="max-h-48 space-y-0.5 overflow-y-auto border-t border-line pt-1"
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
                            className="flex w-full items-start gap-2 rounded bg-selected px-2 py-1.5 text-left text-accent transition"
                          >
                            <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                              <Check className="h-3.5 w-3.5 text-accent" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="truncate font-mono text-[11.5px] font-medium">
                                  {activeModelInfo.overrideId}
                                </span>
                                <span className="shrink-0 rounded bg-panel/80 px-1.5 py-0.5 text-[10px] text-accent">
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
                                className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition ${
                                  isSelected
                                    ? 'bg-selected text-accent'
                                    : 'text-ink-2 hover:bg-paper'
                                }`}
                              >
                                <span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                                  {isSelected && (
                                    <Check className="h-3.5 w-3.5 text-accent" />
                                  )}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-1.5">
                                    <span className="truncate text-xs font-medium">
                                      {opt.label}
                                    </span>
                                    {isLocalDefault && (
                                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9.5px] font-medium text-ink-2">
                                        本机默认
                                      </span>
                                    )}
                                  </div>
                                  {showSubId && (
                                    <div className="truncate font-mono text-[10px] text-ink-3">
                                      {opt.id}
                                    </div>
                                  )}
                                </div>
                              </button>
                            );
                          })
                        ) : (
                          !hasCustomOverrideNotInList && (
                            <div className="px-2 py-2 text-center text-[11px] text-ink-3">
                              暂未扫描到可用模型，点击刷新或下方手动输入
                            </div>
                          )
                        )}
                      </div>
                    </div>

                    {/* Single-Line Custom Model ID Input */}
                    <div className="border-t border-line bg-paper px-2.5 py-2">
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
                          className="min-w-0 flex-1 rounded border border-line bg-panel px-2.5 py-1 font-mono text-[11px] text-ink placeholder:font-sans placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/12"
                        />
                        <button
                          type="button"
                          disabled={!customModelInput.trim()}
                          onClick={handleApplyCustomModel}
                          className="shrink-0 rounded border border-line-strong bg-selected px-2 py-1 text-[11px] font-medium text-accent transition hover:bg-selected disabled:cursor-not-allowed disabled:opacity-45"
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

          {onToggleMaximize && (
            <button
              type="button"
              onClick={onToggleMaximize}
              data-testid="maximize-chat-pane"
              aria-pressed={isMaximized}
              title={
                isMaximized
                  ? '还原布局 (Cmd/Ctrl + Shift + M)'
                  : '最大化 AI 对话（隐藏画布） (Cmd/Ctrl + Shift + M)'
              }
              aria-label={isMaximized ? '还原布局' : '最大化 AI 对话'}
              className={`rounded p-1.5 transition ${
                isMaximized
                  ? 'bg-selected text-accent hover:bg-selected'
                  : 'text-ink-2 hover:bg-line/60 hover:text-ink'
              }`}
            >
              {isMaximized ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>
          )}

          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              data-testid="collapse-chat-pane"
              title="收起 AI 对话栏 (Cmd/Ctrl + J)"
              aria-label="收起 AI 对话栏"
              className="rounded p-1.5 text-ink-2 transition hover:bg-line/60 hover:text-ink"
            >
              <PanelRightClose className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* Quiet Underline Mode Switcher (问答 | 教学 | 刷题) + Teach Phase Gate */}
      <div
        data-testid="thread-mode-bar"
        className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-paper px-3.5"
      >
        <div
          role="tablist"
          aria-label="学习对话模式"
          className="inline-flex shrink-0 items-stretch gap-4 whitespace-nowrap"
        >
          {THREAD_MODE_OPTIONS.map((opt) => {
            const active = threadMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`thread-mode-${opt.id}`}
                disabled={isStreaming}
                title={opt.title}
                onClick={() => {
                  if (!active) void onChangeThreadMode(opt.id);
                }}
                className={`-mb-px inline-flex shrink-0 items-center whitespace-nowrap border-b-[1.5px] py-2 text-[12px] transition disabled:opacity-50 ${
                  active
                    ? 'border-accent font-semibold text-ink'
                    : 'border-transparent font-medium text-ink-3 hover:text-ink-2'
                }`}
              >
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>

        {threadMode === 'teach' && onChangeTeachPhase && (
          <div className="flex shrink-0 items-center gap-2 text-[11px]">
            <span
              data-testid="teach-phase-label"
              className={teachPhase === 'probing' ? 'text-warn' : 'text-ok'}
            >
              {teachPhase === 'probing' ? '阶段：摸底定位' : '阶段：单步讲授'}
            </span>
            <button
              type="button"
              disabled={isStreaming}
              data-testid="teach-phase-toggle"
              onClick={() =>
                void onChangeTeachPhase(
                  teachPhase === 'probing' ? 'teaching' : 'probing'
                )
              }
              className="text-ink-3 transition hover:text-accent disabled:opacity-45"
            >
              {teachPhase === 'probing' ? '跳过摸底' : '重新摸底'}
            </button>
          </div>
        )}
      </div>

      {/* Message Feed / Always-Ready Welcome State */}
      <div
        ref={feedRef}
        onScroll={handleFeedScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) autoScrollUntilRef.current = 0;
        }}
        className="relative min-h-0 flex-1 overflow-y-auto bg-paper px-5 py-5"
      >
        {isLoadingThread && messages.length === 0 && !isStreaming ? (
          <div className="flex h-full items-center justify-center text-xs text-ink-3">
            <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin text-ink-3" />
            <span>正在加载对话…</span>
          </div>
        ) : messages.length === 0 && !isStreaming ? (
          <div className="mx-auto flex h-full max-w-md flex-col justify-center py-6">
            <h2 className="text-[16px] font-semibold tracking-tight text-ink">
              {threadMode === 'teach'
                ? '苏格拉底教学'
                : threadMode === 'practice'
                ? '刷题训练'
                : hasAttachedChapter && book && chapter
                ? book.title
                : hasAttachedStandalone && activeStandaloneNote
                ? activeStandaloneNote.filename.replace(/\.md$/i, '')
                : hasCourseScope
                ? effectiveSubject
                : '新建对话'}
            </h2>

            {detectingClis && (
              <p className="mt-1 text-xs text-ink-3">正在检测本地 CLI…</p>
            )}

            {/* Quiet Plain-Text Quick Prompts */}
            {!selectedText && quickPrompts.length > 0 && (
              <div className="mt-4 flex flex-col divide-y divide-line border-y border-line">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void handleSubmit(prompt)}
                    className="w-full rounded px-2 py-2 text-left text-[13px] text-ink-2 transition hover:bg-muted hover:text-ink"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className={`mx-auto ${isMaximized ? 'max-w-3xl' : 'max-w-2xl'} space-y-5`}>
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
                <div key={msg.id} className="group">
                  <div
                    className={`min-w-0 ${
                      isUser
                        ? 'rounded-r border-l-2 border-line-strong bg-muted px-3 py-2 text-[13px] text-ink'
                        : 'border-l border-line pl-4 text-ink'
                    }`}
                  >
                    {isUser && !!msg.screenshot_count && (
                      <div className="mb-1 text-xs text-ink-3">临时截图 × {msg.screenshot_count}</div>
                    )}
                    {isUser && msg.selected_text && (
                      <div className="mb-2 flex items-start gap-1.5 border-l border-accent pl-2.5 py-0.5 text-[11.5px] text-ink-2">
                        <Quote className="mt-0.5 h-3 w-3 shrink-0 text-ink-3" />
                        <span className="line-clamp-3 whitespace-pre-wrap">
                          {msg.selected_text}
                        </span>
                      </div>
                    )}

                    {isUser ? (
                      <>
                        <div className="whitespace-pre-wrap text-[13px] leading-relaxed">{msg.content}</div>
                        <div className="mt-1 flex justify-end">
                          <button type="button" disabled={recalling || isLoadingThread}
                            onClick={() => void handleRecall(msg)}
                            title="撤回这条消息及后续问答，原文放回输入框"
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-ink-3 opacity-0 transition hover:bg-selected hover:text-ink focus:opacity-100 group-hover:opacity-100 disabled:opacity-40">
                            <Undo2 className="h-3 w-3" />撤回
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        {msgPrecisionLabel && (
                          <div className="mb-2 inline-flex max-w-full items-center gap-1.5 text-[11px] text-ink-3">
                            <Target className="h-3 w-3 shrink-0 text-ink-3" />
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
                          <LearnHarnessProvider
                            value={{
                              messageId: msg.id,
                              questionAnswers,
                              learningPlan,
                              isStreaming,
                              onSubmitAnswer: onSubmitQuestionAnswer,
                              onPracticeAction,
                              onFocusPlanNode: prefillPlanNode,
                            }}
                          >
                            <ObsidianMarkdown
                              markdown={msg.content}
                              bookSlug={book?.slug}
                              isDark={isDark}
                              onWikilinkClick={onWikilinkClick}
                              showFrontmatter={false}
                              compact
                            />
                          </LearnHarnessProvider>
                        ) : showEmptyFallback ? (
                          msg.note_updated_on_disk ? (
                            <p className="text-[13px] leading-relaxed text-ink-2">
                              已直接更新中间笔记画布
                            </p>
                          ) : (
                            <div
                              data-testid="chat-empty-fallback-card"
                              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-line-strong bg-paper px-3 py-2 text-[12.5px] leading-relaxed text-ink-2"
                            >
                              <span>（CLI 已执行完成但未返回正文内容，可重试或切换 CLI）</span>
                              {canRetryEmpty && onRetryMessage && (
                                <button
                                  type="button"
                                  disabled={isStreaming}
                                  data-testid="retry-empty-message-btn"
                                  onClick={() => void onRetryMessage(msg.id)}
                                  title="重新发送上一条消息"
                                  className="inline-flex shrink-0 items-center gap-1 rounded border border-line bg-panel px-2.5 py-1 text-[11.5px] font-medium text-ink-2 transition hover:border-line-strong hover:bg-selected hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>重试</span>
                                </button>
                              )}
                            </div>
                          )
                        ) : null}

                        {msg.stopped && hasContent && !hasError && (
                          <div
                            data-testid="chat-stopped-note"
                            className="mt-2 border-t border-dashed border-line pt-1.5 text-[11.5px] text-ink-3"
                          >
                            已停止生成，以上为部分回答。可发送「继续」接着写。
                          </div>
                        )}

                        {hasError && (
                          <div
                            role="alert"
                            data-testid="chat-error-card"
                            className={`overflow-hidden rounded-md border border-bad/30 bg-bad-soft ${
                              hasContent ? 'mt-3' : ''
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-bad" />
                                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                  <span className="text-xs font-semibold text-bad">
                                    本次对话执行失败
                                  </span>
                                  {msgModelCaption && (
                                    <span className="truncate text-[11px] text-ink-2">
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
                                  className="inline-flex shrink-0 items-center gap-1 rounded border border-bad/40 bg-panel px-2.5 py-1 text-[11.5px] font-medium text-bad transition hover:bg-bad-soft disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>重试</span>
                                </button>
                              )}
                            </div>

                            <div
                              data-testid="chat-error-detail"
                              className="max-h-44 overflow-auto whitespace-pre-wrap break-words border-t border-bad/20 bg-panel/85 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-ink-2 select-text"
                            >
                              {errorText}
                            </div>
                          </div>
                        )}

                        {msg.note_updated_on_disk && (
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <div className="inline-flex items-center gap-1.5 rounded-md border border-line-strong/80 bg-selected px-3 py-1.5 text-[11.5px] font-medium text-accent">
                              <FileCheck2 className="h-3.5 w-3.5 shrink-0 text-accent" />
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
                                className="inline-flex items-center gap-1 rounded-md border border-line-strong bg-panel px-2.5 py-1.5 text-[11.5px] font-medium text-accent transition hover:bg-selected hover:text-accent disabled:cursor-wait disabled:opacity-50"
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
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-panel px-3 py-2">
                              <div className="flex items-center gap-2 text-xs font-medium text-ink-2">
                                <FileText className="h-3.5 w-3.5 text-ink-3" />
                                <span>已生成可写入 Obsidian 的笔记内容</span>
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
                                className="inline-flex items-center gap-1.5 rounded bg-solid px-3 py-1.5 text-xs font-semibold text-solid-fg transition hover:bg-solid-hover disabled:opacity-60"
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
                          <div className="mt-2 text-[11px] text-ink-3 opacity-60 transition group-hover:opacity-100">
                            {msgModelCaption}
                          </div>
                        )}
                      </>
                    )}
                  </div>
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
                    : '正在生成…');
                const liveRuntimeModel = liveTrace?.modelLabel || liveTrace?.model || '';
                const showLiveModelBadge = Boolean(
                  liveTrace &&
                    liveRuntimeModel &&
                    !traceHeaderText.includes(liveRuntimeModel)
                );
                return (
                  <div className="border-l border-line pl-4">
                    <div className="min-w-0 space-y-2.5">
                      <div className="overflow-hidden rounded border border-line bg-panel">
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-ink-3" />
                            <span className="truncate text-xs font-medium text-ink">
                              {traceHeaderText}
                            </span>
                            {showLiveModelBadge && (
                              <span className="hidden max-w-[180px] shrink-0 truncate text-[11px] text-ink-3 sm:inline-block">
                                · {liveCliTarget}
                              </span>
                            )}
                            {liveTrace?.resumed && (
                              <span className="shrink-0 text-[11px] text-ink-3">
                                · 已续接
                              </span>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {liveTrace && liveTrace.toolEvents.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setTraceExpanded((v) => !v)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-ink-2 transition hover:bg-panel hover:text-ink"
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
                              className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2.5 py-1 text-[11px] font-medium text-ink-2 transition hover:border-line hover:bg-bad-soft hover:text-bad"
                            >
                              <Square className="h-2.5 w-2.5 fill-current" />
                              <span>停止</span>
                            </button>
                          </div>
                        </div>

                        {livePrecisionLabel && (
                          <div className="flex items-center gap-1.5 border-t border-line bg-selected/70 px-3 py-1.5 text-[11px] font-medium text-accent">
                            <Target className="h-3 w-3 shrink-0 text-accent" />
                            <span className="truncate">{livePrecisionLabel}</span>
                          </div>
                        )}

                        {traceExpanded && liveTrace && liveTrace.toolEvents.length > 0 && (
                          <div className="space-y-1 border-t border-line px-2.5 py-2">
                            {liveTrace.toolEvents.map((ev, idx) => (
                              <ToolEventRow key={`${ev.tool}-${idx}`} event={ev} />
                            ))}
                          </div>
                        )}

                        {liveTrace?.fileChangedFilename && (
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-strong/70 bg-selected px-3 py-1.5 text-[11px] font-medium text-accent">
                            <span className="inline-flex items-center gap-1.5">
                              <FileCheck2 className="h-3.5 w-3.5 shrink-0 text-accent" />
                              <span>
                                已由 {liveCliTarget || liveTrace.label || liveTrace.cli} 写入 Obsidian 并同步画布
                              </span>
                            </span>
                            {liveTrace.snapshotId && book && (
                              <button
                                type="button"
                                disabled={rollingBackSnapshotId !== null}
                                onClick={() => void onRollbackSnapshot(liveTrace.snapshotId!)}
                                className="inline-flex items-center gap-1 rounded border border-line-strong bg-panel px-2 py-0.5 text-[10.5px] font-medium text-accent transition hover:bg-selected disabled:opacity-50"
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

                      {streamingText ? (
                        <LearnHarnessProvider
                          value={{
                            messageId: 'streaming',
                            questionAnswers,
                            learningPlan,
                            isStreaming: true,
                          }}
                        >
                          <ObsidianMarkdown
                            markdown={streamingText}
                            bookSlug={book?.slug}
                            isDark={isDark}
                            onWikilinkClick={onWikilinkClick}
                            showFrontmatter={false}
                            compact
                          />
                        </LearnHarnessProvider>
                      ) : (
                        <div
                          data-testid="streaming-waiting-indicator"
                          className="px-0.5 py-1 text-xs tabular-nums text-ink-3"
                        >
                          {elapsedSec > 0 ? `等待首个输出 · ${elapsedSec}s` : '等待首个输出…'}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
            <div aria-hidden="true" />
          </div>
        )}
      </div>

      {/* Clean Unified ChatGPT-Style Bottom Composer */}
      <div className="relative shrink-0 border-t border-line bg-panel px-3.5 py-2.5">
        {showJumpToBottom && (
          <button
            type="button"
            data-testid="chat-jump-bottom"
            onClick={jumpFeedToBottom}
            aria-label="滚动到最新消息"
            className="absolute -top-9 left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-line-strong bg-panel/95 px-2.5 py-1 text-[11px] font-medium text-ink-2 shadow-pop backdrop-blur-sm transition hover:border-accent hover:text-accent"
          >
            <ChevronDown className="h-3.5 w-3.5" />
            <span>{isStreaming ? '跟随最新输出' : '回到底部'}</span>
          </button>
        )}
        <div className={`mx-auto ${isMaximized ? 'max-w-3xl' : 'max-w-2xl'}`}>
          {/* Selected text quote bar */}
          {selectedText && (
            <div className="mb-2 flex items-start justify-between gap-2 rounded-md border border-line-strong bg-selected/80 px-3 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className="mb-0.5 flex items-center gap-1.5 font-semibold text-accent">
                  <Quote className="h-3 w-3" />
                  <span>追问选中片段</span>
                </div>
                <p className="line-clamp-2 whitespace-pre-wrap text-[11.5px] text-ink-2">
                  {selectedText}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    data-testid="selection-quote-btn"
                    title="将选中片段作为引用插入输入框，不自动发送"
                    onClick={handleQuoteSelection}
                    className="inline-flex items-center gap-1 rounded border border-line-strong bg-panel px-2 py-1 text-xs font-medium text-ink-2 hover:bg-selected"
                  >
                    <Quote className="h-3 w-3 text-accent" />
                    <span>引用</span>
                  </button>
                  <button
                    type="button"
                    data-testid="selection-socratic-btn"
                    title="切换到苏格拉底教学模式并针对选中片段发摸底题卡"
                    disabled={isStreaming}
                    onClick={() => void handleSocraticSelection()}
                    className="inline-flex items-center gap-1 rounded border border-line bg-muted px-2 py-1 text-xs font-medium text-ok hover:bg-muted disabled:opacity-50"
                  >
                    <GraduationCap className="h-3 w-3" />
                    <span>苏格拉底学这段</span>
                  </button>
                  {SELECTION_ACTIONS.map(([label, instruction]) => (
                    <button
                      key={label}
                      type="button"
                      title={instruction}
                      disabled={isStreaming}
                      onClick={() => void handleSubmit(instruction + ' 仅在对话中回答，不修改笔记。')}
                      className="rounded border border-line-strong bg-panel px-2 py-1 text-xs font-medium text-accent hover:bg-selected disabled:opacity-50"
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
                className="rounded-md p-1 text-ink-2 hover:bg-selected hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Queued Follow-up Chip (while streaming) */}
          {queuedFollowup && queuedFollowup.threadKey === draftKey && (
            <div
              data-testid="queued-followup-chip"
              className="mb-2 flex items-start justify-between gap-2 rounded-md border border-line bg-muted/85 px-3 py-2 text-xs text-warn"
            >
              <div className="min-w-0 flex-1">
                <div className="mb-0.5 flex items-center gap-1.5 font-medium">
                  <Clock className="h-3.5 w-3.5 shrink-0 text-warn" />
                  <span>已排队，本轮结束后自动发送</span>
                </div>
                <p className="line-clamp-2 whitespace-pre-wrap break-words text-[11.5px] text-warn/90">
                  {queuedFollowup.text}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  title="把排队消息放回输入框继续编辑"
                  onClick={() => {
                    const textToEdit = queuedFollowup.text;
                    setQueuedFollowup(null);
                    patchDraft({
                      input: input.trim() ? `${textToEdit}\n${input}` : textToEdit,
                    });
                    requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-line/80 bg-panel px-2 py-0.5 text-[11px] font-medium text-warn hover:bg-muted"
                >
                  <Pencil className="h-2.5 w-2.5" />
                  <span>编辑</span>
                </button>
                <button
                  type="button"
                  aria-label="取消排队追问"
                  title="取消排队追问"
                  onClick={() => setQueuedFollowup(null)}
                  className="rounded-md p-1 text-warn hover:bg-muted"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Side-Chat Clarification Drawer */}
          <SideChatDrawer
            open={sideChatOpen}
            subject={effectiveSubject || '__general__'}
            cliAgent={activeDriver?.id || selectedCli}
            cliModel={activeModelInfo.effectiveModelId || ''}
            activeNoteTitle={activeNoteFilename?.replace(/\.md$/i, '') || book?.title || ''}
            isDark={isDark}
            onClose={() => setSideChatOpen(false)}
          />

          {/* Always-Enabled Rounded ChatGPT Composer */}
          <div
            onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
            onDrop={e => {
              if (!e.dataTransfer.files.length) return;
              e.preventDefault();
              e.stopPropagation();
              addImages(e.dataTransfer.files);
            }}
            className="relative rounded-md border border-line bg-paper px-3 pt-2 pb-1.5 transition focus-within:border-accent/60 focus-within:bg-panel focus-within:ring-2 focus-within:ring-accent/10">
            {displayedExtraRefs.length > 0 && (
              <div className="mb-1.5 flex flex-wrap items-center gap-1" data-testid="extra-refs-row">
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
                      className="inline-flex max-w-[180px] items-center gap-1 rounded-md border border-line bg-panel py-0.5 pl-1.5 pr-1 text-[10.5px] font-medium text-ink-2"
                    >
                      <FileText className="h-3 w-3 shrink-0 text-ink-2" />
                      <span className="truncate">{refLabel}</span>
                      <button
                        type="button"
                        disabled={isStreaming}
                        onClick={() => onRemoveExtraRef(ref)}
                        title={`移除引用：${refLabel}`}
                        aria-label={`移除引用 ${refLabel}`}
                        className="ml-0.5 rounded p-0.5 text-ink-3 transition hover:bg-line/70 hover:text-ink-2 disabled:opacity-40"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
            <input ref={filePicker} type="file" multiple hidden accept="image/png,image/jpeg,image/webp"
              onChange={e => {
                if (e.target.files) addImages(e.target.files);
                e.target.value = '';
              }} />
            {images.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {images.map((file, i) => (
                  <div className="relative" key={i}>
                    <img src={previews[i]} alt={file.name} className="h-14 w-14 rounded border object-contain" />
                    <button type="button" aria-label={`移除截图 ${i + 1}`}
                      className="absolute -right-1 -top-1 rounded-full bg-ink-2 p-0.5 text-white"
                      onClick={() => patchDraft({ images: images.filter((_, n) => n !== i), error: '' })}>
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                <span className="self-center text-xs text-ink-2">仅本轮使用 · 不入资料库</span>
              </div>
            )}
            {(error || manualImages) && <div role="alert" className="mb-1 text-xs text-bad">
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
              className="max-h-40 w-full resize-none overflow-y-auto bg-transparent text-[13.5px] leading-relaxed text-ink placeholder:text-ink-3 focus:outline-none"
            />

            {/* Unified Bottom Action Bar: Image + Compact Scope Chips + Suggestion Menu + Send/Stop */}
            <div className="mt-1 flex items-center justify-between gap-1.5 border-t border-line/70 pt-1.5">
              <div className="flex min-w-0 flex-1 items-center gap-1" data-testid="context-chip-bar">
                <button type="button" title="添加临时截图（也可直接粘贴或拖入）" aria-label="添加临时截图"
                  onClick={() => filePicker.current?.click()} className="shrink-0 rounded p-1 text-ink-2 transition hover:bg-line/60 hover:text-accent">
                  <ImagePlus className="h-4 w-4" />
                </button>

                {effectiveSubject && (
                  <span
                    data-testid="course-scope-chip"
                    title={
                      courseMaterialCount > 0
                        ? `当前课程「${effectiveSubject}」：可翻阅本课程全部 ${courseMaterialCount} 份课件与笔记`
                        : `当前课程「${effectiveSubject}」`
                    }
                    className="inline-flex min-w-0 max-w-[148px] items-center gap-1 px-1.5 text-[11.5px] text-ink-2"
                  >
                    <span className="truncate">{effectiveSubject}</span>
                    {courseMaterialCount > 0 && (
                      <span className="shrink-0 tabular-nums text-ink-3">
                        · {courseMaterialCount}
                      </span>
                    )}
                  </span>
                )}

                {activeDocInfo &&
                  (attachActiveContext ? (
                    <span
                      data-testid="active-context-chip"
                      title={`当前聚焦画布文档：${activeDocInfo.tooltip}`}
                      className="inline-flex min-w-0 max-w-[130px] items-center gap-1 rounded bg-selected py-0.5 pl-1.5 pr-1 text-[11px] font-medium text-ink"
                    >
                      <span className="truncate">{activeDocInfo.label}</span>
                      <button
                        type="button"
                        disabled={isStreaming}
                        onClick={() => onToggleAttachActiveContext(false)}
                        title="取消聚焦单篇文档"
                        aria-label="取消关联当前文档"
                        data-testid="detach-active-context-btn"
                        className="rounded p-0.5 text-ink-3 transition hover:bg-muted hover:text-ink disabled:opacity-40"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isStreaming}
                      onClick={() => onToggleAttachActiveContext(true)}
                      data-testid="reattach-active-context-btn"
                      title={`聚焦当前画布文档：${activeDocInfo.tooltip}`}
                      className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded px-2 text-[12px] font-medium text-ink-2 transition hover:bg-muted hover:text-ink disabled:opacity-40"
                    >
                      + 聚焦
                    </button>
                  ))}

                {hasAnyWorkspaceDocs && (
                  <div ref={refPickerRef} className="shrink-0">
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
                      className={`inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded px-2 text-[12px] font-medium transition disabled:opacity-40 ${
                        refPickerOpen
                          ? 'bg-muted text-ink'
                          : 'text-ink-2 hover:bg-muted hover:text-ink'
                      }`}
                    >
                      + 引用
                    </button>

                    {refPickerOpen && (
                      <div
                        role="dialog"
                        aria-label="选择要引用的课件或笔记"
                        data-testid="add-ref-popover"
                        className="absolute bottom-full left-0 z-30 mb-2 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-md border border-line bg-panel shadow-pop"
                      >
                        <div className="flex items-center justify-between border-b border-line px-3 py-2">
                          <span className="text-[11.5px] font-semibold text-ink">
                            选择引用（可多选）
                          </span>
                          <button
                            type="button"
                            onClick={() => setRefPickerOpen(false)}
                            aria-label="关闭引用选择"
                            className="rounded p-0.5 text-ink-3 hover:bg-muted hover:text-ink-2"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="flex gap-1 px-2 pt-2">
                          {(['source', 'note'] as const).map(kind => (
                            <button type="button" key={kind} aria-pressed={refTab === kind}
                              onClick={() => { setRefTab(kind); setRefFilter(''); }}
                              className={`flex-1 rounded py-1 text-xs ${refTab === kind
                                ? 'bg-selected text-accent'
                                : 'text-ink-2'}`}>
                              {kind === 'source' ? '资料' : '笔记'}
                            </button>
                          ))}
                        </div>
                        {totalRefCandidates > 0 && (
                          <div className="border-b border-line px-2.5 py-1.5">
                            <input
                              type="text"
                              value={refFilter}
                              onChange={(e) => setRefFilter(e.target.value)}
                              placeholder="筛选课件或笔记…"
                              aria-label="筛选可引用资料"
                              className="w-full rounded border border-line bg-paper px-2.5 py-1 text-[11.5px] text-ink placeholder:text-ink-3 focus:border-accent focus:bg-panel focus:outline-none"
                            />
                          </div>
                        )}

                        <div className="max-h-56 overflow-y-auto p-1.5">
                          {filteredRefGroups.length === 0 ? (
                            <div className="px-2.5 py-4 text-center text-[11px] text-ink-3">
                              {refFilter ? '未找到匹配项' : refTab === 'source' ? '暂无已解析的学习资料' : '暂无可引用的笔记'}
                            </div>
                          ) : (
                            filteredRefGroups.map((group) => (
                              <div key={group.subject} className="mb-1.5 last:mb-0">
                                <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-ink-3">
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
                                      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition ${
                                        item.isSelected
                                          ? 'bg-selected text-accent'
                                          : 'text-ink-2 hover:bg-paper'
                                      }`}
                                    >
                                      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                                        {item.isSelected ? (
                                          <Check className="h-3.5 w-3.5 text-accent" />
                                        ) : (
                                          <FileText className="h-3 w-3 text-ink-3" />
                                        )}
                                      </span>
                                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                                        {item.label}
                                      </span>
                                      {item.subtitle && (
                                        <span className="shrink-0 text-[10px] text-ink-3">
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

                {messages.length > 0 && !selectedText && (
                  <SuggestionMenu
                    prompts={quickPrompts}
                    disabled={isStreaming}
                    onSelect={(prompt) => void handleSubmit(prompt)}
                  />
                )}

                <button
                  type="button"
                  data-testid="side-chat-toggle"
                  onClick={() => setSideChatOpen((v) => !v)}
                  title="打开旁路快问小窗（临时问小概念，不打断主线教学/刷题）"
                  className={`inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded px-1.5 text-[11px] font-medium transition ${
                    sideChatOpen
                      ? 'bg-selected text-accent'
                      : 'text-ink-3 hover:bg-muted hover:text-ink'
                  }`}
                >
                  旁路问
                </button>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {!isNarrowPane && (
                  <span className="hidden select-none whitespace-nowrap text-[10.5px] text-ink-3 xl:inline">
                    {isStreaming ? 'Enter 排队' : 'Enter 发送'}
                  </span>
                )}
                {isStreaming ? (
                  <>
                    {input.trim() && (
                      <button
                        type="button"
                        data-testid="queue-followup-btn"
                        disabled={recalling || isLoadingThread || detectingClis}
                        onClick={() => void handleSubmit()}
                        title="排队这条追问，本轮结束后自动发送"
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong bg-selected px-2.5 text-[11px] font-semibold text-accent transition hover:bg-selected disabled:opacity-45"
                      >
                        <Clock className="h-3 w-3" />
                        <span>排队</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onStopStreaming}
                      title="停止生成"
                      aria-label="停止生成"
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-bad text-white transition hover:bg-bad"
                    >
                      <Square className="h-3 w-3 fill-current" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={recalling || isLoadingThread || detectingClis || manualImages || (!input.trim() && !images.length)}
                    onClick={() => void handleSubmit()}
                    title="发送消息 (Enter 发送 · Shift+Enter 换行 · Cmd/Ctrl+K 聚焦)"
                    aria-label="发送消息"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-solid text-solid-fg transition hover:bg-solid-hover disabled:cursor-not-allowed disabled:bg-line disabled:text-ink-3"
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
