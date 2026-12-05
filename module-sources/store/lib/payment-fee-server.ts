/**
 * The fee a payment method passes on, read from the operator's table and the
 * gateway's own offer and put into the order's currency.
 *
 * One function, asked by the checkout, by a wallet top-up and by the list of
 * methods the cart draws, so the fee a buyer is shown, the fee an order is
 * charged and the fee a top-up through the same method is charged cannot be
 * three different numbers. The rules are in `payment-fee.ts`.
 */
import { applyFiltersAsync } from "@/core/sdk";
import { prisma } from "@/core/sdk/server";
import { FEE_TABLE_KEY, feeInOrderCurrency, feeRuleFor, readFeeTable, shortOfMinimum, type FeeRow } from "./payment-fee";
import type { ProcessorFee } from "./pricing";

/** The fee to gross up for, nothing, or why the method cannot be used now. */
export type ResolvedFee = { ok: true; fee: ProcessorFee | null } | { ok: false; code: "fee_rate_unavailable" };

/** Every row the operator saved, by provider id. */
export async function readPaymentFees(): Promise<Record<string, FeeRow>> {
    const row = await prisma.setting.findUnique({ where: { key: FEE_TABLE_KEY } });
    return readFeeTable(row?.value);
}

/**
 * The minimum a payment falls short of for the method it named, or null.
 * One function for the checkout and the top-up, so both refuse the same way.
 */
export async function minimumNotReached(providerId: string, total: number): Promise<number | null> {
    return shortOfMinimum((await readPaymentFees())[providerId], total);
}

export async function paymentFeeFor(
    provider: Pick<PaymentProviderSummary, "id" | "passOnFee">,
    currency: string,
    table?: Record<string, FeeRow>,
): Promise<ResolvedFee> {
    const rows = table ?? (await readPaymentFees());
    const rule = feeRuleFor(rows[provider.id], provider.passOnFee);
    if (!rule) return { ok: true, fee: null };

    const to = currency.toUpperCase();
    const needsRate = rule.fixed > 0 && rule.fixedCurrency !== null && rule.fixedCurrency !== to;
    const rate = needsRate
        ? await applyFiltersAsync("currency.rate", null, { from: rule.fixedCurrency as string, to })
        : null;
    const converted = feeInOrderCurrency(rule, to, rate);
    return converted.ok ? { ok: true, fee: converted.fee } : { ok: false, code: "fee_rate_unavailable" };
}

/**
 * The operator's rate for a method, in `currency`, whether or not it is passed
 * on: what the ledger works the processor's cut out from. Null when the method
 * has no row, no rate, or a fixed part with no exchange rate to bring it over.
 *
 * It never throws. It is read while a payment settles, and a ledger column is
 * not a reason to leave somebody's paid order unsettled.
 */
export async function processorCutFor(providerId: string, currency: string): Promise<ProcessorFee | null> {
    try {
        const row = (await readPaymentFees())[providerId];
        if (!row || (row.percent === 0 && row.fixed === 0)) return null;
        const to = currency.toUpperCase();
        const needsRate = row.fixed > 0 && row.fixedCurrency !== null && row.fixedCurrency !== to;
        const rate = needsRate
            ? await applyFiltersAsync("currency.rate", null, { from: row.fixedCurrency as string, to })
            : null;
        const converted = feeInOrderCurrency(row, to, rate);
        return converted.ok ? converted.fee : null;
    } catch {
        return null;
    }
}
