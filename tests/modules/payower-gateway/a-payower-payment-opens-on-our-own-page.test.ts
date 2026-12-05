// @vitest-environment node
/**
 * A checkout that picks Payower ends on this site's own card page, with the
 * intent already on record.
 *
 * The webhook names a payment by its intent id only, so the id has to be on
 * the row before the buyer can pay. A sandbox key is the exception: Payower
 * decides a sandbox intent in the call that opens it, so none is opened until
 * the buyer picks a test card, and that card is one of Stripe's by name.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
    id: string; reference: string; kind: string; userId: string | null; amount: number; currency: string; status: string;
    sandbox: boolean; intentId: string | null; clientSecret: string | null; publishableKey: string | null;
    stripeAccountId: string | null; badge: boolean; successUrl: string; cancelUrl: string;
}
const rows: Row[] = [];
const settings: Record<string, string> = {};
let viewer: string | null = "user_1";
const admins = new Set<string>();
const filters = vi.fn(async (name: string, initial: unknown) =>
    name === "payment.settled" ? { handled: true, duplicate: false, error: null } : initial,
);
const payower = vi.fn();

let address: string | null = "203.0.113.9";
vi.mock("next/headers", () => ({
    headers: async () => {
        if (address === null) throw new Error("no request");
        return new Headers({ "x-forwarded-for": address });
    },
}));
vi.mock("@/core/sdk/server", () => ({
    getClientIP: (headers: Headers) => headers.get("x-forwarded-for") ?? "unknown",
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    readSettingStrings: async () => settings,
    isAdmin: async (id: string) => admins.has(id),
    readJsonBody: async (request: Request) => request.json(),
    resolveAppUrl: () => "https://shop.example",
    prisma: {
        payowerPayment: {
            create: async ({ data }: { data: Partial<Row> }) => {
                const row = {
                    id: `pay_${rows.length + 1}`, status: "PENDING", intentId: null, clientSecret: null, publishableKey: null,
                    stripeAccountId: null, badge: false, sandbox: false, userId: null, ...data,
                } as Row;
                rows.push(row);
                return row;
            },
            findUnique: async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null,
            update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
                const row = rows.find((r) => r.id === where.id);
                if (row) Object.assign(row, data);
                return row;
            },
        },
    },
}));
vi.mock("@/core/sdk", () => ({ applyFiltersAsync: filters }));
vi.mock("@/core/sdk/auth", () => ({ auth: async () => (viewer ? { user: { id: viewer } } : null) }));

const { default: onPaymentSession } = await import("../../../module-sources/payower-gateway/hooks/on-payment-session");
const { default: onPaymentProviders } = await import("../../../module-sources/payower-gateway/hooks/on-payment-providers");
const route = await import("../../../module-sources/payower-gateway/api/payment/[id]/route");
const { statementSuffix, toMinorUnits, fromMinorUnits } = await import("../../../module-sources/payower-gateway/lib/payower");

const UNHANDLED = { handled: false, redirectUrl: null, reference: null, error: null };
const request = {
    provider: "payower", kind: "order" as const, reference: "order_abc", amount: 125, currency: "TRY",
    description: "VIP", lines: [{ name: "VIP", quantity: 1, unitAmount: 125 }],
    successUrl: "https://shop.example/store/order-success", cancelUrl: "https://shop.example/store/cart",
    customer: { userId: "user_1", email: "steve@example.com", name: "Steve" }, metadata: {},
};
const open = (overrides: Record<string, unknown> = {}) =>
    onPaymentSession(UNHANDLED, { ...request, ...overrides } as never, undefined as never);
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const intent = { id: "pi_1", client_secret: "pi_1_secret_x", publishable_key: "pk_live_x", stripe_account_id: "acct_1", branding_badge_enabled: true };
const sent = () => JSON.parse(String(payower.mock.calls[0][1].body)) as Record<string, unknown>;
const tryCard = (id: string, card: string) =>
    route.POST(new Request("http://site", { method: "POST", body: JSON.stringify({ card }) }), { params: Promise.resolve({ id }) });

beforeEach(() => {
    rows.length = 0;
    viewer = "user_1";
    address = "203.0.113.9";
    admins.clear();
    for (const key of Object.keys(settings)) delete settings[key];
    Object.assign(settings, { payower_secret_key: "pw_sk_live_x", payower_webhook_secret: "whsec" });
    filters.mockClear();
    payower.mockReset();
    vi.stubGlobal("fetch", payower);
});

describe("a checkout that picks Payower", () => {
    it("is not offered while the webhook secret is missing", async () => {
        delete settings.payower_webhook_secret;
        expect(await onPaymentProviders([], { currency: "TRY" } as never, undefined as never)).toEqual([]);
        settings.payower_webhook_secret = "whsec";
        expect((await onPaymentProviders([], { currency: "TRY" } as never, undefined as never)).map((p) => p.id)).toEqual(["payower"]);
    });

    it("is listed under the name the operator gave it, and as Payower when they gave none", async () => {
        const listed = async () => (await onPaymentProviders([], { currency: "TRY" } as never, undefined as never))[0];
        expect(await listed()).toMatchObject({ id: "payower", label: "Payower", description: "Credit and debit cards" });

        Object.assign(settings, { payower_label: "Kredi ve banka kartı", payower_description: "Komisyon %5 + 0,30 USD" });
        expect(await listed()).toMatchObject({ id: "payower", label: "Kredi ve banka kartı", description: "Komisyon %5 + 0,30 USD" });
    });

    it("opens an intent for the order's amount and sends the buyer to this site's card page", async () => {
        payower.mockResolvedValueOnce(answer(200, intent));
        const result = await open();

        expect(payower.mock.calls[0][0]).toBe("https://dashboard.payower.com/api/v1/payment_intents");
        expect(payower.mock.calls[0][1].headers.Authorization).toBe("Bearer pw_sk_live_x");
        expect(sent()).toMatchObject({ amount: 12500, currency: "try", customer_email: "steve@example.com" });
        expect(result).toEqual({ handled: true, redirectUrl: "https://shop.example/payower/pay?p=pay_1", reference: "pi_1", error: null });
        expect(rows[0]).toMatchObject({ reference: "order_abc", userId: "user_1", intentId: "pi_1", clientSecret: "pi_1_secret_x", badge: true });
    });

    it("names the site on the card statement when the account serves more than one", async () => {
        settings.payower_statement_suffix = "Poena-Saga #1 ";
        payower.mockResolvedValueOnce(answer(200, intent));
        await open();
        expect(sent().statement_descriptor_suffix).toBe("PoenaSaga 1");
    });

    it("tells the buyer the payment did not start when Payower refuses, and sends them nowhere", async () => {
        payower.mockResolvedValueOnce(answer(400, { error: { message: "amount must be at least 100 (1.00)", type: "invalid_request_error" } }));
        const result = await open({ amount: 0.5 });
        expect(result.handled).toBe(true);
        expect(result.redirectUrl).toBeNull();
        expect(result.error).toBeTruthy();
    });

    it("writes who is paying and from where on the intent, because Payower sees only this server", async () => {
        payower.mockResolvedValueOnce(answer(200, intent));
        await open();
        expect(sent().metadata).toEqual({ reference: "order_abc", kind: "order", user_id: "user_1", buyer_ip: "203.0.113.9" });
    });

    it("opens the payment without an address when no request says one", async () => {
        address = null;
        payower.mockResolvedValueOnce(answer(200, intent));
        const result = await open();
        expect(sent().metadata).toEqual({ reference: "order_abc", kind: "order", user_id: "user_1" });
        expect(result.reference).toBe("pi_1");
    });

    it("tells a buyer Payower will not serve to pay another way, not to try again", async () => {
        payower.mockResolvedValueOnce(answer(403, { error: { message: "Could not create the payment intent." } }));
        const refused = await open();
        payower.mockResolvedValueOnce(answer(500, {}));
        const broken = await open();
        expect(refused).toMatchObject({ handled: true, redirectUrl: null });
        expect(refused.error).toMatch(/another way/);
        expect(broken.error).toMatch(/Try again/);
    });

    it("does not charge once for something sold as a plan", async () => {
        const result = await open({ recurring: { interval: "month", intervalCount: 1, productId: "prod_1" } });
        expect(result.redirectUrl).toBeNull();
        expect(payower).not.toHaveBeenCalled();
    });

    it("shows the card page's details to the buyer and to nobody else", async () => {
        payower.mockResolvedValueOnce(answer(200, intent));
        await open();
        const mine = await route.GET(new Request("http://site"), { params: Promise.resolve({ id: "pay_1" }) });
        expect((await mine.json()).payment).toMatchObject({ amount: 125, currency: "TRY", clientSecret: "pi_1_secret_x", sandbox: false });

        viewer = "user_2";
        const theirs = await route.GET(new Request("http://site"), { params: Promise.resolve({ id: "pay_1" }) });
        expect(theirs.status).toBe(404);
    });
});

describe("a payment on a sandbox key", () => {
    beforeEach(() => {
        Object.assign(settings, { payower_secret_key: "pw_sk_sandbox_x", payower_mode: "test" });
        admins.add("user_1");
    });

    it("is offered to an administrator only, so a buyer on an open shop cannot pay with nothing", async () => {
        const offered = async () => (await onPaymentProviders([], { currency: "TRY" } as never, undefined as never)).map((p) => p.id);
        expect(await offered()).toEqual(["payower"]);

        admins.clear();
        expect(await offered()).toEqual([]);
        expect((await open()).handled).toBe(false);
        expect(rows).toHaveLength(0);

        viewer = null;
        expect(await offered()).toEqual([]);
        expect((await open({ customer: { userId: null, email: null, name: null } })).handled).toBe(false);
    });

    it("refuses the trial once the member is no longer an administrator", async () => {
        await open();
        admins.clear();
        const res = await tryCard("pay_1", "success");
        expect(res.status).toBe(400);
        expect(payower).not.toHaveBeenCalled();
        expect(filters).not.toHaveBeenCalled();
    });

    it("is not offered on a site left in live mode, where it would hand goods out for nothing", async () => {
        settings.payower_mode = "live";
        expect(await onPaymentProviders([], { currency: "TRY" } as never, undefined as never)).toEqual([]);
        expect((await open()).handled).toBe(false);
    });

    it("opens no intent until the buyer picks a test card", async () => {
        const result = await open();
        expect(payower).not.toHaveBeenCalled();
        expect(result.redirectUrl).toBe("https://shop.example/payower/pay?p=pay_1");
        expect(rows[0]).toMatchObject({ test: true, sandbox: true, intentId: null });
    });

    it("settles the order when Payower accepts the test card", async () => {
        await open();
        payower.mockResolvedValueOnce(answer(200, { id: "pi_sb", client_secret: null, amount: 12500, currency: "try", status: "succeeded" }));
        const res = await tryCard("pay_1", "success");

        expect(sent()).toMatchObject({ amount: 12500, currency: "try", card: { number: "4242424242424242" } });
        expect(await res.json()).toEqual({ paid: true });
        expect(filters.mock.calls[0][2]).toMatchObject({ reference: "order_abc", providerRef: "pi_sb", amount: 125, currency: "TRY" });
        expect(rows[0]).toMatchObject({ status: "SETTLED", intentId: "pi_sb" });
    });

    it("settles nothing when the test card is declined", async () => {
        await open();
        payower.mockResolvedValueOnce(answer(200, { id: "pi_sb", status: "requires_payment_method", last_payment_error: { message: "Your card has insufficient funds." } }));
        const res = await tryCard("pay_1", "insufficient");
        expect(await res.json()).toEqual({ paid: false });
        expect(filters).not.toHaveBeenCalled();
        expect(rows[0].status).toBe("PENDING");
    });

    it("takes a card by name only, so a real number cannot be sent through", async () => {
        await open();
        const res = await tryCard("pay_1", "4111111111111111");
        expect(res.status).toBe(400);
        expect(payower).not.toHaveBeenCalled();
    });

    it("refuses the trial for a payment that was opened with a live key", async () => {
        Object.assign(settings, { payower_secret_key: "pw_sk_live_x", payower_mode: "live" });
        payower.mockResolvedValueOnce(answer(200, intent));
        await open();
        payower.mockClear();
        Object.assign(settings, { payower_secret_key: "pw_sk_sandbox_x", payower_mode: "test" });

        const res = await tryCard("pay_1", "success");
        expect(res.status).toBe(400);
        expect(payower).not.toHaveBeenCalled();
        expect(filters).not.toHaveBeenCalled();
    });
});

describe("what Payower is told and tells", () => {
    it("does not turn a yen into a hundred", () => {
        expect(toMinorUnits(500, "JPY")).toBe(500);
        expect(fromMinorUnits(500, "jpy")).toBe(500);
        expect(toMinorUnits(19.99, "USD")).toBe(1999);
        expect(toMinorUnits(1.234, "KWD")).toBe(1230);
    });

    it("keeps a statement suffix to what a card network prints", () => {
        expect(statementSuffix("  Vanilya.XYZ sunucu mağazası ve daha fazlası ")).toBe("VanilyaXYZ sunucu maaz");
        expect(statementSuffix("")).toBe("");
    });
});
