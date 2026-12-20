import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, Folder, FolderInput } from 'lucide-react';

export interface ExplorerMenuAction {
  id: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
}

export interface ExplorerMoveTarget {
  path: string; // "" for root
  label: string;
  depth?: number;
  disabled?: boolean;
}

interface ExplorerContextMenuProps {
  x: number;
  y: number;
  headerLabel?: string;
  moveSubmenu?: {
    label: string;
    targets: ExplorerMoveTarget[];
    onSelectTarget: (targetPath: string) => void;
  };
  actions: ExplorerMenuAction[];
  onClose: () => void;
}

export const ExplorerContextMenu: React.FC<ExplorerContextMenuProps> = ({
  x,
  y,
  headerLabel,
  moveSubmenu,
  actions,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [moveOpen, setMoveOpen] = useState(false);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const left = Math.min(
      Math.max(pad, x),
      Math.max(pad, window.innerWidth - rect.width - pad)
    );
    const top = Math.min(
      Math.max(pad, y),
      Math.max(pad, window.innerHeight - rect.height - pad)
    );
    setPos({ left, top });
  }, [x, y, moveOpen]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      role="menu"
      data-testid="explorer-context-menu"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="fixed z-50 min-w-[176px] max-w-[240px] rounded-md border border-line-strong bg-panel py-1 shadow-lg select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      {headerLabel && (
        <div className="border-b border-line px-2.5 py-1 text-[10.5px] font-medium text-ink-3 truncate">
          {headerLabel}
        </div>
      )}

      {moveSubmenu && moveSubmenu.targets.length > 0 && (
        <div className="border-b border-line pb-1 mb-1">
          <button
            type="button"
            role="menuitem"
            aria-expanded={moveOpen}
            onClick={() => setMoveOpen((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[12px] text-ink transition hover:bg-muted"
          >
            <span className="flex items-center gap-2 truncate">
              <FolderInput className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              <span className="truncate">{moveSubmenu.label}</span>
            </span>
            <ChevronRight
              className={`h-3 w-3 shrink-0 text-ink-3 transition-transform ${
                moveOpen ? 'rotate-90' : ''
              }`}
            />
          </button>

          {moveOpen && (
            <div className="max-h-[180px] overflow-y-auto border-t border-line/60 bg-paper/70 py-0.5">
              {moveSubmenu.targets.map((target) => (
                <button
                  key={`move-target:${target.path}`}
                  type="button"
                  role="menuitem"
                  disabled={target.disabled}
                  onClick={() => {
                    onClose();
                    moveSubmenu.onSelectTarget(target.path);
                  }}
                  style={{
                    paddingLeft: `${(target.depth ?? 0) * 12 + 18}px`,
                  }}
                  className="flex w-full items-center gap-1.5 pr-2.5 py-1 text-left text-[11.5px] text-ink-2 transition hover:bg-selected hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Folder className="h-3 w-3 shrink-0 text-ink-3" />
                  <span className="truncate">{target.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {actions.map((action) => (
        <React.Fragment key={action.id}>
          {action.dividerBefore && <div className="my-1 border-t border-line" />}
          <button
            type="button"
            role="menuitem"
            disabled={action.disabled}
            onClick={() => {
              onClose();
              action.onSelect();
            }}
            className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12px] transition disabled:cursor-not-allowed disabled:opacity-45 ${
              action.danger
                ? 'text-bad hover:bg-bad-soft'
                : 'text-ink hover:bg-muted'
            }`}
          >
            {action.icon && (
              <span className="shrink-0 text-current opacity-80">{action.icon}</span>
            )}
            <span className="truncate">{action.label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};
