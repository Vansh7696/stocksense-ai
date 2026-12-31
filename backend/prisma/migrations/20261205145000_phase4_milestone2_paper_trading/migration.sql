-- CreateTable
CREATE TABLE "paper_orders" (
    "id" TEXT NOT NULL,
    "portfolioId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stockId" TEXT NOT NULL,
    "side" VARCHAR(8) NOT NULL,
    "orderType" VARCHAR(16) NOT NULL DEFAULT 'MARKET',
    "quantity" INTEGER NOT NULL,
    "executedPrice" DECIMAL(14,4),
    "totalValue" DECIMAL(18,4),
    "realizedPnl" DECIMAL(18,4),
    "priceTimestamp" TIMESTAMPTZ(3),
    "priceSource" VARCHAR(32),
    "priceBasis" VARCHAR(32) NOT NULL DEFAULT 'HISTORICAL_CLOSE_1D',
    "status" VARCHAR(24) NOT NULL DEFAULT 'EXECUTED',
    "rejectionReason" VARCHAR(256),
    "idempotencyKey" VARCHAR(80),
    "requestHash" VARCHAR(64),
    "notes" VARCHAR(280),
    "executedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "paper_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "virtual_cash_ledger" (
    "id" TEXT NOT NULL,
    "portfolioId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orderId" TEXT,
    "entryType" VARCHAR(32) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "balanceAfter" DECIMAL(18,4) NOT NULL,
    "description" VARCHAR(256) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "virtual_cash_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (Composite ownership targets, idempotency, initial-deposit uniqueness & lookup indexes)
CREATE UNIQUE INDEX "paper_orders_id_portfolioId_userId_key" ON "paper_orders"("id", "portfolioId", "userId");
CREATE UNIQUE INDEX "paper_orders_portfolioId_idempotencyKey_key" ON "paper_orders"("portfolioId", "idempotencyKey");
CREATE INDEX "paper_orders_portfolioId_executedAt_idx" ON "paper_orders"("portfolioId", "executedAt" DESC);
CREATE INDEX "paper_orders_userId_executedAt_idx" ON "paper_orders"("userId", "executedAt" DESC);
CREATE INDEX "paper_orders_stockId_idx" ON "paper_orders"("stockId");

CREATE UNIQUE INDEX "virtual_cash_ledger_orderId_key" ON "virtual_cash_ledger"("orderId");
CREATE UNIQUE INDEX "virtual_cash_ledger_orderId_portfolioId_userId_key" ON "virtual_cash_ledger"("orderId", "portfolioId", "userId");
CREATE UNIQUE INDEX "virtual_cash_ledger_portfolio_initial_deposit_uidx"
    ON "virtual_cash_ledger"("portfolioId")
    WHERE "entryType" = 'INITIAL_DEPOSIT';
CREATE INDEX "virtual_cash_ledger_portfolioId_createdAt_idx" ON "virtual_cash_ledger"("portfolioId", "createdAt" DESC);
CREATE INDEX "virtual_cash_ledger_userId_createdAt_idx" ON "virtual_cash_ledger"("userId", "createdAt" DESC);

-- AddForeignKey (Composite ownership & ON DELETE RESTRICT protecting audit integrity)
ALTER TABLE "paper_orders"
    ADD CONSTRAINT "paper_orders_portfolioId_userId_fkey"
    FOREIGN KEY ("portfolioId", "userId") REFERENCES "portfolios"("id", "userId") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "paper_orders_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "paper_orders_stockId_fkey"
    FOREIGN KEY ("stockId") REFERENCES "stocks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "virtual_cash_ledger"
    ADD CONSTRAINT "virtual_cash_ledger_portfolioId_userId_fkey"
    FOREIGN KEY ("portfolioId", "userId") REFERENCES "portfolios"("id", "userId") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "virtual_cash_ledger_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "virtual_cash_ledger_orderId_portfolioId_userId_fkey"
    FOREIGN KEY ("orderId", "portfolioId", "userId") REFERENCES "paper_orders"("id", "portfolioId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK Constraints (Order lifecycle with nullable rejected fields, signed ledger amounts, order-link integrity)
ALTER TABLE "paper_orders"
    ADD CONSTRAINT "chk_orders_side" CHECK ("side" IN ('BUY', 'SELL')),
    ADD CONSTRAINT "chk_orders_type" CHECK ("orderType" IN ('MARKET')),
    ADD CONSTRAINT "chk_orders_status" CHECK ("status" IN ('EXECUTED', 'REJECTED')),
    ADD CONSTRAINT "chk_orders_qty_pos" CHECK ("quantity" > 0),
    ADD CONSTRAINT "chk_orders_buy_no_realized" CHECK ("side" <> 'BUY' OR "realizedPnl" IS NULL),
    ADD CONSTRAINT "chk_orders_execution_state" CHECK (
        ("status" = 'EXECUTED' AND "executedPrice" > 0 AND "totalValue" > 0 AND "priceTimestamp" IS NOT NULL AND "priceSource" IS NOT NULL AND "rejectionReason" IS NULL) OR
        ("status" = 'REJECTED' AND "executedPrice" IS NULL AND "totalValue" IS NULL AND "realizedPnl" IS NULL AND "priceTimestamp" IS NULL AND "rejectionReason" IS NOT NULL)
    );

ALTER TABLE "virtual_cash_ledger"
    ADD CONSTRAINT "chk_ledger_entry_type" CHECK ("entryType" IN ('INITIAL_DEPOSIT', 'CASH_TOPUP', 'CASH_WITHDRAW', 'BUY_DEBIT', 'SELL_CREDIT')),
    ADD CONSTRAINT "chk_ledger_balance_nonneg" CHECK ("balanceAfter" >= 0),
    ADD CONSTRAINT "chk_ledger_amount_sign" CHECK (
        (("entryType" IN ('INITIAL_DEPOSIT', 'CASH_TOPUP', 'SELL_CREDIT')) AND "amount" > 0) OR
        (("entryType" IN ('BUY_DEBIT', 'CASH_WITHDRAW')) AND "amount" < 0)
    ),
    ADD CONSTRAINT "chk_ledger_order_link" CHECK (
        (("entryType" IN ('BUY_DEBIT', 'SELL_CREDIT')) AND "orderId" IS NOT NULL) OR
        (("entryType" IN ('INITIAL_DEPOSIT', 'CASH_TOPUP', 'CASH_WITHDRAW')) AND "orderId" IS NULL)
    );
