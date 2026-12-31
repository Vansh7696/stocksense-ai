/**
 * StockSense AI — Sentiment Intelligence Helper Utilities (Phase 5C.9)
 * Pure JavaScript utilities for formatting sentiment scores,
 * resolving alignment states, and styling news cards.
 */

/**
 * Returns visual badge variant and color mapping for a sentiment label.
 *
 * @param {string} label - 'BULLISH', 'BEARISH', or 'NEUTRAL'
 * @returns {Object}
 */
export function getSentimentMeta(label) {
  switch (label?.toUpperCase()) {
    case 'BULLISH':
    case 'POSITIVE':
      return {
        variant: 'bullish',
        text: label.toUpperCase(),
        textColor: 'text-emerald-700',
        bgAccent: 'bg-emerald-50 border-emerald-200',
        barColor: 'bg-emerald-600',
      };
    case 'BEARISH':
    case 'NEGATIVE':
      return {
        variant: 'bearish',
        text: label.toUpperCase(),
        textColor: 'text-rose-700',
        bgAccent: 'bg-rose-50 border-rose-200',
        barColor: 'bg-rose-600',
      };
    case 'NEUTRAL':
    default:
      return {
        variant: 'neutral',
        text: 'NEUTRAL',
        textColor: 'text-slate-700',
        bgAccent: 'bg-slate-100 border-slate-200',
        barColor: 'bg-slate-500',
      };
  }
}

/**
 * Formats signed polarity score [-1.0, 1.0] as a percentage string (e.g. +65%).
 *
 * @param {number} polarity
 * @returns {string}
 */
export function formatPolarity(polarity) {
  if (polarity === undefined || polarity === null || !Number.isFinite(polarity)) return '0%';
  const sign = polarity > 0 ? '+' : '';
  return `${sign}${Math.round(polarity * 100)}%`;
}

/**
 * Resolves visual representation for multi-factor technical/sentiment alignment.
 *
 * @param {string} status - 'CONFIRMING', 'CONTRADICTING', or 'NEUTRAL_ALIGNMENT'
 * @returns {Object}
 */
export function getAlignmentMeta(status) {
  switch (status?.toUpperCase()) {
    case 'CONFIRMING':
      return {
        variant: 'success',
        text: 'CONFIRMING ALIGNMENT',
        description: 'Qualitative market news reinforces the quantitative technical forecast.',
        badgeVariant: 'bullish',
      };
    case 'CONTRADICTING':
      return {
        variant: 'warning',
        text: 'DIVERGENCE RISK',
        description: 'News sentiment conflicts with technical momentum, indicating potential volatility.',
        badgeVariant: 'bearish',
      };
    case 'NEUTRAL_ALIGNMENT':
    default:
      return {
        variant: 'info',
        text: 'NEUTRAL ALIGNMENT',
        description: 'News sentiment is neutral; technical indicators serve as primary signal.',
        badgeVariant: 'neutral',
      };
  }
}
