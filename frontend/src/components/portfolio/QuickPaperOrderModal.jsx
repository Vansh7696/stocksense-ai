import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { X, Wallet, AlertTriangle, CheckCircle2, ArrowRight } from 'lucide-react';
import { Button, Badge } from '../ui';
import {
  listPortfoliosApi,
  createPortfolioApi,
  executePaperOrderApi,
} from '../../services/api';
import { formatInr, formatShortDate } from '../../utils/portfolio';

export default function QuickPaperOrderModal({ isOpen, onClose, stock }) {
  const [paperPortfolios, setPaperPortfolios] = useState([]);
  const [selectedPortfolioId, setSelectedPortfolioId] = useState('');
  const [side, setSide] = useState('BUY');
  const [quantity, setQuantity] = useState(1);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLoading(true);
    setError(null);
    setResult(null);

    listPortfoliosApi(false)
      .then((res) => {
        if (!active) return;
        const list = (res?.data?.portfolios || []).filter((p) => p.portfolioType === 'PAPER_TRADING');
        setPaperPortfolios(list);
        if (list.length > 0) {
          const def = list.find((p) => p.isDefault) || list[0];
          setSelectedPortfolioId(def.id);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || 'Unable to load paper trading portfolios.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isOpen]);

  if (!isOpen || !stock) return null;

  const latestClose = stock?.latestCandle?.close ? Number(stock.latestCandle.close) : null;
  const priceTs = stock?.latestCandle?.timestamp || null;
  const estimatedValue = latestClose && Number.isInteger(Number(quantity)) && Number(quantity) > 0
    ? latestClose * Number(quantity)
    : null;

  const handleQuickCreatePaper = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await createPortfolioApi({
        name: 'Paper Trading Portfolio',
        portfolioType: 'PAPER_TRADING',
        isDefault: true,
      });
      const created = res?.data?.portfolio;
      if (created) {
        setPaperPortfolios((prev) => [created, ...prev]);
        setSelectedPortfolioId(created.id);
      }
    } catch (err) {
      setError(err?.message || 'Could not create paper portfolio.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExecute = async (e) => {
    e.preventDefault();
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      setError('Quantity must be a positive whole number of shares.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const idemKey = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `quick-${Date.now()}`;
      const res = await executePaperOrderApi(
        {
          portfolioId: selectedPortfolioId,
          symbol: stock.symbol,
          exchange: stock.exchange?.code || 'NSE',
          side,
          orderType: 'MARKET',
          quantity: qty,
        },
        idemKey
      );
      setResult(res?.data?.order || null);
    } catch (err) {
      setError(err?.message || 'Simulated order failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Quick Paper Trade ${stock.symbol}`}
    >
      <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2">
            <Wallet className="w-5 h-5 text-purple-600" />
            <h2 className="text-base font-bold text-slate-900">
              Simulate Paper Order — {stock.symbol}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick paper order modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="p-3 rounded-xl bg-purple-50 border border-purple-200 text-[11px] text-purple-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-purple-600 shrink-0 mt-0.5" />
            <span>
              Simulated EOD (1D) close execution only — virtual cash, zero live broker routing.
            </span>
          </div>

          <div className="flex items-center justify-between text-xs font-mono p-3 rounded-xl bg-slate-50 border border-slate-200">
            <div>
              <div className="text-slate-500 text-[10px]">REFERENCE 1D CLOSE</div>
              <div className="text-slate-900 font-bold text-sm mt-0.5">
                {latestClose !== null ? formatInr(latestClose) : 'UNAVAILABLE'}
              </div>
            </div>
            <div className="text-right">
              <div className="text-slate-500 text-[10px]">PRICE AS OF</div>
              <div className="text-slate-700 mt-0.5">{formatShortDate(priceTs)}</div>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}

          {result ? (
            <div className="space-y-3">
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs space-y-1.5">
                <div className="flex items-center gap-2 text-emerald-700 font-bold">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Simulated {result.side} Executed</span>
                </div>
                <div className="text-slate-700 font-mono">
                  {result.quantity} {result.symbol} @ {formatInr(result.executedPrice)} = {formatInr(result.totalValue)}
                </div>
              </div>
              <div className="flex items-center justify-between">
                <Link
                  to="/paper-trading"
                  className="text-xs font-mono text-blue-600 hover:text-blue-700 flex items-center gap-1"
                >
                  <span>Open Full Paper Trading Desk</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
                <Button type="button" variant="primary" size="sm" onClick={onClose}>
                  Done
                </Button>
              </div>
            </div>
          ) : loading ? (
            <div className="text-xs font-mono text-slate-500 py-4 text-center">
              Loading paper trading portfolios...
            </div>
          ) : paperPortfolios.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-center space-y-3">
              <p className="text-xs text-slate-600">
                No active PAPER_TRADING portfolio found yet.
              </p>
              <Button type="button" variant="primary" size="sm" onClick={handleQuickCreatePaper} loading={submitting}>
                Create Paper Portfolio (₹10,00,000 Virtual Cash)
              </Button>
            </div>
          ) : (
            <form onSubmit={handleExecute} className="space-y-4">
              <div>
                <label className="block text-xs font-mono uppercase text-slate-500 mb-1">
                  Target Paper Portfolio
                </label>
                <select
                  value={selectedPortfolioId}
                  onChange={(e) => setSelectedPortfolioId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-blue-500"
                >
                  {paperPortfolios.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — Cash: {formatInr(p.cashBalance)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-mono uppercase text-slate-500 mb-1">Side</label>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200">
                    {['BUY', 'SELL'].map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setSide(opt)}
                        className={`py-1.5 rounded text-xs font-mono font-bold transition-colors ${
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
                  <label htmlFor="quick-paper-qty" className="block text-xs font-mono uppercase text-slate-500 mb-1">
                    Shares (Integer)
                  </label>
                  <input
                    id="quick-paper-qty"
                    type="number"
                    min="1"
                    step="1"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono text-slate-900 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-xs font-mono pt-1">
                <span className="text-slate-500">Estimated EOD Value</span>
                <Badge variant="neutral" size="sm">
                  {estimatedValue !== null ? formatInr(estimatedValue) : 'Ref Price Needed'}
                </Badge>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" loading={submitting}>
                  Submit Simulated {side}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
