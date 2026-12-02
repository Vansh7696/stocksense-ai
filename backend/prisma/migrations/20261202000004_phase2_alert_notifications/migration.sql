-- AlterTable
ALTER TABLE "stock_alerts"
ADD COLUMN "cooldownMinutes" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN "lastTriggeredAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "alert_notifications" (
    "id" TEXT NOT NULL,
    "alertId" TEXT,
    "userId" TEXT NOT NULL,
    "stockId" TEXT NOT NULL,
    "symbol" VARCHAR(32) NOT NULL,
    "alertType" VARCHAR(32) NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "message" TEXT NOT NULL,
    "triggerPrice" DECIMAL(14,4),
    "payload" JSONB NOT NULL,
    "channel" VARCHAR(32) NOT NULL DEFAULT 'IN_APP',
    "deliveryStatus" VARCHAR(32) NOT NULL DEFAULT 'DELIVERED',
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alert_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "alert_notifications_userId_readAt_createdAt_idx" ON "alert_notifications"("userId", "readAt", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "alert_notifications_alertId_createdAt_idx" ON "alert_notifications"("alertId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "alert_notifications" ADD CONSTRAINT "alert_notifications_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "stock_alerts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_notifications" ADD CONSTRAINT "alert_notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_notifications" ADD CONSTRAINT "alert_notifications_stockId_fkey" FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
