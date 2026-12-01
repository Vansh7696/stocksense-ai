import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Newspaper,
  Search,
  RefreshCw,
  ExternalLink,
  AlertTriangle,
  ArrowUpRight,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getNewsFeedApi, syncNewsFeedsApi } from '../services/api';
import { Card, Badge, Button } from '../components/ui';

const SENTIMENT_FILTERS = ['ALL', 'BULLISH', 'BEARISH', 'NEUTRAL'];

function getSentimentBadgeVariant(label) {
  if (label === 'BULLISH') return 'bullish';
  if (label === 'BEARISH') return 'bearish';
  return 'neutral';
}

function getSafeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export default function NewsPage() {
  const { user } = useAuth();
  const isAdmin = String(user?.role || '').toUpperCase() === 'ADMIN';

  const [symbol, setSymbol] = useState('');
  const [sentimentFilter, setSentimentFilter] = useState('ALL');
  const [newsState, setNewsState] = useState({ status: 'UNAVAILABLE', hasData: false, articles: [] });
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState(null);
  const [error, setError] = useState(null);

  const loadNews = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getNewsFeedApi({
        ...(symbol.trim() ? { symbol: symbol.trim().toUpperCase() } : {}),
        ...(sentimentFilter !== 'ALL' ? { sentiment: sentimentFilter } : {}),
        limit: 40,
      });
      setNewsState(res?.data || { status: 'UNAVAILABLE', hasData: false, articles: [] });
    } catch (err) {
      setError(err?.message || 'Failed to load financial news feed.');
    } finally {
      setLoading(false);
    }
  }, [symbol, sentimentFilter]);

  useEffect(() => {
    loadNews();
  }, [loadNews]);

  const handleSyncFeeds = async () => {
    setSyncing(true);
    setSyncNote(null);
    try {
      const res = await syncNewsFeedsApi(false);
      const data = res?.data || {};
      setSyncNote(data.message || `Feed sync status: ${data.status} (inserted ${data.insertedCount ?? 0})`);
      await loadNews();
    } catch (err) {
      setError(err?.message || 'Failed to sync RSS news feeds.');
    } finally {
      setSyncing(false);
    }
  };

  const articles = Array.isArray(newsState.articles) ? newsState.articles : [];

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-purple-500/10 border border-purple-500/30 text-purple-400">
            <Newspaper className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight">
              Financial News & Sentiment Feed
            </h1>
            <p className="text-sm text-fintech-muted">
              Deduplicated Indian equity headlines enriched with verified NLP sentiment polarity scores.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isAdmin && (
            <Button variant="primary" size="sm" onClick={handleSyncFeeds} disabled={syncing}>
              <RefreshCw className={`w-4 h-4 mr-1.5 ${syncing ? 'animate-spin' : ''}`} />
              Sync RSS Feeds
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={loadNews} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {syncNote && (
        <div className="p-3.5 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-300 text-xs font-mono">
          {syncNote}
        </div>
      )}

      {/* Filter Controls */}
      <Card className="p-4 bg-fintech-card border border-fintech-border flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-900 border border-fintech-border w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400" />
          <input
            type="text"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            placeholder="Filter by ticker (e.g. RELIANCE)..."
            className="w-full bg-transparent text-sm text-white font-mono placeholder-slate-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {SENTIMENT_FILTERS.map((label) => (
            <button
              key={label}
              type="button"
              onClick={() => setSentimentFilter(label)}
              className={`px-3 py-1 rounded-lg text-xs font-mono border transition-colors ${
                sentimentFilter === label
                  ? 'bg-purple-600/20 border-purple-500/50 text-purple-300 font-semibold'
                  : 'bg-slate-900/60 border-fintech-border text-slate-400 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </Card>

      {error && (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Card key={i} className="p-5 h-24 bg-fintech-card border border-fintech-border animate-pulse" />
          ))}
        </div>
      ) : articles.length === 0 ? (
        <Card className="p-8 bg-fintech-card border border-fintech-border text-center space-y-2">
          <Badge variant="neutral" size="sm" mono>
            {newsState.status || 'UNAVAILABLE'}
          </Badge>
          <h2 className="text-base font-semibold text-white">No Verified Financial News Articles</h2>
          <p className="text-sm text-fintech-muted max-w-md mx-auto">
            {newsState.message ||
              'No verified external news articles have been ingested yet. StockSense AI never generates synthetic headlines.'}
          </p>
        </Card>
      ) : (
        <div className="space-y-3">
          {articles.map((article) => (
            <Card key={article.id} className="p-5 bg-fintech-card border border-fintech-border space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    {article.symbol && (
                      <Link
                        to={`/stocks/${article.symbol}`}
                        className="px-2 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 text-xs font-mono font-bold text-blue-300 inline-flex items-center gap-0.5 hover:bg-blue-500/25"
                      >
                        {article.symbol}
                        <ArrowUpRight className="w-3 h-3" />
                      </Link>
                    )}
                    <span className="text-xs font-mono text-slate-400">
                      {article.source} • {new Date(article.publishedAt).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <h2 className="text-base font-semibold text-white leading-snug">{article.title}</h2>
                </div>

                {article.sentimentLabel && (
                  <Badge variant={getSentimentBadgeVariant(article.sentimentLabel)} size="sm" mono>
                    {article.sentimentLabel}
                    {article.sentimentPolarity !== null && article.sentimentPolarity !== undefined
                      ? ` (${article.sentimentPolarity >= 0 ? '+' : ''}${Number(article.sentimentPolarity).toFixed(2)})`
                      : ''}
                  </Badge>
                )}
              </div>

              {article.summary && (
                <p className="text-xs text-slate-300 leading-relaxed">{article.summary}</p>
              )}

              <div className="pt-1">
                {getSafeHttpUrl(article.url) ? (
                  <a
                    href={getSafeHttpUrl(article.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-mono text-cyan-400 hover:underline"
                  >
                    Read source disclosure <ExternalLink className="w-3 h-3" />
                  </a>
                ) : (
                  <span className="text-xs font-mono text-slate-500">External URL unavailable</span>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
