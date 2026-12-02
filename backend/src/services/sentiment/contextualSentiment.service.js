/**
 * StockSense AI — Phase 3 Milestone 2: Contextual Sentiment Engine
 *
 * Extends raw lexicon polarity with:
 * 1. Canonical NSE-prioritized article-to-stock relevance (DIRECT / INDIRECT / MARKET_WIDE / AMBIGUOUS / UNRELATED)
 * 2. Exponential time decay anchored to IST/UTC timestamps with conservative handling of missing/future dates
 * 3. Deterministic source reliability registry without false verification claims
 * 4. Normalized per-article contextual score [-1.0, +1.0] + deterministic explanation + scoringVersion
 * 5. Headline-similarity deduplication & weighted stock-level aggregation with honest INSUFFICIENT_EVIDENCE states
 */

import {
  CONTEXTUAL_SENTIMENT_VERSION,
  SENTIMENT_THRESHOLDS,
  TIME_DECAY_CONFIG,
  AGGREGATION_CONFIG,
  SOURCE_RELIABILITY_RULES,
  UNKNOWN_SOURCE_POLICY,
  MARKET_WIDE_MACRO_TERMS,
  COMMON_AMBIGUOUS_TICKERS,
} from '../../config/sentiment.config.js';

const LEGAL_SUFFIX_REGEX = /\b(limited|ltd|india|industries|corporation|corp|enterprises|bank|co)\b/gi;

// Lightweight offline deterministic financial lexicon mirroring ml-service/app/services/sentiment.py
// Used when ML service payload is not pre-supplied so pipeline remains 100% functional without external LLMs.
const OFFLINE_LEXICON = {
  surge: 2.2, surges: 2.2, surged: 2.2,
  jump: 2.0, jumps: 2.0, jumped: 2.0,
  profit: 1.5, profits: 1.5, growth: 1.6, grow: 1.4,
  'record high': 2.8, 'all-time high': 2.8,
  outperform: 2.2, outperformed: 2.2, beat: 2.0, beats: 2.0,
  dividend: 1.4, buyback: 2.0, expansion: 1.6,
  'fii buying': 2.4, bullish: 2.4, rally: 2.0, rallied: 2.0,
  upgrade: 2.2, upgraded: 2.2, 'guidance upgrade': 2.6,
  'margin expansion': 2.4, strong: 1.4, rebound: 1.8, turnaround: 2.2,
  plunge: -2.6, plunges: -2.6, plunged: -2.6,
  slump: -2.4, slumps: -2.4, loss: -2.0, losses: -2.0,
  drop: -1.8, drops: -1.8, fall: -1.6, decline: -1.8, declined: -1.8,
  downgrade: -2.4, downgraded: -2.4, miss: -2.0, misses: -2.0,
  probe: -2.5, 'sebi probe': -2.8, 'rbi penalty': -2.6,
  fraud: -3.0, scam: -3.0, bearish: -2.4, 'fii selling': -2.4,
  'margin compression': -2.5, 'promoter pledge': -2.4, default: -3.0,
  headwind: -1.8, headwinds: -1.8, weak: -1.6, weakness: -1.8,
  litigation: -1.8, lawsuit: -2.0, underperform: -2.2, sluggish: -1.6,
};

const NEGATION_TOKENS = new Set([
  'not', 'never', 'no', 'without', 'barely', 'hardly', 'failed', 'fails', 'unable', 'denied', 'denies',
]);

const BOOSTER_TOKENS = {
  sharp: 1.5, sharply: 1.5, massive: 1.8, significant: 1.4, significantly: 1.4,
  substantial: 1.4, slight: 0.6, slightly: 0.6, marginal: 0.5,
};

const LEXICON_PHRASES = Object.keys(OFFLINE_LEXICON)
  .filter((k) => k.includes(' '))
  .sort((a, b) => b.length - a.length);

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function round4(val) {
  return Math.round(Number(val) * 10000) / 10000;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips HTML/script tags, zero-width control chars, and normalizes spacing safely.
 */
export function sanitizeArticleText(rawText, maxLen = 2000) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Maps any sentiment label (BULLISH/BEARISH/NEUTRAL or POSITIVE/NEGATIVE/NEUTRAL) cleanly.
 */
export function normalizeToCanonicalSentimentLabel(label, fallbackScore = 0) {
  const upper = String(label || '').toUpperCase().trim();
  if (upper === 'BULLISH' || upper === 'POSITIVE') return 'POSITIVE';
  if (upper === 'BEARISH' || upper === 'NEGATIVE') return 'NEGATIVE';
  if (upper === 'NEUTRAL') return 'NEUTRAL';
  if (fallbackScore >= SENTIMENT_THRESHOLDS.positiveMin) return 'POSITIVE';
  if (fallbackScore <= SENTIMENT_THRESHOLDS.negativeMax) return 'NEGATIVE';
  return 'NEUTRAL';
}

export function toLegacySentimentLabel(canonicalLabel) {
  if (canonicalLabel === 'POSITIVE') return 'BULLISH';
  if (canonicalLabel === 'NEGATIVE') return 'BEARISH';
  return 'NEUTRAL';
}

/**
 * Normalizes headline text for near-duplicate syndicated article suppression.
 */
export function buildHeadlineFingerprint(title = '') {
  const clean = sanitizeArticleText(title, 300)
    .toLowerCase()
    .replace(/\b(update|exclusive|breaking|live|reuters|pti|report)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = clean.split(' ').filter((t) => t.length > 2);
  return {
    normalized: clean,
    tokenSet: new Set(tokens),
  };
}

export function computeJaccardSimilarity(setA, setB) {
  if (!setA || !setB || setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Offline deterministic financial sentiment scoring (returns [-1, 1], label, confidence, drivers).
 */
export function computeDeterministicLexiconSentiment(title = '', summary = '') {
  const cleanTitle = sanitizeArticleText(title, 512).toLowerCase();
  const cleanSummary = sanitizeArticleText(summary, 2000).toLowerCase();
  if (!cleanTitle && !cleanSummary) {
    return { score: 0, label: 'NEUTRAL', legacyLabel: 'NEUTRAL', confidence: 0, drivers: [] };
  }

  const scoreSegment = (segmentText, weight = 1.0) => {
    if (!segmentText) return { raw: 0, hits: 0, drivers: [] };
    let remaining = segmentText;
    let raw = 0;
    let hits = 0;
    const drivers = [];

    for (const phrase of LEXICON_PHRASES) {
      if (remaining.includes(phrase)) {
        let s = OFFLINE_LEXICON[phrase];
        const negRe = new RegExp(`(?:(?:not|never|no|failed to|unable to)\\s+){1,2}${escapeRegExp(phrase)}`);
        const negated = negRe.test(segmentText);
        if (negated) s = -s * 0.8;
        raw += s * weight;
        hits++;
        drivers.push(`${negated ? 'not ' : ''}${phrase}`);
        remaining = remaining.replace(phrase, ' ');
      }
    }

    const tokens = remaining.match(/\b[a-z0-9_-]+\b/g) || [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (Object.prototype.hasOwnProperty.call(OFFLINE_LEXICON, tok)) {
        let s = OFFLINE_LEXICON[tok];
        const prev = tokens.slice(Math.max(0, i - 3), i);
        const negated = prev.some((p) => NEGATION_TOKENS.has(p));
        if (negated) s = -s * 0.8;
        if (i > 0 && Object.prototype.hasOwnProperty.call(BOOSTER_TOKENS, tokens[i - 1])) {
          s *= BOOSTER_TOKENS[tokens[i - 1]];
        }
        raw += s * weight;
        hits++;
        const d = `${negated ? 'not ' : ''}${tok}`;
        if (!drivers.includes(d)) drivers.push(d);
      }
    }
    return { raw, hits, drivers };
  };

  const titleRes = scoreSegment(cleanTitle, 1.0);
  const sumRes = scoreSegment(cleanSummary, 0.4);
  const totalHits = titleRes.hits + sumRes.hits;
  const totalRaw = titleRes.raw + sumRes.raw;

  if (totalHits === 0) {
    return { score: 0, label: 'NEUTRAL', legacyLabel: 'NEUTRAL', confidence: 0.45, drivers: [] };
  }

  const score = round4(clamp(Math.tanh(totalRaw / 3.0), -1.0, 1.0));
  const label = normalizeToCanonicalSentimentLabel(null, score);
  const legacyLabel = toLegacySentimentLabel(label);
  const confidence = round4(clamp(0.48 + Math.abs(score) * 0.42 + Math.min(0.1, totalHits * 0.02), 0.1, 1.0));
  const drivers = Array.from(new Set([...titleRes.drivers, ...sumRes.drivers])).slice(0, 6);

  return { score, label, legacyLabel, confidence, drivers };
}

/**
 * Deterministic configurable source reliability lookup.
 * Unknown or missing sources receive low conservative reliability and verified=false.
 */
export function resolveDetailedSourceReliability(source = '', url = '') {
  const cleanSource = String(source || '').trim();
  let hostname = '';
  if (url) {
    try {
      hostname = new URL(url).hostname.toLowerCase();
    } catch {
      hostname = '';
    }
  }
  const haystack = `${cleanSource} ${hostname}`.trim();
  if (!haystack || /^unknown$/i.test(cleanSource)) {
    return { ...UNKNOWN_SOURCE_POLICY };
  }

  for (const rule of SOURCE_RELIABILITY_RULES) {
    if (rule.pattern.test(haystack)) {
      return {
        tier: rule.tier,
        reliability: rule.reliability,
        verified: Boolean(rule.verified),
      };
    }
  }

  return { ...UNKNOWN_SOURCE_POLICY };
}

/**
 * Exponential time-decay scorer handling missing & future timestamps safely.
 */
export function computeTimeDecay({
  publishedAt = null,
  publishedAtMissing = false,
  referenceNow = new Date(),
  halfLifeHours = TIME_DECAY_CONFIG.halfLifeHours,
  maxEffectiveAgeHours = TIME_DECAY_CONFIG.maxEffectiveAgeHours,
} = {}) {
  const refMs = referenceNow instanceof Date ? referenceNow.getTime() : new Date(referenceNow).getTime();

  if (publishedAtMissing || !publishedAt) {
    return {
      freshnessScore: TIME_DECAY_CONFIG.unknownTimestampFreshness,
      ageHours: null,
      timestampStatus: 'MISSING',
      isStale: true,
    };
  }

  const pubMs = publishedAt instanceof Date ? publishedAt.getTime() : new Date(publishedAt).getTime();
  if (Number.isNaN(pubMs) || Number.isNaN(refMs)) {
    return {
      freshnessScore: TIME_DECAY_CONFIG.unknownTimestampFreshness,
      ageHours: null,
      timestampStatus: 'INVALID',
      isStale: true,
    };
  }

  const ageHoursRaw = (refMs - pubMs) / 3600000;
  if (ageHoursRaw < -(TIME_DECAY_CONFIG.futureToleranceMinutes / 60)) {
    return {
      freshnessScore: TIME_DECAY_CONFIG.futureTimestampFreshness,
      ageHours: 0,
      timestampStatus: 'FUTURE_CLAMPED',
      isStale: false,
    };
  }

  const ageHours = Math.max(0, ageHoursRaw);
  const safeHalfLife = Math.max(1, Number(halfLifeHours) || 36);
  let decay = Math.exp((-Math.LN2 * ageHours) / safeHalfLife);
  if (ageHours > maxEffectiveAgeHours) {
    decay = Math.min(decay, 0.05);
  }
  const freshnessScore = round4(clamp(decay, 0.02, 1.0));

  return {
    freshnessScore,
    ageHours: round4(ageHours),
    timestampStatus: 'VALID',
    isStale: ageHours > TIME_DECAY_CONFIG.staleCutoffHours,
  };
}

/**
 * Builds canonical NSE-first stock descriptors with company aliases and sector metadata.
 */
export function buildContextualStockIndex(activeStocks = []) {
  const sorted = [...activeStocks].sort((a, b) => {
    const aNse = a.exchange?.code === 'NSE' ? 0 : 1;
    const bNse = b.exchange?.code === 'NSE' ? 0 : 1;
    if (aNse !== bNse) return aNse - bNse;
    const aNum = /^\d+$/.test(String(a.symbol || '')) ? 1 : 0;
    const bNum = /^\d+$/.test(String(b.symbol || '')) ? 1 : 0;
    return aNum - bNum;
  });

  return sorted.map((s) => {
    const sym = String(s.symbol || '').toUpperCase().trim();
    const companyName = String(s.companyName || '').trim();
    const cleanedCore = companyName
      .replace(LEGAL_SUFFIX_REGEX, ' ')
      .replace(/[^a-zA-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const aliases = new Set();
    if (companyName.length >= 4) aliases.add(companyName.toLowerCase());
    if (cleanedCore.length >= 4) aliases.add(cleanedCore.toLowerCase());
    if (sym === 'HDFCBANK') aliases.add('hdfc bank');
    if (sym === 'ICICIBANK') aliases.add('icici bank');
    if (sym === 'SBIN') aliases.add('state bank of india');
    if (sym === 'TCS') aliases.add('tata consultancy');
    if (sym === 'RELIANCE') aliases.add('reliance industries');

    const sectorTerms = [s.sector, s.industry]
      .filter(Boolean)
      .map((x) => String(x).toLowerCase().trim())
      .filter((x) => x.length >= 4);

    return {
      id: s.id,
      symbol: sym,
      exchangeCode: s.exchange?.code || null,
      isNumericCode: /^\d+$/.test(sym),
      isCommonWordTicker: COMMON_AMBIGUOUS_TICKERS.has(sym),
      companyName,
      aliases: Array.from(aliases),
      sectorTerms,
    };
  });
}

/**
 * Evaluates article-to-stock relevance (0..1) and distinguishes DIRECT vs INDIRECT vs MARKET_WIDE vs AMBIGUOUS vs UNRELATED.
 */
export function evaluateArticleStockRelevance(article, stockIndex = [], targetStock = null) {
  const titleRaw = sanitizeArticleText(article?.title || '', 512);
  const summaryRaw = sanitizeArticleText(article?.summary || '', 2000);
  const titleUpper = titleRaw.toUpperCase();
  const titleLower = titleRaw.toLowerCase();
  const summaryUpper = summaryRaw.toUpperCase();
  const summaryLower = summaryRaw.toLowerCase();
  const combinedLower = `${titleLower} ${summaryLower}`.trim();

  const macroHits = MARKET_WIDE_MACRO_TERMS.filter((t) => combinedLower.includes(t));

  const scoreCandidate = (entry) => {
    // Require exact uppercase match in text when ticker is a common word unless company alias also hits
    const tickerRe = entry.symbol.length >= 3 ? new RegExp(`\\b${escapeRegExp(entry.symbol)}\\b`) : null;
    const titleTickerHit = tickerRe ? tickerRe.test(titleRaw) : false;
    const summaryTickerHit = tickerRe ? tickerRe.test(summaryRaw) : false;
    const titleTickerCaseInsensitive = !titleTickerHit && tickerRe ? tickerRe.test(titleUpper) : false;
    const titleAliasHit = entry.aliases.find((a) => titleLower.includes(a)) || null;
    const summaryAliasHit = entry.aliases.find((a) => summaryLower.includes(a)) || null;
    const sectorHit = entry.sectorTerms.find((s) => combinedLower.includes(s)) || null;

    let score = 0;
    const matchedTerms = [];
    let coverageType = 'UNRELATED';

    if (titleAliasHit) {
      score += 0.55;
      matchedTerms.push(titleAliasHit);
    }
    if (titleTickerHit && !entry.isNumericCode) {
      score += entry.isCommonWordTicker && !titleAliasHit && !summaryAliasHit ? 0.25 : 0.45;
      matchedTerms.push(entry.symbol);
    } else if (titleTickerCaseInsensitive && !entry.isNumericCode && !entry.isCommonWordTicker) {
      score += 0.28;
      matchedTerms.push(entry.symbol);
    }
    if (summaryAliasHit) {
      score += 0.30;
      if (!matchedTerms.includes(summaryAliasHit)) matchedTerms.push(summaryAliasHit);
    }
    if (summaryTickerHit && !entry.isNumericCode) {
      score += entry.isCommonWordTicker && !titleAliasHit && !summaryAliasHit ? 0.15 : 0.25;
      if (!matchedTerms.includes(entry.symbol)) matchedTerms.push(entry.symbol);
    }

    if (matchedTerms.length >= 2) score += 0.10;

    if (titleAliasHit || (titleTickerHit && !entry.isCommonWordTicker)) {
      coverageType = 'DIRECT';
    } else if ((summaryAliasHit || summaryTickerHit) && !entry.isNumericCode) {
      coverageType = entry.isCommonWordTicker && !summaryAliasHit ? 'AMBIGUOUS' : 'DIRECT';
    } else if (entry.isCommonWordTicker && (titleTickerHit || titleTickerCaseInsensitive)) {
      coverageType = 'AMBIGUOUS';
      score = Math.min(score, 0.30);
    } else if (sectorHit) {
      score = Math.max(score, 0.38);
      coverageType = 'INDIRECT';
      matchedTerms.push(sectorHit);
    } else if (macroHits.length > 0) {
      score = Math.max(score, 0.25);
      coverageType = 'MARKET_WIDE';
      matchedTerms.push(macroHits[0]);
    }

    if (entry.isNumericCode && !titleAliasHit && !summaryAliasHit) {
      score = Math.min(score, 0.20);
      if (coverageType === 'DIRECT') coverageType = 'AMBIGUOUS';
    }

    return {
      stockId: entry.id,
      symbol: entry.symbol,
      companyName: entry.companyName,
      relevanceScore: round4(clamp(score, 0, 1)),
      coverageType,
      matchedTerms,
    };
  };

  if (targetStock) {
    const idxList = buildContextualStockIndex([targetStock]);
    return scoreCandidate(idxList[0]);
  }

  let best = {
    stockId: article?.stockId || null,
    symbol: article?.symbol ? String(article.symbol).toUpperCase().trim() : null,
    companyName: null,
    relevanceScore: macroHits.length > 0 ? 0.25 : 0.0,
    coverageType: macroHits.length > 0 ? 'MARKET_WIDE' : 'UNRELATED',
    matchedTerms: macroHits.length > 0 ? [macroHits[0]] : [],
  };

  for (const entry of stockIndex) {
    const cand = scoreCandidate(entry);
    if (cand.coverageType !== 'UNRELATED' && cand.relevanceScore > best.relevanceScore) {
      best = cand;
    }
  }

  // Fallback preservation if caller supplied explicit stockId/symbol without textual keyword match
  if (best.stockId && best.coverageType === 'UNRELATED' && article?.symbol) {
    best.coverageType = 'INDIRECT';
    best.relevanceScore = 0.25;
  }

  return best;
}

/**
 * Evaluates full contextual sentiment metadata for a single news article.
 */
export function scoreArticleContextually(
  article = {},
  {
    mlScore = null,
    stockIndex = [],
    targetStock = null,
    referenceNow = new Date(),
  } = {}
) {
  const cleanTitle = sanitizeArticleText(article.title || '', 512);
  const cleanSummary = sanitizeArticleText(article.summary || '', 2000);

  const detBase = computeDeterministicLexiconSentiment(cleanTitle, cleanSummary);
  const hasMl = mlScore && typeof mlScore.polarity === 'number' && Number.isFinite(mlScore.polarity);

  const sentimentScore = round4(clamp(hasMl ? mlScore.polarity : detBase.score, -1.0, 1.0));
  const rawLabel = hasMl ? mlScore.label : detBase.label;
  const sentimentLabel = normalizeToCanonicalSentimentLabel(rawLabel, sentimentScore);
  const legacyLabel = toLegacySentimentLabel(sentimentLabel);
  const confidence = round4(
    clamp(
      hasMl && Number.isFinite(mlScore.confidence) ? mlScore.confidence : detBase.confidence,
      0.0,
      1.0
    )
  );
  const drivers =
    hasMl && Array.isArray(mlScore.key_drivers) && mlScore.key_drivers.length > 0
      ? mlScore.key_drivers
      : detBase.drivers;

  const relevance = evaluateArticleStockRelevance(
    { ...article, title: cleanTitle, summary: cleanSummary },
    stockIndex,
    targetStock
  );

  const sourceMeta = resolveDetailedSourceReliability(article.source, article.url);
  const decayMeta = computeTimeDecay({
    publishedAt: article.publishedAt,
    publishedAtMissing: Boolean(article.publishedAtMissing),
    referenceNow,
  });

  const w = AGGREGATION_CONFIG.contextualWeights;
  const multiplier = clamp(
    w.relevance * relevance.relevanceScore +
      w.freshness * decayMeta.freshnessScore +
      w.reliability * sourceMeta.reliability,
    0.05,
    1.0
  );
  const contextualScore = round4(
    clamp(sentimentScore * multiplier * (0.5 + 0.5 * confidence), -1.0, 1.0)
  );

  const driverPhrase = drivers.length > 0 ? `driven by ${drivers.slice(0, 3).join(', ')}` : 'with neutral lexical cues';
  const explanation = `${sentimentLabel} (${sentimentScore >= 0 ? '+' : ''}${sentimentScore.toFixed(2)}, contextual ${contextualScore >= 0 ? '+' : ''}${contextualScore.toFixed(2)}) ${driverPhrase}; relevance ${(relevance.relevanceScore * 100).toFixed(0)}% (${relevance.coverageType}), reliability ${(sourceMeta.reliability * 100).toFixed(0)}% (${sourceMeta.tier}), freshness ${(decayMeta.freshnessScore * 100).toFixed(0)}%${decayMeta.timestampStatus !== 'VALID' ? ` [${decayMeta.timestampStatus}]` : ''}.`.slice(0, 512);

  return {
    stockId: relevance.stockId,
    symbol: relevance.symbol,
    relevanceScore: relevance.relevanceScore,
    coverageType: relevance.coverageType,
    matchedTerms: relevance.matchedTerms,
    sourceReliability: sourceMeta.reliability,
    sourceTier: sourceMeta.tier,
    sourceVerified: sourceMeta.verified,
    freshnessScore: decayMeta.freshnessScore,
    ageHours: decayMeta.ageHours,
    timestampStatus: decayMeta.timestampStatus,
    sentimentScore,
    sentimentLabel,
    legacyLabel,
    confidence,
    contextualScore,
    keyDrivers: drivers,
    explanation,
    scoringVersion: CONTEXTUAL_SENTIMENT_VERSION,
    evaluatedAt: (referenceNow instanceof Date ? referenceNow : new Date(referenceNow)).toISOString(),
  };
}

/**
 * Deduplicates near-identical / syndicated articles and computes weighted stock-level contextual sentiment.
 */
export function aggregateStockContextualSentiment(
  articles = [],
  {
    symbol = 'UNKNOWN',
    windowDays = AGGREGATION_CONFIG.defaultLookbackDays,
    minUsableArticles = AGGREGATION_CONFIG.minUsableArticles,
    targetStock = null,
    referenceNow = new Date(),
  } = {}
) {
  const safeWindowDays = clamp(Math.round(Number(windowDays) || AGGREGATION_CONFIG.defaultLookbackDays), 1, AGGREGATION_CONFIG.maxLookbackDays);
  const refDate = referenceNow instanceof Date ? referenceNow : new Date(referenceNow);
  const cutoffMs = refDate.getTime() - safeWindowDays * 24 * 3600000;

  if (!Array.isArray(articles) || articles.length === 0) {
    return {
      symbol,
      status: 'UNAVAILABLE',
      evidenceStatus: 'UNAVAILABLE',
      windowDays: safeWindowDays,
      sentimentLabel: 'NEUTRAL',
      legacyLabel: 'NEUTRAL',
      sentimentScore: 0,
      contextualScore: 0,
      confidence: 0,
      averageConfidence: 0,
      averageRelevance: 0,
      averageFreshness: 0,
      sourceReliability: 0,
      articleCount: 0,
      deduplicatedCount: 0,
      positiveCount: 0,
      negativeCount: 0,
      neutralCount: 0,
      sourceDiversity: 0,
      dataFreshness: 'UNAVAILABLE',
      lastUpdatedAt: null,
      scoringVersion: CONTEXTUAL_SENTIMENT_VERSION,
      explanation: `No verified financial news articles found for ${symbol} in the last ${safeWindowDays} day(s).`,
      articles: [],
    };
  }

  // 1. Filter to lookback window and sort newest-first so latest canonical copy wins deduplication
  const windowFiltered = articles
    .filter((a) => {
      if (!a || !a.title) return false;
      if (a.publishedAtMissing || !a.publishedAt) return true; // Keep conservatively with low weight if inside fetch window
      const ms = new Date(a.publishedAt).getTime();
      if (Number.isNaN(ms)) return true;
      return ms >= cutoffMs;
    })
    .sort((a, b) => new Date(b.publishedAt || b.fetchedAt || 0).getTime() - new Date(a.publishedAt || a.fetchedAt || 0).getTime());

  // 2. Suppress exact hash AND near-identical syndicated headlines
  const uniqueArticles = [];
  const seenHashes = new Set();
  const seenFingerprints = [];
  let deduplicatedCount = 0;

  for (const a of windowFiltered) {
    if (a.externalHash && seenHashes.has(a.externalHash)) {
      deduplicatedCount++;
      continue;
    }
    const fp = buildHeadlineFingerprint(a.title);
    const isNearDup = seenFingerprints.some(
      (prev) =>
        (prev.normalized && fp.normalized === prev.normalized) ||
        computeJaccardSimilarity(prev.tokenSet, fp.tokenSet) >= AGGREGATION_CONFIG.duplicateSimilarityThreshold
    );
    if (isNearDup) {
      deduplicatedCount++;
      continue;
    }
    if (a.externalHash) seenHashes.add(a.externalHash);
    seenFingerprints.push(fp);
    uniqueArticles.push(a);
  }

  const scoredItems = uniqueArticles.map((art) => {
    const mlProvided =
      art.sentimentPolarity !== null && art.sentimentPolarity !== undefined && Number.isFinite(Number(art.sentimentPolarity))
        ? {
            polarity: Number(art.sentimentPolarity),
            label: art.sentimentLabel,
            confidence: art.sentimentConfidence !== null && art.sentimentConfidence !== undefined ? Number(art.sentimentConfidence) : undefined,
            key_drivers: art.keyDrivers || undefined,
          }
        : null;

    const resolvedTargetStock = targetStock || (symbol && symbol !== 'UNKNOWN' ? { id: null, symbol, companyName: symbol } : null);
    const ctx = scoreArticleContextually(art, {
      mlScore: mlProvided,
      targetStock: resolvedTargetStock,
      referenceNow: refDate,
    });
    const rel = art.relevanceScore !== null && art.relevanceScore !== undefined
      ? clamp(Number(art.relevanceScore), 0, 1)
      : ctx.relevanceScore;

    const weight = clamp(rel * ctx.sourceReliability * ctx.freshnessScore * Math.max(0.2, ctx.confidence), 0.005, 1.0);
    return {
      raw: art,
      ...ctx,
      relevanceScore: round4(rel),
      weight: round4(weight),
    };
  });

  // Only count articles above minimum relevance threshold when targetStock is evaluated;
  // allow explicitly stock-linked articles if they meet minimum weight.
  const usable = scoredItems.filter(
    (s) => s.coverageType !== 'UNRELATED' && (s.relevanceScore >= AGGREGATION_CONFIG.minRelevantScore || s.raw.stockId)
  );

  if (usable.length === 0) {
    return {
      symbol,
      status: 'UNAVAILABLE',
      evidenceStatus: 'NO_RELEVANT_ARTICLES',
      windowDays: safeWindowDays,
      sentimentLabel: 'NEUTRAL',
      legacyLabel: 'NEUTRAL',
      sentimentScore: 0,
      contextualScore: 0,
      confidence: 0,
      averageConfidence: 0,
      averageRelevance: 0,
      averageFreshness: 0,
      sourceReliability: 0,
      articleCount: 0,
      deduplicatedCount,
      positiveCount: 0,
      negativeCount: 0,
      neutralCount: 0,
      sourceDiversity: 0,
      dataFreshness: 'UNAVAILABLE',
      lastUpdatedAt: null,
      scoringVersion: CONTEXTUAL_SENTIMENT_VERSION,
      explanation: `No sufficiently relevant articles for ${symbol} in the last ${safeWindowDays} day(s) (filtered ${deduplicatedCount} duplicate(s)).`,
      articles: [],
    };
  }

  let totalWeight = 0;
  let weightedSentiment = 0;
  let weightedContextual = 0;
  let sumConf = 0;
  let sumRel = 0;
  let sumFresh = 0;
  let sumReliab = 0;
  let posCount = 0;
  let negCount = 0;
  let neuCount = 0;
  const distinctSources = new Set();
  let latestMs = 0;

  for (const item of usable) {
    totalWeight += item.weight;
    weightedSentiment += item.sentimentScore * item.weight;
    weightedContextual += item.contextualScore * item.weight;
    sumConf += item.confidence;
    sumRel += item.relevanceScore;
    sumFresh += item.freshnessScore;
    sumReliab += item.sourceReliability;
    if (item.sentimentLabel === 'POSITIVE') posCount++;
    else if (item.sentimentLabel === 'NEGATIVE') negCount++;
    else neuCount++;

    if (item.raw.source) distinctSources.add(String(item.raw.source).trim().toLowerCase());
    if (!item.raw.publishedAtMissing && item.raw.publishedAt) {
      const ts = new Date(item.raw.publishedAt).getTime();
      if (!Number.isNaN(ts) && ts > latestMs) latestMs = ts;
    }
  }

  const n = usable.length;
  const aggScore = totalWeight > 0 ? round4(clamp(weightedSentiment / totalWeight, -1.0, 1.0)) : 0;
  const aggContextual = totalWeight > 0 ? round4(clamp(weightedContextual / totalWeight, -1.0, 1.0)) : 0;
  const avgConf = round4(sumConf / n);
  const avgRel = round4(sumRel / n);
  const avgFresh = round4(sumFresh / n);
  const avgReliab = round4(sumReliab / n);
  const sourceDiversity = distinctSources.size;

  const isInsufficient = n < minUsableArticles;
  const sentimentLabel = normalizeToCanonicalSentimentLabel(null, aggScore);
  const legacyLabel = toLegacySentimentLabel(sentimentLabel);
  const aggConfidence = round4(clamp(avgConf * Math.min(1, 0.55 + n * 0.1) * (0.5 + 0.5 * avgRel), 0.05, 1.0));
  const isStale = avgFresh < 0.20;
  const dataFreshness = isInsufficient ? 'INSUFFICIENT_EVIDENCE' : (isStale ? 'STALE' : 'LIVE');

  return {
    symbol,
    status: isInsufficient ? 'INSUFFICIENT_EVIDENCE' : 'AVAILABLE',
    evidenceStatus: isInsufficient ? 'INSUFFICIENT_EVIDENCE' : (isStale ? 'STALE' : 'SUFFICIENT'),
    windowDays: safeWindowDays,
    sentimentLabel,
    legacyLabel,
    sentimentScore: aggScore,
    contextualScore: aggContextual,
    confidence: aggConfidence,
    averageConfidence: avgConf,
    averageRelevance: avgRel,
    averageFreshness: avgFresh,
    sourceReliability: avgReliab,
    articleCount: n,
    deduplicatedCount,
    positiveCount: posCount,
    negativeCount: negCount,
    neutralCount: neuCount,
    sourceDiversity,
    dataFreshness,
    lastUpdatedAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
    scoringVersion: CONTEXTUAL_SENTIMENT_VERSION,
    explanation: isInsufficient
      ? `Only ${n} usable article(s) found for ${symbol} (minimum ${minUsableArticles} required for high-confidence aggregation).`
      : `Aggregated ${n} deduplicated article(s) across ${sourceDiversity} source(s) over ${safeWindowDays}d: ${sentimentLabel} (${aggScore >= 0 ? '+' : ''}${aggScore.toFixed(2)}, contextual ${aggContextual >= 0 ? '+' : ''}${aggContextual.toFixed(2)}).`,
    articles: usable,
  };
}

export default {
  sanitizeArticleText,
  normalizeToCanonicalSentimentLabel,
  toLegacySentimentLabel,
  computeDeterministicLexiconSentiment,
  resolveDetailedSourceReliability,
  computeTimeDecay,
  buildContextualStockIndex,
  evaluateArticleStockRelevance,
  scoreArticleContextually,
  aggregateStockContextualSentiment,
};
