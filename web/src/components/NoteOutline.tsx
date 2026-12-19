import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ListTree, Search } from 'lucide-react';

interface Heading {
  title: string;
  level: number;
  offset?: number;
  element?: HTMLElement;
}

// Measure wrapped lines at the actual editor width without changing the draft or undo history.
function jumpInEditor(editor: HTMLTextAreaElement, offset: number) {
  const mirror = document.createElement('div');
  const css = getComputedStyle(editor);
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', top: '0', left: '0',
    width: editor.clientWidth + 'px', boxSizing: 'border-box', padding: css.padding,
    font: css.font, lineHeight: css.lineHeight, letterSpacing: css.letterSpacing,
    whiteSpace: css.whiteSpace, overflowWrap: css.overflowWrap, tabSize: css.tabSize,
  });
  mirror.textContent = editor.value.slice(0, offset);
  const marker = document.createElement('span');
  marker.textContent = '#';
  mirror.append(marker);
  document.body.append(mirror);
  const top = marker.offsetTop;
  mirror.remove();
  editor.focus({ preventScroll: true });
  editor.setSelectionRange(offset, offset);
  editor.scrollTop = Math.max(0, top - 32);
}

export function NoteOutline({ preview, editor, markdown }: {
  preview: RefObject<HTMLDivElement>;
  editor: RefObject<HTMLTextAreaElement>;
  markdown: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      // Release detached DOM nodes and avoid showing the previous position on reopen.
      setHeadings(prev => prev.length ? [] : prev);
      return;
    }
    const area = editor.current;
    if (area) {
      let stale = false;
      void import('../utils/noteOutline').then(({ editorHeadings }) => {
        if (stale) return;
        const items = editorHeadings(area.value);
        setHeadings(items);
        setActive(Math.max(0, items.filter(item => item.offset <= area.selectionStart).length - 1));
      });
      return () => { stale = true; };
    }
    const pane = preview.current;
    if (!pane) return;
    let nodes: HTMLElement[] = [];
    const track = () => {
      const edge = pane.getBoundingClientRect().top + 36;
      let i = 0;
      while (i + 1 < nodes.length && nodes[i + 1].getBoundingClientRect().top <= edge) i++;
      if (pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1) {
        i = nodes.length - 1;
      }
      setActive(i);
    };
    const read = () => {
      const prose = pane.querySelector('.obsidian-prose');
      nodes = Array.from(prose?.querySelectorAll<HTMLElement>(':scope > :is(h1,h2,h3,h4,h5,h6)') ?? []);
      setHeadings(nodes.map(element => ({
        element, level: Number(element.tagName.slice(1)),
        title: element.innerText.trim() || '无标题',
      })));
      track();
    };
    read();
    // Markdown and math render lazily, including after a note is refreshed.
    const observer = new MutationObserver(read);
    observer.observe(pane, { childList: true, subtree: true, characterData: true });
    pane.addEventListener('scroll', track, { passive: true });
    return () => {
      observer.disconnect();
      pane.removeEventListener('scroll', track);
    };
  }, [open, markdown, preview, editor]);

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    if (query && list) list.scrollTop = 0;
    else root.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [active, headings, open, query]);

  function jump(item: Heading) {
    setOpen(false);
    const pane = preview.current;
    if (item.element && pane) {
      const target = item.element;
      pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 18;
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        target.animate([{ backgroundColor: 'rgba(14,165,233,.23)' }, { backgroundColor: 'transparent' }], 1200);
      }
      toggle.current?.focus({ preventScroll: true });
    } else if (editor.current && item.offset != null) {
      jumpInEditor(editor.current, item.offset);
    }
  }

  const matches = headings.map((item, index) => ({ item, index }))
    .filter(({ item }) => item.title.toLowerCase().includes(query.trim().toLowerCase()));
  const base = headings.reduce((min, h) => Math.min(min, h.level), 6);
  return (
    <div ref={root}>
      <button ref={toggle} type="button" aria-expanded={open} aria-label="笔记大纲" title="笔记大纲"
        onClick={() => { setQuery(''); setOpen(!open); }}
        className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/60 aria-expanded:bg-sky-100 aria-expanded:text-sky-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:aria-expanded:bg-sky-950 dark:aria-expanded:text-sky-300">
        <ListTree className="h-4 w-4" />大纲
      </button>
      {open && (
        <nav aria-label="笔记大纲" className="absolute right-3 top-full z-40 mt-1.5 w-80 max-w-[calc(100%-1.5rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-[#11192B]">
          <div className="flex items-center gap-2 border-b border-slate-100 px-3 py-2.5 text-xs text-slate-400 dark:border-slate-700">
            <Search className="h-4 w-4" />
            <input autoFocus aria-label="搜索标题" placeholder="搜索标题" value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length) jump(matches[0].item);
              }}
              className="min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none dark:text-slate-100" />
            <span>{matches.length} 项</span>
          </div>
          <div ref={listRef} className="max-h-[min(60vh,30rem)] overflow-y-auto overscroll-contain p-1.5">
            {!matches.length && <p className="p-4 text-center text-xs text-slate-500">{headings.length ? '没有匹配的标题' : '当前笔记暂无标题'}</p>}
            {matches.map(({ item, index }) => (
              <button key={index} type="button" aria-current={index === active ? 'location' : undefined}
                title={item.title} onClick={() => jump(item)}
                style={{ paddingLeft: 10 + (item.level - base) * 14 }}
                className={`block w-full truncate rounded-md py-1.5 pr-2 text-left text-[13px] text-slate-600 hover:bg-slate-100 aria-[current]:bg-sky-50 aria-[current]:text-sky-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:aria-[current]:bg-sky-950 dark:aria-[current]:text-sky-300 ${item.level <= 2 ? 'font-semibold' : ''}`}>
                {item.title}
              </button>
            ))}
          </div>
        </nav>
      )}
    </div>
  );
}
