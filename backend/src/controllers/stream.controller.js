import crypto from 'node:crypto';
import prisma from '../config/prisma.js';
import logger from '../utils/logger.js';
import { marketDataProvider } from '../providers/index.js';
import tokenService from '../services/token.service.js';
import { fetchLatestChronologicalCandles } from '../utils/candleQuery.js';
import {
  isTradingDay,
  getKolkataTimeParts,
  classifyCandleCompleteness,
} from '../utils/tradingCalendar.js';

// Active connected SSE clients: clientId -> { res, symbols: Set<string>, intervalId, heartbeatId }
export const activeStreamClients = new Map();

/**
 * Checks if the Indian equity market (NSE/BSE) is currently in a regular trading session (09:15-15:30 IST)
 * on an official trading day (excluding weekends and exchange holidays).
 */
export function isIndianMarketOpen(now = new Date()) {
  if (!isTradingDay(now)) return false;
  const { minutesOfDay } = getKolkataTimeParts(now);
  // 09:15 is 555; 15:30 is 930
  return minutesOfDay >= 555 && minutesOfDay <= 930;
}

/**
 * Resolves authentic quote snapshots for a list of stocks using live Upstox quotes
 * (when session token is active and market is open) or latest verified historical closes
 * from PostgreSQL. Never synthesizes or randomizes prices.
 *
 * @param {Array<Object>} stocks
 * @param {Object} [deps]
 * @returns {Promise<{ quotes: Array<Object>, unavailable: Array<Object> }>}
 */
export async function resolveStreamQuotes(stocks = [], deps = {}) {
  const provider = deps.provider || marketDataProvider;
  const tokens = deps.tokenManager || tokenService;
  const candleFetcher = deps.candleFetcher || fetchLatestChronologicalCandles;
  const now = deps.now || new Date();
  const marketOpen = isIndianMarketOpen(now);

  let upstoxActive = false;
  try {
    const status = await tokens.getTokenStatus();
    upstoxActive = Boolean(status?.active);
  } catch {
    upstoxActive = false;
  }

  let liveQuoteMap = new Map();
  if (upstoxActive && marketOpen) {
    const keys = stocks.map((s) => s.instrumentToken).filter(Boolean);
    if (keys.length > 0) {
      try {
        liveQuoteMap = await provider.getQuotes(keys);
      } catch (err) {
        logger.warn(`[SSE] Live Upstox quote batch failed, falling back to stored close: ${err.message}`);
      }
    }
  }

  const quotes = [];
  const unavailable = [];

  for (const stock of stocks) {
    const liveItem =
      (stock.instrumentToken && liveQuoteMap.get(stock.instrumentToken)) ||
      Array.from(liveQuoteMap.values()).find((q) => q.symbol === stock.symbol);

    if (liveItem && Number.isFinite(liveItem.lastPrice) && liveItem.lastPrice > 0) {
      quotes.push({
        symbol: stock.symbol,
        exchange: stock.exchange?.code || 'NSE',
        price: liveItem.lastPrice,
        change: Number((liveItem.netChange ?? 0).toFixed(2)),
        changePct: Number((liveItem.percentageChange ?? 0).toFixed(2)),
        available: true,
        dataFreshness: 'LIVE',
        candleCompleteness: 'IN_PROGRESS',
        timestamp: liveItem.marketTimestamp || now.toISOString(),
      });
      continue;
    }

    try {
      const { candles } = await candleFetcher({
        stockId: stock.id,
        interval: '1D',
        limit: 2,
      });

      if (candles.length > 0) {
        const latest = candles[candles.length - 1];
        const prev = candles.length >= 2 ? candles[candles.length - 2] : null;
        const closePrice = parseFloat(latest.close.toString());
        const refPrice = prev ? parseFloat(prev.close.toString()) : parseFloat(latest.open.toString());
        const change = closePrice - refPrice;
        const changePct = refPrice > 0 ? (change / refPrice) * 100 : 0;
        const tsIso = latest.timestamp instanceof Date ? latest.timestamp.toISOString() : String(latest.timestamp);

        quotes.push({
          symbol: stock.symbol,
          exchange: stock.exchange?.code || 'NSE',
          price: Number(closePrice.toFixed(2)),
          change: Number(change.toFixed(2)),
          changePct: Number(changePct.toFixed(2)),
          available: true,
          dataFreshness: 'HISTORICAL_CLOSE',
          candleCompleteness: classifyCandleCompleteness({
            timestamp: tsIso,
            interval: '1D',
            now,
          }),
          timestamp: tsIso,
        });
        continue;
      }
    } catch (err) {
      logger.warn(`[SSE] Failed querying stored candle for ${stock.symbol}: ${err.message}`);
    }

    unavailable.push({
      symbol: stock.symbol,
      exchange: stock.exchange?.code || 'NSE',
      price: null,
      available: false,
      dataFreshness: 'UNAVAILABLE',
      reason: upstoxActive ? 'NO_LIVE_OR_HISTORICAL_DATA' : 'LIVE_FEED_UNAVAILABLE',
      timestamp: now.toISOString(),
    });
  }

  return { quotes, unavailable };
}

/**
 * GET /api/market/stream
 * Server-Sent Events (SSE) live streaming endpoint.
 * Accepts ?symbols=RELIANCE,TCS
 */
export async function streamMarketData(req, res) {
  // 1. Establish SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no', // Disable buffering on Nginx reverse proxy
  });

  const clientId = crypto.randomUUID();
  const rawSymbols = req.query.symbols || '';
  const symbols = new Set(
    String(rawSymbols)
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
  );

  logger.info(`[SSE] Client connected: ${clientId} (subscribed to: ${Array.from(symbols).join(', ') || 'ALL'})`);

  // 2. Send initial connection confirmation event
  res.write(`event: connected\ndata: ${JSON.stringify({
    clientId,
    subscribedSymbols: Array.from(symbols),
    connectedAt: new Date().toISOString(),
  })}\n\n`);

  // 3. Send market session status event
  const marketOpen = isIndianMarketOpen();
  res.write(`event: market_status\ndata: ${JSON.stringify({
    status: marketOpen ? 'OPEN' : 'CLOSED',
    session: marketOpen ? 'REGULAR_TRADING' : 'POST_MARKET',
    message: marketOpen
      ? 'Live Indian market session active.'
      : 'Indian market is currently closed. Serving latest verified closing quotes where available.',
    timestamp: new Date().toISOString(),
  })}\n\n`);

  const symbolList = Array.from(symbols);
  const broadcastAuthenticSnapshot = async () => {
    if (res.writableEnded || res.destroyed) return;
    try {
      const whereClause = symbolList.length > 0
        ? { symbol: { in: symbolList }, isActive: true }
        : { isActive: true };

      const stocks = await prisma.stock.findMany({
        where: whereClause,
        take: 10,
        include: { exchange: true },
      });

      if (stocks.length === 0) {
        res.write(`event: market_unavailable\ndata: ${JSON.stringify({
          subscribedSymbols: symbolList,
          available: false,
          dataFreshness: 'UNAVAILABLE',
          reason: 'NO_MATCHING_INSTRUMENTS',
          timestamp: new Date().toISOString(),
        })}\n\n`);
        return;
      }

      const { quotes, unavailable } = await resolveStreamQuotes(stocks);
      for (const q of quotes) {
        if (res.writableEnded || res.destroyed) return;
        res.write(`event: quote\ndata: ${JSON.stringify(q)}\n\n`);
      }
      if (unavailable.length > 0 && !res.writableEnded && !res.destroyed) {
        res.write(`event: market_unavailable\ndata: ${JSON.stringify({
          symbols: unavailable,
          available: false,
          dataFreshness: 'UNAVAILABLE',
          timestamp: new Date().toISOString(),
        })}\n\n`);
      }
    } catch (err) {
      logger.warn(`[SSE] Market snapshot unavailable: ${err.message}`);
      if (!res.writableEnded && !res.destroyed) {
        res.write(`event: market_unavailable\ndata: ${JSON.stringify({
          subscribedSymbols: symbolList,
          available: false,
          dataFreshness: 'UNAVAILABLE',
          reason: 'DATABASE_OR_FEED_UNAVAILABLE',
          timestamp: new Date().toISOString(),
        })}\n\n`);
      }
    }
  };

  // 4. Send initial authentic snapshot (no synthetic fallback values)
  await broadcastAuthenticSnapshot();

  // 5. Periodic authentic poll tick (every 15 seconds during open session; 60s when closed)
  const tickMs = marketOpen ? 15000 : 60000;
  const tickInterval = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(tickInterval);
      return;
    }
    broadcastAuthenticSnapshot().catch(() => {});
  }, tickMs);

  // 6. Heartbeat / ping (every 15 seconds) to keep connections alive across reverse proxies
  const heartbeatInterval = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(heartbeatInterval);
      return;
    }
    res.write(':keepalive\n\n');
  }, 15000);

  // Register client
  activeStreamClients.set(clientId, {
    res,
    symbols,
    tickInterval,
    heartbeatInterval,
  });

  // 7. Cleanup on client disconnect
  req.on('close', () => {
    logger.info(`[SSE] Client disconnected: ${clientId}`);
    clearInterval(tickInterval);
    clearInterval(heartbeatInterval);
    activeStreamClients.delete(clientId);
  });
}
