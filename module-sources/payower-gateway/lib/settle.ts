/**
 * Reports a payment Payower took to the store, once.
 *
 * Two things can say a payment went through: Payower's webhook, and, for a
 * sandbox key only, the answer to the call that opened the intent. Both end
 * here, so a payment both of them report is still one payment. The store
 * itself answers "duplicate" to a second report that races the first.
 */
import { applyFiltersAsync } from "@/core/sdk";
import { log, prisma } from "@/core/sdk/server";
import { fromMinorUnits } from "./payower";

const UNHANDLED: PaymentOutcome = { handled: false, duplicate: false, error: null };

export interface PayowerPaymentRow {
    id: string;
    reference: string;
    kind: string;
    currency: string;
    status: string;
}

/** True when the store has the payment on record, now or from before. */
export async function settle(
    payment: PayowerPaymentRow,
    intentId: string,
    minorAmount: number | undefined,
    currency: string | undefined,
): Promise<boolean> {
    if (payment.status === "SETTLED") return true;

    const paidIn = (currency ?? payment.currency).toUpperCase();
    const named = typeof minorAmount === "number";
    const outcome = await applyFiltersAsync("payment.settled", UNHANDLED, {
        kind: payment.kind as PaymentKind,
        reference: payment.reference,
        provider: "payower",
        providerRef: intentId,
        // An amount Payower did not name is not assumed to be the full price:
        // the intent was opened for the order's own amount, with the secret key.
        amount: named ? fromMinorUnits(minorAmount, paidIn) : null,
        currency: named ? paidIn : null,
        metadata: {},
    });

    if (!outcome.handled && !outcome.duplicate) {
        log.error("[payower-gateway] nothing settled a paid intent", { reference: payment.reference, intentId, error: outcome.error });
        return false;
    }

    await prisma.payowerPayment.update({ where: { id: payment.id }, data: { status: "SETTLED" } });
    return true;
}
