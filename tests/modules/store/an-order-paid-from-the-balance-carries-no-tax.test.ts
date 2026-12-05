// @vitest-environment node
/**
 * An order paid from the credit balance carries no tax.
 *
 * It used to: a balance was taxed when it was spent, so a member who loaded
 * 100 and picked a 100-credit product was asked for 120 and sent back to load
 * more. Tax is now charged where the money is collected, on the top-up a
 * gateway takes (`a-top-up-is-taxed-where-the-money-is-taken.test.ts`), and
 * spending the balance adds none, in a shop that takes only credits and in one
 * that also takes a gateway. The order still says why it has no tax, for the
 * operator reading it and for an invoice. An order sent to a gateway is
 * charged as it always was.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { balanceTaxAnswer, readTaxRecord, taxRecord, taxReasonText } from "@/modules/store/lib/tax";

const settings = { current: {} as Record<string, unknown> };
const balance = { current: 100 };
const taxModule = { current: null as StoreTaxAnswer | null };
const billingAsked: unknown[] = [];
const billingRequiredFor = { current: (_context: { paidFromBalance: boolean }) => false };

interface Placed {
    tax: number;
    total: number;
    metadata: { tax: StoreTaxRecord };
}
const creditOrder = vi.fn(async (_tx: unknown, _input: Placed) => ({ id: "o1", orderNumber: "ORD-1" }));
const orderCreate = vi.fn(async (_args: { data: Placed }) => ({ id: "o1", orderNumber: "ORD-1" }));

const db = {
    product: {
        findMany: vi.fn(async ({ where }: { where: { stock?: unknown } }) => where.stock ? [] : [
            {
                id: "p1",
                name: "Rank",
                type: "ONE_TIME",
                categoryId: "c1",
                category: { id: "c1" },
                isActive: true,
                roleIds: [],
                requiresProductIds: [],
                requiresAny: false,
                stock: null,
                price: 100,
                availableFrom: null,
                availableUntil: null,
                availableDays: [],
                availableFromMinute: null,
                availableUntilMinute: null,
                outsideWindow: "countdown",
                perPersonLimit: null,
                perPersonPeriod: "ever",
                periodStock: null,
                periodStockWindow: "day",
                salePrice: null,
                saleFrom: null,
                saleUntil: null,
            },
        ]),
    },
    productVariable: { findMany: vi.fn(async () => []) },
    bulkDiscount: { findMany: vi.fn(async () => []) },
    orderItem: { aggregate: vi.fn(async () => ({ _sum: { quantity: 0 } })) },
    // No store-wide sale and no campaign runs in these tests.
    storeSale: { findMany: vi.fn(async () => []) },
    campaign: { findMany: vi.fn(async () => []) },
    setting: {
        findUnique: vi.fn(async ({ where }: { where: { key: string } }) => (where.key === "default_currency" ? { value: "TRY" } : null)),
    },
    user: { findUnique: vi.fn(async () => ({ email: "buyer@example.com", username: "Steve", creditBalance: balance.current })) },
    order: { create: orderCreate, update: vi.fn(async () => ({})) },
    cartItem: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)),
};

vi.mock("@/core/sdk/server", () => ({
    prisma: db,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    logActivity: vi.fn(async () => {}),
    moduleSettings: vi.fn(async () => ({ taxRate: 20, taxIncluded: false, enableCoupons: true, ...settings.current })),
    rateLimitForRole: vi.fn(async () => ({ success: true })),
    readJsonBody: (request: Request) => request.json(),
    siteTimeZone: async () => "UTC",
    resolveAppUrl: () => "http://localhost",
    getClientIP: () => "unknown",
}));
vi.mock("@/core/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/core/sdk")>()),
    generateOrderNumber: () => "ORD-1",
    applyFiltersAsync: async (name: string, value: unknown, context: unknown) => {
        if (name === "store.tax") return taxModule.current ?? value;
        if (name === "store.billing.required") {
            billingAsked.push(context);
            return billingRequiredFor.current(context as { paidFromBalance: boolean });
        }
        return value;
    },
    doActionAsync: async () => {},
}));
vi.mock("@/core/sdk/auth", () => ({ auth: async () => ({ user: { id: "buyer", role: "member" } }) }));
vi.mock("@/modules/store/lib/upgrade-credit-server", () => ({
    creditingPurchases: async () => new Set<string>(),
    ownedRungsOn: async () => [],
}));
vi.mock("@/modules/store/lib/order-events", () => ({
    announceOrderCreated: async () => {},
    announceOrderCompleted: async () => {},
}));
// The debit and the delivery are `credit-order.ts`'s own; what the checkout
// asks it to take is what is read here.
vi.mock("@/modules/store/lib/credit-order", () => ({
    INSUFFICIENT_CREDITS: "INSUFFICIENT_CREDITS",
    OUT_OF_STOCK: "OUT_OF_STOCK",
    createCreditOrder: (tx: unknown, input: Placed) => creditOrder(tx, input),
    deliverPaidOrder: vi.fn(async () => undefined),
}));

const startPaymentSession = vi.fn(async () => ({ handled: true, redirectUrl: "https://pay.example/checkout", reference: "gw-1", error: null }));
vi.mock("@/modules/store/lib/payments", () => ({
    startPaymentSession: (...args: unknown[]) => startPaymentSession(...(args as [])),
    listPaymentProviders: async () => [{ id: "stripe", label: "Stripe" }],
    isPaymentProviderAvailable: async () => true,
}));

const { POST: checkout } = await import("@/modules/store/api/checkout/route");
const { GET: listMethods } = await import("@/modules/store/api/payment-providers/route");

const order = (paymentMethod: string) =>
    checkout(new NextRequest("http://localhost/api/v1/store/checkout", {
        method: "POST",
        body: JSON.stringify({ items: [{ productId: "p1", quantity: 1 }], playerName: "Steve", paymentMethod }),
    }));

const paidFromBalance = () => (creditOrder.mock.calls.at(-1) as [unknown, Placed])[1];
const sentToGateway = () => (orderCreate.mock.calls.at(-1) as [{ data: Placed }])[0].data;

beforeEach(() => {
    vi.clearAllMocks();
    settings.current = {};
    balance.current = 100;
    taxModule.current = null;
    billingAsked.length = 0;
    billingRequiredFor.current = () => false;
});

describe("an order paid from the balance", () => {
    it("takes the price and no tax: 100 loaded buys a 100-credit product", async () => {
        const res = await order("credits");

        expect(res.status).toBe(201);
        expect(paidFromBalance()).toMatchObject({ tax: 0, total: 100 });
    });

    it("takes no tax in a store that takes only credits either", async () => {
        settings.current = { creditsOnlyStore: true };
        const res = await order("credits");

        expect(res.status).toBe(201);
        expect(paidFromBalance()).toMatchObject({ tax: 0, total: 100 });
    });

    it("says on the order why it carries none", async () => {
        await order("credits");
        expect(paidFromBalance().metadata.tax).toMatchObject({ rate: 0, included: false, reason: "paid_from_balance" });
    });

    it("carries none whatever a tax module answers, and keeps where the buyer was", async () => {
        taxModule.current = {
            rate: 5.5,
            included: false,
            label: { kind: "preset", id: "vat" },
            country: "FR",
            reason: "destination",
            evidence: { billingCountry: "FR", ipCountry: "FR", ipMasked: "203.0.113.0", conflict: false },
        };
        await order("credits");

        expect(paidFromBalance()).toMatchObject({ tax: 0, total: 100 });
        expect(paidFromBalance().metadata.tax).toEqual({
            rate: 0,
            included: false,
            label: { kind: "preset", id: "vat" },
            country: "FR",
            reason: "paid_from_balance",
            billingCountry: "FR",
            ipCountry: "FR",
            ipMasked: "203.0.113.0",
            evidenceConflict: false,
        });
    });

    it("finds no tax inside the price where the shop's prices include it", async () => {
        settings.current = { taxIncluded: true };
        await order("credits");
        expect(paidFromBalance()).toMatchObject({ tax: 0, total: 100 });
    });

    it("measures the balance against the price, not a taxed total", async () => {
        balance.current = 99;
        const res = await order("credits");

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: "store_insufficient_credits", missing: 1 });
    });
});

describe("an order sent to a gateway", () => {
    it("is charged the tax it always was", async () => {
        const res = await order("stripe");

        expect(res.status).toBe(201);
        expect(sentToGateway()).toMatchObject({ tax: 20, total: 120 });
        expect(sentToGateway().metadata.tax).toMatchObject({ rate: 20, reason: "standard" });
        const sent = (startPaymentSession.mock.calls.at(-1) as unknown as [{ amount: number }])[0];
        expect(sent.amount).toBe(120);
    });
});

describe("who the invoice is for", () => {
    it("is asked saying whether the balance pays, so a listener that asks for tax can stand down", async () => {
        await order("credits");
        expect(billingAsked.at(-1)).toEqual({ currency: "TRY", total: 100, paidFromBalance: true });

        await order("stripe");
        expect(billingAsked.at(-1)).toEqual({ currency: "TRY", total: 120, paidFromBalance: false });
    });

    it("is not demanded of a balance order by a listener that only asks for a gateway's", async () => {
        billingRequiredFor.current = (context) => !context.paidFromBalance;

        expect((await order("credits")).status).toBe(201);
        const refused = await order("stripe");
        expect(await refused.json()).toMatchObject({ code: "billing_details_missing" });
    });

    it("is told to the cart for both ways of paying", async () => {
        billingRequiredFor.current = (context) => !context.paidFromBalance;
        const body = await (await listMethods(new NextRequest("http://localhost/api/v1/store/payment-providers"))).json();

        expect(body).toMatchObject({ billingRequired: true, billingRequiredFromBalance: false });
    });
});

describe("the reason on the record", () => {
    const VAT: StoreTaxAnswer = {
        rate: 20,
        included: true,
        label: { kind: "preset", id: "vat" },
        country: "DE",
        reason: "domestic",
        evidence: null,
    };

    it("replaces the rate and the reason and nothing else", () => {
        expect(balanceTaxAnswer(VAT)).toEqual({ ...VAT, rate: 0, included: false, reason: "paid_from_balance" });
    });

    it("is read back from an order as it was written", () => {
        const record = taxRecord(balanceTaxAnswer(VAT));
        expect(readTaxRecord({ tax: record })).toEqual(record);
    });

    it("has its own sentence for the operator", () => {
        const say = (key: string) => key;
        expect(taxReasonText(say, taxRecord(balanceTaxAnswer(VAT)))).toBe("taxReason_paidFromBalance");
    });
});
