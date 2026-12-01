/**
 * What an import would do to each account, decided before anything is written.
 *
 * The preview and the apply both come from this one function, so what the
 * operator agreed to is what happens: an apply plans again from the source as
 * it is now, with the operator's answers, and does exactly that.
 *
 * Two LeaderOS migrations done by hand shaped the classes. About one name in
 * twenty fails a site's username rule, and those have to be counted where the
 * operator can see them rather than vanishing. And the owner's own LeaderOS
 * account collided with the admin account the site was set up with and was
 * skipped without a word, which took their balance with it. A name or address
 * that already belongs to somebody here is therefore never decided silently:
 * it is a class of its own, and the operator says whether those accounts join
 * the existing one or stay behind.
 */
import type { SourceAccount } from "./leaderos";

export type Decision = "merge" | "skip";

/** The two collisions an operator rules on, each for the whole class. */
export interface Decisions {
    nameTaken: Decision;
    emailTaken: Decision;
}

export interface ExistingMember {
    id: string;
    username: string;
    email: string;
}

export interface ImportedRecord {
    localId: string;
    /** Hundredths already moved for this account by earlier runs. */
    creditCents: number;
    /** True when the account was joined to one that already existed. */
    merged: boolean;
}

/** How this site reads a stored hash. */
export type HashReading = "readable" | "legacy" | "unreadable";

export type SkipReason = "invalidName" | "duplicateInSource" | "nameTaken" | "emailTaken" | "removedHere";

export type PlannedAccount =
    | { kind: "create"; account: SourceAccount; email: string | null; password: string | null; legacyPassword: boolean }
    | { kind: "merge"; account: SourceAccount; userId: string; collision: "nameTaken" | "emailTaken" }
    | { kind: "update"; account: SourceAccount; userId: string; record: ImportedRecord }
    | { kind: "skip"; account: SourceAccount; reason: SkipReason };

export interface PlanInput {
    accounts: SourceAccount[];
    existing: ExistingMember[];
    /** By the old site's account id. */
    imported: Map<string, ImportedRecord>;
    nameAllowed: (name: string) => boolean;
    readHash: (hash: string) => HashReading;
    decisions: Decisions;
}

export function planMembers(input: PlanInput): PlannedAccount[] {
    const byName = new Map(input.existing.map((member) => [member.username.toLowerCase(), member]));
    const byEmail = new Map(input.existing.map((member) => [member.email.toLowerCase(), member]));
    const present = new Set(input.existing.map((member) => member.id));
    const namesSeen = new Set<string>();
    const emailsSeen = new Set<string>();
    const plan: PlannedAccount[] = [];

    for (const account of input.accounts) {
        const record = input.imported.get(account.externalId);
        if (record) {
            // A run before this one brought it over. An account deleted here
            // since stays deleted: bringing it back is not this tool's call.
            plan.push(present.has(record.localId)
                ? { kind: "update", account, userId: record.localId, record }
                : { kind: "skip", account, reason: "removedHere" });
            continue;
        }

        const nameKey = account.name.toLowerCase();
        if (!account.name || !input.nameAllowed(account.name)) {
            plan.push({ kind: "skip", account, reason: "invalidName" });
            continue;
        }
        if (namesSeen.has(nameKey)) {
            plan.push({ kind: "skip", account, reason: "duplicateInSource" });
            continue;
        }
        namesSeen.add(nameKey);

        const emailKey = account.email?.toLowerCase() ?? null;
        const sameName = byName.get(nameKey);
        const sameEmail = emailKey ? byEmail.get(emailKey) : undefined;
        const collision = sameName ? "nameTaken" : sameEmail ? "emailTaken" : null;
        if (collision) {
            const target = (sameName ?? sameEmail) as ExistingMember;
            plan.push(input.decisions[collision] === "merge"
                ? { kind: "merge", account, userId: target.id, collision }
                : { kind: "skip", account, reason: collision });
            continue;
        }

        // Two old accounts sharing one address: the older keeps it, and the
        // other gets the placeholder an account with none gets, so neither is
        // lost to a unique key.
        let email = account.email;
        if (emailKey && emailsSeen.has(emailKey)) email = null;
        if (emailKey) emailsSeen.add(emailKey);

        const reading = account.passwordHash ? input.readHash(account.passwordHash) : "unreadable";
        plan.push({
            kind: "create",
            account,
            email,
            // A hash nothing here can check is not kept: it would sit on the
            // row looking like a password and refuse every one typed.
            password: reading === "unreadable" ? null : account.passwordHash,
            legacyPassword: reading === "legacy",
        });
    }
    return plan;
}

/** Hundredths still to move for an account: what the old site holds less what earlier runs moved. */
export function creditDelta(entry: PlannedAccount): number {
    if (entry.kind === "skip") return 0;
    const moved = entry.kind === "update" ? entry.record.creditCents : 0;
    return entry.account.creditCents - moved;
}
