import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import type { SubjectDirectory } from '../types';

interface SubjectSwitcherProps {
  subjects: SubjectDirectory[];
  activeSubjectName: string | null;
  isCreatingSubject: boolean;
  onSelectSubject: (subjectName: string) => void;
  onOpenNewSubject: () => void;
}

function getSubjectItemCount(subject: SubjectDirectory): number {
  return subject.books.length + subject.standalone_notes.length;
}

export function SubjectSwitcher({
  subjects,
  activeSubjectName,
  isCreatingSubject,
  onSelectSubject,
  onOpenNewSubject,
}: SubjectSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const activeSubject = useMemo(
    () => subjects.find((s) => s.name === activeSubjectName) ?? null,
    [subjects, activeSubjectName]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return subjects;
    return subjects.filter((s) => s.name.toLowerCase().includes(q));
  }, [subjects, query]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const activeIndex = filtered.findIndex((s) => s.name === activeSubjectName);
    setHighlightIdx(activeIndex >= 0 ? activeIndex : 0);
    const raf = window.requestAnimationFrame(() => {
      searchRef.current?.focus();
    });
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    setHighlightIdx((idx) => {
      if (filtered.length === 0) return 0;
      return Math.min(idx, filtered.length - 1);
    });
  }, [filtered.length]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const item = listRef.current.querySelector<HTMLElement>(`[data-idx="${highlightIdx}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightIdx]);

  const activeCount = activeSubject ? getSubjectItemCount(activeSubject) : 0;

  const handleSelect = (name: string) => {
    setOpen(false);
    setQuery('');
    onSelectSubject(name);
  };

  if (subjects.length === 0) {
    return (
      <button
        type="button"
        disabled={isCreatingSubject}
        onClick={onOpenNewSubject}
        data-testid="subject-switcher-empty-new"
        className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-line-strong bg-panel px-3 py-2 text-xs font-medium text-ink-2 transition hover:border-accent hover:bg-selected hover:text-accent"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>新建学科目录</span>
      </button>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
          }
        }}
        data-testid="subject-switcher-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="切换学科目录"
        title={activeSubjectName ? `当前学科：${activeSubjectName}` : '选择学科目录'}
        className={`flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left transition ${
          open
            ? 'bg-muted text-ink'
            : 'text-ink hover:bg-muted'
        }`}
      >
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="truncate text-[13px] font-semibold">
            {activeSubjectName || '选择学科'}
          </span>
          {activeSubject && (
            <span className="shrink-0 text-[11.5px] font-normal tabular-nums text-ink-3">
              {activeCount}
            </span>
          )}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          data-testid="subject-switcher-menu"
          className="absolute inset-x-0 top-full z-40 mt-1.5 overflow-hidden rounded-md border border-line bg-panel shadow-pop"
        >
          <div className="border-b border-line p-2">
            <label className="flex items-center gap-2 rounded border border-line bg-paper px-2.5 py-1.5 text-ink-3 focus-within:border-accent focus-within:bg-panel">
              <Search className="h-3.5 w-3.5 shrink-0" />
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setHighlightIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setHighlightIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setHighlightIdx((i) =>
                      filtered.length ? (i - 1 + filtered.length) % filtered.length : 0
                    );
                  } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    const picked = filtered[highlightIdx];
                    if (picked) handleSelect(picked.name);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setOpen(false);
                  }
                }}
                placeholder="搜索学科目录…"
                aria-label="搜索学科目录"
                className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder:text-ink-3 outline-none"
              />
            </label>
          </div>

          <div
            ref={listRef}
            role="listbox"
            aria-label="学科列表"
            className="max-h-60 overflow-y-auto p-1.5"
          >
            {filtered.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-xs text-ink-3">
                没有匹配的学科
              </div>
            ) : (
              filtered.map((subject, idx) => {
                const isActive = subject.name === activeSubjectName;
                const isHighlighted = idx === highlightIdx;
                const count = getSubjectItemCount(subject);
                const noteCount =
                  subject.books.reduce((sum, b) => sum + (b.notes_completed || 0), 0) +
                  subject.standalone_notes.length;
                return (
                  <button
                    key={subject.name}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-idx={idx}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onClick={() => handleSelect(subject.name)}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition ${
                      isActive
                        ? 'bg-selected text-accent'
                        : isHighlighted
                        ? 'bg-muted text-ink'
                        : 'text-ink-2 hover:bg-paper'
                    }`}
                  >
                    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                      {isActive && <Check className="h-3.5 w-3.5 text-accent" />}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                      {subject.name}
                    </span>
                    <span
                      title={`${count} 份资料 · ${noteCount} 篇笔记`}
                      className="shrink-0 text-[10.5px] tabular-nums text-ink-3"
                    >
                      {count} 份
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="border-t border-line bg-paper p-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setQuery('');
                onOpenNewSubject();
              }}
              data-testid="subject-switcher-new-btn"
              className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs font-medium text-accent transition hover:bg-selected"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>新建学科目录</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
