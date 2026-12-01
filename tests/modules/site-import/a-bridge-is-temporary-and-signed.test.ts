// @vitest-environment node
/**
 * The opt-in bridge is a file that expires, answers only signed requests,
 * runs only its own SELECTs, and is deleted and checked for afterwards.
 *
 * PHP is not run in CI, so the template's guarantees are read off its text
 * here: that is a convention test by necessity, and it is paired with
 * behaviour tests of everything on this side - the signature, the paging, and
 * the cleanup on success and on failure.
 */
import { describe, it, expect, vi } from "vitest";
import crypto from "crypto";
import { NextRequest } from "next/server";
import { ALLOWED, BRIDGE_TEMPLATE } from "@/modules/site-import/lib/bridge-template";
import { BRIDGE_LIFETIME_S, newJob, readThroughBridge, renderBridge, signRequest, type Fetch } from "@/modules/site-import/lib/bridge";
import type { FileClient } from "@/modules/site-import/lib/remote-config";

const openFiles = vi.fn();
const findConnectPhp = vi.fn();
vi.mock("@/core/sdk/auth", () => ({ auth: async () => ({ user: { id: "admin" } }) }));
vi.mock("@/core/sdk/server", () => ({
    hasPermission: async () => true,
    readJsonBody: async (request: Request) => request.json(),
    resolveAppUrl: () => "http://203.0.113.50:3000",
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/modules/site-import/lib/remote-config", () => ({ openFiles, findConnectPhp }));

const FILE = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_ab.php";

describe("the file put on the old site", () => {
    const job = { id: "job123", secret: "ab".repeat(32), expires: 1_900_000_000 };
    const php = renderBridge(job);

    it("carries its own end, answers 410 after it and deletes itself", () => {
        expect(php).toContain("const BLYSIS_EXPIRES = 1900000000;");
        expect(php).toMatch(/if \(time\(\) > BLYSIS_EXPIRES\) \{\s*http_response_code\(410\);\s*@unlink\(__FILE__\);/);
        expect(newJob(1_000_000).expires).toBe(1000 + BRIDGE_LIFETIME_S);
    });

    it("checks a signature with hash_equals over a time no more than two minutes off", () => {
        expect(php).toContain("hash_equals($expected, $signature)");
        expect(php).toContain("abs(time() - (int) $stamp) > 120");
        expect(php).toContain("hash_hmac('sha256', BLYSIS_JOB . \"\\n\" . $table . \"\\n\" . $offset . \"\\n\" . $stamp");
    });

    it("builds SQL only from its own allow-list, never from the request", () => {
        const sqlLines = BRIDGE_TEMPLATE.split("\n").filter((line) => /SELECT|prepare\(/.test(line));
        expect(sqlLines.length).toBeGreaterThan(1);
        for (const line of sqlLines) {
            expect(line).not.toMatch(/\$_(GET|POST|REQUEST|SERVER|COOKIE)/);
            expect(line).not.toContain("$table");
        }
        // What it runs unprepared is a constant, or a name the server itself
        // just listed - never a value from the request.
        expect([...php.matchAll(/->query\(([^)]*)\)/g)].map((m) => m[1])).toEqual(["'SHOW TABLES'", "'SHOW COLUMNS FROM `' . $name . '`'"]);
        expect(php).not.toMatch(/->exec\(/);
        // A server that spells the table in lowercase is found anyway.
        expect(php).toContain("strtolower((string) $existing) === strtolower($spec['name'])");
        // Every table it can read, and nothing it was not meant to.
        const embedded = JSON.parse(/json_decode\('(.*)', true\)/.exec(php)?.[1] ?? "{}") as Record<string, { columns: string[] }>;
        expect(Object.keys(embedded).sort()).toEqual(Object.keys(ALLOWED).sort());
        expect(embedded.Accounts.columns).toContain("password");
        expect(JSON.stringify(embedded)).not.toMatch(/DB_PASSWORD|DB_USERNAME/);
    });

    it("reads the database through LeaderOS's own connect.php and prints nothing of it", () => {
        expect(php).toContain("/apps/main/app/config/connect.php");
        expect(php).toContain("/apps/main/private/config/connect.php");
        expect(php).toContain("ob_start(static function (): string { return ''; });");
        expect(php).not.toMatch(/echo[^;]*DB_/);
    });
});

describe("a request to the file", () => {
    it("is signed over the job, table, position and time with the job's key", () => {
        const job = newJob();
        const expected = crypto.createHmac("sha256", Buffer.from(job.secret, "hex")).update(`${job.id}\nAccounts\n0\n1700000000`).digest("hex");
        expect(signRequest(job, "Accounts", "0", "1700000000")).toBe(expected);
        expect(signRequest(job, "Accounts", "1000", "1700000000")).not.toBe(expected);
    });
});

function fakeFiles(keep = false): FileClient & { written: string[]; removed: string[]; listed: string[] } {
    const present = new Set<string>();
    const client = {
        written: [] as string[],
        removed: [] as string[],
        listed: [] as string[],
        read: async () => null,
        write: async (remotePath: string) => { client.written.push(remotePath); present.add(remotePath.split("/").pop() as string); },
        remove: async (remotePath: string) => { client.removed.push(remotePath); if (!keep) present.delete(remotePath.split("/").pop() as string); },
        list: async (folder: string) => { client.listed.push(folder); return [...present, "index.php"]; },
        close: async () => {},
    };
    return client;
}

const request = (files: FileClient, allowHttp = false) => ({
    files,
    connectPhpPath: "/public_html/apps/main/app/config/connect.php",
    siteAddress: "http://oldsite.example",
    allowHttp,
    fileName: FILE,
    tables: ["Accounts", "Nonsense"],
});

describe("reading through the bridge", () => {
    it("calls the file over HTTPS with a valid signature, pages to the end, then deletes it and checks", async () => {
        const files = fakeFiles();
        const job = newJob();
        const urls: string[] = [];
        const fetcher: Fetch = async (url) => {
            urls.push(url);
            const query = new URL(url).searchParams;
            expect(query.get("s")).toBe(signRequest(job, query.get("t") as string, query.get("o") as string, query.get("ts") as string));
            const first = query.get("o") === "0";
            return new Response(JSON.stringify({ rows: first ? [{ id: 1, realname: "Steve" }] : [{ id: 2, realname: "Alex" }], next: first ? "1" : null }));
        };
        const read = await readThroughBridge(request(files), fetcher, job);
        expect(files.written).toEqual([`/public_html/${FILE}`]);
        expect(urls[0].startsWith(`https://oldsite.example/${FILE}?`)).toBe(true);
        expect(urls).toHaveLength(2);
        expect((await read.reader?.rows("accounts"))?.map((row) => row.realname)).toEqual(["Steve", "Alex"]);
        // A table not on the allow-list is never asked for.
        expect(urls.every((url) => new URL(url).searchParams.get("t") === "Accounts")).toBe(true);
        expect(files.removed).toEqual([`/public_html/${FILE}`]);
        expect(files.listed).toEqual(["/public_html"]);
        expect(read.cleanup).toEqual({ removed: true, path: `/public_html/${FILE}` });
    });

    it("deletes and checks just the same when the read fails", async () => {
        const files = fakeFiles();
        const read = await readThroughBridge(request(files), async () => new Response("", { status: 500 }));
        expect(read.reader).toBeNull();
        expect(read.error).toBeTruthy();
        expect(files.removed).toHaveLength(1);
        expect(files.listed).toHaveLength(1);
        expect(read.cleanup.removed).toBe(true);
    });

    it("says where the file is when it could not be deleted", async () => {
        const files = fakeFiles(true);
        const read = await readThroughBridge(request(files), async () => new Response(JSON.stringify({ rows: [], next: null })));
        expect(read.cleanup).toEqual({ removed: false, path: `/public_html/${FILE}` });
    });

    it("uses plain HTTP only when the operator said the old site has no certificate", async () => {
        const urls: string[] = [];
        await readThroughBridge(request(fakeFiles(), true), async (url) => {
            urls.push(url);
            return new Response(JSON.stringify({ rows: [], next: null }));
        });
        expect(urls[0].startsWith("http://oldsite.example/")).toBe(true);
    });
});

describe("the bridge step", () => {
    const body = {
        source: "leaderos",
        step: "preview",
        login: { protocol: "sftp", host: "files.example", port: 22, user: "u", password: "p" },
        siteAddress: "oldsite.example",
        fileName: FILE,
    };
    const post = (extra: Record<string, unknown>) => new NextRequest("https://example.com", { method: "POST", body: JSON.stringify({ ...body, ...extra }) });

    it("refuses without the operator's consent, before signing in anywhere", async () => {
        const { POST } = await import("@/modules/site-import/api/bridge/route");
        for (const extra of [{}, { consent: false }, { consent: true, fileName: "short.php" }]) {
            const res = await POST(post(extra));
            expect(res.status).toBe(400);
            expect((await res.json()).code).toBe("consent_required");
        }
        expect(findConnectPhp).not.toHaveBeenCalled();
        expect(openFiles).not.toHaveBeenCalled();
    });
});
