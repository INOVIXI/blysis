// @vitest-environment node
/**
 * The preview names every account it would not bring over, and why.
 *
 * From two LeaderOS migrations done by hand: about one name in twenty fails
 * a Minecraft-style username rule; 5.x leaves `your@email.com` on every
 * account made in game; and the owner's own LeaderOS account had the name of
 * the admin account the new site was set up with and was skipped without a
 * word, balance and all. None of those may be silent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { applyFiltersAsync, account, contextOver, db, resetSite, site } from "./fake-site";

vi.mock("@/core/sdk", () => ({ applyFiltersAsync }));
vi.mock("@/core/sdk/server", async () => {
    const rules = await vi.importActual<typeof import("@/core/lib/registration-rules")>("@/core/lib/registration-rules");
    const legacy = await vi.importActual<typeof import("@/core/lib/legacy-password-hash")>("@/core/lib/legacy-password-hash");
    return {
        prisma: db,
        checkUsername: rules.checkUsername,
        getUsernameRule: async () => ({ rule: "default", minLength: 3 }),
        isLegacyPasswordHash: legacy.isLegacyPasswordHash,
        legacyPasswordHashesAccepted: async () => site.legacyAccepted,
        placeholderEmail: () => `no-email-${++site.placeholders}@users.invalid`,
        siteLanguage: async () => "tr",
        log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    };
});

const { MEMBERS_IMPORTER } = await import("@/modules/site-import/lib/members");

const NOW = new Date();
const later = new Date(NOW.getTime() + 86_400_000).toISOString().slice(0, 19).replace("T", " ");
const earlier = new Date(NOW.getTime() - 86_400_000).toISOString().slice(0, 19).replace("T", " ");

/** One of each thing the old site is known to hold. */
const ACCOUNTS = [
    account(1, "admin", { credit: "250.00" }),
    account(2, "Steve", { credit: "12.50" }),
    account(3, ".BedrockKid"),
    account(4, "has space"),
    account(5, "Alex", { email: "your@email.com" }),
    account(6, "Notch", { email: "steve@example.com" }),
    account(7, "OldMd5", { password: "5f4dcc3b5aa765d61d8327deb882cf99" }),
    account(8, "AuthMeUser", { password: `$SHA$0123456789abcdef$${"a".repeat(64)}` }),
    account(9, "Griefer"),
    account(10, "ServedTime"),
    account(11, "Lookalike", { email: "OWNER@example.com" }),
];

const BANS = [
    { id: "1", accountID: "9", categoryID: "1", expiryDate: "1000-01-01 00:00:00", creationDate: "2024-01-01 00:00:00" },
    { id: "2", accountID: "10", categoryID: "1", expiryDate: earlier, creationDate: "2024-01-01 00:00:00" },
    // A support ban is not a site ban.
    { id: "3", accountID: "2", categoryID: "2", expiryDate: later, creationDate: "2024-01-01 00:00:00" },
];

function line(report: SiteImportReport, key: string) {
    return report.lines.find((one) => one.key === key);
}

beforeEach(() => resetSite());

describe("a preview of a LeaderOS site", () => {
    it("counts each class and names who is in it", async () => {
        const report = await MEMBERS_IMPORTER.preview(contextOver({ Accounts: ACCOUNTS, BannedAccounts: BANS }));

        // Steve, Alex, Notch, OldMd5, AuthMeUser, Griefer, ServedTime.
        expect(line(report, "create")?.count).toBe(7);
        expect(line(report, "invalidName")?.samples).toEqual([".BedrockKid", "has space"]);
        expect(line(report, "placeholderEmail")?.samples).toEqual(["Alex", "Notch"]);
        expect(line(report, "passwordReset")?.samples).toEqual(["OldMd5"]);
        expect(line(report, "legacyPasswordOff")?.samples).toEqual(["AuthMeUser"]);
        expect(line(report, "banned")?.samples).toEqual(["Griefer"]);
        expect(line(report, "credits")).toMatchObject({ count: 1, amount: 12.5, samples: ["Steve"] });
    });

    it("puts the owner's account and an address already here in front of the operator", async () => {
        const report = await MEMBERS_IMPORTER.preview(contextOver({ Accounts: ACCOUNTS, BannedAccounts: BANS }));

        expect(report.choices).toEqual([
            { key: "nameTaken", labelKey: "siteImport.choice_nameTaken", count: 1, samples: ["admin"] },
            { key: "emailTaken", labelKey: "siteImport.choice_emailTaken", count: 1, samples: ["Lookalike"] },
        ]);
        // Left out until the operator says otherwise, and so its 250 credits
        // are not counted as coming.
        expect(line(report, "credits")?.amount).toBe(12.5);
    });

    it("counts what joining would bring once the operator chooses it", async () => {
        const report = await MEMBERS_IMPORTER.preview(
            contextOver({ Accounts: ACCOUNTS, BannedAccounts: BANS }, { nameTaken: "merge" }),
        );
        expect(line(report, "merge")?.samples).toEqual(["admin"]);
        expect(line(report, "credits")?.amount).toBe(262.5);
        expect(report.choices[0].count).toBe(1);
    });

    it("says when the hashes it would keep cannot be signed in with yet, and when they can", async () => {
        site.legacyAccepted = true;
        const report = await MEMBERS_IMPORTER.preview(contextOver({ Accounts: ACCOUNTS }));
        expect(line(report, "legacyPassword")?.samples).toEqual(["AuthMeUser"]);
        expect(line(report, "legacyPasswordOff")).toBeUndefined();
    });

    it("says when credits would have nowhere to go", async () => {
        site.credits = false;
        const report = await MEMBERS_IMPORTER.preview(contextOver({ Accounts: ACCOUNTS }));
        expect(line(report, "creditsNoModule")).toMatchObject({ count: 1, amount: 12.5 });
        expect(line(report, "credits")).toBeUndefined();
    });

    it("counts an account with no name at all, rather than losing it from every total", async () => {
        // Two of these in a real site of 478,533: counted nowhere, the totals
        // did not add up to the old site's.
        const nameless = account(20, "x", { realname: "", username: "" });
        const report = await MEMBERS_IMPORTER.preview(contextOver({ Accounts: [nameless, account(21, "Steve")] }));
        expect(line(report, "invalidName")?.count).toBe(1);
        const total = report.lines.filter((one) => ["create", "invalidName"].includes(one.key)).reduce((sum, one) => sum + one.count, 0);
        expect(total).toBe(2);
    });

    it("says so when the database is not a LeaderOS one", async () => {
        const report = await MEMBERS_IMPORTER.preview(contextOver({}));
        expect(report.lines.map((one) => one.key)).toEqual(["noAccountsTable"]);
    });

    it("writes nothing", async () => {
        await MEMBERS_IMPORTER.preview(contextOver({ Accounts: ACCOUNTS, BannedAccounts: BANS }, { nameTaken: "merge" }));
        const { user, siteImportRecord, creditTransaction } = await import("./fake-site");
        expect(user.table.rows).toHaveLength(1);
        expect(siteImportRecord.table.rows).toHaveLength(0);
        expect(creditTransaction.table.rows).toHaveLength(0);
    });
});
