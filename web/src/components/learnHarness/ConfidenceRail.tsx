import React, { type CSSProperties } from 'react';
import {
  CONFIDENCE_COLORS,
  CONFIDENCE_STOPS,
  nearestConfidenceStop,
} from '../../utils/learnHarness';

const TICK_STOPS = [30, 50, 70, 90] as const;

export function buildConfidenceRailStyle(value: number, isDark: boolean): CSSProperties {
  const stop = nearestConfidenceStop(value);
  const idx = CONFIDENCE_STOPS.indexOf(stop as (typeof CONFIDENCE_STOPS)[number]);
  const color = CONFIDENCE_COLORS[idx >= 0 ? idx : 2];
  const tickColor = isDark ? 'rgba(226, 232, 240, 0.28)' : 'rgba(15, 23, 42, 0.24)';

  return {
    backgroundColor: isDark ? '#0F172A' : '#FFFFFF',
    backgroundImage: [
      `linear-gradient(90deg, ${color} 0%, ${color} ${stop}%, transparent ${stop}%, transparent 100%)`,
      ...TICK_STOPS.map(() => `linear-gradient(90deg, ${tickColor}, ${tickColor})`),
    ].join(', '),
    backgroundSize: ['100% 100%', ...TICK_STOPS.map(() => '1px 100%')].join(', '),
    backgroundPosition: ['0 0', ...TICK_STOPS.map((p) => `${p}% 0`)].join(', '),
    backgroundRepeat: 'no-repeat',
  };
}

export const ConfidenceControl: React.FC<{
  label?: string;
  value: number;
  disabled?: boolean;
  isDark: boolean;
  onChange: (value: number) => void;
}> = ({ label = '信心度', value, disabled = false, isDark, onChange }) => {
  const stop = nearestConfidenceStop(value);
  const idx = CONFIDENCE_STOPS.indexOf(stop as (typeof CONFIDENCE_STOPS)[number]);
  const thumbColor = CONFIDENCE_COLORS[idx >= 0 ? idx : 2];

  return (
    <div className="flex items-center gap-3">
      <span
        className={`shrink-0 text-[11px] font-semibold tracking-wide ${
          disabled
            ? 'text-ink-3/60'
            : 'text-ink-2'
        }`}
      >
        {label}
      </span>

      <div
        data-testid="confidence-track"
        className={`relative h-4 min-w-0 flex-1 ${disabled ? 'opacity-40' : ''}`}
      >
        <div
          aria-hidden
          data-testid="confidence-rail"
          className="pointer-events-none absolute left-2 right-2 top-1/2 h-1.5 -translate-y-1/2 rounded-full border border-line"
          style={buildConfidenceRailStyle(stop, isDark)}
        />
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={stop}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={`${stop}%`}
          data-testid="confidence-slider"
          onChange={(e) => onChange(nearestConfidenceStop(Number(e.target.value)))}
          style={{ color: thumbColor }}
          className="absolute inset-0 h-4 w-full cursor-pointer appearance-none bg-transparent outline-none disabled:cursor-not-allowed [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-current [&::-moz-range-track]:h-4 [&::-moz-range-track]:bg-transparent [&::-webkit-slider-runnable-track]:h-4 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-current [&::-webkit-slider-thumb]:shadow-sm"
        />
      </div>

      <span
        data-testid="confidence-value"
        className={`w-[4ch] shrink-0 text-right font-mono text-xs font-semibold tabular-nums ${
          disabled
            ? 'text-ink-3/60'
            : 'text-ink-2'
        }`}
      >
        {disabled ? '—' : `${stop}%`}
      </span>
    </div>
  );
};

export const ConfidenceReadout: React.FC<{
  value: number;
  isDark: boolean;
}> = ({ value, isDark }) => {
  const stop = nearestConfidenceStop(value);
  return (
    <div data-testid="answered-confidence" className="flex items-center gap-3">
      <span className="shrink-0 text-[11px] font-medium text-ink-2">
        信心度
      </span>
      <div
        aria-hidden
        data-testid="confidence-rail"
        className="h-1.5 min-w-0 flex-1 rounded-full border border-line"
        style={buildConfidenceRailStyle(stop, isDark)}
      />
      <span className="w-[4ch] shrink-0 text-right font-mono text-xs font-medium tabular-nums text-ink-2">
        {stop}%
      </span>
    </div>
  );
};
