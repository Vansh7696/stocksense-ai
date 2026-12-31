import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  Briefcase,
  Plus,
  Archive,
  RotateCcw,
  Star,
  Pencil,
  Trash2,
  AlertTriangle,
  TrendingUp,
  PieChart,
  Layers,
  Wallet,
  ExternalLink,
  Search,
} from 'lucide-react';
import { Card, Badge, Button, EmptyState } from '../components/ui';
import {
  CreatePortfolioModal,
  PortfolioEquityChart,
  PortfolioRiskPanel,
} from '../components/portfolio';
import {
  listPortfoliosApi,
  createPortfolioApi,
  updatePortfolioApi,
  archivePortfolioApi,
  restorePortfolioApi,
  addManualHoldingApi,
  updateManualHoldingApi,
  removeManualHoldingApi,
  getPortfolioAnalyticsApi,
  getPortfolioRiskApi,
  searchStocks,
} from '../services/api';
import {
  formatInr,
  formatPct,
  formatShortDate,
  getPortfolioTypeMeta,
  getPriceStatusMeta,
  getValuationMeta,
} from '../utils/portfolio';

export default function PortfolioPage() {
  const [portfolios, setPortfolios] = useState([]);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [activePortfolio, setActivePortfolio] = useState(null);
  const [activeTab, setActiveTab] = useState('holdings');

  const [analyticsRange, setAnalyticsRange] = useState('3M');
  const [analytics, setAnalytics] = useState(null);
  const [risk, setRisk] = useState(null);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [loadingRisk, setLoadingRisk] = useState(false);
  const [error, setError] = useState(null);
  const [bannerMsg, setBannerMsg] = useState(null);

  // Modals
  const [modalOpen, setModalOpen] = useState(false);
  const [editingPortfolio, setEditingPortfolio] = useState(null);

  // Manual holding add/edit form
  const [symbolQuery, setSymbolQuery] = useState('');
  const [selectedExchange, setSelectedExchange] = useState(null);
  const [symbolSuggestions, setSymbolSuggestions] = useState([]);
  const [searchingStocks, setSearchingStocks] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);
  const [holdingQty, setHoldingQty] = useState('');
  const [holdingAvgPrice, setHoldingAvgPrice] = useState('');
  const [savingHolding, setSavingHolding] = useState(false);

  const symbolSearchContainerRef = useRef(null);
  const searchTimerRef = useRef(null);
  const searchSeqRef = useRef(0);

  const [editingHoldingId, setEditingHoldingId] = useState(null);
  const [editQty, setEditQty] = useState('');
  const [editPrice, setEditPrice] = useState('');

  // Track loaded analytics/risk state to avoid redundant tab/mutation refetches
  const analyticsCacheRef = useRef({ key: null, dirty: false });
  const riskCacheRef = useRef({ key: null, dirty: false });

  const syncPortfolioState = useCallback((updatedPortfolio, { replaceList = null, makeDefault = false } = {}) => {
    setPortfolios((prev) => {
      const base = Array.isArray(replaceList) ? replaceList : prev;
      if (!updatedPortfolio) return base;
      const mapped = base.map((p) => {
        if (p.id === updatedPortfolio.id) return updatedPortfolio;
        return makeDefault ? { ...p, isDefault: false } : p;
      });
      const exists = mapped.some((p) => p.id === updatedPortfolio.id);
      return exists ? mapped : [updatedPortfolio, ...mapped];
    });
    if (updatedPortfolio) {
      setActivePortfolio(updatedPortfolio);
      setSelectedId(updatedPortfolio.id);
    }
  }, []);

  const invalidateDerivedTabs = useCallback(() => {
    analyticsCacheRef.current.dirty = true;
    riskCacheRef.current.dirty = true;
  }, []);

  const loadPortfolios = useCallback(async (preferId = null) => {
    setLoadingList(true);
    setError(null);
    try {
      const res = await listPortfoliosApi(includeArchived);
      const list = Array.isArray(res?.data?.portfolios) ? res.data.portfolios : [];
      setPortfolios(list);
      if (list.length === 0) {
        setSelectedId('');
        setActivePortfolio(null);
        setAnalytics(null);
        setRisk(null);
        return;
      }
      const nextPortfolio =
        (preferId && list.find((p) => p.id === preferId)) ||
        (selectedId && list.find((p) => p.id === selectedId)) ||
        list.find((p) => p.isDefault && p.status === 'ACTIVE') ||
        list[0];
      setSelectedId(nextPortfolio.id);
      setActivePortfolio(nextPortfolio);
    } catch (err) {
      setError(err?.message || 'Failed to load portfolios.');
    } finally {
      setLoadingList(false);
    }
  }, [includeArchived, selectedId]);

  const loadAnalytics = useCallback(async (pid, range = analyticsRange) => {
    if (!pid) return;
    setLoadingAnalytics(true);
    try {
      const res = await getPortfolioAnalyticsApi(pid, range);
      setAnalytics(res?.data?.analytics || null);
      analyticsCacheRef.current = { key: `${pid}:${range}`, dirty: false };
    } catch {
      setAnalytics(null);
    } finally {
      setLoadingAnalytics(false);
    }
  }, [analyticsRange]);

  const loadRisk = useCallback(async (pid) => {
    if (!pid) return;
    setLoadingRisk(true);
    try {
      const res = await getPortfolioRiskApi(pid, '1Y');
      setRisk(res?.data?.risk || null);
      riskCacheRef.current = { key: pid, dirty: false };
    } catch {
      setRisk(null);
    } finally {
      setLoadingRisk(false);
    }
  }, []);

  useEffect(() => {
    loadPortfolios();
  }, [includeArchived]);

  // Sync activePortfolio cleanly from in-memory list when switching selector
  useEffect(() => {
    if (!selectedId) return;
    const match = portfolios.find((p) => p.id === selectedId);
    if (match) {
      setActivePortfolio(match);
    }
    invalidateDerivedTabs();
  }, [selectedId]);

  // Lazy-load Analytics / Risk strictly when viewing that tab and cache is stale/unloaded
  useEffect(() => {
    if (!selectedId) return;
    if (activeTab === 'analytics') {
      const cacheKey = `${selectedId}:${analyticsRange}`;
      if (analyticsCacheRef.current.key !== cacheKey || analyticsCacheRef.current.dirty) {
        loadAnalytics(selectedId, analyticsRange);
      }
    } else if (activeTab === 'risk') {
      if (riskCacheRef.current.key !== selectedId || riskCacheRef.current.dirty) {
        loadRisk(selectedId);
      }
    }
  }, [activeTab, selectedId, analyticsRange, loadAnalytics, loadRisk]);

  const handleRangeChange = (nextRange) => {
    setAnalyticsRange(nextRange);
  };

  const handleCreateOrEdit = async (payload) => {
    if (editingPortfolio) {
      const res = await updatePortfolioApi(editingPortfolio.id, payload);
      const updated = res?.data?.portfolio;
      setBannerMsg('Portfolio updated.');
      syncPortfolioState(updated, { makeDefault: Boolean(payload.isDefault) });
    } else {
      const res = await createPortfolioApi(payload);
      const created = res?.data?.portfolio;
      setBannerMsg(`Created portfolio "${created?.name}".`);
      invalidateDerivedTabs();
      setAnalytics(null);
      setRisk(null);
      syncPortfolioState(created, { makeDefault: Boolean(payload.isDefault) });
    }
  };

  const handleArchive = async () => {
    if (!activePortfolio) return;
    setError(null);
    try {
      const res = await archivePortfolioApi(activePortfolio.id);
      const archived = res?.data?.portfolio;
      setBannerMsg(`Portfolio "${activePortfolio.name}" archived. Historical records remain preserved.`);
      invalidateDerivedTabs();
      if (includeArchived && archived) {
        syncPortfolioState(archived);
      } else {
        const remaining = portfolios.filter((p) => p.id !== activePortfolio.id);
        setPortfolios(remaining);
        const next = remaining.find((p) => p.isDefault && p.status === 'ACTIVE') || remaining[0] || null;
        setActivePortfolio(next);
        setSelectedId(next?.id || '');
      }
    } catch (err) {
      setError(err?.message || 'Could not archive portfolio.');
    }
  };

  const handleRestore = async () => {
    if (!activePortfolio) return;
    setError(null);
    try {
      const res = await restorePortfolioApi(activePortfolio.id);
      const restored = res?.data?.portfolio;
      setBannerMsg(`Portfolio "${activePortfolio.name}" restored.`);
      syncPortfolioState(restored);
    } catch (err) {
      setError(err?.message || 'Could not restore portfolio.');
    }
  };

  const handleSetDefault = async () => {
    if (!activePortfolio) return;
    try {
      const res = await updatePortfolioApi(activePortfolio.id, { isDefault: true });
      syncPortfolioState(res?.data?.portfolio, { makeDefault: true });
    } catch (err) {
      setError(err?.message || 'Could not update default portfolio.');
    }
  };

  useEffect(() => {
    const handleOutside = (event) => {
      if (symbolSearchContainerRef.current && !symbolSearchContainerRef.current.contains(event.target)) {
        setSearchDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('focusin', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('focusin', handleOutside);
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  const handleSymbolSearch = (val) => {
    const clean = val.toUpperCase();
    setSymbolQuery(clean);
    setSelectedExchange(null);
    setSearchError(null);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);

    const trimmed = clean.trim();
    if (!trimmed) {
      searchSeqRef.current += 1;
      setSymbolSuggestions([]);
      setSearchingStocks(false);
      setSearchDropdownOpen(false);
      return;
    }

    setSearchingStocks(true);
    setSearchDropdownOpen(true);
    const seq = ++searchSeqRef.current;

    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await searchStocks(trimmed, 6);
        if (seq !== searchSeqRef.current) return;
        const matches = Array.isArray(res?.data?.results) ? res.data.results : [];
        setSymbolSuggestions(matches);
      } catch (err) {
        if (seq !== searchSeqRef.current) return;
        setSymbolSuggestions([]);
        setSearchError(err?.message || 'Unable to search stocks.');
      } finally {
        if (seq === searchSeqRef.current) {
          setSearchingStocks(false);
        }
      }
    }, 150);
  };

  const handlePickSymbol = (stk) => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchSeqRef.current += 1;
    setSymbolQuery(stk.symbol);
    setSelectedExchange(stk.exchange?.code || null);
    setSymbolSuggestions([]);
    setSearchError(null);
    setSearchingStocks(false);
    setSearchDropdownOpen(false);
  };

  const applyHoldingMutationResult = useCallback(
    async (updatedPortfolio) => {
      syncPortfolioState(updatedPortfolio);
      invalidateDerivedTabs();
      if (!updatedPortfolio?.id) return;
      if (activeTab === 'analytics') {
        await loadAnalytics(updatedPortfolio.id, analyticsRange);
      } else if (activeTab === 'risk') {
        await loadRisk(updatedPortfolio.id);
      }
    },
    [activeTab, analyticsRange, invalidateDerivedTabs, loadAnalytics, loadRisk, syncPortfolioState]
  );

  const handleAddManualHolding = async (e) => {
    e.preventDefault();
    if (!activePortfolio || !symbolQuery.trim()) return;
    setSavingHolding(true);
    setError(null);
    try {
      const res = await addManualHoldingApi(activePortfolio.id, {
        symbol: symbolQuery.trim(),
        ...(selectedExchange ? { exchange: selectedExchange } : {}),
        quantity: Number(holdingQty),
        averageBuyPrice: Number(holdingAvgPrice),
      });
      setSymbolQuery('');
      setSelectedExchange(null);
      setHoldingQty('');
      setHoldingAvgPrice('');
      setSymbolSuggestions([]);
      setSearchError(null);
      setSearchDropdownOpen(false);
      setBannerMsg('Manual holding saved.');
      await applyHoldingMutationResult(res?.data?.portfolio);
    } catch (err) {
      setError(err?.message || 'Unable to add holding.');
    } finally {
      setSavingHolding(false);
    }
  };

  const handleSaveEditHolding = async (holdingId) => {
    if (!activePortfolio) return;
    setError(null);
    try {
      const res = await updateManualHoldingApi(activePortfolio.id, holdingId, {
        quantity: Number(editQty),
        averageBuyPrice: Number(editPrice),
      });
      setEditingHoldingId(null);
      await applyHoldingMutationResult(res?.data?.portfolio);
    } catch (err) {
      setError(err?.message || 'Unable to update holding.');
    }
  };

  const handleRemoveHolding = async (holdingId) => {
    if (!activePortfolio) return;
    setError(null);
    try {
      const res = await removeManualHoldingApi(activePortfolio.id, holdingId);
      await applyHoldingMutationResult(res?.data?.portfolio);
    } catch (err) {
      setError(err?.message || 'Unable to remove holding.');
    }
  };

  const typeMeta = getPortfolioTypeMeta(activePortfolio?.portfolioType);
  const valMeta = getValuationMeta(activePortfolio?.summary?.valuationCompleteness);
  const isManual = activePortfolio?.portfolioType === 'MANUAL';
  const isArchived = activePortfolio?.status === 'ARCHIVED';
  const summary = activePortfolio?.summary || {};

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
              <Briefcase className="w-6 h-6 text-blue-600" />
              <span>Portfolio & Risk Analytics</span>
            </h1>
            {activePortfolio && (
              <Badge variant={typeMeta.variant} size="sm" dot>
                {typeMeta.label}
              </Badge>
            )}
            {isArchived && (
              <Badge variant="warning" size="sm">ARCHIVED (READ-ONLY)</Badge>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-1 font-mono">
            Track manual equity holdings or analyze paper trading portfolios using persisted 1D EOD valuations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs font-mono text-slate-600 cursor-pointer mr-2">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
              className="rounded border-slate-300 bg-white text-blue-600"
            />
            <span>Show Archived</span>
          </label>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingPortfolio(null);
              setModalOpen(true);
            }}
            className="gap-1.5 font-mono text-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Portfolio</span>
          </Button>
          <Link
            to="/paper-trading"
            className="px-3 py-1.5 rounded-lg bg-purple-50 hover:bg-purple-100 border border-purple-200 text-purple-700 text-xs font-mono flex items-center gap-1.5 transition-colors"
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>Paper Trading Desk</span>
          </Link>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {bannerMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between">
          <span>{bannerMsg}</span>
          <button type="button" onClick={() => setBannerMsg(null)} className="text-emerald-700 hover:text-emerald-900 font-mono">
            Dismiss
          </button>
        </div>
      )}

      {loadingList ? (
        <Card className="p-8 text-center text-xs font-mono text-slate-500">
          Loading portfolios...
        </Card>
      ) : portfolios.length === 0 ? (
        <Card className="p-8">
          <EmptyState
            title="No Portfolios Created Yet"
            description="Create a Manual portfolio to track existing NSE/BSE holdings, or create a Paper Trading portfolio with ₹10,00,000 simulated virtual cash."
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setEditingPortfolio(null);
                  setModalOpen(true);
                }}
              >
                Create Your First Portfolio
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          {/* Portfolio Selector & Lifecycle Controls */}
          <Card className="p-4 bg-white border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <select
                aria-label="Select Portfolio"
                value={selectedId}
                onChange={(e) => setSelectedId(e.target.value)}
                className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-sm font-medium text-slate-900 focus:outline-none focus:border-blue-500 min-w-[240px]"
              >
                {portfolios.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.portfolioType === 'PAPER_TRADING' ? 'Paper' : 'Manual'}
                    {p.isDefault ? ' • Default' : ''}
                    {p.status === 'ARCHIVED' ? ' • Archived' : ''})
                  </option>
                ))}
              </select>

              {activePortfolio && (
                <Badge variant={valMeta.variant} size="sm">
                  {valMeta.label}
                </Badge>
              )}
            </div>

            {activePortfolio && (
              <div className="flex flex-wrap items-center gap-2">
                {!isArchived && !activePortfolio.isDefault && (
                  <Button variant="secondary" size="sm" onClick={handleSetDefault} className="gap-1.5 text-xs font-mono">
                    <Star className="w-3.5 h-3.5" />
                    <span>Set Default</span>
                  </Button>
                )}
                {!isArchived && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setEditingPortfolio(activePortfolio);
                      setModalOpen(true);
                    }}
                    className="gap-1.5 text-xs font-mono"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Rename</span>
                  </Button>
                )}
                {isArchived ? (
                  <Button variant="primary" size="sm" onClick={handleRestore} className="gap-1.5 text-xs font-mono">
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restore Portfolio</span>
                  </Button>
                ) : (
                  <Button variant="ghost" size="sm" onClick={handleArchive} className="gap-1.5 text-xs font-mono text-amber-700 hover:text-amber-800 hover:bg-amber-50">
                    <Archive className="w-3.5 h-3.5" />
                    <span>Archive</span>
                  </Button>
                )}
              </div>
            )}
          </Card>

          {/* Valuation Summary KPI Strip */}
          {activePortfolio && (
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              <Card className="p-4 bg-white border-slate-200">
                <div className="text-[10px] font-mono uppercase text-slate-500">Current Total Value</div>
                <div className="text-lg font-black font-mono text-slate-900 mt-1">
                  {formatInr(summary.currentValue)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  Equities: {formatInr(summary.holdingsMarketValue)}
                </div>
              </Card>

              <Card className="p-4 bg-white border-slate-200">
                <div className="text-[10px] font-mono uppercase text-slate-500">Cost Basis / Invested</div>
                <div className="text-lg font-black font-mono text-slate-900 mt-1">
                  {formatInr(summary.totalInvested)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {summary.holdingsCount || 0} active holding{summary.holdingsCount === 1 ? '' : 's'}
                </div>
              </Card>

              <Card className="p-4 bg-white border-slate-200">
                <div className="text-[10px] font-mono uppercase text-slate-500">Unrealized P&L</div>
                <div
                  className={`text-lg font-black font-mono mt-1 ${
                    (summary.unrealizedPnl ?? 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  {formatInr(summary.unrealizedPnl, { signed: true })}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {formatPct(summary.unrealizedPnlPct)}
                </div>
              </Card>

              <Card className="p-4 bg-white border-slate-200">
                <div className="text-[10px] font-mono uppercase text-slate-500">Virtual Cash</div>
                <div className="text-lg font-black font-mono text-slate-900 mt-1">
                  {formatInr(activePortfolio.cashBalance)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {isManual ? 'Manual (Cash N/A)' : `Initial: ${formatInr(activePortfolio.initialCashBalance)}`}
                </div>
              </Card>

              <Card className="p-4 bg-white border-slate-200">
                <div className="text-[10px] font-mono uppercase text-slate-500">Realized P&L</div>
                <div
                  className={`text-lg font-black font-mono mt-1 ${
                    (activePortfolio.realizedPnl ?? 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  {formatInr(activePortfolio.realizedPnl, { signed: true })}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {isManual ? 'Not tracked in Manual' : 'Audited Closed Sells'}
                </div>
              </Card>
            </div>
          )}

          {/* Workspace Tabs */}
          <div className="flex items-center gap-2 border-b border-slate-200 pb-2">
            {[
              { id: 'holdings', label: 'Holdings & Valuation', icon: Layers },
              { id: 'analytics', label: 'Performance Analytics', icon: TrendingUp },
              { id: 'risk', label: 'Risk Analytics', icon: PieChart },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-mono font-semibold flex items-center gap-2 transition-colors ${
                    active
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {activeTab === 'holdings' && activePortfolio && (
            <div className="space-y-6">
              {/* Manual Add Holding Form (strictly MANUAL & ACTIVE) */}
              {isManual && !isArchived && (
                <Card className="p-5 bg-white border-slate-200 space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <h3 className="text-xs font-mono uppercase tracking-wider text-slate-800 font-bold">
                      Add / Merge Manual Holding
                    </h3>
                    <span className="text-[11px] text-slate-500 font-mono">
                      Adding an existing symbol merges using exact weighted-average cost.
                    </span>
                  </div>
                  <form onSubmit={handleAddManualHolding} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                    <div ref={symbolSearchContainerRef} className="relative">
                      <label htmlFor="manual-symbol-input" className="block text-[10px] font-mono uppercase text-slate-500 mb-1">
                        Stock Symbol
                      </label>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                        <input
                          id="manual-symbol-input"
                          type="text"
                          value={symbolQuery}
                          onChange={(e) => handleSymbolSearch(e.target.value)}
                          onFocus={() => {
                            if (symbolQuery.trim()) setSearchDropdownOpen(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setSearchDropdownOpen(false);
                          }}
                          placeholder="e.g. RELIANCE"
                          autoComplete="off"
                          required
                          className="w-full pl-8 pr-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      {searchDropdownOpen && symbolQuery.trim().length >= 1 && (
                        <div
                          data-testid="manual-stock-suggestions"
                          className="absolute z-20 mt-1 w-full rounded-lg bg-white border border-slate-200 shadow-lg max-h-48 overflow-y-auto"
                        >
                          {searchingStocks ? (
                            <div className="px-3 py-2 text-xs font-mono text-slate-500">Searching stocks...</div>
                          ) : searchError ? (
                            <div className="px-3 py-2 text-xs text-rose-600">{searchError}</div>
                          ) : symbolSuggestions.length === 0 ? (
                            <div className="px-3 py-2 text-xs font-mono text-slate-500">No matching stocks found.</div>
                          ) : (
                            symbolSuggestions.map((stk) => (
                              <button
                                key={stk.id}
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handlePickSymbol(stk)}
                                className="w-full text-left px-3 py-2 text-xs hover:bg-slate-50 flex items-center justify-between border-b border-slate-100 last:border-b-0"
                              >
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="font-mono font-bold text-slate-900">{stk.symbol}</span>
                                  {stk.exchange?.code && (
                                    <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-slate-100 text-slate-600">
                                      {stk.exchange.code}
                                    </span>
                                  )}
                                </div>
                                <span className="text-[10px] text-slate-500 truncate ml-2">{stk.companyName}</span>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    <div>
                      <label htmlFor="manual-qty-input" className="block text-[10px] font-mono uppercase text-slate-500 mb-1">
                        Quantity (Shares)
                      </label>
                      <input
                        id="manual-qty-input"
                        type="number"
                        min="1"
                        step="1"
                        value={holdingQty}
                        onChange={(e) => setHoldingQty(e.target.value)}
                        placeholder="e.g. 10"
                        required
                        className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-500"
                      />
                    </div>

                    <div>
                      <label htmlFor="manual-avgprice-input" className="block text-[10px] font-mono uppercase text-slate-500 mb-1">
                        Avg Buy Price (INR)
                      </label>
                      <input
                        id="manual-avgprice-input"
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={holdingAvgPrice}
                        onChange={(e) => setHoldingAvgPrice(e.target.value)}
                        placeholder="e.g. 2450"
                        required
                        className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-500"
                      />
                    </div>

                    <Button type="submit" variant="primary" size="sm" loading={savingHolding} className="w-full">
                      Add Holding
                    </Button>
                  </form>
                </Card>
              )}

              {!isManual && (
                <div className="p-3.5 rounded-xl bg-purple-50 border border-purple-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <span className="text-purple-800">
                    Paper trading positions are modified exclusively through simulated BUY / SELL orders with audited cash settlement.
                  </span>
                  <Link to="/paper-trading" className="font-mono text-purple-700 hover:text-purple-900 underline shrink-0">
                    Go to Paper Trading Desk →
                  </Link>
                </div>
              )}

              <Card className="p-5 bg-white border-slate-200">
                {loadingDetails && !activePortfolio ? (
                  <div className="text-xs font-mono text-slate-500 py-6 text-center">Loading holdings...</div>
                ) : activePortfolio.holdings?.length === 0 ? (
                  <EmptyState
                    title="No Holdings in This Portfolio"
                    description={
                      isManual
                        ? 'Use the form above to add equities manually.'
                        : 'Place your first simulated paper BUY order on the Paper Trading Desk.'
                    }
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-mono uppercase text-[10px]">
                          <th className="py-2.5 px-3">Symbol</th>
                          <th className="py-2.5 px-3 text-right">Qty</th>
                          <th className="py-2.5 px-3 text-right">Avg Cost</th>
                          <th className="py-2.5 px-3 text-right">Latest 1D Price</th>
                          <th className="py-2.5 px-3 text-right">Market Value</th>
                          <th className="py-2.5 px-3 text-right">Unrealized P&L</th>
                          <th className="py-2.5 px-3 text-right">Weight</th>
                          {isManual && !isArchived && <th className="py-2.5 px-3 text-right">Actions</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {activePortfolio.holdings.map((h) => {
                          const pMeta = getPriceStatusMeta(h.priceStatus);
                          const isRowEditing = editingHoldingId === h.id;
                          return (
                            <tr key={h.id} className="hover:bg-slate-50 transition-colors">
                              <td className="py-3 px-3">
                                <Link
                                  to={`/stocks/${encodeURIComponent(h.symbol)}?exchange=${h.exchange || 'NSE'}`}
                                  className="font-mono font-bold text-slate-900 hover:text-blue-600 inline-flex items-center gap-1"
                                >
                                  <span>{h.symbol}</span>
                                  <ExternalLink className="w-3 h-3 text-slate-400" />
                                </Link>
                                <div className="text-[10px] text-slate-500 truncate max-w-[160px]">
                                  {h.sector || 'Unclassified'}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-right font-mono text-slate-900">
                                {isRowEditing ? (
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={editQty}
                                    onChange={(e) => setEditQty(e.target.value)}
                                    className="w-20 px-2 py-1 rounded bg-white border border-blue-500 text-right text-slate-900"
                                  />
                                ) : (
                                  h.quantity
                                )}
                              </td>
                              <td className="py-3 px-3 text-right font-mono text-slate-700">
                                {isRowEditing ? (
                                  <input
                                    type="number"
                                    min="0.01"
                                    step="0.01"
                                    value={editPrice}
                                    onChange={(e) => setEditPrice(e.target.value)}
                                    className="w-24 px-2 py-1 rounded bg-white border border-blue-500 text-right text-slate-900"
                                  />
                                ) : (
                                  formatInr(h.averageBuyPrice)
                                )}
                              </td>
                              <td className="py-3 px-3 text-right font-mono">
                                <div className="text-slate-900">{formatInr(h.latestPrice)}</div>
                                <div className="mt-0.5 flex justify-end items-center gap-1">
                                  <Badge variant={pMeta.variant} size="sm">{pMeta.label}</Badge>
                                  {h.priceAsOf && (
                                    <span className="text-[10px] text-slate-500">{formatShortDate(h.priceAsOf)}</span>
                                  )}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-right font-mono font-semibold text-slate-900">
                                {formatInr(h.currentValue)}
                              </td>
                              <td className="py-3 px-3 text-right font-mono">
                                <div className={(h.unrealizedPnl ?? 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                                  {formatInr(h.unrealizedPnl, { signed: true })}
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {formatPct(h.unrealizedPnlPct)}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-right font-mono text-slate-700">
                                {h.weightPct !== null ? formatPct(h.weightPct, { signed: false }) : 'N/A'}
                              </td>
                              {isManual && !isArchived && (
                                <td className="py-3 px-3 text-right">
                                  {isRowEditing ? (
                                    <div className="flex justify-end gap-1">
                                      <Button size="sm" variant="primary" onClick={() => handleSaveEditHolding(h.id)}>
                                        Save
                                      </Button>
                                      <Button size="sm" variant="ghost" onClick={() => setEditingHoldingId(null)}>
                                        Cancel
                                      </Button>
                                    </div>
                                  ) : (
                                    <div className="flex justify-end gap-1">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingHoldingId(h.id);
                                          setEditQty(String(h.quantity));
                                          setEditPrice(String(h.averageBuyPrice));
                                        }}
                                        aria-label={`Edit ${h.symbol}`}
                                        className="p-1.5 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-100"
                                      >
                                        <Pencil className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveHolding(h.id)}
                                        aria-label={`Remove ${h.symbol}`}
                                        className="p-1.5 rounded text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
          )}

          {activeTab === 'analytics' && (
            <div className="space-y-6">
              <PortfolioEquityChart
                analytics={analytics}
                range={analyticsRange}
                onRangeChange={handleRangeChange}
                loading={loadingAnalytics}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Card className="p-5 bg-white border-slate-200 space-y-3">
                  <h3 className="text-xs font-mono uppercase text-emerald-700 font-bold">
                    Top Gainers (Unrealized P&L)
                  </h3>
                  {!analytics?.topGainers?.length ? (
                    <p className="text-xs text-slate-500 font-mono">No positive-return holdings currently.</p>
                  ) : (
                    <div className="space-y-2">
                      {analytics.topGainers.map((item) => (
                        <div key={item.holdingId} className="flex items-center justify-between text-xs p-2.5 rounded-lg bg-emerald-50/50 border border-emerald-200/70">
                          <div>
                            <span className="font-mono font-bold text-slate-900">{item.symbol}</span>
                            <span className="text-slate-500 ml-2">{item.quantity} shares</span>
                          </div>
                          <div className="text-right font-mono text-emerald-600 font-semibold">
                            {formatInr(item.unrealizedPnl, { signed: true })} ({formatPct(item.unrealizedPnlPct)})
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                <Card className="p-5 bg-white border-slate-200 space-y-3">
                  <h3 className="text-xs font-mono uppercase text-rose-700 font-bold">
                    Top Laggards (Unrealized P&L)
                  </h3>
                  {!analytics?.topLosers?.length ? (
                    <p className="text-xs text-slate-500 font-mono">No negative-return holdings currently.</p>
                  ) : (
                    <div className="space-y-2">
                      {analytics.topLosers.map((item) => (
                        <div key={item.holdingId} className="flex items-center justify-between text-xs p-2.5 rounded-lg bg-rose-50/50 border border-rose-200/70">
                          <div>
                            <span className="font-mono font-bold text-slate-900">{item.symbol}</span>
                            <span className="text-slate-500 ml-2">{item.quantity} shares</span>
                          </div>
                          <div className="text-right font-mono text-rose-600 font-semibold">
                            {formatInr(item.unrealizedPnl, { signed: true })} ({formatPct(item.unrealizedPnlPct)})
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>
            </div>
          )}

          {activeTab === 'risk' && (
            <PortfolioRiskPanel risk={risk} loading={loadingRisk} />
          )}
        </>
      )}

      <CreatePortfolioModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        onSubmit={handleCreateOrEdit}
        initialPortfolio={editingPortfolio}
      />
    </div>
  );
}
