import React from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import type { ToastItem } from '../types';

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastStack: React.FC<ToastStackProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed top-14 left-1/2 z-50 flex w-80 max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`pointer-events-auto flex items-start gap-2.5 rounded-md border bg-panel/95 px-3.5 py-3 text-ink shadow-pop backdrop-blur-md transition   ${
            toast.type === 'success'
              ? 'border-line-strong'
              : toast.type === 'error'
              ? 'border-line/90'
              : 'border-line'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
          ) : toast.type === 'error' ? (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-bad" />
          ) : (
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
          )}

          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold leading-snug text-ink">
              {toast.title}
            </div>
            {toast.description && (
              <div className="mt-0.5 text-[11px] leading-snug text-ink-2">
                {toast.description}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="关闭通知"
            className="rounded p-0.5 text-ink-3 transition hover:bg-muted hover:text-ink-2"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
