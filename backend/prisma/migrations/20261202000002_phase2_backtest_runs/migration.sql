-- CreateTable
CREATE TABLE "backtest_runs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stockId" TEXT NOT NULL,
    "strategy" VARCHAR(64) NOT NULL,
    "interval" VARCHAR(8) NOT NULL DEFAULT '1D',
    "startDate" TIMESTAMPTZ(3) NOT NULL,
    "endDate" TIMESTAMPTZ(3) NOT NULL,
    "initialCapital" DECIMAL(14,2) NOT NULL,
    "finalEquity" DECIMAL(14,2) NOT NULL,
    "totalReturnPct" DECIMAL(10,4) NOT NULL,
    "maxDrawdownPct" DECIMAL(10,4) NOT NULL,
    "sharpeRatio" DECIMAL(10,4) NOT NULL,
    "winRatePct" DECIMAL(10,4) NOT NULL,
    "profitFactor" DECIMAL(10,4),
    "totalTrades" INTEGER NOT NULL,
    "totalTransactionCosts" DECIMAL(14,2) NOT NULL,
    "benchmarkSymbol" VARCHAR(32) NOT NULL DEFAULT 'NIFTY 50',
    "benchmarkReturnPct" DECIMAL(10,4),
    "configSnapshot" JSONB NOT NULL,
    "metricsSnapshot" JSONB NOT NULL,
    "tradesSnapshot" JSONB NOT NULL,
    "equityCurveSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backtest_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "backtest_runs_userId_createdAt_idx" ON "backtest_runs"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "backtest_runs_stockId_createdAt_idx" ON "backtest_runs"("stockId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "backtest_runs" ADD CONSTRAINT "backtest_runs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backtest_runs" ADD CONSTRAINT "backtest_runs_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
