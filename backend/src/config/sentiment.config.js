/**
 * StockSense AI — Phase 3 Milestone 2: Centralized Contextual Sentiment & Retrieval Configuration
 *
 * Score convention:
 * - sentimentScore & contextualScore are normalized in [-1.0, +1.0]:
 *     < -0.15 => NEGATIVE (legacy alias: BEARISH)
 *     [-0.15, +0.15] => NEUTRAL
 *     > +0.15 => POSITIVE (legacy alias: BULLISH)
 * - confidence, relevanceScore, sourceReliability, freshnessScore are bounded in [0.0, 1.0].
 */

export const CONTEXTUAL_SENTIMENT_VERSION = 'ctx-v2.0.0';

export const SENTIMENT_THRESHOLDS = {
  positiveMin: Number(process.env.SENTIMENT_POSITIVE_THRESHOLD || 0.15),
  negativeMax: Number(process.env.SENTIMENT_NEGATIVE_THRESHOLD || -0.15),
  strongMagnitude: Number(process.env.SENTIMENT_STRONG_THRESHOLD || 0.45),
};

export const TIME_DECAY_CONFIG = {
  halfLifeHours: Number(process.env.SENTIMENT_DECAY_HALF_LIFE_HOURS || 36),
  maxEffectiveAgeHours: Number(process.env.SENTIMENT_MAX_AGE_HOURS || 720), // 30 days
  staleCutoffHours: Number(process.env.SENTIMENT_STALE_CUTOFF_HOURS || 72),
  unknownTimestampFreshness: Number(process.env.SENTIMENT_UNKNOWN_DATE_WEIGHT || 0.25),
  futureTimestampFreshness: Number(process.env.SENTIMENT_FUTURE_DATE_WEIGHT || 0.35),
  futureToleranceMinutes: 5,
};

export const AGGREGATION_CONFIG = {
  defaultLookbackDays: Number(process.env.SENTIMENT_LOOKBACK_DAYS || 14),
  maxLookbackDays: 365,
  minUsableArticles: Number(process.env.SENTIMENT_MIN_USABLE_ARTICLES || 2),
  minRelevantScore: Number(process.env.SENTIMENT_MIN_RELEVANCE || 0.25),
  duplicateSimilarityThreshold: 0.85,
  contextualWeights: {
    relevance: 0.45,
    freshness: 0.30,
    reliability: 0.25,
  },
};

export const RETRIEVAL_CONFIG = {
  defaultLimit: 20,
  maxLimit: 50,
  maxQueryLength: 200,
  maxCandidateFetch: 250,
  staleEvidenceHours: Number(process.env.RETRIEVAL_STALE_HOURS || 168), // 7 days
  lowConfidenceThreshold: 0.45,
  bm25: {
    k1: 1.5,
    b: 0.75,
  },
  rankingWeights: {
    lexical: 0.45,
    relevance: 0.25,
    freshness: 0.15,
    reliability: 0.15,
  },
};

export const SOURCE_RELIABILITY_RULES = [
  {
    tier: 'OFFICIAL_OR_WIRE',
    reliability: 0.95,
    verified: true,
    pattern: /\b(reuters|nseindia|nse|bseindia|bse|sebi\.gov|sebi|rbi\.org|rbi)\b/i,
  },
  {
    tier: 'TIER1_FINANCIAL_PRESS',
    reliability: 0.85,
    verified: true,
    pattern: /\b(economictimes|economic times|livemint|mint|business-standard|business standard|moneycontrol|financialexpress|financial express|ndtvprofit|ndtv profit|bloomberg|cnbctv18|cnbc-tv18|thehindubusinessline|businessline)\b/i,
  },
  {
    tier: 'GENERAL_BUSINESS',
    reliability: 0.65,
    verified: false,
    pattern: /\b(pti|ani|zeebiz|zee business|businesstoday|business today|yahoo finance|google finance|investing\.com)\b/i,
  },
];

export const UNKNOWN_SOURCE_POLICY = {
  tier: 'UNKNOWN',
  reliability: Number(process.env.SENTIMENT_UNKNOWN_SOURCE_RELIABILITY || 0.35),
  verified: false,
};

export const MARKET_WIDE_MACRO_TERMS = [
  'nifty 50',
  'nifty50',
  'sensex',
  'bank nifty',
  'rbi policy',
  'repo rate',
  'sebi',
  'fii',
  'dii',
  'indian equities',
  'dalal street',
  'rupee',
  'gdp growth',
  'cpi inflation',
];

export const COMMON_AMBIGUOUS_TICKERS = new Set([
  'CAN', 'OIL', 'YES', 'FOR', 'ALL', 'ONE', 'SUN', 'IDEA', 'BEL', 'HAL', 'SAIL', 'GAIL', 'TITAN',
]);
