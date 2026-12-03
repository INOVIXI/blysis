// @vitest-environment node
/**
 * A payment method takes nothing below the minimum its operator gave it.
 *
 * A processor's flat fee can be most of a small payment, so an operator sets
 * the smallest order a method takes, per method, beside its fee. The limit is
 * read against what is being bought, before the method's own fee, and the
 * checkout and the top-up refuse the same way.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFeeTable, shortOfMinimum } from "@/modules/store/lib/payment-fee";

let stored: unknown = null;
vi.mock("@/core/sdk/server", () => ({
    prisma: { setting: { findUnique: async () => (stored === null ? null : { value: stored }) } },
}));
vi.mock("@/core/sdk", () => ({ applyFiltersAsync: async (_name: string, initial: unknown) => initial }));

const { minimumNotReached } = await import("@/modules/store/lib/payment-fee-server");

beforeEach(() => { stored = null; });

describe("the smallest payment a method takes", () => {
    it("refuses an order below it and takes one that reaches it", () => {
        expect(shortOfMinimum({ minimum: 50 }, 49.99)).toBe(50);
        expect(shortOfMinimum({ minimum: 50 }, 50)).toBeNull();
        expect(shortOfMinimum({ minimum: 50 }, 120)).toBeNull();
    });

    it("takes anything when no minimum was set", () => {
        expect(shortOfMinimum({ minimum: 0 }, 0.5)).toBeNull();
        expect(shortOfMinimum(undefined, 0.5)).toBeNull();
        expect(shortOfMinimum({ minimum: null }, 0.5)).toBeNull();
    });

    it("does not fail a payment of exactly the minimum over a rounding error", () => {
        expect(shortOfMinimum({ minimum: 0.3 }, 0.1 + 0.2)).toBeNull();
    });

    it("reads a row saved before methods had a minimum as having none", () => {
        const table = readFeeTable({ payower: { passOn: true, percent: 5, fixed: 0.3, fixedCurrency: "USD" } });
        expect(table.payower.minimum).toBe(0);
        expect(readFeeTable({ payower: { passOn: false, minimum: "abc" } }).payower.minimum).toBe(0);
        expect(readFeeTable({ payower: { passOn: false, minimum: -5 } }).payower.minimum).toBe(0);
    });

    it("stands whether or not the method's fee is passed on", () => {
        const table = readFeeTable({ payower: { passOn: false, percent: 0, fixed: 0, fixedCurrency: null, minimum: 50 } });
        expect(shortOfMinimum(table.payower, 20)).toBe(50);
    });
});

describe("the refusal a too-small payment gets", () => {
    it("names the method's minimum, for the method that has one only", async () => {
        stored = { payower: { passOn: true, percent: 5, fixed: 0.3, fixedCurrency: "USD", minimum: 50 } };
        expect(await minimumNotReached("payower", 30)).toBe(50);
        expect(await minimumNotReached("payower", 50)).toBeNull();
        expect(await minimumNotReached("paywant", 30)).toBeNull();
    });

    it("refuses nothing on a shop that never opened the fee screen", async () => {
        expect(await minimumNotReached("payower", 1)).toBeNull();
    });
});
