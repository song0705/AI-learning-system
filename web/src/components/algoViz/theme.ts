import type { CellState, PointerColor } from '../../utils/algoViz/types';

export function getCellToneClass(state: CellState | undefined): string {
  switch (state) {
    case 'read':
      return 'border-[#3B82F6] bg-[#EFF6FF] text-[#1D4ED8] ring-2 ring-[#3B82F6]/15 dark:border-blue-400 dark:bg-blue-950/55 dark:text-blue-200 dark:ring-blue-400/20';
    case 'write':
      return 'border-[#F97316] bg-[#FFF7ED] text-[#C2410C] ring-2 ring-[#F97316]/15 dark:border-orange-400 dark:bg-orange-950/55 dark:text-orange-200 dark:ring-orange-400/20';
    case 'compare':
      return 'border-[#8B5CF6] bg-[#F5F3FF] text-[#6D28D9] ring-2 ring-[#8B5CF6]/15 dark:border-violet-400 dark:bg-violet-950/55 dark:text-violet-200 dark:ring-violet-400/20';
    case 'swap':
      return 'border-[#EF4444] bg-[#FEF2F2] text-[#B91C1C] ring-2 ring-[#EF4444]/15 dark:border-rose-400 dark:bg-rose-950/55 dark:text-rose-200 dark:ring-rose-400/20';
    case 'done':
      return 'border-[#10B981] bg-[#ECFDF5] text-[#047857] dark:border-emerald-500/80 dark:bg-emerald-950/45 dark:text-emerald-200';
    case 'active':
      return 'border-[#B45309] bg-[#FFFBEB] text-[#92400E] ring-2 ring-[#F59E0B]/20 dark:border-amber-400 dark:bg-amber-950/55 dark:text-amber-200 dark:ring-amber-400/20';
    case 'rejected':
      return 'border-dashed border-[#EF4444] bg-[#FEF2F2] text-[#B91C1C] ring-2 ring-[#EF4444]/15 dark:border-rose-400 dark:bg-rose-950/55 dark:text-rose-200 dark:ring-rose-400/20';
    case 'empty':
      return 'border-dashed border-[#CBD5E1] bg-[#F1F5F9]/80 text-[#94A3B8] dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-500';
    case 'stale':
      return 'border-dashed border-[#CBD5E1] bg-[#F8FAFC] text-[#94A3B8] dark:border-slate-700 dark:bg-slate-900/50 dark:text-slate-500';
    case 'default':
    default:
      return 'border-[#CBD5E1] bg-white text-[#0F172A] dark:border-slate-700 dark:bg-[#162235] dark:text-slate-100';
  }
}

export function getPointerBadgeClass(color: PointerColor | undefined): string {
  switch (color) {
    case 'orange':
      return 'bg-[#FFF7ED] text-[#C2410C] border-[#FDBA74] dark:bg-orange-950/70 dark:text-orange-300 dark:border-orange-700/70';
    case 'emerald':
      return 'bg-[#ECFDF5] text-[#047857] border-[#6EE7B7] dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-700/70';
    case 'violet':
      return 'bg-[#F5F3FF] text-[#6D28D9] border-[#C4B5FD] dark:bg-violet-950/70 dark:text-violet-300 dark:border-violet-700/70';
    case 'rose':
      return 'bg-[#FEF2F2] text-[#B91C1C] border-[#FCA5A5] dark:bg-rose-950/70 dark:text-rose-300 dark:border-rose-700/70';
    case 'slate':
      return 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1] dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
    case 'blue':
    default:
      return 'bg-[#EFF6FF] text-[#1D4ED8] border-[#93C5FD] dark:bg-blue-950/70 dark:text-blue-300 dark:border-blue-700/70';
  }
}

export function getSvgNodePalette(
  state: CellState | undefined,
  isDark: boolean
): { fill: string; stroke: string; text: string; sub: string; dash?: string } {
  if (isDark) {
    switch (state) {
      case 'read':
        return { fill: '#172554', stroke: '#60A5FA', text: '#DBEAFE', sub: '#93C5FD' };
      case 'write':
        return { fill: '#431407', stroke: '#FB923C', text: '#FFEDD5', sub: '#FDBA74' };
      case 'compare':
        return { fill: '#2E1065', stroke: '#A78BFA', text: '#EDE9FE', sub: '#C4B5FD' };
      case 'swap':
        return { fill: '#450A0A', stroke: '#F87171', text: '#FEE2E2', sub: '#FCA5A5' };
      case 'done':
        return { fill: '#064E3B', stroke: '#34D399', text: '#D1FAE5', sub: '#6EE7B7' };
      case 'active':
        return { fill: '#451A03', stroke: '#F59E0B', text: '#FEF3C7', sub: '#FCD34D' };
      case 'rejected':
        return { fill: '#450A0A', stroke: '#F87171', text: '#FEE2E2', sub: '#FCA5A5', dash: '5 3' };
      case 'empty':
      case 'stale':
        return { fill: '#0F172A', stroke: '#475569', text: '#64748B', sub: '#475569', dash: '4 3' };
      default:
        return { fill: '#162235', stroke: '#475569', text: '#F1F5F9', sub: '#94A3B8' };
    }
  }
  switch (state) {
    case 'read':
      return { fill: '#EFF6FF', stroke: '#2563EB', text: '#1E3A8A', sub: '#2563EB' };
    case 'write':
      return { fill: '#ECFDF5', stroke: '#059669', text: '#065F46', sub: '#059669' };
    case 'compare':
      return { fill: '#F5F3FF', stroke: '#7C3AED', text: '#5B21B6', sub: '#7C3AED' };
    case 'swap':
      return { fill: '#FEF2F2', stroke: '#DC2626', text: '#991B1B', sub: '#DC2626' };
    case 'done':
      return { fill: '#ECFDF5', stroke: '#10B981', text: '#047857', sub: '#059669' };
    case 'active':
      return { fill: '#FFFBEB', stroke: '#B45309', text: '#78350F', sub: '#B45309' };
    case 'rejected':
      return { fill: '#FEF2F2', stroke: '#EF4444', text: '#B91C1C', sub: '#DC2626', dash: '5 3' };
    case 'empty':
    case 'stale':
      return { fill: '#F8FAFC', stroke: '#CBD5E1', text: '#64748B', sub: '#94A3B8', dash: '4 3' };
    default:
      return { fill: '#FFFFFF', stroke: '#94A3B8', text: '#0F172A', sub: '#64748B' };
  }
}

export function getSvgEdgeStyle(
  state: string | undefined,
  isDark: boolean
): { stroke: string; width: number; dash?: string } {
  switch (state) {
    case 'red':
      return { stroke: isDark ? '#F87171' : '#DC2626', width: 3 };
    case 'read':
      return { stroke: isDark ? '#60A5FA' : '#3B82F6', width: 2.5 };
    case 'write':
      return { stroke: isDark ? '#FB923C' : '#F97316', width: 2.8 };
    case 'done':
      return { stroke: isDark ? '#34D399' : '#10B981', width: 2.8 };
    case 'compare':
      return { stroke: isDark ? '#A78BFA' : '#8B5CF6', width: 2.5 };
    case 'swap':
      return { stroke: isDark ? '#F87171' : '#EF4444', width: 2.8 };
    case 'rejected':
      return { stroke: isDark ? '#F87171' : '#EF4444', width: 2.5, dash: '6 4' };
    case 'dashed':
    case 'stale':
      return { stroke: isDark ? '#475569' : '#CBD5E1', width: 1.5, dash: '5 4' };
    default:
      return { stroke: isDark ? '#475569' : '#94A3B8', width: 1.75 };
  }
}
