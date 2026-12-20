import React from 'react';
import type { ArrayStructure } from '../../utils/algoViz/types';
import { getCellToneClass, getPointerBadgeClass } from './theme';

interface ArrayViewProps {
  structure: ArrayStructure;
  showSub: boolean;
}

export const ArrayView: React.FC<ArrayViewProps> = ({ structure, showSub }) => {
  const indexStart = structure.indexStart ?? 0;
  const hasHeaders = Boolean(structure.headers && structure.headers.length > 0);
  const showIndexRow =
    structure.showIndexRow !== undefined ? structure.showIndexRow : !hasHeaders;
  const pointers = structure.pointers ?? [];
  const hasTopPointers = pointers.some((p) => (p.position ?? 'top') === 'top');
  const hasBottomPointers = pointers.some((p) => p.position === 'bottom');
  const isWideBucket = hasHeaders && structure.cells.length <= 9;
  const isDense = !isWideBucket && structure.cells.length >= 10;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-mono text-[12.5px] font-bold text-[#0F172A] dark:text-slate-100">
          {structure.label}
        </span>
        {structure.description && (
          <span className="text-[11.5px] text-[#64748B] dark:text-slate-400">
            {structure.description}
          </span>
        )}
      </div>

      <div className="overflow-x-auto pb-1">
        <div className={`inline-flex items-stretch ${isDense ? 'gap-1' : 'gap-1.5'}`}>
          {structure.cells.map((cell, idx) => {
            const topPtrs = pointers.filter(
              (p) => p.index === idx && (p.position ?? 'top') === 'top'
            );
            const bottomPtrs = pointers.filter(
              (p) => p.index === idx && p.position === 'bottom'
            );
            const isEmpty = cell.state === 'empty' || cell.value === null || cell.value === undefined;
            const displayVal = isEmpty ? '·' : String(cell.value);
            const hasSub =
              showSub &&
              cell.sub !== undefined &&
              cell.sub !== null &&
              cell.sub !== '' &&
              !isEmpty;

            return (
              <div
                key={idx}
                className={`flex flex-col items-center ${
                  isWideBucket ? 'min-w-[56px]' : isDense ? 'min-w-[36px]' : 'min-w-[42px]'
                }`}
              >
                {/* Top pointer row (reserved height if any top pointers exist so cells stay vertically aligned) */}
                {hasTopPointers && (
                  <div className="mb-1 flex min-h-[20px] items-end justify-center gap-0.5">
                    {topPtrs.map((p, pIdx) => (
                      <span
                        key={`${p.label}-${pIdx}`}
                        className={`inline-flex items-center rounded border px-1.5 py-0 text-[10px] font-mono font-semibold leading-4 ${getPointerBadgeClass(
                          p.color
                        )}`}
                      >
                        {p.label}
                      </span>
                    ))}
                  </div>
                )}

                {/* Index row (0..N-1) */}
                {showIndexRow && (
                  <div className="mb-0.5 text-[10px] font-mono leading-tight tabular-nums text-[#94A3B8] dark:text-slate-500">
                    {indexStart + idx}
                  </div>
                )}

                {/* Optional bucket / key label header row (e.g. -, a, b, c, d, e, f) */}
                {hasHeaders && (
                  <div className="mb-1 text-[11.5px] font-mono font-semibold leading-tight text-[#334155] dark:text-slate-300">
                    {structure.headers?.[idx] ?? ''}
                  </div>
                )}

                {/* Main Cell Box */}
                <div
                  className={`relative flex w-full flex-col items-center justify-center rounded-lg border px-1.5 transition-all duration-150 ${
                    isWideBucket ? 'h-[48px]' : 'h-[46px]'
                  } ${getCellToneClass(cell.state)}`}
                >
                  {cell.badge && (
                    <span className="absolute right-0.5 top-0.5 rounded bg-[#0284C7]/12 px-1 text-[9px] font-mono font-bold leading-3 text-[#0369A1] dark:bg-sky-400/20 dark:text-sky-300">
                      {cell.badge}
                    </span>
                  )}
                  <span
                    className={`font-mono font-bold leading-none ${
                      displayVal.length > 3 ? 'text-[11.5px]' : 'text-[14.5px]'
                    }`}
                  >
                    {displayVal}
                  </span>
                  {hasSub && (
                    <span className="mt-1 font-mono text-[10px] font-medium leading-none tabular-nums opacity-65">
                      {cell.sub}
                    </span>
                  )}
                </div>

                {/* Bottom pointer row */}
                {hasBottomPointers && (
                  <div className="mt-1 flex min-h-[20px] items-start justify-center gap-0.5">
                    {bottomPtrs.map((p, pIdx) => (
                      <span
                        key={`${p.label}-${pIdx}`}
                        className={`inline-flex items-center rounded border px-1.5 py-0 text-[10px] font-mono font-semibold leading-4 ${getPointerBadgeClass(
                          p.color
                        )}`}
                      >
                        {p.label}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
