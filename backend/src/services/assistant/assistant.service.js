/**
 * StockSense AI — Phase 3 Milestone 3: AI Research Assistant Service
 *
 * Manages persisted user-scoped research conversations & messages, grounded orchestration,
 * citation verification, P2021/P2022 schema migration safety, and assistant observability telemetry.
 */

import prisma from '../../config/prisma.js';
import { AppError } from '../../middleware/errorHandler.js';
import { isMissingSchemaError } from '../monitoring/prismaSchemaGuard.js';
import {
  createLlmAdapter,
  sanitizeUntrustedPromptText,
  validateEvidenceGrounding,
} from '../retrieval/llmAdapter.js';
import {
  classifyResearchIntent,
  resolveConversationStockContext,
} from './intentParser.service.js';
import { assembleResearchContext } from './contextAssembler.service.js';

export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_TITLE_LENGTH = 160;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assistantTelemetry = {
  totalRequests: 0,
  completedRequests: 0,
  degradedRequests: 0,
  failedRequests: 0,
  deterministicResponses: 0,
  llmProviderResponses: 0,
  llmFallbackCount: 0,
  injectionAttemptsDetected: 0,
  lastRequestAt: null,
  lastError: null,
  latenciesMs: [],
};

function recordLatency(ms) {
  if (!Number.isFinite(ms)) return;
  assistantTelemetry.latenciesMs.push(ms);
  if (assistantTelemetry.latenciesMs.length > 200) {
    assistantTelemetry.latenciesMs.shift();
  }
}

export function resetAssistantTelemetry() {
  assistantTelemetry.totalRequests = 0;
  assistantTelemetry.completedRequests = 0;
  assistantTelemetry.degradedRequests = 0;
  assistantTelemetry.failedRequests = 0;
  assistantTelemetry.deterministicResponses = 0;
  assistantTelemetry.llmProviderResponses = 0;
  assistantTelemetry.llmFallbackCount = 0;
  assistantTelemetry.injectionAttemptsDetected = 0;
  assistantTelemetry.lastRequestAt = null;
  assistantTelemetry.lastError = null;
  assistantTelemetry.latenciesMs = [];
}

function estimateTokens(text = '') {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 4));
}

function sanitizeConversationTitle(rawTitle, fallbackSymbol = null) {
  const cleaned = String(rawTitle || '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return fallbackSymbol ? `${fallbackSymbol} Research Thread` : 'New Research Chat';
  }
  return cleaned.slice(0, MAX_TITLE_LENGTH);
}

function deriveAutoTitle(question, stock) {
  const shortQ = String(question || '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = shortQ.length > 64 ? `${shortQ.slice(0, 61)}...` : shortQ;
  if (stock?.symbol && !base.toUpperCase().includes(stock.symbol)) {
    return `${stock.symbol}: ${base}`.slice(0, MAX_TITLE_LENGTH);
  }
  return (base || 'New Research Chat').slice(0, MAX_TITLE_LENGTH);
}

function formatMessage(msg) {
  if (!msg) return null;
  return {
    id: msg.id,
    conversationId: msg.conversationId,
    role: msg.role,
    content: msg.content,
    intent: msg.intent || null,
    stockId: msg.stockId || null,
    symbol: msg.symbol || null,
    status: msg.status || 'COMPLETED',
    citations: Array.isArray(msg.citations) ? msg.citations : [],
    contextSummary: msg.contextSummary || null,
    modelMode: msg.modelMode || null,
    latencyMs: msg.latencyMs ?? null,
    tokenEstimate: msg.tokenEstimate ?? null,
    createdAt: msg.createdAt instanceof Date ? msg.createdAt.toISOString() : msg.createdAt,
  };
}

function formatConversation(conv, includeMessages = false) {
  if (!conv) return null;
  return {
    id: conv.id,
    userId: conv.userId,
    title: conv.title,
    activeStockId: conv.activeStockId || null,
    activeSymbol: conv.activeSymbol || conv.activeStock?.symbol || null,
    activeStock: conv.activeStock
      ? {
          id: conv.activeStock.id,
          symbol: conv.activeStock.symbol,
          companyName: conv.activeStock.companyName,
          exchange: conv.activeStock.exchange?.code || null,
        }
      : null,
    metadata: conv.metadata || null,
    messageCount: conv._count?.messages ?? (Array.isArray(conv.messages) ? conv.messages.length : undefined),
    lastMessageAt: conv.lastMessageAt instanceof Date ? conv.lastMessageAt.toISOString() : conv.lastMessageAt,
    createdAt: conv.createdAt instanceof Date ? conv.createdAt.toISOString() : conv.createdAt,
    updatedAt: conv.updatedAt instanceof Date ? conv.updatedAt.toISOString() : conv.updatedAt,
    ...(includeMessages ? { messages: (conv.messages || []).map(formatMessage) } : {}),
  };
}

function handleAssistantPrismaError(err) {
  if (isMissingSchemaError(err)) {
    throw new AppError(
      'Assistant conversation storage is pending database migration (20261203100001_phase3_milestone3_ai_assistant).',
      503,
      'SCHEMA_MIGRATION_PENDING'
    );
  }
  throw err;
}

/**
 * Create a new persistent research conversation scoped to the authenticated user.
 */
export async function createConversation({
  userId,
  title = null,
  stockIdentifier = null,
  exchange = null,
  metadata = null,
  prismaClient = prisma,
}) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');

  let activeStock = null;
  if (stockIdentifier) {
    const resolved = await resolveConversationStockContext({
      explicitStockIdentifier: stockIdentifier,
      explicitExchange: exchange,
      prismaClient,
    });
    activeStock = resolved.stock;
  }

  const normalizedTitle = sanitizeConversationTitle(title, activeStock?.symbol);

  try {
    const created = await prismaClient.assistantConversation.create({
      data: {
        userId,
        title: normalizedTitle,
        activeStockId: activeStock?.id || null,
        activeSymbol: activeStock?.symbol || null,
        metadata: metadata && typeof metadata === 'object' ? metadata : undefined,
      },
      include: {
        activeStock: { include: { exchange: { select: { code: true } } } },
        _count: { select: { messages: true } },
      },
    });
    return formatConversation(created);
  } catch (err) {
    handleAssistantPrismaError(err);
  }
}

/**
 * List conversations owned strictly by `userId` with optional search & pagination.
 */
export async function listConversations({
  userId,
  search = '',
  limit = 25,
  offset = 0,
  prismaClient = prisma,
}) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 100);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const searchTrimmed = String(search || '').trim();

  const where = {
    userId,
    ...(searchTrimmed
      ? {
          OR: [
            { title: { contains: searchTrimmed, mode: 'insensitive' } },
            { activeSymbol: { contains: searchTrimmed, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  try {
    const [rows, total] = await Promise.all([
      prismaClient.assistantConversation.findMany({
        where,
        orderBy: [{ lastMessageAt: 'desc' }, { createdAt: 'desc' }],
        take: safeLimit,
        skip: safeOffset,
        include: {
          activeStock: { include: { exchange: { select: { code: true } } } },
          _count: { select: { messages: true } },
        },
      }),
      prismaClient.assistantConversation.count({ where }),
    ]);

    return {
      conversations: rows.map((r) => formatConversation(r)),
      pagination: {
        total,
        limit: safeLimit,
        offset: safeOffset,
        hasMore: safeOffset + rows.length < total,
      },
    };
  } catch (err) {
    handleAssistantPrismaError(err);
  }
}

/**
 * Fetch a single conversation + chronological message thread enforcing user ownership.
 */
export async function getConversationById({
  userId,
  conversationId,
  messageLimit = 100,
  prismaClient = prisma,
}) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  if (!conversationId || !UUID_REGEX.test(conversationId)) {
    throw new AppError('Valid conversation UUID is required.', 400, 'INVALID_CONVERSATION_ID');
  }

  const safeMsgLimit = Math.min(Math.max(parseInt(messageLimit, 10) || 100, 1), 300);

  try {
    const conv = await prismaClient.assistantConversation.findFirst({
      where: { id: conversationId, userId },
      include: {
        activeStock: { include: { exchange: { select: { code: true } } } },
        messages: {
          orderBy: { createdAt: 'asc' },
          take: safeMsgLimit,
        },
      },
    });

    if (!conv) {
      throw new AppError('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }

    return formatConversation(conv, true);
  } catch (err) {
    if (err instanceof AppError) throw err;
    handleAssistantPrismaError(err);
  }
}

/**
 * Rename conversation or switch its active stock context cleanly.
 */
export async function updateConversation({
  userId,
  conversationId,
  title = undefined,
  stockIdentifier = undefined,
  exchange = undefined,
  prismaClient = prisma,
}) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  if (!conversationId || !UUID_REGEX.test(conversationId)) {
    throw new AppError('Valid conversation UUID is required.', 400, 'INVALID_CONVERSATION_ID');
  }

  try {
    const existing = await prismaClient.assistantConversation.findFirst({
      where: { id: conversationId, userId },
    });
    if (!existing) {
      throw new AppError('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }

    const updateData = {};
    if (title !== undefined) {
      if (typeof title !== 'string' || title.trim().length === 0) {
        throw new AppError('Conversation title cannot be empty.', 400, 'INVALID_TITLE');
      }
      const cleaned = sanitizeConversationTitle(title);
      updateData.title = cleaned;
    }

    if (stockIdentifier !== undefined) {
      if (stockIdentifier === null || stockIdentifier === '') {
        updateData.activeStockId = null;
        updateData.activeSymbol = null;
      } else {
        const resolved = await resolveConversationStockContext({
          explicitStockIdentifier: stockIdentifier,
          explicitExchange: exchange,
          prismaClient,
        });
        updateData.activeStockId = resolved.stock.id;
        updateData.activeSymbol = resolved.stock.symbol;
      }
    }

    const updated = await prismaClient.assistantConversation.update({
      where: { id: existing.id },
      data: updateData,
      include: {
        activeStock: { include: { exchange: { select: { code: true } } } },
        _count: { select: { messages: true } },
      },
    });

    return formatConversation(updated);
  } catch (err) {
    if (err instanceof AppError) throw err;
    handleAssistantPrismaError(err);
  }
}

/**
 * Delete an owned conversation and its cascading messages.
 */
export async function deleteConversation({
  userId,
  conversationId,
  prismaClient = prisma,
}) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  if (!conversationId || !UUID_REGEX.test(conversationId)) {
    throw new AppError('Valid conversation UUID is required.', 400, 'INVALID_CONVERSATION_ID');
  }

  try {
    const existing = await prismaClient.assistantConversation.findFirst({
      where: { id: conversationId, userId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppError('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }

    await prismaClient.assistantConversation.delete({
      where: { id: existing.id },
    });

    return { deleted: true, conversationId: existing.id };
  } catch (err) {
    if (err instanceof AppError) throw err;
    handleAssistantPrismaError(err);
  }
}

/**
 * Send a user research query in a conversation, assemble grounded stock context,
 * invoke LLM / deterministic synthesis with injection guardrails, persist messages,
 * and return the complete turn with citations & telemetry metadata.
 */
export async function sendConversationMessage({
  userId,
  conversationId,
  content,
  stockIdentifier = null,
  exchange = null,
  correlationId = null,
  prismaClient = prisma,
  mlClient = undefined,
  llmAdapterOverride = null,
}) {
  const startMs = Date.now();
  assistantTelemetry.totalRequests += 1;
  assistantTelemetry.lastRequestAt = new Date().toISOString();

  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  if (!conversationId || !UUID_REGEX.test(conversationId)) {
    assistantTelemetry.failedRequests += 1;
    throw new AppError('Valid conversation UUID is required.', 400, 'INVALID_CONVERSATION_ID');
  }

  if (typeof content !== 'string' || content.trim().length === 0) {
    assistantTelemetry.failedRequests += 1;
    throw new AppError('Message content must be a non-empty string.', 400, 'EMPTY_MESSAGE');
  }
  const rawMessage = content.trim();
  if (rawMessage.length > MAX_MESSAGE_LENGTH) {
    assistantTelemetry.failedRequests += 1;
    throw new AppError(
      `Message exceeds maximum allowed length of ${MAX_MESSAGE_LENGTH} characters.`,
      400,
      'MESSAGE_TOO_LONG'
    );
  }

  try {
    const conversation = await prismaClient.assistantConversation.findFirst({
      where: { id: conversationId, userId },
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 8,
        },
      },
    });
    if (!conversation) {
      assistantTelemetry.failedRequests += 1;
      throw new AppError('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }

    // 1. Prompt-injection scan on user input
    const sanitization = sanitizeUntrustedPromptText(rawMessage, MAX_MESSAGE_LENGTH);
    if (sanitization.injectionDetected) {
      assistantTelemetry.injectionAttemptsDetected += 1;
    }

    // 2. Entity & Follow-up Resolution
    const stockResolution = await resolveConversationStockContext({
      message: rawMessage,
      explicitStockIdentifier: stockIdentifier,
      explicitExchange: exchange,
      conversation,
      prismaClient,
    });
    const resolvedStock = stockResolution.stock;

    // 3. Intent & Domain Classification
    const classification = classifyResearchIntent(rawMessage, {
      hasStockContext: Boolean(resolvedStock),
    });

    // 4. Persist USER message
    const userMessage = await prismaClient.assistantMessage.create({
      data: {
        conversationId: conversation.id,
        role: 'USER',
        content: rawMessage,
        intent: classification.intent,
        stockId: resolvedStock?.id || null,
        symbol: resolvedStock?.symbol || null,
        status: 'COMPLETED',
        tokenEstimate: estimateTokens(rawMessage),
      },
    });

    // 5. Assemble Grounded Context Bundle
    const contextBundle = await assembleResearchContext({
      question: sanitization.sanitized,
      intent: classification.intent,
      domains: classification.domains,
      stock: resolvedStock,
      prismaClient,
      ...(mlClient ? { mlClient } : {}),
      correlationId,
    });

    // 6. Generate Grounded Answer (with LLM fallback safety)
    const adapter = llmAdapterOverride || createLlmAdapter();
    const recentHistory = [...(conversation.messages || [])].reverse();

    const generation = await adapter.generateGroundedAnswer({
      question: rawMessage,
      intent: classification.intent,
      stock: contextBundle.stock,
      contextBundle,
      conversationHistory: recentHistory,
      correlationId,
    });

    if (generation.fallbackUsed) {
      assistantTelemetry.llmFallbackCount += 1;
    }
    if (generation.mode === 'DETERMINISTIC_GROUNDED') {
      assistantTelemetry.deterministicResponses += 1;
    } else {
      assistantTelemetry.llmProviderResponses += 1;
    }

    // Double-verify grounding before returning
    const groundingAudit = validateEvidenceGrounding(
      generation.citedIds || [],
      contextBundle.citations || []
    );

    const status =
      generation.fallbackUsed || contextBundle.unavailableSources.length > 0
        ? (contextBundle.availableSources.length > 0 ? 'COMPLETED' : 'DEGRADED')
        : 'COMPLETED';

    if (status === 'DEGRADED') {
      assistantTelemetry.degradedRequests += 1;
    } else {
      assistantTelemetry.completedRequests += 1;
    }

    const latencyMs = Math.max(1, Date.now() - startMs);
    recordLatency(latencyMs);

    const citedIdSet = new Set(generation.citedIds || []);
    const citationsUsed = (contextBundle.citations || []).map((c) => ({
      ...c,
      citedInText: citedIdSet.has(c.citationId),
    }));

    const contextSummary = {
      intent: classification.intent,
      resolutionSource: stockResolution.resolutionSource,
      inheritedFromConversation: stockResolution.inheritedFromConversation,
      ambiguousCandidates: stockResolution.ambiguousCandidates,
      availableSources: contextBundle.availableSources,
      unavailableSources: contextBundle.unavailableSources,
      staleWarnings: contextBundle.staleWarnings,
      groundingAudit,
      fallbackUsed: Boolean(generation.fallbackUsed),
      fallbackReason: generation.fallbackReason || null,
      injectionDetected: sanitization.injectionDetected,
      correlationId,
    };

    // 7. Persist ASSISTANT response & update conversation metadata
    const shouldAutoTitle =
      conversation.title === 'New Research Chat' ||
      (/ Research Thread$/i.test(conversation.title) && conversation.messages.length === 0);

    const [assistantMessage, updatedConversation] = await Promise.all([
      prismaClient.assistantMessage.create({
        data: {
          conversationId: conversation.id,
          role: 'ASSISTANT',
          content: generation.content,
          intent: classification.intent,
          stockId: resolvedStock?.id || null,
          symbol: resolvedStock?.symbol || null,
          status,
          citations: citationsUsed,
          contextSummary,
          modelMode: generation.mode,
          latencyMs,
          tokenEstimate: estimateTokens(generation.content),
        },
      }),
      prismaClient.assistantConversation.update({
        where: { id: conversation.id },
        data: {
          ...(resolvedStock
            ? { activeStockId: resolvedStock.id, activeSymbol: resolvedStock.symbol }
            : {}),
          ...(shouldAutoTitle ? { title: deriveAutoTitle(rawMessage, resolvedStock) } : {}),
          lastMessageAt: new Date(),
        },
        include: {
          activeStock: { include: { exchange: { select: { code: true } } } },
          _count: { select: { messages: true } },
        },
      }),
    ]);

    return {
      conversation: formatConversation(updatedConversation),
      userMessage: formatMessage(userMessage),
      assistantMessage: formatMessage(assistantMessage),
    };
  } catch (err) {
    assistantTelemetry.lastError = err?.message || 'UNKNOWN_ASSISTANT_ERROR';
    if (err instanceof AppError) throw err;
    assistantTelemetry.failedRequests += 1;
    handleAssistantPrismaError(err);
  }
}

/**
 * Returns P2021/P2022-safe telemetry & LLM readiness snapshot for `/api/monitoring/assistant`.
 */
export async function getAssistantTelemetrySnapshot(prismaClient = prisma) {
  const latencies = assistantTelemetry.latenciesMs;
  const avgLatencyMs = latencies.length > 0
    ? Math.round(latencies.reduce((acc, v) => acc + v, 0) / latencies.length)
    : 0;
  const sorted = [...latencies].sort((a, b) => a - b);
  const p95LatencyMs = sorted.length > 0
    ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
    : 0;

  let persisted = { conversationsCount: 0, messagesCount: 0, pendingMigration: false };
  try {
    const [conversationsCount, messagesCount] = await Promise.all([
      prismaClient.assistantConversation.count(),
      prismaClient.assistantMessage.count(),
    ]);
    persisted = { conversationsCount, messagesCount, pendingMigration: false };
  } catch (err) {
    if (isMissingSchemaError(err)) {
      persisted = { conversationsCount: 0, messagesCount: 0, pendingMigration: true };
    } else {
      persisted = { conversationsCount: 0, messagesCount: 0, pendingMigration: false, error: err.message };
    }
  }

  return {
    status: persisted.pendingMigration ? 'SCHEMA_MIGRATION_PENDING' : 'OPERATIONAL',
    llmAdapter: createLlmAdapter().getStatus(),
    telemetry: {
      totalRequests: assistantTelemetry.totalRequests,
      completedRequests: assistantTelemetry.completedRequests,
      degradedRequests: assistantTelemetry.degradedRequests,
      failedRequests: assistantTelemetry.failedRequests,
      deterministicResponses: assistantTelemetry.deterministicResponses,
      llmProviderResponses: assistantTelemetry.llmProviderResponses,
      llmFallbackCount: assistantTelemetry.llmFallbackCount,
      injectionAttemptsDetected: assistantTelemetry.injectionAttemptsDetected,
      avgLatencyMs,
      p95LatencyMs,
      lastRequestAt: assistantTelemetry.lastRequestAt,
      lastError: assistantTelemetry.lastError,
    },
    storage: persisted,
  };
}

export default {
  createConversation,
  listConversations,
  getConversationById,
  updateConversation,
  deleteConversation,
  sendConversationMessage,
  getAssistantTelemetrySnapshot,
  resetAssistantTelemetry,
  MAX_MESSAGE_LENGTH,
  MAX_TITLE_LENGTH,
};
