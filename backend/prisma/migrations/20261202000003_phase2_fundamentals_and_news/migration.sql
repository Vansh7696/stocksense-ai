-- CreateTable
CREATE TABLE "company_fundamentals" (
    "id" TEXT NOT NULL,
    "stockId" TEXT NOT NULL,
    "fiscalPeriod" VARCHAR(32) NOT NULL,
    "peRatio" DECIMAL(10,4),
    "pbRatio" DECIMAL(10,4),
    "roePct" DECIMAL(10,4),
    "debtToEquity" DECIMAL(10,4),
    "dividendYieldPct" DECIMAL(10,4),
    "marketCapCr" DECIMAL(16,2),
    "eps" DECIMAL(12,4),
    "revenueCr" DECIMAL(16,2),
    "netProfitCr" DECIMAL(16,2),
    "source" VARCHAR(64) NOT NULL,
    "asOfDate" TIMESTAMPTZ(3) NOT NULL,
    "fetchedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_fundamentals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "corporate_actions" (
    "id" TEXT NOT NULL,
    "stockId" TEXT NOT NULL,
    "actionType" VARCHAR(32) NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "exDate" TIMESTAMPTZ(3),
    "recordDate" TIMESTAMPTZ(3),
    "details" JSONB NOT NULL,
    "source" VARCHAR(64) NOT NULL,
    "externalId" VARCHAR(128) NOT NULL,
    "fetchedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "corporate_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "news_articles" (
    "id" TEXT NOT NULL,
    "stockId" TEXT,
    "symbol" VARCHAR(32),
    "title" VARCHAR(512) NOT NULL,
    "summary" TEXT,
    "source" VARCHAR(128) NOT NULL,
    "url" VARCHAR(1024) NOT NULL,
    "externalHash" VARCHAR(64) NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL,
    "sentimentPolarity" DECIMAL(6,4),
    "sentimentLabel" VARCHAR(16),
    "fetchedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "news_articles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "company_fundamentals_stockId_asOfDate_idx" ON "company_fundamentals"("stockId", "asOfDate" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "company_fundamentals_stockId_fiscalPeriod_source_key" ON "company_fundamentals"("stockId", "fiscalPeriod", "source");

-- CreateIndex
CREATE INDEX "corporate_actions_stockId_exDate_idx" ON "corporate_actions"("stockId", "exDate" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "corporate_actions_stockId_externalId_key" ON "corporate_actions"("stockId", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "news_articles_url_key" ON "news_articles"("url");

-- CreateIndex
CREATE UNIQUE INDEX "news_articles_externalHash_key" ON "news_articles"("externalHash");

-- CreateIndex
CREATE INDEX "news_articles_stockId_publishedAt_idx" ON "news_articles"("stockId", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "news_articles_symbol_publishedAt_idx" ON "news_articles"("symbol", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "news_articles_publishedAt_idx" ON "news_articles"("publishedAt" DESC);

-- AddForeignKey
ALTER TABLE "company_fundamentals" ADD CONSTRAINT "company_fundamentals_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "corporate_actions" ADD CONSTRAINT "corporate_actions_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "news_articles" ADD CONSTRAINT "news_articles_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
