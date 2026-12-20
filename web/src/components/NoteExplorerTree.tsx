import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ExternalLink,
  FilePlus,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Map as MapIcon,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BookSummary,
  ChapterNoteStatus,
  StandaloneNoteItem,
  SubjectDirectory,
} from '../types';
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

export type ExplorerNoteEntry =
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

interface FolderTreeNode {
  name: string;
  path: string;
  subfolders: FolderTreeNode[];
  entries: ExplorerNoteEntry[];
  totalNotes: number;
}

interface InlineCreateState {
  kind: 'folder' | 'note';
  parentPath: string; // "" for root
}

interface InlineRenameState {
  kind: 'folder' | 'note';
  path: string;
  initialName: string;
}

type NoteContextMenuState =
  | { kind: 'note'; path: string; x: number; y: number }
  | { kind: 'folder'; path: string; x: number; y: number }
  | null;

interface NoteExplorerTreeProps {
  subject: SubjectDirectory;
  entries: ExplorerNoteEntry[];
  isSubjectMocSelected: boolean;
  activeBookSlug: string | null;
  activeChapterId: string | null;
  activeNoteFilename: string | null;
  activeStandaloneFilename: string | null;
  onSelectSubjectMoc: () => void;
  onSelectStandaloneNote: (subjectName: string, note: StandaloneNoteItem) => void;
  onSelectChapter: (slug: string, chapterId: string, openAs?: 'note' | 'source') => void;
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
  onSwitchToSources: () => void;
}

function getParentFolder(posixPath: string): string {
  const idx = posixPath.lastIndexOf('/');
  return idx >= 0 ? posixPath.slice(0, idx) : '';
}

function getBaseName(posixPath: string): string {
  const idx = posixPath.lastIndexOf('/');
  return idx >= 0 ? posixPath.slice(idx + 1) : posixPath;
}

function buildExplorerTree(
  folders: string[],
  entries: ExplorerNoteEntry[]
): FolderTreeNode {
  const root: FolderTreeNode = {
    name: '',
    path: '',
    subfolders: [],
    entries: [],
    totalNotes: 0,
  };
  const folderMap = new Map<string, FolderTreeNode>([['', root]]);

  const ensureFolder = (relPath: string): FolderTreeNode => {
    const clean = relPath.replace(/^\/+|\/+$/g, '');
    if (!clean) return root;
    const existing = folderMap.get(clean);
    if (existing) return existing;
    const parentPath = getParentFolder(clean);
    const parent = ensureFolder(parentPath);
    const node: FolderTreeNode = {
      name: getBaseName(clean),
      path: clean,
      subfolders: [],
      entries: [],
      totalNotes: 0,
    };
    parent.subfolders.push(node);
    folderMap.set(clean, node);
    return node;
  };

  for (const rawFolder of folders) {
    if (rawFolder && rawFolder.trim()) {
      ensureFolder(rawFolder.trim());
    }
  }

  for (const entry of entries) {
    if (entry.kind === 'standalone') {
      const folderPath = entry.note.folder ?? getParentFolder(entry.note.filename);
      const target = ensureFolder(folderPath);
      target.entries.push(entry);
    } else {
      root.entries.push(entry);
    }
  }

  const sortAndCount = (node: FolderTreeNode): number => {
    node.subfolders.sort((a, b) => compareNaturalChinese(a.name, b.name));
    node.entries.sort((a, b) => compareNaturalChinese(a.displayTitle, b.displayTitle));
    let count = node.entries.length;
    for (const sub of node.subfolders) {
      count += sortAndCount(sub);
    }
    node.totalNotes = count;
    return count;
  };

  sortAndCount(root);
  return root;
}

function collectVisibleStandalonePaths(
  node: FolderTreeNode,
  expanded: Record<string, boolean>,
  out: string[]
): void {
  for (const sub of node.subfolders) {
    if (expanded[sub.path]) {
      collectVisibleStandalonePaths(sub, expanded, out);
    }
  }
  for (const entry of node.entries) {
    if (entry.kind === 'standalone') {
      out.push(entry.note.filename);
    }
  }
}

function collectAllNoteFolders(
  node: FolderTreeNode,
  depth: number,
  out: ExplorerMoveTarget[]
): void {
  for (const sub of node.subfolders) {
    out.push({ path: sub.path, label: sub.name, depth });
    collectAllNoteFolders(sub, depth + 1, out);
  }
}

export const NoteExplorerTree: React.FC<NoteExplorerTreeProps> = ({
  subject,
  entries,
  isSubjectMocSelected,
  activeBookSlug,
  activeChapterId,
  activeNoteFilename,
  activeStandaloneFilename,
  onSelectSubjectMoc,
  onSelectStandaloneNote,
  onSelectChapter,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onCreateNote,
  onMoveNote,
  onMoveNotesToFolder,
  onDeleteNote,
  onDeleteNotes,
  onSwitchToSources,
}) => {
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [focusedFolder, setFocusedFolder] = useState<string>('');
  const [inlineCreate, setInlineCreate] = useState<InlineCreateState | null>(null);
  const [inlineRename, setInlineRename] = useState<InlineRenameState | null>(null);
  const [inputValue, setInputValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: 'folder' | 'note';
    path: string;
    noteCount?: number;
  } | null>(null);

  // VS Code-style multi-select & batch drag-and-drop state for standalone notes
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [draggingPaths, setDraggingPaths] = useState<string[]>([]);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);
  const [movePopoverOpen, setMovePopoverOpen] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [contextMenu, setContextMenu] = useState<NoteContextMenuState>(null);

  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const movePopoverRef = useRef<HTMLDivElement | null>(null);

  const folders = subject.folders ?? [];
  const tree = useMemo(() => buildExplorerTree(folders, entries), [folders, entries]);

  const standaloneByPath = useMemo(() => {
    const map = new Map<string, StandaloneNoteItem>();
    for (const entry of entries) {
      if (entry.kind === 'standalone') {
        map.set(entry.note.filename, entry.note);
      }
    }
    return map;
  }, [entries]);

  const visibleStandalonePaths = useMemo(() => {
    const out: string[] = [];
    collectVisibleStandalonePaths(tree, expandedFolders, out);
    return out;
  }, [tree, expandedFolders]);

  const moveTargets = useMemo<ExplorerMoveTarget[]>(() => {
    const out: ExplorerMoveTarget[] = [{ path: '', label: '根目录', depth: 0 }];
    collectAllNoteFolders(tree, 1, out);
    return out;
  }, [tree]);

  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const draggingSet = useMemo(() => new Set(draggingPaths), [draggingPaths]);
  const isDraggingAny = draggingPaths.length > 0;
  const anyDraggingInSubfolder = useMemo(
    () => draggingPaths.some((p) => p.includes('/')),
    [draggingPaths]
  );

  // Reset inline states when switching subjects
  useEffect(() => {
    setInlineCreate(null);
    setInlineRename(null);
    setConfirmDelete(null);
    setFocusedFolder('');
    setInputValue('');
    setSelectedPaths([]);
    setAnchorPath(null);
    setMovePopoverOpen(false);
    setConfirmBatchDelete(false);
    setContextMenu(null);
  }, [subject.name]);

  // Prune selection when entries change
  useEffect(() => {
    setSelectedPaths((prev) => {
      const next = prev.filter((p) => standaloneByPath.has(p));
      return next.length === prev.length ? prev : next;
    });
  }, [standaloneByPath]);

  useEffect(() => {
    if (selectedPaths.length <= 1) {
      setMovePopoverOpen(false);
      setConfirmBatchDelete(false);
    }
  }, [selectedPaths.length]);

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

  // Auto-expand ancestor folders of the active standalone note
  useEffect(() => {
    if (!activeStandaloneFilename || !activeStandaloneFilename.includes('/')) return;
    const parts = activeStandaloneFilename.split('/').slice(0, -1);
    setExpandedFolders((prev) => {
      let changed = false;
      const next = { ...prev };
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        if (!next[acc]) {
          next[acc] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeStandaloneFilename]);

  useEffect(() => {
    if (inlineCreate || inlineRename) {
      window.requestAnimationFrame(() => {
        inlineInputRef.current?.focus();
        inlineInputRef.current?.select();
      });
    }
  }, [inlineCreate, inlineRename]);

  const anyFolderExpanded = Object.values(expandedFolders).some(Boolean);

  const clearSelection = () => {
    setSelectedPaths([]);
    setMovePopoverOpen(false);
    setConfirmBatchDelete(false);
  };

  const openCreateInput = (kind: 'folder' | 'note', parentPath: string) => {
    setConfirmDelete(null);
    setInlineRename(null);
    setContextMenu(null);
    if (parentPath) {
      setExpandedFolders((prev) => ({ ...prev, [parentPath]: true }));
    }
    setFocusedFolder(parentPath);
    setInlineCreate({ kind, parentPath });
    setInputValue('');
  };

  const openRenameInput = (kind: 'folder' | 'note', path: string) => {
    setConfirmDelete(null);
    setInlineCreate(null);
    setContextMenu(null);
    const base = getBaseName(path);
    const initialName = kind === 'note' ? base.replace(/\.md$/i, '') : base;
    setInlineRename({ kind, path, initialName });
    setInputValue(initialName);
  };

  const cancelInline = () => {
    setInlineCreate(null);
    setInlineRename(null);
    setInputValue('');
  };

  const commitInlineCreate = async () => {
    if (!inlineCreate || busy) return;
    const raw = inputValue.trim().replace(/^\/+|\/+$/g, '');
    if (!raw) {
      cancelInline();
      return;
    }
    const targetPath = inlineCreate.parentPath ? `${inlineCreate.parentPath}/${raw}` : raw;
    setBusy(true);
    try {
      const ok =
        inlineCreate.kind === 'folder'
          ? await onCreateFolder(subject.name, targetPath)
          : await onCreateNote(subject.name, targetPath);
      if (ok) {
        if (inlineCreate.kind === 'folder') {
          setExpandedFolders((prev) => ({ ...prev, [targetPath]: true }));
          setFocusedFolder(targetPath);
        }
        cancelInline();
      }
    } finally {
      setBusy(false);
    }
  };

  const commitInlineRename = async () => {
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
      const ok =
        inlineRename.kind === 'folder'
          ? await onRenameFolder(subject.name, inlineRename.path, newPath)
          : await onMoveNote(
              subject.name,
              inlineRename.path,
              newPath.endsWith('.md') ? newPath : `${newPath}.md`
            );
      if (ok) {
        if (inlineRename.kind === 'folder') {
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
        }
        cancelInline();
      }
    } finally {
      setBusy(false);
    }
  };

  const movePathsToFolder = async (paths: string[], targetFolder: string) => {
    if (paths.length === 0 || busy) return;
    const movable = paths.filter((p) => getParentFolder(p) !== targetFolder);
    if (movable.length === 0) return;

    setBusy(true);
    try {
      const ok = await onMoveNotesToFolder(subject.name, movable, targetFolder);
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
    const paths = draggingPaths;
    setDraggingPaths([]);
    setDropTargetFolder(null);
    await movePathsToFolder(paths, targetFolder);
  };

  const handleBatchDelete = async (paths: string[]) => {
    if (paths.length === 0 || busy) return;
    setBusy(true);
    try {
      const ok = await onDeleteNotes(subject.name, paths);
      if (ok) {
        clearSelection();
      }
    } finally {
      setBusy(false);
      setConfirmBatchDelete(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (inlineCreate || inlineRename) return;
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
      } else if (selectedPaths.length > 0) {
        clearSelection();
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      if (visibleStandalonePaths.length > 0) {
        e.preventDefault();
        setSelectedPaths(visibleStandalonePaths);
        setAnchorPath(visibleStandalonePaths[0]);
      }
    }
  };

  const renderInlineCreateRow = (depth: number) => {
    if (!inlineCreate) return null;
    const isFolder = inlineCreate.kind === 'folder';
    return (
      <div
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
        className="my-0.5 flex items-center gap-1.5 pr-1.5 py-0.5"
      >
        {isFolder ? (
          <Folder className="h-3.5 w-3.5 shrink-0 text-accent" />
        ) : (
          <FileText className="h-3.5 w-3.5 shrink-0 text-accent" />
        )}
        <input
          ref={inlineInputRef}
          type="text"
          disabled={busy}
          data-testid={isFolder ? 'explorer-new-folder-input' : 'explorer-new-note-input'}
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              cancelInline();
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void commitInlineCreate();
            }
          }}
          onBlur={() => {
            if (!inputValue.trim()) {
              cancelInline();
            } else {
              void commitInlineCreate();
            }
          }}
          placeholder={isFolder ? '输入文件夹名，回车创建' : '输入笔记名，回车创建'}
          className="min-w-0 flex-1 rounded border border-accent bg-panel px-1.5 py-0.5 text-[12px] text-ink placeholder:text-ink-3 focus:outline-none"
        />
      </div>
    );
  };

  const renderNoteEntry = (entry: ExplorerNoteEntry, depth: number) => {
    const isStandalone = entry.kind === 'standalone';
    const notePath = isStandalone ? entry.note.filename : '';
    const isRenaming =
      isStandalone &&
      inlineRename?.kind === 'note' &&
      inlineRename.path === notePath;
    const isConfirming =
      isStandalone &&
      confirmDelete?.kind === 'note' &&
      confirmDelete.path === notePath;

    const isActiveNote =
      entry.kind === 'book_chapter'
        ? entry.book.slug === activeBookSlug &&
          activeChapterId === entry.chapter.chapter_id &&
          activeNoteFilename !== '00-总览-MOC.md'
        : !activeBookSlug && activeStandaloneFilename === entry.note.filename;

    const isMultiSelected =
      isStandalone && selectedPaths.length > 1 && selectedSet.has(notePath);
    const isDragging = isStandalone && draggingSet.has(notePath);

    if (isRenaming) {
      return (
        <div
          key={entry.key}
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className="my-0.5 flex items-center gap-1.5 pr-1.5 py-0.5"
        >
          <FileText className="h-3.5 w-3.5 shrink-0 text-accent" />
          <input
            ref={inlineInputRef}
            type="text"
            disabled={busy}
            data-testid="explorer-rename-input"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                cancelInline();
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void commitInlineRename();
              }
            }}
            onBlur={() => void commitInlineRename()}
            className="min-w-0 flex-1 rounded border border-accent bg-panel px-1.5 py-0.5 text-[12px] text-ink focus:outline-none"
          />
        </div>
      );
    }

    return (
      <div
        key={entry.key}
        role="listitem"
        draggable={isStandalone}
        data-testid={isStandalone ? `note-item-${notePath}` : undefined}
        data-selected={isMultiSelected ? 'true' : 'false'}
        onContextMenu={(e) => {
          if (!isStandalone) return;
          e.preventDefault();
          e.stopPropagation();
          if (!selectedSet.has(notePath)) {
            setSelectedPaths([notePath]);
            setAnchorPath(notePath);
          }
          setContextMenu({
            kind: 'note',
            path: notePath,
            x: e.clientX,
            y: e.clientY,
          });
        }}
        onDragStart={(e) => {
          if (!isStandalone) return;
          const payload = resolveDragPayloadKeys(
            notePath,
            selectedPaths,
            visibleStandalonePaths
          );
          setDraggingPaths(payload);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', payload.join('\n'));
          if (payload.length > 1) {
            setExplorerDragBadge(e.dataTransfer, `移动 ${payload.length} 篇笔记`);
          }
        }}
        onDragEnd={() => {
          setDraggingPaths([]);
          setDropTargetFolder(null);
        }}
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
        className={`group relative flex items-center gap-1.5 rounded pr-1.5 py-[5px] transition-colors duration-75 ${
          isMultiSelected
            ? 'bg-accent/[0.11] ring-1 ring-inset ring-accent/45 text-ink'
            : isActiveNote
            ? 'bg-selected font-semibold text-ink'
            : 'font-normal text-ink-2 hover:bg-muted hover:text-ink'
        } ${isDragging ? 'opacity-40' : ''}`}
      >
        {isActiveNote && !isMultiSelected && (
          <span className="absolute inset-y-1 left-0 w-[2px] bg-accent" />
        )}
        <button
          type="button"
          onClick={(e) => {
            setContextMenu(null);
            if (isStandalone) {
              const ctrlOrMeta = e.metaKey || e.ctrlKey;
              const shift = e.shiftKey;
              if (ctrlOrMeta || shift) {
                e.preventDefault();
                e.stopPropagation();
                const next = applyExplorerClickSelection(
                  selectedPaths,
                  anchorPath,
                  notePath,
                  visibleStandalonePaths,
                  { ctrlOrMeta, shift }
                );
                setSelectedPaths(next.selected);
                setAnchorPath(next.anchor);
                return;
              }
              setSelectedPaths([notePath]);
              setAnchorPath(notePath);
              setFocusedFolder(
                entry.note.folder ?? getParentFolder(entry.note.filename)
              );
              onSelectStandaloneNote(subject.name, entry.note);
            } else {
              clearSelection();
              setFocusedFolder('');
              onSelectChapter(entry.book.slug, entry.chapter.chapter_id, 'note');
            }
          }}
          title={
            isStandalone
              ? `${entry.tooltip}（支持 Cmd/Shift 多选与拖拽）`
              : entry.tooltip
          }
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <FileText
            className={`h-3.5 w-3.5 shrink-0 ${
              isActiveNote || isMultiSelected ? 'text-accent' : 'text-ink-3'
            }`}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] leading-snug">
              {entry.displayTitle}
            </div>
            {entry.kind === 'book_chapter' && entry.bookSubtitle && (
              <div className="truncate text-[10.5px] font-normal text-ink-3">
                {entry.bookSubtitle}
              </div>
            )}
          </div>
        </button>

        {isStandalone &&
          (isConfirming ? (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={busy}
                data-testid="explorer-confirm-delete"
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onDeleteNote(subject.name, notePath);
                  } finally {
                    setConfirmDelete(null);
                    setBusy(false);
                  }
                }}
                className="rounded bg-bad px-1.5 py-0.5 text-[10px] font-medium text-white hover:opacity-90"
              >
                确认
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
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
                  openRenameInput('note', notePath);
                }}
                title="重命名笔记"
                aria-label={`重命名 ${entry.displayTitle}`}
                className="rounded p-0.5 text-ink-3 transition hover:bg-panel hover:text-ink"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDelete({ kind: 'note', path: notePath });
                }}
                title="删除笔记"
                aria-label={`删除 ${entry.displayTitle}`}
                className="rounded p-0.5 text-ink-3 transition hover:bg-bad-soft hover:text-bad"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          ))}
      </div>
    );
  };

  const renderFolderNode = (folder: FolderTreeNode, depth: number) => {
    const isExpanded = Boolean(expandedFolders[folder.path]);
    const isFocused = focusedFolder === folder.path;
    const isDropTarget = dropTargetFolder === folder.path;
    const isRenaming =
      inlineRename?.kind === 'folder' && inlineRename.path === folder.path;
    const isConfirming =
      confirmDelete?.kind === 'folder' && confirmDelete.path === folder.path;

    return (
      <div key={`folder:${folder.path}`}>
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
              data-testid="explorer-rename-input"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelInline();
                } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void commitInlineRename();
                }
              }}
              onBlur={() => void commitInlineRename()}
              className="min-w-0 flex-1 rounded border border-accent bg-panel px-1.5 py-0.5 text-[12px] text-ink focus:outline-none"
            />
          </div>
        ) : (
          <div
            data-testid={`explorer-folder-${folder.path}`}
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
              {isDropTarget && draggingPaths.length > 1 ? (
                <span className="ml-auto shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                  移入 {draggingPaths.length} 项
                </span>
              ) : (
                folder.totalNotes > 0 &&
                !isConfirming && (
                  <span className="shrink-0 font-mono text-[10.5px] text-ink-3 group-hover:hidden">
                    {folder.totalNotes}
                  </span>
                )
              )}
            </button>

            {isConfirming ? (
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={busy}
                  data-testid="explorer-confirm-delete"
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const ok = await onDeleteFolder(
                        subject.name,
                        folder.path,
                        folder.totalNotes > 0 || folder.subfolders.length > 0
                      );
                      if (ok && focusedFolder === folder.path) {
                        setFocusedFolder('');
                      }
                    } finally {
                      setConfirmDelete(null);
                      setBusy(false);
                    }
                  }}
                  className="rounded bg-bad px-1.5 py-0.5 text-[10px] font-medium text-white hover:opacity-90"
                >
                  {folder.totalNotes > 0 ? `删(${folder.totalNotes})` : '确认'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(null)}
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
                    openCreateInput('note', folder.path);
                  }}
                  title="在此文件夹内新建笔记"
                  aria-label={`在 ${folder.name} 内新建笔记`}
                  className="rounded p-0.5 text-ink-3 transition hover:bg-panel hover:text-ink"
                >
                  <FilePlus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openCreateInput('folder', folder.path);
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
                    openRenameInput('folder', folder.path);
                  }}
                  title="重命名文件夹"
                  aria-label={`重命名文件夹 ${folder.name}`}
                  className="rounded p-0.5 text-ink-3 transition hover:bg-panel hover:text-ink"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmDelete({
                      kind: 'folder',
                      path: folder.path,
                      noteCount: folder.totalNotes,
                    });
                  }}
                  title="删除文件夹"
                  aria-label={`删除文件夹 ${folder.name}`}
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
            {inlineCreate?.parentPath === folder.path &&
              renderInlineCreateRow(depth + 1)}
            {folder.subfolders.map((sub) => renderFolderNode(sub, depth + 1))}
            {folder.entries.map((entry) => renderNoteEntry(entry, depth + 1))}
            {folder.subfolders.length === 0 &&
              folder.entries.length === 0 &&
              inlineCreate?.parentPath !== folder.path && (
                <div
                  style={{ paddingLeft: `${(depth + 1) * 14 + 12}px` }}
                  className="py-1 text-[11px] text-ink-3"
                >
                  空文件夹（可拖入笔记或新建）
                </div>
              )}
          </div>
        )}
      </div>
    );
  };

  const renderContextMenu = () => {
    if (!contextMenu) return null;

    if (contextMenu.kind === 'folder') {
      const folderPath = contextMenu.path;
      const folderName = getBaseName(folderPath);
      const actions: ExplorerMenuAction[] = [
        {
          id: 'new-note-in-folder',
          label: '新建笔记',
          icon: <FilePlus className="h-3.5 w-3.5" />,
          onSelect: () => openCreateInput('note', folderPath),
        },
        {
          id: 'new-subfolder',
          label: '新建子文件夹',
          icon: <FolderPlus className="h-3.5 w-3.5" />,
          onSelect: () => openCreateInput('folder', folderPath),
        },
        {
          id: 'rename-folder',
          label: '重命名文件夹',
          icon: <Pencil className="h-3.5 w-3.5" />,
          onSelect: () => openRenameInput('folder', folderPath),
        },
        {
          id: 'delete-folder',
          label: '删除文件夹',
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          dividerBefore: true,
          onSelect: () => setConfirmDelete({ kind: 'folder', path: folderPath }),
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
      selectedPaths.length > 1 && selectedSet.has(contextMenu.path)
        ? selectedPaths
        : [contextMenu.path];
    const singleNote =
      activeTargets.length === 1
        ? standaloneByPath.get(activeTargets[0]) ?? null
        : null;

    const actions: ExplorerMenuAction[] = [];
    if (singleNote) {
      actions.push(
        {
          id: 'open-note',
          label: '打开笔记',
          icon: <ExternalLink className="h-3.5 w-3.5" />,
          onSelect: () => onSelectStandaloneNote(subject.name, singleNote),
        },
        {
          id: 'rename-note',
          label: '重命名笔记',
          icon: <Pencil className="h-3.5 w-3.5" />,
          onSelect: () => openRenameInput('note', singleNote.filename),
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
      id: 'delete-notes',
      label:
        activeTargets.length > 1
          ? `删除这 ${activeTargets.length} 篇笔记`
          : '删除笔记',
      icon: <Trash2 className="h-3.5 w-3.5" />,
      danger: true,
      dividerBefore: true,
      onSelect: () => {
        if (activeTargets.length === 1) {
          setConfirmDelete({ kind: 'note', path: activeTargets[0] });
        } else {
          void handleBatchDelete(activeTargets);
        }
      },
    });

    return (
      <ExplorerContextMenu
        x={contextMenu.x}
        y={contextMenu.y}
        headerLabel={
          singleNote
            ? getBaseName(singleNote.filename).replace(/\.md$/i, '')
            : `已选 ${activeTargets.length} 篇笔记`
        }
        moveSubmenu={{
          label:
            activeTargets.length > 1
              ? `移动 ${activeTargets.length} 篇笔记到`
              : '移至文件夹',
          targets: moveTargets,
          onSelectTarget: (targetFolder) => {
            void movePathsToFolder(activeTargets, targetFolder);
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
      aria-label={`${subject.name}笔记目录`}
      onKeyDown={handleKeyDown}
      className="flex min-h-full flex-col select-none focus:outline-none"
    >
      {/* VS Code-style Explorer Action Bar */}
      <div className="mb-1.5 flex items-center justify-between gap-1 px-2">
        <span
          className="truncate text-[11px] font-medium text-ink-3"
          title={
            focusedFolder
              ? `当前定位目录：${subject.name}/${focusedFolder}`
              : `根目录：${subject.name}（支持 Shift / Cmd 多选拖拽）`
          }
        >
          {focusedFolder ? `/${focusedFolder}` : '目录'}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="explorer-new-note-btn"
            onClick={() => openCreateInput('note', focusedFolder)}
            title={
              focusedFolder
                ? `在「${focusedFolder}」中新建笔记`
                : '在根目录新建笔记'
            }
            aria-label="新建笔记"
            className="rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
          >
            <FilePlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="explorer-new-folder-btn"
            onClick={() => openCreateInput('folder', focusedFolder)}
            title={
              focusedFolder
                ? `在「${focusedFolder}」中新建子文件夹`
                : '新建文件夹'
            }
            aria-label="新建文件夹"
            className="rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          {folders.length > 0 && anyFolderExpanded && (
            <button
              type="button"
              data-testid="explorer-collapse-all-btn"
              onClick={() => {
                setExpandedFolders({});
                setFocusedFolder('');
              }}
              title="折叠全部文件夹"
              aria-label="折叠全部文件夹"
              className="rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
            >
              <ChevronsDownUp className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Compact VS Code Multi-Select Bar (only when 2+ standalone notes selected) */}
      {selectedPaths.length > 1 && (
        <div
          data-testid="note-multiselect-bar"
          className="relative mb-1.5 flex items-center justify-between gap-1 rounded border border-accent/35 bg-selected px-2 py-1 text-[11px]"
        >
          <span className="truncate font-medium text-accent tabular-nums">
            已选 {selectedPaths.length} 项
          </span>

          <div className="flex shrink-0 items-center gap-1">
            {confirmBatchDelete ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  data-testid="note-batch-confirm-delete"
                  onClick={() => void handleBatchDelete(selectedPaths)}
                  className="rounded bg-bad px-1.5 py-0.5 text-[10.5px] font-medium text-white hover:opacity-90"
                >
                  确认删除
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
                    data-testid="note-batch-move-btn"
                    onClick={() => setMovePopoverOpen((prev) => !prev)}
                    title="将所选笔记批量移动到指定文件夹（也可直接拖拽）"
                    className="inline-flex items-center gap-1 rounded border border-line-strong bg-panel px-1.5 py-0.5 text-[11px] font-medium text-ink transition hover:border-accent hover:text-accent"
                  >
                    <FolderInput className="h-3 w-3" />
                    <span>移至</span>
                  </button>

                  {movePopoverOpen && (
                    <div
                      data-testid="note-batch-move-menu"
                      className="absolute right-0 top-full z-40 mt-1 min-w-[164px] max-w-[220px] max-h-[200px] overflow-y-auto rounded-md border border-line-strong bg-panel py-1 shadow-lg"
                    >
                      {moveTargets.map((target) => (
                        <button
                          key={`note-batch-move:${target.path}`}
                          type="button"
                          onClick={() => {
                            setMovePopoverOpen(false);
                            void movePathsToFolder(selectedPaths, target.path);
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
                  data-testid="note-batch-delete-btn"
                  onClick={() => setConfirmBatchDelete(true)}
                  title="批量删除所选笔记"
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

      {/* Pinned Top Item: 学科总览 (MOC) — also acts as root drop zone */}
      <button
        type="button"
        onClick={() => {
          clearSelection();
          setFocusedFolder('');
          onSelectSubjectMoc();
        }}
        onDragOver={(e) => {
          if (!isDraggingAny || !anyDraggingInSubfolder) return;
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
        title={
          isDraggingAny && anyDraggingInSubfolder
            ? '松开以移回根目录'
            : `查看 ${subject.moc_filename}`
        }
        className={`relative mb-1 flex w-full items-center gap-2 rounded px-2 py-[5px] text-left transition ${
          dropTargetFolder === ''
            ? 'bg-selected ring-1 ring-accent'
            : isSubjectMocSelected
            ? 'bg-selected font-semibold text-ink'
            : 'font-medium text-ink-2 hover:bg-muted hover:text-ink'
        }`}
      >
        {isSubjectMocSelected && (
          <span className="absolute inset-y-1 left-0 w-[2px] bg-accent" />
        )}
        <MapIcon
          className={`h-3.5 w-3.5 shrink-0 ${
            isSubjectMocSelected ? 'text-accent' : 'text-ink-3'
          }`}
        />
        <span className="truncate text-[12px]">
          {dropTargetFolder === ''
            ? draggingPaths.length > 1
              ? `移回根目录（${draggingPaths.length} 项）`
              : '移回学科根目录'
            : '学科总览 (MOC)'}
        </span>
      </button>

      {/* Root-level inline create */}
      {inlineCreate?.parentPath === '' && renderInlineCreateRow(0)}

      {/* Tree Content */}
      {tree.subfolders.length === 0 && tree.entries.length === 0 && !inlineCreate ? (
        <div className="px-2 py-2.5 text-[11.5px] leading-relaxed text-ink-3">
          暂无笔记，可点击右上角新建文件夹或笔记，或切换
          <button
            type="button"
            onClick={onSwitchToSources}
            className="font-medium text-accent underline-offset-2 transition hover:underline"
          >
            「资料」
          </button>
          导入课件生成
        </div>
      ) : (
        <div className="space-y-0.5" role="list" aria-label={`${subject.name}文件树`}>
          {tree.subfolders.map((folder) => renderFolderNode(folder, 0))}
          {tree.entries.map((entry) => renderNoteEntry(entry, 0))}
        </div>
      )}

      {/* Empty bottom area: click clears multi-select; drop moves back to root */}
      <div
        data-testid="note-root-dropzone"
        onClick={() => {
          if (selectedPaths.length > 1) clearSelection();
          setFocusedFolder('');
        }}
        onDragOver={(e) => {
          if (!isDraggingAny || !anyDraggingInSubfolder) return;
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
