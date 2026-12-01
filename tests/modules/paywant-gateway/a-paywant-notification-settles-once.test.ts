// @vitest-environment node
/**
 * A Paywant notification settles its payment once, and only a signed one.
 *
 * Paywant repeats a notification until it reads "OK" and may send one twice
 * on its own; it identifies the payment only by the integer it was given as
 * `extraData`. These run the route with Paywant's documented signature.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";

interface Row { id: string; number: number; reference: string; kind: string; amount: number; currency: string; status: string; transactionId: string | null }
const rows: Row[] = [];
const filters = vi.fn(async (name: string, initial: unknown) =>
    name === "payment.settled" || name === "payment.voided" ? { handled: true, duplicate: false, error: null } : initial,
);

vi.mock("@/core/sdk/server", () => ({
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    readSettingStrings: async () => ({ paywant_api_key: "KEY", paywant_api_secret: "SECRET" }),
    prisma: {
        paywantPayment: {
            findUnique: async ({ where }: { where: { number: number } }) => rows.find((r) => r.number === where.number) ?? null,
            update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
                const row = rows.find((r) => r.id === where.id);
                if (row) Object.assign(row, data);
                return row;
            },
        },
    },
}));
vi.mock("@/core/sdk", () => ({ applyFiltersAsync: filters }));

const { POST } = await import("../../../module-sources/paywant-gateway/api/callback/route");

function notify(fields: Record<string, string>, secret = "SECRET") {
    const order = ["transactionID", "extraData", "userID", "userAccountName", "status", "paymentChannel", "paymentTotal", "netProfit"];
    const hash = crypto.createHmac("sha256", secret).update(order.map((k) => fields[k]).join("|") + "KEY").digest("base64");
    const body = new URLSearchParams({ ...fields, hash });
    return POST(new Request("http://site/api/v1/paywant/callback", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
    }) as never);
}

const paid = { transactionID: "PW1", extraData: "7", userID: "55", userAccountName: "Steve", status: "100", paymentChannel: "2", paymentTotal: "125.00", netProfit: "118.75" };

beforeEach(() => {
    rows.length = 0;
    rows.push({ id: "p1", number: 7, reference: "order_abc", kind: "order", amount: 125, currency: "TRY", status: "PENDING", transactionId: null });
    filters.mockClear();
});

describe("a Paywant notification", () => {
    it("settles the order it was opened for, by the number it carries, and answers OK", async () => {
        const res = await notify(paid);
        expect(await res.text()).toBe("OK");
        const settled = filters.mock.calls.filter(([name]) => name === "payment.settled");
        expect(settled).toHaveLength(1);
        expect(settled[0][2]).toMatchObject({ reference: "order_abc", provider: "paywant", providerRef: "PW1", amount: 125, currency: "TRY" });
        expect(rows[0]).toMatchObject({ status: "SETTLED", transactionId: "PW1" });
    });

    it("settles nothing the second time Paywant sends it, and still answers OK", async () => {
        await notify(paid);
        const again = await notify(paid);
        expect(await again.text()).toBe("OK");
        expect(filters.mock.calls.filter(([name]) => name === "payment.settled")).toHaveLength(1);
    });

    it("settles nothing when the hash was made with another secret", async () => {
        const res = await notify(paid, "GUESS");
        expect(res.status).toBe(400);
        expect(filters).not.toHaveBeenCalled();
        expect(rows[0].status).toBe("PENDING");
    });

    it("answers OK and settles nothing for a number this site never handed out", async () => {
        const res = await notify({ ...paid, extraData: "999" });
        expect(await res.text()).toBe("OK");
        expect(filters).not.toHaveBeenCalled();
    });

    it("asks Paywant to send it again when the store could not record the payment", async () => {
        filters.mockImplementationOnce(async () => ({ handled: false, duplicate: false, error: "settlement failed" }));
        const res = await notify(paid);
        expect(res.status).toBe(500);
        expect(rows[0].status).toBe("PENDING");
    });

    it("voids the payment for any status but 100", async () => {
        await notify({ ...paid, status: "101" });
        expect(filters.mock.calls.map(([name]) => name)).toEqual(["payment.voided"]);
        expect(rows[0].status).toBe("VOIDED");
    });
});
