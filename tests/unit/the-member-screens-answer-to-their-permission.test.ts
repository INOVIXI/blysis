// @vitest-environment node
/**
 * The member screens answer to the permission that opens them.
 *
 * The panel opens `/admin/users` to a role that holds `admin.users`, because
 * the proxy reads the permission table. Every endpoint behind the screen then
 * asked whether the reader was an administrator. A role an operator made to
 * run the members reached the list and was refused by the member's own page,
 * by every change on it, by the search over the panel and by the picker every
 * "which member?" field types into.
 *
 * The permission decides now, and the ranks keep it from being a way up: a
 * role changes only accounts below its own and hands out only roles below its
 * own, and an administrator's account is the administrators'.
 *
 * The roles are read through the real permission code, from a table of who
 * holds what, so the ranks are what is being tested and not a stand-in.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

interface FakeRole {
    id: string;
    name: string;
    priority: number;
    isDefault?: boolean;
    permissions: string[];
}

const ROLES: Record<string, FakeRole> = {
    admin: { id: "role-admin", name: "admin", priority: 100, permissions: [] },
    team: { id: "role-team", name: "team", priority: 90, permissions: ["admin.access", "admin.users", "admin.moderation"] },
    mod: { id: "role-mod", name: "moderator", priority: 70, permissions: ["admin.access", "admin.users"] },
    shop: { id: "role-shop", name: "shop", priority: 60, permissions: ["admin.access", "store.orders"] },
    member: { id: "role-member", name: "member", priority: 0, isDefault: true, permissions: [] },
};

/** Who holds which role. */
const HOLDS: Record<string, keyof typeof ROLES> = {
    "u-admin": "admin",
    "u-other-admin": "admin",
    "u-team": "team",
    "u-team-peer": "team",
    "u-mod": "mod",
    "u-shop": "shop",
    "u-member": "member",
    "u-alice": "member",
};

const ALICE = { id: "u-alice", username: "alice", email: "alice@site.example" };

let caller = "";

const findMany = vi.fn(async (args: { select: Record<string, unknown> }) => [
    Object.fromEntries(Object.keys(args.select).filter((key) => key in ALICE).map((key) => [key, ALICE[key as keyof typeof ALICE]])),
]);
const update = vi.fn(async () => ALICE);
const grantRole = vi.fn(async () => undefined);
const revokeRole = vi.fn(async () => undefined);
const setPassword = vi.fn(async () => undefined);

function roleRow(id: string) {
    return Object.values(ROLES).find((role) => role.id === id) ?? null;
}

vi.mock("@/core/lib/db", () => ({
    prisma: {
        user: {
            findMany,
            count: vi.fn(async () => 1),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
                const held = HOLDS[where.id];
                if (!held) return null;
                return { ...ALICE, id: where.id, isDeleted: false, locale: "en", roleId: ROLES[held].id, role: null };
            }),
            update: vi.fn(async (args: { data: Record<string, unknown> }) => {
                if ("password" in args.data) await setPassword();
                return update();
            }),
        },
        userRole: {
            findMany: vi.fn(async ({ where }: { where: { userId: string } }) => {
                const held = HOLDS[where.userId];
                if (!held) return [];
                const role = ROLES[held];
                return [{
                    roleId: role.id,
                    expiresAt: null,
                    role: {
                        name: role.name,
                        priority: role.priority,
                        rolePermissions: role.permissions.map((permission) => ({ permission, state: "ALLOW" })),
                    },
                }];
            }),
        },
        role: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => roleRow(where.id)),
            findMany: vi.fn(async () => Object.values(ROLES).map((role) => ({ ...role, rolePermissions: [], _count: { users: 1 } }))),
        },
        userSession: { findMany: vi.fn(async () => []) },
        userRestriction: { groupBy: vi.fn(async () => []) },
    },
}));
vi.mock("@/core/lib/auth", () => ({ auth: async () => (caller ? { user: { id: caller } } : null) }));
vi.mock("@/core/lib/roles", () => ({ grantRole, revokeRole }));
vi.mock("@/core/lib/hooks-bootstrap", () => ({ ensureHooks: async () => undefined }));
vi.mock("@/core/lib/hooks", () => ({
    applyFiltersAsync: async (_name: string, value: unknown) => value,
    doActionAsync: async () => undefined,
    HookNames: {},
}));
vi.mock("@/core/lib/restrictions-server", () => ({ restrictionsOn: async () => [] }));
vi.mock("@/core/lib/activity-log", () => ({ logActivity: async () => undefined }));
vi.mock("@/core/lib/last-administrator", () => ({ wouldStrandTheSite: async () => false }));
vi.mock("@/core/lib/username-taken", () => ({ usernameTaken: async () => false }));
vi.mock("@/core/lib/security-settings", () => ({
    getUsernameRule: async () => ({ rule: "default", minLength: 3, prefix: null }),
    enforcePasswordPolicy: async () => ({ ok: true }),
    getHashAlgorithm: async () => "bcrypt",
}));
vi.mock("@/core/lib/password-hash", () => ({ hashPassword: async () => "hashed" }));
vi.mock("@/core/lib/password-breach", () => ({ checkPasswordBreach: async () => ({ ok: true }) }));
vi.mock("@/core/lib/session-registry", () => ({ revokeSessionsFor: async () => undefined }));
vi.mock("@/core/lib/sign-in-methods", () => ({
    signInMethodsOf: async () => [],
    hasPassword: async () => true,
    disconnectSignInMethod: async () => ({ ok: true }),
}));
vi.mock("@/core/lib/logger", () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const users = await import("@/app/api/v1/users/route");
const user = await import("@/app/api/v1/users/[id]/route");
const password = await import("@/app/api/v1/users/[id]/password/route");
const methods = await import("@/app/api/v1/users/[id]/sign-in-methods/route");
const method = await import("@/app/api/v1/users/[id]/sign-in-methods/[provider]/route");
const roles = await import("@/app/api/v1/roles/route");
const customer = await import("@/app/api/v1/admin/customers/[id]/route");
const restrictions = await import("@/app/api/v1/admin/customers/[id]/restrictions/route");
const search = await import("@/app/api/v1/admin/search/route");

const on = (id: string) => ({ params: Promise.resolve({ id }) });

function get(url: string): NextRequest {
    return new NextRequest(`https://site.example${url}`);
}

function send(method: string, body: unknown): NextRequest {
    return new NextRequest("https://site.example/api/v1/users/x", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
}

const edit = (target: string, body: unknown) => user.PATCH(send("PATCH", body), on(target));

beforeEach(() => {
    findMany.mockClear();
    grantRole.mockClear();
    revokeRole.mockClear();
    setPassword.mockClear();
});

describe("a role that holds admin.users", () => {
    beforeEach(() => { caller = "u-team"; });

    it("reads the list of members, one member and their page from every angle", async () => {
        const list = await users.GET(get("/api/v1/users"));
        expect(list.status).toBe(200);
        expect((await list.json()).users[0]).toMatchObject({ username: "alice", email: ALICE.email });
        expect((await user.GET(get("/api/v1/users/u-alice"), on("u-alice"))).status).toBe(200);
        expect((await customer.GET(get("/api/v1/admin/customers/u-alice"), on("u-alice"))).status).toBe(200);
        expect((await restrictions.GET()).status).toBe(200);
    });

    it("finds a member from the panel's search", async () => {
        const res = await search.GET(get("/api/v1/admin/search?q=ali"));
        expect((await res.json()).results.map((r: { title: string }) => r.title)).toEqual(["alice"]);
    });

    it("changes the name and address of somebody below it", async () => {
        expect((await edit("u-alice", { username: "alice2", email: "new@site.example" })).status).toBe(200);
        expect((await user.GET(get("/api/v1/users/u-alice"), on("u-alice"))).status).toBe(200);
        expect((await (await user.GET(get("/api/v1/users/u-alice"), on("u-alice"))).json()).can).toEqual({ edit: true, export: false, delete: false, impersonate: false });
    });

    it("gives somebody below it a new password and takes a sign-in method away", async () => {
        expect((await password.POST(send("POST", { password: "Correct-horse-9" }), on("u-alice"))).status).toBe(200);
        expect(setPassword).toHaveBeenCalled();
        expect((await methods.GET(get("/api/v1/users/u-alice/sign-in-methods"), on("u-alice"))).status).toBe(200);
        const removed = await method.DELETE(get("/x"), { params: Promise.resolve({ id: "u-alice", provider: "discord" }) });
        expect(removed.status).toBe(200);
    });

    it("hands out a role below its own, which the member then holds", async () => {
        const res = await edit("u-alice", { roleId: ROLES.mod.id });
        expect(res.status).toBe(200);
        expect(grantRole).toHaveBeenCalledWith("u-alice", ROLES.mod.id, { source: "manual" });
        // The default role is the floor everybody stands on, not a rank to take away.
        expect(revokeRole).not.toHaveBeenCalled();
    });

    it("does not hand out its own rank or one above it", async () => {
        expect((await edit("u-alice", { roleId: ROLES.team.id })).status).toBe(403);
        expect((await edit("u-alice", { roleId: ROLES.admin.id })).status).toBe(403);
        expect(grantRole).not.toHaveBeenCalled();
    });

    it("leaves alone the accounts of its equals, its superiors and its own", async () => {
        for (const target of ["u-team-peer", "u-admin", "u-team"]) {
            expect((await edit(target, { email: "mine@site.example" })).status).toBe(403);
            expect((await password.POST(send("POST", { password: "Correct-horse-9" }), on(target))).status).toBe(403);
            expect((await method.DELETE(get("/x"), { params: Promise.resolve({ id: target, provider: "discord" }) })).status).toBe(403);
        }
        expect(setPassword).not.toHaveBeenCalled();
        expect((await (await user.GET(get("/api/v1/users/u-admin"), on("u-admin"))).json()).can).toEqual({ edit: false, export: false, delete: false, impersonate: false });
    });

    it("keeps nobody at or above its rank out of a part of the site", async () => {
        const place = (target: string) => restrictions.POST(send("POST", { scope: "tickets" }), on(target));
        expect((await place("u-team-peer")).status).toBe(403);
        expect((await place("u-admin")).status).toBe(403);
    });

    it("is offered the roles it may hand out", async () => {
        const res = await roles.GET();
        expect(res.status).toBe(200);
        const offered = (await res.json()).roles.filter((r: { assignable: boolean }) => r.assignable).map((r: { name: string }) => r.name);
        expect(offered).toEqual(["moderator", "shop", "member"]);
    });
});

describe("an administrator", () => {
    beforeEach(() => { caller = "u-admin"; });

    it("hands out any role, and the member then holds it rather than only wearing its badge", async () => {
        const res = await edit("u-mod", { roleId: ROLES.team.id });
        expect(res.status).toBe(200);
        expect(grantRole).toHaveBeenCalledWith("u-mod", ROLES.team.id, { source: "manual" });
        expect(revokeRole).toHaveBeenCalledWith("u-mod", ROLES.mod.id);
    });

    it("changes the account of anybody below", async () => {
        expect((await edit("u-team", { email: "team@site.example" })).status).toBe(200);
    });
});

describe("somebody in the panel without admin.users", () => {
    beforeEach(() => { caller = "u-shop"; });

    it("finds a member by name for a field that asks which one, and learns nothing else", async () => {
        const res = await users.GET(get("/api/v1/users?search=ali&limit=50"));
        expect(res.status).toBe(200);
        expect((await res.json()).users).toEqual([{ id: ALICE.id, username: "alice" }]);
        // A lookup is a handful of names, not a way to page through everybody.
        expect(findMany.mock.calls[0][0]).toMatchObject({ take: 10 });
    });

    it("does not read or change the members", async () => {
        expect((await users.GET(get("/api/v1/users"))).status).toBe(403);
        expect((await user.GET(get("/api/v1/users/u-alice"), on("u-alice"))).status).toBe(403);
        expect((await customer.GET(get("/api/v1/admin/customers/u-alice"), on("u-alice"))).status).toBe(403);
        expect((await edit("u-alice", { email: "x@site.example" })).status).toBe(403);
        expect((await roles.GET()).status).toBe(403);
    });

    it("searches the panel without the members in the answer", async () => {
        const res = await search.GET(get("/api/v1/admin/search?q=ali"));
        expect(res.status).toBe(200);
        expect((await res.json()).results).toEqual([]);
    });
});

describe("a member who cannot open the panel", () => {
    beforeEach(() => { caller = "u-member"; });

    it("finds nobody", async () => {
        expect((await users.GET(get("/api/v1/users?search=ali"))).status).toBe(403);
        expect((await search.GET(get("/api/v1/admin/search?q=ali"))).status).toBe(403);
    });
});
