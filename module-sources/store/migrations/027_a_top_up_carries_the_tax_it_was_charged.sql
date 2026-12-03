-- Tax is charged where a gateway takes the money, so a top-up carries it.
--
-- A top-up used to carry no tax and the order paid from the balance carried
-- it instead: a member who loaded 100 and picked a 100-credit product was
-- asked for 120. The tax moved to the top-up, and the row has to keep it for
-- the same reasons an order does: every screen names the line, and an invoice
-- has to say what was charged, why, and to whom.
--
-- `amount` is still what the buyer pays before the method's fee. It now holds
-- the tax too, and `tax` says how much of it that is.
--
-- Additive and not backfilled. Every top-up before this one was charged no
-- tax, which is what the default says; it has no record of a question nobody
-- asked, and no invoice identity.
ALTER TABLE "CreditTopUp" ADD COLUMN IF NOT EXISTS "tax" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "CreditTopUp" ADD COLUMN IF NOT EXISTS "taxRecord" JSONB;
ALTER TABLE "CreditTopUp" ADD COLUMN IF NOT EXISTS "billingDetails" JSONB;
