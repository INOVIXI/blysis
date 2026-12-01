/**
 * What each LeaderOS role would become here, decided before anything is
 * written, from LeaderOS's `Roles`, `Permissions`, `RolePermissions` and
 * `AccountRoles` (the same four tables in 5.x and the current release).
 *
 * A role joins one already here with the same name, so an operator who made
 * their staff roles first is not given a second copy of each. The one name it
 * never joins on its own is `admin`: that role is everything on this site, and
 * a LeaderOS role called "Admin" that could only manage the shop must not
 * become it by a coincidence of spelling. Becoming `admin` takes the
 * operator's tick, and only a role that held LeaderOS's own super-admin
 * permission is offered it.
 */
import { mapPermissions, SUPER_ADMIN } from "./permission-map";
import { mysqlDate } from "./leaderos";
import type { SourceRow } from "./sql-dump";

/** The roles importer's id, which the screen keys the roles step by. */
export const ROLES_IMPORTER_ID = "roles";

/** Core's all-powerful role; a role's name decides nothing else (`src/core/lib/roles.ts`). */
export const ADMIN_ROLE = "admin";

export interface ExistingRole {
    id: string;
    name: string;
    displayName: string;
}

export type RoleTarget =
    | { kind: "create"; name: string }
    | { kind: "merge"; roleId: string; name: string }
    | { kind: "known"; roleId: string; name: string };

export interface RolePreview {
    externalId: string;
    name: string;
    priority: number;
    /** Members holding it now on the old site, expired grants left out. */
    members: number;
    /** It held LeaderOS's super-admin permission. Never made `admin` without a tick. */
    superAdmin: boolean;
    target: RoleTarget;
    /** This site's permissions its LeaderOS ones become. */
    mapped: string[];
    /** LeaderOS permissions with no equivalent here. */
    unmapped: string[];
}

/** What the operator set for one role on the roles step. */
export interface RoleChoice {
    permissions: string[];
    /** Make it this site's `admin` role. Only honoured for a super-admin role. */
    admin: boolean;
    skip: boolean;
}

export interface RolesOptions {
    confirmed: boolean;
    roles: Record<string, RoleChoice>;
}

const NEVER_EXPIRES = "1000-01-01 00:00:00";

function text(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

/** A role name as this site writes them: lowercase letters, digits and hyphens. */
export function roleSlug(value: string): string {
    return value.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ı/g, "i")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "role";
}

/** When a grant ends, null when it does not, or `expired` when it already has. */
export function grantExpiry(value: unknown, now: Date): Date | null | "expired" {
    const raw = text(value);
    if (raw === "" || raw === NEVER_EXPIRES) return null;
    const ends = mysqlDate(raw);
    if (ends === null) return null;
    return ends <= now ? "expired" : ends;
}

export interface RoleTables {
    roles: SourceRow[];
    permissions: SourceRow[];
    rolePermissions: SourceRow[];
    accountRoles: SourceRow[];
}

export function planRoles(
    tables: RoleTables,
    existing: ExistingRole[],
    imported: Map<string, string>,
    available: ReadonlySet<string>,
    now: Date,
): RolePreview[] {
    const permissionName = new Map(tables.permissions.map((row) => [text(row.id), text(row.name)]));
    const held = new Map<string, string[]>();
    for (const row of tables.rolePermissions) {
        const name = permissionName.get(text(row.permissionID));
        if (!name) continue;
        const list = held.get(text(row.roleID)) ?? [];
        list.push(name);
        held.set(text(row.roleID), list);
    }
    const members = new Map<string, number>();
    for (const row of tables.accountRoles) {
        if (grantExpiry(row.expiryDate, now) === "expired") continue;
        members.set(text(row.roleID), (members.get(text(row.roleID)) ?? 0) + 1);
    }

    const present = new Map(existing.map((role) => [role.id, role]));
    const taken = new Set(existing.map((role) => role.name));
    const claimed = new Set<string>();
    // Highest first, so of two old roles reaching for one existing role the
    // higher rank is the one that joins it, and the list reads as a ladder.
    const ranked = [...tables.roles].sort((a, b) => (Number(text(b.priority)) || 0) - (Number(text(a.priority)) || 0));
    const out: RolePreview[] = [];
    for (const row of ranked) {
        const externalId = text(row.id);
        if (!externalId) continue;
        const name = text(row.name) || text(row.slug) || externalId;
        const names = held.get(externalId) ?? [];
        const { mapped, unmapped } = mapPermissions(names, available);

        let target: RoleTarget;
        const known = imported.get(externalId);
        // One existing role takes in one old role at most. Two that spell
        // alike - "Moderatör" and "Moderatör(-)" on a real site - would
        // otherwise share one set of permissions, and the lower rank would
        // gain everything the higher may do. The higher, met first, joins.
        const sameName = existing.find((role) => role.name !== ADMIN_ROLE && !claimed.has(role.id)
            && (role.name === roleSlug(text(row.slug) || name) || role.displayName.toLowerCase() === name.toLowerCase()));
        if (known && present.has(known)) {
            target = { kind: "known", roleId: known, name: (present.get(known) as ExistingRole).name };
            claimed.add(known);
        } else if (sameName) {
            target = { kind: "merge", roleId: sameName.id, name: sameName.name };
            claimed.add(sameName.id);
        } else {
            let slug = roleSlug(text(row.slug) || name);
            if (slug === ADMIN_ROLE || taken.has(slug)) slug = `leaderos-${slug}`;
            for (let n = 2; taken.has(slug); n++) slug = `${slug.replace(/-\d+$/, "")}-${n}`;
            taken.add(slug);
            target = { kind: "create", name: slug };
        }

        out.push({
            externalId,
            name,
            priority: Number.isFinite(Number(text(row.priority))) ? Number(text(row.priority)) : 0,
            members: members.get(externalId) ?? 0,
            superAdmin: names.includes(SUPER_ADMIN),
            target,
            mapped,
            unmapped,
        });
    }
    return out;
}

/**
 * What the operator set for a role, or what the preview suggested when they
 * set nothing: every mapped permission, never `admin`.
 */
export function choiceFor(role: RolePreview, options: RolesOptions | null): RoleChoice {
    const set = options?.roles[role.externalId];
    return {
        // Only names the preview offered: the screen cannot widen a role
        // beyond what its LeaderOS permissions map to here.
        permissions: set ? set.permissions.filter((permission) => role.mapped.includes(permission)) : role.mapped,
        admin: role.superAdmin && set?.admin === true,
        skip: set?.skip === true,
    };
}

/** Read without trusting: the request carries whatever the screen sent. */
export function rolesOptionsOf(value: unknown): RolesOptions | null {
    if (typeof value !== "object" || value === null) return null;
    const raw = value as { confirmed?: unknown; roles?: unknown };
    const roles: Record<string, RoleChoice> = {};
    if (typeof raw.roles === "object" && raw.roles !== null) {
        for (const [id, choice] of Object.entries(raw.roles as Record<string, unknown>)) {
            if (typeof choice !== "object" || choice === null) continue;
            const c = choice as { permissions?: unknown; admin?: unknown; skip?: unknown };
            roles[id] = {
                permissions: Array.isArray(c.permissions) ? c.permissions.filter((p): p is string => typeof p === "string") : [],
                admin: c.admin === true,
                skip: c.skip === true,
            };
        }
    }
    return { confirmed: raw.confirmed === true, roles };
}

/**
 * Where a created role sits. Priority is also what makes a role staff here
 * (`STAFF_ROLE_PRIORITY`, 50), so it follows what the role can do rather
 * than LeaderOS's number: a role that opens the panel is staff, one that
 * does not stays below the line however LeaderOS ranked it.
 */
export function priorityFor(leaderos: number, permissions: string[]): number {
    const staff = permissions.includes("admin.access");
    const value = Math.round(Number.isFinite(leaderos) ? leaderos : 0);
    return staff ? Math.min(99, Math.max(50, value)) : Math.min(49, Math.max(0, value));
}
