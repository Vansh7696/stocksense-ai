# StockSense AI — Phase 3, Milestone 2: Contextual Sentiment & Grounded Retrieval

## 1. Contextual Sentiment Architecture
Milestone 2 upgrades financial news processing from uniform headline averaging into a contextual scoring and grounded evidence retrieval pipeline across Express (`backend/`), FastAPI (`ml-service/`), PostgreSQL (`news_articles`), and Redis.

- **Pipeline Flow**:
  `RSS/Atom feed -> XML/HTML sanitization & HTTP/HTTPS URL validation -> SHA-256 deduplication -> NSE-prioritized Stock/Alias/Sector Association -> ML Base Polarity (+ Summary Support, or deterministic offline lexicon fallback) -> Contextual Scoring (Relevance x Source Reliability x Time Decay x Confidence) -> Persistence (`news_articles`) -> Cache Invalidation (`stocks:sentiment*`, `news:search*`) -> Stock Contextual Aggregation & Grounded BM25/PostgreSQL Retrieval`

## 2. Sentiment Score Interpretation
- **`sentimentScore`** (`[-1.0, +1.0]`): Normalized base directional polarity (`< -0.15` = `NEGATIVE`, `[-0.15, +0.15]` = `NEUTRAL`, `> +0.15` = `POSITIVE`; legacy `BULLISH`/`BEARISH`/`NEUTRAL` aliases preserved on existing endpoints).
- **`contextualScore`** (`[-1.0, +1.0]`): Weighted directional score combining polarity with company relevance (`0.45`), article freshness (`0.30`), source reliability (`0.25`), and sentiment confidence (`0.5 + 0.5 * confidence`).
- **`scoringVersion`**: `'ctx-v2.0.0'` on backend (`CONTEXTUAL_SENTIMENT_VERSION`) and `'ctx-sentiment-v2.0.0'` in FastAPI (`SCORING_VERSION`).

## 3. Article-to-Stock Relevance Scoring
Implemented in [contextualSentiment.service.js](file:///Users/vansh/Documents/stocksense/backend/src/services/sentiment/contextualSentiment.service.js) (`evaluateArticleStockRelevance()`):
- Prioritizes canonical **NSE** non-numeric equity tickers ahead of numeric BSE scrip codes.
- Evaluates company full names, legal-suffix-stripped core names, common bank/enterprise aliases, and `Stock.sector`/`Stock.industry` terms.
- Classifies coverage into: `DIRECT` (title/alias/unambiguous ticker match), `INDIRECT` (sector/industry match), `MARKET_WIDE` (macro index/RBI/SEBI/FII cues), `AMBIGUOUS` (common-word or numeric BSE code without company context), or `UNRELATED`.

## 4. Source Reliability
Configured in [sentiment.config.js](file:///Users/vansh/Documents/stocksense/backend/src/config/sentiment.config.js):
- `OFFICIAL_OR_WIRE` (`0.95`, `verified: true`): Reuters, NSE, BSE, SEBI, RBI.
- `TIER1_FINANCIAL_PRESS` (`0.85`, `verified: true`): Economic Times, Mint, Business Standard, Moneycontrol, Financial Express, NDTV Profit, Bloomberg, CNBC-TV18, BusinessLine.
- `GENERAL_BUSINESS` (`0.65`, `verified: false`): PTI, ANI, Zee Business, Business Today, general finance aggregators.
- `UNKNOWN` (`0.35`, `verified: false`, env `SENTIMENT_UNKNOWN_SOURCE_RELIABILITY`): Unknown or missing publishers never receive verified flags or elevated weights.

## 5. Time Decay Methodology
Implemented in `computeTimeDecay()`:
$$\text{freshnessScore} = \text{clamp}\left(\exp\left(-\frac{\ln(2) \cdot \text{ageHours}}{\text{halfLifeHours}}\right), 0.02, 1.0\right)$$
- Default `halfLifeHours = 36` (`SENTIMENT_DECAY_HALF_LIFE_HOURS`).
- **Missing timestamps** (`publishedAtMissing = true` or invalid date): assigned conservative fixed weight (`0.25`, `timestampStatus = 'MISSING'`) rather than `1.0`.
- **Future timestamps** (`> 5m` ahead): clamped conservatively (`0.35`, `timestampStatus = 'FUTURE_CLAMPED'`).
- **Expired window**: capped at `<= 0.05` beyond `maxEffectiveAgeHours` (`720h` / 30 days) without deleting historical rows.

## 6. Contextual Aggregation Methodology
Implemented in `aggregateStockContextualSentiment()`:
- Filters to configurable `windowDays` (default `14`, bounded `1..90`).
- Deduplicates both exact `externalHash` duplicates and syndicated near-identical headlines (Jaccard token similarity `>= 0.85` keeping newest canonical copy).
- Computes weighted averages where per-article weight $= \text{relevance} \times \text{sourceReliability} \times \text{freshness} \times \max(0.2, \text{confidence})$.
- Outputs `articleCount`, `deduplicatedCount`, `positiveCount`, `negativeCount`, `neutralCount`, `averageConfidence`, `averageRelevance`, `averageFreshness`, `sourceReliability`, `sourceDiversity`, `lastUpdatedAt`, `dataFreshness`, and explicit `UNAVAILABLE` / `INSUFFICIENT_EVIDENCE` when usable count `< minUsableArticles` (`2`).

## 7. Retrieval Architecture & Evidence Format
Implemented in [groundedRetrieval.service.js](file:///Users/vansh/Documents/stocksense/backend/src/services/retrieval/groundedRetrieval.service.js):
- Uses PostgreSQL `to_tsvector('english', coalesce("title",'') || ' ' || coalesce("summary",'') || ' ' || coalesce("symbol",''))` + `plainto_tsquery` via parameterized `Prisma.sql` (with Prisma ORM fallback when exact substring/mock testing applies), plus GIN full-text index `news_articles_search_gin_idx`.
- Re-ranks bounded candidates (`maxCandidateFetch = 250`) using deterministic **Okapi BM25** ($k_1 = 1.5, b = 0.75$) + metadata weights: `0.45 * lexical + 0.25 * relevance + 0.15 * freshness + 0.15 * reliability` (+ exact symbol boost).
- **Evidence Citation Object**:
  `{ evidenceId, articleId, url, source, excerpt, excerptSource ('HEADLINE_AND_SUMMARY' | 'HEADLINE_ONLY'), relevanceScore, retrievalScore, publishedAt }`.

## 8. API Endpoints
- **`GET /api/news/search`** (public bounded search matching `/api/news` access policy): Supports `q`, `symbol`, `company`, `topic`, `sentiment` (`POSITIVE`/`NEGATIVE`/`NEUTRAL`/`BULLISH`/`BEARISH`), `source`, `from`, `to`, `minRelevance`, `page`, `limit` (`max 50`). Returns `400` on invalid bounds, `200` with explicit `evidenceStatus` on empty/low-confidence sets.
- **`GET /api/stocks/:id/sentiment`** (`requireAuth`, rate-limited): Upgraded with `windowDays`, contextual weighted aggregation, multi-factor Bayesian fusion, and M2 contextual metrics while preserving existing Phase 5C/2 fields.
- **`GET /api/stocks/:id/evidence`** (`requireAuth`, rate-limited): Returns ranked grounded news evidence and citations scoped to the resolved stock.
- **`GET /api/monitoring/retrieval`** & **`GET /api/monitoring/summary`** (`requireAuth`): Exposes sentiment pipeline counts (`articlesProcessed`, `articlesSkipped`, `articlesInsufficientData`), retrieval latency/count metrics, and LLM adapter readiness (`DETERMINISTIC_ONLY`).
- **`POST /api/admin/news/recompute-sentiment`** (`requireAuth`, `ADMIN`, `csrfProtection`): Idempotently recomputes articles missing current `scoringVersion`.

## 9. Environment Variables (Optional Overrides)
- `SENTIMENT_POSITIVE_THRESHOLD` (default `0.15`), `SENTIMENT_NEGATIVE_THRESHOLD` (default `-0.15`)
- `SENTIMENT_DECAY_HALF_LIFE_HOURS` (default `36`), `SENTIMENT_UNKNOWN_DATE_WEIGHT` (default `0.25`), `SENTIMENT_UNKNOWN_SOURCE_RELIABILITY` (default `0.35`)
- `SENTIMENT_LOOKBACK_DAYS` (default `14`), `SENTIMENT_MIN_USABLE_ARTICLES` (default `2`)
- `RETRIEVAL_STALE_HOURS` (default `168`), `LLM_PROVIDER` (default `DISABLED`), `LLM_BASE_URL`, `LLM_MODEL`

## 10. Queue Integration & Database Changes
- Added `'recompute-contextual-sentiment'` job dispatch in [marketData.queue.js](file:///Users/vansh/Documents/stocksense/backend/src/queues/marketData.queue.js).
- Prepared additive migration [20261203000001_phase3_milestone2_contextual_sentiment_retrieval](file:///Users/vansh/Documents/stocksense/backend/prisma/migrations/20261203000001_phase3_milestone2_contextual_sentiment_retrieval/migration.sql) adding nullable scoring/contextual columns + indexes on `news_articles` (tested on `stocksense_test_db`; `P2022` schema fallback active until applied to `stocksense_db`).

## 11. Testing & Known Limitations
- **Run tests**:
  - Backend: `cd backend && npm test`
  - ML Sentiment: `cd ml-service && .venv/bin/pytest tests/test_sentiment.py -v`
  - Frontend: `cd frontend && npm test && npm run build`
- **Limitations**: External RSS ingestion requires `NEWS_RSS_FEED_URLS` configuration; `news_articles` remains `0` rows on unconfigured deployments (`UNCONFIGURED` / `UNAVAILABLE` states returned honestly); conversational `/assistant` UI and generative LLM synthesis belong to Milestone 3.
