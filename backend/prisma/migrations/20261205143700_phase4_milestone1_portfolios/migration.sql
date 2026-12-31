-- CreateTable
CREATE TABLE "portfolios" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "portfolioType" VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
    "status" VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
    "currency" VARCHAR(8) NOT NULL DEFAULT 'INR',
    "initialCashBalance" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "cashBalance" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "realizedPnl" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "portfolios_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portfolio_holdings" (
    "id" TEXT NOT NULL,
    "portfolioId" TEXT NOT NULL,
    "stockId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "averageBuyPrice" DECIMAL(14,4) NOT NULL,
    "investedAmount" DECIMAL(18,4) NOT NULL,
    "realizedPnl" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "portfolio_holdings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (Composite ownership target, active-scoped partial uniques, lookup indexes)
CREATE UNIQUE INDEX "portfolios_id_userId_key" ON "portfolios"("id", "userId");
CREATE UNIQUE INDEX "portfolios_user_active_name_uidx" ON "portfolios"("userId", LOWER("name")) WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "portfolios_user_active_default_uidx" ON "portfolios"("userId") WHERE "isDefault" = true AND "status" = 'ACTIVE';
CREATE INDEX "portfolios_userId_status_updatedAt_idx" ON "portfolios"("userId", "status", "updatedAt" DESC);

CREATE UNIQUE INDEX "portfolio_holdings_portfolioId_stockId_key" ON "portfolio_holdings"("portfolioId", "stockId");
CREATE INDEX "portfolio_holdings_portfolioId_quantity_idx" ON "portfolio_holdings"("portfolioId", "quantity");
CREATE INDEX "portfolio_holdings_stockId_idx" ON "portfolio_holdings"("stockId");

-- AddForeignKey (ON DELETE RESTRICT protects user, portfolio, and stock integrity)
ALTER TABLE "portfolios"
    ADD CONSTRAINT "portfolios_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "portfolio_holdings"
    ADD CONSTRAINT "portfolio_holdings_portfolioId_fkey"
    FOREIGN KEY ("portfolioId") REFERENCES "portfolios"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "portfolio_holdings_stockId_fkey"
    FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK Constraints (Enums, Quantities, Balances, Archive State & MANUAL Zero-Cash Invariant)
ALTER TABLE "portfolios"
    ADD CONSTRAINT "chk_portfolios_type" CHECK ("portfolioType" IN ('MANUAL', 'PAPER_TRADING')),
    ADD CONSTRAINT "chk_portfolios_status" CHECK ("status" IN ('ACTIVE', 'ARCHIVED')),
    ADD CONSTRAINT "chk_portfolios_currency" CHECK ("currency" = 'INR'),
    ADD CONSTRAINT "chk_portfolios_initial_cash_nonneg" CHECK ("initialCashBalance" >= 0),
    ADD CONSTRAINT "chk_portfolios_cash_nonneg" CHECK ("cashBalance" >= 0),
    ADD CONSTRAINT "chk_portfolios_manual_zero_cash" CHECK (
        "portfolioType" <> 'MANUAL' OR ("initialCashBalance" = 0 AND "cashBalance" = 0 AND "realizedPnl" = 0)
    ),
    ADD CONSTRAINT "chk_portfolios_archive_state" CHECK (
        ("status" = 'ACTIVE' AND "archivedAt" IS NULL) OR
        ("status" = 'ARCHIVED' AND "archivedAt" IS NOT NULL AND "isDefault" = false)
    );

ALTER TABLE "portfolio_holdings"
    ADD CONSTRAINT "chk_holdings_qty_nonneg" CHECK ("quantity" >= 0),
    ADD CONSTRAINT "chk_holdings_avg_price_nonneg" CHECK ("averageBuyPrice" >= 0),
    ADD CONSTRAINT "chk_holdings_invested_nonneg" CHECK ("investedAmount" >= 0),
    ADD CONSTRAINT "chk_holdings_zero_qty_zero_basis" CHECK (
        "quantity" > 0 OR ("averageBuyPrice" = 0 AND "investedAmount" = 0)
    );
