// @vitest-environment node
/**
 * Tax is charged on the payment a gateway takes, so a top-up carries it.
 *
 * A top-up used to carry none, and the order paid from the balance carried it
 * instead: a member who loaded 100 and picked a 100-credit product was asked
 * for 120. The top-up now asks the same `store.tax` question a gateway order
 * asks, adds the tax on top or finds it inside the price, checks the method's
 * minimum and grosses up its fee on the taxed total, and names the tax to the
 * processor. The row keeps the tax and why. The credits sold do not change:
 * tax and fee are money, and neither becomes a credit.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const settings = { current: {} as Record<string, unknown> };
const feeTable = { current: null as unknown };
const taxModule = { current: null as null | ((own: StoreTaxAnswer, context: StoreTaxContext) => StoreTaxAnswer) };
const taxAsked: StoreTaxContext[] = [];
const billingAsked: unknown[] = [];
const billingRequired = { current: false };

const db = {
    setting: {
        findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
            if (where.key === "default_currency") return { value: "EUR" };
            if (where.key === "store_payment_fees") return feeTable.current === null ? null : { value: feeTable.current };
            return null;
        }),
    },
    creditPackage: {
        findUnique: vi.fn(async () => ({ id: "pack-1", name: "Big pack", credits: 1000, bonusCredits: 0, price: 50, isActive: true })),
    },
    creditTopUp: {
        create: vi.fn(async () => ({ id: "topup-1" })),
        updateMany: vi.fn(async () => ({ count: 1 })),
    },
    // A settled top-up is written in the ledger; `every-payment-is-in-one-ledger.test.ts` reads what.
    payment: { create: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({ count: 1 })) },
    // No bonus campaign runs here: the tax is what is being read.
    creditBonusCampaign: { findMany: vi.fn(async () => []) },
    user: { findUnique: vi.fn(async () => ({ email: "buyer@example.com", username: "Steve" })) },
    $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)),
};

vi.mock("@/core/sdk/server", () => ({
    prisma: db,
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    moduleSettings: vi.fn(async () => ({ taxRate: 20, taxIncluded: false, creditsPricePerUnit: 0.01, ...settings.current })),
    rateLimitForRole: vi.fn(async () => ({ success: true })),
    readJsonBody: (request: Request) => request.json(),
    getClientIP: (headers: Headers) => headers.get("x-real-ip") ?? "unknown",
}));
vi.mock("@/core/sdk/auth", () => ({ auth: async () => ({ user: { id: "user-1", role: "member" } }) }));

/** The wallet is another module's; what the store asks of it is what is seen here. */
const applyFiltersAsync = vi.fn(async (hook: string, value: unknown, context: unknown) => {
    if (hook === "store.tax") {
        taxAsked.push(context as StoreTaxContext);
        return taxModule.current ? taxModule.current(value as StoreTaxAnswer, context as StoreTaxContext) : value;
    }
    if (hook === "store.billing.required") {
        billingAsked.push(context);
        return billingRequired.current;
    }
    return value;
});
vi.mock("@/core/sdk", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    applyFiltersAsync,
    doActionAsync: vi.fn(async () => {}),
}));

const startPaymentSession = vi.fn(async () => ({ handled: true, redirectUrl: "https://pay.example/checkout", reference: "gw-1", error: null }));
vi.mock("@/modules/store/lib/payments", () => ({
    startPaymentSession: (...args: unknown[]) => startPaymentSession(...(args as [])),
    isPaymentProviderAvailable: async () => true,
    listPaymentProviders: async () => [{ id: "paypal", label: "PayPal" }],
}));

const { POST } = await import("@/modules/store/api/credits/buy/route");
const { settleCredits } = await import("@/modules/store/lib/credit-top-up");
const { checkoutSummary } = await import("@/modules/store/lib/pricing");
const { amountForCredits, creditsFor, quoteTopUp, readTopUpLimits } = await import("@/modules/store/lib/credit-top-up-quote");

const ADA = { kind: "individual", name: "Ada", taxNumber: "", taxOffice: "", address: "1 Rue", city: "Paris", country: "fr" };

function buy(body: Record<string, unknown>, headers: Record<string, string> = {}) {
    return POST(
        new NextRequest("https://shop.example/api/v1/store/credits/buy", {
            method: "POST",
            headers,
            body: JSON.stringify({ provider: "paypal", ...body }),
        }),
    );
}

interface Written {
    credits: number;
    amount: number;
    tax: number;
    fee: number;
    taxRecord: StoreTaxRecord;
    billingDetails: unknown;
}
const written = () => (db.creditTopUp.create.mock.calls.at(-1) as unknown as [{ data: Written }])[0].data;

type Session = { amount: number; lines: { name: string; quantity: number; unitAmount: number }[] };
const sentToGateway = () => (startPaymentSession.mock.calls.at(-1) as unknown as [Session])[0];

beforeEach(() => {
    vi.clearAllMocks();
    settings.current = {};
    feeTable.current = null;
    taxModule.current = null;
    taxAsked.length = 0;
    billingAsked.length = 0;
    billingRequired.current = false;
});

describe("a top-up, with tax added on top", () => {
    it("asks the gateway for the price and the tax, and names the tax", async () => {
        const res = await buy({ packageId: "pack-1" });

        expect(res.status).toBe(200);
        expect(sentToGateway().amount).toBe(60);
        expect(sentToGateway().lines).toEqual([
            { name: "Big pack", quantity: 1, unitAmount: 50 },
            { name: "Tax (20%)", quantity: 1, unitAmount: 10 },
        ]);
    });

    it("keeps the tax and why on the row, beside what was paid", async () => {
        await buy({ packageId: "pack-1" });

        expect(written()).toMatchObject({ amount: 60, tax: 10, fee: 0 });
        expect(written().taxRecord).toMatchObject({ rate: 20, included: false, reason: "standard" });
    });

    it("sells the credits the price bought: the tax is not credits", async () => {
        await buy({ packageId: "pack-1" });
        expect(written().credits).toBe(1000);

        // A typed amount: 2,500 credits at 0.01 is 25, and 5 of tax on top.
        await buy({ amount: 2500 });
        expect(written()).toMatchObject({ credits: 2500, amount: 30, tax: 5 });
    });

    it("charges what the tax module answers, under the name it chose", async () => {
        taxModule.current = (own) => ({ ...own, rate: 18, label: { kind: "custom", text: "KDV" }, country: "TR", reason: "domestic" });
        await buy({ packageId: "pack-1" });

        expect(sentToGateway().amount).toBe(59);
        expect(sentToGateway().lines.at(-1)).toEqual({ name: "KDV (18%)", quantity: 1, unitAmount: 9 });
        expect(written().taxRecord).toMatchObject({ rate: 18, country: "TR", reason: "domestic" });
    });

    it("hands the tax module the buyer's country and the request's address", async () => {
        await buy({ packageId: "pack-1", billingDetails: ADA }, { "x-real-ip": "203.0.113.9", "cf-ipcountry": "BE" });

        const context = taxAsked.at(-1) as StoreTaxContext;
        expect(context.billing).toEqual({ kind: "individual", country: "FR", taxNumber: "" });
        expect(context.ip).toBe("203.0.113.9");
        expect(context.header("cf-ipcountry")).toBe("BE");
    });
});

describe("a top-up, with tax inside the price", () => {
    beforeEach(() => {
        settings.current = { taxIncluded: true };
    });

    it("asks for the price alone, and keeps the part of it that is tax", async () => {
        await buy({ packageId: "pack-1" });

        expect(sentToGateway().amount).toBe(50);
        // No tax line: it is inside the one line, and a second would charge it twice.
        expect(sentToGateway().lines).toEqual([{ name: "Big pack", quantity: 1, unitAmount: 50 }]);
        // 50 / 1.2 = 41.67 net, so 8.33 of the 50 is tax.
        expect(written()).toMatchObject({ credits: 1000, amount: 50, tax: 8.33 });
        expect(written().taxRecord).toMatchObject({ rate: 20, included: true });
    });
});

describe("a top-up from a country that is charged nothing", () => {
    it("adds nothing, and the row says why", async () => {
        taxModule.current = (own, context) =>
            context.billing?.country === "US" ? { ...own, rate: 0, country: "US", reason: "export" } : own;
        await buy({ packageId: "pack-1", billingDetails: { ...ADA, country: "US" } });

        expect(sentToGateway().amount).toBe(50);
        expect(sentToGateway().lines).toHaveLength(1);
        expect(written()).toMatchObject({ amount: 50, tax: 0 });
        expect(written().taxRecord).toMatchObject({ rate: 0, country: "US", reason: "export" });
    });

    it("adds nothing in a shop that charges no tax at all", async () => {
        settings.current = { taxRate: 0 };
        await buy({ packageId: "pack-1" });

        expect(sentToGateway().amount).toBe(50);
        expect(written()).toMatchObject({ amount: 50, tax: 0 });
        expect(written().taxRecord).toMatchObject({ rate: 0, reason: "exempt" });
    });
});

describe("the payment method's fee and minimum", () => {
    it("grosses the fee up on the taxed total, as an order's checkout does", async () => {
        feeTable.current = { paypal: { passOn: true, percent: 2.9, fixed: 0.3, fixedCurrency: null } };
        await buy({ packageId: "pack-1" });

        // 50 + 10 tax = 60; (60 + 0.30) / 0.971 = 62.10.
        expect(sentToGateway().amount).toBe(62.1);
        expect(sentToGateway().lines.map((line) => line.unitAmount)).toEqual([50, 10, 2.1]);
        expect(written()).toMatchObject({ credits: 1000, amount: 60, tax: 10, fee: 2.1 });
    });

    it("is what the page quotes from the same figures", async () => {
        feeTable.current = { paypal: { passOn: true, percent: 2.9, fixed: 0.3, fixedCurrency: null } };
        await buy({ packageId: "pack-1" });

        const quoted = checkoutSummary({
            subtotal: 50,
            couponDiscount: 0,
            creatorDiscount: 0,
            taxRate: 20,
            taxIncluded: false,
            fee: { percent: 2.9, fixed: 0.3 },
        });
        expect(sentToGateway().amount).toBe(quoted.charged);
        expect(written()).toMatchObject({ amount: quoted.total, tax: quoted.tax, fee: quoted.surcharge });
    });

    it("holds the minimum against the taxed total, before the fee", async () => {
        // 60 with tax reaches a minimum of 55 that the price of 50 alone would not.
        feeTable.current = { paypal: { passOn: false, percent: 0, fixed: 0, fixedCurrency: null, minimum: 55 } };
        expect((await buy({ packageId: "pack-1" })).status).toBe(200);

        // 60 is short of 61, and the fee that would carry it to 62.10 does not count.
        feeTable.current = { paypal: { passOn: true, percent: 2.9, fixed: 0.3, fixedCurrency: null, minimum: 61 } };
        vi.clearAllMocks();
        const res = await buy({ packageId: "pack-1" });
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: "payment_below_minimum", minimum: 61 });
        expect(db.creditTopUp.create).not.toHaveBeenCalled();
        expect(startPaymentSession).not.toHaveBeenCalled();
    });
});

describe("a top-up for what a cart was short of", () => {
    // The cart of a member paying from the balance says how many credits are
    // missing and links to the top-up page with that number. The page starts
    // from `amountForCredits` and posts the credits `quoteTopUp` gives it.
    // Here a credit costs one unit of the currency.
    const limits = readTopUpLimits({ creditsPricePerUnit: 1, creditsTopUpMin: 1, creditsTopUpMax: 10000 });
    const startedFrom = (missing: number) =>
        quoteTopUp(creditsFor(amountForCredits(missing, limits), limits.pricePerUnit), limits, [], new Date());

    it("taxes the card payment for the missing credits, and lands every one of them", async () => {
        // A 100-credit order and a balance of 62.5: 37.5 are missing.
        const quote = startedFrom(37.5);
        expect(quote.refusal).toBeNull();
        expect(quote.credits).toBe(38);

        settings.current = { creditsPricePerUnit: 1 };
        feeTable.current = { paypal: { passOn: true, percent: 2.9, fixed: 0.3, fixedCurrency: null } };
        await buy({ amount: quote.credits });

        // 38 for the credits, 7.60 of tax on top, and the fee on top of both:
        // (45.60 + 0.30) / 0.971 = 47.27.
        expect(written()).toMatchObject({ credits: 38, amount: 45.6, tax: 7.6, fee: 1.67 });
        expect(sentToGateway().amount).toBe(47.27);
        expect(sentToGateway().lines.map((line) => line.unitAmount)).toEqual([38, 7.6, 1.67]);
    });

    it("starts from enough at any price of a credit, and never below the smallest top-up", () => {
        for (const pricePerUnit of [1, 0.01, 0.013, 0.5, 3]) {
            const shop = readTopUpLimits({ creditsPricePerUnit: pricePerUnit, creditsTopUpMin: 5, creditsTopUpMax: 10000 });
            for (const missing of [0.01, 1, 37.5, 77, 400, 1234.56]) {
                const amount = amountForCredits(missing, shop);
                const quote = quoteTopUp(creditsFor(amount, shop.pricePerUnit), shop, [], new Date());
                expect(quote.credits, `${missing} at ${pricePerUnit}`).toBeGreaterThanOrEqual(missing);
                expect(quote.refusal, `${missing} at ${pricePerUnit}`).toBeNull();
            }
        }
    });

    it("starts from nothing when nothing is missing", () => {
        expect(amountForCredits(0, limits)).toBe(0);
        expect(amountForCredits(Number.NaN, limits)).toBe(0);
    });
});

describe("who the invoice is for", () => {
    it("is asked about a payment a gateway takes, with the taxed total", async () => {
        await buy({ packageId: "pack-1" });
        expect(billingAsked.at(-1)).toEqual({ currency: "EUR", total: 60, paidFromBalance: false });
    });

    it("refuses a top-up that needs an identity and has none, naming the boxes", async () => {
        billingRequired.current = true;
        const res = await buy({ packageId: "pack-1" });

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: "billing_details_missing", missing: ["name", "address", "city", "country"] });
        expect(db.creditTopUp.create).not.toHaveBeenCalled();
        expect(startPaymentSession).not.toHaveBeenCalled();
    });

    it("keeps a complete identity on the row", async () => {
        billingRequired.current = true;
        await buy({ packageId: "pack-1", billingDetails: ADA });
        expect(written().billingDetails).toMatchObject({ name: "Ada", country: "FR" });
    });
});

describe("when the payment settles", () => {
    const settlement = (amount: number): PaymentSettlement => ({
        kind: "credits",
        reference: "topup-1",
        provider: "paypal",
        providerRef: "pay_1",
        amount,
        currency: "EUR",
        metadata: {},
    });
    const credited = () =>
        applyFiltersAsync.mock.calls
            .filter(([hook]) => hook === "credit.change")
            .map(([, , request]) => (request as { amount: number }).amount);

    async function startedRow() {
        feeTable.current = { paypal: { passOn: true, percent: 2.9, fixed: 0.3, fixedCurrency: null } };
        await buy({ packageId: "pack-1" });
        const { credits, amount, fee } = written();
        return { id: "topup-1", userId: "user-1", credits, amount, fee, currency: "EUR", status: "PENDING", bonusCredits: 0 };
    }

    it("credits the member the credits they bought, not the money that paid the tax and the fee", async () => {
        const row = await startedRow();
        expect(await settleCredits(settlement(62.1), row)).toMatchObject({ handled: true, error: null });
        expect(credited()).toEqual([1000]);
    });

    it("refuses a payment that covers the price and not the tax", async () => {
        const row = await startedRow();
        const outcome = await settleCredits(settlement(52.1), row);
        expect(outcome.error).toMatch(/does not match/);
        expect(credited()).toEqual([]);
    });
});
