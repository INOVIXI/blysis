/**
 * Opens a Paywant payment page for a checkout and sends the buyer to it.
 *
 * Paywant shows its common payment page for a product described in the
 * request ("Pro API"): the name, the amount in kuruş, and `extraData`, the
 * integer it hands back on the notification. The payment row is written first
 * so that integer exists, and is left PENDING when Paywant refuses, where it
 * matches nothing that settles.
 */
import type { HookHandlerFor } from "@/core/sdk";
import { getClientIP, log, prisma, resolveAppUrl } from "@/core/sdk/server";
import { headers } from "next/headers";
import {
    getPaywantConfig,
    paywantRequestHash,
    paywantUserId,
    PAYWANT_BASE_URL,
    PAYWANT_PAYMENT_PATH,
} from "../lib/paywant";

const FAILED = "The Paywant payment could not be started. Try again shortly.";

/**
 * Paywant shows the page only to the address the request names, so it has to
 * be the buyer's, as the site's trusted proxies resolve it.
 */
async function clientIp(): Promise<string> {
    const resolved = getClientIP(await headers());
    return resolved === "unknown" ? "127.0.0.1" : resolved;
}

const onPaymentSession: HookHandlerFor<"payment.session", "filter"> = async (result, request) => {
    if (result.handled || request.provider !== "paywant") return result;

    const config = await getPaywantConfig();
    if (!config || request.currency.toUpperCase() !== "TRY") return result;

    if (request.recurring) {
        return { handled: true, redirectUrl: null, reference: null, error: "Paywant cannot take subscriptions. Pay another way." };
    }

    try {
        const payment = await prisma.paywantPayment.create({
            data: {
                reference: request.reference,
                kind: request.kind,
                amount: request.amount,
                currency: "TRY",
            },
            select: { number: true },
        });

        const userID = paywantUserId(request.customer.userId);
        const userEmail = request.customer.email ?? `${userID}@paywant.invalid`;
        // Paywant asks for the email here when there is no account name.
        const userAccountName = request.customer.name ?? userEmail;
        const name = request.lines.length === 1
            ? request.lines[0].name
            : request.description || request.lines.map((line) => line.name).join(", ");

        const body = {
            apiKey: config.apiKey,
            hash: paywantRequestHash(config, userAccountName, userEmail, userID),
            userAccountName,
            userEmail,
            userID,
            userIPAddress: await clientIp(),
            proApi: true,
            language: "tr",
            redirect_url: request.successUrl,
            fail_redirect_url: request.cancelUrl,
            callback_url: `${resolveAppUrl()}/api/v1/paywant/callback`,
            productData: {
                name: name.slice(0, 255),
                amount: Math.round(request.amount * 100),
                extraData: payment.number,
                paymentChannel: config.channels,
                commissionType: config.commissionType,
            },
        };

        const response = await fetch(`${PAYWANT_BASE_URL}${PAYWANT_PAYMENT_PATH}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(body),
        });
        const text = await response.text();
        let answer: { status?: boolean; message?: unknown } = {};
        try {
            answer = JSON.parse(text) as typeof answer;
        } catch {
            // Paywant answers some refusals in plain text.
        }

        const url = typeof answer.message === "string" ? answer.message.trim() : "";
        if (!response.ok || answer.status !== true || !url.startsWith("https://")) {
            log.error("[paywant-gateway] Paywant refused to open a payment", {
                reference: request.reference,
                status: response.status,
                answer: text.slice(0, 300),
            });
            return { handled: true, redirectUrl: null, reference: null, error: FAILED };
        }

        return { handled: true, redirectUrl: url, reference: String(payment.number), error: null };
    } catch (error) {
        log.error("[paywant-gateway] could not start a payment", {
            reference: request.reference,
            error: error instanceof Error ? error.message : String(error),
        });
        return { handled: true, redirectUrl: null, reference: null, error: FAILED };
    }
};

export default onPaymentSession;
