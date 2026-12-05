/**
 * What one payment was made of, as the ledger keeps it.
 *
 * A `Payment` row used to be an order's receipt: what the gateway collected,
 * in the gateway's currency. A top-up wrote none, so the money a shop takes
 * was split between two lists, and neither said what the processor kept. The
 * row is now every payment a gateway settled, order or top-up, and carries
 * the figures in the shop's own currency: what the buyer paid, the tax in it,
 * the fee passed on, and the processor's cut.
 *
 * The cut is the operator's own rate for the method, taken on the whole
 * charge the way a processor takes it, and written when the payment settles:
 * a rate changed later does not rewrite what an old payment cost. A method
 * with no rate has a cut only when a fee was passed on, because that fee was
 * grossed up to be exactly the cut. Otherwise it is unknown, and unknown is
 * null rather than zero: a zero would read as a payment that cost nothing.
 */
import type { ProcessorFee } from "./pricing";

/**
 * What a payment's status column may hold, in the order a screen offers them:
 * money that came in and stayed is what an operator opens the list for.
 */
export const PAYMENT_STATUSES = ["COMPLETED", "REFUNDED", "FAILED", "PENDING"] as const;
export type PaymentStatusName = (typeof PAYMENT_STATUSES)[number];

export interface LedgerFigures {
    /** Everything the buyer paid, tax and passed-on fee included. */
    gross: number;
    tax: number;
    /** The payment method's fee the buyer was asked to cover. */
    fee: number;
    /** What the processor kept, or null when nothing says. */
    commission: number | null;
    shopCurrency: string;
}

function cents(value: number): number {
    return Math.round(value * 100) / 100;
}

function figure(value: unknown): number {
    const n = Number(value ?? 0);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The processor's cut of `gross`, or null when neither a rate nor a passed-on fee says. */
export function commissionOn(gross: number, cut: ProcessorFee | null, passedOn: number): number | null {
    const percent = figure(cut?.percent);
    const fixed = figure(cut?.fixed);
    // A percentage of the whole payment or more is a number somebody typed.
    if (cut && percent < 100 && (percent > 0 || fixed > 0)) {
        return Math.min(cents(gross), cents((gross * percent) / 100 + fixed));
    }
    return passedOn > 0 ? cents(passedOn) : null;
}

/**
 * The ledger's columns for a payment of `total` plus `fee`.
 *
 * `total` is what was sold, tax included, before the method's fee: an order's
 * `total`, a top-up's `amount`.
 */
export function ledgerFigures(paid: {
    total: unknown;
    tax: unknown;
    fee: unknown;
    currency: string;
    cut: ProcessorFee | null;
}): LedgerFigures {
    const fee = cents(figure(paid.fee));
    const gross = cents(figure(paid.total) + fee);
    return {
        gross,
        tax: cents(figure(paid.tax)),
        fee,
        commission: commissionOn(gross, paid.cut, fee),
        shopCurrency: paid.currency.toUpperCase(),
    };
}

/** What was sold: the payment without its tax and without the fee passed on. */
export function subtotalOf(row: { gross: number; tax: number; fee: number }): number {
    return cents(row.gross - row.tax - row.fee);
}

/** What the shop is left with, or null when the processor's cut is unknown. */
export function netOf(row: { gross: number; commission: number | null }): number | null {
    return row.commission === null ? null : cents(row.gross - row.commission);
}
