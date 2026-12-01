/**
 * A site to import into, in memory: core's members and roles, this module's
 * record table, and a credits module that behaves as the real one does - a
 * balance on the member, a ledger row under the id it is handed, and a
 * duplicate id refused the way the primary key refuses it.
 *
 * The SDK mocks in each test file point at what this exports.
 */
import { fakeTable, fakeTransaction } from "../game-connect/fake-prisma";
import type { SourceRow } from "@/modules/site-import/lib/sql-dump";

export const user = fakeTable(
    () => ({ isBanned: false, bannedAt: null, password: null, emailVerified: null, creditBalance: 0, createdAt: new Date("2026-11-01T00:00:00Z") }),
    "id",
    [["username"], ["email"]],
);
export const siteImportRecord = fakeTable(() => ({ credits: 0, merged: false }), "id", [["source", "kind", "externalId"]]);
export const role = fakeTable(() => ({}), "id", [["name"]]);
export const creditTransaction = fakeTable(() => ({}), "id");
export const rolePermission = fakeTable(() => ({}), "id", [["roleId", "permission"]]);
export const userRole = fakeTable(() => ({ expiresAt: null }), "id", [["userId", "roleId"]]);

const client: Record<string, unknown> = { user, siteImportRecord, role, creditTransaction, rolePermission, userRole };
client.$transaction = fakeTransaction(client, [user.table, siteImportRecord.table, role.table, creditTransaction.table]);
export const db = client;

/** Core's `grantRole` as far as an import sees it: one row per member and role, extended rather than doubled. */
export async function grantRole(userId: string, roleId: string, options: { expiresAt?: Date | null; source?: string } = {}): Promise<void> {
    const held = userRole.table.rows.find((row) => row.userId === userId && row.roleId === roleId);
    if (held) {
        if (held.expiresAt !== null && (options.expiresAt ?? null) === null) held.expiresAt = null;
        return;
    }
    await userRole.create({ data: { userId, roleId, expiresAt: options.expiresAt ?? null, source: options.source ?? "manual" } });
}

export const site = {
    /** Whether a credits module is installed and answering. */
    credits: true,
    legacyAccepted: false,
    placeholders: 0,
};

/** The filter bus, answering as the installed modules would. */
export async function applyFiltersAsync(name: string, value: unknown, context?: unknown): Promise<unknown> {
    if (name === "credits.balance") return site.credits ? 0 : value;
    if (name !== "credit.change" || !site.credits) return value;
    const movement = context as { userId: string; amount: number; type: string; ledgerId?: string };
    const holder = user.table.rows.find((row) => row.id === movement.userId);
    if (!holder) return { applied: false };
    if (movement.amount < 0 && (holder.creditBalance as number) < -movement.amount) return { applied: false };
    // The ledger row first, as the credits module writes it: a duplicate id
    // throws here and the caller's transaction takes the balance back with it.
    await creditTransaction.create({ data: { id: movement.ledgerId, userId: movement.userId, amount: movement.amount, type: movement.type } });
    holder.creditBalance = Math.round(((holder.creditBalance as number) + movement.amount) * 100) / 100;
    return { applied: true };
}

export function resetSite(): void {
    user.table.rows = [{ id: "admin", username: "Admin", email: "owner@example.com", isBanned: false, creditBalance: 0 }];
    siteImportRecord.table.rows = [];
    role.table.rows = [];
    creditTransaction.table.rows = [];
    rolePermission.table.rows = [];
    userRole.table.rows = [];
    site.credits = true;
    site.legacyAccepted = false;
    site.placeholders = 0;
}

/** A LeaderOS `Accounts` row with the columns both releases have. */
export function account(id: number, realname: string, extra: Partial<Record<string, string | null>> = {}): SourceRow {
    return {
        id: String(id),
        username: realname.toLowerCase(),
        realname,
        email: `${realname.toLowerCase()}@example.com`,
        password: `$2y$10$${"a".repeat(53)}`,
        credit: "0.00",
        isVerified: "1",
        creationDate: "2021-05-06 07:08:09",
        ...extra,
    };
}

/** A context reading from fixed tables, as a database or a dump would hand them over. */
export function contextOver(
    tables: Record<string, SourceRow[]>,
    decisions: Record<string, string> = {},
    options: Record<string, unknown> = {},
    members: Map<string, string> = new Map(),
): SiteImportContext {
    return {
        source: "leaderos",
        read: async (table) => tables[table] ?? null,
        decisions,
        options,
        members,
        actorId: "admin",
        recall: async () => null,
        // The record table, as `run.ts` writes it.
        remember: async (kind, externalId, localId) => {
            await siteImportRecord.upsert({
                where: { source_kind_externalId: { source: "leaderos", kind, externalId } },
                create: { source: "leaderos", kind, externalId, localId },
                update: { localId },
            });
        },
    };
}
