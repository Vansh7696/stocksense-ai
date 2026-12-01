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
import logger from '../utils/logger.js';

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

    const parsedDate = rawDate ? new Date(rawDate) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

    articles.push({
      title: title.slice(0, 512),
      summary: summary ? summary.slice(0, 2000) : null,
      url: url.slice(0, 1024),
      source: (sourceTag || defaultSource).slice(0, 128),
      publishedAt,
      externalHash: computeArticleHash(url, title),
    });
  }

  return articles;
}

export function formatNewsArticle(row) {
  if (!row) return null;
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
    sentimentPolarity: row.sentimentPolarity !== null ? Number(row.sentimentPolarity) : null,
    sentimentLabel: row.sentimentLabel || null,
    fetchedAt: new Date(row.fetchedAt).toISOString(),
  };
}

/**
 * Deduplicates and persists validated news articles, enriching sentiment via FastAPI when reachable.
 */
export async function ingestArticles(rawArticles = [], { correlationId } = {}) {
  if (!Array.isArray(rawArticles) || rawArticles.length === 0) {
    return { attempted: 0, insertedCount: 0, skippedDuplicates: 0 };
  }

  const normalized = [];
  const seenHashes = new Set();

  for (const item of rawArticles) {
    if (!item?.title || !item?.url || !isValidHttpUrl(item.url)) continue;
    const hash = item.externalHash || computeArticleHash(item.url, item.title);
    if (seenHashes.has(hash)) continue;
    seenHashes.add(hash);

    const pubDate = item.publishedAt ? new Date(item.publishedAt) : new Date();
    normalized.push({
      stockId: item.stockId || null,
      symbol: item.symbol ? String(item.symbol).toUpperCase().trim() : null,
      title: String(item.title).trim().slice(0, 512),
      summary: item.summary ? String(item.summary).trim().slice(0, 2000) : null,
      source: String(item.source || 'Financial News').trim().slice(0, 128),
      url: String(item.url).trim().slice(0, 1024),
      externalHash: hash,
      publishedAt: Number.isNaN(pubDate.getTime()) ? new Date() : pubDate,
      sentimentPolarity: item.sentimentPolarity ?? null,
      sentimentLabel: item.sentimentLabel ?? null,
    });
  }

  if (normalized.length === 0) {
    return { attempted: 0, insertedCount: 0, skippedDuplicates: 0 };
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
    return {
      attempted: normalized.length,
      insertedCount: 0,
      skippedDuplicates: normalized.length,
    };
  }

  // Resolve symbol -> stockId links where missing (unescaped symbols safely escaped)
  const activeStocks = await prisma.stock.findMany({
    where: { isActive: true },
    select: { id: true, symbol: true },
    take: 2500,
  });
  const symbolToId = new Map();
  for (const s of activeStocks) {
    if (!symbolToId.has(s.symbol)) symbolToId.set(s.symbol, s.id);
  }

  for (const item of fresh) {
    if (!item.stockId && item.symbol && symbolToId.has(item.symbol)) {
      item.stockId = symbolToId.get(item.symbol);
    } else if (!item.symbol) {
      const upperTitle = item.title.toUpperCase();
      for (const [sym, sId] of symbolToId.entries()) {
        if (sym.length >= 3 && new RegExp(`\\b${escapeRegExp(sym)}\\b`).test(upperTitle)) {
          item.symbol = sym;
          item.stockId = sId;
          break;
        }
      }
    }
  }

  // Best-effort ML sentiment scoring for articles missing precomputed sentiment
  const needSentiment = fresh.filter((a) => a.sentimentPolarity === null);
  if (needSentiment.length > 0) {
    try {
      const mlRes = await mlClientService.analyzeSentiment(
        'MARKET',
        needSentiment.map((a, idx) => ({
          id: `art-${idx}`,
          title: a.title,
          source: a.source,
          published_at: a.publishedAt.toISOString(),
        })),
        { correlationId }
      );
      if (Array.isArray(mlRes?.headlines)) {
        mlRes.headlines.forEach((scored, idx) => {
          if (needSentiment[idx]) {
            needSentiment[idx].sentimentPolarity = scored.polarity;
            needSentiment[idx].sentimentLabel = scored.label;
          }
        });
      }
    } catch (err) {
      logger.warn('News sentiment enrichment skipped (ML unavailable):', { error: err.message });
    }
  }

  const created = await prisma.newsArticle.createMany({
    data: fresh,
    skipDuplicates: true,
  });

  if (created.count > 0) {
    await cacheService
      .invalidatePattern(cacheService.buildKey('stocks:sentiment', '*'))
      .catch(() => {});
  }

  return {
    attempted: normalized.length,
    insertedCount: created.count,
    skippedDuplicates: normalized.length - created.count,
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

  const allParsed = [];
  for (const url of configuredList) {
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
    } catch (err) {
      logger.warn('RSS feed fetch failed:', { url, error: err.message });
    }
  }

  const result = await ingestArticles(allParsed, { correlationId });

  if (isRedisReady()) {
    await redisClient.setex(NEWS_SYNC_COOLDOWN_KEY, NEWS_SYNC_COOLDOWN_SECONDS, '1').catch(() => {});
  }

  return {
    configured: true,
    status: allParsed.length > 0 ? 'SYNCED' : 'NO_ITEMS',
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

  if (sentimentLabel && ['BULLISH', 'BEARISH', 'NEUTRAL'].includes(String(sentimentLabel).toUpperCase())) {
    where.sentimentLabel = String(sentimentLabel).toUpperCase();
  }

  const rows = await prisma.newsArticle.findMany({
    where,
    orderBy: { publishedAt: 'desc' },
    take: safeLimit,
    include: {
      stock: { select: { id: true, symbol: true, companyName: true } },
    },
  });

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
      source: true,
      publishedAt: true,
    },
  });

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    source: r.source,
    published_at: new Date(r.publishedAt).toISOString(),
  }));
}

export default {
  computeArticleHash,
  parseRssOrAtomXml,
  formatNewsArticle,
  ingestArticles,
  syncConfiguredNewsFeeds,
  listNewsArticles,
  getPersistedHeadlinesForStock,
};
