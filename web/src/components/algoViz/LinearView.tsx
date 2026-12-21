import React from 'react';
import type { LinearStructure } from '../../utils/algoViz/types';
import { getCellToneClass } from './theme';

interface LinearViewProps {
  structure: LinearStructure;
  showSub: boolean;
}

export const LinearView: React.FC<LinearViewProps> = ({ structure, showSub }) => {
  const isLinked = structure.kind === 'linked';
  const kindTag: Record<LinearStructure['kind'], string> = {
    stack: 'STACK',
    queue: 'QUEUE',
    pq: 'PQ',
    linked: 'LIST',
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="rounded bg-panel px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-ink-2">
          {kindTag[structure.kind]}
        </span>
        <span className="font-mono text-[12.5px] font-semibold text-ink">
          {structure.label}
        </span>
        {structure.description && (
          <span className="text-[11.5px] text-ink-3">
            {structure.description}
          </span>
        )}
      </div>

      <div className="overflow-x-auto pb-1">
        {structure.items.length === 0 ? (
          <div className="inline-flex h-10 items-center rounded border border-dashed border-line-strong bg-transparent px-3 text-xs text-ink-3">
            （空）
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5">
            {structure.items.map((item, idx) => {
              const val = item.value === null || item.value === undefined ? '·' : String(item.value);
              const hasSub =
                showSub && item.sub !== undefined && item.sub !== null && item.sub !== '';
              return (
                <React.Fragment key={idx}>
                  <div
                    className={`flex min-h-[40px] min-w-[48px] flex-col items-center justify-center rounded border px-2.5 py-1 transition-all duration-150 ${getCellToneClass(
                      item.state
                    )}`}
                  >
                    <span className="font-mono text-[12.5px] font-semibold leading-none">{val}</span>
                    {hasSub && (
                      <span className="mt-1 font-mono text-[10px] leading-none opacity-75">
                        {item.sub}
                      </span>
                    )}
                  </div>
                  {isLinked && idx < structure.items.length - 1 && (
                    <span className="font-mono text-xs text-ink-3">→</span>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
