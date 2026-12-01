// @vitest-environment node
/**
 * An import can be run again, and the second run adds nothing the first did.
 *
 * An operator moving a live site imports once to see it work and again on
 * the day the old site closes, and in between the old site keeps selling
 * credits. So the second run updates the members the first brought over,
 * moves only the credits that changed since, and creates nobody twice. The
 * failure this guards against is the expensive one: every balance on the
 * site paid out twice.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { account, applyFiltersAsync, contextOver, creditTransaction, db, resetSite, site, siteImportRecord, user } from "./fake-site";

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

const balance = (username: string) => user.table.rows.find((row) => row.username === username)?.creditBalance;
const line = (report: SiteImportReport, key: string) => report.lines.find((one) => one.key === key);

let accounts: ReturnType<typeof account>[];
const bans = [{ id: "1", accountID: "1", categoryID: "1", expiryDate: "1000-01-01 00:00:00", creationDate: "2024-01-01 00:00:00" }];
const run = (decisions: Record<string, string> = {}) =>
    MEMBERS_IMPORTER.apply(contextOver({ Accounts: accounts, BannedAccounts: bans }, decisions));

beforeEach(() => {
    resetSite();
    accounts = [
        account(1, "admin", { credit: "250.00" }),
        account(2, "Steve", { credit: "12.50", email: "your@email.com" }),
        account(3, "Alex", { credit: "0.00", password: "5f4dcc3b5aa765d61d8327deb882cf99" }),
    ];
});

describe("an import", () => {
    it("creates the members as the old site had them", async () => {
        const report = await run();
        const steve = user.table.rows.find((row) => row.username === "Steve");
        expect(steve).toMatchObject({
            email: "no-email-1@users.invalid",
            password: `$2y$10$${"a".repeat(53)}`,
            locale: "tr",
            createdAt: new Date("2021-05-06T07:08:09Z"),
            emailVerified: null,
            creditBalance: 12.5,
        });
        // A hash nothing here can check is not kept.
        expect(user.table.rows.find((row) => row.username === "Alex")?.password).toBeNull();
        expect(line(report, "created")?.count).toBe(2);
        expect(line(report, "nameTaken")?.samples).toEqual(["admin"]);
        expect(line(report, "creditsMoved")?.amount).toBe(12.5);
    });

    it("says after the import what the preview warned about, for the accounts it made", async () => {
        // Seen on a real run: the report after applying dropped these lines,
        // so the operator lost the count of members who need a new address or
        // a password reset at the moment it mattered.
        accounts.push(account(4, "AuthMeUser", { password: `$SHA$0123456789abcdef$${"a".repeat(64)}` }));
        const report = await run();
        expect(line(report, "placeholderEmail")?.samples).toEqual(["Steve"]);
        expect(line(report, "passwordReset")?.samples).toEqual(["Alex"]);
        expect(line(report, "legacyPasswordOff")?.samples).toEqual(["AuthMeUser"]);

        const again = await run();
        expect(line(again, "placeholderEmail")).toBeUndefined();
        expect(line(again, "legacyPasswordOff")).toBeUndefined();
    });

    it("run a second time, creates nobody and moves nothing", async () => {
        await run();
        const members = user.table.rows.length;
        const ledger = creditTransaction.table.rows.length;

        const again = await run();
        expect(user.table.rows).toHaveLength(members);
        expect(creditTransaction.table.rows).toHaveLength(ledger);
        expect(balance("Steve")).toBe(12.5);
        expect(line(again, "updated")?.count).toBe(2);
        expect(line(again, "created")).toBeUndefined();
        expect(line(again, "creditsMoved")).toBeUndefined();
        // And it still remembers what it moved, so a third run is as quiet.
        expect(siteImportRecord.table.rows.find((row) => row.externalId === "2")?.credits).toBe(12.5);
        const third = await run();
        expect(line(third, "failed")).toBeUndefined();
        expect(balance("Steve")).toBe(12.5);
    });

    it("moves only what the old site's balance changed by since", async () => {
        await run();
        accounts[1] = { ...accounts[1], credit: "20.00" };
        const again = await run();
        expect(balance("Steve")).toBe(20);
        expect(line(again, "creditsMoved")?.amount).toBe(7.5);
        expect(siteImportRecord.table.rows.find((row) => row.externalId === "2")?.credits).toBe(20);
    });

    it("cannot move the same difference twice, even if the record were lost", async () => {
        await run();
        // As if the record of the move vanished while the ledger kept it: the
        // ledger id is derived from the move, so the duplicate is refused and
        // the account's transaction rolls back rather than paying again.
        const record = siteImportRecord.table.rows.find((row) => row.externalId === "2");
        if (record) record.credits = 0;
        const again = await run();
        expect(balance("Steve")).toBe(12.5);
        expect(line(again, "failed")?.samples).toEqual(["Steve"]);
    });

    it("joins the owner's old account to theirs when asked, without banning or renaming it", async () => {
        const report = await run({ nameTaken: "merge" });
        const owner = user.table.rows.find((row) => row.id === "admin");
        expect(owner).toMatchObject({ username: "Admin", email: "owner@example.com", isBanned: false, creditBalance: 250 });
        expect(line(report, "merged")?.samples).toEqual(["admin"]);

        // The old account was banned there; a later run still never bans the
        // account it was joined to.
        await run({ nameTaken: "merge" });
        expect(user.table.rows.find((row) => row.id === "admin")).toMatchObject({ isBanned: false, creditBalance: 250 });
    });

    it("bans an account it made when the old site banned it after the first run", async () => {
        await run();
        bans.push({ id: "2", accountID: "2", categoryID: "1", expiryDate: "1000-01-01 00:00:00", creationDate: "2025-01-01 00:00:00" });
        const again = await run();
        expect(user.table.rows.find((row) => row.username === "Steve")?.isBanned).toBe(true);
        expect(line(again, "banned")?.samples).toEqual(["Steve"]);
        bans.pop();
    });

    it("creates new members in one batch, and one by one when the batch fails", async () => {
        const { user: users } = await import("./fake-site");
        const batch = await run();
        expect(users.createManyAndReturn).toHaveBeenCalledTimes(1);
        expect(line(batch, "created")?.count).toBe(2);

        resetSite();
        users.createManyAndReturn.mockClear();
        users.createManyAndReturn.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
        const fallback = await run();
        expect(line(fallback, "created")?.count).toBe(2);
        expect(line(fallback, "creditsMoved")?.amount).toBe(12.5);
        expect(siteImportRecord.table.rows).toHaveLength(2);
    });

    it("with no credits module, brings the members and moves the credits on a run after one is installed", async () => {
        site.credits = false;
        const first = await run();
        expect(balance("Steve")).toBe(0);
        expect(line(first, "creditsNotMoved")?.samples).toEqual(["Steve"]);

        site.credits = true;
        const second = await run();
        expect(balance("Steve")).toBe(12.5);
        expect(line(second, "creditsMoved")?.amount).toBe(12.5);
    });
});
