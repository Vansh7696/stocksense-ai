import React from 'react';
import { User, BotMessageSquare, AlertTriangle, Clock, FileCheck2 } from 'lucide-react';
import { Badge } from '../ui';
import {
  parseMarkdownBlocks,
  tokenizeInlineSegments,
  getIntentMeta,
  formatAssistantTimestamp,
} from '../../utils/assistant';

function InlineRichText({ text, onCitationClick, allowBold = true }) {
  const segments = tokenizeInlineSegments(text);
  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'bold' && allowBold) {
          return (
            <strong key={idx} className="font-semibold text-white">
              <InlineRichText text={seg.value} onCitationClick={onCitationClick} allowBold={false} />
            </strong>
          );
        }
        if (seg.type === 'bold') {
          return (
            <strong key={idx} className="font-semibold text-white">
              {seg.value}
            </strong>
          );
        }
        if (seg.type === 'code') {
          return (
            <code
              key={idx}
              className="px-1.5 py-0.5 rounded bg-slate-800/90 text-blue-300 font-mono text-[11px] border border-slate-700/70"
            >
              {seg.value}
            </code>
          );
        }
        if (seg.type === 'citation') {
          return (
            <button
              key={idx}
              type="button"
              onClick={() => onCitationClick && onCitationClick(seg.value)}
              className="inline-flex items-center px-1.5 py-0 mx-0.5 rounded bg-blue-500/20 hover:bg-blue-500/35 text-blue-300 border border-blue-500/40 font-mono text-[10px] font-bold transition-colors align-baseline"
              title={`Inspect evidence ${seg.raw}`}
            >
              {seg.raw}
            </button>
          );
        }
        return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
      })}
    </>
  );
}

export default function AssistantMessageBubble({
  message,
  isSelectedForEvidence = false,
  onSelectEvidencePanel,
  onCitationClick,
}) {
  if (!message) return null;
  const isUser = message.role === 'USER';
  const citations = Array.isArray(message.citations) ? message.citations : [];
  const unavailableSources = message.contextSummary?.unavailableSources || [];
  const intentMeta = getIntentMeta(message.intent);

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-2xl rounded-2xl rounded-tr-sm bg-blue-600/20 border border-blue-500/35 px-4 py-3 text-sm text-slate-100 shadow-sm">
          <div className="flex items-center justify-end gap-2 mb-1 text-[10px] font-mono text-blue-300">
            {message.symbol && (
              <Badge variant="info" size="xs">
                {message.symbol}
              </Badge>
            )}
            <span>{formatAssistantTimestamp(message.createdAt)}</span>
            <User className="w-3.5 h-3.5" />
          </div>
          <p className="whitespace-pre-wrap leading-relaxed">{message.content}</p>
        </div>
      </div>
    );
  }

  const blocks = parseMarkdownBlocks(message.content);

  return (
    <div className="flex justify-start">
      <div
        className={`w-full max-w-3xl rounded-2xl rounded-tl-sm bg-fintech-surface border px-4 py-3.5 text-sm text-slate-200 shadow-md transition-colors ${
          isSelectedForEvidence ? 'border-blue-500/50' : 'border-fintech-border'
        }`}
      >
        {/* Top Metadata Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-fintech-border/60">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-xs font-mono font-bold text-blue-400">
              <BotMessageSquare className="w-3.5 h-3.5" />
              StockSense AI
            </span>
            {message.symbol && (
              <Badge variant="info" size="xs">
                {message.symbol}
              </Badge>
            )}
            {message.intent && (
              <Badge variant={intentMeta.variant} size="xs">
                {intentMeta.label}
              </Badge>
            )}
            {message.status === 'DEGRADED' && (
              <Badge variant="warning" size="xs">
                Partial Sources
              </Badge>
            )}
            {message.contextSummary?.fallbackUsed && (
              <Badge variant="warning" size="xs">
                Deterministic Fallback
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2 text-[10px] font-mono text-slate-500">
            {message.latencyMs != null && (
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                {message.latencyMs}ms
              </span>
            )}
            <span>{formatAssistantTimestamp(message.createdAt)}</span>
          </div>
        </div>

        {/* Rendered Grounded Markdown Content */}
        <div className="space-y-2.5 text-xs sm:text-[13px] leading-relaxed">
          {blocks.map((block, idx) => {
            if (block.type === 'heading') {
              return (
                <h4 key={idx} className="text-sm font-bold text-white tracking-tight">
                  {block.text}
                </h4>
              );
            }
            if (block.type === 'quote') {
              return (
                <div
                  key={idx}
                  className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-2"
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    <InlineRichText text={block.text} onCitationClick={onCitationClick} />
                  </span>
                </div>
              );
            }
            if (block.type === 'list') {
              return (
                <ul key={idx} className="list-disc pl-5 space-y-1 text-slate-200">
                  {block.items.map((item, j) => (
                    <li key={j}>
                      <InlineRichText text={item} onCitationClick={onCitationClick} />
                    </li>
                  ))}
                </ul>
              );
            }
            if (block.type === 'divider') {
              return <hr key={idx} className="border-fintech-border/60 my-2" />;
            }
            if (block.type === 'disclaimer') {
              return (
                <p key={idx} className="text-[11px] text-slate-400 italic leading-relaxed">
                  {block.text}
                </p>
              );
            }
            return (
              <p key={idx} className="text-slate-200">
                <InlineRichText text={block.text} onCitationClick={onCitationClick} />
              </p>
            );
          })}
        </div>

        {/* Footer Citation & Source Status Controls */}
        {(citations.length > 0 || unavailableSources.length > 0) && (
          <div className="mt-3 pt-2.5 border-t border-fintech-border/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {citations.length > 0 && (
                <button
                  type="button"
                  onClick={() => onSelectEvidencePanel && onSelectEvidencePanel(message.id)}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-blue-500/10 hover:bg-blue-500/20 text-blue-300 border border-blue-500/30 text-[11px] font-mono transition-colors"
                >
                  <FileCheck2 className="w-3.5 h-3.5" />
                  <span>
                    {citations.length} Grounded {citations.length === 1 ? 'Citation' : 'Citations'}
                  </span>
                </button>
              )}
              {unavailableSources.map((src, i) => (
                <span
                  key={i}
                  title={src.reason}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800/80 border border-slate-700 text-[10px] font-mono text-slate-400"
                >
                  {src.source}: Unavailable
                </span>
              ))}
            </div>

            {message.modelMode && (
              <span className="text-[10px] font-mono text-slate-500">
                Mode: {message.modelMode}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
