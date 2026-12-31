import React from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { AlertTriangle, TrendingUp, Info } from 'lucide-react';
import { Card, Badge } from '../ui';
import { ANALYTICS_RANGE_OPTIONS, formatInr, formatPct } from '../../utils/portfolio';

export default function PortfolioEquityChart({
  analytics,
  range,
  onRangeChange,
  loading,
}) {
  const curve = Array.isArray(analytics?.equityCurve) ? analytics.equityCurve : [];
  const chartData = curve.map((pt) => ({
    ...pt,
    plotValue: pt.totalValue ?? null,
    plotBenchmark: pt.benchmarkValue ?? null,
  }));
  const hasAnyComplete = chartData.some((pt) => pt.plotValue !== null);
  const benchmarkAvailable = Boolean(analytics?.benchmark?.available);

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wide font-mono">
              Historical Portfolio Valuation Curve (1D EOD)
            </h3>
            {analytics?.overview?.curveStatus && (
              <Badge
                variant={
                  analytics.overview.curveStatus === 'COMPLETE'
                    ? 'success'
                    : analytics.overview.curveStatus === 'PARTIAL'
                      ? 'warning'
                      : 'neutral'
                }
                size="sm"
              >
                {analytics.overview.curveStatus}
              </Badge>
            )}
          </div>
          <p className="text-[11px] text-slate-500 mt-1 font-mono">
            {analytics?.overview?.periodReturnPct !== null && analytics?.overview?.periodReturnPct !== undefined
              ? `Period Return (${range}): ${formatPct(analytics.overview.periodReturnPct)}`
              : 'Requires >= 2 complete EOD valuation days to compute period return'}
            {benchmarkAvailable && analytics?.benchmark?.benchmarkReturnPct !== null
              ? ` • ${analytics.benchmark.symbol}: ${formatPct(analytics.benchmark.benchmarkReturnPct)}`
              : ''}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-xl self-start">
          {ANALYTICS_RANGE_OPTIONS.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => onRangeChange(r)}
              disabled={loading}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono font-medium transition-colors ${
                range === r
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {analytics?.overview?.curveStatus === 'PARTIAL' && (
        <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            Some trading days had missing EOD closes for held stocks. Gaps remain unplotted rather than filled with fabricated values.
          </span>
        </div>
      )}

      {!hasAnyComplete ? (
        <div className="h-64 rounded-xl border border-dashed border-slate-300 bg-slate-50 flex flex-col items-center justify-center text-center px-6">
          <Info className="w-6 h-6 text-slate-400 mb-2" />
          <p className="text-sm font-medium text-slate-800">Historical Valuation Curve Unavailable</p>
          <p className="text-xs text-slate-500 mt-1 max-w-md">
            Add holdings with persisted 1D EOD candle history or execute paper orders to render the historical valuation timeline.
          </p>
        </div>
      ) : (
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 10, right: 12, left: 4, bottom: 0 }}>
              <defs>
                <linearGradient id="portfolioEqGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#2563EB" stopOpacity={0.18} />
                  <stop offset="95%" stopColor="#2563EB" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
              <XAxis
                dataKey="date"
                tick={{ fill: '#64748B', fontSize: 11 }}
                stroke="#CBD5E1"
                minTickGap={24}
              />
              <YAxis
                tick={{ fill: '#64748B', fontSize: 11 }}
                stroke="#CBD5E1"
                width={76}
                domain={['auto', 'auto']}
                tickFormatter={(v) => `₹${(Number(v) / 1000).toFixed(0)}k`}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#FFFFFF',
                  borderColor: '#E2E8F0',
                  borderRadius: '0.75rem',
                  fontSize: '12px',
                  color: '#172033',
                  boxShadow: '0 10px 25px -5px rgb(15 23 42 / 0.1)',
                }}
                formatter={(value, name) => [
                  value !== null ? formatInr(value) : 'Missing EOD Data',
                  name === 'plotValue' ? 'Portfolio Value' : analytics?.benchmark?.symbol || 'Benchmark',
                ]}
              />
              <Area
                type="monotone"
                dataKey="plotValue"
                stroke="#2563EB"
                strokeWidth={2}
                fillOpacity={1}
                fill="url(#portfolioEqGrad)"
                connectNulls={false}
              />
              {benchmarkAvailable && (
                <Line
                  type="monotone"
                  dataKey="plotBenchmark"
                  stroke="#7C3AED"
                  strokeWidth={1.75}
                  dot={false}
                  strokeDasharray="4 4"
                  connectNulls={false}
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  );
}
