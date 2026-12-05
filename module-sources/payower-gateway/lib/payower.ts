/**
 * Talking to Payower.
 *
 * Payower is a layer over Stripe. A payment is a payment intent opened with
 * the account's secret key; the buyer types the card into Stripe's own form on
 * this site, and Payower reports the result on a webhook signed with a secret
 * of its own. A card number never reaches this server.
 *
 * Payower has two ways to try a payment without money. A sandbox key
 * (`pw_sk_sandbox_`) never reaches Stripe: the intent is decided in the same
 * call that opens it. A sandbox account is a real Stripe account in test mode,
 * and behaves like a live one with test cards. Both report `livemode: false`
 * on the webhook, and an order paid that way was paid with nothing. So the
 * operator says which mode the site is in, the default is live, and a live
 * site neither starts a sandbox payment nor acts on a test webhook
 * (`a-payower-webhook-settles-once.test.ts`).
 */
import crypto from "crypto";
import { isAdmin, readSettingStrings } from "@/core/sdk/server";

export const PAYOWER_API = "https://dashboard.payower.com/api/v1";

/** How old a webhook's timestamp may be, in seconds. Payower's own example uses this. */
export const SIGNATURE_TOLERANCE = 300;

export interface PayowerConfig {
    secretKey: string;
    webhookSecret: string;
    /** The operator put the site in test mode: payments here move no money. */
    test: boolean;
    /** A sandbox key, which Payower answers without Stripe. Only in test mode. */
    sandbox: boolean;
    /** Added to the account's name on the buyer's card statement, or empty. */
    statementSuffix: string;
    /** What the checkout calls this method; the operator's words, or Payower. */
    label: string;
    /** The line under that name. */
    description: string;
}

export async function getPayowerConfig(): Promise<PayowerConfig | null> {
    // Through the SDK: both are encrypted at rest and a raw read would hand
    // Payower ciphertext.
    const map = await readSettingStrings(["payower_secret_key", "payower_webhook_secret", "payower_mode", "payower_statement_suffix", "payower_label", "payower_description"]);
    const secretKey = (map.payower_secret_key ?? process.env.PAYOWER_SECRET_KEY ?? "").trim();
    const webhookSecret = (map.payower_webhook_secret ?? process.env.PAYOWER_WEBHOOK_SECRET ?? "").trim();
    // Without the webhook secret a payment could start and never settle.
    if (!secretKey.startsWith("pw_sk_") || !webhookSecret) return null;
    const test = (map.payower_mode ?? "").trim() === "test";
    const sandbox = secretKey.startsWith("pw_sk_sandbox_");
    // A sandbox key on a live site would hand out goods for nothing.
    if (sandbox && !test) return null;
    return {
        secretKey,
        webhookSecret,
        test,
        sandbox,
        statementSuffix: statementSuffix(map.payower_statement_suffix ?? ""),
        // A buyer may not know the processor by name; the operator may name
        // the method by what it takes instead.
        label: (map.payower_label ?? "").slice(0, 60) || "Payower",
        description: (map.payower_description ?? "").slice(0, 160) || "Credit and debit cards",
    };
}

/**
 * One Payower account can take payments for more than one site, and they all
 * carry the account's name on a card statement. The suffix tells them apart.
 * Payower takes at most 22 characters; card networks refuse anything but
 * plain letters, digits and spaces, so the rest is dropped rather than sent.
 */
export function statementSuffix(value: string): string {
    return value.replace(/[^A-Za-z0-9 ]/g, "").trim().slice(0, 22).trim();
}

/**
 * Whether this member may pay with Payower now.
 *
 * A test payment marks an order as paid with no money, so a site in test mode
 * offers Payower to an administrator and to nobody else. Without this, each
 * buyer on a shop that is open while its owner tries the gateway could take
 * goods for nothing.
 */
export async function mayPay(config: PayowerConfig, userId: string | null | undefined): Promise<boolean> {
    if (!config.test) return true;
    return Boolean(userId) && (await isAdmin(userId as string));
}

/** A payment intent, as far as this module reads one. */
export interface PayowerIntent {
    id?: string;
    client_secret?: string | null;
    publishable_key?: string;
    stripe_account_id?: string;
    branding_badge_enabled?: boolean;
    amount?: number;
    currency?: string;
    status?: string;
    last_payment_error?: unknown;
    error?: { message?: string; type?: string };
}

export async function createIntent(
    config: PayowerConfig,
    body: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; intent: PayowerIntent }> {
    const response = await fetch(`${PAYOWER_API}/payment_intents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.secretKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    let intent: PayowerIntent = {};
    try {
        intent = (await response.json()) as PayowerIntent;
    } catch {
        // An answer that is not JSON is a refusal with no reason in it.
    }
    return { ok: response.ok, status: response.status, intent };
}

/**
 * The two halves of a `Payower-Signature` header, `t=<seconds>,v1=<hex>`, or
 * null when it is not one.
 */
export function signatureParts(header: string | null): { timestamp: string; signature: Buffer } | null {
    if (!header) return null;
    const parts = new Map(header.split(",").map((part) => {
        const at = part.indexOf("=");
        return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as const;
    }));
    const timestamp = parts.get("t") ?? "";
    const signature = parts.get("v1") ?? "";
    if (!/^\d+$/.test(timestamp) || !/^([0-9a-f]{2})+$/i.test(signature)) return null;
    return { timestamp, signature: Buffer.from(signature, "hex") };
}

/**
 * What Payower's signature must be. The signed text is
 * `{timestamp}.{raw body}`, so the body must be the bytes as they arrived: a
 * body parsed and written out again can change and no longer match.
 */
export function expectedSignature(rawBody: string, timestamp: string, secret: string): Buffer {
    return crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest();
}

/** A signed event that is too old is a recording of one, played again. */
export function isFresh(timestamp: string, now: number = Math.floor(Date.now() / 1000)): boolean {
    return Math.abs(now - Number(timestamp)) <= SIGNATURE_TOLERANCE;
}

export interface PayowerEvent {
    id?: string;
    type?: string;
    livemode?: boolean;
    data?: {
        id?: string;
        amount?: number;
        currency?: string;
        status?: string;
        payment_intent?: string;
    };
}

/*
 * Amounts in the currency's smallest unit, the way Stripe and so Payower take
 * them. The smallest unit is not always a hundredth: a shop in yen that was
 * multiplied by a hundred charges a hundred times the price on the page. The
 * lists are Stripe's: https://docs.stripe.com/currencies
 */
const ZERO_DECIMAL = new Set([
    "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

function unitsPerMajor(currency: string): number {
    const code = currency.toUpperCase();
    if (ZERO_DECIMAL.has(code)) return 1;
    if (THREE_DECIMAL.has(code)) return 1000;
    return 100;
}

/** Major units to the integer Payower is asked for. */
export function toMinorUnits(amount: number, currency: string): number {
    const units = unitsPerMajor(currency);
    // Stripe refuses a three-decimal amount whose last digit is not zero.
    if (units === 1000) return Math.round(amount * 100) * 10;
    return Math.round(amount * units);
}

/** The integer Payower reports, back to major units. */
export function fromMinorUnits(amount: number, currency: string): number {
    return amount / unitsPerMajor(currency);
}

/**
 * The test cards a sandbox payment may be tried with. They are Stripe's
 * published test numbers. The buyer picks one by name and never types a
 * number, so a real card cannot be sent through this server by mistake.
 */
export const SANDBOX_CARDS = {
    success: "4242424242424242",
    declined: "4000000000000002",
    insufficient: "4000000000009995",
} as const;

export type SandboxCard = keyof typeof SANDBOX_CARDS;

/** Why a sandbox payment was declined, when Payower said. */
export function declineReason(intent: PayowerIntent): string | null {
    const error = intent.last_payment_error;
    if (typeof error === "string" && error.trim()) return error.trim();
    if (error && typeof error === "object") {
        const message = (error as { message?: unknown }).message;
        if (typeof message === "string" && message.trim()) return message.trim();
    }
    return null;
}
