/**
 * StockSense AI — Phase 3 Milestone 2: Grounded News & Evidence Retrieval Engine
 *
 * Uses PostgreSQL full-text search (parameterized to_tsvector / plainto_tsquery via Prisma.sql)
 * combined with deterministic multi-field BM25 scoring, article relevance, time decay, and
 * source reliability to retrieve ranked, citable evidence without fabricating content.
 */

import { Prisma } from '@prisma/client';
import defaultPrisma from '../../config/prisma.js';
import { RETRIEVAL_CONFIG, CONTEXTUAL_SENTIMENT_VERSION } from '../../config/sentiment.config.js';
import {
  sanitizeArticleText,
  normalizeToCanonicalSentimentLabel,
  toLegacySentimentLabel,
  computeTimeDecay,
  resolveDetailedSourceReliability,
  evaluateArticleStockRelevance,
  scoreArticleContextually,
  buildHeadlineFingerprint,
  computeJaccardSimilarity,
} from '../sentiment/contextualSentiment.service.js';
import { isMissingSchemaError } from '../monitoring/prismaSchemaGuard.js';
import { toKolkataDateString } from '../../utils/tradingCalendar.js';
import logger from '../../utils/logger.js';

const telemetryState = {
  retrievalQueriesTotal: 0,
  retrievalErrorsTotal: 0,
  lastRetrievalAt: null,
  lastRetrievalLatencyMs: null,
  avgRetrievalLatencyMs: 0,
  lastRetrievalResultCount: 0,
  sentimentProcessedTotal: 0,
  sentimentSkippedTotal: 0,
  sentimentInsufficientTotal: 0,
  lastSentimentRunAt: null,
  lastSentimentError: null,
};

export function recordSentimentProcessingMetrics({
  processed = 0,
  skipped = 0,
  insufficient = 0,
  error = null,
} = {}) {
  telemetryState.sentimentProcessedTotal += Number(processed) || 0;
  telemetryState.sentimentSkippedTotal += Number(skipped) || 0;
  telemetryState.sentimentInsufficientTotal += Number(insufficient) || 0;
  telemetryState.lastSentimentRunAt = new Date().toISOString();
  telemetryState.lastSentimentError = error ? String(error) : null;
}

export function getIntelligenceTelemetrySnapshot() {
  return {
    scoringVersion: CONTEXTUAL_SENTIMENT_VERSION,
    sentiment: {
      articlesProcessed: telemetryState.sentimentProcessedTotal,
      articlesSkipped: telemetryState.sentimentSkippedTotal,
      articlesInsufficientData: telemetryState.sentimentInsufficientTotal,
      lastRunAt: telemetryState.lastSentimentRunAt,
      lastError: telemetryState.lastSentimentError,
    },
    retrieval: {
      totalQueries: telemetryState.retrievalQueriesTotal,
      errorCount: telemetryState.retrievalErrorsTotal,
      lastLatencyMs: telemetryState.lastRetrievalLatencyMs,
      avgLatencyMs: telemetryState.avgRetrievalLatencyMs,
      lastResultCount: telemetryState.lastRetrievalResultCount,
      lastQueryAt: telemetryState.lastRetrievalAt,
    },
  };
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function round4(val) {
  return Math.round(Number(val) * 10000) / 10000;
}

/**
 * Validates and normalizes bounded search & evidence parameters.
 */
export function validateRetrievalQueryParams(raw = {}) {
  const errors = [];

  const qRaw = raw.q ?? raw.query ?? raw.keywords ?? '';
  const query = sanitizeArticleText(String(qRaw || ''), RETRIEVAL_CONFIG.maxQueryLength);

  const symbol = raw.symbol ? String(raw.symbol).trim().toUpperCase().slice(0, 32) : null;
  const company = raw.company ? sanitizeArticleText(String(raw.company), 80) : null;
  const topic = raw.topic ? sanitizeArticleText(String(raw.topic), 64) : null;
  const source = raw.source ? sanitizeArticleText(String(raw.source), 64) : null;

  let sentimentFilter = null;
  if (raw.sentiment) {
    const up = String(raw.sentiment).trim().toUpperCase();
    if (!['POSITIVE', 'NEGATIVE', 'NEUTRAL', 'BULLISH', 'BEARISH'].includes(up)) {
      errors.push('Invalid sentiment filter; allowed: POSITIVE, NEGATIVE, NEUTRAL, BULLISH, BEARISH.');
    } else {
      sentimentFilter = normalizeToCanonicalSentimentLabel(up);
    }
  }

  let fromDate = null;
  if (raw.from) {
    const rawFrom = String(raw.from).trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom)
      ? new Date(`${rawFrom}T00:00:00.000+05:30`)
      : new Date(rawFrom);
    if (Number.isNaN(parsed.getTime())) {
      errors.push('Invalid "from" date filter.');
    } else {
      fromDate = parsed;
    }
  }

  let toDate = null;
  if (raw.to) {
    const rawTo = String(raw.to).trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(rawTo)
      ? new Date(`${rawTo}T23:59:59.999+05:30`)
      : new Date(rawTo);
    if (Number.isNaN(parsed.getTime())) {
      errors.push('Invalid "to" date filter.');
    } else {
      toDate = parsed;
    }
  }

  if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
    errors.push('"from" date cannot be after "to" date.');
  }

  let minRelevance = 0;
  if (raw.minRelevance !== undefined && raw.minRelevance !== null && raw.minRelevance !== '') {
    const num = Number(raw.minRelevance);
    if (!Number.isFinite(num) || num < 0 || num > 1) {
      errors.push('minRelevance must be a number between 0 and 1.');
    } else {
      minRelevance = num;
    }
  }

  const page = raw.page !== undefined ? Math.max(1, Math.min(100, Math.floor(Number(raw.page) || 1))) : 1;
  const limitRaw = raw.limit !== undefined ? Number(raw.limit) : RETRIEVAL_CONFIG.defaultLimit;
  const limit = Number.isFinite(limitRaw)
    ? clamp(Math.floor(limitRaw), 1, RETRIEVAL_CONFIG.maxLimit)
    : RETRIEVAL_CONFIG.defaultLimit;

  return {
    valid: errors.length === 0,
    errors,
    params: {
      query,
      symbol,
      company,
      topic,
      source,
      sentiment: sentimentFilter,
      fromDate,
      toDate,
      minRelevance,
      page,
      limit,
    },
  };
}

/**
 * Generates an XSS-safe supporting excerpt pointing explicitly to headline-only vs summary-backed text.
 */
export function buildEvidenceExcerpt(article, queryTokens = []) {
  const cleanTitle = sanitizeArticleText(article?.title || '', 512);
  const cleanSummary = sanitizeArticleText(article?.summary || '', 2000);

  if (!cleanSummary) {
    return {
      excerpt: cleanTitle,
      excerptSource: 'HEADLINE_ONLY',
      hasFullSummary: false,
    };
  }

  // Pick sentence containing query tokens when possible
  const sentences = cleanSummary.split(/(?<=[.!?])\s+/).filter(Boolean);
  let chosen = sentences[0] || cleanSummary;
  if (queryTokens.length > 0 && sentences.length > 1) {
    const hit = sentences.find((sent) => {
      const low = sent.toLowerCase();
      return queryTokens.some((tok) => low.includes(tok));
    });
    if (hit) chosen = hit;
  }

  const snippet = chosen.length > 280 ? `${chosen.slice(0, 277)}...` : chosen;
  return {
    excerpt: `${cleanTitle} — ${snippet}`,
    excerptSource: 'HEADLINE_AND_SUMMARY',
    hasFullSummary: true,
  };
}

function tokenizeQueryTerms(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 12);
}

/**
 * Deterministic Okapi BM25 lexical similarity over a bounded candidate document pool.
 */
export function computeBm25Scores(docs = [], queryTerms = []) {
  if (!Array.isArray(docs) || docs.length === 0 || queryTerms.length === 0) {
    return docs.map(() => 0);
  }

  const { k1, b } = RETRIEVAL_CONFIG.bm25;
  const docTokensList = docs.map((d) => {
    const combined = `${sanitizeArticleText(d.title || '', 512)} ${sanitizeArticleText(d.summary || '', 2000)} ${d.symbol || ''} ${d.stock?.companyName || ''}`;
    return combined
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2);
  });

  const N = docs.length;
  const totalLen = docTokensList.reduce((acc, toks) => acc + toks.length, 0);
  const avgdl = totalLen > 0 ? totalLen / N : 1;

  const dfMap = new Map();
  for (const term of queryTerms) {
    let df = 0;
    for (const toks of docTokensList) {
      if (toks.includes(term)) df++;
    }
    dfMap.set(term, df);
  }

  const rawScores = docTokensList.map((toks, docIdx) => {
    const dl = toks.length || 1;
    let score = 0;
    for (const term of queryTerms) {
      let tf = 0;
      for (const tok of toks) {
        if (tok === term) tf++;
      }
      if (tf === 0) continue;
      const df = dfMap.get(term) || 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const denom = tf + k1 * (1 - b + (b * dl) / avgdl);
      score += idf * ((tf * (k1 + 1)) / denom);
    }
    // Include PostgreSQL ts_rank boost if present from $queryRaw FTS query
    const pgRank = Number(docs[docIdx]?.ftsRank || 0);
    return score + pgRank * 2.0;
  });

  const maxRaw = Math.max(...rawScores, 0);
  if (maxRaw <= 0) return rawScores.map(() => 0);
  return rawScores.map((s) => round4(clamp(s / Math.max(maxRaw, 2.5), 0, 1)));
}

/**
 * Queries bounded candidate articles using PostgreSQL FTS ($queryRaw) when text query exists,
 * falling back cleanly to Prisma ORM filters when FTS returns none, text is empty, or DB is mocked.
 */
async function fetchBoundedCandidates(prismaClient, params) {
  const {
    query,
    symbol,
    company,
    topic,
    source,
    sentiment,
    fromDate,
    toDate,
  } = params;

  const combinedTextQuery = [query, company, topic].filter(Boolean).join(' ').trim();
  const safeCap = RETRIEVAL_CONFIG.maxCandidateFetch;

  // Build base Prisma where filter (never unbounded table scan)
  const where = {};
  if (symbol) where.symbol = symbol;
  if (source) where.source = { contains: source, mode: 'insensitive' };
  if (fromDate || toDate) {
    where.publishedAt = {
      ...(fromDate ? { gte: fromDate } : {}),
      ...(toDate ? { lte: toDate } : {}),
    };
  }
  if (sentiment) {
    const legacy = toLegacySentimentLabel(sentiment);
    where.sentimentLabel = { in: Array.from(new Set([sentiment, legacy])) };
  }

  let ftsRankMap = new Map();
  let ftsMatchedIds = null;

  if (combinedTextQuery && typeof prismaClient?.$queryRaw === 'function') {
    try {
      const ftsRows = await prismaClient.$queryRaw(
        Prisma.sql`
          SELECT "id",
                 ts_rank_cd(
                   to_tsvector('english', coalesce("title", '') || ' ' || coalesce("summary", '') || ' ' || coalesce("symbol", '')),
                   plainto_tsquery('english', ${combinedTextQuery})
                 ) AS rank
          FROM "news_articles"
          WHERE to_tsvector('english', coalesce("title", '') || ' ' || coalesce("summary", '') || ' ' || coalesce("symbol", ''))
                @@ plainto_tsquery('english', ${combinedTextQuery})
            ${symbol ? Prisma.sql`AND "symbol" = ${symbol}` : Prisma.empty}
            ${fromDate ? Prisma.sql`AND "publishedAt" >= ${fromDate}` : Prisma.empty}
            ${toDate ? Prisma.sql`AND "publishedAt" <= ${toDate}` : Prisma.empty}
          ORDER BY rank DESC, "publishedAt" DESC
          LIMIT ${safeCap}
        `
      );
      if (Array.isArray(ftsRows) && ftsRows.length > 0) {
        ftsMatchedIds = ftsRows.map((r) => r.id);
        for (const r of ftsRows) {
          ftsRankMap.set(r.id, Number(r.rank || 0));
        }
      }
    } catch (ftsErr) {
      logger.debug('[GroundedRetrieval] PostgreSQL FTS query fell back to Prisma ORM filter:', {
        error: ftsErr.message,
      });
    }
  }

  // Fallback ORM keyword OR clause when FTS returned empty (e.g. partial ticker/substring or mock Prisma)
  const ormWhere = { ...where };
  if (ftsMatchedIds) {
    ormWhere.id = { in: ftsMatchedIds };
  } else if (combinedTextQuery) {
    const terms = tokenizeQueryTerms(combinedTextQuery);
    if (terms.length > 0) {
      ormWhere.OR = terms.flatMap((t) => [
        { title: { contains: t, mode: 'insensitive' } },
        { summary: { contains: t, mode: 'insensitive' } },
        { symbol: { contains: t.toUpperCase() } },
      ]);
    }
  }

  let schemaFallback = false;
  let rows = [];
  try {
    rows = await prismaClient.newsArticle.findMany({
      where: ormWhere,
      orderBy: [{ publishedAt: 'desc' }, { fetchedAt: 'desc' }],
      take: safeCap,
      include: {
        stock: { select: { id: true, symbol: true, companyName: true, sector: true, industry: true } },
      },
    });
  } catch (err) {
    if (isMissingSchemaError(err)) {
      schemaFallback = true;
      rows = await prismaClient.newsArticle.findMany({
        where: ormWhere,
        orderBy: [{ publishedAt: 'desc' }, { fetchedAt: 'desc' }],
        take: safeCap,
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
    } else {
      throw err;
    }
  }

  return {
    rows: rows.map((r) => ({ ...r, ftsRank: ftsRankMap.get(r.id) || 0 })),
    schemaFallback,
    usedPostgresFts: ftsMatchedIds !== null,
  };
}

/**
 * Searches persisted news and returns ranked, evidence-grounded results + citations.
 */
export async function searchGroundedNews(rawParams = {}, {
  prismaClient = defaultPrisma,
  referenceNow = new Date(),
} = {}) {
  const startMs = Date.now();
  const validation = validateRetrievalQueryParams(rawParams);

  if (!validation.valid) {
    return {
      status: 'INVALID_QUERY',
      valid: false,
      errors: validation.errors,
      results: [],
      evidence: [],
      pagination: { page: 1, limit: RETRIEVAL_CONFIG.defaultLimit, total: 0, totalPages: 0 },
    };
  }

  const p = validation.params;
  const searchTerms = tokenizeQueryTerms([p.query, p.company, p.topic, p.symbol].filter(Boolean).join(' '));

  try {
    const { rows, schemaFallback, usedPostgresFts } = await fetchBoundedCandidates(prismaClient, p);

    if (rows.length === 0) {
      const latencyMs = Date.now() - startMs;
      recordLatency(latencyMs, 0);
      return {
        status: 'UNAVAILABLE',
        evidenceStatus: 'NO_ARTICLES_FOUND',
        valid: true,
        schemaFallback,
        usedPostgresFts,
        query: p.query || null,
        filters: {
          symbol: p.symbol,
          sentiment: p.sentiment,
          minRelevance: p.minRelevance,
        },
        message: 'No matching verified financial news articles found in persistence.',
        results: [],
        evidence: [],
        pagination: { page: p.page, limit: p.limit, total: 0, totalPages: 0 },
        retrievalLatencyMs: latencyMs,
      };
    }

    const bm25Scores = computeBm25Scores(rows, searchTerms);
    const seenFingerprints = [];
    const ranked = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      // Suppress duplicated titles inside search ranking
      const fp = buildHeadlineFingerprint(row.title);
      if (
        seenFingerprints.some(
          (prev) =>
            prev.normalized === fp.normalized ||
            computeJaccardSimilarity(prev.tokenSet, fp.tokenSet) >= 0.85
        )
      ) {
        continue;
      }
      seenFingerprints.push(fp);

      const targetStock = row.stock || (p.symbol ? { id: row.stockId || null, symbol: p.symbol, companyName: p.company || '' } : null);
      const ctx = scoreArticleContextually(row, {
        mlScore:
          row.sentimentPolarity !== null && row.sentimentPolarity !== undefined
            ? { polarity: Number(row.sentimentPolarity), label: row.sentimentLabel }
            : null,
        targetStock,
        referenceNow,
      });

      const relScore =
        row.relevanceScore !== null && row.relevanceScore !== undefined
          ? clamp(Number(row.relevanceScore), 0, 1)
          : ctx.relevanceScore;

      if (relScore < p.minRelevance) continue;

      const decay = computeTimeDecay({
        publishedAt: row.publishedAt,
        publishedAtMissing: Boolean(row.publishedAtMissing),
        referenceNow,
      });
      const sourceMeta = resolveDetailedSourceReliability(row.source, row.url);
      const lexicalScore = searchTerms.length > 0 ? bm25Scores[i] : 0.5;
      if (searchTerms.length > 0 && lexicalScore === 0 && !p.symbol) continue;

      const rw = RETRIEVAL_CONFIG.rankingWeights;
      const symbolBoost = p.symbol && row.symbol === p.symbol ? 0.12 : 0;
      const retrievalScore = round4(
        clamp(
          rw.lexical * lexicalScore +
            rw.relevance * relScore +
            rw.freshness * decay.freshnessScore +
            rw.reliability * sourceMeta.reliability +
            symbolBoost,
          0,
          1
        )
      );

      const { excerpt, excerptSource, hasFullSummary } = buildEvidenceExcerpt(row, searchTerms);
      const publishedAtIso = row.publishedAt && !row.publishedAtMissing
        ? new Date(row.publishedAt).toISOString()
        : null;

      ranked.push({
        evidenceId: `ev-${row.id}`,
        articleId: row.id,
        headline: sanitizeArticleText(row.title, 512),
        source: row.source,
        sourceTier: sourceMeta.tier,
        sourceReliability: sourceMeta.reliability,
        publishedAt: publishedAtIso,
        publishedAtIst: publishedAtIso ? toKolkataDateString(publishedAtIso) : null,
        publishedAtMissing: Boolean(row.publishedAtMissing),
        canonicalSymbol: row.symbol || row.stock?.symbol || null,
        companyName: row.stock?.companyName || null,
        relevanceScore: round4(relScore),
        coverageType: row.coverageType || ctx.coverageType,
        sentimentLabel: ctx.sentimentLabel,
        legacySentimentLabel: toLegacySentimentLabel(ctx.sentimentLabel),
        sentimentScore: ctx.sentimentScore,
        contextualScore: row.contextualScore !== null && row.contextualScore !== undefined
          ? Number(row.contextualScore)
          : ctx.contextualScore,
        freshnessScore: decay.freshnessScore,
        lexicalScore,
        retrievalScore,
        excerpt,
        excerptSource,
        hasFullSummary,
        url: row.url,
        scoringVersion: row.scoringVersion || ctx.scoringVersion,
      });
    }

    ranked.sort((a, b) => {
      if (b.retrievalScore !== a.retrievalScore) return b.retrievalScore - a.retrievalScore;
      return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
    });

    const total = ranked.length;
    const totalPages = total === 0 ? 0 : Math.ceil(total / p.limit);
    const offset = (p.page - 1) * p.limit;
    const paged = ranked.slice(offset, offset + p.limit);

    // Explicit evidence quality evaluation
    let evidenceStatus = 'AVAILABLE';
    if (total === 0) {
      evidenceStatus = 'NO_RELEVANT_EVIDENCE';
    } else if (paged.every((item) => item.freshnessScore < 0.15)) {
      evidenceStatus = 'STALE_EVIDENCE_ONLY';
    } else if (paged.every((item) => item.retrievalScore < RETRIEVAL_CONFIG.lowConfidenceThreshold)) {
      evidenceStatus = 'LOW_CONFIDENCE_EVIDENCE';
    }

    const latencyMs = Date.now() - startMs;
    recordLatency(latencyMs, paged.length);

    return {
      status: total > 0 ? 'AVAILABLE' : 'UNAVAILABLE',
      evidenceStatus,
      valid: true,
      schemaFallback,
      usedPostgresFts,
      query: p.query || null,
      results: paged,
      evidence: paged.map((item) => ({
        evidenceId: item.evidenceId,
        articleId: item.articleId,
        url: item.url,
        source: item.source,
        excerpt: item.excerpt,
        excerptSource: item.excerptSource,
        relevanceScore: item.relevanceScore,
        retrievalScore: item.retrievalScore,
        publishedAt: item.publishedAt,
      })),
      pagination: {
        page: p.page,
        limit: p.limit,
        total,
        totalPages,
      },
      retrievalLatencyMs: latencyMs,
    };
  } catch (err) {
    telemetryState.retrievalErrorsTotal += 1;
    throw err;
  }
}

function recordLatency(latencyMs, count) {
  telemetryState.retrievalQueriesTotal += 1;
  telemetryState.lastRetrievalLatencyMs = latencyMs;
  telemetryState.lastRetrievalResultCount = count;
  telemetryState.lastRetrievalAt = new Date().toISOString();
  const n = telemetryState.retrievalQueriesTotal;
  telemetryState.avgRetrievalLatencyMs = Math.round(
    ((telemetryState.avgRetrievalLatencyMs * (n - 1) + latencyMs) / n) * 100
  ) / 100;
}

export default {
  validateRetrievalQueryParams,
  buildEvidenceExcerpt,
  computeBm25Scores,
  searchGroundedNews,
  recordSentimentProcessingMetrics,
  getIntelligenceTelemetrySnapshot,
};
