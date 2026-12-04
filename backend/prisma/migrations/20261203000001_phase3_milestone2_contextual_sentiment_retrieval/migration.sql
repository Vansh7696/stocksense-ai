-- AlterTable
ALTER TABLE "news_articles" ADD COLUMN     "contextualScore" DECIMAL(6,4),
ADD COLUMN     "coverageType" VARCHAR(24),
ADD COLUMN     "freshnessScore" DECIMAL(5,4),
ADD COLUMN     "publishedAtMissing" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "scoredAt" TIMESTAMPTZ(3),
ADD COLUMN     "scoringVersion" VARCHAR(32),
ADD COLUMN     "sentimentConfidence" DECIMAL(5,4),
ADD COLUMN     "sentimentExplanation" VARCHAR(512);

-- CreateIndex
CREATE INDEX "news_articles_sentimentLabel_publishedAt_idx" ON "news_articles"("sentimentLabel", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "news_articles_contextualScore_publishedAt_idx" ON "news_articles"("contextualScore", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "news_articles_scoringVersion_idx" ON "news_articles"("scoringVersion");

-- CreateIndex (PostgreSQL GIN Full-Text Search index for grounded retrieval)
CREATE INDEX IF NOT EXISTS "news_articles_search_gin_idx" ON "news_articles" USING GIN (
  to_tsvector('english', coalesce("title", '') || ' ' || coalesce("summary", '') || ' ' || coalesce("symbol", ''))
);
