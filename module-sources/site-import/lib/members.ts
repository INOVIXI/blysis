/**
 * The members, which are core's and so the one importer this module owns.
 *
 * Accounts are created the way registration creates them: the operator's
 * username rule, the default role, the site's language, and the placeholder
 * address core gives an account that has none. What registration also does -
 * a welcome mail, the `user.registered` hook - is left out on purpose: a
 * thousand welcome mails to people who signed up years ago is a spam report,
 * and a welcome coupon per imported account is a gift nobody decided to give.
 *
 * A hash is stored as the old site stored it, because there is no password
 * here to hash again. bcrypt is read by every site; AuthMe's SHA256 only once
 * the operator allows imported hashes, and the preview says so; anything else,
 * which on LeaderOS means bare MD5, is not kept and that member resets.
 *
 * Credits are not this module's to write. They go through `credit.change`, on
 * the same transaction as the account, under a ledger id built from the
 * account and the amounts, so a retried batch cannot move them twice. With no
 * credits module installed nothing answers, the move is reported as not made,
 * and a later run after installing one moves them then.
 */
import crypto from "crypto";
import { applyFiltersAsync } from "@/core/sdk";
import {
    checkUsername,
    getUsernameRule,
    isLegacyPasswordHash,
    legacyPasswordHashesAccepted,
    log,
    placeholderEmail,
    prisma,
    siteLanguage,
    type PrismaTransaction,
} from "@/core/sdk/server";
import { LEADEROS_MEMBER_TABLES, LEADEROS_SOURCE, leaderosAccounts, type SourceAccount } from "./leaderos";
import {
    creditDelta,
    planMembers,
    type Decision,
    type ExistingMember,
    type HashReading,
    type ImportedRecord,
    type PlannedAccount,
} from "./plan";
import { linesOf, Tally } from "./report";

const KIND = "member";
const SAMPLES = 8;
/** The ledger's word for a balance an operator put there. */
const CREDIT_TYPE = "admin_grant";

const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

function readHash(hash: string): HashReading {
    if (BCRYPT.test(hash)) return "readable";
    if (isLegacyPasswordHash(hash)) return "legacy";
    return "unreadable";
}

function decisionOf(value: string | undefined): Decision {
    return value === "merge" ? "merge" : "skip";
}

async function plan(context: SiteImportContext): Promise<PlannedAccount[] | null> {
    const rows = await context.read("Accounts");
    if (rows === null) return null;
    const bans = await context.read("BannedAccounts");

    const accounts = leaderosAccounts(rows, bans, new Date());
    const [records, naming] = await Promise.all([
        prisma.siteImportRecord.findMany({
            where: { source: context.source, kind: KIND },
            select: { externalId: true, localId: true, credits: true, merged: true },
        }),
        getUsernameRule(),
    ]);
    const imported = new Map<string, ImportedRecord>(records.map((record) => [record.externalId, {
        localId: record.localId,
        creditCents: Math.round(Number(record.credits) * 100),
        merged: record.merged,
    }]));

    return planMembers({
        accounts,
        existing: await membersMet(accounts, records.map((record) => record.localId)),
        imported,
        nameAllowed: (name) => checkUsername(name, naming.rule, naming.minLength).ok,
        readHash,
        decisions: {
            nameTaken: decisionOf(context.decisions.nameTaken),
            emailTaken: decisionOf(context.decisions.emailTaken),
        },
    });
}

/**
 * Postgres binds at most 32767 values to one statement, and an old site's
 * names, addresses and earlier records can pass that together.
 */
const LOOKUP_CHUNK = 5000;

/**
 * The members here an import could meet: the ones earlier runs made or
 * joined, and any holding a name or address the old site brings. Asked for by
 * those values rather than by reading every member, so a large site already
 * running is not read whole for an import of a small one.
 */
async function membersMet(accounts: SourceAccount[], localIds: string[]): Promise<ExistingMember[]> {
    const names = accounts.map((account) => account.name.toLowerCase()).filter(Boolean);
    const emails = accounts.flatMap((account) => (account.email ? [account.email.toLowerCase()] : []));
    const found = new Map<string, ExistingMember>();
    const select = { id: true, username: true, email: true } as const;
    for (let at = 0; at < Math.max(names.length, emails.length, localIds.length); at += LOOKUP_CHUNK) {
        const rows = await prisma.user.findMany({
            where: {
                OR: [
                    { id: { in: localIds.slice(at, at + LOOKUP_CHUNK) } },
                    { username: { in: names.slice(at, at + LOOKUP_CHUNK), mode: "insensitive" } },
                    { email: { in: emails.slice(at, at + LOOKUP_CHUNK), mode: "insensitive" } },
                ],
            },
            select,
        });
        for (const row of rows) found.set(row.id, row);
    }
    return [...found.values()];
}

/** True when something on this site keeps a credit balance. */
async function creditsKept(userId: string): Promise<boolean> {
    return (await applyFiltersAsync("credits.balance", null, { userId })) !== null;
}

function ledgerId(source: string, externalId: string, from: number, to: number): string {
    const material = `${source}:${externalId}:${from}:${to}`;
    return `si_${crypto.createHash("sha256").update(material).digest("hex").slice(0, 40)}`;
}

/** Moves the hundredths still owed, and answers how many the ledger now holds for this account. */
async function settleCredits(
    tx: PrismaTransaction,
    source: string,
    entry: PlannedAccount,
    userId: string,
    tally: Tally,
): Promise<number> {
    const moved = entry.kind === "update" ? entry.record.creditCents : 0;
    const delta = creditDelta(entry);
    if (delta === 0) return moved;
    const answer = await applyFiltersAsync("credit.change", { applied: false }, {
        tx,
        userId,
        amount: delta / 100,
        type: CREDIT_TYPE,
        ledgerId: ledgerId(source, entry.account.externalId, moved, entry.account.creditCents),
    });
    if (!answer.applied) {
        tally.add("creditsNotMoved", entry.account.name);
        return moved;
    }
    tally.add("creditsMoved", entry.account.name, delta);
    return entry.account.creditCents;
}

function previewTally(planned: PlannedAccount[], legacyAccepted: boolean, keepsCredits: boolean): Tally {
    const tally = new Tally(SAMPLES);
    for (const entry of planned) {
        const name = entry.account.name;
        if (entry.kind === "skip") {
            if (entry.reason !== "nameTaken" && entry.reason !== "emailTaken") tally.add(entry.reason, name);
        } else if (entry.kind === "create") {
            tally.add("create", name);
            if (entry.email === null) tally.add("placeholderEmail", name);
            if (entry.password === null) tally.add("passwordReset", name);
            if (entry.legacyPassword) tally.add(legacyAccepted ? "legacyPassword" : "legacyPasswordOff", name);
            if (entry.account.bannedAt) tally.add("banned", name);
        } else {
            tally.add(entry.kind, name);
        }
        const delta = creditDelta(entry);
        if (delta !== 0) tally.add(keepsCredits ? "credits" : "creditsNoModule", name, delta);
    }
    // Counted whatever the answer, so the operator sees the size of what they
    // are ruling on rather than only what the current answer does to it.
    for (const entry of planned) {
        const collision = entry.kind === "merge" ? entry.collision
            : entry.kind === "skip" && (entry.reason === "nameTaken" || entry.reason === "emailTaken") ? entry.reason
                : null;
        if (collision) tally.choose(collision, entry.account.name);
    }
    return tally;
}

async function preview(context: SiteImportContext): Promise<SiteImportReport> {
    if (context.source !== LEADEROS_SOURCE) return { lines: [], choices: [] };
    const planned = await plan(context);
    if (!planned) return linesOf(new Tally(SAMPLES).note("noAccountsTable"));

    for (const entry of planned) {
        if (entry.kind === "merge" || entry.kind === "update") context.members.set(entry.account.externalId, entry.userId);
    }
    const [legacyAccepted, keepsCredits] = await Promise.all([
        legacyPasswordHashesAccepted(),
        creditsKept(context.actorId),
    ]);
    return linesOf(previewTally(planned, legacyAccepted, keepsCredits));
}

async function applyOne(
    context: SiteImportContext,
    entry: Exclude<PlannedAccount, { kind: "skip" }>,
    defaults: Defaults,
    tally: Tally,
): Promise<string> {
    const { account } = entry;
    return prisma.$transaction(async (tx) => {
        if (entry.kind === "create") {
            const created = await tx.user.create({ data: newUser(entry, defaults), select: { id: true } });
            const credits = await settleCredits(tx, context.source, entry, created.id, tally);
            await tx.siteImportRecord.create({
                data: { source: context.source, kind: KIND, externalId: account.externalId, localId: created.id, credits: credits / 100 },
            });
            noteCreated(tally, entry, defaults.legacyAccepted);
            return created.id;
        }

        const credits = await settleCredits(tx, context.source, entry, entry.userId, tally);
        if (entry.kind === "merge") {
            await tx.siteImportRecord.create({
                data: { source: context.source, kind: KIND, externalId: account.externalId, localId: entry.userId, credits: credits / 100, merged: true },
            });
            tally.add("merged", account.name);
            return entry.userId;
        }

        await tx.siteImportRecord.update({
            where: { source_kind_externalId: { source: context.source, kind: KIND, externalId: account.externalId } },
            data: { credits: credits / 100 },
        });
        // A ban placed on the old site since the last run follows the member,
        // onto an account this import made. An import never lifts one: a ban
        // here may be this site's own decision.
        if (account.bannedAt && !entry.record.merged) {
            const banned = await tx.user.updateMany({
                where: { id: entry.userId, isBanned: false },
                data: { isBanned: true, bannedAt: account.bannedAt },
            });
            if (banned.count > 0) tally.add("banned", account.name);
        }
        tally.add("updated", account.name);
        return entry.userId;
    });
}

async function apply(context: SiteImportContext): Promise<SiteImportReport> {
    if (context.source !== LEADEROS_SOURCE) return { lines: [], choices: [] };
    const planned = await plan(context);
    if (!planned) return linesOf(new Tally(SAMPLES).note("noAccountsTable"));

    // The same upsert registration makes, so two first members on a fresh
    // site cannot race each other into a duplicate role.
    const role = await prisma.role.upsert({
        where: { name: "member" },
        update: {},
        create: { name: "member", displayName: "Member", isDefault: true, priority: 0 },
        select: { id: true },
    });
    const defaults = { roleId: role.id, locale: await siteLanguage(), legacyAccepted: await legacyPasswordHashesAccepted() };

    const tally = new Tally(SAMPLES);
    const creates: CreateEntry[] = [];
    const singles: Exclude<PlannedAccount, { kind: "skip" }>[] = [];
    for (const entry of planned) {
        if (entry.kind === "skip") {
            tally.add(entry.reason, entry.account.name);
        } else if (entry.kind === "create") {
            creates.push(entry);
        } else if (entry.kind === "update" && creditDelta(entry) === 0 && !(entry.account.bannedAt && !entry.record.merged)) {
            // Nothing to change. A second run over a large site is mostly
            // these, and a transaction each was most of its time.
            tally.add("updated", entry.account.name);
            context.members.set(entry.account.externalId, entry.userId);
        } else {
            singles.push(entry);
        }
    }

    // New accounts in batches: one statement for many rows, measured on a real
    // site of 478,533 members, where an account each was most of an hour. A
    // batch that fails is taken one account at a time, so one name taken in the
    // meantime costs that account and not the five hundred beside it.
    for (let at = 0; at < creates.length; at += CREATE_BATCH) {
        const batch = creates.slice(at, at + CREATE_BATCH);
        try {
            tally.merge(await createBatch(context, batch, defaults));
        } catch {
            singles.push(...batch);
        }
    }

    for (const entry of singles) {
        // Counted apart and taken in only once it commits, so a rolled-back
        // account never reports credits it did not move.
        const own = new Tally(SAMPLES);
        try {
            const userId = await applyOne(context, entry, defaults, own);
            context.members.set(entry.account.externalId, userId);
            tally.merge(own);
        } catch (err) {
            // Most often a name or address somebody registered between the
            // preview and now, which the unique keys refuse.
            tally.add("failed", entry.account.name);
            log.warn("[site-import] an account was not brought over", {
                externalId: entry.account.externalId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return linesOf(tally);
}

type CreateEntry = Extract<PlannedAccount, { kind: "create" }>;

interface Defaults {
    roleId: string;
    locale: string;
    legacyAccepted: boolean;
}

/**
 * What the preview warned about, said again for the accounts actually made,
 * so the report after an import still counts who needs a new address or a
 * password reset (`an-import-run-twice-adds-nothing-twice.test.ts`).
 */
function noteCreated(tally: Tally, entry: CreateEntry, legacyAccepted: boolean): void {
    const name = entry.account.name;
    tally.add("created", name);
    if (entry.email === null) tally.add("placeholderEmail", name);
    if (entry.password === null) tally.add("passwordReset", name);
    if (entry.legacyPassword) tally.add(legacyAccepted ? "legacyPassword" : "legacyPasswordOff", name);
    if (entry.account.bannedAt) tally.add("banned", name);
}

/** Rows per batch: past this, a statement's parameters near Postgres's ceiling. */
const CREATE_BATCH = 500;

function newUser(entry: CreateEntry, defaults: Defaults) {
    const { account } = entry;
    return {
        username: account.name,
        email: entry.email ?? placeholderEmail(),
        password: entry.password,
        roleId: defaults.roleId,
        locale: defaults.locale,
        ...(account.createdAt ? { createdAt: account.createdAt } : {}),
        emailVerified: entry.email && account.emailVerified ? (account.createdAt ?? new Date()) : null,
        ...(account.bannedAt ? { isBanned: true, bannedAt: account.bannedAt } : {}),
    };
}

async function createBatch(context: SiteImportContext, batch: CreateEntry[], defaults: Defaults): Promise<Tally> {
    const own = new Tally(SAMPLES);
    const committed = await prisma.$transaction(async (tx) => {
        const made = await tx.user.createManyAndReturn({
            data: batch.map((entry) => newUser(entry, defaults)),
            select: { id: true, username: true },
        });
        const byName = new Map(made.map((user) => [user.username, user.id]));
        const records = [];
        for (const entry of batch) {
            const userId = byName.get(entry.account.name);
            if (!userId) throw new Error("a created account did not come back");
            const credits = await settleCredits(tx, context.source, entry, userId, own);
            records.push({ source: context.source, kind: KIND, externalId: entry.account.externalId, localId: userId, credits: credits / 100 });
            noteCreated(own, entry, defaults.legacyAccepted);
        }
        await tx.siteImportRecord.createMany({ data: records });
        return records;
    }, { timeout: 120_000 });
    for (const record of committed) context.members.set(record.externalId, record.localId);
    return own;
}

export const MEMBERS_IMPORTER: SiteImporter = {
    id: "members",
    labelKey: "siteImport.imp_members",
    tables: { [LEADEROS_SOURCE]: LEADEROS_MEMBER_TABLES },
    preview,
    apply,
};
