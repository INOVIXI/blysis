-- Every payment a gateway settled is one row, for an order or for a top-up.
--
-- A `Payment` was an order's receipt and a top-up wrote none, so a shop that
-- sells credits had most of its money in a list of top-ups and the rest in a
-- list of orders, and nothing said what a processor kept. The row now carries
-- the figures in the shop's currency and a top-up writes one too.
--
-- The columns are added here as well as by the schema, so the backfill below
-- has them whichever ran first.
ALTER TABLE "Payment" ALTER COLUMN "orderId" DROP NOT NULL;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "topUpId" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "gross" DECIMAL(10,2);
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "tax" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "fee" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "commission" DECIMAL(10,2);
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "shopCurrency" TEXT;
CREATE INDEX IF NOT EXISTS "Payment_topUpId_idx" ON "Payment"("topUpId");
CREATE INDEX IF NOT EXISTS "Payment_createdAt_idx" ON "Payment"("createdAt");
CREATE INDEX IF NOT EXISTS "Payment_commission_idx" ON "Payment"("commission");

-- An order's payment takes its figures from the order. The processor's cut
-- was never written down: where a fee was passed on it was grossed up to be
-- exactly the cut, and anywhere else it stays unknown rather than guessed.
UPDATE "Payment" p
SET "gross" = o."total" + o."paymentFee",
    "tax" = o."tax",
    "fee" = o."paymentFee",
    "commission" = CASE WHEN o."paymentFee" > 0 THEN o."paymentFee" END,
    "shopCurrency" = upper(o."currency")
FROM "Order" o
WHERE o."id" = p."orderId" AND p."gross" IS NULL;

-- A top-up that was paid for gets the row it never wrote. The id is the
-- top-up's own, so running this twice writes nothing twice.
INSERT INTO "Payment" ("id", "amount", "currency", "status", "provider", "providerId", "createdAt", "updatedAt",
                       "topUpId", "gross", "tax", "fee", "commission", "shopCurrency")
SELECT 'topup_' || t."id",
       t."amount" + t."fee",
       lower(t."currency"),
       CASE WHEN t."refundedAt" IS NOT NULL THEN 'REFUNDED'::"PaymentStatus" ELSE 'COMPLETED'::"PaymentStatus" END,
       t."provider",
       t."providerRef",
       CASE WHEN t."refundedAt" IS NOT NULL THEN t."createdAt" ELSE t."updatedAt" END,
       t."updatedAt",
       t."id",
       t."amount" + t."fee",
       t."tax",
       t."fee",
       CASE WHEN t."fee" > 0 THEN t."fee" END,
       upper(t."currency")
FROM "CreditTopUp" t
WHERE t."status" = 'COMPLETED'
  AND NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p."topUpId" = t."id");
