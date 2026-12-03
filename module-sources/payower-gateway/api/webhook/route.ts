/**
 * Where Payower reports what happened to a payment.
 *
 * Every event is signed with the endpoint's signing secret over the timestamp
 * and the raw body, so the body is read as text and checked before anything
 * parses it. Payower sends an event again, up to six times, until it is
 * answered 2xx; an event this site has nothing to do for is therefore
 * answered 200, and one the store could not record is answered 500.
 *
 * The same endpoint receives every payment on the Payower account, also those
 * taken by a payment link or another site, so an intent this site did not open
 * is normal and is acknowledged.
 */
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { applyFiltersAsync } from "@/core/sdk";
import { log, prisma } from "@/core/sdk/server";
import { expectedSignature, getPayowerConfig, isFresh, signatureParts, type PayowerEvent } from "../../lib/payower";
import { settle } from "../../lib/settle";

export const dynamic = "force-dynamic";

const UNHANDLED: PaymentOutcome = { handled: false, duplicate: false, error: null };
const received = () => NextResponse.json({ received: true });

/** The event, when Payower signed these bytes a moment ago; null otherwise. */
function verifiedEvent(body: string, header: string | null, secret: string): PayowerEvent | null {
    const parts = signatureParts(header);
    if (!parts) return null;
    const expected = expectedSignature(body, parts.timestamp, secret);
    if (expected.length !== parts.signature.length || !crypto.timingSafeEqual(expected, parts.signature)) return null;
    if (!isFresh(parts.timestamp)) return null;
    try {
        const event = JSON.parse(body) as PayowerEvent | null;
        return event && typeof event === "object" ? event : null;
    } catch {
        return null;
    }
}

export async function POST(request: NextRequest) {
    const config = await getPayowerConfig();
    if (!config) return NextResponse.json({ error: "Payower is not configured" }, { status: 503 });

    const body = await request.text();
    const event = verifiedEvent(body, request.headers.get("payower-signature"), config.webhookSecret);
    if (!event) {
        log.error("[payower-gateway] a webhook arrived with a signature that does not verify");
        return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
    }

    // A sandbox key or account fires the same events for money that never
    // moved. Only a site its operator put in test mode acts on them.
    if (event.livemode !== true && !config.test) {
        log.warn("[payower-gateway] a test event was refused on a live site", { type: event.type });
        return NextResponse.json({ error: "Test events are not accepted" }, { status: 400 });
    }

    const data = event.data ?? {};

    if (event.type === "payment_intent.succeeded") {
        if (!data.id) return received();
        const payment = await prisma.payowerPayment.findUnique({ where: { intentId: data.id } });
        if (!payment) return received();
        const settled = await settle(payment, data.id, data.amount, data.currency);
        return settled ? received() : NextResponse.json({ error: "not recorded" }, { status: 500 });
    }

    // A failed attempt is not the end of a payment: the buyer is still on the
    // card page and can try another card on the same intent.

    if (event.type === "refund.created" || event.type === "refund.updated") {
        const intentId = data.payment_intent;
        // A refund that is still pending, or failed, has moved no money back.
        if (!intentId || (data.status && data.status !== "succeeded")) return received();
        const payment = await prisma.payowerPayment.findUnique({ where: { intentId } });
        if (!payment) return received();

        const outcome = await applyFiltersAsync("payment.refunded", UNHANDLED, {
            provider: "payower",
            providerRef: intentId,
            amount: null,
        });
        if (!outcome.handled && !outcome.duplicate) {
            log.error("[payower-gateway] nothing recorded a refund", { intentId, error: outcome.error });
            return NextResponse.json({ error: "not recorded" }, { status: 500 });
        }
    }

    return received();
}
