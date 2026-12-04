/**
 * StockSense AI — Live Financial News & Deduplicated Persistence Service (Phase 2 Milestone 4)
 * Handles RSS/Atom XML parsing, SHA-256 deduplication, rate-limited feed syncing,
 * ML sentiment enrichment, and honest UNAVAILABLE reporting without fabricated headlines.
 */

import crypto from 'node:crypto';
import axios from 'axios';
import prisma from '../config/prisma.js';
import redisClient, { isRedisReady } from '../config/redis.js';
import mlClientService from './mlClient.service.js';
import cacheService from './cache.service.js';
import { isMissingSchemaError } from './monitoring/prismaSchemaGuard.js';
import contextualSentiment, {
  buildContextualStockIndex,
  scoreArticleContextually,
  resolveDetailedSourceReliability,
  normalizeToCanonicalSentimentLabel,
  toLegacySentimentLabel,
} from './sentiment/contextualSentiment.service.js';
import { CONTEXTUAL_SENTIMENT_VERSION } from '../config/sentiment.config.js';
import { recordSentimentProcessingMetrics } from './retrieval/groundedRetrieval.service.js';
import logger from '../utils/logger.js';

const NEWS_STALE_HOURS = Number(process.env.NEWS_STALE_HOURS || 48);

const LEGAL_SUFFIX_REGEX = /\b(limited|ltd|india|industries|corporation|corp|enterprises|bank)\b/gi;

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isValidHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const NEWS_SYNC_COOLDOWN_KEY = 'stocksense:news:sync_cooldown';
const NEWS_SYNC_COOLDOWN_SECONDS = 300;
const FEED_FETCH_TIMEOUT_MS = 6000;

function decodeXmlText(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeArticleHash(url, title) {
  const canonical = `${String(url || '').trim().toLowerCase()}|${String(title || '').trim().toLowerCase()}`;
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Lightweight deterministic RSS 2.0 / Atom 1.0 feed parser without fragile DOM deps.
 */
export function parseRssOrAtomXml(xmlString, defaultSource = 'Financial RSS') {
  if (!xmlString || typeof xmlString !== 'string') return [];

  const articles = [];
  const itemMatches = [
    ...xmlString.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi),
    ...xmlString.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi),
  ];

  for (const match of itemMatches) {
    const block = match[1] || '';
    const title = decodeXmlText(block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
    const rawLinkTag = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i)?.[1]
      || block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1];
    const url = decodeXmlText(rawLinkTag);
    const summary = decodeXmlText(
      block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1]
      || block.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1]
    );
    const rawDate = decodeXmlText(
      block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1]
      || block.match(/<published\b[^>]*>([\s\S]*?)<\/published>/i)?.[1]
      || block.match(/<updated\b[^>]*>([\s\S]*?)<\/updated>/i)?.[1]
    );
    const sourceTag = decodeXmlText(block.match(/<source\b[^>]*>([\s\S]*?)<\/source>/i)?.[1]);

    if (!title || !url || !isValidHttpUrl(url)) continue;

    const parsedDate = rawDate ? new Date(rawDate) : null;
    const missingOrInvalidDate = !parsedDate || Number.isNaN(parsedDate.getTime());
    const publishedAt = missingOrInvalidDate ? new Date() : parsedDate;

    articles.push({
      title: title.slice(0, 512),
      summary: summary ? summary.slice(0, 2000) : null,
      url: url.slice(0, 1024),
      source: (sourceTag || defaultSource).slice(0, 128),
      publishedAt,
      publishedAtMissing: missingOrInvalidDate,
      externalHash: computeArticleHash(url, title),
    });
  }

  return articles;
}

export function resolveSourceReliability(source = '', url = '') {
  return resolveDetailedSourceReliability(source, url).reliability;
}

/**
 * Builds normalized stock & company alias descriptors for accurate association
 * beyond uppercase ticker strings (e.g. "HDFC Bank" -> HDFCBANK).
 */
export function buildStockAliasIndex(activeStocks = []) {
  return activeStocks.map((s) => {
    const sym = String(s.symbol || '').toUpperCase().trim();
    const fullCompany = String(s.companyName || '').trim();
    const cleanedCore = fullCompany
      .replace(LEGAL_SUFFIX_REGEX, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const aliases = new Set();
    if (fullCompany.length >= 4) aliases.add(fullCompany.toLowerCase());
    if (cleanedCore.length >= 4) aliases.add(cleanedCore.toLowerCase());
    // Common short bank / tech aliases derived strictly from stored company name + symbol
    if (sym === 'HDFCBANK') aliases.add('hdfc bank');
    if (sym === 'ICICIBANK') aliases.add('icici bank');
    if (sym === 'TCS') aliases.add('tata consultancy');

    return {
      id: s.id,
      symbol: sym,
      aliases: Array.from(aliases),
    };
  });
}

/**
 * Associates an article with a canonical stock via symbol or company aliases and scores relevance (0..1).
 */
export function associateArticleAndScoreRelevance(article, aliasIndex = [], explicitStockIdMap = new Map()) {
  const titleUpper = String(article.title || '').toUpperCase();
  const titleLower = titleUpper.toLowerCase();
  const summaryUpper = String(article.summary || '').toUpperCase();
  const summaryLower = summaryUpper.toLowerCase();

  let matchedSymbol = article.symbol ? String(article.symbol).toUpperCase().trim() : null;
  let matchedStockId = article.stockId || (matchedSymbol ? explicitStockIdMap.get(matchedSymbol) || null : null);
  const matchedTerms = [];
  let bestScore = matchedSymbol ? 0.50 : 0.0;

  for (const entry of aliasIndex) {
    const tickerRegex = entry.symbol.length >= 3 ? new RegExp(`\\b${escapeRegExp(entry.symbol)}\\b`) : null;
    const titleTickerHit = tickerRegex ? tickerRegex.test(titleUpper) : false;
    const summaryTickerHit = tickerRegex ? tickerRegex.test(summaryUpper) : false;
    const titleAliasHit = entry.aliases.find((a) => titleLower.includes(a)) || null;
    const summaryAliasHit = entry.aliases.find((a) => summaryLower.includes(a)) || null;

    let score = 0;
    const terms = [];
    if (titleTickerHit) {
      score += 0.55;
      terms.push(entry.symbol);
    }
    if (titleAliasHit) {
      score += 0.45;
      terms.push(titleAliasHit);
    }
    if (summaryTickerHit || summaryAliasHit) {
      score += 0.25;
      if (summaryAliasHit && !terms.includes(summaryAliasHit)) terms.push(summaryAliasHit);
      if (summaryTickerHit && !terms.includes(entry.symbol)) terms.push(entry.symbol);
    }
    if (terms.length >= 2) score += 0.10;
    score = Math.min(1.0, Number(score.toFixed(4)));

    if (score > bestScore && (!matchedSymbol || matchedSymbol === entry.symbol)) {
      bestScore = score;
      matchedSymbol = entry.symbol;
      matchedStockId = entry.id;
      matchedTerms.splice(0, matchedTerms.length, ...terms);
    }
  }

  return {
    stockId: matchedStockId,
    symbol: matchedSymbol,
    relevanceScore: Number(Math.min(1.0, Math.max(0.1, bestScore || 0.2)).toFixed(4)),
    matchedTerms: matchedTerms.length > 0 ? matchedTerms : (matchedSymbol ? [matchedSymbol] : []),
    sourceReliability: resolveSourceReliability(article.source, article.url),
  };
}

export function formatNewsArticle(row) {
  if (!row) return null;
  const polarityNum =
    row.sentimentPolarity !== null && row.sentimentPolarity !== undefined
      ? Number(row.sentimentPolarity)
      : null;
  const canonicalLabel = row.sentimentLabel
    ? normalizeToCanonicalSentimentLabel(row.sentimentLabel, polarityNum ?? 0)
    : null;
  return {
    id: row.id,
    stockId: row.stockId || null,
    symbol: row.symbol || row.stock?.symbol || null,
    companyName: row.stock?.companyName || null,
    title: row.title,
    summary: row.summary || null,
    source: row.source,
    url: row.url,
    publishedAt: new Date(row.publishedAt).toISOString(),
    publishedAtMissing: Boolean(row.publishedAtMissing),
    sentimentPolarity: polarityNum,
    sentimentScore: polarityNum,
    sentimentLabel: canonicalLabel,
    legacySentimentLabel: canonicalLabel ? toLegacySentimentLabel(canonicalLabel) : null,
    sentimentConfidence:
      row.sentimentConfidence !== null && row.sentimentConfidence !== undefined
        ? Number(row.sentimentConfidence)
        : null,
    relevanceScore: row.relevanceScore !== null && row.relevanceScore !== undefined ? Number(row.relevanceScore) : null,
    coverageType: row.coverageType || null,
    matchedTerms: row.matchedTerms || null,
    sourceReliability: row.sourceReliability !== null && row.sourceReliability !== undefined ? Number(row.sourceReliability) : null,
    freshnessScore: row.freshnessScore !== null && row.freshnessScore !== undefined ? Number(row.freshnessScore) : null,
    contextualScore: row.contextualScore !== null && row.contextualScore !== undefined ? Number(row.contextualScore) : null,
    sentimentExplanation: row.sentimentExplanation || null,
    scoringVersion: row.scoringVersion || null,
    fetchedAt: new Date(row.fetchedAt).toISOString(),
  };
}

/**
 * Deduplicates and persists validated news articles, enriching contextual sentiment
 * with per-article failure isolation, idempotent version tagging, and P2022 schema fallback.
 */
export async function ingestArticles(rawArticles = [], { correlationId } = {}) {
  if (!Array.isArray(rawArticles) || rawArticles.length === 0) {
    return { attempted: 0, insertedCount: 0, skippedDuplicates: 0, failedCount: 0 };
  }

  const normalized = [];
  const seenHashes = new Set();
  let failedCount = 0;

  for (const item of rawArticles) {
    try {
      if (!item?.title || !item?.url || !isValidHttpUrl(item.url)) {
        failedCount++;
        continue;
      }
      const cleanTitle = contextualSentiment.sanitizeArticleText(String(item.title), 512);
      if (!cleanTitle) {
        failedCount++;
        continue;
      }
      const hash = item.externalHash || computeArticleHash(item.url, cleanTitle);
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);

      const hasValidExplicitDate = Boolean(item.publishedAt) && !Number.isNaN(new Date(item.publishedAt).getTime());
      const publishedAtMissing = Boolean(item.publishedAtMissing) || !hasValidExplicitDate;
      const pubDate = hasValidExplicitDate ? new Date(item.publishedAt) : new Date();

      normalized.push({
        stockId: item.stockId || null,
        symbol: item.symbol ? String(item.symbol).toUpperCase().trim() : null,
        title: cleanTitle,
        summary: item.summary ? contextualSentiment.sanitizeArticleText(String(item.summary), 2000) : null,
        source: String(item.source || 'Financial News').trim().slice(0, 128),
        url: String(item.url).trim().slice(0, 1024),
        externalHash: hash,
        publishedAt: pubDate,
        publishedAtMissing,
        sentimentPolarity: item.sentimentPolarity ?? null,
        sentimentLabel: item.sentimentLabel ?? null,
      });
    } catch {
      failedCount++;
    }
  }

  if (normalized.length === 0) {
    recordSentimentProcessingMetrics({ skipped: failedCount });
    return { attempted: 0, insertedCount: 0, skippedDuplicates: 0, failedCount };
  }

  // Filter out existing URLs or externalHashes already persisted in PostgreSQL
  const existing = await prisma.newsArticle.findMany({
    where: {
      OR: [
        { externalHash: { in: normalized.map((n) => n.externalHash) } },
        { url: { in: normalized.map((n) => n.url) } },
      ],
    },
    select: { externalHash: true, url: true },
  });

  const existingHashes = new Set(existing.map((e) => e.externalHash));
  const existingUrls = new Set(existing.map((e) => e.url));
  const fresh = normalized.filter(
    (n) => !existingHashes.has(n.externalHash) && !existingUrls.has(n.url)
  );

  if (fresh.length === 0) {
    recordSentimentProcessingMetrics({ skipped: normalized.length });
    return {
      attempted: normalized.length,
      insertedCount: 0,
      skippedDuplicates: normalized.length,
      failedCount,
    };
  }

  // Resolve symbol, company alias, and sector metadata -> canonical NSE-prioritized index
  const rawActiveStocks = await prisma.stock.findMany({
    where: { isActive: true, instrumentType: 'EQUITY' },
    orderBy: [{ exchange: { code: 'desc' } }, { symbol: 'asc' }],
    select: {
      id: true,
      symbol: true,
      companyName: true,
      sector: true,
      industry: true,
      exchange: { select: { code: true } },
    },
    take: 6000,
  });
  const contextualIndex = buildContextualStockIndex(rawActiveStocks);
  const symbolToStock = new Map();
  for (const s of rawActiveStocks) {
    if (!symbolToStock.has(s.symbol)) symbolToStock.set(s.symbol, s);
  }

  // Best-effort ML base sentiment scoring for articles missing precomputed polarity
  const needSentiment = fresh.filter((a) => a.sentimentPolarity === null);
  const mlScoreMap = new Map();
  if (needSentiment.length > 0) {
    try {
      const mlRes = await mlClientService.analyzeSentiment(
        'MARKET',
        needSentiment.map((a, idx) => ({
          id: `art-${idx}`,
          title: a.title,
          summary: a.summary || undefined,
          source: a.source,
          published_at: a.publishedAt.toISOString(),
        })),
        { correlationId }
      );
      if (Array.isArray(mlRes?.headlines)) {
        mlRes.headlines.forEach((scored, idx) => {
          if (needSentiment[idx]) {
            mlScoreMap.set(needSentiment[idx].externalHash, scored);
          }
        });
      }
    } catch (err) {
      logger.warn('ML sentiment unavailable during ingest; using deterministic contextual fallback:', {
        error: err.message,
      });
    }
  }

  const evaluatedRows = [];
  let insufficientCount = 0;
  for (const item of fresh) {
    try {
      const mlScored =
        item.sentimentPolarity !== null
          ? { polarity: Number(item.sentimentPolarity), label: item.sentimentLabel }
          : (mlScoreMap.get(item.externalHash) || null);

      const explicitStock = item.symbol ? symbolToStock.get(item.symbol) || null : null;
      const ctx = scoreArticleContextually(item, {
        mlScore: mlScored,
        stockIndex: contextualIndex,
        targetStock: explicitStock,
      });

      if (ctx.coverageType === 'UNRELATED' || !item.summary) {
        insufficientCount++;
      }

      evaluatedRows.push({
        stockId: item.stockId || ctx.stockId,
        symbol: item.symbol || ctx.symbol,
        title: item.title,
        summary: item.summary,
        source: item.source,
        url: item.url,
        externalHash: item.externalHash,
        publishedAt: item.publishedAt,
        publishedAtMissing: item.publishedAtMissing,
        sentimentPolarity: ctx.sentimentScore,
        sentimentLabel: ctx.sentimentLabel,
        sentimentConfidence: ctx.confidence,
        relevanceScore: ctx.relevanceScore,
        coverageType: ctx.coverageType,
        matchedTerms: ctx.matchedTerms,
        sourceReliability: ctx.sourceReliability,
        freshnessScore: ctx.freshnessScore,
        contextualScore: ctx.contextualScore,
        sentimentExplanation: ctx.explanation,
        scoringVersion: ctx.scoringVersion,
        scoredAt: new Date(),
      });
    } catch (itemErr) {
      failedCount++;
      logger.warn('Per-article contextual scoring skipped item:', { error: itemErr.message });
    }
  }

  let created = { count: 0 };
  if (evaluatedRows.length > 0) {
    try {
      created = await prisma.newsArticle.createMany({
        data: evaluatedRows,
        skipDuplicates: true,
      });
    } catch (err) {
      if (isMissingSchemaError(err)) {
        // Strip M2/M1 additive columns cleanly if DB schema hasn't applied latest migration yet
        const legacyRows = evaluatedRows.map(
          ({
            publishedAtMissing: _pm,
            sentimentConfidence: _sc,
            coverageType: _ct,
            freshnessScore: _fs,
            contextualScore: _cs,
            sentimentExplanation: _se,
            scoringVersion: _sv,
            scoredAt: _sa,
            ...m1Rest
          }) => m1Rest
        );
        try {
          created = await prisma.newsArticle.createMany({
            data: legacyRows,
            skipDuplicates: true,
          });
        } catch (err2) {
          if (isMissingSchemaError(err2)) {
            const baseRows = legacyRows.map(
              ({ relevanceScore: _r, matchedTerms: _m, sourceReliability: _s, ...base }) => base
            );
            created = await prisma.newsArticle.createMany({
              data: baseRows,
              skipDuplicates: true,
            });
          } else {
            throw err2;
          }
        }
      } else {
        throw err;
      }
    }
  }

  recordSentimentProcessingMetrics({
    processed: created.count,
    skipped: normalized.length - evaluatedRows.length + (evaluatedRows.length - created.count),
    insufficient: insufficientCount,
  });

  if (created.count > 0) {
    await Promise.all([
      cacheService.invalidatePattern(cacheService.buildKey('stocks:sentiment', '*')),
      cacheService.invalidatePattern(cacheService.buildKey('news:search', '*')),
    ]).catch(() => {});
  }

  return {
    attempted: normalized.length,
    insertedCount: created.count,
    skippedDuplicates: normalized.length - evaluatedRows.length + (evaluatedRows.length - created.count),
    failedCount,
  };
}

/**
 * Fetches configured public RSS feeds subject to Redis rate-limit cooldown.
 */
export async function syncConfiguredNewsFeeds({
  feedUrls = null,
  httpClient = axios,
  force = false,
  correlationId,
} = {}) {
  const configuredList = Array.isArray(feedUrls)
    ? feedUrls
    : String(process.env.NEWS_RSS_FEED_URLS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

  if (configuredList.length === 0) {
    return {
      configured: false,
      status: 'UNCONFIGURED',
      fetchedCount: 0,
      insertedCount: 0,
      message: 'No external NEWS_RSS_FEED_URLS configured; serving persisted articles only.',
    };
  }

  if (!force && isRedisReady()) {
    const onCooldown = await redisClient.get(NEWS_SYNC_COOLDOWN_KEY).catch(() => null);
    if (onCooldown) {
      return {
        configured: true,
        status: 'RATE_LIMITED',
        fetchedCount: 0,
        insertedCount: 0,
        message: 'News feed sync is inside cooldown window.',
      };
    }
  }

  const startTime = Date.now();
  const allParsed = [];
  const feedErrors = [];
  for (const url of configuredList) {
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const resp = await httpClient.get(url, {
          timeout: FEED_FETCH_TIMEOUT_MS,
          headers: { 'User-Agent': 'StockSenseAI/1.0 NewsReader' },
        });
        const host = (() => {
          try {
            return new URL(url).hostname;
          } catch {
            return 'RSS Feed';
          }
        })();
        allParsed.push(...parseRssOrAtomXml(String(resp?.data || ''), host));
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) {
      feedErrors.push({ url, error: lastErr.message });
      logger.warn('RSS feed fetch failed:', { url, error: lastErr.message });
    }
  }

  const result = await ingestArticles(allParsed, { correlationId });
  const syncStatus =
    feedErrors.length === configuredList.length && allParsed.length === 0
      ? 'FAILED'
      : (feedErrors.length > 0 ? 'PARTIAL' : 'SUCCESS');

  await prisma.dataSourceLog.create({
    data: {
      provider: 'RSS_FEEDS',
      operation: 'SYNC_NEWS',
      status: syncStatus,
      recordsProcessed: result.insertedCount,
      errorMessage: feedErrors.length > 0 ? JSON.stringify({ feedErrors }) : null,
      executionTimeMs: Date.now() - startTime,
    },
  }).catch(() => {});

  if (isRedisReady()) {
    await redisClient.setex(NEWS_SYNC_COOLDOWN_KEY, NEWS_SYNC_COOLDOWN_SECONDS, '1').catch(() => {});
  }

  return {
    configured: true,
    status: syncStatus === 'FAILED' ? 'FAILED' : (allParsed.length > 0 ? 'SYNCED' : 'NO_ITEMS'),
    syncStatus,
    feedCount: configuredList.length,
    failedFeedsCount: feedErrors.length,
    feedErrors,
    fetchedCount: allParsed.length,
    insertedCount: result.insertedCount,
    skippedDuplicates: result.skippedDuplicates,
  };
}

export async function listNewsArticles({
  symbol = null,
  stockId = null,
  sentimentLabel = null,
  limit = 30,
} = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
  const where = {};

  if (stockId) {
    where.stockId = stockId;
  } else if (symbol && String(symbol).trim()) {
    where.symbol = String(symbol).toUpperCase().trim();
  }

  if (sentimentLabel) {
    const up = String(sentimentLabel).toUpperCase().trim();
    if (['BULLISH', 'BEARISH', 'NEUTRAL', 'POSITIVE', 'NEGATIVE'].includes(up)) {
      const canonical = normalizeToCanonicalSentimentLabel(up);
      const legacy = toLegacySentimentLabel(canonical);
      where.sentimentLabel = { in: Array.from(new Set([canonical, legacy])) };
    }
  }

  let rows;
  try {
    rows = await prisma.newsArticle.findMany({
      where,
      orderBy: { publishedAt: 'desc' },
      take: safeLimit,
      include: {
        stock: { select: { id: true, symbol: true, companyName: true } },
      },
    });
  } catch (err) {
    if (isMissingSchemaError(err)) {
      rows = await prisma.newsArticle.findMany({
        where,
        orderBy: { publishedAt: 'desc' },
        take: safeLimit,
        select: {
          id: true,
          stockId: true,
          symbol: true,
          title: true,
          summary: true,
          source: true,
          url: true,
          publishedAt: true,
          sentimentPolarity: true,
          sentimentLabel: true,
          fetchedAt: true,
          stock: { select: { id: true, symbol: true, companyName: true } },
        },
      });
    } else {
      throw err;
    }
  }

  const articles = rows.map(formatNewsArticle);
  const hasData = articles.length > 0;

  return {
    status: hasData ? 'AVAILABLE' : 'UNAVAILABLE',
    hasData,
    count: articles.length,
    articles,
    message: hasData
      ? null
      : 'No verified financial news articles have been ingested yet.',
  };
}

export async function getPersistedHeadlinesForStock(stockId, symbol, limit = 15) {
  const rows = await prisma.newsArticle.findMany({
    where: {
      OR: [
        ...(stockId ? [{ stockId }] : []),
        ...(symbol ? [{ symbol: String(symbol).toUpperCase() }] : []),
      ],
    },
    orderBy: { publishedAt: 'desc' },
    take: limit,
    select: {
      id: true,
      title: true,
      summary: true,
      source: true,
      publishedAt: true,
    },
  });

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    summary: r.summary || undefined,
    source: r.source,
    published_at: new Date(r.publishedAt).toISOString(),
  }));
}

export async function getPersistedArticlesForStock(stockId, symbol, limit = 50) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const where = {
    OR: [
      ...(stockId ? [{ stockId }] : []),
      ...(symbol ? [{ symbol: String(symbol).toUpperCase() }] : []),
    ],
  };

  try {
    return await prisma.newsArticle.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { fetchedAt: 'desc' }],
      take: safeLimit,
      include: {
        stock: { select: { id: true, symbol: true, companyName: true, sector: true, industry: true } },
      },
    });
  } catch (err) {
    if (isMissingSchemaError(err)) {
      return prisma.newsArticle.findMany({
        where,
        orderBy: [{ publishedAt: 'desc' }, { fetchedAt: 'desc' }],
        take: safeLimit,
        select: {
          id: true,
          stockId: true,
          symbol: true,
          title: true,
          summary: true,
          source: true,
          url: true,
          externalHash: true,
          publishedAt: true,
          sentimentPolarity: true,
          sentimentLabel: true,
          fetchedAt: true,
          stock: { select: { id: true, symbol: true, companyName: true } },
        },
      });
    }
    throw err;
  }
}

/**
 * Idempotently recomputes contextual sentiment on persisted articles needing current scoringVersion.
 */
export async function recomputeStaleArticleSentiments({ batchSize = 50, force = false } = {}) {
  const safeBatch = Math.max(1, Math.min(200, Number(batchSize) || 50));
  let candidates = [];
  try {
    candidates = await prisma.newsArticle.findMany({
      where: force ? {} : { OR: [{ scoringVersion: null }, { scoringVersion: { not: CONTEXTUAL_SENTIMENT_VERSION } }] },
      orderBy: { publishedAt: 'desc' },
      take: safeBatch,
      include: { stock: { select: { id: true, symbol: true, companyName: true, sector: true, industry: true } } },
    });
  } catch (err) {
    if (isMissingSchemaError(err)) {
      return { status: 'PENDING_MIGRATION', updatedCount: 0, skippedCount: 0 };
    }
    throw err;
  }

  let updatedCount = 0;
  let skippedCount = 0;
  for (const row of candidates) {
    if (!force && row.scoringVersion === CONTEXTUAL_SENTIMENT_VERSION) {
      skippedCount++;
      continue;
    }
    const ctx = scoreArticleContextually(row, {
      mlScore:
        row.sentimentPolarity !== null && row.sentimentPolarity !== undefined
          ? { polarity: Number(row.sentimentPolarity), label: row.sentimentLabel }
          : null,
      targetStock: row.stock || null,
    });
    await prisma.newsArticle.update({
      where: { id: row.id },
      data: {
        sentimentPolarity: ctx.sentimentScore,
        sentimentLabel: ctx.sentimentLabel,
        sentimentConfidence: ctx.confidence,
        relevanceScore: ctx.relevanceScore,
        coverageType: ctx.coverageType,
        matchedTerms: ctx.matchedTerms,
        sourceReliability: ctx.sourceReliability,
        freshnessScore: ctx.freshnessScore,
        contextualScore: ctx.contextualScore,
        sentimentExplanation: ctx.explanation,
        scoringVersion: ctx.scoringVersion,
        scoredAt: new Date(),
      },
    });
    updatedCount++;
  }

  recordSentimentProcessingMetrics({ processed: updatedCount, skipped: skippedCount });
  if (updatedCount > 0) {
    await cacheService.invalidatePattern(cacheService.buildKey('stocks:sentiment', '*')).catch(() => {});
  }
  return { status: 'SUCCESS', scoringVersion: CONTEXTUAL_SENTIMENT_VERSION, updatedCount, skippedCount };
}

export async function getNewsFreshnessSummary(prismaClient = prisma, referenceNow = new Date()) {
  const configured = String(process.env.NEWS_RSS_FEED_URLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean).length > 0;

  const [totalArticles, latestArticle, distinctStocks, latestSyncLog] = await Promise.all([
    prismaClient.newsArticle.count(),
    prismaClient.newsArticle.findFirst({
      orderBy: [{ publishedAt: 'desc' }, { fetchedAt: 'desc' }],
      select: { publishedAt: true, fetchedAt: true, source: true },
    }),
    prismaClient.newsArticle.groupBy({
      by: ['symbol'],
      where: { symbol: { not: null } },
    }),
    prismaClient.dataSourceLog.findFirst({
      where: { operation: 'SYNC_NEWS' },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  let status;
  let ageHours = null;
  if (totalArticles === 0) {
    status = configured ? 'UNAVAILABLE' : 'UNCONFIGURED';
  } else {
    const refMs = new Date(latestArticle.fetchedAt || latestArticle.publishedAt).getTime();
    ageHours = Number(((referenceNow.getTime() - refMs) / 3600000).toFixed(2));
    status = ageHours > NEWS_STALE_HOURS ? 'STALE' : 'CURRENT';
  }

  return {
    configured,
    status,
    totalArticles,
    linkedSymbolsCount: Array.isArray(distinctStocks) ? distinctStocks.length : 0,
    latestPublishedAt: latestArticle?.publishedAt ? new Date(latestArticle.publishedAt).toISOString() : null,
    latestFetchedAt: latestArticle?.fetchedAt ? new Date(latestArticle.fetchedAt).toISOString() : null,
    latestSource: latestArticle?.source || null,
    ageHours,
    lastSyncStatus: latestSyncLog?.status || null,
    lastSyncAt: latestSyncLog?.createdAt ? new Date(latestSyncLog.createdAt).toISOString() : null,
    lastSyncError: latestSyncLog?.status === 'FAILED' || latestSyncLog?.status === 'PARTIAL' ? latestSyncLog.errorMessage : null,
  };
}

export default {
  computeArticleHash,
  parseRssOrAtomXml,
  buildStockAliasIndex,
  associateArticleAndScoreRelevance,
  resolveSourceReliability,
  formatNewsArticle,
  ingestArticles,
  syncConfiguredNewsFeeds,
  listNewsArticles,
  getPersistedHeadlinesForStock,
  getPersistedArticlesForStock,
  recomputeStaleArticleSentiments,
  getNewsFreshnessSummary,
};
