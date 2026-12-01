/**
 * Talking to Paywant.
 *
 * Paywant checks two signatures, both a base64 HMAC-SHA256 keyed by the API
 * secret over a `|`-joined string with the API key appended: one when a
 * payment is opened (account name, email, user id) and one on every payment
 * notification (transaction, extra data, user, account name, status, channel,
 * total, net). Both recipes live here, because a payment that never opens and
 * a notification accepted from anyone are the same bug.
 *
 * Paywant takes only integers for its user id and its `extraData`, the one
 * field it hands back with the notification. The store's references are
 * cuids, so every payment gets a row in `PaywantPayment` whose
 * autoincrementing `number` travels as `extraData` and finds the reference
 * again (`a-paywant-notification-settles-once.test.ts`).
 */
import crypto from "crypto";
import { readSettingStrings } from "@/core/sdk/server";

export const PAYWANT_BASE_URL = "https://secure.paywant.com";
export const PAYWANT_PAYMENT_PATH = "/payment/token";

/** The status Paywant reports for money that arrived. It notifies nothing else. */
export const PAYWANT_PAID = "100";

/**
 * Who carries Paywant's own commission: 1 the shop, 2 part of it the buyer,
 * 3 all of it the buyer. The site passes its fee on through the store's
 * payment-method fee instead, so the default leaves Paywant's with the shop.
 */
const COMMISSION_TYPES = new Set(["1", "2", "3"]);

/** Paywant's payment channels: 0 every channel the store has, or a list such as "2,3". */
const CHANNELS = /^\d+(,\d+)*$/;

export interface PaywantConfig {
    apiKey: string;
    apiSecret: string;
    channels: string;
    commissionType: number;
}

export async function getPaywantConfig(): Promise<PaywantConfig | null> {
    // Through the SDK: the secret is encrypted at rest and a raw read would
    // hand Paywant ciphertext.
    const map = await readSettingStrings([
        "paywant_api_key",
        "paywant_api_secret",
        "paywant_payment_channels",
        "paywant_commission_type",
    ]);
    const apiKey = (map.paywant_api_key ?? process.env.PAYWANT_API_KEY ?? "").trim();
    const apiSecret = (map.paywant_api_secret ?? process.env.PAYWANT_API_SECRET ?? "").trim();
    if (!apiKey || !apiSecret) return null;

    const channels = (map.paywant_payment_channels ?? "").replace(/\s+/g, "");
    const commission = (map.paywant_commission_type ?? "").trim();
    return {
        apiKey,
        apiSecret,
        channels: CHANNELS.test(channels) ? channels : "0",
        commissionType: COMMISSION_TYPES.has(commission) ? Number(commission) : 1,
    };
}

export async function isPaywantConfigured(): Promise<boolean> {
    return (await getPaywantConfig()) !== null;
}

function sign(config: Pick<PaywantConfig, "apiKey" | "apiSecret">, parts: string[]): string {
    return crypto.createHmac("sha256", config.apiSecret).update(parts.join("|") + config.apiKey).digest("base64");
}

/** The signature on a payment request: `userAccountName|userEmail|userID` + API key. */
export function paywantRequestHash(
    config: Pick<PaywantConfig, "apiKey" | "apiSecret">,
    userAccountName: string,
    userEmail: string,
    userID: number,
): string {
    return sign(config, [userAccountName, userEmail, String(userID)]);
}

/** The fields of a payment notification, as Paywant posts them. */
export interface PaywantNotification {
    transactionID: string;
    extraData: string;
    userID: string;
    userAccountName: string;
    status: string;
    paymentChannel: string;
    paymentTotal: string;
    netProfit: string;
    hash: string;
}

/** The signature Paywant puts on a notification, over its fields in this order. */
export function paywantNotificationHash(
    config: Pick<PaywantConfig, "apiKey" | "apiSecret">,
    n: Omit<PaywantNotification, "hash">,
): string {
    return sign(config, [
        n.transactionID, n.extraData, n.userID, n.userAccountName, n.status, n.paymentChannel, n.paymentTotal, n.netProfit,
    ]);
}

/**
 * The integer Paywant keeps as the buyer's "immutable id": the same member
 * always gets the same number, and it fits a signed 32-bit column, which is
 * the narrowest Paywant has documented. A buyer with no account gets 1.
 */
export function paywantUserId(userId: string | null): number {
    if (!userId) return 1;
    const n = parseInt(crypto.createHash("sha256").update(userId).digest("hex").slice(0, 8), 16) % 2147483647;
    return n === 0 ? 1 : n;
}

/**
 * What the buyer paid, in lira. Paywant's documentation does not name the unit
 * of `paymentTotal`, and the request side takes kuruş (`amount` x 100), so the
 * amount the session was opened for decides which one this is. A total that
 * matches neither is returned as it came, and the store refuses it if it is
 * short.
 */
export function paidAmount(paymentTotal: string, expected: number): number | null {
    const total = Number(paymentTotal.replace(",", "."));
    if (!Number.isFinite(total)) return null;
    if (Math.abs(total - expected) < 0.01) return total;
    if (Math.abs(total / 100 - expected) < 0.01) return total / 100;
    return total;
}
