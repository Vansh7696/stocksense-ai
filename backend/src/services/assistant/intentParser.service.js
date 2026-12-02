/**
 * StockSense AI — Phase 3 Milestone 3: Intent, Entity & Follow-Up Parser
 *
 * Classifies user research questions into grounded retrieval domains,
 * extracts NSE/BSE stock entities while blocking common financial acronyms/stopwords
 * (e.g. RSI, MACD, PE, AI, BUY, SELL), and resolves conversational follow-ups.
 */

import prisma from '../../config/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { resolveStockIdentifier } from '../../controllers/stock.controller.js';

export const ASSISTANT_INTENTS = {
  PRICE_AND_TREND: 'PRICE_AND_TREND',
  PREDICTION_EXPLAINABILITY: 'PREDICTION_EXPLAINABILITY',
  NEWS_AND_SENTIMENT: 'NEWS_AND_SENTIMENT',
  FUNDAMENTALS_AND_EVENTS: 'FUNDAMENTALS_AND_EVENTS',
  DATA_QUALITY_AND_DRIFT: 'DATA_QUALITY_AND_DRIFT',
  GENERAL_STOCK_BRIEF: 'GENERAL_STOCK_BRIEF',
  OUT_OF_SCOPE_OR_GREETING: 'OUT_OF_SCOPE_OR_GREETING',
};

export const COMMON_NON_TICKER_WORDS = new Set([
  'A', 'AN', 'AND', 'ARE', 'AS', 'AT', 'BE', 'BY', 'FOR', 'FROM', 'HAS', 'HAVE', 'HE',
  'HOW', 'IN', 'IS', 'IT', 'ITS', 'OF', 'ON', 'OR', 'OUR', 'OUT', 'SO', 'THAT', 'THE',
  'THEIR', 'THERE', 'THESE', 'THEY', 'THIS', 'TO', 'WAS', 'WE', 'WHAT', 'WHEN', 'WHERE',
  'WHICH', 'WHO', 'WHY', 'WILL', 'WITH', 'YOU', 'YOUR',
  // Financial & technical stopwords that must NEVER match symbols accidentally
  'AI', 'API', 'ATR', 'AVG', 'BB', 'BIAS', 'BSE', 'BUY', 'CHART', 'CLOSE', 'DATA',
  'DAY', 'DAYS', 'DEBT', 'EPS', 'EMA', 'ETF', 'FAIR', 'GIVE', 'HOLD', 'HIGH', 'HELP',
  'HELLO', 'HEY', 'HI', 'HIGH', 'HIST', 'INFO', 'INR', 'KS', 'LAST', 'LATEST', 'LIST',
  'LOW', 'MACD', 'MAX', 'MIN', 'ML', 'MODEL', 'MONTH', 'MOVING', 'NEWS', 'NEW', 'NO',
  'NOT', 'NSE', 'OHLC', 'OHLCV', 'OK', 'OPEN', 'OUT', 'PB', 'PCT', 'PE', 'PRICE', 'PSI',
  'RECENT', 'RETURN', 'RISK', 'ROE', 'RSI', 'RVOL', 'SELL', 'SHAP', 'SHOW', 'SIGNAL',
  'SMA', 'SQL', 'STALE', 'STOCK', 'STOCKS', 'SUMMARY', 'TELL', 'TEST', 'TODAY', 'TREND',
  'UP', 'URL', 'USD', 'VOL', 'VOLUME', 'VS', 'WEEK', 'YEAR',
]);

const FOLLOW_UP_PHRASES = [
  /\b(its|it|that stock|same stock|this stock|above stock|them|they)\b/i,
  /\bwhat about\b/i,
  /\bhow about\b/i,
  /\band\s+(the\s+)?(rsi|macd|news|sentiment|fundamentals|pe|roe|forecast|prediction|drift|quality)\b/i,
  /\bexplain\s+(more|why|that|the forecast|the signal|it)\b/i,
  /\bany\s+(recent\s+)?(news|headlines|catalysts|alerts|corporate actions|dividends)\b/i,
];

/**
 * Classifies research intent and determines which data domains need assembly.
 */
export function classifyResearchIntent(messageText = '', { hasStockContext = false } = {}) {
  const q = String(messageText || '').toLowerCase();

  const matchesPrice = /\b(price|ohlcv|candle|candlestick|close|high|low|rsi|macd|sma|ema|bollinger|atr|volatility|rvol|volume|pattern|support|resistance|breakout|technical|chart|trend|moving average)\b/.test(q);
  const matchesPrediction = /\b(predict|prediction|predictions|forecast|horizon|t\+1|t\+3|t\+5|shap|attribution|feature|model|champion|recommendation|probability|probabilities|confidence|upside|downside)\b/.test(q);
  const matchesNews = /\b(news|headline|headlines|article|articles|sentiment|polarity|catalyst|catalysts|coverage|media|buzz|why.*mov|evidence|source)\b/.test(q);
  const matchesFundamentals = /\b(fundamental|fundamentals|p\/e|pe ratio|pb ratio|p\/b|roe|eps|debt|revenue|profit|net profit|market cap|dividend|bonus|split|rights|agm|corporate action|earnings|valuation|quarterly)\b/.test(q);
  const matchesMonitoring = /\b(drift|psi|ks|wasserstein|data quality|quality|freshness|fresh|stale|missing session|anomaly|anomalies|ingestion|quarantine|baseline|monitoring|health)\b/.test(q);
  const matchesBrief = /\b(summary|summarize|overview|brief|research|analyze|analyse|report|deep dive|tell me about|compare|full picture)\b/.test(q);

  const hitCount = [matchesPrice, matchesPrediction, matchesNews, matchesFundamentals, matchesMonitoring].filter(Boolean).length;

  let primaryIntent = ASSISTANT_INTENTS.GENERAL_STOCK_BRIEF;
  if (matchesBrief || hitCount >= 3) {
    primaryIntent = ASSISTANT_INTENTS.GENERAL_STOCK_BRIEF;
  } else if (matchesMonitoring && !matchesPrice && !matchesPrediction && !matchesNews) {
    primaryIntent = ASSISTANT_INTENTS.DATA_QUALITY_AND_DRIFT;
  } else if (matchesNews && !matchesPrediction && !matchesFundamentals) {
    primaryIntent = ASSISTANT_INTENTS.NEWS_AND_SENTIMENT;
  } else if (matchesPrediction && !matchesNews && !matchesFundamentals) {
    primaryIntent = ASSISTANT_INTENTS.PREDICTION_EXPLAINABILITY;
  } else if (matchesFundamentals && !matchesPrice && !matchesPrediction) {
    primaryIntent = ASSISTANT_INTENTS.FUNDAMENTALS_AND_EVENTS;
  } else if (matchesPrice) {
    primaryIntent = ASSISTANT_INTENTS.PRICE_AND_TREND;
  } else if (matchesPrediction) {
    primaryIntent = ASSISTANT_INTENTS.PREDICTION_EXPLAINABILITY;
  } else if (matchesNews) {
    primaryIntent = ASSISTANT_INTENTS.NEWS_AND_SENTIMENT;
  } else if (matchesFundamentals) {
    primaryIntent = ASSISTANT_INTENTS.FUNDAMENTALS_AND_EVENTS;
  } else if (matchesMonitoring) {
    primaryIntent = ASSISTANT_INTENTS.DATA_QUALITY_AND_DRIFT;
  } else if (!hasStockContext) {
    primaryIntent = ASSISTANT_INTENTS.OUT_OF_SCOPE_OR_GREETING;
  }

  const isGeneral = primaryIntent === ASSISTANT_INTENTS.GENERAL_STOCK_BRIEF;

  let timeframeHint = null;
  if (/\b(today|1d|daily|intraday|session)\b/.test(q)) timeframeHint = '1D';
  else if (/\b(3d|3 days)\b/.test(q)) timeframeHint = '3D';
  else if (/\b(5d|5 days|1w|week|weekly)\b/.test(q)) timeframeHint = '5D';
  else if (/\b(20d|1m|month|monthly)\b/.test(q)) timeframeHint = '20D';

  return {
    intent: primaryIntent,
    timeframeHint,
    domains: {
      marketPrice: isGeneral || matchesPrice || matchesPrediction,
      technicals: isGeneral || matchesPrice || matchesPrediction,
      predictions: isGeneral || matchesPrediction,
      newsAndSentiment: isGeneral || matchesNews,
      fundamentals: isGeneral || matchesFundamentals,
      monitoring: isGeneral || matchesMonitoring,
    },
  };
}

/**
 * Extracts candidate stock symbol tokens cleanly from natural language.
 */
export function extractCandidateStockTerms(messageText = '') {
  const raw = String(messageText || '');
  const upperMatches = raw.match(/\b[A-Za-z][A-Za-z0-9&-]{1,18}\b/g) || [];
  const candidates = [];
  const seen = new Set();

  for (const token of upperMatches) {
    const clean = token.toUpperCase().trim();
    if (clean.length < 2 || COMMON_NON_TICKER_WORDS.has(clean)) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      candidates.push(clean);
    }
  }
  return candidates;
}

/**
 * Resolves the active stock entity for a user turn:
 * Priority:
 *  1) Explicit `stockIdentifier` + `exchange` argument from client/deep-link
 *  2) Active ticker/company entity mentioned in message (validated against `stocks` table)
 *  3) Existing conversation `activeStockId` / `activeSymbol` for follow-up continuity
 */
export async function resolveConversationStockContext({
  message = '',
  explicitStockIdentifier = null,
  explicitExchange = null,
  conversation = null,
  prismaClient = prisma,
}) {
  const normalizedExchange = explicitExchange ? String(explicitExchange).trim().toUpperCase() : null;

  // 1. Explicit stock identifier from request payload / URL
  //    (unless it matches the existing conversation symbol AND the message mentions a different equity)
  const candidateTokens = extractCandidateStockTerms(message);
  let exchangeHint = normalizedExchange;
  if (!exchangeHint) {
    if (/\bBSE\b/i.test(message) && !/\bNSE\b/i.test(message)) exchangeHint = 'BSE';
    else if (/\bNSE\b/i.test(message) && !/\bBSE\b/i.test(message)) exchangeHint = 'NSE';
  }

  const explicitMatchesConvActive =
    explicitStockIdentifier &&
    conversation?.activeSymbol &&
    String(explicitStockIdentifier).trim().toUpperCase() === conversation.activeSymbol.toUpperCase();

  if (explicitStockIdentifier && String(explicitStockIdentifier).trim().length > 0 && !explicitMatchesConvActive) {
    try {
      const stock = await resolveStockIdentifier(String(explicitStockIdentifier).trim(), normalizedExchange);
      return {
        stock,
        resolutionSource: 'EXPLICIT_PARAM',
        inheritedFromConversation: false,
        ambiguousCandidates: null,
      };
    } catch (err) {
      if (err instanceof AppError && err.code === 'AMBIGUOUS_STOCK_IDENTIFIER' && err.details?.matches?.length) {
        const matches = err.details.matches;
        const preferred = matches.find((m) => m.exchange === 'NSE') || matches[0];
        const stock = await resolveStockIdentifier(preferred.id, preferred.exchange);
        return {
          stock,
          resolutionSource: 'EXPLICIT_PARAM_PRIMARY_EXCHANGE',
          inheritedFromConversation: false,
          ambiguousCandidates: matches,
        };
      }
      throw err;
    }
  }

  // 2. Natural-language ticker/company lookup validated against active Stock master

  if (candidateTokens.length > 0) {
    const symbolMatches = await prismaClient.stock.findMany({
      where: {
        isActive: true,
        symbol: { in: candidateTokens },
        ...(exchangeHint ? { exchange: { code: exchangeHint } } : {}),
      },
      include: {
        exchange: {
          select: { id: true, code: true, name: true, currency: true, timezone: true },
        },
      },
      take: 15,
    });

    if (symbolMatches.length > 0) {
      // Prefer EQUITY + NSE if multiple exchange listings exist
      const sorted = [...symbolMatches].sort((a, b) => {
        const aEq = a.instrumentType === 'EQUITY' ? 0 : 1;
        const bEq = b.instrumentType === 'EQUITY' ? 0 : 1;
        if (aEq !== bEq) return aEq - bEq;
        const aNse = a.exchange?.code === 'NSE' ? 0 : 1;
        const bNse = b.exchange?.code === 'NSE' ? 0 : 1;
        return aNse - bNse;
      });
      const chosen = sorted[0];
      const sameSymbolAlternates = sorted.filter((s) => s.symbol === chosen.symbol);
      return {
        stock: chosen,
        resolutionSource: 'MESSAGE_ENTITY_SYMBOL',
        inheritedFromConversation: false,
        ambiguousCandidates:
          sameSymbolAlternates.length > 1
            ? sameSymbolAlternates.map((s) => ({
                id: s.id,
                symbol: s.symbol,
                exchange: s.exchange?.code,
                companyName: s.companyName,
              }))
            : null,
      };
    }

    // Fallback: company name match for meaningful multi-char phrases (>= 4 chars)
    const longTokens = candidateTokens.filter((t) => t.length >= 4);
    if (longTokens.length > 0) {
      const companyMatches = await prismaClient.stock.findMany({
        where: {
          isActive: true,
          instrumentType: 'EQUITY',
          OR: longTokens.slice(0, 4).map((tok) => ({
            companyName: { contains: tok, mode: 'insensitive' },
          })),
          ...(exchangeHint ? { exchange: { code: exchangeHint } } : {}),
        },
        include: {
          exchange: {
            select: { id: true, code: true, name: true, currency: true, timezone: true },
          },
        },
        take: 10,
      });

      if (companyMatches.length > 0) {
        const chosen = companyMatches.find((s) => s.exchange?.code === 'NSE') || companyMatches[0];
        return {
          stock: chosen,
          resolutionSource: 'MESSAGE_ENTITY_COMPANY',
          inheritedFromConversation: false,
          ambiguousCandidates: null,
        };
      }
    }
  }

  // 3. Follow-up inheritance from active conversation context
  if (conversation?.activeStockId) {
    const activeStock = await prismaClient.stock.findUnique({
      where: { id: conversation.activeStockId },
      include: {
        exchange: {
          select: { id: true, code: true, name: true, currency: true, timezone: true },
        },
      },
    });
    if (activeStock) {
      const isExplicitFollowUp = FOLLOW_UP_PHRASES.some((rx) => rx.test(message));
      return {
        stock: activeStock,
        resolutionSource: isExplicitFollowUp ? 'CONVERSATION_FOLLOW_UP' : 'CONVERSATION_ACTIVE_STOCK',
        inheritedFromConversation: true,
        ambiguousCandidates: null,
      };
    }
  }

  return {
    stock: null,
    resolutionSource: 'NONE',
    inheritedFromConversation: false,
    ambiguousCandidates: null,
  };
}

export default {
  ASSISTANT_INTENTS,
  COMMON_NON_TICKER_WORDS,
  classifyResearchIntent,
  extractCandidateStockTerms,
  resolveConversationStockContext,
};
