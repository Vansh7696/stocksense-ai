import React, { useEffect, useState } from 'react';
import { Landmark, CalendarDays } from 'lucide-react';
import { getStockFundamentalsApi, getStockCorporateActionsApi } from '../../services/api';
import { Card, Badge } from '../ui';

function fmtMetric(val, suffix = '') {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return 'N/A';
  return `${Number(val).toFixed(2)}${suffix}`;
}

export default function CompanyFundamentalsPanel({ stock }) {
  const [fundamentals, setFundamentals] = useState(null);
  const [actions, setActions] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!stock?.id) return undefined;
    const controller = new AbortController();

    async function load() {
      setLoading(true);
      try {
        const [fRes, aRes] = await Promise.allSettled([
          getStockFundamentalsApi(stock.id, {}, { signal: controller.signal }),
          getStockCorporateActionsApi(stock.id, {}, { signal: controller.signal }),
        ]);
        if (fRes.status === 'fulfilled') setFundamentals(fRes.value?.data || null);
        if (aRes.status === 'fulfilled') setActions(aRes.value?.data || null);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    load();
    return () => controller.abort();
  }, [stock?.id]);

  if (loading) {
    return <Card className="p-6 h-32 bg-fintech-surface border border-fintech-border animate-pulse" />;
  }

  const latest = fundamentals?.latest || null;
  const corporateActions = Array.isArray(actions?.actions) ? actions.actions : [];

  return (
    <Card className="p-6 bg-fintech-surface/70 border border-fintech-border space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-fintech-border/70 pb-3">
        <div className="flex items-center gap-2">
          <Landmark className="w-4 h-4 text-cyan-400" />
          <h3 className="text-sm font-bold font-mono text-white uppercase tracking-wider">
            Company Fundamentals & Corporate Actions
          </h3>
        </div>
        <Badge variant={latest ? 'bullish' : 'neutral'} size="xs" mono>
          {latest ? `${latest.fiscalPeriod} (${latest.source})` : 'FUNDAMENTALS UNAVAILABLE'}
        </Badge>
      </div>

      {latest ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs font-mono">
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/60">
            <span className="text-slate-400 block">P/E RATIO</span>
            <span className="text-white font-bold">{fmtMetric(latest.peRatio, 'x')}</span>
          </div>
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/60">
            <span className="text-slate-400 block">P/B RATIO</span>
            <span className="text-white font-bold">{fmtMetric(latest.pbRatio, 'x')}</span>
          </div>
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/60">
            <span className="text-slate-400 block">ROE</span>
            <span className="text-emerald-400 font-bold">{fmtMetric(latest.roePct, '%')}</span>
          </div>
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/60">
            <span className="text-slate-400 block">DEBT / EQUITY</span>
            <span className="text-white font-bold">{fmtMetric(latest.debtToEquity)}</span>
          </div>
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/60">
            <span className="text-slate-400 block">DIV YIELD</span>
            <span className="text-white font-bold">{fmtMetric(latest.dividendYieldPct, '%')}</span>
          </div>
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/60">
            <span className="text-slate-400 block">EPS (₹)</span>
            <span className="text-white font-bold">{fmtMetric(latest.eps)}</span>
          </div>
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/60">
            <span className="text-slate-400 block">MCAP (₹ CR)</span>
            <span className="text-white font-bold">
              {latest.marketCapCr ? Number(latest.marketCapCr).toLocaleString('en-IN') : 'N/A'}
            </span>
          </div>
        </div>
      ) : (
        <p className="text-xs font-mono text-slate-400">
          {fundamentals?.message || 'No verified company fundamental statements are currently persisted for this equity.'}
        </p>
      )}

      {/* Corporate Actions */}
      <div className="space-y-2 pt-1">
        <div className="flex items-center gap-1.5 text-xs font-mono text-slate-400">
          <CalendarDays className="w-3.5 h-3.5" />
          <span>EXCHANGE CORPORATE ACTIONS ({corporateActions.length})</span>
        </div>

        {corporateActions.length === 0 ? (
          <p className="text-xs text-slate-500 font-mono">
            No corporate actions persisted for {stock?.symbol}.
          </p>
        ) : (
          <div className="space-y-1.5">
            {corporateActions.slice(0, 5).map((act) => (
              <div
                key={act.id}
                className="p-2.5 rounded-lg bg-slate-900/50 border border-fintech-border/60 flex flex-wrap items-center justify-between gap-2 text-xs font-mono"
              >
                <div className="flex items-center gap-2">
                  <Badge variant="neutral" size="xs" mono>
                    {act.actionType}
                  </Badge>
                  <span className="text-slate-200">{act.title}</span>
                </div>
                <span className="text-slate-400">
                  Ex-Date: {act.exDate ? new Date(act.exDate).toLocaleDateString('en-IN') : 'TBA'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
