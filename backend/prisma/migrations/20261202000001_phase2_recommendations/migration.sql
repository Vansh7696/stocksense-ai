-- CreateTable
CREATE TABLE "recommendations" (
    "id" TEXT NOT NULL,
    "stockId" TEXT NOT NULL,
    "horizon" INTEGER NOT NULL,
    "action" VARCHAR(16) NOT NULL,
    "confidence" DECIMAL(6,4) NOT NULL,
    "compositeScore" DECIMAL(7,4) NOT NULL,
    "technicalScore" DECIMAL(7,4),
    "sentimentPolarity" DECIMAL(7,4),
    "factorsSnapshot" JSONB NOT NULL,
    "contradictions" JSONB NOT NULL,
    "dataFreshness" VARCHAR(32) NOT NULL,
    "candleTimestamp" TIMESTAMPTZ(3),
    "modelManifestVersion" VARCHAR(128),
    "rationale" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recommendations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recommendations_stockId_horizon_createdAt_idx" ON "recommendations"("stockId", "horizon", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "recommendations_action_expiresAt_idx" ON "recommendations"("action", "expiresAt");

-- AddForeignKey
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
