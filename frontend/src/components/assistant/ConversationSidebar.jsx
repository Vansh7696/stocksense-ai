import React, { useState } from 'react';
import {
  Plus,
  Search,
  MessageSquare,
  Trash2,
  Pencil,
  Check,
  X,
  BotMessageSquare,
} from 'lucide-react';
import { Button, Badge } from '../ui';
import { formatAssistantTimestamp } from '../../utils/assistant';

export default function ConversationSidebar({
  conversations = [],
  activeConversationId = null,
  searchQuery = '',
  onSearchChange,
  onSelectConversation,
  onNewConversation,
  onRenameConversation,
  onDeleteConversation,
  loading = false,
  creating = false,
  isOpenMobile = false,
  onCloseMobile = null,
}) {
  const [editingId, setEditingId] = useState(null);
  const [draftTitle, setDraftTitle] = useState('');

  const startRename = (e, conv) => {
    e.stopPropagation();
    setEditingId(conv.id);
    setDraftTitle(conv.title || '');
  };

  const commitRename = async (e, convId) => {
    e.stopPropagation();
    const cleaned = draftTitle.trim();
    if (cleaned) {
      await onRenameConversation(convId, cleaned);
    }
    setEditingId(null);
  };

  const cancelRename = (e) => {
    e.stopPropagation();
    setEditingId(null);
  };

  const body = (
    <div className="flex flex-col h-full bg-fintech-card border-r border-fintech-border w-72 shrink-0">
      <div className="p-3.5 border-b border-fintech-border space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-mono font-bold text-white uppercase tracking-wider">
            <BotMessageSquare className="w-4 h-4 text-blue-400" />
            <span>Research Threads</span>
          </div>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close threads drawer"
              className="lg:hidden p-1 text-slate-400 hover:text-white rounded"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={onNewConversation}
          disabled={creating}
          className="w-full justify-center gap-1.5 font-mono text-xs"
          data-testid="new-chat-btn"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{creating ? 'Creating...' : 'New Research Chat'}</span>
        </Button>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter threads or ticker..."
            aria-label="Search conversations"
            className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-fintech-surface border border-fintech-border text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500/60"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {loading && conversations.length === 0 ? (
          <div className="p-3 text-xs text-slate-400 font-mono">Loading threads...</div>
        ) : conversations.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-500 font-mono">
            No conversations yet. Start a research thread above.
          </div>
        ) : (
          conversations.map((conv) => {
            const isActive = conv.id === activeConversationId;
            const isEditing = editingId === conv.id;
            return (
              <div
                key={conv.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  onSelectConversation(conv.id);
                  if (onCloseMobile) onCloseMobile();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectConversation(conv.id);
                  }
                }}
                className={`group rounded-lg px-2.5 py-2 cursor-pointer border transition-colors ${
                  isActive
                    ? 'bg-blue-600/15 border-blue-500/35 text-white'
                    : 'bg-transparent border-transparent text-slate-300 hover:bg-fintech-surface/70'
                }`}
              >
                {isEditing ? (
                  <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename(e, conv.id);
                        if (e.key === 'Escape') cancelRename(e);
                      }}
                      aria-label="Edit thread title"
                      autoFocus
                      className="flex-1 min-w-0 px-1.5 py-0.5 text-xs bg-fintech-dark border border-blue-500/50 rounded text-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={(e) => commitRename(e, conv.id)}
                      aria-label="Save title"
                      className="p-1 text-emerald-400 hover:text-emerald-300"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={cancelRename}
                      aria-label="Cancel rename"
                      className="p-1 text-slate-400 hover:text-slate-200"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        <MessageSquare className="w-3.5 h-3.5 text-slate-500 mt-0.5 shrink-0" />
                        <span className="text-xs font-medium truncate leading-snug" title={conv.title}>
                          {conv.title}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                        <button
                          type="button"
                          onClick={(e) => startRename(e, conv)}
                          aria-label={`Rename ${conv.title}`}
                          className="p-1 text-slate-400 hover:text-blue-400 rounded"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteConversation(conv.id);
                          }}
                          aria-label={`Delete ${conv.title}`}
                          className="p-1 text-slate-400 hover:text-rose-400 rounded"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-1.5 flex items-center justify-between gap-2 pl-5">
                      {conv.activeSymbol ? (
                        <Badge variant="info" size="xs">
                          {conv.activeSymbol}
                        </Badge>
                      ) : (
                        <span className="text-[10px] font-mono text-slate-500">Multi-market</span>
                      )}
                      <span className="text-[10px] font-mono text-slate-500">
                        {formatAssistantTimestamp(conv.lastMessageAt || conv.updatedAt)}
                      </span>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <div className="hidden lg:flex h-full">{body}</div>

      {/* Mobile drawer */}
      {isOpenMobile && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="fixed inset-0 bg-black/60" onClick={onCloseMobile} />
          <div className="relative z-10 h-full">{body}</div>
        </div>
      )}
    </>
  );
}
