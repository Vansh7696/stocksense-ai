/**
 * Frontend helpers for separating Broker Authentication status from
 * Historical Market-Data Freshness status across Header and Sidebar indicators.
 */

function formatIstShortDate(isoOrDate) {
  if (!isoOrDate) return null;
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

function formatIstDateTime(isoOrDate) {
  if (!isoOrDate) return null;
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return null;
  return (
    d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Kolkata',
    }) + ' IST'
  );
}

/**
 * Resolves Upstox broker authentication status cleanly without implying DB freshness.
 *
 * @param {Object|null|undefined} providerStatus
 * @returns {{ state: 'CONNECTED'|'NOT_CONFIGURED'|'AUTH_ERROR', label: string, variant: string, title: string }}
 */
export function resolveUpstoxAuthBadge(providerStatus) {
  if (!providerStatus) {
    return {
      state: 'NOT_CONFIGURED',
      label: 'UPSTOX: NOT CONFIGURED',
      variant: 'warning',
      title: 'Broker authentication status unavailable or not configured',
    };
  }

  const explicitAuth = providerStatus.authStatus;
  if (explicitAuth === 'CONNECTED' || (!explicitAuth && providerStatus.active === true)) {
    return {
      state: 'CONNECTED',
      label: 'UPSTOX: CONNECTED',
      variant: 'success',
      title: `Upstox OAuth token active (${providerStatus.reason || providerStatus.source || 'Connected'})`,
    };
  }

  if (
    explicitAuth === 'AUTH_ERROR' ||
    (!explicitAuth && (providerStatus.configured === true || providerStatus.source === 'ERROR'))
  ) {
    return {
      state: 'AUTH_ERROR',
      label: 'UPSTOX: AUTH ERROR',
      variant: 'danger',
      title: providerStatus.reason || 'Upstox authentication expired or invalid; re-authorization required',
    };
  }

  return {
    state: 'NOT_CONFIGURED',
    label: 'UPSTOX: NOT CONFIGURED',
    variant: 'warning',
    title: providerStatus.reason || 'Upstox broker token not configured',
  };
}

/**
 * Resolves database OHLCV freshness status strictly from verified stored candle timestamps
 * and OHLCV sync logs — never assuming data is fresh because a broker token is configured.
 *
 * @param {Object|null|undefined} dataFreshness
 * @returns {{ state: 'CURRENT'|'STALE'|'SYNCHRONIZING'|'UNAVAILABLE', label: string, shortText: string, variant: string, title: string }}
 */
export function resolveMarketDataFreshnessBadge(dataFreshness) {
  if (!dataFreshness) {
    return {
      state: 'UNAVAILABLE',
      label: 'DATA: UNAVAILABLE',
      shortText: 'No EOD history verified',
      variant: 'neutral',
      title: 'Historical market data status is unavailable',
    };
  }

  const rawState = String(dataFreshness.status || 'UNAVAILABLE').toUpperCase();
  const candleDateLabel = formatIstShortDate(
    dataFreshness.latestCandleTimestamp || dataFreshness.latestCandleDate
  );
  const expectedLabel = formatIstShortDate(dataFreshness.expectedTradingDay);
  const syncedAtLabel = formatIstDateTime(dataFreshness.lastSyncedAt);
  const sourceLabel = dataFreshness.dataSource || 'PostgreSQL';

  if (rawState === 'SYNCHRONIZING' || dataFreshness.isSynchronizing === true) {
    return {
      state: 'SYNCHRONIZING',
      label: 'DATA: SYNCING',
      shortText: candleDateLabel ? `Syncing (EOD ${candleDateLabel})` : 'Synchronizing OHLCV...',
      variant: 'info',
      title: `Market-data synchronization in progress${syncedAtLabel ? ` (last synced ${syncedAtLabel})` : ''}`,
    };
  }

  if (rawState === 'CURRENT') {
    return {
      state: 'CURRENT',
      label: candleDateLabel ? `DATA: CURRENT (${candleDateLabel})` : 'DATA: CURRENT',
      shortText: candleDateLabel ? `Current EOD: ${candleDateLabel}` : 'Current EOD Verified',
      variant: 'success',
      title: [
        `Source: ${sourceLabel}`,
        candleDateLabel ? `Latest EOD candle: ${candleDateLabel}` : null,
        syncedAtLabel ? `Last OHLCV sync: ${syncedAtLabel}` : null,
      ]
        .filter(Boolean)
        .join(' | '),
    };
  }

  if (rawState === 'STALE') {
    const partialFailNote =
      dataFreshness.lastSyncStatus === 'FAILED' || dataFreshness.lastSyncStatus === 'PARTIAL'
        ? ` | Last sync: ${dataFreshness.lastSyncStatus}`
        : '';
    return {
      state: 'STALE',
      label: candleDateLabel ? `DATA: STALE (${candleDateLabel})` : 'DATA: STALE',
      shortText: candleDateLabel ? `Stale EOD: ${candleDateLabel}` : 'Historical Data Stale',
      variant: 'warning',
      title: `Latest stored candle: ${candleDateLabel || 'Unknown'}${expectedLabel ? ` (Expected completed session: ${expectedLabel})` : ''}${syncedAtLabel ? ` | Last sync: ${syncedAtLabel}` : ''}${partialFailNote}`,
    };
  }

  return {
    state: 'UNAVAILABLE',
    label: 'DATA: UNAVAILABLE',
    shortText: 'Historical Data Unavailable',
    variant: 'danger',
    title: 'No historical market candles found in database',
  };
}
