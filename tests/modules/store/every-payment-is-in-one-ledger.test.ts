// @vitest-environment node
/**
 * Every payment a gateway settled is one row, for an order or for a top-up.
 *
 * A top-up wrote no `Payment`, so a shop that sells credits had most of its
 * money in the list of top-ups and the rest in the list of orders, and neither
 * said what the processor kept. A top-up now writes the same row an order
 * does, with the figures in the shop's currency, and the list an operator
 * reads sums what was paid and kept.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const session = { user: { id: "admin-1" } as { id: string } | undefined };
const hasPermission = vi.fn(async (_userId: string, _permission: string) => true);

/** The operator's fee table: one method with a rate, in the shop's currency. */
const FEES = { stripe: { passOn: false, percent: 5, fixed: 1, fixedCurrency: null, minimum: 0 } };

const db = {
    setting: { findUnique: vi.fn(async (): Promise<unknown> => ({ value: FEES })) },
    creditTopUp: {
        updateMany: vi.fn(async () => ({ count: 1 })),
        findFirst: vi.fn(async (): Promise<unknown> => null),
    },
    payment: {
        create: vi.fn(async (_args: { data: Record<string, unknown> }) => ({})),
        updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
        findMany: vi.fn(async (_args: { where: Record<string, unknown> }) => [] as unknown[]),
        count: vi.fn(async (_args: unknown) => 0),
        groupBy: vi.fn(async (_args: { by: string[]; where?: Record<string, unknown> }) => [] as unknown[]),
    },
    user: { findUnique: vi.fn(async (): Promise<unknown> => ({ creditBalance: 5000 })) },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
};

vi.mock("@/core/sdk/auth", () => ({ auth: vi.fn(async () => (session.user ? session : null)) }));
vi.mock("@/core/sdk/server", async () => ({
    pageParams: (await import("@/core/lib/page-params")).pageParams,
    hasPermission,
    prisma: db,
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/core/sdk", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    applyFiltersAsync: vi.fn(async (_hook: string, value: unknown) => value),
    doActionAsync: vi.fn(async () => {}),
}));

const { commissionOn, ledgerFigures, netOf, subtotalOf } = await import("@/modules/store/lib/payment-ledger");
const { settleCredits, refundTopUp } = await import("@/modules/store/lib/credit-top-up");
const { GET } = await import("@/modules/store/api/admin/payments/route");

const list = (query: string) => GET(new NextRequest(`http://site.test/api/v1/store/admin/payments?${query}`));

const topUp = { id: "topup-1", userId: "user-1", credits: 1000, amount: 120, tax: 20, fee: 0, currency: "TRY", status: "PENDING", bonusCredits: 0 };
const settled = { kind: "credits" as const, reference: "topup-1", provider: "stripe", providerRef: "pi_1", amount: 120, currency: "TRY" };

beforeEach(() => {
    vi.clearAllMocks();
    session.user = { id: "admin-1" };
    db.setting.findUnique.mockResolvedValue({ value: FEES });
});

describe("what a payment was made of", () => {
    it("takes the processor's cut of the whole charge, the fee passed on included", () => {
        // 100 grossed up for 5% + 1 is 106.32, and the cut of that is the 6.32.
        expect(ledgerFigures({ total: 100, tax: 0, fee: 6.32, currency: "try", cut: { percent: 5, fixed: 1 } })).toEqual({
            gross: 106.32,
            tax: 0,
            fee: 6.32,
            commission: 6.32,
            shopCurrency: "TRY",
        });
    });

    it("takes the cut where no fee was passed on, because the processor still took it", () => {
        expect(commissionOn(200, { percent: 5, fixed: 1 }, 0)).toBe(11);
    });

    it("reads a passed-on fee as the cut when the method has no rate", () => {
        expect(commissionOn(104, null, 4)).toBe(4);
    });

    it("says unknown, not zero, when nothing tells the cut", () => {
        expect(commissionOn(100, null, 0)).toBeNull();
        expect(netOf({ gross: 100, commission: null })).toBeNull();
    });

    it("does not believe a rate that would take the whole payment", () => {
        expect(commissionOn(100, { percent: 100, fixed: 0 }, 0)).toBeNull();
    });

    it("leaves what was sold once the tax and the fee are taken off", () => {
        expect(subtotalOf({ gross: 126.32, tax: 20, fee: 6.32 })).toBe(100);
        expect(netOf({ gross: 126.32, commission: 6.32 })).toBe(120);
    });
});

describe("a top-up that settles", () => {
    it("writes its payment in the ledger with its tax and the processor's cut", async () => {
        await settleCredits(settled, topUp);

        expect(db.payment.create).toHaveBeenCalledWith({
            data: {
                topUpId: "topup-1",
                provider: "stripe",
                providerId: "pi_1",
                amount: 120,
                currency: "try",
                status: "COMPLETED",
                gross: 120,
                tax: 20,
                fee: 0,
                // 5% of 120 and the flat 1.
                commission: 7,
                shopCurrency: "TRY",
            },
        });
    });

    it("writes none when another delivery of the same payment won the claim", async () => {
        db.creditTopUp.updateMany.mockResolvedValueOnce({ count: 0 });

        await settleCredits(settled, topUp);

        expect(db.payment.create).not.toHaveBeenCalled();
    });

    it("settles with the cut unknown when the fee table cannot be read", async () => {
        db.setting.findUnique.mockRejectedValueOnce(new Error("database is away"));

        expect(await settleCredits(settled, topUp)).toEqual({ handled: true, duplicate: false, error: null });
        expect(db.payment.create.mock.calls[0][0].data.commission).toBeNull();
    });

    it("marks the payment refunded when the money goes back", async () => {
        db.creditTopUp.findFirst.mockResolvedValueOnce({ id: "topup-1", userId: "user-1", credits: 1000, bonusCredits: 0, refundedAt: null });

        await refundTopUp("stripe", "pi_1");

        expect(db.payment.updateMany).toHaveBeenCalledWith({ where: { topUpId: "topup-1" }, data: { status: "REFUNDED" } });
    });
});

describe("the list of payments", () => {
    it("is for the store's managers only", async () => {
        session.user = undefined;
        expect((await list("")).status).toBe(401);
        session.user = { id: "member-1" };
        hasPermission.mockResolvedValueOnce(false);
        expect((await list("")).status).toBe(403);
        expect(db.payment.findMany).not.toHaveBeenCalled();
    });

    it("tells an order's payment from a top-up's", async () => {
        await list("kind=topup");
        expect(db.payment.findMany.mock.calls[0][0].where).toEqual({ topUpId: { not: null } });

        await list("kind=order");
        expect(db.payment.findMany.mock.calls[1][0].where).toEqual({ orderId: { not: null } });
    });

    it("takes a day as a whole day and ignores a date that is not one", async () => {
        await list("from=2026-12-01&to=2026-12-05");
        expect(db.payment.findMany.mock.calls[0][0].where).toEqual({
            createdAt: { gte: new Date("2026-12-01T00:00:00.000Z"), lt: new Date("2026-12-06T00:00:00.000Z") },
        });

        await list("from=yesterday");
        expect(db.payment.findMany.mock.calls[1][0].where).toEqual({});
    });

    it("sums what was paid and kept, whatever else the list shows", async () => {
        await list("provider=stripe");

        const sums = db.payment.groupBy.mock.calls.filter(([args]) => args.by[0] === "shopCurrency");
        expect(sums.map(([args]) => args.where)).toEqual([
            { provider: "stripe", status: "COMPLETED" },
            { provider: "stripe", status: "COMPLETED", commission: null },
        ]);
    });

    it("keeps a payment with an unknown cut out of the cut and the net, and says how many", async () => {
        db.payment.groupBy.mockImplementation(async (args) => {
            if (args.by[0] !== "shopCurrency") return [{ provider: "stripe" }];
            return args.where?.commission === null
                ? [{ shopCurrency: "TRY", _count: { _all: 1 }, _sum: { gross: 50 } }]
                : [{ shopCurrency: "TRY", _count: { _all: 3 }, _sum: { gross: 350, tax: 20, fee: 10, commission: 15 } }];
        });

        const body = await (await list("")).json();

        expect(body.totals).toEqual([
            { currency: "TRY", count: 3, gross: 350, tax: 20, fee: 10, subtotal: 320, commission: 15, net: 285, uncosted: 1 },
        ]);
    });

    it("reads a row from before the ledger by what the gateway collected", async () => {
        db.payment.findMany.mockResolvedValueOnce([
            {
                id: "pay-old", amount: 80, currency: "try", status: "COMPLETED", provider: "paytr", providerId: "x1",
                gross: null, tax: 0, fee: 0, commission: null, shopCurrency: null, createdAt: new Date("2026-01-01T00:00:00Z"),
                order: null, topUp: null,
            },
        ]);

        const body = await (await list("")).json();

        expect(body.payments[0]).toMatchObject({ gross: 80, subtotal: 80, commission: null, net: null, currency: "TRY", user: null });
    });
});
