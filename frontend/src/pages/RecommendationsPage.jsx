import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  BrainCircuit,
  RefreshCw,
  AlertTriangle,
  Search,
  Sparkles,
  ShieldAlert,
  ArrowUpRight,
  Clock,
  Info,
} from 'lucide-react';
import {
  getRecommendationsApi,
  generateStockRecommendationApi,
  searchStocks,
} from '../services/api';
import { Card, Badge, Button } from '../components/ui';

const HORIZON_OPTIONS = [
  { value: 1, label: '1-Day (T+1)' },
  { value: 3, label: '3-Day (T+3)' },
  { value: 5, label: '5-Day (T+5)' },
];

const ACTION_FILTERS = ['ALL', 'BUY', 'HOLD', 'SELL', 'NO_SIGNAL'];

function getActionVariant(action) {
  if (action === 'BUY') return 'bullish';
  if (action === 'SELL') return 'bearish';
  if (action === 'HOLD') return 'neutral';
  return 'neutral';
}

function getActionColor(action) {
  if (action === 'BUY') return 'text-emerald-400';
  if (action === 'SELL') return 'text-rose-400';
  if (action === 'HOLD') return 'text-amber-400';
  return 'text-slate-400';
}

export default function RecommendationsPage() {
  const [horizon, setHorizon] = useState(1);
  const [actionFilter, setActionFilter] = useState('ALL');
  const [recommendations, setRecommendations] = useState([]);
  const [summary, setSummary] = useState({ total: 0, BUY: 0, HOLD: 0, SELL: 0, NO_SIGNAL: 0 });
  const [disclaimer, setDisclaimer] = useState(
    'Quantitative research output for educational and analytical evaluation only. Not personalized investment advice under SEBI regulations.'
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // On-demand stock signal evaluation
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [evaluatingId, setEvaluatingId] = useState(null);
  const [evalMessage, setEvalMessage] = useState(null);

  const loadRecommendations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getRecommendationsApi({
        horizon,
        ...(actionFilter !== 'ALL' ? { action: actionFilter } : {}),
      });
      const payload = res?.data || {};
      setRecommendations(Array.isArray(payload.recommendations) ? payload.recommendations : []);
      setSummary(payload.summary || { total: 0, BUY: 0, HOLD: 0, SELL: 0, NO_SIGNAL: 0 });
      if (payload.disclaimer) setDisclaimer(payload.disclaimer);
    } catch (err) {
      setError(err?.message || 'Failed to load recommendations.');
    } finally {
      setLoading(false);
    }
  }, [horizon, actionFilter]);

  useEffect(() => {
    loadRecommendations();
  }, [loadRecommendations]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 1) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await searchStocks(trimmed, 6);
        setSearchResults(Array.isArray(res?.data?.stocks) ? res.data.stocks : []);
      } catch {
        setSearchResults([]);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  const handleEvaluateStock = async (stock) => {
    setEvaluatingId(stock.id);
    setEvalMessage(null);
    try {
      await generateStockRecommendationApi(stock.id, { horizon });
      setQuery('');
      setSearchResults([]);
      setEvalMessage(`Evaluated ${stock.symbol} for ${horizon}D horizon.`);
      await loadRecommendations();
    } catch (err) {
      setError(err?.message || `Failed to generate recommendation for ${stock.symbol}.`);
    } finally {
      setEvaluatingId(null);
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
            <BrainCircuit className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight">
              AI Explainable Recommendations
            </h1>
            <p className="text-sm text-fintech-muted">
              Unified signal synthesis combining ML directional inference, technical structure, sentiment & risk filters.
            </p>
          </div>
        </div>

        <Button variant="outline" size="sm" onClick={loadRecommendations} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Research Disclaimer */}
      <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-700/80 flex items-start gap-2.5 text-xs text-slate-300">
        <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
        <span>{disclaimer}</span>
      </div>

      {/* Summary KPI Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'TOTAL', value: summary.total ?? 0, tone: 'text-white' },
          { label: 'BUY', value: summary.BUY ?? 0, tone: 'text-emerald-400' },
          { label: 'HOLD', value: summary.HOLD ?? 0, tone: 'text-amber-400' },
          { label: 'SELL', value: summary.SELL ?? 0, tone: 'text-rose-400' },
          { label: 'NO SIGNAL', value: summary.NO_SIGNAL ?? 0, tone: 'text-slate-400' },
        ].map((item) => (
          <Card key={item.label} className="p-3.5 bg-fintech-card border border-fintech-border">
            <span className="text-[11px] font-mono text-slate-400 block">{item.label}</span>
            <span className={`text-xl font-bold font-mono ${item.tone}`}>{item.value}</span>
          </Card>
        ))}
      </div>

      {/* Controls: Horizon, Action Filter, and On-Demand Evaluation */}
      <Card className="p-4 bg-fintech-card border border-fintech-border space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono text-slate-400 mr-1">HORIZON:</span>
            {HORIZON_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setHorizon(opt.value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors border ${
                  horizon === opt.value
                    ? 'bg-blue-600/20 border-blue-500/50 text-blue-300 font-semibold'
                    : 'bg-slate-900/60 border-fintech-border text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono text-slate-400 mr-1">ACTION:</span>
            {ACTION_FILTERS.map((act) => (
              <button
                key={act}
                type="button"
                onClick={() => setActionFilter(act)}
                className={`px-2.5 py-1 rounded-lg text-xs font-mono transition-colors border ${
                  actionFilter === act
                    ? 'bg-slate-700 border-slate-500 text-white font-semibold'
                    : 'bg-slate-900/60 border-fintech-border text-slate-400 hover:text-white'
                }`}
              >
                {act}
              </button>
            ))}
          </div>
        </div>

        {/* Search stock to synthesize on demand */}
        <div className="relative max-w-md">
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-900/80 border border-fintech-border">
            <Search className="w-4 h-4 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Evaluate stock symbol (e.g. RELIANCE, TCS)..."
              className="w-full bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
            />
          </div>

          {searchResults.length > 0 && (
            <div className="absolute z-20 left-0 right-0 mt-1 rounded-xl bg-slate-900 border border-fintech-border shadow-xl overflow-hidden">
              {searchResults.map((stock) => (
                <button
                  key={stock.id}
                  type="button"
                  disabled={evaluatingId === stock.id}
                  onClick={() => handleEvaluateStock(stock)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-slate-800/80 transition-colors border-b border-fintech-border/50 last:border-b-0"
                >
                  <div>
                    <span className="text-sm font-mono font-bold text-white">{stock.symbol}</span>
                    <span className="text-xs text-slate-400 ml-2">{stock.companyName}</span>
                  </div>
                  <span className="text-xs font-mono text-blue-400">
                    {evaluatingId === stock.id ? 'Running...' : 'Evaluate →'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {evalMessage && (
          <p className="text-xs font-mono text-emerald-400">{evalMessage}</p>
        )}
      </Card>

      {error && (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Recommendations List */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4">
          {[1, 2].map((i) => (
            <Card key={i} className="p-5 h-36 bg-fintech-card border border-fintech-border animate-pulse" />
          ))}
        </div>
      ) : recommendations.length === 0 ? (
        <Card className="p-8 bg-fintech-card border border-fintech-border text-center space-y-2">
          <Sparkles className="w-8 h-8 text-slate-500 mx-auto" />
          <h2 className="text-base font-semibold text-white">No Persisted Recommendations Yet</h2>
          <p className="text-sm text-fintech-muted max-w-md mx-auto">
            Use the symbol search box above to run live multi-factor recommendation synthesis for any tracked equity.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {recommendations.map((rec) => {
            const topAttrs = rec.factors?.ml?.topAttributions || [];
            const contradictions = Array.isArray(rec.contradictions) ? rec.contradictions : [];

            return (
              <Card
                key={rec.id}
                className="p-5 bg-fintech-card border border-fintech-border space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-fintech-border/70 pb-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <Link
                        to={`/stocks/${rec.symbol}?exchange=${rec.exchange || 'NSE'}`}
                        className="text-lg font-bold font-mono text-white hover:text-blue-400 inline-flex items-center gap-1"
                      >
                        {rec.symbol || rec.stockId}
                        <ArrowUpRight className="w-4 h-4" />
                      </Link>
                      <Badge variant={getActionVariant(rec.action)} size="sm" mono>
                        {rec.action}
                      </Badge>
                      <Badge variant="neutral" size="xs" mono>
                        {rec.horizon}D HORIZON
                      </Badge>
                      <Badge
                        variant={rec.dataFreshness === 'FRESH' ? 'bullish' : 'bearish'}
                        size="xs"
                        mono
                      >
                        {rec.dataFreshness}
                      </Badge>
                    </div>
                    <p className="text-xs text-fintech-muted">
                      {rec.companyName} ({rec.exchange || 'NSE'}) • Model:{' '}
                      <span className="font-mono">{rec.modelManifestVersion || 'N/A'}</span>
                    </p>
                  </div>

                  <div className="flex items-center gap-5 font-mono text-right">
                    <div>
                      <span className="text-[10px] text-slate-400 block">CONVICTION</span>
                      <span className={`text-base font-bold ${getActionColor(rec.action)}`}>
                        {(Number(rec.confidence || 0) * 100).toFixed(1)}%
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">COMPOSITE SCORE</span>
                      <span className="text-base font-bold text-slate-100">
                        {Number(rec.compositeScore || 0) >= 0 ? '+' : ''}
                        {Number(rec.compositeScore || 0).toFixed(2)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Rationale */}
                <p className="text-sm text-slate-200 leading-relaxed">{rec.rationale}</p>

                {/* Contradictions / Risk Guards */}
                {contradictions.length > 0 && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-mono font-bold text-amber-300">
                      <ShieldAlert className="w-4 h-4" />
                      SIGNAL CONTRADICTIONS / GATES ({contradictions.length})
                    </div>
                    <ul className="space-y-1 text-xs text-amber-200/90">
                      {contradictions.map((c, idx) => (
                        <li key={idx}>
                          <span className="font-mono font-semibold">[{c.code}]</span> {c.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Factor Pillars */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono">
                  <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
                    <span className="text-slate-400 block">ML QUANTITATIVE EDGE</span>
                    <span className="text-slate-100 font-semibold">
                      {rec.factors?.ml?.predictedLabel || 'N/A'} (
                      {rec.factors?.ml?.directionalEdge !== undefined
                        ? `${(rec.factors.ml.directionalEdge * 100).toFixed(1)}% edge`
                        : 'N/A'}
                      )
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
                    <span className="text-slate-400 block">TECHNICAL STRUCTURE</span>
                    <span className="text-slate-100 font-semibold">
                      {rec.factors?.technical?.stance || 'NEUTRAL'} (Score:{' '}
                      {rec.technicalScore !== null && rec.technicalScore !== undefined
                        ? rec.technicalScore
                        : 'N/A'}
                      )
                    </span>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
                    <span className="text-slate-400 block">NEWS SENTIMENT</span>
                    <span className="text-slate-100 font-semibold">
                      {rec.sentimentPolarity !== null && rec.sentimentPolarity !== undefined
                        ? `${rec.sentimentPolarity.toFixed(2)} (${rec.factors?.sentiment?.sampleCount || 0} articles)`
                        : 'UNAVAILABLE'}
                    </span>
                  </div>
                </div>

                {/* Top Feature Attributions */}
                {topAttrs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] font-mono text-slate-400 mr-1">TOP DRIVERS:</span>
                    {topAttrs.map((attr, idx) => (
                      <span
                        key={idx}
                        className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[11px] font-mono text-slate-300"
                      >
                        {attr.displayName || attr.display_name || attr.feature} (
                        {Number(attr.contribution || 0) >= 0 ? '+' : ''}
                        {Number(attr.contribution || 0).toFixed(2)})
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 pt-1">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Expires: {new Date(rec.expiresAt).toLocaleString('en-IN')}
                  </span>
                  <span>Updated: {new Date(rec.createdAt).toLocaleString('en-IN')}</span>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
