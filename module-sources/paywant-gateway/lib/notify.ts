/**
 * What a Paywant payment notification does.
 *
 * Paywant posts one for every payment that went through and repeats it until
 * the answer's body is exactly "OK". It may also send the same one twice on
 * its own. So:
 *
 * - the route has already checked the hash, so what arrives here is Paywant's;
 * - one for a payment this site never opened, or one already settled under
 *   this transaction, is answered "OK" and changes nothing;
 * - a paid one settles the store's order or top-up, and its transaction is
 *   then written on the row, so a later copy stops here; a copy that races
 *   the first is answered "duplicate" by the store, which settles a payment
 *   once;
 * - one the store could not settle is not answered "OK", so Paywant sends it
 *   again rather than the money being lost.
 */
import { applyFiltersAsync } from "@/core/sdk";
import { log, prisma } from "@/core/sdk/server";
import { paidAmount, PAYWANT_PAID, type PaywantNotification } from "./paywant";

export interface NotifyAnswer {
    status: number;
    body: string;
}

const OK: NotifyAnswer = { status: 200, body: "OK" };
const UNHANDLED: PaymentOutcome = { handled: false, duplicate: false, error: null };

/** A notification whose hash the route verified. */
export async function handleNotification(n: PaywantNotification): Promise<NotifyAnswer> {
    const number = Number(n.extraData);
    const payment = Number.isSafeInteger(number)
        ? await prisma.paywantPayment.findUnique({ where: { number } })
        : null;
    if (!payment) {
        log.error("[paywant-gateway] a verified notification names no payment this site opened", { extraData: n.extraData, transactionID: n.transactionID });
        return OK;
    }

    if (payment.transactionId === n.transactionID || payment.status === "SETTLED") {
        return OK;
    }

    if (n.status !== PAYWANT_PAID) {
        await prisma.paywantPayment.update({ where: { id: payment.id }, data: { status: "VOIDED" } });
        await applyFiltersAsync("payment.voided", UNHANDLED, { kind: payment.kind as PaymentKind, reference: payment.reference, provider: "paywant" });
        return OK;
    }

    const outcome = await applyFiltersAsync("payment.settled", UNHANDLED, {
        kind: payment.kind as PaymentKind,
        reference: payment.reference,
        provider: "paywant",
        providerRef: n.transactionID,
        amount: paidAmount(n.paymentTotal, Number(payment.amount)),
        currency: payment.currency,
        metadata: { paywantChannel: n.paymentChannel, paywantNetProfit: n.netProfit },
    });

    if (!outcome.handled && !outcome.duplicate) {
        log.error("[paywant-gateway] nothing settled a paid notification", { reference: payment.reference, transactionID: n.transactionID, error: outcome.error });
        return { status: 500, body: "RETRY" };
    }

    await prisma.paywantPayment.update({
        where: { id: payment.id },
        data: { status: "SETTLED", transactionId: n.transactionID },
    });
    return OK;
}
