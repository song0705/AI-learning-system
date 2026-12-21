import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ExternalLink,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import type { BookSummary, JobRecord } from '../types';
import { isJobActive } from '../utils/jobProgress';
import { BookJobProgress, PendingJobRow, StagingRow } from './JobInline';
import { compareNaturalChinese } from '../utils/taxonomy';
import {
  applyExplorerClickSelection,
  resolveDragPayloadKeys,
  setExplorerDragBadge,
} from '../utils/explorerSelection';
import {
  ExplorerContextMenu,
  type ExplorerMenuAction,
  type ExplorerMoveTarget,
} from './ExplorerContextMenu';

interface SourceFolderNode {
  name: string;
  path: string;
  subfolders: SourceFolderNode[];
  books: BookSummary[];
  totalBooks: number;
}

export interface SourceItemRenderState {
  isMultiSelected: boolean;
  isDragging: boolean;
  onItemClick: (e: React.MouseEvent, openItem: () => void) => void;
  onItemContextMenu: (e: React.MouseEvent) => void;
}

interface SourceExplorerTreeProps {
  subjectName: string;
  sourceFolders: string[];
  books: BookSummary[];
  onCreateFolder: (subjectName: string, folderPath: string) => Promise<boolean>;
  onRenameFolder: (subjectName: string, oldPath: string, newPath: string) => Promise<boolean>;
  onDeleteFolder: (subjectName: string, folderPath: string) => Promise<boolean>;
  onMoveBooksToFolder: (slugs: string[], folderPath: string) => Promise<boolean>;
  onDeleteBooks: (slugs: string[]) => Promise<boolean>;
  onOpenBook: (book: BookSummary) => void;
  onEditBook: (book: BookSummary) => void;
  renderBookItem: (book: BookSummary, state: SourceItemRenderState) => React.ReactNode;
  headerRightActions: React.ReactNode;
  emptyPlaceholder: React.ReactNode;
  statusBanner?: React.ReactNode;
  /** Active / failed background jobs of this subject, shown inline under file names. */
  jobs?: JobRecord[];
  /** File names whose upload request is in flight (no backend job yet). */
  stagingNames?: string[];
  onCancelJob?: (jobId: string) => void;
  onDismissJob?: (jobId: string) => void;
}

type ContextMenuState =
  | { kind: 'book'; slug: string; x: number; y: number }
  | { kind: 'folder'; path: string; x: number; y: number }
  | null;

function getParentFolder(posixPath: string): string {
  const idx = posixPath.lastIndexOf('/');
  return idx >= 0 ? posixPath.slice(0, idx) : '';
}

function getBaseName(posixPath: string): string {
  const idx = posixPath.lastIndexOf('/');
  return idx >= 0 ? posixPath.slice(idx + 1) : posixPath;
}

function buildSourceTree(
  folders: string[],
  books: BookSummary[]
): SourceFolderNode {
  const root: SourceFolderNode = {
    name: '',
    path: '',
    subfolders: [],
    books: [],
    totalBooks: 0,
  };
  const map = new Map<string, SourceFolderNode>([['', root]]);

  const ensureFolder = (relPath: string): SourceFolderNode => {
    const clean = relPath.replace(/^\/+|\/+$/g, '');
    if (!clean) return root;
    const existing = map.get(clean);
    if (existing) return existing;
    const parent = ensureFolder(getParentFolder(clean));
    const node: SourceFolderNode = {
      name: getBaseName(clean),
      path: clean,
      subfolders: [],
      books: [],
      totalBooks: 0,
    };
    parent.subfolders.push(node);
    map.set(clean, node);
    return node;
  };

  for (const raw of folders) {
    if (raw && raw.trim()) {
      ensureFolder(raw.trim());
    }
  }

  for (const book of books) {
    const folderPath = (book.source_folder || '').trim();
    const target = ensureFolder(folderPath);
    target.books.push(book);
  }

  const sortAndCount = (node: SourceFolderNode): number => {
    node.subfolders.sort((a, b) => compareNaturalChinese(a.name, b.name));
    node.books.sort((a, b) =>
      compareNaturalChinese(
        a.title ||
          a.file_name.replace(
            /\.(pdf|pptx|md|markdown|docx|txt|ipynb|html?|tex|rst|csv|png|jpe?g|webp)$/i,
            ''
          ),
        b.title ||
          b.file_name.replace(
            /\.(pdf|pptx|md|markdown|docx|txt|ipynb|html?|tex|rst|csv|png|jpe?g|webp)$/i,
            ''
          )
      )
    );
    let count = node.books.length;
    for (const sub of node.subfolders) {
      count += sortAndCount(sub);
    }
    node.totalBooks = count;
    return count;
  };

  sortAndCount(root);
  return root;
}

function collectVisibleBookSlugs(
  node: SourceFolderNode,
  expanded: Record<string, boolean>,
  out: string[]
): void {
  for (const sub of node.subfolders) {
    if (expanded[sub.path]) {
      collectVisibleBookSlugs(sub, expanded, out);
    }
  }
  for (const b of node.books) {
    out.push(b.slug);
  }
}

function collectAllFolders(
  node: SourceFolderNode,
  depth: number,
  out: ExplorerMoveTarget[]
): void {
  for (const sub of node.subfolders) {
    out.push({ path: sub.path, label: sub.name, depth });
    collectAllFolders(sub, depth + 1, out);
  }
}

export const SourceExplorerTree: React.FC<SourceExplorerTreeProps> = ({
  subjectName,
  sourceFolders,
  books,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveBooksToFolder,
  onDeleteBooks,
  onOpenBook,
  onEditBook,
  renderBookItem,
  headerRightActions,
  emptyPlaceholder,
  statusBanner,
  jobs = [],
  stagingNames = [],
  onCancelJob,
  onDismissJob,
}) => {
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [focusedFolder, setFocusedFolder] = useState<string>('');
  const [inlineCreateParent, setInlineCreateParent] = useState<string | null>(null);
  const [inlineRename, setInlineRename] = useState<{
    path: string;
    initialName: string;
  } | null>(null);
  const [inputValue, setInputValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  // VS Code-style multi-select & batch drag-and-drop state
  const [selectedSlugs, setSelectedSlugs] = useState<string[]>([]);
  const [anchorSlug, setAnchorSlug] = useState<string | null>(null);
  const [draggingSlugs, setDraggingSlugs] = useState<string[]>([]);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);
  const [movePopoverOpen, setMovePopoverOpen] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);

  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const movePopoverRef = useRef<HTMLDivElement | null>(null);

  const tree = useMemo(
    () => buildSourceTree(sourceFolders, books),
    [sourceFolders, books]
  );

  const visibleBookSlugs = useMemo(() => {
    const out: string[] = [];
    collectVisibleBookSlugs(tree, expandedFolders, out);
    return out;
  }, [tree, expandedFolders]);

  const moveTargets = useMemo<ExplorerMoveTarget[]>(() => {
    const out: ExplorerMoveTarget[] = [{ path: '', label: '根目录', depth: 0 }];
    collectAllFolders(tree, 1, out);
    return out;
  }, [tree]);

  const selectedSet = useMemo(() => new Set(selectedSlugs), [selectedSlugs]);
  const draggingSet = useMemo(() => new Set(draggingSlugs), [draggingSlugs]);
  const isDraggingAny = draggingSlugs.length > 0;

  useEffect(() => {
    setInlineCreateParent(null);
    setInlineRename(null);
    setConfirmDeletePath(null);
    setFocusedFolder('');
    setInputValue('');
    setSelectedSlugs([]);
    setAnchorSlug(null);
    setMovePopoverOpen(false);
    setConfirmBatchDelete(false);
    setContextMenu(null);
  }, [subjectName]);

  // Keep selectedSlugs pruned to existing books
  useEffect(() => {
    const valid = new Set(books.map((b) => b.slug));
    setSelectedSlugs((prev) => {
      const next = prev.filter((s) => valid.has(s));
      return next.length === prev.length ? prev : next;
    });
  }, [books]);

  useEffect(() => {
    if (selectedSlugs.length <= 1) {
      setMovePopoverOpen(false);
      setConfirmBatchDelete(false);
    }
  }, [selectedSlugs.length]);

  useEffect(() => {
    if (!movePopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        movePopoverRef.current &&
        !movePopoverRef.current.contains(e.target as Node)
      ) {
        setMovePopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [movePopoverOpen]);

  useEffect(() => {
    if (inlineCreateParent !== null || inlineRename !== null) {
      window.requestAnimationFrame(() => {
        inlineInputRef.current?.focus();
        inlineInputRef.current?.select();
      });
    }
  }, [inlineCreateParent, inlineRename]);

  const anyExpanded = Object.values(expandedFolders).some(Boolean);

  const clearSelection = () => {
    setSelectedSlugs([]);
    setMovePopoverOpen(false);
    setConfirmBatchDelete(false);
  };

  const openCreate = (parentPath: string) => {
    setConfirmDeletePath(null);
    setInlineRename(null);
    setContextMenu(null);
    if (parentPath) {
      setExpandedFolders((prev) => ({ ...prev, [parentPath]: true }));
    }
    setFocusedFolder(parentPath);
    setInlineCreateParent(parentPath);
    setInputValue('');
  };

  const openRename = (path: string) => {
    setConfirmDeletePath(null);
    setInlineCreateParent(null);
    setContextMenu(null);
    const initialName = getBaseName(path);
    setInlineRename({ path, initialName });
    setInputValue(initialName);
  };

  const cancelInline = () => {
    setInlineCreateParent(null);
    setInlineRename(null);
    setInputValue('');
  };

  const commitCreate = async () => {
    if (inlineCreateParent === null || busy) return;
    const raw = inputValue.trim().replace(/^\/+|\/+$/g, '');
    if (!raw) {
      cancelInline();
      return;
    }
    const targetPath = inlineCreateParent ? `${inlineCreateParent}/${raw}` : raw;
    setBusy(true);
    try {
      const ok = await onCreateFolder(subjectName, targetPath);
      if (ok) {
        setExpandedFolders((prev) => ({ ...prev, [targetPath]: true }));
        setFocusedFolder(targetPath);
        cancelInline();
      }
    } finally {
      setBusy(false);
    }
  };

  const commitRename = async () => {
    if (!inlineRename || busy) return;
    const raw = inputValue.trim().replace(/^\/+|\/+$/g, '');
    if (!raw || raw === inlineRename.initialName) {
      cancelInline();
      return;
    }
    const parent = getParentFolder(inlineRename.path);
    const newPath = parent ? `${parent}/${raw}` : raw;
    setBusy(true);
    try {
      const ok = await onRenameFolder(subjectName, inlineRename.path, newPath);
      if (ok) {
        setExpandedFolders((prev) => {
          const next = { ...prev };
          if (next[inlineRename.path]) {
            next[newPath] = true;
            delete next[inlineRename.path];
          }
          return next;
        });
        if (focusedFolder === inlineRename.path) {
          setFocusedFolder(newPath);
        }
        cancelInline();
      }
    } finally {
      setBusy(false);
    }
  };

  const moveSlugsToFolder = async (slugs: string[], targetFolder: string) => {
    if (slugs.length === 0 || busy) return;
    const movable = slugs.filter((slug) => {
      const book = books.find((b) => b.slug === slug);
      return book && (book.source_folder || '') !== targetFolder;
    });
    if (movable.length === 0) return;

    setBusy(true);
    try {
      const ok = await onMoveBooksToFolder(movable, targetFolder);
      if (ok) {
        if (targetFolder) {
          setExpandedFolders((prev) => ({ ...prev, [targetFolder]: true }));
        }
        clearSelection();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDropToFolder = async (targetFolder: string) => {
    const slugs = draggingSlugs;
    setDraggingSlugs([]);
    setDropTargetFolder(null);
    await moveSlugsToFolder(slugs, targetFolder);
  };

  const handleBatchDelete = async (slugs: string[]) => {
    if (slugs.length === 0 || busy) return;
    setBusy(true);
    try {
      const ok = await onDeleteBooks(slugs);
      if (ok) {
        clearSelection();
      }
    } finally {
      setBusy(false);
      setConfirmBatchDelete(false);
    }
  };

  const handleItemClick = (
    book: BookSummary,
    e: React.MouseEvent,
    openItem: () => void
  ) => {
    setContextMenu(null);
    const ctrlOrMeta = e.metaKey || e.ctrlKey;
    const shift = e.shiftKey;

    if (ctrlOrMeta || shift) {
      e.preventDefault();
      e.stopPropagation();
      const next = applyExplorerClickSelection(
        selectedSlugs,
        anchorSlug,
        book.slug,
        visibleBookSlugs,
        { ctrlOrMeta, shift }
      );
      setSelectedSlugs(next.selected);
      setAnchorSlug(next.anchor);
      return;
    }

    // Plain click: set single selection anchor, clear multi-select, and open
    setSelectedSlugs([book.slug]);
    setAnchorSlug(book.slug);
    setFocusedFolder((book.source_folder || '').trim());
    openItem();
  };

  const handleItemContextMenu = (book: BookSummary, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedSet.has(book.slug)) {
      setSelectedSlugs([book.slug]);
      setAnchorSlug(book.slug);
    }
    setContextMenu({
      kind: 'book',
      slug: book.slug,
      x: e.clientX,
      y: e.clientY,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (inlineCreateParent !== null || inlineRename !== null) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (e.key === 'Escape') {
      if (contextMenu) {
        setContextMenu(null);
      } else if (selectedSlugs.length > 0) {
        clearSelection();
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      if (visibleBookSlugs.length > 0) {
        e.preventDefault();
        setSelectedSlugs(visibleBookSlugs);
        setAnchorSlug(visibleBookSlugs[0]);
      }
    }
  };

  const renderInlineCreateRow = (depth: number) => (
    <div
      style={{ paddingLeft: `${depth * 14 + 8}px` }}
      className="my-0.5 flex items-center gap-1.5 pr-1.5 py-0.5"
    >
      <Folder className="h-3.5 w-3.5 shrink-0 text-accent" />
      <input
        ref={inlineInputRef}
        type="text"
        disabled={busy}
        data-testid="source-new-folder-input"
        value={inputValue}
        onChange={(e) => setInputValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            cancelInline();
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void commitCreate();
          }
        }}
        onBlur={() => {
          if (!inputValue.trim()) {
            cancelInline();
          } else {
            void commitCreate();
          }
        }}
        placeholder="输入资料文件夹名，回车创建"
        className="min-w-0 flex-1 rounded border border-accent bg-panel px-1.5 py-0.5 text-[12px] text-ink placeholder:text-ink-3 focus:outline-none"
      />
    </div>
  );

  const { bookJobMap, pendingJobs } = useMemo(() => {
    const slugs = new Set(books.map((b) => b.slug));
    const map = new Map<string, JobRecord>();
    const pending: JobRecord[] = [];
    for (const job of jobs) {
      const slug = job.book_slug || job.target_slug;
      if (slug && slugs.has(slug)) {
        const prev = map.get(slug);
        if (!prev || (isJobActive(job) && !isJobActive(prev))) map.set(slug, job);
      } else {
        pending.push(job);
      }
    }
    pending.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    return { bookJobMap: map, pendingJobs: pending };
  }, [books, jobs]);
  const pendingNames = new Set(pendingJobs.map((j) => j.file_name));
  const visibleStaging = stagingNames.filter((n) => !pendingNames.has(n));
  const hasInlineJobs = pendingJobs.length > 0 || visibleStaging.length > 0;

  const renderDraggableBook = (book: BookSummary, depth: number) => {
    const attachedJob = bookJobMap.get(book.slug);
    const isMultiSelected = selectedSlugs.length > 1 && selectedSet.has(book.slug);
    const isDragging = draggingSet.has(book.slug);

    return (
      <div
        key={book.slug}
        draggable
        data-testid={`source-item-${book.slug}`}
        data-selected={isMultiSelected ? 'true' : 'false'}
        onDragStart={(e) => {
          const payload = resolveDragPayloadKeys(
            book.slug,
            selectedSlugs,
            visibleBookSlugs
          );
          setDraggingSlugs(payload);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', payload.join('\n'));
          if (payload.length > 1) {
            setExplorerDragBadge(e.dataTransfer, `移动 ${payload.length} 份资料`);
          }
        }}
        onDragEnd={() => {
          setDraggingSlugs([]);
          setDropTargetFolder(null);
        }}
        style={depth > 0 ? { paddingLeft: `${depth * 14}px` } : undefined}
        className={isDragging ? 'opacity-40' : undefined}
      >
        {renderBookItem(book, {
          isMultiSelected,
          isDragging,
          onItemClick: (e, openItem) => handleItemClick(book, e, openItem),
          onItemContextMenu: (e) => handleItemContextMenu(book, e),
        })}
        {attachedJob && (
          <BookJobProgress job={attachedJob} onCancel={onCancelJob} onDismiss={onDismissJob} />
        )}
      </div>
    );
  };

  const renderFolderNode = (folder: SourceFolderNode, depth: number) => {
    const isExpanded = Boolean(expandedFolders[folder.path]);
    const isFocused = focusedFolder === folder.path;
    const isDropTarget = dropTargetFolder === folder.path;
    const isRenaming = inlineRename?.path === folder.path;
    const isConfirming = confirmDeletePath === folder.path;

    return (
      <div key={`src-folder:${folder.path}`}>
        {isRenaming ? (
          <div
            style={{ paddingLeft: `${depth * 14 + 6}px` }}
            className="my-0.5 flex items-center gap-1.5 pr-1.5 py-0.5"
          >
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-accent" />
            <input
              ref={inlineInputRef}
              type="text"
              disabled={busy}
              data-testid="source-rename-folder-input"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelInline();
                } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void commitRename();
                }
              }}
              onBlur={() => void commitRename()}
              className="min-w-0 flex-1 rounded border border-accent bg-panel px-1.5 py-0.5 text-[12px] text-ink focus:outline-none"
            />
          </div>
        ) : (
          <div
            data-testid={`source-folder-${folder.path}`}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setFocusedFolder(folder.path);
              setContextMenu({
                kind: 'folder',
                path: folder.path,
                x: e.clientX,
                y: e.clientY,
              });
            }}
            onDragOver={(e) => {
              if (!isDraggingAny) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dropTargetFolder !== folder.path) {
                setDropTargetFolder(folder.path);
              }
            }}
            onDragLeave={() => {
              if (dropTargetFolder === folder.path) {
                setDropTargetFolder(null);
              }
            }}
            onDrop={(e) => {
              if (!isDraggingAny) return;
              e.preventDefault();
              void handleDropToFolder(folder.path);
            }}
            style={{ paddingLeft: `${depth * 14 + 4}px` }}
            className={`group flex items-center gap-1 rounded pr-1.5 py-[5px] transition ${
              isDropTarget
                ? 'bg-selected ring-1 ring-accent text-ink'
                : isFocused
                ? 'bg-muted/80 text-ink'
                : 'text-ink-2 hover:bg-muted hover:text-ink'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                setFocusedFolder(folder.path);
                setExpandedFolders((prev) => ({
                  ...prev,
                  [folder.path]: !prev[folder.path],
                }));
              }}
              aria-expanded={isExpanded}
              title={folder.path}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              )}
              {isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-ink-2" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              )}
              <span className="truncate text-[12.5px] font-medium">
                {folder.name}
              </span>
              {isDropTarget && draggingSlugs.length > 1 ? (
                <span className="ml-auto shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                  移入 {draggingSlugs.length} 项
                </span>
              ) : (
                folder.totalBooks > 0 &&
                !isConfirming && (
                  <span className="shrink-0 font-mono text-[10.5px] text-ink-3 group-hover:hidden">
                    {folder.totalBooks}
                  </span>
                )
              )}
            </button>

            {isConfirming ? (
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={busy}
                  data-testid="source-confirm-delete-folder"
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const ok = await onDeleteFolder(subjectName, folder.path);
                      if (ok && focusedFolder === folder.path) {
                        setFocusedFolder('');
                      }
                    } finally {
                      setConfirmDeletePath(null);
                      setBusy(false);
                    }
                  }}
                  title={
                    folder.totalBooks > 0
                      ? '删除文件夹并将其中资料安全移回上级目录'
                      : '确认删除空文件夹'
                  }
                  className="rounded bg-bad px-1.5 py-0.5 text-[10px] font-medium text-white hover:opacity-90"
                >
                  {folder.totalBooks > 0 ? '移出并删' : '确认'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeletePath(null)}
                  className="rounded bg-line px-1.5 py-0.5 text-[10px] text-ink-2 hover:text-ink"
                >
                  取消
                </button>
              </div>
            ) : (
              <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openCreate(folder.path);
                  }}
                  title="在此文件夹内新建子文件夹"
                  aria-label={`在 ${folder.name} 内新建子文件夹`}
                  className="rounded p-0.5 text-ink-3 transition hover:bg-panel hover:text-ink"
                >
                  <FolderPlus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openRename(folder.path);
                  }}
                  title="重命名文件夹"
                  aria-label={`重命名资料文件夹 ${folder.name}`}
                  className="rounded p-0.5 text-ink-3 transition hover:bg-panel hover:text-ink"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmDeletePath(folder.path);
                  }}
                  title="删除文件夹（资料自动移回上级）"
                  aria-label={`删除资料文件夹 ${folder.name}`}
                  className="rounded p-0.5 text-ink-3 transition hover:bg-bad-soft hover:text-bad"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        )}

        {isExpanded && (
          <div className="relative">
            <span
              aria-hidden="true"
              style={{ left: `${depth * 14 + 11}px` }}
              className="pointer-events-none absolute top-0 bottom-1 w-px bg-line"
            />
            {inlineCreateParent === folder.path && renderInlineCreateRow(depth + 1)}
            {folder.subfolders.map((sub) => renderFolderNode(sub, depth + 1))}
            {folder.books.map((book) => renderDraggableBook(book, depth + 1))}
            {folder.subfolders.length === 0 &&
              folder.books.length === 0 &&
              inlineCreateParent !== folder.path && (
                <div
                  style={{ paddingLeft: `${(depth + 1) * 14 + 12}px` }}
                  className="py-1 text-[11px] text-ink-3"
                >
                  空文件夹（可拖入资料）
                </div>
              )}
          </div>
        )}
      </div>
    );
  };

  // Build context menu model
  const renderContextMenu = () => {
    if (!contextMenu) return null;

    if (contextMenu.kind === 'folder') {
      const folderPath = contextMenu.path;
      const folderName = getBaseName(folderPath);
      const actions: ExplorerMenuAction[] = [
        {
          id: 'new-subfolder',
          label: '新建子文件夹',
          icon: <FolderPlus className="h-3.5 w-3.5" />,
          onSelect: () => openCreate(folderPath),
        },
        {
          id: 'rename-folder',
          label: '重命名文件夹',
          icon: <Pencil className="h-3.5 w-3.5" />,
          onSelect: () => openRename(folderPath),
        },
        {
          id: 'delete-folder',
          label: '删除文件夹',
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          dividerBefore: true,
          onSelect: () => setConfirmDeletePath(folderPath),
        },
      ];
      return (
        <ExplorerContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          headerLabel={`文件夹：${folderName}`}
          actions={actions}
          onClose={() => setContextMenu(null)}
        />
      );
    }

    const activeTargets =
      selectedSlugs.length > 1 && selectedSet.has(contextMenu.slug)
        ? selectedSlugs
        : [contextMenu.slug];
    const singleBook =
      activeTargets.length === 1
        ? books.find((b) => b.slug === activeTargets[0]) ?? null
        : null;

    const actions: ExplorerMenuAction[] = [];
    if (singleBook) {
      actions.push(
        {
          id: 'open-book',
          label: '打开原文',
          icon: <ExternalLink className="h-3.5 w-3.5" />,
          onSelect: () => onOpenBook(singleBook),
        },
        {
          id: 'edit-book',
          label: '编辑学科与模板',
          icon: <Pencil className="h-3.5 w-3.5" />,
          onSelect: () => onEditBook(singleBook),
        }
      );
    } else {
      actions.push({
        id: 'clear-selection',
        label: '取消多选',
        icon: <X className="h-3.5 w-3.5" />,
        onSelect: () => clearSelection(),
      });
    }

    actions.push({
      id: 'delete-books',
      label:
        activeTargets.length > 1
          ? `移除这 ${activeTargets.length} 份资料`
          : '移除资料缓存',
      icon: <Trash2 className="h-3.5 w-3.5" />,
      danger: true,
      dividerBefore: true,
      onSelect: () => {
        void handleBatchDelete(activeTargets);
      },
    });

    return (
      <ExplorerContextMenu
        x={contextMenu.x}
        y={contextMenu.y}
        headerLabel={
          singleBook ? singleBook.title : `已选 ${activeTargets.length} 份资料`
        }
        moveSubmenu={{
          label:
            activeTargets.length > 1
              ? `移动 ${activeTargets.length} 份资料到`
              : '移至文件夹',
          targets: moveTargets,
          onSelectTarget: (targetFolder) => {
            void moveSlugsToFolder(activeTargets, targetFolder);
          },
        }}
        actions={actions}
        onClose={() => setContextMenu(null)}
      />
    );
  };

  return (
    <div
      role="tabpanel"
      tabIndex={-1}
      aria-label={`${subjectName}导入资料列表`}
      onKeyDown={handleKeyDown}
      className="flex min-h-full flex-col select-none focus:outline-none"
    >
      {/* Explorer Header Row — also acts as root drop zone when dragging */}
      <div
        onDragOver={(e) => {
          if (!isDraggingAny) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDropTargetFolder('');
        }}
        onDragLeave={() => {
          if (dropTargetFolder === '') setDropTargetFolder(null);
        }}
        onDrop={(e) => {
          if (!isDraggingAny) return;
          e.preventDefault();
          void handleDropToFolder('');
        }}
        className={`mb-1.5 flex items-center justify-between gap-1.5 rounded px-2 py-0.5 transition ${
          dropTargetFolder === '' ? 'bg-selected ring-1 ring-accent' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => setFocusedFolder('')}
          title={
            dropTargetFolder === ''
              ? '松开以移回资料根目录'
              : focusedFolder
              ? `当前目录：/${focusedFolder}（点击返回根目录）`
              : `${subjectName} · 共 ${books.length} 份资料（支持 Shift / Cmd 多选拖拽）`
          }
          className="min-w-0 truncate whitespace-nowrap text-left text-[11px] font-medium tabular-nums text-ink-2 hover:text-ink"
        >
          {dropTargetFolder === ''
            ? draggingSlugs.length > 1
              ? `移回根目录（${draggingSlugs.length} 项）`
              : '移回根目录'
            : focusedFolder
            ? `/${focusedFolder}`
            : `${books.length} 份`}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="source-new-folder-btn"
            onClick={() => openCreate(focusedFolder)}
            title={
              focusedFolder
                ? `在「${focusedFolder}」内新建子文件夹`
                : '新建资料文件夹'
            }
            aria-label="新建资料文件夹"
            className="rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          {sourceFolders.length > 0 && anyExpanded && (
            <button
              type="button"
              data-testid="source-collapse-all-btn"
              onClick={() => {
                setExpandedFolders({});
                setFocusedFolder('');
              }}
              title="折叠全部资料文件夹"
              aria-label="折叠全部资料文件夹"
              className="rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
            >
              <ChevronsDownUp className="h-3.5 w-3.5" />
            </button>
          )}
          {headerRightActions}
        </div>
      </div>

      {/* Compact VS Code Multi-Select Bar (only when 2+ items selected) */}
      {selectedSlugs.length > 1 && (
        <div
          data-testid="source-multiselect-bar"
          className="relative mb-1.5 flex items-center justify-between gap-1 rounded border border-accent/35 bg-selected px-2 py-1 text-[11px]"
        >
          <span className="truncate font-medium text-accent tabular-nums">
            已选 {selectedSlugs.length} 项
          </span>

          <div className="flex shrink-0 items-center gap-1">
            {confirmBatchDelete ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  data-testid="source-batch-confirm-delete"
                  onClick={() => void handleBatchDelete(selectedSlugs)}
                  className="rounded bg-bad px-1.5 py-0.5 text-[10.5px] font-medium text-white hover:opacity-90"
                >
                  确认移除
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmBatchDelete(false)}
                  className="rounded bg-line px-1.5 py-0.5 text-[10.5px] text-ink-2 hover:text-ink"
                >
                  取消
                </button>
              </>
            ) : (
              <>
                <div ref={movePopoverRef} className="relative">
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="source-batch-move-btn"
                    onClick={() => setMovePopoverOpen((prev) => !prev)}
                    title="将所选资料批量移动到指定文件夹（也可直接拖拽）"
                    className="inline-flex items-center gap-1 rounded border border-line-strong bg-panel px-1.5 py-0.5 text-[11px] font-medium text-ink transition hover:border-accent hover:text-accent"
                  >
                    <FolderInput className="h-3 w-3" />
                    <span>移至</span>
                  </button>

                  {movePopoverOpen && (
                    <div
                      data-testid="source-batch-move-menu"
                      className="absolute right-0 top-full z-40 mt-1 min-w-[164px] max-w-[220px] max-h-[200px] overflow-y-auto rounded-md border border-line-strong bg-panel py-1 shadow-lg"
                    >
                      {moveTargets.map((target) => (
                        <button
                          key={`batch-move:${target.path}`}
                          type="button"
                          onClick={() => {
                            setMovePopoverOpen(false);
                            void moveSlugsToFolder(selectedSlugs, target.path);
                          }}
                          style={{
                            paddingLeft: `${(target.depth ?? 0) * 12 + 10}px`,
                          }}
                          className="flex w-full items-center gap-1.5 pr-2.5 py-1 text-left text-[11.5px] text-ink-2 transition hover:bg-selected hover:text-ink"
                        >
                          <Folder className="h-3 w-3 shrink-0 text-ink-3" />
                          <span className="truncate">{target.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={busy}
                  data-testid="source-batch-delete-btn"
                  onClick={() => setConfirmBatchDelete(true)}
                  title="移除所选资料缓存"
                  className="rounded p-1 text-ink-2 transition hover:bg-bad-soft hover:text-bad"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  title="取消多选 (Esc)"
                  aria-label="取消多选"
                  className="rounded p-0.5 text-ink-3 transition hover:bg-panel hover:text-ink"
                >
                  <X className="h-3 w-3" />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {statusBanner}

      {/* Root-level inline create */}
      {inlineCreateParent === '' && renderInlineCreateRow(0)}

      {/* Tree Content */}
      {/* New uploads appear immediately as rows, with progress under the name */}
      {hasInlineJobs && (
        <div role="list" data-testid="inline-jobs" className="mb-0.5 space-y-0.5">
          {visibleStaging.map((name) => (
            <StagingRow key={`staging:${name}`} name={name} />
          ))}
          {pendingJobs.map((job) => (
            <PendingJobRow key={job.job_id} job={job} onCancel={onCancelJob} onDismiss={onDismissJob} />
          ))}
        </div>
      )}

      {tree.subfolders.length === 0 &&
      tree.books.length === 0 &&
      inlineCreateParent === null ? (
        hasInlineJobs ? null : emptyPlaceholder
      ) : (
        <div role="list" className="space-y-0.5">
          {tree.subfolders.map((folder) => renderFolderNode(folder, 0))}
          {tree.books.map((book) => renderDraggableBook(book, 0))}
        </div>
      )}

      {/* Empty bottom area: click clears multi-select; drop moves back to root */}
      <div
        data-testid="source-root-dropzone"
        onClick={() => {
          if (selectedSlugs.length > 1) clearSelection();
          setFocusedFolder('');
        }}
        onDragOver={(e) => {
          if (!isDraggingAny) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dropTargetFolder !== '') setDropTargetFolder('');
        }}
        onDragLeave={() => {
          if (dropTargetFolder === '') setDropTargetFolder(null);
        }}
        onDrop={(e) => {
          if (!isDraggingAny) return;
          e.preventDefault();
          void handleDropToFolder('');
        }}
        className={`mt-1 min-h-[36px] flex-1 rounded transition ${
          dropTargetFolder === '' && isDraggingAny
            ? 'border border-dashed border-accent/60 bg-selected/50'
            : ''
        }`}
      />

      {renderContextMenu()}
    </div>
  );
};
