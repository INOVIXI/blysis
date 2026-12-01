/**
 * Where Paywant reports a payment. Paywant posts a form and reads the body of
 * the answer: anything but "OK" is sent again.
 *
 * The notification is signed with this site's API secret, so it is checked
 * here, in constant time, before anything reads it; what a verified one does
 * is in `lib/notify.ts`.
 */
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { log } from "@/core/sdk/server";
import { handleNotification } from "../../lib/notify";
import { getPaywantConfig, paywantNotificationHash, type PaywantNotification } from "../../lib/paywant";

export const dynamic = "force-dynamic";

function text(body: string, status: number): NextResponse {
    return new NextResponse(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

export async function POST(request: NextRequest) {
    const config = await getPaywantConfig();
    if (!config) return text("PAYWANT_NOT_CONFIGURED", 503);

    let form: FormData;
    try {
        form = await request.formData();
    } catch {
        return text("BAD_REQUEST", 400);
    }
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const notification: PaywantNotification = {
        transactionID: field("transactionID"),
        extraData: field("extraData"),
        userID: field("userID"),
        userAccountName: field("userAccountName"),
        status: field("status"),
        paymentChannel: field("paymentChannel"),
        paymentTotal: field("paymentTotal"),
        netProfit: field("netProfit"),
        hash: String(form.get("hash") ?? ""),
    };
    if (!notification.transactionID || !notification.extraData || !notification.status || !notification.hash) {
        return text("BAD_REQUEST", 400);
    }

    const expected = Buffer.from(paywantNotificationHash(config, notification), "utf8");
    const received = Buffer.from(notification.hash, "utf8");
    if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
        log.error("[paywant-gateway] a notification arrived with a hash that does not verify", { transactionID: notification.transactionID });
        return text("BAD_HASH", 400);
    }

    const answer = await handleNotification(notification);
    return text(answer.body, answer.status);
}
