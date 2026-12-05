// @vitest-environment node
/**
 * A Payower webhook settles its payment once, and only a signed, live one.
 *
 * Payower names a payment by its intent id and nothing else, sends an event
 * again until it reads a 2xx, and sends every payment on the account to every
 * endpoint: also one another site opened, and one a sandbox key made up.
 * These run the route with Payower's documented signature.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";

interface Row { id: string; reference: string; kind: string; currency: string; status: string; intentId: string | null }
const rows: Row[] = [];
const settings: Record<string, string> = {};
const filters = vi.fn(async (name: string, initial: unknown) =>
    name === "payment.settled" || name === "payment.refunded" ? { handled: true, duplicate: false, error: null } : initial,
);

vi.mock("@/core/sdk/server", () => ({
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    readSettingStrings: async () => settings,
    isAdmin: async () => false,
    prisma: {
        payowerPayment: {
            findUnique: async ({ where }: { where: { intentId: string } }) => rows.find((r) => r.intentId === where.intentId) ?? null,
            update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
                const row = rows.find((r) => r.id === where.id);
                if (row) Object.assign(row, data);
                return row;
            },
        },
    },
}));
vi.mock("@/core/sdk", () => ({ applyFiltersAsync: filters }));

const { POST } = await import("../../../module-sources/payower-gateway/api/webhook/route");

function send(event: unknown, options: { secret?: string; age?: number } = {}) {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000) - (options.age ?? 0);
    const v1 = crypto.createHmac("sha256", options.secret ?? "whsec").update(`${timestamp}.${body}`).digest("hex");
    return POST(new Request("http://site/api/v1/payower/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Payower-Signature": `t=${timestamp},v1=${v1}` },
        body,
    }) as never);
}

const paid = {
    id: "evt_1",
    type: "payment_intent.succeeded",
    livemode: true,
    data: { id: "pi_1", amount: 12500, currency: "try", status: "succeeded" },
};
const settledCalls = () => filters.mock.calls.filter(([name]) => name === "payment.settled");

beforeEach(() => {
    rows.length = 0;
    rows.push({ id: "p1", reference: "order_abc", kind: "order", currency: "TRY", status: "PENDING", intentId: "pi_1" });
    for (const key of Object.keys(settings)) delete settings[key];
    Object.assign(settings, { payower_secret_key: "pw_sk_live_x", payower_webhook_secret: "whsec" });
    filters.mockClear();
});

describe("a Payower webhook", () => {
    it("settles the order its intent was opened for, in major units", async () => {
        const res = await send(paid);
        expect(res.status).toBe(200);
        expect(settledCalls()).toHaveLength(1);
        expect(settledCalls()[0][2]).toMatchObject({ reference: "order_abc", provider: "payower", providerRef: "pi_1", amount: 125, currency: "TRY" });
        expect(rows[0].status).toBe("SETTLED");
    });

    it("settles nothing the second time Payower sends it, and still answers 200", async () => {
        await send(paid);
        const again = await send(paid);
        expect(again.status).toBe(200);
        expect(settledCalls()).toHaveLength(1);
    });

    it("settles nothing when the signature was made with another secret", async () => {
        const res = await send(paid, { secret: "guess" });
        expect(res.status).toBe(400);
        expect(filters).not.toHaveBeenCalled();
        expect(rows[0].status).toBe("PENDING");
    });

    it("settles nothing from a signed event that is played again later", async () => {
        const res = await send(paid, { age: 3600 });
        expect(res.status).toBe(400);
        expect(filters).not.toHaveBeenCalled();
    });

    it("refuses a test event on a site that takes real money", async () => {
        const res = await send({ ...paid, livemode: false });
        expect(res.status).toBe(400);
        expect(filters).not.toHaveBeenCalled();
        expect(rows[0].status).toBe("PENDING");
    });

    it("acts on a test event once the operator has put the site in test mode", async () => {
        settings.payower_mode = "test";
        const res = await send({ ...paid, livemode: false });
        expect(res.status).toBe(200);
        expect(rows[0].status).toBe("SETTLED");
    });

    it("answers 200 and settles nothing for a payment another site on the account opened", async () => {
        const res = await send({ ...paid, data: { ...paid.data, id: "pi_other_site" } });
        expect(res.status).toBe(200);
        expect(filters).not.toHaveBeenCalled();
    });

    it("asks Payower to send it again when the store could not record the payment", async () => {
        filters.mockImplementationOnce(async () => ({ handled: false, duplicate: false, error: "settlement failed" }));
        const res = await send(paid);
        expect(res.status).toBe(500);
        expect(rows[0].status).toBe("PENDING");
    });

    it("leaves the payment open when a card was declined, so the buyer can try another", async () => {
        const res = await send({ ...paid, type: "payment_intent.payment_failed" });
        expect(res.status).toBe(200);
        expect(filters).not.toHaveBeenCalled();
        expect(rows[0].status).toBe("PENDING");
    });

    it("reports a refund that went through, and not one that is still pending", async () => {
        await send({ id: "evt_2", type: "refund.created", livemode: true, data: { id: "re_1", payment_intent: "pi_1", status: "pending" } });
        expect(filters).not.toHaveBeenCalled();

        await send({ id: "evt_3", type: "refund.updated", livemode: true, data: { id: "re_1", payment_intent: "pi_1", status: "succeeded" } });
        expect(filters.mock.calls.map(([name, , event]) => [name, event])).toEqual([
            ["payment.refunded", { provider: "payower", providerRef: "pi_1", amount: null }],
        ]);
    });

    it("answers 503 while the site has no webhook secret, rather than trusting anybody", async () => {
        delete settings.payower_webhook_secret;
        const res = await send(paid);
        expect(res.status).toBe(503);
        expect(filters).not.toHaveBeenCalled();
    });
});
