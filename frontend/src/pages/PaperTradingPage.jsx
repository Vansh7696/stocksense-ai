import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  Wallet,
  Plus,
  Search,
  AlertTriangle,
  History,
  BookOpen,
  ArrowUpDown,
  ExternalLink,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { Card, Badge, Button, EmptyState } from '../components/ui';
import { CreatePortfolioModal } from '../components/portfolio';
import {
  listPortfoliosApi,
  createPortfolioApi,
  adjustVirtualCashApi,
  executePaperOrderApi,
  listPaperOrdersApi,
  listVirtualCashLedgerApi,
  searchStocks,
  getStockPrices,
} from '../services/api';
import {
  formatInr,
  formatPct,
  formatDateTimeIst,
  formatShortDate,
  getLedgerEntryMeta,
  getPriceStatusMeta,
} from '../utils/portfolio';

export default function PaperTradingPage() {
  const [paperPortfolios, setPaperPortfolios] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [activePortfolio, setActivePortfolio] = useState(null);
  const [orders, setOrders] = useState([]);
  const [ledger, setLedger] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  // Create paper portfolio modal
  const [createOpen, setCreateOpen] = useState(false);

  // Order Ticket state
  const [symbolInput, setSymbolInput] = useState('');
  const [selectedStock, setSelectedStock] = useState(null);
  const [suggestions, setSuggestions] = useState([]);
  const [searchingStocks, setSearchingStocks] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);
  const [side, setSide] = useState('BUY');
  const [quantity, setQuantity] = useState('10');
  const [submittingOrder, setSubmittingOrder] = useState(false);

  const searchContainerRef = useRef(null);
  const searchTimerRef = useRef(null);
  const searchSeqRef = useRef(0);
  const priceSeqRef = useRef(0);

  // Cash adjustment state
  const [cashAction, setCashAction] = useState('TOPUP');
  const [cashAmount, setCashAmount] = useState('');
  const [adjustingCash, setAdjustingCash] = useState(false);

  // Active sub-table tab & per-portfolio cache tracking
  const [historyTab, setHistoryTab] = useState('orders');
  const historyCacheRef = useRef({ portfolioId: null, ordersDirty: true, ledgerDirty: true });

  const syncPaperPortfolioState = useCallback((updatedPortfolio) => {
    if (!updatedPortfolio) return;
    setPaperPortfolios((prev) => {
      const exists = prev.some((p) => p.id === updatedPortfolio.id);
      return exists
        ? prev.map((p) => (p.id === updatedPortfolio.id ? updatedPortfolio : p))
        : [updatedPortfolio, ...prev];
    });
    setActivePortfolio(updatedPortfolio);
    setSelectedId(updatedPortfolio.id);
  }, []);

  const loadOrders = useCallback(async (pid) => {
    if (!pid) return;
    const ordersRes = await listPaperOrdersApi({ portfolioId: pid, limit: 25, page: 1 });
    setOrders(ordersRes?.data?.orders || []);
    if (historyCacheRef.current.portfolioId === pid) {
      historyCacheRef.current.ordersDirty = false;
    } else {
      historyCacheRef.current = { portfolioId: pid, ordersDirty: false, ledgerDirty: true };
    }
  }, []);

  const loadLedger = useCallback(async (pid) => {
    if (!pid) return;
    const ledgerRes = await listVirtualCashLedgerApi({ portfolioId: pid, limit: 50, page: 1 });
    setLedger(ledgerRes?.data?.entries || []);
    if (historyCacheRef.current.portfolioId === pid) {
      historyCacheRef.current.ledgerDirty = false;
    } else {
      historyCacheRef.current = { portfolioId: pid, ordersDirty: true, ledgerDirty: false };
    }
  }, []);

  const loadPaperPortfolios = useCallback(async (preferId = null) => {
    setLoading(true);
    setError(null);
    try {
      const res = await listPortfoliosApi(false);
      const list = (res?.data?.portfolios || []).filter((p) => p.portfolioType === 'PAPER_TRADING');
      setPaperPortfolios(list);
      if (list.length === 0) {
        setSelectedId('');
        setActivePortfolio(null);
        setOrders([]);
        setLedger([]);
        return;
      }
      const nextPortfolio =
        (preferId && list.find((p) => p.id === preferId)) ||
        (selectedId && list.find((p) => p.id === selectedId)) ||
        list.find((p) => p.isDefault) ||
        list[0];
      setSelectedId(nextPortfolio.id);
      setActivePortfolio(nextPortfolio);
      historyCacheRef.current = { portfolioId: nextPortfolio.id, ordersDirty: true, ledgerDirty: true };
      if (historyTab === 'ledger') {
        await loadLedger(nextPortfolio.id);
      } else {
        await loadOrders(nextPortfolio.id);
      }
    } catch (err) {
      setError(err?.message || 'Unable to load paper trading accounts.');
    } finally {
      setLoading(false);
    }
  }, [historyTab, loadLedger, loadOrders, selectedId]);

  useEffect(() => {
    loadPaperPortfolios();
  }, []);

  const handleSelectPortfolio = async (pid) => {
    setSelectedId(pid);
    const match = paperPortfolios.find((p) => p.id === pid) || null;
    if (match) setActivePortfolio(match);
    historyCacheRef.current = { portfolioId: pid, ordersDirty: true, ledgerDirty: true };
    try {
      if (historyTab === 'ledger') {
        await loadLedger(pid);
      } else {
        await loadOrders(pid);
      }
    } catch (err) {
      setError(err?.message || 'Unable to load paper portfolio details.');
    }
  };

  const handleHistoryTabChange = async (nextTab) => {
    setHistoryTab(nextTab);
    if (!selectedId) return;
    try {
      if (nextTab === 'orders' && (historyCacheRef.current.portfolioId !== selectedId || historyCacheRef.current.ordersDirty)) {
        await loadOrders(selectedId);
      } else if (nextTab === 'ledger' && (historyCacheRef.current.portfolioId !== selectedId || historyCacheRef.current.ledgerDirty)) {
        await loadLedger(selectedId);
      }
    } catch (err) {
      setError(err?.message || 'Unable to refresh portfolio history.');
    }
  };

  useEffect(() => {
    const handleOutside = (event) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(event.target)) {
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

  const handleSearchStock = (val) => {
    const clean = val.toUpperCase();
    setSymbolInput(clean);
    setSelectedStock(null);
    setSearchError(null);
    priceSeqRef.current += 1;
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);

    const trimmed = clean.trim();
    if (!trimmed) {
      searchSeqRef.current += 1;
      setSuggestions([]);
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
        setSuggestions(matches);
      } catch (err) {
        if (seq !== searchSeqRef.current) return;
        setSuggestions([]);
        setSearchError(err?.message || 'Unable to search stocks.');
      } finally {
        if (seq === searchSeqRef.current) {
          setSearchingStocks(false);
        }
      }
    }, 150);
  };

  const handlePickStock = async (stk) => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchSeqRef.current += 1;
    setSymbolInput(stk.symbol);
    setSuggestions([]);
    setSearchError(null);
    setSearchingStocks(false);
    setSearchDropdownOpen(false);

    const priceSeq = ++priceSeqRef.current;
    setSelectedStock({
      ...stk,
      latestCandle: null,
      priceLoading: true,
      priceError: null,
    });

    try {
      const res = await getStockPrices(stk.id || stk.symbol, {
        ...(stk.exchange?.code ? { exchange: stk.exchange.code } : {}),
        interval: '1D',
        limit: 1,
        latest: 'true',
      });
      if (priceSeq !== priceSeqRef.current) return;
      const candles = Array.isArray(res?.data?.candles) ? res.data.candles : [];
      const latestCandle = candles.length > 0 ? candles[candles.length - 1] : null;
      setSelectedStock({
        ...stk,
        latestCandle,
        priceLoading: false,
        priceError: null,
      });
    } catch (err) {
      if (priceSeq !== priceSeqRef.current) return;
      setSelectedStock({
        ...stk,
        latestCandle: null,
        priceLoading: false,
        priceError: err?.message || 'Unable to fetch latest 1D close preview.',
      });
    }
  };

  const handleSubmitOrder = async (e) => {
    e.preventDefault();
    if (!selectedId || !symbolInput.trim()) return;
    const qtyNum = Number(quantity);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      setError('Order quantity must be a positive whole-share integer.');
      return;
    }

    setSubmittingOrder(true);
    setError(null);
    setFeedback(null);

    try {
      const idemKey = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `paper-${Date.now()}`;
      const res = await executePaperOrderApi(
        {
          portfolioId: selectedId,
          symbol: selectedStock?.symbol || symbolInput.trim(),
          exchange: selectedStock?.exchange?.code || 'NSE',
          side,
          orderType: 'MARKET',
          quantity: qtyNum,
        },
        idemKey
      );
      const ord = res?.data?.order;
      const updatedPort = res?.data?.portfolio;
      syncPaperPortfolioState(updatedPort);
      setFeedback({
        type: 'success',
        text: `Simulated ${ord?.side} ${ord?.quantity} ${ord?.symbol} @ ${formatInr(ord?.executedPrice)} (${formatInr(ord?.totalValue)}) executed cleanly.`,
      });
      if (ord) {
        setOrders((prev) => [ord, ...prev.filter((o) => o.id !== ord.id)]);
      }
      historyCacheRef.current = { portfolioId: selectedId, ordersDirty: false, ledgerDirty: true };
      if (historyTab === 'ledger') {
        await loadLedger(selectedId);
      }
    } catch (err) {
      setError(err?.message || 'Simulated paper order was rejected.');
      const rejOrd = err?.details?.rejectedOrder;
      if (rejOrd) {
        setOrders((prev) => [rejOrd, ...prev.filter((o) => o.id !== rejOrd.id)]);
      } else if (historyTab === 'orders') {
        await loadOrders(selectedId).catch(() => {});
      }
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleCashAdjustment = async (e) => {
    e.preventDefault();
    const amt = Number(cashAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('Cash adjustment amount must be positive.');
      return;
    }
    setAdjustingCash(true);
    setError(null);
    try {
      const res = await adjustVirtualCashApi(selectedId, { action: cashAction, amount: amt });
      syncPaperPortfolioState(res?.data?.portfolio);
      setCashAmount('');
      setFeedback({
        type: 'success',
        text: `Virtual cash ${cashAction.toLowerCase()} of ${formatInr(amt)} recorded on ledger.`,
      });
      historyCacheRef.current.ledgerDirty = true;
      if (historyTab === 'ledger') {
        await loadLedger(selectedId);
      }
    } catch (err) {
      setError(err?.message || 'Unable to adjust virtual cash.');
    } finally {
      setAdjustingCash(false);
    }
  };

  const parsedLatestClose =
    selectedStock?.latestCandle?.close !== null && selectedStock?.latestCandle?.close !== undefined
      ? Number(selectedStock.latestCandle.close)
      : null;
  const latestClose =
    parsedLatestClose !== null && Number.isFinite(parsedLatestClose) && parsedLatestClose > 0
      ? parsedLatestClose
      : null;
  const estOrderTotal = latestClose && Number.isInteger(Number(quantity)) && Number(quantity) > 0
    ? latestClose * Number(quantity)
    : null;

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
              <Wallet className="w-6 h-6 text-purple-600" />
              <span>Virtual Paper Trading Desk</span>
            </h1>
            <Badge variant="purple" size="sm" dot>
              SIMULATED 1D EOD CLOSE ONLY
            </Badge>
          </div>
          <p className="text-xs text-slate-500 mt-1 font-mono">
            Practice equity allocation using persisted closing market data, ₹10,00,000 starting virtual cash & auditable cash ledgers.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => setCreateOpen(true)}
            className="gap-1.5 text-xs font-mono"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Paper Account</span>
          </Button>
          <Link
            to="/portfolio"
            className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-700 hover:text-slate-900 hover:bg-slate-50 transition-colors"
          >
            Portfolio Analytics →
          </Link>
        </div>
      </div>

      {/* Prominent Simulation Disclosure */}
      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <div>
          <strong>Simulated EOD Market Execution Disclosure:</strong> Orders execute atomically at the latest verified persisted{' '}
          <code className="px-1 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold">1D</code> close price only (whole shares, MARKET orders). Stocks missing fresh closes are rejected with zero price fabrication and zero real broker routing.
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      {loading ? (
        <Card className="p-8 text-center text-xs font-mono text-slate-500">
          Loading paper trading accounts...
        </Card>
      ) : paperPortfolios.length === 0 ? (
        <Card className="p-8">
          <EmptyState
            title="No Paper Trading Account Found"
            description="Launch a simulated portfolio funded with ₹10,00,000.00 in virtual INR cash and an auditable order & cash ledger."
            action={
              <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                Create Paper Trading Account (₹10,00,000)
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          {/* Account Switcher & Balance Summary */}
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-3">
            <Card className="p-4 bg-white border-slate-200 lg:col-span-2 flex flex-col justify-between gap-2">
              <label htmlFor="paper-account-select" className="text-[10px] font-mono uppercase text-slate-500">
                Active Paper Portfolio
              </label>
              <select
                id="paper-account-select"
                value={selectedId}
                onChange={(e) => handleSelectPortfolio(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-purple-500"
              >
                {paperPortfolios.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.isDefault ? '(Default)' : ''}
                  </option>
                ))}
              </select>
            </Card>

            <Card className="p-4 bg-white border-slate-200">
              <div className="text-[10px] font-mono uppercase text-slate-500">Available Virtual Cash</div>
              <div className="text-lg font-black font-mono text-slate-900 mt-1">
                {formatInr(activePortfolio?.cashBalance)}
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                Start: {formatInr(activePortfolio?.initialCashBalance)}
              </div>
            </Card>

            <Card className="p-4 bg-white border-slate-200">
              <div className="text-[10px] font-mono uppercase text-slate-500">Holdings Value</div>
              <div className="text-lg font-black font-mono text-slate-900 mt-1">
                {formatInr(activePortfolio?.summary?.holdingsMarketValue)}
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                Total Eq: {formatInr(activePortfolio?.summary?.currentValue)}
              </div>
            </Card>

            <Card className="p-4 bg-white border-slate-200">
              <div className="text-[10px] font-mono uppercase text-slate-500">Realized / Unrealized</div>
              <div className={`text-base font-black font-mono mt-1 ${(activePortfolio?.realizedPnl ?? 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                {formatInr(activePortfolio?.realizedPnl, { signed: true })}
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                Open: {formatInr(activePortfolio?.summary?.unrealizedPnl, { signed: true })}
              </div>
            </Card>
          </div>

          {/* Main Workspace: Order Ticket + Positions + Cash Manager */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Order Execution Ticket */}
            <Card className="p-5 bg-white border-slate-200 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 uppercase font-mono flex items-center gap-2">
                  <ArrowUpDown className="w-4 h-4 text-purple-600" />
                  <span>Simulated Order Ticket</span>
                </h2>
                <Badge variant="neutral" size="sm">MARKET 1D</Badge>
              </div>

              <form onSubmit={handleSubmitOrder} className="space-y-4">
                <div ref={searchContainerRef} className="relative">
                  <label htmlFor="paper-symbol-input" className="block text-[10px] font-mono uppercase text-slate-500 mb-1">
                    Stock Symbol
                  </label>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      id="paper-symbol-input"
                      type="text"
                      value={symbolInput}
                      onChange={(e) => handleSearchStock(e.target.value)}
                      onFocus={() => {
                        if (symbolInput.trim()) setSearchDropdownOpen(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setSearchDropdownOpen(false);
                      }}
                      placeholder="Search NSE/BSE symbol (e.g. RELIANCE)"
                      autoComplete="off"
                      required
                      className="w-full pl-8 pr-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900 placeholder-slate-400 focus:outline-none focus:border-purple-500"
                    />
                  </div>
                  {searchDropdownOpen && symbolInput.trim().length >= 1 && (
                    <div
                      data-testid="paper-stock-suggestions"
                      className="absolute z-20 mt-1 w-full rounded-lg bg-white border border-slate-200 shadow-lg max-h-48 overflow-y-auto"
                    >
                      {searchingStocks ? (
                        <div className="px-3 py-2 text-xs font-mono text-slate-500">Searching stocks...</div>
                      ) : searchError ? (
                        <div className="px-3 py-2 text-xs text-rose-600">{searchError}</div>
                      ) : suggestions.length === 0 ? (
                        <div className="px-3 py-2 text-xs font-mono text-slate-500">No matching stocks found.</div>
                      ) : (
                        suggestions.map((stk) => (
                          <button
                            key={stk.id}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handlePickStock(stk)}
                            className="w-full text-left px-3 py-2 text-xs hover:bg-slate-50 flex items-center justify-between border-b border-slate-100 last:border-b-0"
                          >
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="font-mono font-bold text-slate-900">{stk.symbol}</span>
                              <span className="text-[10px] font-mono px-1 py-0.2 rounded bg-slate-100 text-slate-600">
                                {stk.exchange?.code || 'NSE'}
                              </span>
                            </div>
                            <span className="text-[10px] text-slate-500 truncate ml-2">{stk.companyName}</span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {selectedStock && (
                  <div
                    data-testid="paper-price-preview"
                    className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="text-slate-500 text-[10px]">INDICATIVE 1D CLOSE</div>
                      {selectedStock.priceLoading ? (
                        <div className="text-slate-500 text-xs mt-0.5">Loading latest 1D close...</div>
                      ) : selectedStock.priceError ? (
                        <div className="text-rose-600 text-[11px] mt-0.5">{selectedStock.priceError}</div>
                      ) : (
                        <div className="text-slate-900 font-bold">
                          {latestClose !== null ? formatInr(latestClose) : 'UNAVAILABLE'}
                        </div>
                      )}
                    </div>
                    {!selectedStock.priceLoading && !selectedStock.priceError && (
                      <div className="text-right text-[10px] text-slate-500">
                        {selectedStock.latestCandle?.timestamp
                          ? formatShortDate(selectedStock.latestCandle.timestamp)
                          : 'No 1D close stored'}
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-500 mb-1">Side</label>
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200">
                      {['BUY', 'SELL'].map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setSide(opt)}
                          className={`py-1.5 rounded text-xs font-mono font-bold ${
                            side === opt
                              ? opt === 'BUY'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-rose-600 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="paper-qty-input" className="block text-[10px] font-mono uppercase text-slate-500 mb-1">
                      Quantity (Whole Shares)
                    </label>
                    <input
                      id="paper-qty-input"
                      type="number"
                      min="1"
                      step="1"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      required
                      className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900 focus:outline-none focus:border-purple-500"
                    />
                  </div>
                </div>

                {estOrderTotal !== null && (
                  <div data-testid="paper-order-estimate" className="space-y-0.5 pt-1">
                    <div className="flex justify-between items-center text-xs font-mono">
                      <span className="text-slate-500">Estimated Order Value (Indicative)</span>
                      <span className="text-slate-900 font-bold">{formatInr(estOrderTotal)}</span>
                    </div>
                    <p className="text-[10px] font-mono text-slate-500">
                      Pre-trade estimate from latest stored 1D close; final execution price is settled server-side.
                    </p>
                  </div>
                )}

                <Button type="submit" variant="primary" size="sm" loading={submittingOrder} className="w-full">
                  Execute Simulated {side}
                </Button>
              </form>

              {/* Cash Adjustment Micro-Panel */}
              <div className="pt-4 border-t border-slate-200 space-y-2.5">
                <div className="text-[10px] font-mono uppercase text-slate-500 font-bold">
                  Virtual Cash Top-Up / Withdrawal
                </div>
                <form onSubmit={handleCashAdjustment} className="flex gap-2">
                  <select
                    aria-label="Cash adjustment action"
                    value={cashAction}
                    onChange={(e) => setCashAction(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900"
                  >
                    <option value="TOPUP">TOPUP</option>
                    <option value="WITHDRAW">WITHDRAW</option>
                  </select>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={cashAmount}
                    onChange={(e) => setCashAmount(e.target.value)}
                    placeholder="Amount ₹"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900 placeholder-slate-400"
                  />
                  <Button type="submit" variant="secondary" size="sm" loading={adjustingCash}>
                    Apply
                  </Button>
                </form>
              </div>
            </Card>

            {/* Open Positions & History Tables */}
            <div className="lg:col-span-2 space-y-6">
              <Card className="p-5 bg-white border-slate-200 space-y-3">
                <h2 className="text-sm font-bold text-slate-900 uppercase font-mono">
                  Current Simulated Positions ({activePortfolio?.holdings?.length || 0})
                </h2>
                {!activePortfolio?.holdings?.length ? (
                  <p className="text-xs text-slate-500 font-mono">
                    No open simulated positions. Use the order ticket to place a simulated BUY order.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-mono uppercase text-[10px]">
                          <th className="py-2 pr-3">Symbol</th>
                          <th className="py-2 px-3 text-right">Qty</th>
                          <th className="py-2 px-3 text-right">Avg Cost</th>
                          <th className="py-2 px-3 text-right">1D Close</th>
                          <th className="py-2 px-3 text-right">Unrealized P&L</th>
                          <th className="py-2 pl-3 text-right">Trade</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {activePortfolio.holdings.map((h) => {
                          const pMeta = getPriceStatusMeta(h.priceStatus);
                          return (
                            <tr key={h.id} className="hover:bg-slate-50 transition-colors">
                              <td className="py-2.5 pr-3">
                                <Link
                                  to={`/stocks/${encodeURIComponent(h.symbol)}?exchange=${h.exchange || 'NSE'}`}
                                  className="font-mono font-bold text-slate-900 hover:text-blue-600 inline-flex items-center gap-1"
                                >
                                  <span>{h.symbol}</span>
                                  <ExternalLink className="w-3 h-3 text-slate-400" />
                                </Link>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-900">{h.quantity}</td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                                {formatInr(h.averageBuyPrice)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono">
                                <div className="text-slate-900">{formatInr(h.latestPrice)}</div>
                                <Badge variant={pMeta.variant} size="sm">{pMeta.label}</Badge>
                              </td>
                              <td className={`py-2.5 px-3 text-right font-mono font-semibold ${(h.unrealizedPnl ?? 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                {formatInr(h.unrealizedPnl, { signed: true })} ({formatPct(h.unrealizedPnlPct)})
                              </td>
                              <td className="py-2.5 pl-3 text-right">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => {
                                    setSymbolInput(h.symbol);
                                    setSelectedStock({ symbol: h.symbol, exchange: { code: h.exchange }, latestCandle: { close: h.latestPrice, timestamp: h.priceAsOf } });
                                    setSide('SELL');
                                    setQuantity(String(h.quantity));
                                  }}
                                >
                                  Prefill Sell
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>

              {/* Orders & Ledger Audit Tabs */}
              <Card className="p-5 bg-white border-slate-200 space-y-4">
                <div className="flex items-center gap-2 border-b border-slate-200 pb-2">
                  <button
                    type="button"
                    onClick={() => handleHistoryTabChange('orders')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold flex items-center gap-1.5 ${
                      historyTab === 'orders' ? 'bg-purple-600 text-white' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <History className="w-3.5 h-3.5" />
                    <span>Order Audit History ({orders.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleHistoryTabChange('ledger')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold flex items-center gap-1.5 ${
                      historyTab === 'ledger' ? 'bg-purple-600 text-white' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Virtual Cash Ledger ({ledger.length})</span>
                  </button>
                </div>

                {historyTab === 'orders' ? (
                  orders.length === 0 ? (
                    <p className="text-xs text-slate-500 font-mono">No simulated orders recorded yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-mono uppercase text-[10px]">
                            <th className="py-2 pr-3">Symbol</th>
                            <th className="py-2 px-3">Side / Qty</th>
                            <th className="py-2 px-3">Status</th>
                            <th className="py-2 px-3 text-right">Exec Price</th>
                            <th className="py-2 px-3 text-right">Total / Realized</th>
                            <th className="py-2 pl-3">Audit Detail</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {orders.map((ord) => (
                            <tr key={ord.id} className="hover:bg-slate-50">
                              <td className="py-2.5 pr-3 font-mono font-bold text-slate-900">{ord.symbol}</td>
                              <td className="py-2.5 px-3 font-mono">
                                <Badge variant={ord.side === 'BUY' ? 'success' : 'danger'} size="sm">
                                  {ord.side} {ord.quantity}
                                </Badge>
                              </td>
                              <td className="py-2.5 px-3">
                                <Badge variant={ord.status === 'EXECUTED' ? 'success' : 'warning'} size="sm">
                                  {ord.status}
                                </Badge>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                                {formatInr(ord.executedPrice)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono">
                                <div className="text-slate-900">{formatInr(ord.totalValue)}</div>
                                {ord.realizedPnl !== null && (
                                  <div className={ord.realizedPnl >= 0 ? 'text-emerald-600 text-[10px]' : 'text-rose-600 text-[10px]'}>
                                    P&L: {formatInr(ord.realizedPnl, { signed: true })}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 pl-3 text-[11px] text-slate-500">
                                {ord.status === 'REJECTED'
                                  ? ord.rejectionReason
                                  : `${ord.priceSource || '1D CLOSE'} • ${formatDateTimeIst(ord.executedAt)}`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                ) : ledger.length === 0 ? (
                  <p className="text-xs text-slate-500 font-mono">No ledger entries recorded.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-mono uppercase text-[10px]">
                          <th className="py-2 pr-3">Entry Type</th>
                          <th className="py-2 px-3 text-right">Amount</th>
                          <th className="py-2 px-3 text-right">Balance After</th>
                          <th className="py-2 px-3">Description</th>
                          <th className="py-2 pl-3">Timestamp</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {ledger.map((row) => {
                          const meta = getLedgerEntryMeta(row.entryType);
                          return (
                            <tr key={row.id} className="hover:bg-slate-50">
                              <td className="py-2.5 pr-3">
                                <Badge variant={meta.variant} size="sm">{meta.label}</Badge>
                              </td>
                              <td className={`py-2.5 px-3 text-right font-mono font-bold ${row.amount >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                {formatInr(row.amount, { signed: true })}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-900">
                                {formatInr(row.balanceAfter)}
                              </td>
                              <td className="py-2.5 px-3 text-slate-700">{row.description}</td>
                              <td className="py-2.5 pl-3 font-mono text-[11px] text-slate-500">
                                {formatDateTimeIst(row.createdAt)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
          </div>
        </>
      )}

      <CreatePortfolioModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        defaultType="PAPER_TRADING"
        allowTypeSelection={false}
        onSubmit={async (payload) => {
          const res = await createPortfolioApi({ ...payload, portfolioType: 'PAPER_TRADING' });
          const created = res?.data?.portfolio;
          setFeedback({
            type: 'success',
            text: `Created Paper Trading account "${created?.name}" with ₹10,00,000 virtual cash.`,
          });
          setOrders([]);
          setLedger([]);
          historyCacheRef.current = { portfolioId: created?.id || null, ordersDirty: false, ledgerDirty: true };
          syncPaperPortfolioState(created);
          if (created?.id && historyTab === 'ledger') {
            await loadLedger(created.id);
          }
        }}
      />
    </div>
  );
}
