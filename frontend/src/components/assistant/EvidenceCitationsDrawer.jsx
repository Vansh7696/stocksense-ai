import React from 'react';
import { Link } from 'react-router-dom';
import {
  FileCheck2,
  ExternalLink,
  AlertCircle,
  X,
  Database,
  ChevronRight,
} from 'lucide-react';
import { Badge } from '../ui';
import {
  getCitationSourceMeta,
  formatAssistantTimestamp,
  getSafeCitationUrl,
} from '../../utils/assistant';

export default function EvidenceCitationsDrawer({
  message = null,
  highlightedCitationId = null,
  isOpen = true,
  onClose = null,
}) {
  if (!isOpen) return null;

  const citations = Array.isArray(message?.citations) ? message.citations : [];
  const unavailableSources = message?.contextSummary?.unavailableSources || [];
  const staleWarnings = message?.contextSummary?.staleWarnings || [];

  return (
    <>
      <div className="lg:hidden fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-xs" onClick={onClose} />
      <aside
        aria-label="Grounded evidence and citations"
        className="fixed inset-y-0 right-0 z-50 lg:static lg:z-auto w-80 xl:w-96 max-w-full shrink-0 bg-white border-l border-slate-200 flex flex-col h-full overflow-hidden"
      >
      <div className="p-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-mono font-bold text-slate-900 uppercase tracking-wider">
          <FileCheck2 className="w-4 h-4 text-emerald-600" />
          <span>Evidence & Sources</span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close evidence panel"
            className="p-1 text-slate-400 hover:text-slate-700 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {!message ? (
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500 font-mono text-center">
            Ask a research question to inspect verified market data, indicator snapshots, ML probabilities, fundamentals, and news citations.
          </div>
        ) : (
          <>
            {message.symbol && (
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-mono">
                  <Database className="w-3.5 h-3.5 text-blue-600" />
                  <span className="text-slate-500">Context:</span>
                  <strong className="text-slate-900">{message.symbol}</strong>
                </div>
                <Link
                  to={`/stocks/${encodeURIComponent(message.stockId || message.symbol)}`}
                  className="inline-flex items-center gap-1 text-[11px] font-mono text-blue-600 hover:text-blue-700"
                >
                  <span>Stock Profile</span>
                  <ChevronRight className="w-3 h-3" />
                </Link>
              </div>
            )}

            {staleWarnings.length > 0 && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800 space-y-1">
                {staleWarnings.map((w, idx) => (
                  <p key={idx}>{w}</p>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-semibold">
                Verified Citations ({citations.length})
              </div>

              {citations.length === 0 ? (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500">
                  No citations attached to this response.
                </div>
              ) : (
                citations.map((c, idx) => {
                  const meta = getCitationSourceMeta(c.sourceType);
                  const isHighlighted = highlightedCitationId && highlightedCitationId === c.citationId;
                  return (
                    <div
                      key={`${c.citationId || idx}-${c.sourceId || idx}`}
                      className={`p-3 rounded-xl border transition-colors space-y-1.5 ${
                        isHighlighted
                          ? 'bg-blue-50 border-blue-300 shadow-xs'
                          : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-mono text-[10px] font-bold">
                            [{c.citationId}]
                          </span>
                          <Badge variant={meta.variant} size="xs">
                            {meta.label}
                          </Badge>
                        </div>
                        {c.timestamp && (
                          <span className="text-[10px] font-mono text-slate-500">
                            {formatAssistantTimestamp(c.timestamp)}
                          </span>
                        )}
                      </div>

                      <div className="text-xs font-semibold text-slate-900 leading-snug">
                        {c.title}
                      </div>

                      {c.excerpt && (
                        <p className="text-[11px] text-slate-600 leading-relaxed line-clamp-3">
                          {c.excerpt}
                        </p>
                      )}

                      <div className="flex items-center justify-between gap-2 pt-1 text-[10px] font-mono text-slate-500">
                        <span>{c.sourceName || c.symbol || 'Verified Store'}</span>
                        {getSafeCitationUrl(c.url) && (
                          <a
                            href={getSafeCitationUrl(c.url)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700"
                          >
                            <span>Source</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {unavailableSources.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-slate-200">
                <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-semibold flex items-center gap-1">
                  <AlertCircle className="w-3 h-3 text-amber-600" />
                  <span>Unavailable Domains ({unavailableSources.length})</span>
                </div>
                {unavailableSources.map((u, idx) => (
                  <div
                    key={idx}
                    className="p-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-mono text-slate-600"
                  >
                    <span className="text-slate-800 font-semibold">{u.source}:</span> {u.reason}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
    </>
  );
}
