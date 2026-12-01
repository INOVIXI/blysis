/**
 * The old site's roles and who held them.
 *
 * Runs after the members, so a grant can find the account its holder became.
 * The roles step on the screen is the operator's: each role's target, the
 * permissions it gets (ticked boxes, from what its LeaderOS permissions map
 * to here) and whether it is skipped. Nothing is applied until that step is
 * confirmed (`confirms`), because a role is the one thing an import writes
 * that decides what somebody may do on the site.
 *
 * Permissions are only ever added. A role that already existed keeps what
 * the operator gave it, including a permission they set to never: an import
 * may widen what the old site allowed onto a new role, and never narrows or
 * overrides a decision made here.
 */
import {
    grantRole,
    log,
    prisma,
    sitePermissionNames,
} from "@/core/sdk/server";
import { LEADEROS_SOURCE } from "./leaderos";
import { Tally, linesOf } from "./report";
import {
    ADMIN_ROLE,
    choiceFor,
    grantExpiry,
    planRoles,
    priorityFor,
    ROLES_IMPORTER_ID,
    rolesOptionsOf,
    type RolePreview,
} from "./role-plan";

const KIND = "role";
const SAMPLES = 8;

async function load(context: SiteImportContext) {
    const [roles, permissions, rolePermissions, accountRoles, accountPermissions] = await Promise.all([
        context.read("Roles"),
        context.read("Permissions"),
        context.read("RolePermissions"),
        context.read("AccountRoles"),
        context.read("AccountPermissions"),
    ]);
    if (roles === null) return null;
    const [existing, records, available] = await Promise.all([
        prisma.role.findMany({ select: { id: true, name: true, displayName: true } }),
        prisma.siteImportRecord.findMany({
            where: { source: context.source, kind: KIND },
            select: { externalId: true, localId: true },
        }),
        sitePermissionNames(),
    ]);
    const tables = { roles, permissions: permissions ?? [], rolePermissions: rolePermissions ?? [], accountRoles: accountRoles ?? [] };
    const plan = planRoles(
        tables,
        existing,
        new Map(records.map((record) => [record.externalId, record.localId])),
        new Set(available),
        new Date(),
    );
    return { plan, tables, accountPermissions: accountPermissions ?? [] };
}

async function preview(context: SiteImportContext): Promise<SiteImportReport> {
    if (context.source !== LEADEROS_SOURCE) return { lines: [], choices: [] };
    const loaded = await load(context);
    if (!loaded) return { lines: [], choices: [] };
    const tally = new Tally(SAMPLES);
    for (const role of loaded.plan) {
        tally.add(role.target.kind === "create" ? "roleCreate" : role.target.kind === "merge" ? "roleMerge" : "roleKnown", role.name);
        if (role.superAdmin) tally.add("roleSuperAdmin", role.name);
        for (const name of role.unmapped) tally.add("permissionUnmapped", `${role.name}: ${name}`);
    }
    const ownPermissions = new Set(loaded.accountPermissions.map((row) => String(row.accountID ?? "")));
    ownPermissions.delete("");
    for (const account of ownPermissions) tally.add("accountPermissions", `#${account}`);
    return { ...linesOf(tally), details: { roles: loaded.plan } };
}

async function roleFor(context: SiteImportContext, role: RolePreview, permissions: string[], admin: boolean): Promise<string | null> {
    if (admin) {
        const found = await prisma.role.findUnique({ where: { name: ADMIN_ROLE }, select: { id: true } });
        return found?.id ?? null;
    }
    if (role.target.kind !== "create") return role.target.roleId;
    const created = await prisma.role.create({
        data: { name: role.target.name, displayName: role.name, priority: priorityFor(role.priority, permissions) },
        select: { id: true },
    });
    return created.id;
}

async function apply(context: SiteImportContext): Promise<SiteImportReport> {
    if (context.source !== LEADEROS_SOURCE) return { lines: [], choices: [] };
    const loaded = await load(context);
    if (!loaded) return { lines: [], choices: [] };
    const options = rolesOptionsOf(context.options[ROLES_IMPORTER_ID]);
    const tally = new Tally(SAMPLES);
    const now = new Date();

    for (const role of loaded.plan) {
        const choice = choiceFor(role, options);
        if (choice.skip) {
            tally.add("roleSkipped", role.name);
            continue;
        }
        try {
            const roleId = await roleFor(context, role, choice.permissions, choice.admin);
            if (!roleId) {
                tally.add("failed", role.name);
                continue;
            }
            // The admin role holds everything already; rows on it would be noise.
            if (!choice.admin) {
                for (const permission of choice.permissions) {
                    await prisma.rolePermission.upsert({
                        where: { roleId_permission: { roleId, permission } },
                        create: { roleId, permission, state: "ALLOW" },
                        update: {},
                    });
                }
            }
            await context.remember(KIND, role.externalId, roleId);
            tally.add(choice.admin ? "roleAdmin" : role.target.kind === "create" ? "roleCreated" : role.target.kind === "merge" ? "roleMerged" : "roleUpdated", role.name);

            for (const grant of loaded.tables.accountRoles) {
                if (String(grant.roleID ?? "") !== role.externalId) continue;
                const expiry = grantExpiry(grant.expiryDate, now);
                if (expiry === "expired") continue;
                const userId = context.members.get(String(grant.accountID ?? ""));
                if (!userId) {
                    tally.add("grantNoMember", `${role.name}: #${String(grant.accountID ?? "")}`);
                    continue;
                }
                // Extends rather than duplicates: a second run grants nothing
                // new, and says so rather than counting every grant again.
                const held = await prisma.userRole.findUnique({
                    where: { userId_roleId: { userId, roleId } },
                    select: { id: true },
                });
                await grantRole(userId, roleId, { expiresAt: expiry, source: "site-import" });
                if (!held) tally.add("granted", role.name);
            }
        } catch (err) {
            tally.add("failed", role.name);
            log.warn("[site-import] a role was not brought over", {
                externalId: role.externalId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return linesOf(tally);
}

export const ROLES_IMPORTER: SiteImporter = {
    id: ROLES_IMPORTER_ID,
    labelKey: "siteImport.imp_roles",
    tables: { [LEADEROS_SOURCE]: ["Roles", "Permissions", "RolePermissions", "AccountRoles", "AccountPermissions"] },
    confirms: true,
    preview,
    apply,
};
