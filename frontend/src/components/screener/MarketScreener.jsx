import React, { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  TrendingUp,
  TrendingDown,
  Minus,
  Search,
  ChevronRight,
  Database,
  AlertCircle,
} from 'lucide-react';
import { Card, Button, Badge, EmptyState } from '../ui';
import { derivePriceStance, filterAndSortScreenerStocks } from '../../utils/screener';

function formatInr(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return null;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(val));
}

/**
 * Quantitative Market Screener Component
 * Filters and ranks catalog instruments strictly by persisted EOD OHLCV price action
 * (`latestCandle`) attached by GET /api/stocks. Never fabricates prices or signals.
 */
export default function MarketScreener({ stocks = [], loading = false }) {
  const navigate = useNavigate();

  // Authentic Screener Filter States
  const [search, setSearch] = useState('');
  const [exchange, setExchange] = useState('ALL');
  const [moveFilter, setMoveFilter] = useState('ALL'); // ALL, GAINERS, LOSERS, STRONG_GAINERS, STRONG_DECLINERS, NO_DATA
  const [dataStatus, setDataStatus] = useState('ALL'); // ALL, WITH_EOD, MISSING_EOD
  const [sortBy, setSortBy] = useState('changePct_desc');

  const screenedStocks = useMemo(
    () =>
      filterAndSortScreenerStocks(stocks, {
        search,
        exchange,
        moveFilter,
        dataStatus,
        sortBy,
      }),
    [stocks, search, exchange, moveFilter, dataStatus, sortBy]
  );

  const resetFilters = () => {
    setSearch('');
    setExchange('ALL');
    setMoveFilter('ALL');
    setDataStatus('ALL');
    setSortBy('changePct_desc');
  };

  const hasActiveFilters =
    Boolean(search) ||
    exchange !== 'ALL' ||
    moveFilter !== 'ALL' ||
    dataStatus !== 'ALL' ||
    sortBy !== 'changePct_desc';

  return (
    <div className="space-y-6">
      {/* ------------------------------------------------------------- */}
      {/* Authentic Filter Controls Bar                                 */}
      {/* ------------------------------------------------------------- */}
      <Card className="p-4 sm:p-5 bg-white border border-slate-200 space-y-4">
        <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Filter screener by symbol or company name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-4 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Exchange Filter"
              value={exchange}
              onChange={(e) => setExchange(e.target.value)}
              className="bg-white border border-slate-300 text-xs sm:text-sm rounded-lg px-3 py-2 text-slate-800 focus:outline-none focus:border-blue-500"
            >
              <option value="ALL">All Exchanges</option>
              <option value="NSE">NSE Only</option>
              <option value="BSE">BSE Only</option>
            </select>

            <select
              aria-label="Daily Price Move Filter"
              value={moveFilter}
              onChange={(e) => setMoveFilter(e.target.value)}
              className="bg-white border border-slate-300 text-xs sm:text-sm rounded-lg px-3 py-2 text-slate-800 focus:outline-none focus:border-blue-500"
            >
              <option value="ALL">All Price Moves</option>
              <option value="GAINERS">Advancing (1D &gt; 0%)</option>
              <option value="STRONG_GAINERS">Strong Gainers (≥ +2%)</option>
              <option value="LOSERS">Declining (1D &lt; 0%)</option>
              <option value="STRONG_DECLINERS">Sharp Decliners (≤ -2%)</option>
              <option value="NO_DATA">No EOD Candles</option>
            </select>

            <select
              aria-label="Candle Availability Filter"
              value={dataStatus}
              onChange={(e) => setDataStatus(e.target.value)}
              className="bg-white border border-slate-300 text-xs sm:text-sm rounded-lg px-3 py-2 text-slate-800 focus:outline-none focus:border-blue-500"
            >
              <option value="ALL">All Coverage</option>
              <option value="WITH_EOD">Verified EOD Close Only</option>
              <option value="MISSING_EOD">Pending Ingestion</option>
            </select>

            <select
              aria-label="Sort Screener Results"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="bg-white border border-slate-300 text-xs sm:text-sm rounded-lg px-3 py-2 text-slate-800 focus:outline-none focus:border-blue-500"
            >
              <option value="changePct_desc">Sort: Top 1D Gainers</option>
              <option value="changePct_asc">Sort: Top 1D Losers</option>
              <option value="close_desc">Sort: Highest Close (₹)</option>
              <option value="volume_desc">Sort: Highest Volume</option>
              <option value="symbol_asc">Sort: Symbol (A-Z)</option>
            </select>

            {hasActiveFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={resetFilters}
                className="text-xs text-slate-500 hover:text-slate-900"
              >
                Reset
              </Button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 pt-2 border-t border-slate-200">
          <span className="flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-blue-600" />
            Screening {screenedStocks.length} of {stocks.length} catalog instruments on persisted 1D OHLCV bars
          </span>
          <span>Click any card for 10 Technical Indicators &amp; Multi-Horizon ML Forecast</span>
        </div>
      </Card>

      {/* ------------------------------------------------------------- */}
      {/* Screener Results Grid                                         */}
      {/* ------------------------------------------------------------- */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Card key={i} className="p-4 bg-white animate-pulse h-48 border border-slate-200" />
          ))}
        </div>
      ) : screenedStocks.length === 0 ? (
        <EmptyState
          title="No Matching Screener Instruments"
          description="Try loosening your price move filters, exchange selection, or search query."
          actionLabel={hasActiveFilters ? 'Clear Screener Filters' : undefined}
          onAction={hasActiveFilters ? resetFilters : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {screenedStocks.map((stock) => {
            const lc = stock.latestCandle || null;
            const stance = derivePriceStance(stock);
            const isAdv = stance === 'ADVANCING';
            const isDec = stance === 'DECLINING';
            const formattedClose = formatInr(lc?.close);
            const exCode = stock.exchange?.code || 'NSE';

            return (
              <Card
                key={stock.id || `${stock.symbol}-${exCode}`}
                onClick={() =>
                  navigate(`/stocks/${encodeURIComponent(stock.symbol)}?exchange=${exCode}`)
                }
                className="p-4 sm:p-5 bg-white border border-slate-200 hover:border-blue-300 hover:shadow-md transition-all cursor-pointer group flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-base font-mono text-slate-900 group-hover:text-blue-600 transition-colors">
                          {stock.symbol}
                        </span>
                        <Badge variant={exCode === 'NSE' ? 'info' : 'purple'} size="xs">
                          {exCode}
                        </Badge>
                      </div>
                      <p className="text-xs text-slate-500 line-clamp-1 mt-0.5">
                        {stock.companyName || 'Equities Segment'}
                      </p>
                    </div>

                    <Badge
                      variant={isAdv ? 'success' : isDec ? 'danger' : 'neutral'}
                      size="xs"
                      className="flex items-center gap-1 font-mono font-semibold"
                    >
                      {isAdv ? (
                        <TrendingUp className="w-3 h-3" />
                      ) : isDec ? (
                        <TrendingDown className="w-3 h-3" />
                      ) : (
                        <Minus className="w-3 h-3" />
                      )}
                      {stance}
                    </Badge>
                  </div>

                  {/* Verified EOD Telemetry */}
                  <div className="mt-4 pt-3 border-t border-slate-200 space-y-2 text-xs font-mono">
                    {lc && formattedClose ? (
                      <>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500">Last EOD Close:</span>
                          <span className="font-semibold text-slate-900 tabular-nums">
                            {formattedClose}
                          </span>
                        </div>

                        <div className="flex items-center justify-between">
                          <span className="text-slate-500">1D Change:</span>
                          <span
                            className={`font-semibold tabular-nums ${
                              isAdv
                                ? 'text-emerald-600'
                                : isDec
                                ? 'text-rose-600'
                                : 'text-slate-700'
                            }`}
                          >
                            {Number(lc.change) > 0 ? '+' : ''}
                            {Number(lc.change).toFixed(2)} ({Number(lc.changePct) > 0 ? '+' : ''}
                            {Number(lc.changePct).toFixed(2)}%)
                          </span>
                        </div>

                        <div className="flex items-center justify-between">
                          <span className="text-slate-500">Volume:</span>
                          <span className="text-slate-700 tabular-nums">
                            {lc.volume !== null && lc.volume !== undefined
                              ? Number(lc.volume).toLocaleString('en-IN')
                              : '—'}
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-500">Bar Date:</span>
                          <span className="text-slate-500">
                            {lc.timestamp ? String(lc.timestamp).split('T')[0] : '—'}
                            {lc.candleCompleteness ? ` • ${lc.candleCompleteness}` : ''}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center gap-2 py-2 text-amber-700 text-[11px]">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>No persisted 1D OHLCV candles yet for this symbol.</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 group-hover:text-blue-600 transition-colors">
                  <span>Inspect Indicators &amp; ML Forecast</span>
                  <ChevronRight className="w-4 h-4 transform group-hover:translate-x-1 transition-transform text-blue-600" />
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
