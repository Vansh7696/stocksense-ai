/**
 * StockSense AI — Technical Pattern & Breakout Utility Functions
 * Pure mathematical formatting and metadata helpers.
 */

/**
 * Returns UI metadata for a technical stance.
 *
 * @param {string} stance - STRONG_BULLISH | BULLISH | NEUTRAL | BEARISH | STRONG_BEARISH
 * @returns {Object}
 */
export function getStanceMeta(stance) {
  switch (stance) {
    case 'STRONG_BULLISH':
      return {
        label: 'Strong Bullish',
        color: 'text-emerald-700',
        badgeVariant: 'success',
        bg: 'bg-emerald-50 border-emerald-200',
        dotColor: 'bg-emerald-600',
        glow: 'shadow-emerald-600/10',
      };
    case 'BULLISH':
      return {
        label: 'Bullish',
        color: 'text-emerald-700',
        badgeVariant: 'success',
        bg: 'bg-emerald-50 border-emerald-200',
        dotColor: 'bg-emerald-600',
        glow: 'shadow-emerald-600/10',
      };
    case 'STRONG_BEARISH':
      return {
        label: 'Strong Bearish',
        color: 'text-rose-700',
        badgeVariant: 'danger',
        bg: 'bg-rose-50 border-rose-200',
        dotColor: 'bg-rose-600',
        glow: 'shadow-rose-600/10',
      };
    case 'BEARISH':
      return {
        label: 'Bearish',
        color: 'text-rose-700',
        badgeVariant: 'danger',
        bg: 'bg-rose-50 border-rose-200',
        dotColor: 'bg-rose-600',
        glow: 'shadow-rose-600/10',
      };
    case 'NEUTRAL':
    default:
      return {
        label: 'Neutral / Range-Bound',
        color: 'text-slate-700',
        badgeVariant: 'neutral',
        bg: 'bg-slate-100 border-slate-200',
        dotColor: 'bg-slate-500',
        glow: 'shadow-slate-500/10',
      };
  }
}

/**
 * Maps technical score (-1.0 to +1.0) to 0-100% position on gauge.
 *
 * @param {number} score
 * @returns {number}
 */
export function calculateGaugePercentage(score) {
  if (typeof score !== 'number' || isNaN(score)) return 50.0;
  const clamped = Math.max(-1.0, Math.min(1.0, score));
  return Math.round(((clamped + 1.0) / 2.0) * 1000) / 10;
}

/**
 * Format signed technical score.
 *
 * @param {number} score
 * @returns {string}
 */
export function formatScore(score) {
  if (typeof score !== 'number' || isNaN(score)) return '0.00';
  const prefix = score > 0 ? '+' : '';
  return `${prefix}${score.toFixed(2)}`;
}

/**
 * Format signed distance percentage.
 *
 * @param {number} dist
 * @returns {string}
 */
export function formatDistance(dist) {
  if (typeof dist !== 'number' || isNaN(dist)) return '0.0%';
  const prefix = dist > 0 ? '+' : '';
  return `${prefix}${dist.toFixed(2)}%`;
}

/**
 * Returns styling for pattern badge based on BULLISH/BEARISH/NEUTRAL.
 *
 * @param {string} patternType
 * @returns {Object}
 */
export function getPatternTypeMeta(patternType) {
  switch (patternType) {
    case 'BULLISH':
      return {
        badgeVariant: 'success',
        textColor: 'text-emerald-700',
        badgeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    case 'BEARISH':
      return {
        badgeVariant: 'danger',
        textColor: 'text-rose-700',
        badgeBg: 'bg-rose-50 text-rose-700 border-rose-200',
      };
    case 'NEUTRAL':
    default:
      return {
        badgeVariant: 'neutral',
        textColor: 'text-slate-700',
        badgeBg: 'bg-slate-100 text-slate-700 border-slate-200',
      };
  }
}
