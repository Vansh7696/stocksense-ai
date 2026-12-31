import React from 'react';

/**
 * ProbabilityBar Component
 * Renders a segmented horizontal distribution bar representing probabilities for DOWN, NEUTRAL, and UP.
 *
 * @param {Object} props
 * @param {Object} props.probabilities Map with keys DOWN, NEUTRAL, UP (each a float 0.0 to 1.0)
 * @param {string} props.predictedLabel The winner class ('DOWN', 'NEUTRAL', 'UP')
 * @param {string} [props.className] Additional CSS class
 */
export default function ProbabilityBar({
  probabilities = { DOWN: 0, NEUTRAL: 0, UP: 0 },
  predictedLabel = 'NEUTRAL',
  className = '',
}) {
  const downPct = Math.max(0, Math.min(100, (probabilities?.DOWN ?? 0) * 100));
  const neutralPct = Math.max(0, Math.min(100, (probabilities?.NEUTRAL ?? 0) * 100));
  const upPct = Math.max(0, Math.min(100, (probabilities?.UP ?? 0) * 100));

  // Ensure total sum handles rounding or normalization
  const total = downPct + neutralPct + upPct;
  const normDown = total > 0 ? (downPct / total) * 100 : 33.33;
  const normNeutral = total > 0 ? (neutralPct / total) * 100 : 33.33;
  const normUp = total > 0 ? (upPct / total) * 100 : 33.33;

  return (
    <div className={`space-y-2 ${className}`}>
      {/* Visual Segmented Distribution Bar */}
      <div
        className="w-full h-3 rounded-full bg-slate-100 border border-slate-200 overflow-hidden flex"
        role="progressbar"
        aria-label="Directional Probability Distribution"
      >
        {/* DOWN Segment (Rose) */}
        {normDown > 0 && (
          <div
            style={{ width: `${normDown.toFixed(2)}%` }}
            className={`h-full bg-gradient-to-r from-rose-600 to-rose-500 transition-all duration-500 ${
              predictedLabel === 'DOWN' ? 'ring-1 ring-inset ring-rose-200' : 'opacity-85'
            }`}
            title={`DOWN: ${downPct.toFixed(1)}%`}
          />
        )}

        {/* NEUTRAL Segment (Slate) */}
        {normNeutral > 0 && (
          <div
            style={{ width: `${normNeutral.toFixed(2)}%` }}
            className={`h-full bg-gradient-to-r from-slate-500 to-slate-400 transition-all duration-500 ${
              predictedLabel === 'NEUTRAL' ? 'ring-1 ring-inset ring-slate-200' : 'opacity-85'
            }`}
            title={`NEUTRAL: ${neutralPct.toFixed(1)}%`}
          />
        )}

        {/* UP Segment (Emerald) */}
        {normUp > 0 && (
          <div
            style={{ width: `${normUp.toFixed(2)}%` }}
            className={`h-full bg-gradient-to-r from-emerald-600 to-emerald-500 transition-all duration-500 ${
              predictedLabel === 'UP' ? 'ring-1 ring-inset ring-emerald-200' : 'opacity-85'
            }`}
            title={`UP: ${upPct.toFixed(1)}%`}
          />
        )}
      </div>

      {/* Numeric Breakdown Labels */}
      <div className="grid grid-cols-3 gap-1 text-[11px] font-mono">
        {/* DOWN */}
        <div
          className={`px-2 py-1 rounded-md border transition-all text-center ${
            predictedLabel === 'DOWN'
              ? 'bg-rose-50 border-rose-200 text-rose-700 font-bold shadow-xs'
              : 'bg-slate-50 border-slate-200 text-slate-600'
          }`}
        >
          <div className="text-[9px] uppercase tracking-wider text-rose-600">DOWN</div>
          <div className="text-xs">{downPct.toFixed(1)}%</div>
        </div>

        {/* NEUTRAL */}
        <div
          className={`px-2 py-1 rounded-md border transition-all text-center ${
            predictedLabel === 'NEUTRAL'
              ? 'bg-slate-100 border-slate-300 text-slate-900 font-bold shadow-xs'
              : 'bg-slate-50 border-slate-200 text-slate-600'
          }`}
        >
          <div className="text-[9px] uppercase tracking-wider text-slate-500">NEUTRAL</div>
          <div className="text-xs">{neutralPct.toFixed(1)}%</div>
        </div>

        {/* UP */}
        <div
          className={`px-2 py-1 rounded-md border transition-all text-center ${
            predictedLabel === 'UP'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-700 font-bold shadow-xs'
              : 'bg-slate-50 border-slate-200 text-slate-600'
          }`}
        >
          <div className="text-[9px] uppercase tracking-wider text-emerald-600">UP</div>
          <div className="text-xs">{upPct.toFixed(1)}%</div>
        </div>
      </div>
    </div>
  );
}
