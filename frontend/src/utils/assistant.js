/**
 * StockSense AI — Phase 3 Milestone 4: AI Assistant UI Pure Helpers
 * Safe zero-XSS markdown tokenization, prompt builders, citation formatting,
 * and URL deep-link context resolution.
 */

export const INTENT_DISPLAY_META = {
  PRICE_AND_TREND: { label: 'Price & Technicals', variant: 'info' },
  PREDICTION_EXPLAINABILITY: { label: 'ML Forecast & SHAP', variant: 'purple' },
  NEWS_AND_SENTIMENT: { label: 'News & Sentiment', variant: 'cyan' },
  FUNDAMENTALS_AND_EVENTS: { label: 'Fundamentals & Actions', variant: 'bullish' },
  DATA_QUALITY_AND_DRIFT: { label: 'Quality & Drift', variant: 'warning' },
  GENERAL_STOCK_BRIEF: { label: 'Full Research Brief', variant: 'default' },
  OUT_OF_SCOPE_OR_GREETING: { label: 'Assistant Guide', variant: 'neutral' },
};

export const CITATION_SOURCE_META = {
  OHLCV_MARKET_DATA: { label: 'OHLCV History', variant: 'info' },
  TECHNICAL_INDICATORS: { label: 'Technicals', variant: 'cyan' },
  ML_PREDICTIONS: { label: 'ML Model', variant: 'purple' },
  NEWS_EVIDENCE: { label: 'Verified News', variant: 'bullish' },
  COMPANY_FUNDAMENTALS: { label: 'Fundamentals', variant: 'success' },
  MONITORING_TELEMETRY: { label: 'Drift & Quality', variant: 'warning' },
};

export function getIntentMeta(intent) {
  return INTENT_DISPLAY_META[intent] || { label: intent || 'Research', variant: 'default' };
}

export function getCitationSourceMeta(sourceType) {
  return CITATION_SOURCE_META[sourceType] || { label: sourceType || 'Source', variant: 'default' };
}

export function resolveAssistantUrlContext(searchParams) {
  if (!searchParams) {
    return { symbol: '', exchange: '', prompt: '', autoSend: false };
  }
  const symbol = (searchParams.get('symbol') || '').trim().toUpperCase();
  const exchange = (searchParams.get('exchange') || '').trim().toUpperCase();
  const prompt = (searchParams.get('prompt') || '').trim();
  const autoSend = searchParams.get('autoSend') === '1' || searchParams.get('autoSend') === 'true';
  return { symbol, exchange, prompt, autoSend };
}

export function buildSuggestedPrompts(symbol = null) {
  const sym = symbol ? String(symbol).trim().toUpperCase() : null;
  if (sym) {
    return [
      {
        label: 'Full Research Brief',
        prompt: `Provide a complete research brief for ${sym} covering price trend, technical indicators, sentiment, and data health.`,
      },
      {
        label: 'Technicals & RSI',
        prompt: `Analyze ${sym} RSI, MACD, moving averages, and chart pattern stance.`,
      },
      {
        label: 'ML Forecast & Drivers',
        prompt: `Explain ${sym} multi-horizon ML predictions and key feature drivers.`,
      },
      {
        label: 'News & Catalysts',
        prompt: `What is the latest contextual news sentiment and key headlines for ${sym}?`,
      },
      {
        label: 'Fundamentals & Events',
        prompt: `Summarize ${sym} company fundamentals and recent corporate actions.`,
      },
      {
        label: 'Drift & Data Health',
        prompt: `Check data quality, candle freshness, and feature drift status for ${sym}.`,
      },
    ];
  }

  return [
    {
      label: 'Reliance Brief',
      prompt: 'Give me a full research brief for RELIANCE including technicals and news sentiment.',
    },
    {
      label: 'TCS Technicals',
      prompt: 'What do the latest RSI, MACD, and daily OHLCV candles show for TCS?',
    },
    {
      label: 'HDFC Bank News',
      prompt: 'Summarize recent verified news and contextual sentiment for HDFCBANK.',
    },
    {
      label: 'Platform Data Health',
      prompt: 'Check overall platform data quality and feature drift monitoring health.',
    },
  ];
}

export function formatAssistantTimestamp(iso) {
  if (!iso) return '';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleString('en-IN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Validates external citation URLs strictly allowing http: and https: protocols only
 * to prevent javascript: / data: XSS execution from untrusted article URLs.
 */
export function getSafeCitationUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Tokenizes inline markdown segments (**bold**, `code`, and citation markers like [N1]) safely without HTML injection.
 */
export function tokenizeInlineSegments(text = '') {
  const segments = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[A-Z]\d+\])/g;
  let lastIdx = 0;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIdx) {
      segments.push({ type: 'text', value: text.slice(lastIdx, match.index) });
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      segments.push({ type: 'bold', value: token.slice(2, -2) });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      segments.push({ type: 'code', value: token.slice(1, -1) });
    } else if (/^\[[A-Z]\d+\]$/.test(token)) {
      segments.push({ type: 'citation', value: token.slice(1, -1), raw: token });
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIdx) });
  }
  return segments;
}

/**
 * Parses constrained Markdown text into safe block structures (`heading`, `quote`, `list`, `divider`, `disclaimer`, `paragraph`).
 */
export function parseMarkdownBlocks(markdownText = '') {
  const lines = String(markdownText || '').split('\n');
  const blocks = [];
  let listBuffer = [];

  const flushList = () => {
    if (listBuffer.length > 0) {
      blocks.push({ type: 'list', items: listBuffer });
      listBuffer = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }
    if (line === '---') {
      flushList();
      blocks.push({ type: 'divider' });
      continue;
    }
    if (line.startsWith('### ')) {
      flushList();
      blocks.push({ type: 'heading', text: line.slice(4).trim() });
      continue;
    }
    if (line.startsWith('> ')) {
      flushList();
      blocks.push({ type: 'quote', text: line.slice(2).trim() });
      continue;
    }
    if (line.startsWith('- ')) {
      listBuffer.push(line.slice(2).trim());
      continue;
    }
    flushList();
    if (line.startsWith('_') && line.endsWith('_') && line.length > 2) {
      blocks.push({ type: 'disclaimer', text: line.slice(1, -1) });
    } else {
      blocks.push({ type: 'paragraph', text: line });
    }
  }

  flushList();
  return blocks;
}
