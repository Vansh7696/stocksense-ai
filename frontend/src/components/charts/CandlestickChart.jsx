import React, { useEffect, useRef, useState, useMemo } from 'react';
import { createChart, ColorType, CrosshairMode } from 'lightweight-charts';
import { BarChart3, Loader2, Info, TrendingUp, ArrowRight } from 'lucide-react';
import {
  processCandleSeriesData,
  formatCandleTimeIst,
  formatChartTickMarkIst,
  normalizeChartInterval,
  isIntradayChartInterval,
} from '../../utils/chartCandles';

/**
 * Format Indian Rupee currency with 2 decimals
 */
function formatCurrency(val) {
  if (val === undefined || val === null || isNaN(val)) return '—';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val);
}

/**
 * Format volume into readable string with commas
 */
function formatVolume(val) {
  if (val === undefined || val === null || isNaN(val)) return '—';
  return new Intl.NumberFormat('en-IN').format(val);
}

// Interactive TradingView Lightweight Candlestick Chart with Volume Histogram
export default function CandlestickChart({
  candles = [],
  indicatorSeries = null,
  interval = '1D',
  loading = false,
  symbol = '',
  exchange = 'NSE',
  height = 460,
  alternateListing = null,
  onNavigateAlternate = null,
}) {
  const chartContainerRef = useRef(null);
  const chartRef = useRef(null);
  const candleSeriesRef = useRef(null);
  const volumeSeriesRef = useRef(null);
  const overlaySeriesRefs = useRef({});
  const latestCandleRef = useRef(null);

  const [activeOverlays, setActiveOverlays] = useState({
    sma20: true,
    sma50: false,
    sma200: false,
    ema12: false,
    bbands: false,
  });

  const toggleOverlay = (key) => {
    setActiveOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // Active hover candle data for legend display (falls back to latest candle)
  const [legendData, setLegendData] = useState(null);

  // Sanitized, chronological, deduplicated candle series
  const { sanitizedCandles, sanitizedVolume, latestCandle } = useMemo(
    () => processCandleSeriesData(candles),
    [candles]
  );

  // Keep latest candle ref synchronized to prevent stale closure in crosshair listeners
  useEffect(() => {
    latestCandleRef.current = latestCandle;
    if (latestCandle) {
      setLegendData(latestCandle);
    } else {
      setLegendData(null);
    }
  }, [latestCandle]);

  // Initialize TradingView Lightweight Chart
  useEffect(() => {
    if (!chartContainerRef.current) return;

    // Clean up any existing instance
    if (chartRef.current) {
      chartRef.current.remove();
      chartRef.current = null;
    }

    const canonicalInterval = normalizeChartInterval(interval, '1D');
    const isIntraday = isIntradayChartInterval(canonicalInterval);

    const chart = createChart(chartContainerRef.current, {
      width: chartContainerRef.current.clientWidth || 800,
      height: height,
      localization: {
        timeFormatter: (time) => formatCandleTimeIst(time, interval),
      },
      layout: {
        background: { type: ColorType.Solid, color: '#FFFFFF' },
        textColor: '#64748B',
        fontSize: 11,
        fontFamily: "'JetBrains Mono', 'Fira Code', 'Roboto Mono', Menlo, monospace",
      },
      grid: {
        vertLines: { color: '#F1F5F9' },
        horzLines: { color: '#F1F5F9' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: '#2563EB',
          width: 1,
          style: 2, // Dashed
          labelBackgroundColor: '#1E293B',
        },
        horzLine: {
          color: '#2563EB',
          width: 1,
          style: 2, // Dashed
          labelBackgroundColor: '#1E293B',
        },
      },
      rightPriceScale: {
        borderColor: '#E2E8F0',
        visible: true,
        scaleMargins: {
          top: 0.08,
          bottom: 0.22, // Space reserved for volume histogram
        },
      },
      timeScale: {
        borderColor: '#E2E8F0',
        timeVisible: isIntraday,
        secondsVisible: false,
        tickMarkFormatter: (time, tickMarkType, locale) =>
          formatChartTickMarkIst(time, tickMarkType, locale, interval),
      },
    });

    // Candlestick Series
    const candleSeries = chart.addCandlestickSeries({
      upColor: '#16A34A',
      downColor: '#DC2626',
      borderVisible: false,
      wickUpColor: '#16A34A',
      wickDownColor: '#DC2626',
    });

    // Volume Histogram Series (bottom overlay)
    const volumeSeries = chart.addHistogramSeries({
      priceFormat: {
        type: 'volume',
      },
      priceScaleId: '', // Overlay without separate price axis
    });

    chart.priceScale('').applyOptions({
      scaleMargins: {
        top: 0.8, // Takes the bottom 20%
        bottom: 0,
      },
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    overlaySeriesRefs.current = {
      sma20: chart.addLineSeries({ color: '#D97706', lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, visible: false }),
      sma50: chart.addLineSeries({ color: '#0284C7', lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, visible: false }),
      sma200: chart.addLineSeries({ color: '#7C3AED', lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, visible: false }),
      ema12: chart.addLineSeries({ color: '#16A34A', lineWidth: 1.25, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, visible: false }),
      bbUpper: chart.addLineSeries({ color: 'rgba(79, 70, 229, 0.75)', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, visible: false }),
      bbLower: chart.addLineSeries({ color: 'rgba(79, 70, 229, 0.75)', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, visible: false }),
    };

    // Crosshair movement handler for interactive legend
    const handleCrosshairMove = (param) => {
      if (!param || !param.time || !param.seriesData) {
        // Return to latest candle when mouse leaves chart
        setLegendData(latestCandleRef.current);
        return;
      }

      const candlePoint = param.seriesData.get(candleSeries);
      const volumePoint = param.seriesData.get(volumeSeries);

      if (candlePoint) {
        const change = candlePoint.close - candlePoint.open;
        const changePercent = ((change) / (candlePoint.open || 1)) * 100;

        setLegendData({
          time: candlePoint.time,
          open: candlePoint.open,
          high: candlePoint.high,
          low: candlePoint.low,
          close: candlePoint.close,
          volume: volumePoint?.value || 0,
          change,
          changePercent,
        });
      }
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    // Responsive Resize Observer
    const resizeObserver = new ResizeObserver((entries) => {
      if (!entries || entries.length === 0 || !chartContainerRef.current) return;
      const { width } = entries[0].contentRect;
      if (width > 0 && chartRef.current) {
        chartRef.current.applyOptions({ width });
      }
    });

    resizeObserver.observe(chartContainerRef.current);

    return () => {
      resizeObserver.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      overlaySeriesRefs.current = {};
    };
  }, [interval, height]); // Recreate chart if interval time visibility changes

  // Map backend indicator series aligned by timestamp for optional overlays
  const overlayData = useMemo(() => {
    const timestamps = indicatorSeries?.timestamps;
    if (!Array.isArray(timestamps) || timestamps.length === 0) {
      return null;
    }

    const buildLine = (values) => {
      if (!Array.isArray(values)) return [];
      const points = [];
      let prevTime = null;
      const limit = Math.min(timestamps.length, values.length);
      for (let i = 0; i < limit; i++) {
        const val = values[i];
        if (val === null || val === undefined || Number.isNaN(Number(val))) continue;
        const sec = Math.floor(new Date(timestamps[i]).getTime() / 1000);
        if (Number.isNaN(sec) || (prevTime !== null && sec <= prevTime)) continue;
        prevTime = sec;
        points.push({ time: sec, value: Number(val) });
      }
      return points;
    };

    return {
      sma20: buildLine(indicatorSeries?.sma?.sma_20),
      sma50: buildLine(indicatorSeries?.sma?.sma_50),
      sma200: buildLine(indicatorSeries?.sma?.sma_200),
      ema12: buildLine(indicatorSeries?.ema?.ema_12),
      bbUpper: buildLine(indicatorSeries?.bollinger_bands?.upper),
      bbLower: buildLine(indicatorSeries?.bollinger_bands?.lower),
    };
  }, [indicatorSeries]);

  // Synchronize candle, volume, and indicator overlay series
  useEffect(() => {
    if (!candleSeriesRef.current || !volumeSeriesRef.current || !chartRef.current) return;

    if (sanitizedCandles.length > 0) {
      candleSeriesRef.current.setData(sanitizedCandles);
      volumeSeriesRef.current.setData(sanitizedVolume);
      chartRef.current.timeScale().fitContent();
    } else {
      candleSeriesRef.current.setData([]);
      volumeSeriesRef.current.setData([]);
    }
  }, [sanitizedCandles, sanitizedVolume]);

  useEffect(() => {
    const refs = overlaySeriesRefs.current;
    if (!refs.sma20) return;

    const applyLine = (seriesObj, points, visible) => {
      if (!seriesObj) return;
      seriesObj.setData(visible && points ? points : []);
      seriesObj.applyOptions({ visible: Boolean(visible && points && points.length > 0) });
    };

    applyLine(refs.sma20, overlayData?.sma20, activeOverlays.sma20);
    applyLine(refs.sma50, overlayData?.sma50, activeOverlays.sma50);
    applyLine(refs.sma200, overlayData?.sma200, activeOverlays.sma200);
    applyLine(refs.ema12, overlayData?.ema12, activeOverlays.ema12);
    applyLine(refs.bbUpper, overlayData?.bbUpper, activeOverlays.bbands);
    applyLine(refs.bbLower, overlayData?.bbLower, activeOverlays.bbands);
  }, [overlayData, activeOverlays]);

  const hasCandles = sanitizedCandles.length > 0;
  const isBullish = legendData ? legendData.close >= legendData.open : true;

  return (
    <div className="relative w-full rounded-xl bg-white border border-slate-200 overflow-hidden shadow-sm shadow-slate-900/[0.04]">
      {/* Interactive OHLCV Legend Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-slate-50/90 border-b border-slate-200 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <div className="flex items-center gap-1.5 font-bold text-slate-900">
            <span>{symbol || 'STOCK'}</span>
            <span className="text-[10px] text-slate-500 font-normal">({exchange})</span>
            <span className="text-[10px] text-blue-700 font-semibold px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200">
              {interval}
            </span>
          </div>

          {legendData && (
            <>
              <div className="text-slate-500 text-[11px]">
                {formatCandleTimeIst(legendData.time, interval)}
              </div>

              <div className="flex items-center gap-3">
                <div>
                  <span className="text-slate-400 text-[10px] mr-1">O</span>
                  <span className="text-slate-900 font-medium">{formatCurrency(legendData.open)}</span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] mr-1">H</span>
                  <span className="text-slate-900 font-medium">{formatCurrency(legendData.high)}</span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] mr-1">L</span>
                  <span className="text-slate-900 font-medium">{formatCurrency(legendData.low)}</span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] mr-1">C</span>
                  <span className={isBullish ? 'text-emerald-600 font-semibold' : 'text-rose-600 font-semibold'}>
                    {formatCurrency(legendData.close)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] mr-1">CHG</span>
                  <span className={isBullish ? 'text-emerald-600 font-semibold' : 'text-rose-600 font-semibold'}>
                    {legendData.change >= 0 ? '+' : ''}
                    {legendData.change.toFixed(2)} ({legendData.changePercent >= 0 ? '+' : ''}
                    {legendData.changePercent.toFixed(2)}%)
                  </span>
                </div>
                {legendData.volume > 0 && (
                  <div>
                    <span className="text-slate-400 text-[10px] mr-1">VOL</span>
                    <span className="text-slate-700 font-medium">{formatVolume(legendData.volume)}</span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {overlayData && (
            <div className="flex items-center gap-1">
              {[
                { key: 'sma20', label: 'SMA20', color: 'text-amber-700 border-amber-300 bg-amber-50' },
                { key: 'sma50', label: 'SMA50', color: 'text-sky-700 border-sky-300 bg-sky-50' },
                { key: 'sma200', label: 'SMA200', color: 'text-purple-700 border-purple-300 bg-purple-50' },
                { key: 'ema12', label: 'EMA12', color: 'text-emerald-700 border-emerald-300 bg-emerald-50' },
                { key: 'bbands', label: 'BB(20)', color: 'text-indigo-700 border-indigo-300 bg-indigo-50' },
              ].map((ov) => (
                <button
                  key={ov.key}
                  type="button"
                  onClick={() => toggleOverlay(ov.key)}
                  className={`px-2 py-0.5 rounded text-[10px] font-mono border transition-colors ${
                    activeOverlays[ov.key]
                      ? ov.color
                      : 'text-slate-500 border-slate-200 bg-white hover:text-slate-800 hover:bg-slate-100'
                  }`}
                >
                  {ov.label}
                </button>
              ))}
            </div>
          )}
          <div className="text-[10px] text-slate-500 hidden sm:flex items-center gap-1.5 ml-2">
            <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
            <span>Historical OHLCV</span>
          </div>
        </div>
      </div>

      {/* Chart Canvas Container */}
      <div
        ref={chartContainerRef}
        style={{ height: `${height}px` }}
        className="w-full relative transition-opacity duration-200 bg-white"
      >
        {/* Loading Overlay */}
        {loading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-white/80 backdrop-blur-xs">
            <Loader2 className="w-8 h-8 text-blue-600 animate-spin mb-2" />
            <span className="text-xs font-mono text-slate-600">Fetching historical {interval} candles...</span>
          </div>
        )}

        {/* Empty Data State Overlay */}
        {!loading && !hasCandles && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-slate-50/95">
            <div className="p-3.5 rounded-2xl bg-white border border-slate-200 shadow-xs mb-3 text-slate-400">
              <BarChart3 className="w-9 h-9" />
            </div>
            <h4 className="text-sm font-semibold text-slate-900 mb-1">
              No Historical Candle Data Available
            </h4>
            <p className="text-xs text-slate-600 max-w-md mb-4 leading-relaxed">
              Historical OHLCV candles for interval <span className="font-mono text-blue-600 font-semibold">{interval}</span> have not been ingested into the database yet for <span className="font-mono text-slate-900 font-semibold">{symbol || 'this stock'}</span>.
            </p>
            {alternateListing ? (
              <div className="w-full max-w-md p-4 rounded-xl bg-blue-50 border border-blue-200 text-left space-y-3 shadow-sm">
                <div className="flex items-start gap-3">
                  <div className="p-2 rounded-lg bg-white text-blue-600 shrink-0 mt-0.5 border border-blue-200">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-slate-900">
                      Historical candles are not yet available for this {exchange} listing.
                    </div>
                    <div className="text-[11px] text-slate-600 leading-relaxed">
                      Verified historical data is available for the {alternateListing.exchange} listing of the same company.
                    </div>
                  </div>
                </div>
                {onNavigateAlternate && (
                  <button
                    type="button"
                    onClick={() => onNavigateAlternate(alternateListing)}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-mono text-xs font-medium transition-all shadow-sm cursor-pointer"
                  >
                    <span>View {alternateListing.symbol} on {alternateListing.exchange}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 p-2.5 rounded-lg bg-blue-50 border border-blue-200 text-[11px] text-blue-700 max-w-md text-left font-mono">
                <Info className="w-4 h-4 shrink-0 text-blue-600" />
                <span>
                  Run <code className="text-slate-900 font-semibold">npm run ingest:historical -- --all --interval={normalizeChartInterval(interval, '1D')}</code> (or <code className="text-slate-900 font-semibold">--all-timeframes</code>) or choose another interval.
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer Info Strip */}
      <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between text-[11px] font-mono text-slate-500">
        <div>
          Volume Histogram: <span className="text-emerald-600 font-medium">Green (Buying)</span> / <span className="text-rose-600 font-medium">Red (Selling)</span>
        </div>
        <div className="text-[10px] text-slate-500">
          Source: Verified Upstox V3 Market Data • Fixed Scale
        </div>
      </div>
    </div>
  );
}
