import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Settings as SettingsIcon,
  Shield,
  Link2,
  Unlink,
  RefreshCw,
  Monitor,
  Trash2,
  Activity,
  CheckCircle2,
  AlertTriangle,
  Database,
  Server,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  getUpstoxStartUrl,
  getUpstoxStatusApi,
  disconnectUpstoxApi,
  getUserSessionsApi,
  revokeUserSessionApi,
  getAdminDriftTelemetryApi,
  getAdminSystemSummaryApi,
  getMonitoringSummaryApi,
  getDriftReportApi,
  getDataQualityReportApi,
  getAdminIngestionTelemetryApi,
  runDriftEvaluationApi,
  runDataQualityAuditApi,
  syncFundamentalsApi,
} from '../services/api';
import { Card, Badge, Button } from '../components/ui';

function formatTimestamp(ts) {
  if (!ts) return 'N/A';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return String(ts);
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function SettingsPage() {
  const { user, logout } = useAuth();
  const [searchParams] = useSearchParams();
  const authResult = searchParams.get('auth');
  const authReason = searchParams.get('reason');

  const isAdmin = String(user?.role || '').toUpperCase() === 'ADMIN';

  const [upstoxStatus, setUpstoxStatus] = useState(null);
  const [upstoxLoading, setUpstoxLoading] = useState(true);
  const [upstoxActionLoading, setUpstoxActionLoading] = useState(false);

  const [sessions, setSessions] = useState([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [revokingId, setRevokingId] = useState(null);

  const [driftData, setDriftData] = useState(null);
  const [systemSummary, setSystemSummary] = useState(null);
  const [monitoringSummary, setMonitoringSummary] = useState(null);
  const [qualityReport, setQualityReport] = useState(null);
  const [ingestionTelemetry, setIngestionTelemetry] = useState(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [monitoringLoading, setMonitoringLoading] = useState(false);
  const [actionRunning, setActionRunning] = useState(null);

  const [banner, setBanner] = useState(() => {
    if (authResult === 'success') {
      return {
        type: 'success',
        message: 'Upstox broker OAuth authentication completed and encrypted token stored.',
      };
    }
    if (authResult === 'error') {
      return {
        type: 'error',
        message: authReason
          ? `Upstox authorization failed: ${authReason}`
          : 'Upstox authorization failed. Please retry connecting your broker account.',
      };
    }
    return null;
  });

  const loadUpstox = useCallback(async () => {
    setUpstoxLoading(true);
    try {
      const res = await getUpstoxStatusApi();
      setUpstoxStatus(res?.data || null);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err?.message || 'Failed to inspect Upstox broker session status.',
      });
    } finally {
      setUpstoxLoading(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await getUserSessionsApi();
      setSessions(Array.isArray(res?.data?.sessions) ? res.data.sessions : []);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err?.message || 'Failed to load active sessions.',
      });
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  const loadMonitoringIntelligence = useCallback(async () => {
    setMonitoringLoading(true);
    try {
      const [summaryRes, qualityRes] = await Promise.allSettled([
        getMonitoringSummaryApi(),
        getDataQualityReportApi(),
      ]);
      if (summaryRes.status === 'fulfilled') {
        setMonitoringSummary(summaryRes.value?.data || null);
      }
      if (qualityRes.status === 'fulfilled') {
        setQualityReport(qualityRes.value?.data || null);
      }
    } finally {
      setMonitoringLoading(false);
    }
  }, []);

  const loadAdminDiagnostics = useCallback(async () => {
    if (!isAdmin) return;
    setAdminLoading(true);
    try {
      const [driftRes, summaryRes, ingestionRes, driftReportRes] = await Promise.allSettled([
        getAdminDriftTelemetryApi(),
        getAdminSystemSummaryApi(),
        getAdminIngestionTelemetryApi({ limit: 15 }),
        getDriftReportApi({ limit: 200 }),
      ]);
      if (driftRes.status === 'fulfilled') {
        setDriftData(driftRes.value?.data || null);
      }
      if (summaryRes.status === 'fulfilled') {
        setSystemSummary(summaryRes.value?.data || null);
      }
      if (ingestionRes.status === 'fulfilled') {
        setIngestionTelemetry(ingestionRes.value?.data || null);
      }
      if (driftReportRes.status === 'fulfilled' && driftRes.status === 'fulfilled') {
        setDriftData((prev) => ({
          ...(prev || {}),
          empiricalReport: driftReportRes.value?.data || prev?.empiricalReport || null,
        }));
      }
    } finally {
      setAdminLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    loadUpstox();
    loadSessions();
    loadMonitoringIntelligence();
  }, [loadUpstox, loadSessions, loadMonitoringIntelligence]);

  useEffect(() => {
    loadAdminDiagnostics();
  }, [loadAdminDiagnostics]);

  const handleRunQualityAudit = async () => {
    setActionRunning('quality');
    try {
      await runDataQualityAuditApi();
      setBanner({
        type: 'success',
        message: 'Market data quality audit completed across canonical equities and financial feeds.',
      });
      await loadMonitoringIntelligence();
    } catch (err) {
      setBanner({
        type: 'error',
        message: err?.message || 'Failed to run market data quality audit.',
      });
    } finally {
      setActionRunning(null);
    }
  };

  const handleRunDriftEvaluation = async () => {
    setActionRunning('drift');
    try {
      await runDriftEvaluationApi();
      setBanner({
        type: 'success',
        message: 'Empirical feature drift evaluation completed against pre-quarantine training baselines.',
      });
      await Promise.all([loadAdminDiagnostics(), loadMonitoringIntelligence()]);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err?.message || 'Failed to execute feature drift evaluation.',
      });
    } finally {
      setActionRunning(null);
    }
  };

  const handleSyncFundamentals = async () => {
    setActionRunning('fundamentals');
    try {
      const res = await syncFundamentalsApi(true);
      const data = res?.data;
      setBanner({
        type: data?.status === 'FAILED' ? 'error' : 'success',
        message:
          data?.status === 'UNCONFIGURED'
            ? data.message
            : `Fundamentals sync finished (${data?.status || 'DONE'}): ${data?.upsertedCount ?? 0} snapshots updated.`,
      });
      await Promise.all([loadAdminDiagnostics(), loadMonitoringIntelligence()]);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err?.message || 'Failed to trigger fundamentals synchronization.',
      });
    } finally {
      setActionRunning(null);
    }
  };

  const handleDisconnectUpstox = async () => {
    setUpstoxActionLoading(true);
    try {
      const res = await disconnectUpstoxApi();
      setUpstoxStatus(res?.data || { configured: false, active: false, status: 'REAUTHORIZATION_REQUIRED' });
      setBanner({
        type: 'success',
        message: 'Upstox broker session disconnected and encrypted credentials cleared.',
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err?.message || 'Failed to disconnect Upstox session.',
      });
    } finally {
      setUpstoxActionLoading(false);
    }
  };

  const handleRevokeSession = async (session) => {
    setRevokingId(session.id);
    try {
      await revokeUserSessionApi(session.id);
      if (session.isCurrent) {
        await logout();
        return;
      }
      setBanner({
        type: 'success',
        message: 'Session revoked and invalidated immediately across PostgreSQL and Redis.',
      });
      await loadSessions();
    } catch (err) {
      setBanner({
        type: 'error',
        message: err?.message || 'Failed to revoke session.',
      });
    } finally {
      setRevokingId(null);
    }
  };

  const driftEntries = Object.entries(driftData?.driftTelemetry || {});

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-400">
            <SettingsIcon className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight">
              Platform Settings & Integrations
            </h1>
            <p className="text-sm text-fintech-muted">
              Manage Upstox V3 broker credentials, active authentication sessions, and system diagnostics.
            </p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            loadUpstox();
            loadSessions();
            loadAdminDiagnostics();
          }}
        >
          <RefreshCw className="w-4 h-4 mr-1.5" />
          Refresh Status
        </Button>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-4 rounded-xl border flex items-start gap-3 text-sm ${
            banner.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {banner.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          )}
          <span>{banner.message}</span>
        </div>
      )}

      {/* Account & Role Overview */}
      <Card className="p-5 bg-fintech-card border border-fintech-border space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Shield className="w-5 h-5 text-blue-400" />
            <h2 className="text-base font-semibold text-white">Authenticated Account</h2>
          </div>
          <Badge variant={isAdmin ? 'bullish' : 'neutral'} size="sm" mono>
            ROLE: {String(user?.role || 'USER').toUpperCase()}
          </Badge>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1 text-sm">
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70">
            <span className="text-xs font-mono text-slate-400 block">FULL NAME</span>
            <span className="text-slate-100 font-medium">{user?.fullName || 'N/A'}</span>
          </div>
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70">
            <span className="text-xs font-mono text-slate-400 block">EMAIL</span>
            <span className="text-slate-100 font-medium">{user?.email || 'N/A'}</span>
          </div>
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70">
            <span className="text-xs font-mono text-slate-400 block">LAST LOGIN</span>
            <span className="text-slate-100 font-mono text-xs">{formatTimestamp(user?.lastLoginAt)}</span>
          </div>
        </div>
      </Card>

      {/* Upstox API V3 Broker Integration */}
      <Card className="p-5 bg-fintech-card border border-fintech-border space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-fintech-border/70 pb-3">
          <div className="flex items-center gap-2.5">
            <Link2 className="w-5 h-5 text-cyan-400" />
            <div>
              <h2 className="text-base font-semibold text-white">Upstox Broker API V3 Integration</h2>
              <p className="text-xs text-fintech-muted">
                OAuth 2.0 CSRF-protected connection encrypted with AES-256-GCM at rest.
              </p>
            </div>
          </div>

          {!upstoxLoading && (
            <Badge
              variant={upstoxStatus?.active ? 'bullish' : 'bearish'}
              size="sm"
              mono
            >
              {upstoxStatus?.status || (upstoxStatus?.active ? 'ACTIVE' : 'DISCONNECTED')}
            </Badge>
          )}
        </div>

        {upstoxLoading ? (
          <div className="h-16 bg-slate-900/50 rounded-lg animate-pulse" />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
              <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70">
                <span className="text-slate-400 block mb-1">TOKEN ACTIVE</span>
                <span className={upstoxStatus?.active ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                  {upstoxStatus?.active ? 'YES (AUTHORIZED)' : 'NO (REAUTH REQUIRED)'}
                </span>
              </div>
              <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70">
                <span className="text-slate-400 block mb-1">CREDENTIAL SOURCE</span>
                <span className="text-slate-200">{upstoxStatus?.source || 'NONE'}</span>
              </div>
              <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70">
                <span className="text-slate-400 block mb-1">EXPIRES AT</span>
                <span className="text-slate-200">{formatTimestamp(upstoxStatus?.expiresAt)}</span>
              </div>
            </div>

            {upstoxStatus?.reason && (
              <p className="text-xs font-mono text-slate-400">{upstoxStatus.reason}</p>
            )}

            {isAdmin ? (
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={getUpstoxStartUrl()}
                  className="inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors"
                >
                  <Link2 className="w-4 h-4 mr-2" />
                  {upstoxStatus?.active ? 'Reconnect Upstox OAuth' : 'Connect Upstox OAuth'}
                </a>

                <Button
                  variant="outline"
                  size="sm"
                  disabled={!upstoxStatus?.configured || upstoxActionLoading}
                  onClick={handleDisconnectUpstox}
                >
                  <Unlink className="w-4 h-4 mr-1.5" />
                  Disconnect Broker Session
                </Button>
              </div>
            ) : (
              <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-700/80 text-xs font-mono text-slate-300">
                Administrator (`ADMIN`) permissions are required to connect or disconnect the platform-wide Upstox broker integration.
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Active User Sessions */}
      <Card className="p-5 bg-fintech-card border border-fintech-border space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-fintech-border/70 pb-3">
          <div className="flex items-center gap-2.5">
            <Monitor className="w-5 h-5 text-purple-400" />
            <div>
              <h2 className="text-base font-semibold text-white">Active Login Sessions</h2>
              <p className="text-xs text-fintech-muted">
                Authoritative PostgreSQL sessions backed by Redis instant revocation markers.
              </p>
            </div>
          </div>
          <Badge variant="neutral" size="sm" mono>
            {sessions.length} ACTIVE
          </Badge>
        </div>

        {sessionsLoading ? (
          <div className="h-24 bg-slate-900/50 rounded-lg animate-pulse" />
        ) : sessions.length === 0 ? (
          <p className="text-sm text-fintech-muted">No active sessions found for this account.</p>
        ) : (
          <div className="space-y-2.5">
            {sessions.map((session) => (
              <div
                key={session.id}
                className="p-3.5 rounded-xl bg-slate-900/60 border border-fintech-border/80 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-mono text-slate-200 truncate max-w-md">
                      {session.userAgent || 'API / Browser Client'}
                    </span>
                    {session.isCurrent && (
                      <Badge variant="bullish" size="xs" mono>
                        CURRENT SESSION
                      </Badge>
                    )}
                  </div>
                  <p className="text-[11px] font-mono text-slate-400">
                    IP: {session.ipAddress || 'Unknown'} • Created: {formatTimestamp(session.createdAt)} •
                    Idle Expiry: {formatTimestamp(session.idleExpiresAt)}
                  </p>
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  disabled={revokingId === session.id}
                  onClick={() => handleRevokeSession(session)}
                >
                  <Trash2 className="w-3.5 h-3.5 mr-1.5 text-rose-400" />
                  {revokingId === session.id ? 'Revoking...' : 'Revoke'}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Data Intelligence & Pipeline Health (Read-Only for Authenticated Users) */}
      <Card className="p-5 bg-fintech-card border border-fintech-border space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-fintech-border/70 pb-3">
          <div className="flex items-center gap-2.5">
            <Database className="w-5 h-5 text-cyan-400" />
            <div>
              <h2 className="text-base font-semibold text-white">
                Data Intelligence &amp; Pipeline Health
              </h2>
              <p className="text-xs text-fintech-muted">
                OHLCV market data quality audits, fundamentals/news feed freshness, and baseline drift status.
              </p>
            </div>
          </div>
          <Badge
            variant={
              qualityReport?.overallStatus === 'CRITICAL'
                ? 'danger'
                : qualityReport?.overallStatus === 'WARNING'
                  ? 'warning'
                  : qualityReport?.overallStatus === 'HEALTHY'
                    ? 'bullish'
                    : 'neutral'
            }
            size="sm"
            mono
          >
            {qualityReport?.overallStatus || (monitoringLoading ? 'LOADING' : 'UNAVAILABLE')}
          </Badge>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
            <div className="text-slate-400">OHLCV DATA QUALITY</div>
            <div className="text-slate-100 font-bold">
              {qualityReport ? `${qualityReport.healthyCount ?? 0}/${qualityReport.stocksAudited ?? 0} HEALTHY` : 'LOADING'}
            </div>
            <div className="text-slate-400">
              Warn: {qualityReport?.warningCount ?? 0} • Crit: {qualityReport?.criticalCount ?? 0}
            </div>
          </div>

          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
            <div className="text-slate-400">FUNDAMENTALS FRESHNESS</div>
            <div className="text-slate-100 font-bold">
              {monitoringSummary?.freshness?.fundamentals
                ? `${monitoringSummary.freshness.fundamentals.totalRecords ?? 0} SNAPSHOTS`
                : 'N/A'}
            </div>
            <div className="text-slate-400 truncate">
              {monitoringSummary?.freshness?.fundamentals?.status || 'UNKNOWN'} •{' '}
              {monitoringSummary?.freshness?.fundamentals?.configured ? 'Feed Active' : 'Feed Unconfigured'}
            </div>
          </div>

          <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
            <div className="text-slate-400">NEWS INGESTION FRESHNESS</div>
            <div className="text-slate-100 font-bold">
              {monitoringSummary?.freshness?.news
                ? `${monitoringSummary.freshness.news.totalArticles ?? 0} ARTICLES`
                : 'N/A'}
            </div>
            <div className="text-slate-400 truncate">
              {monitoringSummary?.freshness?.news?.status || 'UNKNOWN'} • Latest:{' '}
              {monitoringSummary?.freshness?.news?.latestPublishedAt
                ? formatTimestamp(monitoringSummary.freshness.news.latestPublishedAt)
                : 'None'}
            </div>
          </div>
        </div>

        {Array.isArray(qualityReport?.reports) && qualityReport.reports.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono border-collapse">
              <thead>
                <tr className="border-b border-fintech-border text-slate-400">
                  <th className="py-2 pr-4">SYMBOL</th>
                  <th className="py-2 pr-4">BARS</th>
                  <th className="py-2 pr-4">MISSING SESSIONS</th>
                  <th className="py-2 pr-4">LATEST BAR</th>
                  <th className="py-2">STATUS</th>
                </tr>
              </thead>
              <tbody>
                {qualityReport.reports.slice(0, 10).map((r) => (
                  <tr key={`${r.symbol}-${r.interval}`} className="border-b border-fintech-border/40 text-slate-200">
                    <td className="py-2 pr-4 font-bold">{r.symbol}</td>
                    <td className="py-2 pr-4">{r.barsChecked}</td>
                    <td className="py-2 pr-4">{r.missingSessionsCount}</td>
                    <td className="py-2 pr-4">{r.latestCandleDate || 'N/A'}</td>
                    <td className="py-2">
                      <Badge
                        variant={
                          r.overallStatus === 'CRITICAL'
                            ? 'danger'
                            : r.overallStatus === 'WARNING'
                              ? 'warning'
                              : 'bullish'
                        }
                        size="xs"
                        mono
                      >
                        {r.overallStatus}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Admin Telemetry & Drift Diagnostics */}
      {isAdmin && (
        <Card className="p-5 bg-fintech-card border border-fintech-border space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-fintech-border/70 pb-3">
            <div className="flex items-center gap-2.5">
              <Activity className="w-5 h-5 text-emerald-400" />
              <div>
                <h2 className="text-base font-semibold text-white">
                  Admin Telemetry & Feature Drift Diagnostics
                </h2>
                <p className="text-xs text-fintech-muted">
                  Role-gated empirical drift controls, PostgreSQL/Redis telemetry, and ingestion job auditing.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                variant="outline"
                size="sm"
                disabled={Boolean(actionRunning)}
                onClick={handleRunDriftEvaluation}
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${actionRunning === 'drift' ? 'animate-spin' : ''}`} />
                {actionRunning === 'drift' ? 'Evaluating Drift...' : 'Evaluate Drift'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={Boolean(actionRunning)}
                onClick={handleRunQualityAudit}
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${actionRunning === 'quality' ? 'animate-spin' : ''}`} />
                {actionRunning === 'quality' ? 'Auditing...' : 'Run Quality Audit'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={Boolean(actionRunning)}
                onClick={handleSyncFundamentals}
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${actionRunning === 'fundamentals' ? 'animate-spin' : ''}`} />
                {actionRunning === 'fundamentals' ? 'Syncing...' : 'Sync Fundamentals'}
              </Button>
              <Badge
                variant={
                  driftData?.monitoringStatus === 'ACTIVE' || driftData?.monitoringStatus === 'ACTIVE_IN_MEMORY'
                    ? 'bullish'
                    : 'neutral'
                }
                size="sm"
                mono
              >
                {driftData?.monitoringStatus || (adminLoading ? 'LOADING' : 'NO_OBSERVATIONS')}
              </Badge>
            </div>
          </div>

          {systemSummary && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
              <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
                <div className="flex items-center gap-1.5 text-slate-400">
                  <Database className="w-3.5 h-3.5" /> POSTGRESQL
                </div>
                <div className="text-emerald-400 font-bold">{systemSummary.database?.status}</div>
                <div className="text-slate-400">
                  Stocks: {systemSummary.database?.counts?.activeStocks ?? 0} • Candles:{' '}
                  {systemSummary.database?.counts?.historicalCandles ?? 0}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
                <div className="flex items-center gap-1.5 text-slate-400">
                  <Server className="w-3.5 h-3.5" /> REDIS CACHE
                </div>
                <div className="text-slate-200 font-bold">{systemSummary.redis?.status || 'UNKNOWN'}</div>
                <div className="text-slate-400">
                  Active Sessions: {systemSummary.database?.counts?.activeSessions ?? 0}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 space-y-1">
                <div className="flex items-center gap-1.5 text-slate-400">
                  <Activity className="w-3.5 h-3.5" /> ML SERVICE
                </div>
                <div className="text-slate-200 font-bold">
                  {systemSummary.mlService?.status || 'UNKNOWN'}
                </div>
                <div className="text-slate-400">
                  Drift Features: {driftData?.monitoredFeatureCount ?? 0} • Baseline:{' '}
                  {driftData?.baselineSource || 'SYNTHETIC_DEFAULT'}
                </div>
              </div>
            </div>
          )}

          {monitoringSummary?.assistant && (
            <div className="p-3 rounded-lg bg-slate-900/60 border border-fintech-border/70 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <div className="flex items-center gap-2">
                <span className="text-slate-400">AI RESEARCH ASSISTANT:</span>
                <Badge
                  variant={monitoringSummary.assistant.status === 'OPERATIONAL' ? 'bullish' : 'warning'}
                  size="xs"
                  mono
                >
                  {monitoringSummary.assistant.status}
                </Badge>
                <span className="text-slate-300">
                  Mode: {monitoringSummary.assistant.llmAdapter?.mode || 'DETERMINISTIC'}
                </span>
              </div>
              <div className="text-slate-400">
                Requests: {monitoringSummary.assistant.telemetry?.totalRequests ?? 0} • Avg Latency:{' '}
                {monitoringSummary.assistant.telemetry?.avgLatencyMs ?? 0}ms • Conversations:{' '}
                {monitoringSummary.assistant.storage?.conversationsCount ?? 0}
              </div>
            </div>
          )}

          {Array.isArray(driftData?.empiricalReport?.perStockSummary) &&
            driftData.empiricalReport.perStockSummary.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-mono uppercase tracking-wider text-slate-400">
                  Empirical Stock Drift Summary (Baseline &le; 2026-03-11 vs Post-Quarantine)
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono border-collapse">
                    <thead>
                      <tr className="border-b border-fintech-border text-slate-400">
                        <th className="py-2 pr-4">SYMBOL</th>
                        <th className="py-2 pr-4">SEVERITY</th>
                        <th className="py-2 pr-4">MAX PSI</th>
                        <th className="py-2 pr-4">MEAN PSI</th>
                        <th className="py-2 pr-4">WARN / CRIT</th>
                        <th className="py-2">DETECTED</th>
                      </tr>
                    </thead>
                    <tbody>
                      {driftData.empiricalReport.perStockSummary.map((row) => (
                        <tr key={row.symbol} className="border-b border-fintech-border/40 text-slate-200">
                          <td className="py-2 pr-4 font-bold">{row.symbol}</td>
                          <td className="py-2 pr-4">
                            <Badge
                              variant={
                                row.overallSeverity === 'CRITICAL'
                                  ? 'danger'
                                  : row.overallSeverity === 'WARNING'
                                    ? 'warning'
                                    : 'bullish'
                              }
                              size="xs"
                              mono
                            >
                              {row.overallSeverity}
                            </Badge>
                          </td>
                          <td className="py-2 pr-4">{Number(row.maxPsi ?? 0).toFixed(4)}</td>
                          <td className="py-2 pr-4">{Number(row.meanPsi ?? 0).toFixed(4)}</td>
                          <td className="py-2 pr-4">
                            {row.warningCount ?? 0} / {row.criticalCount ?? 0}
                          </td>
                          <td className="py-2">{formatTimestamp(row.latestDetectedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

          {driftEntries.length === 0 ? (
            <p className="text-xs font-mono text-slate-400">
              No live batch feature drift observations have been recorded yet in this ML worker lifecycle.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono border-collapse">
                <thead>
                  <tr className="border-b border-fintech-border text-slate-400">
                    <th className="py-2 pr-4">FEATURE</th>
                    <th className="py-2 pr-4">PSI</th>
                    <th className="py-2">STATUS</th>
                  </tr>
                </thead>
                <tbody>
                  {driftEntries.map(([feature, metrics]) => (
                    <tr key={feature} className="border-b border-fintech-border/40 text-slate-200">
                      <td className="py-2 pr-4">{feature}</td>
                      <td className="py-2 pr-4">
                        {typeof metrics?.psi === 'number' ? metrics.psi.toFixed(4) : 'N/A'}
                      </td>
                      <td className="py-2">{metrics?.status || 'RECORDED'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {ingestionTelemetry && (
            <div className="space-y-2 pt-2 border-t border-fintech-border/60">
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="text-slate-400 uppercase tracking-wider">
                  Recent Ingestion Audit &amp; Queue Failures
                </span>
                <Badge
                  variant={(ingestionTelemetry.failedJobsCount || 0) > 0 ? 'warning' : 'neutral'}
                  size="xs"
                  mono
                >
                  FAILED JOBS: {ingestionTelemetry.failedJobsCount ?? 0}
                </Badge>
              </div>
              {Array.isArray(ingestionTelemetry.ingestionLogs) &&
              ingestionTelemetry.ingestionLogs.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono border-collapse">
                    <thead>
                      <tr className="border-b border-fintech-border text-slate-400">
                        <th className="py-1.5 pr-4">PROVIDER</th>
                        <th className="py-1.5 pr-4">OPERATION</th>
                        <th className="py-1.5 pr-4">STATUS</th>
                        <th className="py-1.5 pr-4">RECORDS</th>
                        <th className="py-1.5">AT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ingestionTelemetry.ingestionLogs.slice(0, 8).map((log) => (
                        <tr key={log.id} className="border-b border-fintech-border/40 text-slate-200">
                          <td className="py-1.5 pr-4">{log.provider}</td>
                          <td className="py-1.5 pr-4">{log.operation}</td>
                          <td className="py-1.5 pr-4">{log.status}</td>
                          <td className="py-1.5 pr-4">{log.recordsProcessed}</td>
                          <td className="py-1.5">{formatTimestamp(log.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-xs font-mono text-slate-400">No recent ingestion logs found.</p>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
