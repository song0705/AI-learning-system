import React from 'react';
import type { MatrixStructure } from '../../utils/algoViz/types';
import { getCellToneClass } from './theme';

interface MatrixViewProps {
  structure: MatrixStructure;
  showSub: boolean;
}

export const MatrixView: React.FC<MatrixViewProps> = ({ structure, showSub }) => {
  const hasRowHeaders = Boolean(structure.rowHeaders && structure.rowHeaders.length > 0);
  const hasColHeaders = Boolean(structure.colHeaders && structure.colHeaders.length > 0);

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
        <table className="not-prose border-separate border-spacing-1 text-center font-mono">
          {hasColHeaders && (
            <thead>
              <tr>
                {hasRowHeaders && <th className="w-8" />}
                {structure.colHeaders!.map((col, cIdx) => (
                  <th
                    key={cIdx}
                    className={`px-2 py-0.5 text-[11px] font-semibold ${
                      structure.highlightCol === cIdx
                        ? 'text-[#0284C7] dark:text-sky-400'
                        : 'text-[#64748B] dark:text-slate-400'
                    }`}
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {structure.rows.map((row, rIdx) => (
              <tr key={rIdx}>
                {hasRowHeaders && (
                  <th
                    className={`pr-1.5 text-right text-[11px] font-semibold ${
                      structure.highlightRow === rIdx
                        ? 'text-[#0284C7] dark:text-sky-400'
                        : 'text-[#64748B] dark:text-slate-400'
                    }`}
                  >
                    {structure.rowHeaders?.[rIdx] ?? rIdx}
                  </th>
                )}
                {row.map((cell, cIdx) => {
                  const isEmpty =
                    cell.state === 'empty' || cell.value === null || cell.value === undefined;
                  const val = isEmpty ? '·' : String(cell.value);
                  const hasSub =
                    showSub && cell.sub !== undefined && cell.sub !== null && cell.sub !== '' && !isEmpty;

                  return (
                    <td key={cIdx} className="p-0">
                      <div
                        className={`flex min-h-[38px] min-w-[40px] flex-col items-center justify-center rounded-lg border px-2 py-1 transition-all duration-150 ${getCellToneClass(
                          cell.state
                        )}`}
                      >
                        <span className="text-[12.5px] font-bold leading-none">{val}</span>
                        {hasSub && (
                          <span className="mt-0.5 text-[9.5px] leading-none opacity-70">
                            {cell.sub}
                          </span>
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
