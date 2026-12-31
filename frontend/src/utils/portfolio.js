/**
 * StockSense AI — Phase 4 Portfolio & Paper Trading Frontend Helpers
 */

export const DEFAULT_PAPER_INITIAL_CASH = 1000000;
export const ANALYTICS_RANGE_OPTIONS = ['1M', '3M', '6M', '1Y', 'ALL'];

export function formatInr(val, { decimals = 2, signed = false } = {}) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return 'N/A';
  }
  const num = Number(val);
  const absFormatted = Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  if (num < 0) return `-₹${absFormatted}`;
  if (signed && num > 0) return `+₹${absFormatted}`;
  return `₹${absFormatted}`;
}

export function formatPct(val, { decimals = 2, signed = true } = {}) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return 'N/A';
  }
  const num = Number(val);
  const abs = Math.abs(num).toFixed(decimals);
  if (num < 0) return `-${abs}%`;
  if (signed && num > 0) return `+${abs}%`;
  return `${abs}%`;
}

export function formatShortDate(isoOrDate) {
  if (!isoOrDate) return '—';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTimeIst(isoOrDate) {
  if (!isoOrDate) return '—';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getPortfolioTypeMeta(type) {
  if (type === 'PAPER_TRADING') {
    return {
      label: 'PAPER TRADING',
      shortLabel: 'Paper Simulator',
      variant: 'purple',
      description: 'Simulated EOD execution backed by virtual cash ledger (₹10,00,000 starting capital).',
    };
  }
  return {
    label: 'MANUAL PORTFOLIO',
    shortLabel: 'Manual Basket',
    variant: 'info',
    description: 'Self-tracked share holdings without virtual cash or simulated order execution.',
  };
}

export function getPriceStatusMeta(priceStatus) {
  switch (priceStatus) {
    case 'FRESH':
      return { label: 'FRESH 1D', variant: 'success' };
    case 'STALE':
      return { label: 'STALE 1D', variant: 'warning' };
    default:
      return { label: 'UNAVAILABLE', variant: 'danger' };
  }
}

export function getValuationMeta(completeness) {
  switch (completeness) {
    case 'COMPLETE':
      return { label: 'COMPLETE VALUATION', variant: 'success' };
    case 'STALE':
      return { label: 'STALE PRICES', variant: 'warning' };
    case 'PARTIAL':
      return { label: 'PARTIAL VALUATION', variant: 'warning' };
    case 'UNAVAILABLE':
      return { label: 'PRICES UNAVAILABLE', variant: 'danger' };
    default:
      return { label: 'EMPTY', variant: 'neutral' };
  }
}

export function getConcentrationMeta(level) {
  switch (level) {
    case 'LOW':
      return { label: 'LOW CONCENTRATION', variant: 'success' };
    case 'MODERATE':
      return { label: 'MODERATE CONCENTRATION', variant: 'warning' };
    case 'HIGH':
      return { label: 'HIGH CONCENTRATION', variant: 'danger' };
    default:
      return { label: 'UNAVAILABLE', variant: 'neutral' };
  }
}

export function getRiskStatsMeta(status) {
  switch (status) {
    case 'COMPUTED':
      return { label: 'COMPUTED', variant: 'success' };
    case 'PARTIAL_HISTORY':
      return { label: 'PARTIAL HISTORY', variant: 'warning' };
    case 'INSUFFICIENT_DATA':
      return { label: 'INSUFFICIENT DATA (<20D)', variant: 'warning' };
    case 'EMPTY':
      return { label: 'NO HOLDINGS', variant: 'neutral' };
    default:
      return { label: 'UNAVAILABLE', variant: 'danger' };
  }
}

export function getLedgerEntryMeta(entryType) {
  switch (entryType) {
    case 'INITIAL_DEPOSIT':
      return { label: 'Initial Deposit', variant: 'info' };
    case 'CASH_TOPUP':
      return { label: 'Cash Top-Up', variant: 'success' };
    case 'CASH_WITHDRAW':
      return { label: 'Cash Withdrawal', variant: 'warning' };
    case 'BUY_DEBIT':
      return { label: 'Simulated BUY', variant: 'purple' };
    case 'SELL_CREDIT':
      return { label: 'Simulated SELL', variant: 'cyan' };
    default:
      return { label: entryType || 'Entry', variant: 'neutral' };
  }
}
