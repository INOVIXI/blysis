// @vitest-environment node
/**
 * A database host read out of the old site's files is shown, never dialled
 * on its own.
 *
 * LeaderOS's installer writes the host the old server used to reach its own
 * database, and on a shared host that is `127.0.0.1`. From this server the
 * same address is this server, so connecting to it unseen would hand the old
 * site's password to whatever answers here. The file is read, the details go
 * back to the screen, and the database route refuses them until the operator
 * has confirmed the host. A host the operator typed is theirs, `127.0.0.1`
 * included: a move between two folders of one server is common.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/** A connection that answers nothing, failing at its first query when told to. */
let refuseNext: Error | null = null;
const createConnection = vi.fn((_options: Record<string, unknown>) => {
    const failure = refuseNext;
    refuseNext = null;
    return {
        on: () => {},
        promise: () => ({
            query: async () => { if (failure) throw failure; return [[]]; },
            end: async () => {},
        }),
    };
});
const runImport = vi.fn(async () => []);
const findConnectPhp = vi.fn();

vi.mock("mysql2", () => ({ createConnection, default: { createConnection } }));
vi.mock("@/core/sdk/auth", () => ({ auth: async () => ({ user: { id: "admin" } }) }));
vi.mock("@/core/sdk/server", () => ({
    hasPermission: async (_user: string, permission: string) => permission === "admin.import",
    readJsonBody: async (request: Request) => request.json(),
    resolveAppUrl: () => "http://203.0.113.50:3000",
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/modules/site-import/lib/remote-config", () => ({ findConnectPhp }));
vi.mock("@/modules/site-import/lib/run", () => ({ runImport }));

const remote = await import("@/modules/site-import/api/remote-config/route");
const database = await import("@/modules/site-import/api/database/route");

const post = (body: unknown) => new NextRequest("https://example.com", { method: "POST", body: JSON.stringify(body) });

const FROM_FILE = { host: "127.0.0.1", port: 3306, user: "leader", password: "s3cret", database: "leaderos" };

beforeEach(() => {
    createConnection.mockClear();
    runImport.mockClear();
    findConnectPhp.mockReset();
    findConnectPhp.mockResolvedValue({ found: true, path: "/public_html/apps/main/app/config/connect.php", details: FROM_FILE });
});

describe("reading the old site's connect.php", () => {
    it("answers with the details, says the host is the old server's own, and dials nothing", async () => {
        const res = await remote.POST(post({ protocol: "sftp", host: "files.example.net", port: 22, user: "u", password: "p" }));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            path: "/public_html/apps/main/app/config/connect.php",
            details: FROM_FILE,
            hostIsLocal: true,
        });
        expect(createConnection).not.toHaveBeenCalled();
    });
});

describe("the database step", () => {
    const step = (connection: Record<string, unknown>) =>
        database.POST(post({ source: "leaderos", step: "preview", connection: { ...FROM_FILE, ...connection } }));

    it("refuses a host from the file that nobody confirmed", async () => {
        const res = await step({ hostFrom: "file" });
        expect(res.status).toBe(400);
        expect((await res.json()).code).toBe("host_unconfirmed");
        expect(createConnection).not.toHaveBeenCalled();
    });

    it("dials it once the operator has confirmed it", async () => {
        const res = await step({ hostFrom: "file", hostConfirmed: true });
        expect(res.status).toBe(200);
        expect(createConnection).toHaveBeenCalledWith(expect.objectContaining({ host: "127.0.0.1", password: "s3cret" }));
    });

    it("dials a host the operator typed, loopback included", async () => {
        const res = await step({});
        expect(res.status).toBe(200);
        expect(createConnection).toHaveBeenCalledTimes(1);
    });

    it("tells the screen what kind of failure it was and nothing of the driver's sentence", async () => {
        refuseNext = Object.assign(new Error("Access denied for user 'leader'@'10.0.0.5' (using password: YES)"), { code: "ER_ACCESS_DENIED_ERROR" });
        const res = await step({});
        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body.code).toBe("refused");
        expect(JSON.stringify(body)).not.toContain("leader");
    });
});
