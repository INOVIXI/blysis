// @vitest-environment node
/**
 * The payment screens have a permission of their own.
 *
 * `store.manage` opened the products, the coupons and the sales, and with
 * them the payment settings and the fee each method passes on. An operator
 * who handed somebody the catalogue handed them the money settings as well,
 * with no way to keep the one without the other. `store.payments` holds the
 * payment screens now, and a role that held `store.manage` before is given it
 * by the module's migration, so nobody loses a screen they had.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

let held: string[] = [];

vi.mock("@/core/sdk/auth", () => ({ auth: async () => ({ user: { id: "u-staff" } }) }));
vi.mock("@/core/sdk/server", () => ({
    hasPermission: async (_id: string, name: string) => held.includes(name),
    logActivity: async () => undefined,
    readJsonBody: async (request: Request) => request.json(),
    prisma: { setting: { upsert: vi.fn(async () => ({})), findUnique: vi.fn(async () => null) } },
}));
vi.mock("@/modules/store/lib/payments", () => ({ listPaymentProviders: async () => [] }));
vi.mock("@/modules/store/lib/currency", () => ({ resolveCurrency: async () => "TRY" }));
vi.mock("@/modules/store/lib/payment-fee-server", () => ({ readPaymentFees: async () => ({}) }));

const fees = await import("@/modules/store/api/admin/payment-fees/route");

const MANIFEST = JSON.parse(fs.readFileSync(path.join(process.cwd(), "module-sources/store/module.json"), "utf8"));
const MIGRATIONS = path.join(process.cwd(), "module-sources/store/migrations");

beforeEach(() => { held = []; });

describe("the fee each payment method passes on", () => {
    it("is refused to somebody who runs the catalogue and not the payments", async () => {
        held = ["store.manage"];
        expect((await fees.GET()).status).toBe(403);
        const put = new NextRequest("https://site.example/api/v1/store/admin/payment-fees", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ provider: "paytr", percent: 0, fixed: 0, fixedCurrency: null }),
        });
        expect((await fees.PUT(put)).status).toBe(403);
    });

    it("is read by somebody who holds store.payments", async () => {
        held = ["store.payments"];
        expect((await fees.GET()).status).toBe(200);
    });
});

describe("the payment screens in the panel", () => {
    it("open to store.payments, in the menu and at the address", () => {
        const screens = ["/settings/payments", "/settings/payment-fees"];
        for (const list of [MANIFEST.adminRoutes, MANIFEST.menu]) {
            for (const entry of list.filter((item: { path?: string }) => screens.includes(item.path ?? ""))) {
                expect(entry.permission, entry.path).toBe("store.payments");
            }
        }
        expect(MANIFEST.permissions.map((p: { name: string }) => p.name)).toContain("store.payments");
    });

    it("stay open to every role that could reach them before", () => {
        const migration = fs.readdirSync(MIGRATIONS)
            .map((name) => fs.readFileSync(path.join(MIGRATIONS, name), "utf8"))
            .find((sql) => sql.includes("'store.payments'"));
        expect(migration, "a migration gives store.payments to the roles that hold store.manage").toBeDefined();
        expect(migration).toMatch(/permission\s*=\s*'store\.manage'/);
        expect(migration).toMatch(/ON CONFLICT/i);
    });
});
