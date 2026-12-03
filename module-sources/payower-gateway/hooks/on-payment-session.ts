/**
 * Opens a Payower payment for a checkout and sends the buyer to this site's
 * own card page.
 *
 * Payower's hosted payment link keeps no reference to what it was opened for,
 * so a link could not be matched to an order afterwards. A payment intent can:
 * its id is written on the payment row here, before the buyer sees a form, and
 * the webhook finds the row by it.
 *
 * A sandbox key decides an intent in the call that opens it and wants the test
 * card in that same call, so with one the intent is opened later, from the
 * card page (`api/payment/[id]/route.ts`).
 */
import type { HookHandlerFor } from "@/core/sdk";
import { log, prisma, resolveAppUrl } from "@/core/sdk/server";
import { createIntent, getPayowerConfig, mayPay, toMinorUnits } from "../lib/payower";

const FAILED = "The Payower payment could not be started. Try again shortly.";

const onPaymentSession: HookHandlerFor<"payment.session", "filter"> = async (result, request) => {
    if (result.handled || request.provider !== "payower") return result;

    const config = await getPayowerConfig();
    if (!config) return result;
    // The list did not offer it to this buyer; a request made by hand gets no further.
    if (!(await mayPay(config, request.customer.userId))) return result;

    if (request.recurring) {
        return { handled: true, redirectUrl: null, reference: null, error: "Payower cannot take subscriptions on this site yet. Pay another way." };
    }

    try {
        const payment = await prisma.payowerPayment.create({
            data: {
                reference: request.reference,
                kind: request.kind,
                userId: request.customer.userId,
                amount: request.amount,
                currency: request.currency.toUpperCase(),
                test: config.test,
                sandbox: config.sandbox,
                successUrl: request.successUrl,
                cancelUrl: request.cancelUrl,
            },
            select: { id: true },
        });
        const page = `${resolveAppUrl()}/payower/pay?p=${payment.id}`;

        if (config.sandbox) {
            return { handled: true, redirectUrl: page, reference: payment.id, error: null };
        }

        const { ok, status, intent } = await createIntent(config, {
            amount: toMinorUnits(request.amount, request.currency),
            currency: request.currency.toLowerCase(),
            description: request.description.slice(0, 200) || undefined,
            customer_email: request.customer.email ?? undefined,
            statement_descriptor_suffix: config.statementSuffix || undefined,
        });
        if (!ok || !intent.id || !intent.client_secret || !intent.publishable_key || !intent.stripe_account_id) {
            log.error("[payower-gateway] Payower refused to open a payment", {
                reference: request.reference,
                status,
                error: intent.error?.message ?? null,
            });
            return { handled: true, redirectUrl: null, reference: null, error: FAILED };
        }

        await prisma.payowerPayment.update({
            where: { id: payment.id },
            data: {
                intentId: intent.id,
                clientSecret: intent.client_secret,
                publishableKey: intent.publishable_key,
                stripeAccountId: intent.stripe_account_id,
                badge: intent.branding_badge_enabled === true,
            },
        });

        return { handled: true, redirectUrl: page, reference: intent.id, error: null };
    } catch (error) {
        log.error("[payower-gateway] could not start a payment", {
            reference: request.reference,
            error: error instanceof Error ? error.message : String(error),
        });
        return { handled: true, redirectUrl: null, reference: null, error: FAILED };
    }
};

export default onPaymentSession;
