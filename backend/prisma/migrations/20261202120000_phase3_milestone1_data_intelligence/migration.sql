-- AlterTable
ALTER TABLE "news_articles" ADD COLUMN     "matchedTerms" JSONB,
ADD COLUMN     "relevanceScore" DECIMAL(5,4),
ADD COLUMN     "sourceReliability" DECIMAL(5,4);

-- CreateTable
CREATE TABLE "feature_drift_records" (
    "id" TEXT NOT NULL,
    "stockId" TEXT,
    "symbol" VARCHAR(32) NOT NULL,
    "modelId" VARCHAR(128),
    "horizon" INTEGER,
    "featureName" VARCHAR(64) NOT NULL,
    "featureType" VARCHAR(32) NOT NULL,
    "statisticalMethod" VARCHAR(32) NOT NULL,
    "psi" DECIMAL(8,4) NOT NULL,
    "ksStatistic" DECIMAL(8,4),
    "ksPValue" DECIMAL(8,6),
    "wassersteinDist" DECIMAL(12,6),
    "missingRatio" DECIMAL(6,4) NOT NULL,
    "outOfBoundsRatio" DECIMAL(6,4) NOT NULL,
    "baselineMean" DECIMAL(14,6),
    "currentMean" DECIMAL(14,6),
    "baselineStd" DECIMAL(14,6),
    "currentStd" DECIMAL(14,6),
    "baselineCount" INTEGER NOT NULL,
    "currentCount" INTEGER NOT NULL,
    "warningThreshold" DECIMAL(6,4) NOT NULL,
    "criticalThreshold" DECIMAL(6,4) NOT NULL,
    "severity" VARCHAR(16) NOT NULL,
    "driftStatus" VARCHAR(32) NOT NULL,
    "windowStart" TIMESTAMPTZ(3) NOT NULL,
    "windowEnd" TIMESTAMPTZ(3) NOT NULL,
    "detectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feature_drift_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_quality_reports" (
    "id" TEXT NOT NULL,
    "stockId" TEXT,
    "symbol" VARCHAR(32) NOT NULL,
    "exchange" VARCHAR(16) NOT NULL,
    "interval" VARCHAR(8) NOT NULL,
    "overallStatus" VARCHAR(16) NOT NULL,
    "barsChecked" INTEGER NOT NULL DEFAULT 0,
    "missingSessionsCount" INTEGER NOT NULL DEFAULT 0,
    "duplicateCandlesCount" INTEGER NOT NULL DEFAULT 0,
    "invalidOhlcCount" INTEGER NOT NULL DEFAULT 0,
    "negativeVolumeCount" INTEGER NOT NULL DEFAULT 0,
    "priceSpikeCount" INTEGER NOT NULL DEFAULT 0,
    "outOfOrderCount" INTEGER NOT NULL DEFAULT 0,
    "latestCandleDate" VARCHAR(16),
    "isStale" BOOLEAN NOT NULL DEFAULT false,
    "anomalies" JSONB NOT NULL,
    "checkedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_quality_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "feature_drift_records_symbol_featureName_detectedAt_idx" ON "feature_drift_records"("symbol", "featureName", "detectedAt" DESC);

-- CreateIndex
CREATE INDEX "feature_drift_records_modelId_detectedAt_idx" ON "feature_drift_records"("modelId", "detectedAt" DESC);

-- CreateIndex
CREATE INDEX "feature_drift_records_severity_detectedAt_idx" ON "feature_drift_records"("severity", "detectedAt" DESC);

-- CreateIndex
CREATE INDEX "feature_drift_records_stockId_detectedAt_idx" ON "feature_drift_records"("stockId", "detectedAt" DESC);

-- CreateIndex
CREATE INDEX "data_quality_reports_symbol_interval_checkedAt_idx" ON "data_quality_reports"("symbol", "interval", "checkedAt" DESC);

-- CreateIndex
CREATE INDEX "data_quality_reports_overallStatus_checkedAt_idx" ON "data_quality_reports"("overallStatus", "checkedAt" DESC);

-- CreateIndex
CREATE INDEX "data_quality_reports_stockId_checkedAt_idx" ON "data_quality_reports"("stockId", "checkedAt" DESC);

-- AddForeignKey
ALTER TABLE "feature_drift_records" ADD CONSTRAINT "feature_drift_records_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_quality_reports" ADD CONSTRAINT "data_quality_reports_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

