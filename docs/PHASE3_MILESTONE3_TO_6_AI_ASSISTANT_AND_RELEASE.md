# Phase 3 (Milestones 3–6): AI Financial Research Assistant, Full Integration & Release Readiness

## 1. Overview
Phase 3 expands StockSense AI with a grounded, conversational financial research assistant operating over persisted market candles, technical indicators, multi-horizon ML predictions, contextual sentiment/news evidence, verified company fundamentals, and data quality / feature drift telemetry.

By default, the assistant operates strictly deterministically (`LLM_PROVIDER=DISABLED`) without requiring paid APIs or external vector databases. Optional local Ollama or OpenAI-compatible HTTP providers (`LLM_ENABLED=true`) can be attached with automatic fallback to deterministic synthesis on timeout, HTTP error, or ungrounded citation attempts.

---

## 2. Database Schema & Migration (`20261203100001_phase3_milestone3_ai_assistant`)
Added two backward-compatible additive tables in [schema.prisma](file:///Users/vansh/Documents/stocksense/backend/prisma/schema.prisma):
- **`assistant_conversations`** (`AssistantConversation`): User-scoped research threads (`userId`, `title`, `activeStockId`, `activeSymbol`, `metadata`, `lastMessageAt`, `createdAt`, `updatedAt`).
- **`assistant_messages`** (`AssistantMessage`): Turn-by-turn messages (`conversationId`, `role`, `content`, `intent`, `stockId`, `symbol`, `status`, `citations`, `contextSummary`, `modelMode`, `latencyMs`, `tokenEstimate`, `createdAt`).

> **Migration Safety:** Every new service and monitoring endpoint guards database queries with `isMissingSchemaError` (`P2021`/`P2022`) so `stocksense_db` remains completely unaffected until the migration is explicitly approved and deployed.

---

## 3. Backend Architecture (Milestone 3)
- **Intent, Entity & Follow-up Parser** (`backend/src/services/assistant/intentParser.service.js`):
  - Classifies queries across `PRICE_AND_TREND`, `PREDICTION_EXPLAINABILITY`, `NEWS_AND_SENTIMENT`, `FUNDAMENTALS_AND_EVENTS`, `DATA_QUALITY_AND_DRIFT`, `GENERAL_STOCK_BRIEF`, and `OUT_OF_SCOPE_OR_GREETING`.
  - Anti-common-word stopword filter prevents acronyms/keywords (`RSI`, `MACD`, `PE`, `BUY`, `SELL`, `AI`, etc.) from matching equity symbols.
  - Resolves follow-up questions seamlessly against the active conversation stock context.
- **Fault-Isolated Context Assembler** (`backend/src/services/assistant/contextAssembler.service.js`):
  - Reuses `candleQuery`, `mlClientService`, `newsService`, `contextualSentiment`, `groundedRetrieval.searchGroundedNews`, `fundamentalsService`, `dataQualityService`, and `featureDriftService`.
  - Records explicit `UNAVAILABLE` reasons when individual subsystems are offline or data is insufficient; never fabricates prices or indicators.
- **Grounded LLM Adapter** (`backend/src/services/retrieval/llmAdapter.js`):
  - Prompt-injection filter (`sanitizeUntrustedPromptText`) and structural delimiters (`[UNTRUSTED_EVIDENCE_DATA]...[/UNTRUSTED_EVIDENCE_DATA]`).
  - Inline citation validation (`validateEvidenceGrounding`) blocks ungrounded citation references.
  - Standard non-advisory educational disclaimer appended to all research responses.
- **Security & Rate Limiting**:
  - All `/api/assistant/*` and `/api/monitoring/*` endpoints enforce `requireAuth`, strict `userId` ownership isolation, `csrfProtection` on mutations, and `assistantMessageRateLimiter` (Redis Lua sliding-window).

### API Endpoints
- `POST /api/assistant/conversations` — Create conversation (optional `symbol` / `stockId` / `exchange` / `title`)
- `GET /api/assistant/conversations` — List user's conversations (`?search=...&limit=...&offset=...`)
- `GET /api/assistant/conversations/:id` — Retrieve thread & chronological messages
- `PATCH /api/assistant/conversations/:id` — Rename thread or switch/clear active stock context
- `DELETE /api/assistant/conversations/:id` — Delete owned conversation
- `POST /api/assistant/conversations/:id/messages` — Submit research question & receive cited grounded answer
- `GET /api/monitoring/assistant` & `GET /api/monitoring/summary` — Telemetry, latency, fallback counts, injection blocks, and storage status

---

## 4. Frontend & Platform Integration (Milestones 4 & 5)
- **`/assistant`** (`frontend/src/pages/AssistantPage.jsx`): Protected behind `<ProtectedRoute>`, featuring:
  - `ConversationSidebar` (search, create, inline rename, delete, mobile drawer)
  - Safe zero-XSS Markdown message rendering (`AssistantMessageBubble`) with interactive inline citation markers (`[P1]`, `[T1]`, `[M1]`, `[N1]`, `[F1]`, `[Q1]`)
  - Collapsible `EvidenceCitationsDrawer` showing cited sources, timestamps, excerpts, external links, and unavailable domain reasons
  - Header stock context switcher & URL deep-link execution (`?symbol=...&prompt=...&autoSend=1`)
- **Cross-Platform Contextual Links**:
  - `StockDetailPage` (`Ask AI`), `TechnicalIndicatorsCard` (`Explain Indicators`), `StockPredictionDashboard` (`Explain Forecast with AI`), `SentimentIntelligenceCard` (`Analyze with AI`), `NewsPage` (`Ask AI` + per-article `Discuss with AI`), and `SettingsPage` (`AI RESEARCH ASSISTANT` telemetry bar).
