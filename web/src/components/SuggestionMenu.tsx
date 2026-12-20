import { useEffect, useRef, useState } from 'react';
import { ChevronUp } from 'lucide-react';

interface SuggestionMenuProps {
  prompts: string[];
  disabled?: boolean;
  onSelect: (prompt: string) => void;
}

export function SuggestionMenu({ prompts, disabled, onSelect }: SuggestionMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (prompts.length === 0) return null;

  return (
    <div ref={rootRef} className="shrink-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        data-testid="suggestion-menu-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        title="常用提问建议"
        className={`inline-flex h-7 items-center gap-1 whitespace-nowrap rounded px-2 text-[12px] font-medium transition disabled:opacity-45 ${
          open
            ? 'bg-muted text-ink'
            : 'text-ink-2 hover:bg-muted hover:text-ink'
        }`}
      >
        <span>建议</span>
        <ChevronUp className={`h-3 w-3 shrink-0 text-ink-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="常用提问建议"
          data-testid="suggestion-menu-popover"
          className="absolute bottom-full left-0 z-30 mb-2 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-md border border-line-strong bg-panel p-1 shadow-pop"
        >
          <div className="px-2.5 py-1 text-[11px] font-medium text-ink-3">
            常用建议
          </div>
          <div className="space-y-0.5">
            {prompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onSelect(prompt);
                }}
                className="block w-full rounded px-2.5 py-1.5 text-left text-[12.5px] leading-snug text-ink-2 transition hover:bg-muted hover:text-ink"
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
