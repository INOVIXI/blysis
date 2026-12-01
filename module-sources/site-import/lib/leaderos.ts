/**
 * A LeaderOS account, read into the shape this module plans with.
 *
 * Read from LeaderOS's own schema (`apps/install` in both the 5.x and the
 * current release): `Accounts` holds the name, address, hash, credit and
 * creation date, and `BannedAccounts` the bans. The current release dropped
 * the AuthMe columns 5.x shared with the game server, and a 5.x table shared
 * with AuthMe may carry AuthMe's `regdate` as well, so nothing here assumes a
 * column beyond the ones both have.
 *
 * Three things in the data are known to be wrong more often than not, from
 * two migrations done by hand before this module existed:
 *
 * - The address. 5.x defaults the column to `your@email.com`, and an account
 *   made in game through AuthMe never had a chance to change it.
 * - The name. `realname` is what the player typed, `username` its lowercase
 *   copy; a Bedrock player arrives with Floodgate's `.` in front, which no
 *   site username rule accepts.
 * - The hash. LeaderOS hashes with whatever its `passwordType` setting said
 *   at the time - AuthMe's SHA256, bare MD5 or bcrypt - and a site that
 *   changed the setting has all three in one column. The hash is classified
 *   by its shape, never by the setting.
 */
import type { SourceRow } from "./sql-dump";

export const LEADEROS_SOURCE = "leaderos";

/** What the members importer reads from a LeaderOS database. */
export const LEADEROS_MEMBER_TABLES = ["Accounts", "BannedAccounts"];

export interface SourceAccount {
    externalId: string;
    name: string;
    /** Null when the old site held nothing that could be delivered to. */
    email: string | null;
    passwordHash: string | null;
    createdAt: Date | null;
    /** Whether the old site counted the address as proved. */
    emailVerified: boolean;
    /** In hundredths: the column is DECIMAL(8,2), and a float is not money. */
    creditCents: number;
    /** When a site ban that is still in force began, or null. */
    bannedAt: Date | null;
}

/** The 5.x column default, and what an account made in game keeps. */
const NOT_AN_ADDRESS = new Set(["your@email.com"]);
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** LeaderOS writes a permanent ban's expiry as this. */
const NEVER_EXPIRES = "1000-01-01 00:00:00";
/** `BannedAccounts.categoryID` 1 is the site; 2 and 3 are support and comments. */
const SITE_BAN = "1";

function text(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function usableAddress(value: unknown): string | null {
    const address = text(value);
    if (address.length > 254 || !ADDRESS.test(address)) return null;
    if (NOT_AN_ADDRESS.has(address.toLowerCase())) return null;
    return address;
}

/**
 * MySQL's `DATETIME` as LeaderOS wrote it, read as UTC. The old server's own
 * zone is not in the database, and a sign-up date a few hours out is a better
 * answer than none.
 */
export function mysqlDate(value: unknown): Date | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text(value));
    if (!match) return null;
    const [, year] = match;
    // `0000-00-00` and LeaderOS's own `1000-01-01` both mean "never".
    if (Number(year) < 1971) return null;
    const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
    return Number.isNaN(date.getTime()) ? null : date;
}

export function creditCents(value: unknown): number {
    const amount = Number(text(value));
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    return Math.round(amount * 100);
}

function activeSiteBans(bans: SourceRow[] | null, now: Date): Map<string, Date> {
    const started = new Map<string, Date>();
    for (const ban of bans ?? []) {
        if (text(ban.categoryID) !== SITE_BAN) continue;
        const expiry = text(ban.expiryDate);
        const ends = mysqlDate(expiry);
        if (expiry !== NEVER_EXPIRES && (ends === null || ends <= now)) continue;
        const account = text(ban.accountID);
        const from = mysqlDate(ban.creationDate) ?? now;
        const known = started.get(account);
        if (!known || from < known) started.set(account, from);
    }
    return started;
}

export function leaderosAccounts(accounts: SourceRow[], bans: SourceRow[] | null, now: Date): SourceAccount[] {
    const banned = activeSiteBans(bans, now);
    const out: SourceAccount[] = [];
    for (const row of accounts) {
        const externalId = text(row.id);
        if (!externalId) continue;
        // AuthMe's `regdate` is milliseconds, on the 5.x tables that share
        // AuthMe's; it stands in only where the creation date is missing.
        const regdate = Number(text(row.regdate));
        const createdAt = mysqlDate(row.creationDate)
            ?? (Number.isFinite(regdate) && regdate > 0 ? new Date(regdate) : null);
        out.push({
            externalId,
            name: text(row.realname) || text(row.username),
            email: usableAddress(row.email),
            passwordHash: text(row.password) || null,
            createdAt,
            emailVerified: text(row.isVerified) === "1",
            creditCents: creditCents(row.credit),
            bannedAt: banned.get(externalId) ?? null,
        });
    }
    // The order the old site made them in, so the earlier of two accounts
    // sharing an address is the one that keeps it.
    return out.sort((a, b) => Number(a.externalId) - Number(b.externalId) || a.externalId.localeCompare(b.externalId));
}
