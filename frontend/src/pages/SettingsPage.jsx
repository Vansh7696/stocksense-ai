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
  const [adminLoading, setAdminLoading] = useState(false);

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

  const loadAdminDiagnostics = useCallback(async () => {
    if (!isAdmin) return;
    setAdminLoading(true);
    try {
      const [driftRes, summaryRes] = await Promise.allSettled([
        getAdminDriftTelemetryApi(),
        getAdminSystemSummaryApi(),
      ]);
      if (driftRes.status === 'fulfilled') {
        setDriftData(driftRes.value?.data || null);
      }
      if (summaryRes.status === 'fulfilled') {
        setSystemSummary(summaryRes.value?.data || null);
      }
    } finally {
      setAdminLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    loadUpstox();
    loadSessions();
  }, [loadUpstox, loadSessions]);

  useEffect(() => {
    loadAdminDiagnostics();
  }, [loadAdminDiagnostics]);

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
                  Read-only role-gated view of ML drift status, PostgreSQL counts, and Redis connectivity.
                </p>
              </div>
            </div>
            <Badge
              variant={driftData?.monitoringStatus === 'ACTIVE' ? 'bullish' : 'neutral'}
              size="sm"
              mono
            >
              {driftData?.monitoringStatus || (adminLoading ? 'LOADING' : 'NO_OBSERVATIONS')}
            </Badge>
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
                  Drift Features: {driftData?.monitoredFeatureCount ?? 0}
                </div>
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
        </Card>
      )}
    </div>
  );
}
