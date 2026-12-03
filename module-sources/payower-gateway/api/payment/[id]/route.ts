/**
 * What the card page needs to know about one payment, and the sandbox trial.
 *
 * A payment belongs to the member whose checkout opened it, and only that
 * member's session reads it or tries it; anybody else is told there is no
 * such payment. A payment a checkout opened for nobody is reached by its id
 * alone, which is a cuid only that one buyer was sent.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/core/sdk/auth";
import { log, prisma, readJsonBody } from "@/core/sdk/server";
import { createIntent, declineReason, getPayowerConfig, mayPay, SANDBOX_CARDS, toMinorUnits, type SandboxCard } from "../../../lib/payower";
import { settle } from "../../../lib/settle";

export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/** A trial names one of the test cards. It never carries a number. */
const trialSchema = z.object({ card: z.enum(Object.keys(SANDBOX_CARDS) as [SandboxCard, ...SandboxCard[]]) }).strict();

/** The payment, for the buyer it belongs to. */
async function paymentFor(id: string) {
    const payment = await prisma.payowerPayment.findUnique({ where: { id } });
    if (!payment) return null;
    if (payment.userId) {
        const session = await auth();
        if (session?.user?.id !== payment.userId) return null;
    }
    return payment;
}

export async function GET(_request: Request, { params }: RouteParams) {
    const { id } = await params;
    const payment = await paymentFor(id);
    if (!payment) return notFound();

    return NextResponse.json({
        payment: {
            status: payment.status,
            amount: Number(payment.amount),
            currency: payment.currency,
            test: payment.test,
            sandbox: payment.sandbox,
            clientSecret: payment.clientSecret,
            publishableKey: payment.publishableKey,
            stripeAccountId: payment.stripeAccountId,
            badge: payment.badge,
            successUrl: payment.successUrl,
            cancelUrl: payment.cancelUrl,
        },
    });
}

/**
 * Tries a sandbox payment with one of Stripe's test cards.
 *
 * Payower decides a sandbox intent in the call that opens it, so the answer
 * here is the result. It is this site's own call, made with its secret key,
 * and is as good a witness as the webhook that follows; the store records the
 * payment once whichever arrives first.
 *
 * A payment opened with a live key never gets here: a live card is typed into
 * Stripe's form and this server does not see it.
 */
export async function POST(request: Request, { params }: RouteParams) {
    const { id } = await params;
    const payment = await paymentFor(id);
    if (!payment) return notFound();

    const config = await getPayowerConfig();
    if (!config || !config.sandbox || !payment.sandbox || !(await mayPay(config, payment.userId))) {
        return NextResponse.json({ error: "Not a sandbox payment" }, { status: 400 });
    }
    if (payment.status === "SETTLED") return NextResponse.json({ paid: true });

    const body = await readJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = trialSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Unknown test card" }, { status: 400 });
    const { card } = parsed.data;

    const { ok, status, intent } = await createIntent(config, {
        amount: toMinorUnits(Number(payment.amount), payment.currency),
        currency: payment.currency.toLowerCase(),
        card: { number: SANDBOX_CARDS[card] },
    });
    if (!ok || !intent.id) {
        log.error("[payower-gateway] Payower refused a sandbox payment", { reference: payment.reference, status, error: intent.error?.message ?? null });
        return NextResponse.json({ error: "Payower refused" }, { status: 502 });
    }

    // The latest attempt is the one a later webhook or refund will name.
    await prisma.payowerPayment.update({ where: { id: payment.id }, data: { intentId: intent.id } });

    if (intent.status !== "succeeded") {
        // Payower's reason is written in its own language, so it goes to the
        // log and the page says it in the buyer's.
        log.info("[payower-gateway] a sandbox payment was declined", { reference: payment.reference, reason: declineReason(intent) });
        return NextResponse.json({ paid: false });
    }

    const settled = await settle(payment, intent.id, intent.amount, intent.currency);
    if (!settled) return NextResponse.json({ error: "Not recorded" }, { status: 500 });
    return NextResponse.json({ paid: true });
}
