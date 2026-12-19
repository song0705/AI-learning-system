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
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-white/95 px-3.5 py-3 text-[#1E293B] shadow-lg backdrop-blur-md transition dark:bg-[#131C2E]/95 dark:text-slate-100 ${
            toast.type === 'success'
              ? 'border-[#BAE6FD] dark:border-sky-800/70'
              : toast.type === 'error'
              ? 'border-rose-200/90 dark:border-rose-800/70'
              : 'border-[#E2E8F0] dark:border-slate-700/80'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0284C7] dark:text-sky-400" />
          ) : toast.type === 'error' ? (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
          ) : (
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0284C7] dark:text-sky-400" />
          )}

          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold leading-snug text-[#0F172A] dark:text-slate-100">
              {toast.title}
            </div>
            {toast.description && (
              <div className="mt-0.5 text-[11px] leading-snug text-[#64748B] dark:text-slate-400">
                {toast.description}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="关闭通知"
            className="rounded p-0.5 text-[#94A3B8] transition hover:bg-slate-100 hover:text-[#475569] dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
