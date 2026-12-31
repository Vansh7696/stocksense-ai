import React, { useState, useEffect, useCallback } from 'react';
import {
  LineChart as LineChartIcon,
  Play,
  History,
  TrendingUp,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  runBacktestApi,
  getBacktestRunsApi,
  searchStocks,
} from '../services/api';
import { Card, Badge, Button } from '../components/ui';

const STRATEGY_OPTIONS = [
  { value: 'SMA_CROSSOVER', label: 'SMA 20 / 50 Crossover' },
  { value: 'RSI_MEAN_REVERSION', label: 'RSI (14) Mean Reversion' },
  { value: 'MACD_MOMENTUM', label: 'MACD (12,26,9) Momentum' },
  { value: 'BOLLINGER_BREAKOUT', label: 'Bollinger (20,2) Breakout' },
];

function formatCurrency(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return 'N/A';
  return `₹${Number(val).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export default function BacktestingPage() {
  const [symbol, setSymbol] = useState('RELIANCE');
  const [stockSuggestions, setStockSuggestions] = useState([]);
  const [strategy, setStrategy] = useState('SMA_CROSSOVER');
  const [startDate, setStartDate] = useState('2024-01-01');
  const [endDate, setEndDate] = useState('2026-07-12');
  const [initialCapital, setInitialCapital] = useState(100000);
  const [positionSizePct, setPositionSizePct] = useState(95);
  const [slippageBps, setSlippageBps] = useState(5);
  const [brokerageBps, setBrokerageBps] = useState(5);
  const [sttBps, setSttBps] = useState(10);
  const [stopLossPct, setStopLossPct] = useState(5);
  const [takeProfitPct, setTakeProfitPct] = useState(12);

  const [runs, setRuns] = useState([]);
  const [activeRun, setActiveRun] = useState(null);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);

  const loadRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const res = await getBacktestRunsApi(20);
      const list = Array.isArray(res?.data?.runs) ? res.data.runs : [];
      setRuns(list);
      if (list.length > 0 && !activeRun) {
        setActiveRun(list[0]);
      }
    } catch (err) {
      setError(err?.message || 'Failed to load persisted backtest runs.');
    } finally {
      setLoadingRuns(false);
    }
  }, [activeRun]);

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  const handleSymbolChange = async (value) => {
    setSymbol(value.toUpperCase());
    if (value.trim().length >= 1) {
      try {
        const res = await searchStocks(value.trim(), 5);
        setStockSuggestions(Array.isArray(res?.data?.stocks) ? res.data.stocks : []);
      } catch {
        setStockSuggestions([]);
      }
    } else {
      setStockSuggestions([]);
    }
  };

  const handleRunBacktest = async (e) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const res = await runBacktestApi({
        symbol: symbol.trim().toUpperCase(),
        strategy,
        startDate: `${startDate}T00:00:00Z`,
        endDate: `${endDate}T23:59:59Z`,
        initialCapital: Number(initialCapital),
        positionSizePct: Number(positionSizePct),
        slippageBps: Number(slippageBps),
        brokerageBps: Number(brokerageBps),
        sttBps: Number(sttBps),
        stopLossPct: stopLossPct ? Number(stopLossPct) : null,
        takeProfitPct: takeProfitPct ? Number(takeProfitPct) : null,
      });
      const created = res?.data?.run;
      if (created) {
        setActiveRun(created);
        setRuns((prev) => [created, ...prev]);
      }
    } catch (err) {
      setError(err?.message || 'Backtest simulation failed.');
    } finally {
      setRunning(false);
    }
  };

  const curveData = (activeRun?.equityCurve || []).map((pt) => ({
    date: String(pt.timestamp || '').slice(0, 10),
    equity: pt.equity,
    benchmark: pt.benchmark_equity ?? pt.benchmarkEquity ?? null,
    drawdown: pt.drawdown_pct ?? pt.drawdownPct ?? 0,
  }));

  const trades = Array.isArray(activeRun?.trades) ? activeRun.trades : [];

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-purple-50 border border-purple-200 text-purple-600">
            <LineChartIcon className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Walk-Forward Strategy Backtesting
            </h1>
            <p className="text-sm text-slate-500">
              Causal T+1 open execution engine with NSE/BSE brokerage, STT, slippage, and drawdown telemetry.
            </p>
          </div>
        </div>

        <Badge variant="bullish" size="sm" mono>
          <ShieldCheck className="w-3.5 h-3.5 mr-1 inline" />
          ZERO LOOK-AHEAD BIAS
        </Badge>
      </div>

      {/* Simulation Configuration Form */}
      <Card className="p-5 bg-white border border-slate-200">
        <form onSubmit={handleRunBacktest} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="relative">
              <label className="block text-xs font-mono text-slate-500 mb-1">EQUITY SYMBOL</label>
              <input
                type="text"
                value={symbol}
                onChange={(e) => handleSymbolChange(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 font-mono focus:outline-none focus:border-blue-500"
              />
              {stockSuggestions.length > 0 && (
                <div className="absolute z-20 left-0 right-0 mt-1 rounded-lg bg-white border border-slate-200 shadow-lg overflow-hidden">
                  {stockSuggestions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setSymbol(s.symbol);
                        setStockSuggestions([]);
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs font-mono text-slate-700 hover:bg-slate-50 border-b border-slate-100 last:border-b-0"
                    >
                      {s.symbol} — {s.companyName}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-mono text-slate-500 mb-1">STRATEGY RULE</label>
              <select
                value={strategy}
                onChange={(e) => setStrategy(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-blue-500"
              >
                {STRATEGY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-mono text-slate-500 mb-1">START DATE</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 font-mono focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-mono text-slate-500 mb-1">END DATE (PRE-QUARANTINE)</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 font-mono focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-mono text-slate-500 mb-1">INITIAL CAPITAL (₹)</label>
              <input
                type="number"
                min="1000"
                step="1000"
                value={initialCapital}
                onChange={(e) => setInitialCapital(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 font-mono focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-mono text-slate-500 mb-1">
                POSITION SIZE (%) / SL (%) / TP (%)
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="number"
                  min="5"
                  max="100"
                  value={positionSizePct}
                  onChange={(e) => setPositionSizePct(e.target.value)}
                  title="Position Size %"
                  className="px-2 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono focus:outline-none focus:border-blue-500"
                />
                <input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={stopLossPct}
                  onChange={(e) => setStopLossPct(e.target.value)}
                  title="Stop Loss %"
                  className="px-2 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono focus:outline-none focus:border-blue-500"
                />
                <input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={takeProfitPct}
                  onChange={(e) => setTakeProfitPct(e.target.value)}
                  title="Take Profit %"
                  className="px-2 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-mono text-slate-500 mb-1">
                SLIPPAGE / BROKERAGE / STT (BPS)
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="number"
                  min="0"
                  value={slippageBps}
                  onChange={(e) => setSlippageBps(e.target.value)}
                  title="Slippage bps"
                  className="px-2 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono focus:outline-none focus:border-blue-500"
                />
                <input
                  type="number"
                  min="0"
                  value={brokerageBps}
                  onChange={(e) => setBrokerageBps(e.target.value)}
                  title="Brokerage bps"
                  className="px-2 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono focus:outline-none focus:border-blue-500"
                />
                <input
                  type="number"
                  min="0"
                  value={sttBps}
                  onChange={(e) => setSttBps(e.target.value)}
                  title="STT bps"
                  className="px-2 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div className="flex items-end">
              <Button type="submit" disabled={running} className="w-full justify-center">
                <Play className="w-4 h-4 mr-1.5" />
                {running ? 'Simulating...' : 'Run Backtest'}
              </Button>
            </div>
          </div>
        </form>
      </Card>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Active Run Telemetry */}
      {activeRun ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            {[
              { label: 'FINAL EQUITY', value: formatCurrency(activeRun.finalEquity), tone: 'text-slate-900' },
              {
                label: 'TOTAL RETURN',
                value: `${Number(activeRun.totalReturnPct).toFixed(2)}%`,
                tone: Number(activeRun.totalReturnPct) >= 0 ? 'text-emerald-600' : 'text-rose-600',
              },
              { label: 'SHARPE RATIO', value: Number(activeRun.sharpeRatio).toFixed(2), tone: 'text-cyan-700' },
              { label: 'MAX DRAWDOWN', value: `${Number(activeRun.maxDrawdownPct).toFixed(2)}%`, tone: 'text-rose-600' },
              { label: 'WIN RATE', value: `${Number(activeRun.winRatePct).toFixed(1)}%`, tone: 'text-slate-900' },
              {
                label: 'PROFIT FACTOR',
                value:
                  activeRun.profitFactor !== null && activeRun.profitFactor !== undefined
                    ? Number(activeRun.profitFactor).toFixed(2)
                    : activeRun.metrics?.profit_factor_status === 'UNDEFINED_NO_LOSSES'
                      ? '∞ (No Losses)'
                      : 'N/A',
                tone: 'text-slate-900',
              },
              { label: 'TOTAL COSTS', value: formatCurrency(activeRun.totalTransactionCosts), tone: 'text-amber-700' },
              {
                label: activeRun.benchmarkSymbol || 'NIFTY 50',
                value:
                  activeRun.benchmarkReturnPct !== null && activeRun.benchmarkReturnPct !== undefined
                    ? `${Number(activeRun.benchmarkReturnPct).toFixed(2)}%`
                    : 'UNAVAILABLE',
                tone: 'text-slate-700',
              },
            ].map((kpi) => (
              <Card key={kpi.label} className="p-3 bg-white border border-slate-200">
                <span className="text-[10px] font-mono text-slate-500 block">{kpi.label}</span>
                <span className={`text-sm font-bold font-mono ${kpi.tone}`}>{kpi.value}</span>
              </Card>
            ))}
          </div>

          {/* Equity Curve Chart */}
          <Card className="p-5 bg-white border border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-emerald-600" />
                <h2 className="text-sm font-bold font-mono text-slate-900">
                  EQUITY CURVE ({activeRun.symbol} • {activeRun.strategy})
                </h2>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {String(activeRun.startDate).slice(0, 10)} → {String(activeRun.endDate).slice(0, 10)}
              </span>
            </div>

            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={curveData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="date" stroke="#CBD5E1" tick={{ fontSize: 10, fill: '#64748B' }} />
                  <YAxis stroke="#CBD5E1" tick={{ fontSize: 10, fill: '#64748B' }} domain={['auto', 'auto']} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '8px',
                      color: '#172033',
                      fontSize: '12px',
                      boxShadow: '0 4px 12px rgba(15, 23, 42, 0.08)',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="equity"
                    name="Portfolio Equity (₹)"
                    stroke="#16A34A"
                    strokeWidth={2}
                    fill="#16A34A"
                    fillOpacity={0.14}
                  />
                  {curveData.some((d) => d.benchmark !== null) && (
                    <Line
                      type="monotone"
                      dataKey="benchmark"
                      name="NIFTY 50 Normalized"
                      stroke="#2563EB"
                      strokeWidth={1.75}
                      dot={false}
                    />
                  )}
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>

          {/* Trade Ledger */}
          <Card className="p-5 bg-white border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold font-mono text-slate-900">
                EXECUTION TRADE LEDGER ({trades.length} TRADES)
              </h2>
              <Badge variant="neutral" size="xs" mono>
                CAUSAL T+1 OPEN
              </Badge>
            </div>

            {trades.length === 0 ? (
              <p className="text-xs text-slate-500 font-mono">
                No completed signal triggers occurred in the selected window.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2 pr-3">#</th>
                      <th className="py-2 pr-3">ENTRY</th>
                      <th className="py-2 pr-3">EXIT</th>
                      <th className="py-2 pr-3">QTY</th>
                      <th className="py-2 pr-3">IN ₹</th>
                      <th className="py-2 pr-3">OUT ₹</th>
                      <th className="py-2 pr-3">COSTS</th>
                      <th className="py-2 pr-3">NET P&L</th>
                      <th className="py-2">REASON</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.map((tr) => {
                      const net = Number(tr.net_pnl ?? tr.netPnl ?? 0);
                      return (
                        <tr key={tr.trade_number} className="border-b border-slate-100 text-slate-800 hover:bg-slate-50">
                          <td className="py-2 pr-3">{tr.trade_number}</td>
                          <td className="py-2 pr-3">{String(tr.entry_timestamp || '').slice(0, 10)}</td>
                          <td className="py-2 pr-3">{String(tr.exit_timestamp || '').slice(0, 10)}</td>
                          <td className="py-2 pr-3">{tr.quantity}</td>
                          <td className="py-2 pr-3">{Number(tr.entry_price).toFixed(2)}</td>
                          <td className="py-2 pr-3">{Number(tr.exit_price).toFixed(2)}</td>
                          <td className="py-2 pr-3 text-amber-700">
                            {Number(tr.transaction_costs).toFixed(2)}
                          </td>
                          <td className={`py-2 pr-3 font-bold ${net >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {net >= 0 ? '+' : ''}
                            {net.toFixed(2)} ({Number(tr.return_pct).toFixed(2)}%)
                          </td>
                          <td className="py-2 text-slate-500">{tr.exit_reason}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* Persisted Backtest History */}
      <Card className="p-5 bg-white border border-slate-200 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-slate-500" />
            <h2 className="text-sm font-bold font-mono text-slate-900">RECENT BACKTEST RUNS</h2>
          </div>
          <Button variant="outline" size="xs" onClick={loadRuns} disabled={loadingRuns}>
            <RefreshCw className="w-3 h-3 mr-1" /> Refresh
          </Button>
        </div>

        {runs.length === 0 ? (
          <p className="text-xs text-slate-500">No persisted backtest runs yet.</p>
        ) : (
          <div className="space-y-2">
            {runs.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setActiveRun(r)}
                className={`w-full p-3 rounded-xl border text-left flex flex-wrap items-center justify-between gap-2 transition-colors ${
                  activeRun?.id === r.id
                    ? 'bg-blue-50 border-blue-300'
                    : 'bg-slate-50 border-slate-200 hover:bg-slate-100/70'
                }`}
              >
                <div className="flex items-center gap-2.5 text-xs font-mono">
                  <span className="font-bold text-slate-900">{r.symbol || r.stockId}</span>
                  <Badge variant="neutral" size="xs" mono>
                    {r.strategy}
                  </Badge>
                  <span className="text-slate-500">
                    {String(r.startDate).slice(0, 10)} → {String(r.endDate).slice(0, 10)}
                  </span>
                </div>
                <div className="flex items-center gap-4 text-xs font-mono">
                  <span className={Number(r.totalReturnPct) >= 0 ? 'text-emerald-600 font-semibold' : 'text-rose-600 font-semibold'}>
                    {Number(r.totalReturnPct) >= 0 ? '+' : ''}
                    {Number(r.totalReturnPct).toFixed(2)}%
                  </span>
                  <span className="text-slate-500">Sharpe {Number(r.sharpeRatio).toFixed(2)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
