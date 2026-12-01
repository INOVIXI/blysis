/**
 * The last way to the old database: a temporary PHP file on the old site
 * that reads it from there.
 *
 * It exists because on most shared hosts the database answers on the old
 * server's loopback and nowhere else, and an operator without a dump has no
 * other way in. It is off unless the operator ticks a consent that names the
 * exact file, it is offered only once every connection has failed, and it is
 * built to leave nothing behind (`bridge-template.ts` says what the file
 * itself refuses):
 *
 * - The file name carries 192 random bits, chosen by the screen so the
 *   consent can name it, and checked here for that length.
 * - The file stops working half an hour after it is written, by a time
 *   written into it, and deletes itself then if this side never comes back.
 * - Each read is signed with a key made for this one job and kept nowhere.
 * - It is deleted over the same FTP or SFTP login the moment the read ends,
 *   whether the read worked or not, and the folder is listed afterwards to
 *   prove it. The result says plainly whether it is gone, and where it is if
 *   it is not.
 *
 * The site is called over HTTPS. Plain HTTP only when the operator ticks that
 * the old site has no certificate, because the rows include password hashes.
 * The address is the operator's own, so a private one is allowed, as for
 * every host they type here (`connection.ts`); what is refused is a
 * redirect, which would send the signed request somewhere they did not name.
 */
import crypto from "crypto";
import path from "path";
import { ALLOWED, BRIDGE_PAGE, BRIDGE_TEMPLATE } from "./bridge-template";
import { installRoot } from "./connect-php";
import type { FileClient } from "./remote-config";
import type { SourceReader } from "./source";
import type { SourceRow } from "./sql-dump";

/** Half an hour: long enough for a large site's read, short enough that a forgotten file is dead by lunch. */
export const BRIDGE_LIFETIME_S = 30 * 60;

/** 32 base64url characters is 192 bits: past guessing, under any file system's limit. */
export const BRIDGE_NAME = /^[A-Za-z0-9_-]{32,64}\.php$/;

/** A page that never comes back short is a loop, not a table. */
const MAX_PAGES = 2000;
const REQUEST_MS = 20_000;

export interface BridgeJob {
    id: string;
    /** Hex; 32 bytes. */
    secret: string;
    expires: number;
}

export function newJob(now: number = Date.now()): BridgeJob {
    return {
        id: crypto.randomBytes(12).toString("hex"),
        secret: crypto.randomBytes(32).toString("hex"),
        expires: Math.floor(now / 1000) + BRIDGE_LIFETIME_S,
    };
}

/** The file for one job, with the allow-list written in. */
export function renderBridge(job: BridgeJob): string {
    const allowed = Object.fromEntries(Object.entries(ALLOWED).map(([name, spec]) => [name, { ...spec, name }]));
    const json = JSON.stringify(allowed);
    // It sits inside a PHP single-quoted string, where only a quote and a
    // backslash mean anything. The list is names and nothing else.
    if (/['\\]/.test(json)) throw new Error("allow-list would break out of its string");
    return BRIDGE_TEMPLATE
        .replace("__EXPIRES__", String(job.expires))
        .replace("__JOB__", job.id)
        .replace("__SECRET__", job.secret)
        .replace("__PAGE__", String(BRIDGE_PAGE))
        .replace("__ALLOWED__", json);
}

/** The signature the file checks, over exactly what it recomputes. */
export function signRequest(job: BridgeJob, table: string, offset: string, stamp: string): string {
    return crypto.createHmac("sha256", Buffer.from(job.secret, "hex"))
        .update(`${job.id}\n${table}\n${offset}\n${stamp}`)
        .digest("hex");
}

export interface BridgeRequest {
    files: FileClient;
    /** The `connect.php` path the file walk found, which places the install. */
    connectPhpPath: string;
    /** The old site's address, as the operator typed it. */
    siteAddress: string;
    allowHttp: boolean;
    fileName: string;
    tables: string[];
}

export interface BridgeCleanup {
    /** True only when a listing after the delete no longer shows the file. */
    removed: boolean;
    path: string;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

function siteBase(address: string, allowHttp: boolean): string {
    const trimmed = address.trim().replace(/\/+$/, "");
    const url = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("not a web address");
    // HTTPS whatever was typed, unless the operator said the old site has no
    // certificate: the rows carry password hashes.
    url.protocol = allowHttp ? "http:" : "https:";
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

async function readTable(base: string, job: BridgeJob, table: string, fetcher: Fetch): Promise<SourceRow[] | null> {
    const rows: SourceRow[] = [];
    let offset = "0";
    for (let page = 0; page < MAX_PAGES; page++) {
        const stamp = String(Math.floor(Date.now() / 1000));
        const query = new URLSearchParams({ t: table, o: offset, ts: stamp, s: signRequest(job, table, offset, stamp) });
        const res = await fetcher(`${base}?${query}`, { redirect: "error", signal: AbortSignal.timeout(REQUEST_MS), cache: "no-store" });
        if (!res.ok) throw Object.assign(new Error(`bridge answered ${res.status}`), { code: res.status === 404 ? "not-found" : "bridge" });
        const data = await res.json() as { rows?: Record<string, unknown>[]; next?: string | null; missing?: boolean };
        // The old site has no such table, which an importer reads as null.
        if (data.missing) return null;
        for (const row of data.rows ?? []) {
            const out: SourceRow = {};
            for (const [key, value] of Object.entries(row)) if (key !== "__proto__") out[key] = value === null || value === undefined ? null : String(value);
            rows.push(out);
        }
        if (!data.next) return rows;
        offset = String(data.next);
    }
    throw new Error("bridge paged without end");
}

/**
 * Puts the file up, reads every table through it, and takes it down again.
 * The cleanup is in `finally`: a read that fails halfway still ends with the
 * file deleted and the folder checked.
 */
export async function readThroughBridge(
    request: BridgeRequest,
    fetcher: Fetch = fetch,
    job: BridgeJob = newJob(),
): Promise<{ reader: SourceReader | null; cleanup: BridgeCleanup; error: unknown }> {
    if (!BRIDGE_NAME.test(request.fileName)) throw new Error("bridge file name is not random enough");
    const folder = installRoot(request.connectPhpPath);
    const filePath = path.posix.join(folder, request.fileName);
    const tables = request.tables.filter((table) => ALLOWED[table]);

    let reader: SourceReader | null = null;
    let error: unknown = null;
    let written = false;
    try {
        await request.files.write(filePath, renderBridge(job));
        written = true;
        const base = `${siteBase(request.siteAddress, request.allowHttp)}/${request.fileName}`;
        const read = new Map<string, SourceRow[]>();
        for (const table of tables) {
            const rows = await readTable(base, job, table, fetcher);
            if (rows) read.set(table.toLowerCase(), rows);
        }
        reader = { rows: async (table) => read.get(table.toLowerCase()) ?? null };
    } catch (err) {
        error = err;
    }

    let removed = false;
    try {
        if (written) await request.files.remove(filePath);
    } catch {
        // Whether it went is decided by the listing below, not by this call.
    }
    try {
        removed = !(await request.files.list(folder)).includes(request.fileName);
    } catch {
        removed = false;
    }
    return { reader, cleanup: { removed, path: filePath }, error };
}
