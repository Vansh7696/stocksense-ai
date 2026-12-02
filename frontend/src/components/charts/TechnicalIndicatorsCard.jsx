import React from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  BarChart2,
  Gauge,
  Layers,
  TrendingUp,
  Waves,
  AlertCircle,
  BotMessageSquare,
} from 'lucide-react';
import { Card, Badge, Skeleton, ErrorState, EmptyState } from '../ui';

function fmtNum(val, digits = 2, prefix = '') {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  const num = Number(val);
  if (prefix === '₹') {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(num);
  }
  return `${prefix}${num.toFixed(digits)}`;
}

function fmtSigned(val, digits = 2, suffix = '') {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  const num = Number(val);
  const sign = num > 0 ? '+' : '';
  return `${sign}${num.toFixed(digits)}${suffix}`;
}

function lastNonNull(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr[arr.length - 1] ?? null;
}

function getWarmupBadge(warmupStatus) {
  switch (warmupStatus) {
    case 'READY':
      return { variant: 'success', label: 'ALL INDICATORS READY' };
    case 'PARTIAL_WARMUP':
      return { variant: 'warning', label: 'PARTIAL WARM-UP' };
    case 'INSUFFICIENT_OBSERVATIONS':
      return { variant: 'neutral', label: 'WARMING UP' };
    default:
      return { variant: 'neutral', label: warmupStatus || 'NO DATA' };
  }
}

/**
 * Displays all 10 verified technical indicators computed by FastAPI GET /api/stocks/:id/indicators.
 */
export default function TechnicalIndicatorsCard({
  indicatorData = null,
  loading = false,
  error = null,
  onRetry = null,
  interval = '1D',
  symbol = '',
}) {
  if (loading) {
    return (
      <Card className="p-6 bg-fintech-surface/60 border-fintech-border/70 space-y-4">
        <div className="flex items-center justify-between">
          <Skeleton className="h-5 w-56" />
          <Skeleton className="h-5 w-28" />
        </div>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
            <Skeleton key={i} className="h-20 w-full rounded-lg" />
          ))}
        </div>
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="p-6 bg-fintech-surface/60 border-fintech-border/70">
        <ErrorState
          title="Technical Indicators Unavailable"
          message={error.message || 'Unable to load computed technical indicators from ML service.'}
          onRetry={onRetry}
        />
      </Card>
    );
  }

  if (!indicatorData || !indicatorData.hasData || !indicatorData.latest) {
    return (
      <Card className="p-6 bg-fintech-surface/60 border-fintech-border/70">
        <EmptyState
          icon={BarChart2}
          title="No Technical Indicator Series Available"
          description={
            indicatorData?.message ||
            `No historical ${interval} candles ingested yet for ${symbol || 'this instrument'} to compute indicators.`
          }
        />
      </Card>
    );
  }

  const latest = indicatorData.latest || {};
  const series = indicatorData.indicators || {};
  const macdLine = lastNonNull(series.macd?.macd_line);
  const macdSignal = lastNonNull(series.macd?.signal_line);
  const bbUpper = lastNonNull(series.bollinger_bands?.upper);
  const bbMiddle = lastNonNull(series.bollinger_bands?.middle);
  const bbLower = lastNonNull(series.bollinger_bands?.lower);
  const bbBandwidth = lastNonNull(series.bollinger_bands?.bandwidth);
  const volumeSma20 = lastNonNull(series.volume_sma);

  const rsi = latest.rsi;
  const rsiLabel =
    rsi === null || rsi === undefined
      ? 'Warm-up pending'
      : rsi >= 70
      ? 'Overbought (≥ 70)'
      : rsi <= 30
      ? 'Oversold (≤ 30)'
      : 'Neutral Zone';
  const rsiColor =
    rsi === null || rsi === undefined
      ? 'text-slate-400'
      : rsi >= 70
      ? 'text-rose-400'
      : rsi <= 30
      ? 'text-emerald-400'
      : 'text-white';

  const warmup = getWarmupBadge(indicatorData.warmupStatus);

  return (
    <Card className="p-5 sm:p-6 bg-fintech-surface/60 border-fintech-border/70 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white font-mono uppercase tracking-wide flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-400" />
            <span>Technical Indicator Matrix ({interval})</span>
          </h3>
          <p className="text-[11px] text-slate-400 font-mono mt-0.5">
            Computed from {indicatorData.totalCandles} verified chronological OHLCV bars • Zero look-ahead bias
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={warmup.variant} size="xs">
            {warmup.label}
          </Badge>
          {latest.timestamp && (
            <span className="text-[11px] font-mono text-slate-400 bg-fintech-card px-2 py-0.5 rounded border border-fintech-border">
              As of {String(latest.timestamp).split('T')[0]}
            </span>
          )}
          {symbol && (
            <Link
              to={`/assistant?symbol=${encodeURIComponent(symbol)}&prompt=${encodeURIComponent(`Explain ${symbol} RSI, MACD, moving averages, and volatility indicators.`)}&autoSend=1`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-[11px] font-mono text-blue-300 transition-colors"
            >
              <BotMessageSquare className="w-3 h-3" />
              <span>Explain Indicators</span>
            </Link>
          )}
        </div>
      </div>

      {indicatorData.warmupStatus !== 'READY' && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11px] font-mono text-amber-300">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>
            Long-horizon indicators (e.g. SMA-200) require {indicatorData.metadata?.max_period_needed || 200} bars; incomplete windows display — cleanly.
          </span>
        </div>
      )}

      {/* 10 Technical Indicators Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 font-mono">
        {/* 1. SMA (20, 50, 200) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 space-y-1.5">
          <div className="text-[10px] text-slate-400 uppercase flex items-center justify-between">
            <span>SMA (20 / 50 / 200)</span>
            <TrendingUp className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="text-xs space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-500">SMA 20</span>
              <span className="text-amber-300 font-semibold">{fmtNum(latest.sma_20, 2, '₹')}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">SMA 50</span>
              <span className="text-sky-300 font-semibold">{fmtNum(latest.sma_50, 2, '₹')}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">SMA 200</span>
              <span className="text-purple-300 font-semibold">{fmtNum(latest.sma_200, 2, '₹')}</span>
            </div>
          </div>
        </div>

        {/* 2. EMA (12, 26, 50) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 space-y-1.5">
          <div className="text-[10px] text-slate-400 uppercase flex items-center justify-between">
            <span>EMA (12 / 26 / 50)</span>
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
          </div>
          <div className="text-xs space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-500">EMA 12</span>
              <span className="text-emerald-300 font-semibold">{fmtNum(latest.ema_12, 2, '₹')}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">EMA 26</span>
              <span className="text-slate-200 font-semibold">{fmtNum(latest.ema_26, 2, '₹')}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">EMA 50</span>
              <span className="text-slate-200 font-semibold">{fmtNum(latest.ema_50, 2, '₹')}</span>
            </div>
          </div>
        </div>

        {/* 3. RSI (14) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase flex items-center justify-between">
            <span>RSI (14, Wilder)</span>
            <Gauge className="w-3.5 h-3.5 text-blue-400" />
          </div>
          <div className={`text-xl font-bold mt-1 ${rsiColor}`}>
            {fmtNum(rsi, 2)}
          </div>
          <div className="text-[10px] text-slate-400 mt-1">{rsiLabel}</div>
        </div>

        {/* 4. MACD (12, 26, 9) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 space-y-1.5">
          <div className="text-[10px] text-slate-400 uppercase flex items-center justify-between">
            <span>MACD (12, 26, 9)</span>
            <Waves className="w-3.5 h-3.5 text-cyan-400" />
          </div>
          <div className="text-xs space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-500">Line / Sig</span>
              <span className="text-slate-200">{fmtNum(macdLine, 2)} / {fmtNum(macdSignal, 2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Histogram</span>
              <span className={latest.macd_histogram > 0 ? 'text-emerald-400 font-semibold' : latest.macd_histogram < 0 ? 'text-rose-400 font-semibold' : 'text-slate-300'}>
                {fmtSigned(latest.macd_histogram, 2)}
              </span>
            </div>
          </div>
        </div>

        {/* 5. Bollinger Bands (20, 2) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 space-y-1.5">
          <div className="text-[10px] text-slate-400 uppercase flex items-center justify-between">
            <span>Bollinger (20, 2σ)</span>
            <Layers className="w-3.5 h-3.5 text-indigo-400" />
          </div>
          <div className="text-xs space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-500">Upper / Low</span>
              <span className="text-slate-200">{fmtNum(bbUpper, 0)} / {fmtNum(bbLower, 0)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">%B / BW</span>
              <span className="text-indigo-300">
                {fmtNum(latest.bollinger_percent_b, 2)} / {fmtNum(bbBandwidth, 3)}
              </span>
            </div>
            {bbMiddle !== null && (
              <div className="flex justify-between text-[10px] text-slate-500">
                <span>Mid</span>
                <span>{fmtNum(bbMiddle, 2, '₹')}</span>
              </div>
            )}
          </div>
        </div>

        {/* 6. ATR (14) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase">ATR (14)</div>
          <div className="text-base font-bold text-white mt-1">{fmtNum(latest.atr, 2, '₹')}</div>
          <div className="text-[10px] text-slate-500">True Range volatility</div>
        </div>

        {/* 7. Daily Return (%) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase">Daily Return</div>
          <div className={`text-base font-bold mt-1 ${latest.daily_returns_pct > 0 ? 'text-emerald-400' : latest.daily_returns_pct < 0 ? 'text-rose-400' : 'text-slate-200'}`}>
            {fmtSigned(latest.daily_returns_pct, 2, '%')}
          </div>
          <div className="text-[10px] text-slate-500">Bar-over-bar close</div>
        </div>

        {/* 8. Rolling Volatility (20d Ann.) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase">Volatility (20d Ann.)</div>
          <div className="text-base font-bold text-white mt-1">
            {fmtNum(latest.rolling_volatility_pct, 2, '')}{latest.rolling_volatility_pct !== null && latest.rolling_volatility_pct !== undefined ? '%' : ''}
          </div>
          <div className="text-[10px] text-slate-500">Annualized (√252)</div>
        </div>

        {/* 9. Volume SMA (20) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase">Volume SMA (20)</div>
          <div className="text-base font-bold text-white mt-1">
            {volumeSma20 !== null && volumeSma20 !== undefined
              ? new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(volumeSma20)
              : '—'}
          </div>
          <div className="text-[10px] text-slate-500">20-bar avg volume</div>
        </div>

        {/* 10. Relative Volume (RVOL) */}
        <div className="p-3.5 rounded-xl bg-fintech-card/80 border border-fintech-border/70 flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase">Relative Volume (RVOL)</div>
          <div className={`text-base font-bold mt-1 ${(latest.relative_volume ?? 0) >= 1.5 ? 'text-emerald-400' : 'text-white'}`}>
            {latest.relative_volume !== null && latest.relative_volume !== undefined
              ? `${Number(latest.relative_volume).toFixed(2)}x`
              : '—'}
          </div>
          <div className="text-[10px] text-slate-500">Volume / VolSMA(20)</div>
        </div>
      </div>
    </Card>
  );
}
