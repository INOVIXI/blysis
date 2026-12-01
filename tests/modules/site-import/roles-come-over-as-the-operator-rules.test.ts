// @vitest-environment node
/**
 * Staff roles come over with the permissions they mapped to, as the operator
 * ruled on the roles step, and never as this site's admin on their own.
 *
 * LeaderOS's `SUPER_ADMIN` is everything, and the only thing here that is
 * everything is the `admin` role, which can remove the operator. So a
 * super-admin role is shown, warned about, and stays an ordinary role unless
 * the operator ticks it. A LeaderOS role that merely happens to be called
 * "Admin" never joins `admin` by its name. A permission with no equivalent on
 * this site, including one whose module is not installed, is listed rather
 * than guessed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { applyFiltersAsync, contextOver, db, grantRole, resetSite, role, rolePermission, siteImportRecord, userRole } from "./fake-site";

/** What this site offers: core's names and two modules, with no shop. */
const SITE_PERMISSIONS = ["admin.access", "admin.users", "admin.moderation", "admin.roles", "tickets.manage", "tickets.departments", "blog.manage"];

vi.mock("@/core/sdk", () => ({ applyFiltersAsync }));
vi.mock("@/core/sdk/server", () => ({
    prisma: db,
    grantRole,
    sitePermissionNames: async () => SITE_PERMISSIONS,
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const { mapPermissions } = await import("@/modules/site-import/lib/permission-map");
const { ROLES_IMPORTER } = await import("@/modules/site-import/lib/staff-roles");
const { assertConfirmed } = await import("@/modules/site-import/lib/run");
const { UnconfirmedStep } = await import("@/modules/site-import/lib/errors");

const TABLES = {
    Roles: [
        { id: "1", name: "Yönetici", slug: "yonetici", priority: "100" },
        { id: "2", name: "Admin", slug: "admin", priority: "90" },
        { id: "3", name: "Rehber", slug: "rehber", priority: "10" },
    ],
    Permissions: [
        { id: "1", name: "SUPER_ADMIN" },
        { id: "2", name: "VIEW_DASHBOARD" },
        { id: "3", name: "MANAGE_SUPPORT" },
        { id: "4", name: "MANAGE_STORE" },
        { id: "5", name: "MANAGE_BAZAAR" },
        { id: "6", name: "MANAGE_ACCOUNTS" },
    ],
    RolePermissions: [
        { roleID: "1", permissionID: "1" },
        { roleID: "2", permissionID: "2" },
        { roleID: "2", permissionID: "4" },
        { roleID: "2", permissionID: "6" },
        { roleID: "3", permissionID: "2" },
        { roleID: "3", permissionID: "3" },
        { roleID: "3", permissionID: "5" },
    ],
    AccountRoles: [
        { accountID: "10", roleID: "1", expiryDate: "1000-01-01 00:00:00" },
        { accountID: "11", roleID: "3", expiryDate: "1000-01-01 00:00:00" },
        { accountID: "12", roleID: "3", expiryDate: "2001-01-01 00:00:00" },
        { accountID: "13", roleID: "2", expiryDate: "1000-01-01 00:00:00" },
    ],
};
const MEMBERS = new Map([["10", "u-owner"], ["11", "u-helper"], ["13", "u-manager"]]);

const confirmed = (roles: Record<string, unknown> = {}) => ({ roles: { confirmed: true, roles } });
const run = (options: Record<string, unknown> = confirmed()) => ROLES_IMPORTER.apply(contextOver(TABLES, {}, options, new Map(MEMBERS)));
const line = (report: SiteImportReport, key: string) => report.lines.find((one) => one.key === key);
const roleNamed = (name: string) => role.table.rows.find((row) => row.name === name);
const permissionsOf = (roleId: unknown) => rolePermission.table.rows.filter((row) => row.roleId === roleId).map((row) => row.permission).sort();

beforeEach(() => {
    resetSite();
    role.table.rows = [
        { id: "role-admin", name: "admin", displayName: "Administrator", priority: 100 },
        { id: "role-member", name: "member", displayName: "Member", priority: 0 },
    ];
});

describe("the permission matrix", () => {
    it("keeps only what this site offers and lists the rest as having no equivalent", () => {
        const available = new Set(SITE_PERMISSIONS);
        expect(mapPermissions(["VIEW_DASHBOARD", "MANAGE_SUPPORT", "MANAGE_STORE", "MANAGE_BAZAAR", "SUPER_ADMIN"], available)).toEqual({
            mapped: ["admin.access", "tickets.departments", "tickets.manage"],
            // The shop is not installed here, and LeaderOS's bazaar has no counterpart at all.
            unmapped: ["MANAGE_BAZAAR", "MANAGE_STORE"],
        });
    });
});

describe("the roles step", () => {
    it("shows each role's target, permissions, holders and the super-admin warning", async () => {
        const report = await ROLES_IMPORTER.preview(contextOver(TABLES));
        const roles = (report.details as { roles: { name: string; target: { kind: string; name: string }; superAdmin: boolean; members: number; mapped: string[]; unmapped: string[] }[] }).roles;
        expect(roles.map((one) => [one.name, one.target.kind, one.target.name, one.superAdmin, one.members])).toEqual([
            ["Yönetici", "create", "yonetici", true, 1],
            // Called "Admin" there; becomes its own role here, not core's admin.
            ["Admin", "create", "leaderos-admin", false, 1],
            ["Rehber", "create", "rehber", false, 1],
        ]);
        expect(roles[2].unmapped).toEqual(["MANAGE_BAZAAR"]);
        expect(line(report, "roleSuperAdmin")?.samples).toEqual(["Yönetici"]);
        expect(line(report, "permissionUnmapped")?.samples).toContain("Admin: MANAGE_STORE");
    });

    it("joins two old roles to one existing role never, so a lower rank does not inherit a higher one", async () => {
        // Seen on a real site: "Moderatör" and "Moderatör(-)" both spell
        // `moderator`, and joining both would hand the lesser rank's members
        // everything the full one may do.
        role.table.rows.push({ id: "role-mod", name: "moderator", displayName: "Moderator", priority: 70 });
        const tables = {
            ...TABLES,
            Roles: [
                { id: "7", name: "Moderatör", slug: "moderator", priority: "50" },
                { id: "8", name: "Moderatör(-)", slug: "moderator", priority: "40" },
            ],
        };
        const report = await ROLES_IMPORTER.preview(contextOver(tables));
        const roles = (report.details as { roles: { name: string; target: { kind: string; name: string } }[] }).roles;
        expect(roles.map((one) => [one.target.kind, one.target.name])).toEqual([
            ["merge", "moderator"],
            ["create", "leaderos-moderator"],
        ]);
    });

    it("must be confirmed before anything is applied", () => {
        const importers = [ROLES_IMPORTER];
        expect(() => assertConfirmed(importers, { step: "apply", source: "leaderos", options: {} })).toThrow(UnconfirmedStep);
        expect(() => assertConfirmed(importers, { step: "apply", source: "leaderos", options: confirmed() })).not.toThrow();
        expect(() => assertConfirmed(importers, { step: "preview", source: "leaderos", options: {} })).not.toThrow();
    });
});

describe("applying the roles", () => {
    it("never makes a super-admin role this site's admin without the operator's tick", async () => {
        const report = await run();
        expect(userRole.table.rows.some((row) => row.roleId === "role-admin")).toBe(false);
        const made = roleNamed("yonetici");
        expect(made).toMatchObject({ displayName: "Yönetici" });
        expect(permissionsOf(made?.id)).toEqual([]);
        expect(userRole.table.rows.find((row) => row.userId === "u-owner")?.roleId).toBe(made?.id);
        expect(line(report, "roleAdmin")).toBeUndefined();
    });

    it("makes it admin only when ticked, and only for a role that was super-admin", async () => {
        await run(confirmed({ 1: { permissions: [], admin: true, skip: false }, 2: { permissions: ["admin.access"], admin: true, skip: false } }));
        expect(userRole.table.rows.find((row) => row.userId === "u-owner")?.roleId).toBe("role-admin");
        // Role 2 was never super-admin: the tick is ignored.
        expect(userRole.table.rows.find((row) => row.userId === "u-manager")?.roleId).toBe(roleNamed("leaderos-admin")?.id);
    });

    it("gives the permissions the operator left ticked, and places staff by what the role can do", async () => {
        await run(confirmed({ 3: { permissions: ["tickets.manage", "store.manage"], admin: false, skip: false } }));
        const helper = roleNamed("rehber");
        // A name the preview never offered cannot be slipped in.
        expect(permissionsOf(helper?.id)).toEqual(["tickets.manage"]);
        expect(helper?.priority).toBe(10);
        const manager = roleNamed("leaderos-admin");
        expect(permissionsOf(manager?.id)).toEqual(["admin.access", "admin.users"]);
        expect(manager?.priority).toBe(90);
        // An expired grant on the old site is not carried.
        expect(userRole.table.rows.filter((row) => row.roleId === helper?.id).map((row) => row.userId)).toEqual(["u-helper"]);
    });

    it("run again, creates no second role, permission or grant", async () => {
        const first = await run();
        expect(line(first, "granted")?.count).toBe(3);
        const counts = [role.table.rows.length, rolePermission.table.rows.length, userRole.table.rows.length, siteImportRecord.table.rows.length];
        const again = await run();
        expect([role.table.rows.length, rolePermission.table.rows.length, userRole.table.rows.length, siteImportRecord.table.rows.length]).toEqual(counts);
        expect(line(again, "roleUpdated")?.count).toBe(3);
        // Seen on a real re-run: it reported every grant again although none was added.
        expect(line(again, "granted")).toBeUndefined();
    });

    it("never takes away a permission this site set, and skips a role when asked", async () => {
        role.table.rows.push({ id: "role-helper", name: "rehber", displayName: "Rehber", priority: 20 });
        rolePermission.table.rows.push({ id: "p1", roleId: "role-helper", permission: "admin.moderation", state: "NEVER" });
        await run(confirmed({ 2: { permissions: [], admin: false, skip: true } }));
        expect(rolePermission.table.rows.find((row) => row.permission === "admin.moderation")?.state).toBe("NEVER");
        expect(permissionsOf("role-helper")).toEqual(["admin.access", "admin.moderation", "tickets.departments", "tickets.manage"]);
        expect(roleNamed("leaderos-admin")).toBeUndefined();
    });
});
