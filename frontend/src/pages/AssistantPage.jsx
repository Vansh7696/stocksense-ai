import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import {
  Send,
  Sparkles,
  PanelLeftOpen,
  PanelRightOpen,
  Search,
  X,
  Building2,
  AlertCircle,
  RefreshCw,
  LogIn,
  BotMessageSquare,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  createAssistantConversationApi,
  listAssistantConversationsApi,
  getAssistantConversationByIdApi,
  updateAssistantConversationApi,
  deleteAssistantConversationApi,
  sendAssistantMessageApi,
  getStocks,
} from '../services/api';
import { Button, Badge, Skeleton } from '../components/ui';
import {
  ConversationSidebar,
  AssistantMessageBubble,
  EvidenceCitationsDrawer,
} from '../components/assistant';
import {
  resolveAssistantUrlContext,
  buildSuggestedPrompts,
} from '../utils/assistant';

export default function AssistantPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const deepLink = useMemo(() => resolveAssistantUrlContext(searchParams), [searchParams]);

  // Thread list & active conversation state
  const [conversations, setConversations] = useState([]);
  const [activeConversation, setActiveConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');

  // Composer & UI state
  const [composerText, setComposerText] = useState('');
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [creatingChat, setCreatingChat] = useState(false);
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState(null);
  const [authExpired, setAuthExpired] = useState(false);

  // Panels & Evidence Inspector (closed by default on mobile < 1024px so chat fills full viewport)
  const [mobileThreadsOpen, setMobileThreadsOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(
    () => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true)
  );
  const [selectedMessageId, setSelectedMessageId] = useState(null);
  const [highlightedCitationId, setHighlightedCitationId] = useState(null);

  // Inline Stock Switcher state
  const [stockPickerOpen, setStockPickerOpen] = useState(false);
  const [stockSearch, setStockSearch] = useState('');
  const [stockOptions, setStockOptions] = useState([]);
  const [loadingStocks, setLoadingStocks] = useState(false);

  const messagesEndRef = useRef(null);
  const processedDeepLinkRef = useRef('');
  const activeConvIdRef = useRef(null);
  const searchMountedRef = useRef(false);
  const lastUserIdRef = useRef(user?.id || null);

  useEffect(() => {
    activeConvIdRef.current = activeConversation?.id || null;
  }, [activeConversation?.id]);

  // Clear local conversation state cleanly when user logs out or switches accounts
  useEffect(() => {
    const currentId = user?.id || null;
    if (lastUserIdRef.current && lastUserIdRef.current !== currentId) {
      setConversations([]);
      setActiveConversation(null);
      setMessages([]);
      setComposerText('');
      setSelectedMessageId(null);
      setHighlightedCitationId(null);
      processedDeepLinkRef.current = '';
      activeConvIdRef.current = null;
    }
    lastUserIdRef.current = currentId;
  }, [user?.id]);

  const handleApiError = useCallback((err, fallbackMsg) => {
    if (err?.status === 401 || err?.code === 'UNAUTHORIZED') {
      setAuthExpired(true);
      setErrorBanner('Your session has expired. Please log in again to continue researching.');
      return;
    }
    setErrorBanner(err?.message || fallbackMsg || 'Assistant request failed.');
  }, []);

  const loadConversations = useCallback(
    async (queryText = '') => {
      setLoadingThreads(true);
      try {
        const res = await listAssistantConversationsApi(
          { ...(queryText ? { search: queryText } : {}), limit: 40 },
          {}
        );
        const list = res?.data?.conversations || [];
        setConversations(list);
        return list;
      } catch (err) {
        handleApiError(err, 'Failed to load research conversations.');
        return [];
      } finally {
        setLoadingThreads(false);
      }
    },
    [handleApiError]
  );

  const openConversation = useCallback(
    async (convId) => {
      if (!convId) return;
      setLoadingMessages(true);
      setErrorBanner(null);
      try {
        const res = await getAssistantConversationByIdApi(convId);
        const conv = res?.data?.conversation || null;
        if (conv) {
          setActiveConversation(conv);
          const msgs = conv.messages || [];
          setMessages(msgs);
          const latestAssistant = [...msgs].reverse().find((m) => m.role === 'ASSISTANT');
          setSelectedMessageId(latestAssistant?.id || null);
          setHighlightedCitationId(null);
        }
      } catch (err) {
        handleApiError(err, 'Failed to load conversation messages.');
      } finally {
        setLoadingMessages(false);
      }
    },
    [handleApiError]
  );

  const createNewConversation = useCallback(
    async ({ symbol = null, exchange = null, title = null } = {}) => {
      setCreatingChat(true);
      setErrorBanner(null);
      try {
        const res = await createAssistantConversationApi({
          ...(symbol ? { symbol } : {}),
          ...(exchange ? { exchange } : {}),
          ...(title ? { title } : {}),
        });
        const created = res?.data?.conversation;
        if (created) {
          setConversations((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
          setActiveConversation(created);
          setMessages([]);
          setSelectedMessageId(null);
          setHighlightedCitationId(null);
          return created;
        }
      } catch (err) {
        handleApiError(err, 'Unable to start new research thread.');
      } finally {
        setCreatingChat(false);
      }
      return null;
    },
    [handleApiError]
  );

  const sendMessage = useCallback(
    async (rawText, overrideConversation = null) => {
      const text = String(rawText || '').trim();
      if (!text || sending) return;

      setSending(true);
      setErrorBanner(null);
      setAuthExpired(false);

      let targetConv = overrideConversation || activeConversation;
      try {
        if (!targetConv) {
          targetConv = await createNewConversation({
            symbol: deepLink.symbol || null,
            exchange: deepLink.exchange || null,
          });
          if (!targetConv) {
            setSending(false);
            return;
          }
        }

        const optimisticUser = {
          id: `temp-user-${Date.now()}`,
          conversationId: targetConv.id,
          role: 'USER',
          content: text,
          symbol: targetConv.activeSymbol || null,
          createdAt: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, optimisticUser]);
        setComposerText('');

        const res = await sendAssistantMessageApi(targetConv.id, {
          content: text,
        });

        const { conversation: updatedConv, userMessage, assistantMessage } = res?.data || {};
        if (updatedConv) {
          setActiveConversation(updatedConv);
          setConversations((prev) => [
            updatedConv,
            ...prev.filter((c) => c.id !== updatedConv.id),
          ]);
        }

        setMessages((prev) => {
          const withoutOptimistic = prev.filter((m) => m.id !== optimisticUser.id);
          const next = [...withoutOptimistic];
          if (userMessage) next.push(userMessage);
          if (assistantMessage) next.push(assistantMessage);
          return next;
        });

        if (assistantMessage) {
          setSelectedMessageId(assistantMessage.id);
          setHighlightedCitationId(null);
        }
      } catch (err) {
        // Roll back optimistic bubble if request failed
        setMessages((prev) => prev.filter((m) => !String(m.id).startsWith('temp-user-')));
        setComposerText(text);
        handleApiError(err, 'Failed to generate grounded research response.');
      } finally {
        setSending(false);
      }
    },
    [activeConversation, createNewConversation, deepLink.exchange, deepLink.symbol, handleApiError, sending]
  );

  // Initial load & contextual deep-link handling (?symbol=...&prompt=...&autoSend=1)
  useEffect(() => {
    let active = true;
    const signature = `${deepLink.symbol}|${deepLink.exchange}|${deepLink.prompt}|${deepLink.autoSend}`;

    async function init() {
      const list = await loadConversations('');
      if (!active) return;

      if ((deepLink.symbol || deepLink.prompt) && processedDeepLinkRef.current !== signature) {
        processedDeepLinkRef.current = signature;
        const created = await createNewConversation({
          symbol: deepLink.symbol || null,
          exchange: deepLink.exchange || null,
        });
        if (!active || !created) return;
        activeConvIdRef.current = created.id;

        if (deepLink.prompt) {
          if (deepLink.autoSend) {
            await sendMessage(deepLink.prompt, created);
            setSearchParams({}, { replace: true });
          } else {
            setComposerText(deepLink.prompt);
          }
        }
        return;
      }

      if (list.length > 0 && !activeConvIdRef.current) {
        await openConversation(list[0].id);
      }
    }

    init();
    return () => {
      active = false;
    };
    // Intentionally scoped to deepLink signature on mount/navigation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLink.symbol, deepLink.exchange, deepLink.prompt, deepLink.autoSend]);

  // Search filter effect (skip initial empty mount fetch)
  useEffect(() => {
    if (!searchMountedRef.current) {
      searchMountedRef.current = true;
      return;
    }
    const timer = setTimeout(() => {
      loadConversations(searchQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, loadConversations]);

  // Scroll to bottom when messages update
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  // Inline stock search picker
  useEffect(() => {
    if (!stockPickerOpen) return;
    let cancelled = false;
    async function fetchOptions() {
      setLoadingStocks(true);
      try {
        const res = await getStocks({
          search: stockSearch.trim() || undefined,
          instrumentType: 'EQUITY',
          limit: 8,
        });
        if (!cancelled) {
          setStockOptions(res?.data?.stocks || []);
        }
      } catch {
        if (!cancelled) setStockOptions([]);
      } finally {
        if (!cancelled) setLoadingStocks(false);
      }
    }
    const timer = setTimeout(fetchOptions, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [stockPickerOpen, stockSearch]);

  const handleRenameConversation = async (convId, newTitle) => {
    try {
      const res = await updateAssistantConversationApi(convId, { title: newTitle });
      const updated = res?.data?.conversation;
      if (updated) {
        setConversations((prev) => prev.map((c) => (c.id === convId ? updated : c)));
        if (activeConversation?.id === convId) {
          setActiveConversation((prev) => ({ ...prev, title: updated.title }));
        }
      }
    } catch (err) {
      handleApiError(err, 'Failed to rename conversation.');
    }
  };

  const handleDeleteConversation = async (convId) => {
    try {
      await deleteAssistantConversationApi(convId);
      setConversations((prev) => {
        const next = prev.filter((c) => c.id !== convId);
        if (activeConversation?.id === convId) {
          setActiveConversation(next[0] || null);
          setMessages([]);
          setSelectedMessageId(null);
          if (next[0]) {
            openConversation(next[0].id);
          }
        }
        return next;
      });
    } catch (err) {
      handleApiError(err, 'Failed to delete conversation.');
    }
  };

  const handleAttachStockContext = async (stockObj) => {
    setStockPickerOpen(false);
    if (!activeConversation) {
      await createNewConversation({
        symbol: stockObj?.symbol || null,
        exchange: stockObj?.exchange?.code || stockObj?.exchange || null,
      });
      return;
    }

    try {
      const res = await updateAssistantConversationApi(activeConversation.id, {
        stockId: stockObj ? stockObj.id : null,
      });
      const updated = res?.data?.conversation;
      if (updated) {
        setActiveConversation((prev) => ({ ...prev, ...updated }));
        setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      }
    } catch (err) {
      handleApiError(err, 'Unable to update stock context.');
    }
  };

  const activeSymbol = activeConversation?.activeSymbol || deepLink.symbol || null;
  const suggestedPrompts = useMemo(() => buildSuggestedPrompts(activeSymbol), [activeSymbol]);

  const selectedEvidenceMessage = useMemo(() => {
    if (selectedMessageId) {
      const found = messages.find((m) => m.id === selectedMessageId && m.role === 'ASSISTANT');
      if (found) return found;
    }
    return [...messages].reverse().find((m) => m.role === 'ASSISTANT') || null;
  }, [messages, selectedMessageId]);

  const handleCitationClick = (cid) => {
    setEvidenceOpen(true);
    setHighlightedCitationId(cid);
  };

  return (
    <div className="h-[calc(100vh-8.5rem)] min-h-[540px] flex rounded-xl border border-fintech-border bg-fintech-dark overflow-hidden shadow-xl">
      {/* Left Conversation History Sidebar */}
      <ConversationSidebar
        conversations={conversations}
        activeConversationId={activeConversation?.id || null}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onSelectConversation={openConversation}
        onNewConversation={() => createNewConversation({})}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
        loading={loadingThreads}
        creating={creatingChat}
        isOpenMobile={mobileThreadsOpen}
        onCloseMobile={() => setMobileThreadsOpen(false)}
      />

      {/* Center Research Workspace */}
      <div className="flex-1 flex flex-col min-w-0 bg-fintech-dark">
        {/* Workspace Header */}
        <div className="px-4 py-3 border-b border-fintech-border bg-fintech-card/70 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileThreadsOpen(true)}
              aria-label="Open conversations menu"
              className="lg:hidden p-1.5 rounded-lg bg-fintech-surface border border-fintech-border text-slate-300 hover:text-white"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-base font-bold text-white truncate">
                  {activeConversation?.title || 'AI Financial Research Assistant'}
                </h1>
                <Badge variant="cyan" size="xs">
                  Grounded
                </Badge>
              </div>
              <p className="text-[11px] text-slate-400 font-mono truncate">
                Multi-turn NSE/BSE research backed by persisted OHLCV, indicators, ML, news & drift telemetry
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 relative">
            {/* Active Stock Context Carrier / Switcher */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setStockPickerOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-fintech-surface border border-fintech-border hover:border-blue-500/50 text-xs font-mono text-slate-200 transition-colors"
                data-testid="stock-context-selector"
              >
                <Building2 className="w-3.5 h-3.5 text-blue-400" />
                <span>{activeSymbol ? `Stock: ${activeSymbol}` : 'Attach Stock Context'}</span>
              </button>

              {stockPickerOpen && (
                <div className="absolute right-0 mt-1.5 w-72 rounded-xl bg-fintech-card border border-fintech-border shadow-2xl p-2.5 z-30 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono uppercase text-slate-400 font-semibold">
                      Anchor Stock Context
                    </span>
                    <button
                      type="button"
                      onClick={() => setStockPickerOpen(false)}
                      aria-label="Close stock picker"
                      className="text-slate-400 hover:text-white"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={stockSearch}
                      onChange={(e) => setStockSearch(e.target.value)}
                      placeholder="Search symbol (RELIANCE, TCS)..."
                      aria-label="Search stock symbol"
                      className="w-full pl-7 pr-2 py-1 rounded bg-fintech-surface border border-fintech-border text-xs text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div className="max-h-48 overflow-y-auto space-y-1">
                    {activeSymbol && (
                      <button
                        type="button"
                        onClick={() => handleAttachStockContext(null)}
                        className="w-full text-left px-2 py-1.5 rounded text-[11px] font-mono text-amber-300 hover:bg-amber-500/10"
                      >
                        Clear Stock Context (Market-wide)
                      </button>
                    )}
                    {loadingStocks ? (
                      <div className="text-[11px] text-slate-400 p-2 font-mono">Searching stocks...</div>
                    ) : stockOptions.length === 0 ? (
                      <div className="text-[11px] text-slate-500 p-2 font-mono">No matching active equities.</div>
                    ) : (
                      stockOptions.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => handleAttachStockContext(st)}
                          className="w-full text-left px-2 py-1.5 rounded hover:bg-fintech-surface flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-bold text-white">{st.symbol}</div>
                            <div className="text-[10px] text-slate-400 truncate">{st.companyName}</div>
                          </div>
                          <Badge variant={st.exchange?.code === 'NSE' ? 'info' : 'purple'} size="xs">
                            {st.exchange?.code || 'NSE'}
                          </Badge>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setEvidenceOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-fintech-surface border border-fintech-border hover:border-blue-500/50 text-xs font-mono text-slate-200 transition-colors"
              aria-label="Toggle evidence drawer"
            >
              <PanelRightOpen className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden sm:inline">{evidenceOpen ? 'Hide Sources' : 'Show Sources'}</span>
            </button>
          </div>
        </div>

        {/* Error / Auth Recovery Banner */}
        {errorBanner && (
          <div className="mx-4 mt-3 p-3 rounded-xl bg-rose-950/30 border border-rose-500/40 text-xs text-rose-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{errorBanner}</span>
            </div>
            <div className="flex items-center gap-2">
              {authExpired ? (
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-mono text-[11px]"
                >
                  <LogIn className="w-3 h-3" />
                  Sign In
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => setErrorBanner(null)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-mono text-[11px]"
                >
                  <RefreshCw className="w-3 h-3" />
                  Dismiss
                </button>
              )}
            </div>
          </div>
        )}

        {/* Messages Thread Area */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {loadingMessages ? (
            <div className="space-y-3 max-w-3xl">
              <Skeleton className="h-16 w-2/3 ml-auto rounded-2xl" />
              <Skeleton className="h-36 w-full rounded-2xl" />
            </div>
          ) : messages.length === 0 ? (
            <div className="max-w-2xl mx-auto py-8 text-center space-y-5">
              <div className="mx-auto w-12 h-12 rounded-2xl bg-blue-600/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
                <BotMessageSquare className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-base font-bold text-white">
                  {activeSymbol
                    ? `Research Assistant Ready for ${activeSymbol}`
                    : 'Ask StockSense AI About Any NSE/BSE Stock'}
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Every answer synthesizes verified local OHLCV candles, RSI/MACD/SMA indicators, ML horizon forecasts, contextual news sentiment, company fundamentals, and data drift status — with clickable citations.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left">
                {suggestedPrompts.map((sp, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => sendMessage(sp.prompt)}
                    disabled={sending}
                    className="p-3 rounded-xl bg-fintech-surface hover:bg-fintech-surface/80 border border-fintech-border hover:border-blue-500/40 transition-colors group"
                  >
                    <div className="flex items-center gap-1.5 text-xs font-mono font-bold text-blue-400 mb-1">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{sp.label}</span>
                    </div>
                    <p className="text-[11px] text-slate-300 line-clamp-2 leading-snug">
                      {sp.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => (
                <AssistantMessageBubble
                  key={msg.id}
                  message={msg}
                  isSelectedForEvidence={selectedEvidenceMessage?.id === msg.id}
                  onSelectEvidencePanel={(id) => {
                    setSelectedMessageId(id);
                    setEvidenceOpen(true);
                    setHighlightedCitationId(null);
                  }}
                  onCitationClick={handleCitationClick}
                />
              ))}
              {sending && (
                <div className="max-w-3xl rounded-2xl bg-fintech-surface border border-fintech-border p-4 space-y-2 animate-pulse">
                  <div className="text-xs font-mono text-blue-400">
                    Gathering verified OHLCV, technicals, ML signals & news evidence...
                  </div>
                  <Skeleton className="h-3 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              )}
              <div ref={messagesEndRef} />
            </>
          )}
        </div>

        {/* Bottom Prompt Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage(composerText);
          }}
          className="p-3 sm:p-4 border-t border-fintech-border bg-fintech-card/60 space-y-2"
        >
          {messages.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {suggestedPrompts.slice(0, 4).map((sp, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => sendMessage(sp.prompt)}
                  disabled={sending}
                  className="shrink-0 px-2.5 py-1 rounded-full bg-fintech-surface hover:bg-blue-600/15 border border-fintech-border hover:border-blue-500/40 text-[11px] font-mono text-slate-300 hover:text-blue-300 transition-colors"
                >
                  {sp.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={composerText}
              onChange={(e) => setComposerText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage(composerText);
                }
              }}
              placeholder={
                activeSymbol
                  ? `Ask a follow-up about ${activeSymbol} (price, RSI, ML forecast, news, fundamentals, drift)...`
                  : 'Ask about any NSE/BSE stock (e.g., "Analyze RELIANCE trend and recent news")...'
              }
              aria-label="Research question input"
              maxLength={2000}
              disabled={sending}
              className="flex-1 resize-none rounded-xl bg-fintech-surface border border-fintech-border focus:border-blue-500 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none"
            />
            <Button
              type="submit"
              variant="primary"
              disabled={sending || !composerText.trim()}
              className="h-11 px-4 gap-1.5 font-mono text-xs shrink-0"
              aria-label="Send research question"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">{sending ? 'Analyzing' : 'Ask AI'}</span>
            </Button>
          </div>
          <div className="flex items-center justify-between text-[10px] font-mono text-slate-500">
            <span>Enter to send • Shift+Enter for new line • Educational research only</span>
            <span>{composerText.length}/2000</span>
          </div>
        </form>
      </div>

      {/* Right Evidence & Citations Drawer */}
      <EvidenceCitationsDrawer
        message={selectedEvidenceMessage}
        highlightedCitationId={highlightedCitationId}
        isOpen={evidenceOpen}
        onClose={() => setEvidenceOpen(false)}
      />
    </div>
  );
}
