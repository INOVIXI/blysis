/**
 * Counting what an import did, in the shape the screen reads.
 *
 * The members importer reports in its own words, and each word is a key in
 * this module's catalogue; the tone says how the screen colours it. A word
 * missing from `TONES` is a line the screen would draw in the wrong colour,
 * so the type below makes it a compile error instead.
 */

const TONES = {
    create: "add",
    created: "add",
    update: "same",
    updated: "same",
    merge: "same",
    merged: "same",
    banned: "same",
    legacyPassword: "same",
    credits: "add",
    creditsMoved: "add",
    placeholderEmail: "warn",
    passwordReset: "warn",
    legacyPasswordOff: "warn",
    creditsNoModule: "warn",
    creditsNotMoved: "warn",
    failed: "warn",
    noAccountsTable: "warn",
    invalidName: "skip",
    duplicateInSource: "skip",
    removedHere: "skip",
    nameTaken: "skip",
    emailTaken: "skip",
    roleCreate: "add",
    roleCreated: "add",
    roleMerge: "same",
    roleMerged: "same",
    roleKnown: "same",
    roleUpdated: "same",
    roleSuperAdmin: "warn",
    roleAdmin: "warn",
    roleSkipped: "skip",
    permissionUnmapped: "skip",
    accountPermissions: "warn",
    granted: "add",
    grantNoMember: "skip",
} as const satisfies Record<string, SiteImportLine["tone"]>;

export type LineKey = keyof typeof TONES;

/**
 * The catalogue the words are in. Kept apart from the key in the template
 * below because `a-module-ships-no-string-it-never-says` reads a template
 * as the bare key it builds.
 */
const NAMESPACE = "siteImport";
export type ChoiceKey = "nameTaken" | "emailTaken";

interface Count {
    count: number;
    samples: string[];
    /** Hundredths, summed. */
    cents: number;
}

export class Tally {
    readonly lines = new Map<LineKey, Count>();
    readonly choices = new Map<ChoiceKey, Count>();

    constructor(private readonly samples: number) {}

    /** A line that says something with no rows behind it, such as a missing table. */
    note(key: LineKey): this {
        if (!this.lines.has(key)) this.lines.set(key, { count: 0, samples: [], cents: 0 });
        return this;
    }

    add(key: LineKey, name: string, cents = 0): this {
        this.bump(this.lines, key, name, cents);
        return this;
    }

    /** Takes in what another tally counted: a batch counts apart and is added only once it commits. */
    merge(other: Tally): this {
        for (const [key, count] of other.lines) {
            const into = this.lines.get(key) ?? { count: 0, samples: [], cents: 0 };
            into.count += count.count;
            into.cents += count.cents;
            for (const sample of count.samples) if (into.samples.length < this.samples) into.samples.push(sample);
            this.lines.set(key, into);
        }
        return this;
    }

    choose(key: ChoiceKey, name: string): this {
        this.bump(this.choices, key, name, 0);
        return this;
    }

    private bump<K>(into: Map<K, Count>, key: K, name: string, cents: number): void {
        const count = into.get(key) ?? { count: 0, samples: [], cents: 0 };
        // Counted whatever its name: an account with none is still an
        // account, and leaving it out made the totals miss rows.
        count.count += 1;
        if (name && count.samples.length < this.samples) count.samples.push(name);
        count.cents += cents;
        into.set(key, count);
    }
}

export function linesOf(tally: Tally): SiteImportReport {
    return {
        lines: [...tally.lines].map(([key, count]) => ({
            key,
            labelKey: `${NAMESPACE}.${`rep_${key}`}`,
            count: count.count,
            tone: TONES[key],
            ...(count.samples.length ? { samples: count.samples } : {}),
            ...(count.cents !== 0 ? { amount: count.cents / 100 } : {}),
        })),
        choices: [...tally.choices].map(([key, count]) => ({
            key,
            labelKey: `${NAMESPACE}.${`choice_${key}`}`,
            count: count.count,
            samples: count.samples,
        })),
    };
}
