/**
 * Reading the old site's database details off its own files.
 *
 * An operator moving a LeaderOS site rarely remembers the database password,
 * and always has the FTP login their host gave them. So this signs in over
 * FTP or SFTP, reads `connect.php` from the places an install keeps it, and
 * hands the details back to the screen. Reading it writes nothing. The one
 * write this client can make is the temporary bridge in `bridge.ts`, which
 * the operator has to opt in to by name, and only once every other way to
 * the database has failed.
 *
 * The details it finds are an answer to show, never a connection to make.
 * The host in that file was written by whoever installed the old site and is
 * usually `127.0.0.1`, meaning the old server itself; connecting to it from
 * here would reach this server instead, or whatever else answers on that
 * address. So nothing here opens a database, and the database route opens
 * one only to details the operator has looked at and confirmed
 * (`connection.ts`).
 *
 * SFTP accepts whichever host key the server offers. There is no earlier key
 * to compare it with, and the login is one the operator typed for this one
 * read; plain FTP, which is offered because many hosts have nothing else,
 * protects the login even less, and the screen says so.
 */
import path from "path";
import { Readable, Writable } from "stream";
import { CONNECT_PHP_PATHS, parseConnectPhp, type ConnectPhpDetails, type ConnectPhpRefusal } from "./connect-php";
import type { FileProtocol } from "./connection";

export interface FileLogin {
    protocol: FileProtocol;
    host: string;
    port: number;
    user: string;
    password: string;
    /** The folder the site lives in, as the operator typed it. */
    root: string;
}

export interface FileClient {
    /** The file's text, or null when there is no such file. */
    read(remotePath: string): Promise<string | null>;
    /**
     * Write, remove and list are used by one thing only: the temporary bridge
     * the operator opted in to (`bridge.ts`), which puts one file up and must
     * prove afterwards that it is gone.
     */
    write(remotePath: string, text: string): Promise<void>;
    remove(remotePath: string): Promise<void>;
    /** The names in a folder, without their paths. */
    list(folder: string): Promise<string[]>;
    close(): Promise<void>;
}

/** A `connect.php` is a few hundred bytes. Anything far larger is not one. */
const MAX_FILE = 64 * 1024;
const TIMEOUT_MS = 15_000;

/** Where shared hosts put a site when it is not at the top of the login. */
const WEB_ROOTS = ["public_html", "httpdocs", "www"];

/**
 * Every path to try, in order: the folder the operator named, then the usual
 * web roots inside it. A root of `/` also tries the same names relative to
 * where the login lands, which on SFTP is the home folder rather than the
 * top of the disk.
 */
export function candidatePaths(root: string): string[] {
    const typed = root.trim() || "/";
    const roots = [typed, ...WEB_ROOTS.map((folder) => path.posix.join(typed, folder))];
    if (typed === "/") roots.push(".", ...WEB_ROOTS);
    const out: string[] = [];
    for (const base of roots) {
        for (const file of CONNECT_PHP_PATHS) {
            const full = path.posix.join(base, file);
            if (!out.includes(full)) out.push(full);
        }
    }
    return out;
}

function capped(): { sink: Writable; text: () => string } {
    const chunks: Buffer[] = [];
    let size = 0;
    const sink = new Writable({
        write(chunk: Buffer, _encoding, done) {
            size += chunk.length;
            if (size > MAX_FILE) { done(new Error("file too large")); return; }
            chunks.push(chunk);
            done();
        },
    });
    return { sink, text: () => Buffer.concat(chunks).toString("utf8") };
}

async function openFtp(login: FileLogin): Promise<FileClient> {
    const { Client, FTPError } = await import("basic-ftp");
    const client = new Client(TIMEOUT_MS);
    try {
        await client.access({
            host: login.host,
            port: login.port,
            user: login.user,
            password: login.password,
            // Explicit TLS, with the certificate checked. A host whose
            // certificate does not match gets an error, not a quiet downgrade.
            secure: login.protocol === "ftps",
        });
    } catch (err) {
        client.close();
        throw err;
    }
    return {
        async read(remotePath) {
            const into = capped();
            try {
                await client.downloadTo(into.sink, remotePath);
            } catch (err) {
                if (err instanceof FTPError && err.code === 550) return null;
                throw err;
            }
            return into.text();
        },
        async write(remotePath, text) {
            await client.uploadFrom(Readable.from([Buffer.from(text, "utf8")]), remotePath);
        },
        async remove(remotePath) {
            await client.remove(remotePath, true);
        },
        async list(folder) {
            return (await client.list(folder)).map((entry) => entry.name);
        },
        async close() {
            client.close();
        },
    };
}

/** SFTP's status code for a path that is not there. */
const NO_SUCH_FILE = 2;

async function openSftp(login: FileLogin): Promise<FileClient> {
    const { Client } = await import("ssh2");
    const connection = new Client();
    // Listened to for as long as the client lives, not only while it
    // connects: an `error` event nobody hears is an uncaught exception, and
    // that takes the whole site down for one dropped SFTP socket. A failure
    // after sign-in reaches the read waiting on it through its own callback.
    let failed: (err: Error) => void = () => {};
    connection.on("error", (err) => failed(err));
    await new Promise<void>((resolve, reject) => {
        failed = reject;
        connection.once("ready", () => {
            failed = () => {};
            resolve();
        });
        connection.connect({
            host: login.host,
            port: login.port,
            username: login.user,
            password: login.password,
            readyTimeout: TIMEOUT_MS,
            hostVerifier: () => true,
        });
    });
    const sftp = await new Promise<import("ssh2").SFTPWrapper>((resolve, reject) => {
        connection.sftp((err, opened) => (err ? reject(err) : resolve(opened)));
    });
    return {
        read(remotePath) {
            return new Promise((resolve, reject) => {
                sftp.stat(remotePath, (statError, stats) => {
                    if (statError) {
                        if ((statError as { code?: unknown }).code === NO_SUCH_FILE) { resolve(null); return; }
                        reject(statError);
                        return;
                    }
                    if (!stats.isFile()) { resolve(null); return; }
                    if (stats.size > MAX_FILE) { reject(new Error("file too large")); return; }
                    sftp.readFile(remotePath, (readError, data) => {
                        if (readError) reject(readError);
                        else resolve(data.toString("utf8"));
                    });
                });
            });
        },
        write(remotePath, text) {
            return new Promise((resolve, reject) => {
                // Readable by the web server, writable by nobody else.
                sftp.writeFile(remotePath, Buffer.from(text, "utf8"), { mode: 0o644 }, (err) => (err ? reject(err) : resolve()));
            });
        },
        remove(remotePath) {
            return new Promise((resolve, reject) => {
                sftp.unlink(remotePath, (err) => {
                    if (err && (err as { code?: unknown }).code !== NO_SUCH_FILE) reject(err);
                    else resolve();
                });
            });
        },
        list(folder) {
            return new Promise((resolve, reject) => {
                sftp.readdir(folder, (err, entries) => (err ? reject(err) : resolve(entries.map((entry) => entry.filename))));
            });
        },
        async close() {
            connection.end();
        },
    };
}

export function openFiles(login: FileLogin): Promise<FileClient> {
    return login.protocol === "sftp" ? openSftp(login) : openFtp(login);
}

export type FoundConfig =
    | { found: true; path: string; details: ConnectPhpDetails }
    | { found: false; refuse: ConnectPhpRefusal | "no-file"; path?: string };

/**
 * The first `connect.php` among the candidates, read and parsed.
 *
 * `open` is the file client, passed in so the whole walk can be run against
 * a fake one.
 */
export async function findConnectPhp(
    login: FileLogin,
    open: (login: FileLogin) => Promise<FileClient> = openFiles,
): Promise<FoundConfig> {
    const client = await open(login);
    try {
        for (const candidate of candidatePaths(login.root)) {
            const text = await client.read(candidate);
            if (text === null) continue;
            const parsed = parseConnectPhp(text);
            if ("refuse" in parsed) return { found: false, refuse: parsed.refuse, path: candidate };
            return { found: true, path: candidate, details: parsed.details };
        }
        return { found: false, refuse: "no-file" };
    } finally {
        await client.close().catch(() => {});
    }
}
