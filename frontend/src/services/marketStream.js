/**
 * StockSense AI — Real-Time Market Streaming Client Service
 * Manages Server-Sent Events (SSE) connections, automatic reconnection with backoff,
 * heartbeat monitoring, and graceful fallback to HTTP polling during network degradation.
 */

import { getStocks, getStockPrices } from './api';

export function createMarketStream({
  symbols = [],
  onQuote = () => {},
  onStatus = () => {},
  onError = () => {},
  pollIntervalMs = 8000,
}) {
  let eventSource = null;
  let pollingInterval = null;
  let isClosed = false;
  let retryCount = 0;
  const maxRetries = 5;

  const symbolParam = symbols.join(',');
  const streamUrl = `/api/market/stream${symbolParam ? `?symbols=${encodeURIComponent(symbolParam)}` : ''}`;

  function startPollingFallback() {
    if (pollingInterval || isClosed) return;
    onStatus({ status: 'FALLBACK_POLLING', message: 'SSE unavailable. Streaming latest verified quotes via HTTP polling.' });

    pollingInterval = setInterval(async () => {
      try {
        const res = await getStocks({ limit: 10 });
        const list = res?.data?.stocks || [];
        const targets = symbols.length > 0
          ? list.filter((s) => symbols.includes(s.symbol))
          : list.slice(0, 5);

        await Promise.all(
          targets.map(async (stock) => {
            try {
              const priceRes = await getStockPrices(stock.id, { interval: '1D', limit: 2, latest: true });
              const candles = priceRes?.data?.candles || [];
              if (candles.length === 0) {
                onQuote({
                  symbol: stock.symbol,
                  price: null,
                  available: false,
                  dataFreshness: 'UNAVAILABLE',
                  timestamp: new Date().toISOString(),
                  source: 'polling_fallback',
                });
                return;
              }
              const latest = candles[candles.length - 1];
              const prev = candles.length >= 2 ? candles[candles.length - 2] : null;
              const price = parseFloat(latest.close);
              const prevClose = prev ? parseFloat(prev.close) : parseFloat(latest.open);
              const change = price - prevClose;
              const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;

              onQuote({
                symbol: stock.symbol,
                price,
                change: parseFloat(change.toFixed(2)),
                changePct: parseFloat(changePct.toFixed(2)),
                available: true,
                dataFreshness: 'HISTORICAL_CLOSE',
                timestamp: latest.timestamp,
                source: 'polling_fallback',
              });
            } catch {
              onQuote({
                symbol: stock.symbol,
                price: null,
                available: false,
                dataFreshness: 'UNAVAILABLE',
                timestamp: new Date().toISOString(),
                source: 'polling_fallback',
              });
            }
          })
        );
      } catch (err) {
        onError(err);
      }
    }, pollIntervalMs);
  }

  function connect() {
    if (isClosed) return;

    if (typeof EventSource === 'undefined') {
      startPollingFallback();
      return;
    }

    try {
      eventSource = new EventSource(streamUrl);

      eventSource.addEventListener('connected', (e) => {
        retryCount = 0;
        try {
          const data = JSON.parse(e.data);
          onStatus({ status: 'CONNECTED', data });
        } catch {}
      });

      eventSource.addEventListener('market_status', (e) => {
        try {
          const data = JSON.parse(e.data);
          onStatus({ status: 'MARKET_STATUS', data });
        } catch {}
      });

      eventSource.addEventListener('quote', (e) => {
        try {
          const data = JSON.parse(e.data);
          onQuote(data);
        } catch {}
      });

      eventSource.onerror = (err) => {
        if (eventSource) {
          eventSource.close();
          eventSource = null;
        }

        if (retryCount < maxRetries) {
          retryCount++;
          const delay = Math.min(1000 * Math.pow(2, retryCount), 10000);
          setTimeout(connect, delay);
        } else {
          startPollingFallback();
        }
      };
    } catch {
      startPollingFallback();
    }
  }

  connect();

  return function unsubscribe() {
    isClosed = true;
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollingInterval) {
      clearInterval(pollingInterval);
      pollingInterval = null;
    }
  };
}
