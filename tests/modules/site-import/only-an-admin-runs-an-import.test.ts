// @vitest-environment node
/**
 * An import is run by an admin, and by nobody a role was merely granted to.
 *
 * What an import writes is what core keeps for an admin: accounts with
 * passwords somebody already knows, credit balances, roles with any of the
 * site's permissions, and the `admin` role itself for a role that held
 * everything on the old site. The rows come from a dump or a database the
 * caller chose, so a member holding only the import permission could write
 * an old site where their own name is a super-admin with a fortune in credits,
 * merge it onto their account here and come out an admin. Every route refuses
 * anyone who is not an admin, before it reads a byte of the body.
 */
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/core/sdk/auth", () => ({ auth: async () => ({ user: { id: "staff" } }) }));
vi.mock("@/core/sdk/server", () => ({
    // Holds every permission a role can carry, the import one included.
    hasPermission: async () => true,
    isAdmin: async () => false,
    readJsonBody: async (request: Request) => request.json(),
    resolveAppUrl: () => "https://site.example",
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
const runImport = vi.fn(async () => []);
vi.mock("@/modules/site-import/lib/run", () => ({ runImport, assertConfirmed: () => {} }));

const post = () => new NextRequest("https://site.example", { method: "POST", body: "{}" });

const ROUTES = ["bridge", "database", "dump", "dump-part", "probe", "remote-config"] as const;

describe("a member who holds the import permission but is not an admin", () => {
    for (const name of ROUTES) {
        it(`is refused by ${name}`, async () => {
            const route = await import(`@/modules/site-import/api/${name}/route`);
            const res = await route.POST(post());
            expect(res.status).toBe(403);
        });
    }

    it("is not told which sources exist", async () => {
        const route = await import("@/modules/site-import/api/sources/route");
        expect((await route.GET()).status).toBe(403);
    });

    it("never reaches an import", () => {
        expect(runImport).not.toHaveBeenCalled();
    });
});
