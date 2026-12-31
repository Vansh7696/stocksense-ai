import React from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { ShieldAlert, PieChart, Activity, Info } from 'lucide-react';
import { Card, Badge } from '../ui';
import {
  formatInr,
  formatPct,
  getConcentrationMeta,
  getRiskStatsMeta,
} from '../../utils/portfolio';

export default function PortfolioRiskPanel({ risk, loading }) {
  if (loading && !risk) {
    return (
      <Card className="p-6 text-center text-xs font-mono text-slate-500">
        Computing allocation, concentration & volatility risk metrics...
      </Card>
    );
  }

  if (!risk) return null;

  const alloc = risk.allocation || {};
  const conc = risk.concentration || {};
  const vol = risk.volatility || {};
  const sectors = Array.isArray(risk.sectorAllocation) ? risk.sectorAllocation : [];
  const concMeta = getConcentrationMeta(conc.concentrationLevel);
  const volMeta = getRiskStatsMeta(vol.status);

  return (
    <div className="space-y-6">
      {/* Row 1: Allocation + Concentration + Statistical Risk KPIs */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono uppercase text-slate-500 flex items-center gap-1.5 font-semibold">
              <PieChart className="w-3.5 h-3.5 text-blue-600" />
              Asset vs Cash Split
            </span>
            <Badge variant={risk.portfolioType === 'PAPER_TRADING' ? 'purple' : 'info'} size="sm">
              {risk.portfolioType}
            </Badge>
          </div>
          <div className="space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-600">Valued Equity</span>
              <span className="font-mono font-semibold text-slate-900">
                {formatInr(alloc.equityValue)} ({formatPct(alloc.equityAllocationPct, { signed: false })})
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Virtual Cash</span>
              <span className="font-mono font-semibold text-slate-900">
                {formatInr(alloc.cashBalance)} ({formatPct(alloc.cashAllocationPct, { signed: false })})
              </span>
            </div>
            <div className="h-2.5 rounded-full bg-slate-200 overflow-hidden flex">
              <div
                className="bg-blue-600 h-full"
                style={{ width: `${Math.min(100, Number(alloc.equityAllocationPct || 0))}%` }}
              />
              {risk.portfolioType === 'PAPER_TRADING' && (
                <div
                  className="bg-purple-600 h-full"
                  style={{ width: `${Math.min(100, Number(alloc.cashAllocationPct || 0))}%` }}
                />
              )}
            </div>
          </div>
        </Card>

        <Card className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono uppercase text-slate-500 flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
              Concentration Risk
            </span>
            <Badge variant={concMeta.variant} size="sm">
              {concMeta.label}
            </Badge>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div className="text-slate-500 text-[10px] font-mono">TOP-1 WEIGHT</div>
              <div className="text-slate-900 font-mono font-bold mt-0.5">
                {conc.top1Symbol ? `${conc.top1Symbol} (${formatPct(conc.top1WeightPct, { signed: false })})` : 'N/A'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 text-[10px] font-mono">TOP-3 WEIGHT</div>
              <div className="text-slate-900 font-mono font-bold mt-0.5">
                {conc.top3WeightPct !== null ? formatPct(conc.top3WeightPct, { signed: false }) : 'N/A'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 text-[10px] font-mono">HHI INDEX</div>
              <div className="text-slate-900 font-mono font-bold mt-0.5">
                {conc.herfindahlIndex !== null ? `${conc.herfindahlIndex.toFixed(4)} (${conc.hhiBps})` : 'N/A'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 text-[10px] font-mono">EFFECTIVE POSITIONS</div>
              <div className="text-slate-900 font-mono font-bold mt-0.5">
                {conc.effectivePositionsCount ?? 'N/A'}
              </div>
            </div>
          </div>
        </Card>

        <Card className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono uppercase text-slate-500 flex items-center gap-1.5 font-semibold">
              <Activity className="w-3.5 h-3.5 text-emerald-600" />
              Statistical Volatility
            </span>
            <Badge variant={volMeta.variant} size="sm">
              {volMeta.label}
            </Badge>
          </div>
          {vol.annualizedVolatilityPct === null ? (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              {vol.reason || `Requires >= ${vol.requiredMinimumDays || 20} complete EOD trading days. Found ${vol.observationDays || 0}.`}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-slate-500 text-[10px] font-mono">ANNUALIZED VOL (σ√252)</div>
                <div className="text-slate-900 font-mono font-bold mt-0.5">
                  {formatPct(vol.annualizedVolatilityPct, { signed: false })}
                </div>
              </div>
              <div>
                <div className="text-slate-500 text-[10px] font-mono">MAX DRAWDOWN</div>
                <div className="text-rose-600 font-mono font-bold mt-0.5">
                  -{formatPct(vol.maxDrawdownPct, { signed: false })}
                </div>
              </div>
              <div>
                <div className="text-slate-500 text-[10px] font-mono">95% 1D VaR</div>
                <div className="text-slate-800 font-mono font-bold mt-0.5">
                  {formatPct(vol.valueAtRisk95DailyPct, { signed: true })}
                </div>
              </div>
              <div>
                <div className="text-slate-500 text-[10px] font-mono">TRADING DAYS</div>
                <div className="text-slate-800 font-mono font-bold mt-0.5">
                  {vol.observationDays} days
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Row 2: Sector Allocation Chart + Table */}
      <Card className="p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wide font-mono">
            Sector Exposure Breakdown
          </h3>
          <span className="text-xs font-mono text-slate-500">
            {sectors.length} sector bucket{sectors.length === 1 ? '' : 's'}
          </span>
        </div>

        {sectors.length === 0 ? (
          <p className="text-xs text-slate-500 font-mono">
            No priced equity holdings available to compute sector weights.
          </p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-center">
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={sectors} layout="vertical" margin={{ top: 5, right: 20, left: 20, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis type="number" tick={{ fill: '#64748B', fontSize: 11 }} stroke="#CBD5E1" tickFormatter={(v) => `${v}%`} />
                  <YAxis type="category" dataKey="sector" tick={{ fill: '#334155', fontSize: 11 }} stroke="#CBD5E1" width={130} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                      color: '#172033',
                      boxShadow: '0 10px 25px -5px rgb(15 23 42 / 0.1)',
                    }}
                    formatter={(val) => [`${Number(val).toFixed(2)}%`, 'Equity Weight']}
                  />
                  <Bar dataKey="equityWeightPct" fill="#2563EB" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 font-mono uppercase text-[10px]">
                    <th className="py-2 pr-3">Sector</th>
                    <th className="py-2 px-3 text-right">Market Value</th>
                    <th className="py-2 px-3 text-right">Equity %</th>
                    <th className="py-2 pl-3">Symbols</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sectors.map((sec) => (
                    <tr key={sec.sector}>
                      <td className="py-2 pr-3 font-medium text-slate-900">{sec.sector}</td>
                      <td className="py-2 px-3 text-right font-mono text-slate-700">
                        {formatInr(sec.marketValue)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-semibold text-blue-600">
                        {formatPct(sec.equityWeightPct, { signed: false })}
                      </td>
                      <td className="py-2 pl-3 font-mono text-slate-500">
                        {sec.symbols.join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {Array.isArray(risk.methodologyDisclosures) && risk.methodologyDisclosures.length > 0 && (
          <div className="pt-3 border-t border-slate-200 space-y-1">
            {risk.methodologyDisclosures.map((note, idx) => (
              <div key={idx} className="text-[11px] font-mono text-slate-500 flex items-start gap-2">
                <Info className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
                <span>{note}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
