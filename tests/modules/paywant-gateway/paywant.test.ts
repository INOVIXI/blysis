// @vitest-environment node
/**
 * Paywant's two signatures and the numbers it insists on.
 *
 * Both signatures are one recipe, a base64 HMAC-SHA256 keyed by the API
 * secret over `|`-joined fields with the API key appended. The expected values
 * below were computed outside this code, from the PHP in Paywant's own
 * documentation, with the sample key and secret it prints.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/core/sdk/server", () => ({ readSettingStrings: async () => ({}) }));

const { paywantRequestHash, paywantNotificationHash, paywantUserId, paidAmount } = await import(
    "@/modules/paywant-gateway/lib/paywant"
);

const config = { apiKey: "0000-PAY-WANT-0000000-0000", apiSecret: "000000000000" };

describe("the payment request signature", () => {
    it("matches Paywant's documented recipe: account name, email, user id, then the API key", () => {
        expect(paywantRequestHash(config, "aliveli4950", "alivelimert@address.tdl", 1101810))
            .toBe("OlYNG5AzvGP9wZrL8nQmuRCBc3WjTodyBWMFu/E+bAE=");
    });

    it("changes when any signed field changes", () => {
        const base = paywantRequestHash(config, "a", "a@b.c", 1);
        expect(paywantRequestHash(config, "b", "a@b.c", 1)).not.toBe(base);
        expect(paywantRequestHash(config, "a", "a@b.cd", 1)).not.toBe(base);
        expect(paywantRequestHash(config, "a", "a@b.c", 2)).not.toBe(base);
    });
});

describe("the notification signature", () => {
    it("matches Paywant's documented recipe over the eight fields in order", () => {
        expect(paywantNotificationHash(config, {
            transactionID: "T123", extraData: "42", userID: "1101810", userAccountName: "aliveli4950",
            status: "100", paymentChannel: "2", paymentTotal: "125.00", netProfit: "118.75",
        })).toBe("zOUF0Gjn5fQ02PEaXpUgq8L/jOEWeyOdAA4XIaoaMdY=");
    });

    it("is not the same when the secret is wrong, so a forged notification fails", () => {
        const fields = { transactionID: "T", extraData: "1", userID: "1", userAccountName: "a", status: "100", paymentChannel: "2", paymentTotal: "1", netProfit: "1" };
        expect(paywantNotificationHash({ ...config, apiSecret: "guess" }, fields)).not.toBe(paywantNotificationHash(config, fields));
    });
});

describe("the user id Paywant keeps", () => {
    it("is the same integer for the same member, inside a signed 32-bit column", () => {
        const id = paywantUserId("cmx3sg7eb00011kqdmx8zygr7");
        expect(id).toBe(paywantUserId("cmx3sg7eb00011kqdmx8zygr7"));
        expect(Number.isInteger(id)).toBe(true);
        expect(id).toBeGreaterThan(0);
        expect(id).toBeLessThan(2147483647);
    });

    it("is 1 for a buyer with no account", () => {
        expect(paywantUserId(null)).toBe(1);
    });
});

describe("the amount paid", () => {
    it("reads lira as lira and kuruş as lira, by the amount the session was opened for", () => {
        expect(paidAmount("125.00", 125)).toBe(125);
        expect(paidAmount("12500", 125)).toBe(125);
        expect(paidAmount("125,00", 125)).toBe(125);
    });

    it("hands on a total that matches neither, for the store to refuse if it is short", () => {
        expect(paidAmount("50", 125)).toBe(50);
        expect(paidAmount("x", 125)).toBeNull();
    });
});
