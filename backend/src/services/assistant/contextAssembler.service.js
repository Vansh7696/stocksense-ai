/**
 * StockSense AI — Phase 3 Milestone 3: Intent-Aware Research Context Assembler
 *
 * Reuses existing verified services (`candleQuery`, `mlClientService`, `newsService`,
 * `contextualSentiment`, `groundedRetrieval`, `fundamentalsService`, `dataQualityService`,
 * `featureDriftService`) to construct an evidence-backed context bundle without ever
 * fabricating missing metrics.
 */

import prisma from '../../config/prisma.js';
import { fetchLatestChronologicalCandles } from '../../utils/candleQuery.js';
import mlClientService from '../mlClient.service.js';
import newsService from '../news.service.js';
import { aggregateStockContextualSentiment } from '../sentiment/contextualSentiment.service.js';
import { searchGroundedNews } from '../retrieval/groundedRetrieval.service.js';
import fundamentalsService from '../fundamentals.service.js';
import dataQualityService from '../monitoring/dataQuality.service.js';
import featureDriftService from '../monitoring/featureDrift.service.js';

function pctChange(latestVal, baseVal) {
  const a = Number(latestVal);
  const b = Number(baseVal);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return Number((((a - b) / b) * 100).toFixed(2));
}

function normalizeCandlePayload(candles = []) {
  return candles.map((c) => ({
    timestamp: c.timestamp instanceof Date ? c.timestamp.toISOString() : String(c.timestamp),
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    volume: Number(c.volume || 0),
  }));
}

/**
 * Safely executes an async domain fetcher, returning explicit UNAVAILABLE metadata if it fails.
 */
async function safeDomainFetch(label, fn) {
  try {
    return await fn();
  } catch (err) {
    return {
      available: false,
      reason: err?.message || `${label} temporarily unavailable`,
    };
  }
}

/**
 * Builds verified research context and structured citations for the requested intent and stock.
 */
export async function assembleResearchContext({
  question = '',
  intent = 'GENERAL_STOCK_BRIEF',
  domains = {},
  stock = null,
  prismaClient = prisma,
  mlClient = mlClientService,
  candleFetcher = fetchLatestChronologicalCandles,
  correlationId = null,
}) {
  const citations = [];
  const availableSources = [];
  const unavailableSources = [];
  const staleWarnings = [];

  const stockInfo = stock
    ? {
        id: stock.id,
        symbol: stock.symbol,
        companyName: stock.companyName,
        exchange: stock.exchange?.code || 'NSE',
        sector: stock.sector || null,
        industry: stock.industry || null,
      }
    : null;

  let candlePayload = [];
  let marketPrice = { available: false, reason: 'Not requested for this query' };
  let technicals = { available: false, reason: 'Not requested for this query' };
  let predictions = { available: false, reason: 'Not requested for this query' };
  let newsAndSentiment = { available: false, reason: 'Not requested for this query', evidence: [] };
  let fundamentals = { available: false, reason: 'Not requested for this query' };
  let monitoring = { available: false, reason: 'Not requested for this query' };

  // 1. Fetch OHLCV candles first when price, technicals, or predictions are needed for a stock
  const needsCandles =
    Boolean(stock) && Boolean(domains.marketPrice || domains.technicals || domains.predictions);

  if (needsCandles) {
    marketPrice = await safeDomainFetch('Market OHLCV', async () => {
      const { candles, latestTimestamp, maxServeDate } = await candleFetcher({
        stockId: stock.id,
        interval: '1D',
        limit: 300,
      });

      if (!candles || candles.length === 0) {
        return {
          available: false,
          reason: `No persisted 1D OHLCV candles found for ${stock.symbol}`,
        };
      }

      candlePayload = normalizeCandlePayload(candles);
      const latest = candlePayload[candlePayload.length - 1];
      const prev = candlePayload.length >= 2 ? candlePayload[candlePayload.length - 2] : null;
      const base5d = candlePayload.length >= 6 ? candlePayload[candlePayload.length - 6] : candlePayload[0];
      const base20d = candlePayload.length >= 21 ? candlePayload[candlePayload.length - 21] : candlePayload[0];
      const lows = candlePayload.map((c) => c.low).filter(Number.isFinite);
      const highs = candlePayload.map((c) => c.high).filter(Number.isFinite);

      const citationId = 'P1';
      citations.push({
        citationId,
        sourceType: 'OHLCV_MARKET_DATA',
        sourceId: `${stock.id}:1D:${latest.timestamp}`,
        symbol: stock.symbol,
        title: `${stock.symbol} Verified Daily OHLCV (${candlePayload.length} sessions)`,
        timestamp: latest.timestamp,
        excerpt: `Close ₹${latest.close.toFixed(2)}, Volume ${latest.volume}, 1D ${pctChange(latest.close, prev?.close) ?? 'n/a'}%`,
      });
      availableSources.push('OHLCV_MARKET_DATA');

      if (maxServeDate) {
        staleWarnings.push(`Historical ceiling active (max serve date ${maxServeDate.toISOString().slice(0, 10)}).`);
      }

      return {
        available: true,
        citationId,
        candlesCount: candlePayload.length,
        latestTimestamp,
        latestCandle: latest,
        previousClose: prev ? prev.close : null,
        changePct: prev ? pctChange(latest.close, prev.close) : null,
        return5dPct: pctChange(latest.close, base5d?.close),
        return20dPct: pctChange(latest.close, base20d?.close),
        sampleLow: lows.length ? Math.min(...lows) : null,
        sampleHigh: highs.length ? Math.max(...highs) : null,
      };
    });

    if (!marketPrice.available) {
      unavailableSources.push({ source: 'OHLCV_MARKET_DATA', reason: marketPrice.reason });
    }
  }

  // 2. Run remaining domain lookups in parallel with complete fault isolation
  const [techResult, predResult, newsResult, fundResult, monResult] = await Promise.all([
    // Technical indicators + patterns
    stock && domains.technicals
      ? safeDomainFetch('Technical Indicators', async () => {
          if (candlePayload.length === 0) {
            return { available: false, reason: 'No OHLCV candles available to compute technical indicators' };
          }
          const [indRes, patRes] = await Promise.allSettled([
            mlClient.computeIndicators(stock.symbol, candlePayload, {}, { correlationId }),
            mlClient.analyzeTechnicalPatterns(candlePayload, stock.symbol, { correlationId }),
          ]);

          if (indRes.status !== 'fulfilled' || !indRes.value?.latest) {
            const errMsg = indRes.status === 'rejected'
              ? indRes.reason?.message
              : 'Indicator calculation returned empty output';
            return { available: false, reason: errMsg || 'ML indicator service unavailable' };
          }

          const citationId = 'T1';
          const ind = indRes.value;
          const patternsObj = patRes.status === 'fulfilled' && patRes.value
            ? { available: true, stance: patRes.value.stance, patterns: patRes.value.patterns || [] }
            : { available: false, reason: 'Pattern detection unavailable' };

          citations.push({
            citationId,
            sourceType: 'TECHNICAL_INDICATORS',
            sourceId: `${stock.id}:indicators:${ind.latest.timestamp || 'latest'}`,
            symbol: stock.symbol,
            title: `${stock.symbol} Technical Indicators (${ind.warmup_status || ind.metadata?.warmup_status || 'READY'})`,
            timestamp: ind.latest.timestamp || marketPrice?.latestTimestamp || null,
            excerpt: `RSI=${ind.latest.rsi ?? 'n/a'}, MACD Hist=${ind.latest.macd_histogram ?? 'n/a'}, SMA20=${ind.latest.sma_20 ?? 'n/a'}, ATR=${ind.latest.atr ?? 'n/a'}`,
          });
          availableSources.push('TECHNICAL_INDICATORS');

          return {
            available: true,
            citationId,
            latest: ind.latest,
            warmupStatus: ind.warmup_status || ind.metadata?.warmup_status || 'READY',
            patterns: patternsObj,
          };
        })
      : Promise.resolve(null),

    // Multi-horizon ML Predictions
    stock && domains.predictions
      ? safeDomainFetch('ML Predictions', async () => {
          if (candlePayload.length < 200) {
            return {
              available: false,
              reason: `Insufficient candle history (${candlePayload.length}/200 minimum daily sessions required for feature warmup)`,
            };
          }
          const mlPreds = await mlClient.predictMultiHorizon(stock.symbol, {
            candles: candlePayload,
            correlationId,
          });

          const horizonList = [];
          const predMap = mlPreds?.predictions || {};
          for (const key of ['1', '3', '5', '1d', '3d', '5d']) {
            const entry = predMap[key];
            if (!entry) continue;
            const hNum = Number(entry.horizon || String(key).replace(/d/i, ''));
            if (horizonList.some((x) => x.horizon === hNum)) continue;
            const label = entry.predicted_label || entry.signal || entry.direction || 'NEUTRAL';
            horizonList.push({
              horizon: hNum,
              signal: label,
              direction: label,
              probUp: entry.probabilities?.UP ?? entry.probabilities?.up ?? entry.prob_up ?? entry.probUp ?? null,
              confidence: entry.confidence ?? null,
              modelId: entry.model_id || entry.model?.modelId || null,
              topAttributions: (entry.attributions || []).slice(0, 3).map((attr) => ({
                ...attr,
                displayName: attr.displayName || attr.display_name || attr.feature,
              })),
            });
          }

          if (horizonList.length === 0) {
            return { available: false, reason: 'ML service returned no active horizon predictions' };
          }

          const citationId = 'M1';
          citations.push({
            citationId,
            sourceType: 'ML_PREDICTIONS',
            sourceId: `${stock.id}:pred:${mlPreds.as_of_date || 'latest'}`,
            symbol: stock.symbol,
            title: `${stock.symbol} Multi-Horizon ML Forecast (${horizonList.length} horizons)`,
            timestamp: marketPrice?.latestTimestamp || null,
            excerpt: horizonList
              .map((h) => `T+${h.horizon}D: ${h.signal} (${((h.probUp ?? 0) * 100).toFixed(1)}% up)`)
              .join(' | '),
          });
          availableSources.push('ML_PREDICTIONS');

          return {
            available: true,
            citationId,
            asOfDate: mlPreds.as_of_date || marketPrice?.latestTimestamp?.slice(0, 10) || null,
            horizons: horizonList,
          };
        })
      : Promise.resolve(null),

    // Grounded News & Contextual Sentiment
    domains.newsAndSentiment
      ? safeDomainFetch('Contextual Sentiment & News', async () => {
          const searchResult = await searchGroundedNews(
            {
              q: !stock ? question : undefined,
              symbol: stock ? stock.symbol : undefined,
              company: stock ? stock.companyName : undefined,
              limit: 6,
            },
            { prismaClient }
          );

          let aggregate = null;
          let evidence = (searchResult?.evidence || []).map((ev, idx) => ({
            ...ev,
            citationId: `N${idx + 1}`,
            sourceName: ev.source || ev.sourceName || 'Verified News',
          }));

          if (stock && evidence.length === 0) {
            const persisted = prismaClient === prisma
              ? await newsService.getPersistedArticlesForStock(stock.id, stock.symbol, 8)
              : await prismaClient.newsArticle.findMany({
                  where: { OR: [{ stockId: stock.id }, { symbol: stock.symbol }] },
                  orderBy: [{ publishedAt: 'desc' }, { fetchedAt: 'desc' }],
                  take: 8,
                });
            if (persisted.length > 0) {
              aggregate = aggregateStockContextualSentiment(persisted, {
                symbol: stock.symbol,
                targetStock: stock,
              });
              evidence = persisted.slice(0, 6).map((art, idx) => ({
                citationId: `N${idx + 1}`,
                evidenceId: `news:${art.id}`,
                articleId: art.id,
                title: art.title,
                sourceName: art.source || art.sourceName || 'Verified News',
                url: art.url,
                publishedAt: art.publishedAt ? new Date(art.publishedAt).toISOString() : null,
                sentimentLabel: art.sentimentLabel || 'NEUTRAL',
                contextualSentimentLabel: art.contextualSentimentLabel || art.sentimentLabel || 'NEUTRAL',
                relevanceScore: art.relevanceScore != null ? Number(art.relevanceScore) : null,
                excerpt: art.summary || art.title,
              }));
            }
          } else if (stock && evidence.length > 0) {
            aggregate = aggregateStockContextualSentiment(
              evidence.map((e) => ({
                id: e.articleId,
                title: e.title,
                summary: e.excerpt,
                url: e.url,
                sourceName: e.sourceName,
                publishedAt: e.publishedAt,
                sentimentScore: e.sentimentScore ?? 0,
                sentimentLabel: e.sentimentLabel || 'NEUTRAL',
                stockId: stock.id,
              })),
              { symbol: stock.symbol, targetStock: stock }
            );
          }

          if (evidence.length === 0) {
            return {
              available: false,
              reason: stock
                ? `No persisted verified news articles matched ${stock.symbol}`
                : 'No persisted news articles matched query',
              evidence: [],
            };
          }

          for (const ev of evidence) {
            citations.push({
              citationId: ev.citationId,
              sourceType: 'NEWS_EVIDENCE',
              sourceId: ev.evidenceId || ev.articleId,
              symbol: stock?.symbol || null,
              title: ev.title,
              timestamp: ev.publishedAt,
              url: ev.url,
              sourceName: ev.sourceName,
              excerpt: ev.excerpt,
            });
          }
          availableSources.push('NEWS_EVIDENCE');

          return {
            available: true,
            aggregate,
            evidence,
          };
        })
      : Promise.resolve(null),

    // Company Fundamentals & Corporate Actions
    stock && domains.fundamentals
      ? safeDomainFetch('Company Fundamentals', async () => {
          const [fundData, actionsData] = await Promise.all([
            fundamentalsService.getStockFundamentals(stock.id, stock.exchange?.code),
            fundamentalsService.getStockCorporateActions(stock.id, stock.exchange?.code),
          ]);

          const hasFund = fundData?.hasData && fundData?.latest;
          const actions = actionsData?.corporateActions || actionsData?.actions || [];
          if (!hasFund && actions.length === 0) {
            return {
              available: false,
              reason: fundData?.message || `No verified fundamentals persisted for ${stock.symbol}`,
            };
          }

          const citationId = 'F1';
          const latest = fundData?.latest || null;
          citations.push({
            citationId,
            sourceType: 'COMPANY_FUNDAMENTALS',
            sourceId: `${stock.id}:fundamentals:${latest?.fiscalPeriod || 'actions'}`,
            symbol: stock.symbol,
            title: `${stock.symbol} Fundamentals (${latest?.fiscalPeriod || 'Corporate Actions'})`,
            timestamp: latest?.asOfDate || null,
            excerpt: latest
              ? `P/E=${latest.peRatio ?? 'n/a'}, ROE=${latest.roePct ?? 'n/a'}%, EPS=${latest.eps ?? 'n/a'}`
              : `${actions.length} corporate actions`,
          });
          availableSources.push('COMPANY_FUNDAMENTALS');

          return {
            available: true,
            citationId,
            latest,
            corporateActions: actions,
          };
        })
      : Promise.resolve(null),

    // Data Quality & Feature Drift Telemetry
    domains.monitoring
      ? safeDomainFetch('Data Quality & Drift Monitoring', async () => {
          const [dq, dr] = await Promise.all([
            dataQualityService.getLatestDataQualityStatus({
              symbol: stock?.symbol || undefined,
              interval: '1D',
            }),
            featureDriftService.getDriftMonitoringReport({
              symbol: stock?.symbol || undefined,
              limit: 25,
              correlationId,
            }),
          ]);

          const dqItem = Array.isArray(dq?.reports) && dq.reports.length > 0 ? dq.reports[0] : null;
          const citationId = 'Q1';
          citations.push({
            citationId,
            sourceType: 'MONITORING_TELEMETRY',
            sourceId: `monitoring:${stock?.symbol || 'PLATFORM'}`,
            symbol: stock?.symbol || null,
            title: `${stock?.symbol || 'Platform'} Data Quality & Drift Status`,
            timestamp: dq?.checkedAt || new Date().toISOString(),
            excerpt: `Quality=${dq?.overallStatus || 'UNKNOWN'}, Drift=${dr?.monitoringStatus || 'UNKNOWN'}`,
          });
          availableSources.push('MONITORING_TELEMETRY');

          return {
            available: true,
            citationId,
            dataQuality: dqItem
              ? {
                  status: dqItem.overallStatus,
                  barsChecked: dqItem.barsChecked,
                  missingSessionsCount: dqItem.missingSessionsCount,
                  isStale: dqItem.isStale,
                  latestCandleDate: dqItem.latestCandleDate,
                }
              : {
                  overallStatus: dq?.overallStatus,
                  stocksAudited: dq?.stocksAudited,
                  status: dq?.overallStatus || 'UNAVAILABLE',
                  reason: dq?.pendingMigration ? 'Monitoring tables pending migration' : null,
                },
            drift: {
              monitoringStatus: dr?.monitoringStatus || 'UNKNOWN',
              baselineSource: dr?.baselineSource || 'UNAVAILABLE',
              pendingMigration: Boolean(dr?.pendingMigration || dq?.pendingMigration),
            },
          };
        })
      : Promise.resolve(null),
  ]);

  if (techResult) {
    technicals = techResult;
    if (!techResult.available) unavailableSources.push({ source: 'TECHNICAL_INDICATORS', reason: techResult.reason });
  }
  if (predResult) {
    predictions = predResult;
    if (!predResult.available) unavailableSources.push({ source: 'ML_PREDICTIONS', reason: predResult.reason });
  }
  if (newsResult) {
    newsAndSentiment = newsResult;
    if (!newsResult.available) unavailableSources.push({ source: 'NEWS_EVIDENCE', reason: newsResult.reason });
  }
  if (fundResult) {
    fundamentals = fundResult;
    if (!fundResult.available) unavailableSources.push({ source: 'COMPANY_FUNDAMENTALS', reason: fundResult.reason });
  }
  if (monResult) {
    monitoring = monResult;
    if (!monResult.available) unavailableSources.push({ source: 'MONITORING_TELEMETRY', reason: monResult.reason });
  }

  return {
    intent,
    stock: stockInfo,
    marketPrice,
    technicals,
    predictions,
    newsAndSentiment,
    fundamentals,
    monitoring,
    citations,
    availableSources,
    unavailableSources,
    staleWarnings,
  };
}

export default {
  assembleResearchContext,
};
