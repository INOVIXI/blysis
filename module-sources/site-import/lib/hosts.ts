/**
 * Finding the old site's database when its own file names a host this server
 * cannot use.
 *
 * LeaderOS's installer writes the host the old server reached its database
 * by, and on a shared host that is `127.0.0.1`. Everything else in the file -
 * port, user, password, database - is still right. So rather than asking the
 * operator for all of it, the hosts they already gave are tried in order: the
 * old site's own address, then the FTP or SFTP server they signed in to, both
 * resolved to IPs, because on most shared hosts the web, file and database
 * servers are one machine. Only when those fail is the operator asked for a
 * host, and only when that fails for everything.
 *
 * Every host tried here is one the operator typed, or an address their typed
 * name resolved to, so it may be dialled without asking. The host read from
 * `connect.php` is the exception and still waits for the operator's tick
 * (`connection.ts`).
 *
 * An address behind Cloudflare is the proxy, not the server, and dialling a
 * database port on it reaches nothing. A domain whose addresses include one of
 * Cloudflare's is skipped whole: that is the usual case for a game site.
 */
import { promises as dns } from "dns";
import { BlockList, isIP } from "net";

/**
 * Cloudflare's published ranges, from https://www.cloudflare.com/ips-v4 and
 * https://www.cloudflare.com/ips-v6, as published on 2026-12-01. A range
 * added since only means a proxied domain is tried and times out, which the
 * screen reports like any other host that did not answer.
 */
const CLOUDFLARE_V4 = [
    "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
    "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
    "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
    "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
];
const CLOUDFLARE_V6 = [
    "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32",
    "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
];

const CLOUDFLARE = new BlockList();
for (const range of CLOUDFLARE_V4) {
    const [address, prefix] = range.split("/");
    CLOUDFLARE.addSubnet(address, Number(prefix), "ipv4");
}
for (const range of CLOUDFLARE_V6) {
    const [address, prefix] = range.split("/");
    CLOUDFLARE.addSubnet(address, Number(prefix), "ipv6");
}

export function inCloudflare(ip: string): boolean {
    const family = isIP(ip);
    if (family === 0) return false;
    return CLOUDFLARE.check(ip, family === 6 ? "ipv6" : "ipv4");
}

/** A host that means "the machine this runs on" wherever it is read. */
export function isLoopback(host: string): boolean {
    const bare = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
    return bare === "localhost" || bare === "::1" || /^127\.\d+\.\d+\.\d+$/.test(bare);
}

/** `https://example.net/shop` and `example.net:8080` as `example.net`. */
export function hostnameOf(address: string): string {
    const trimmed = address.trim();
    if (!trimmed) return "";
    try {
        return new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`).hostname.replace(/^\[|\]$/g, "");
    } catch {
        return "";
    }
}

export type HostVia = "file" | "site" | "files" | "manual";

export interface Candidate {
    host: string;
    via: HostVia;
    /** The name it was resolved from, when it was. */
    from?: string;
    /** Set when it is listed and not dialled. */
    skipped?: "cloudflare" | "loopback" | "unresolved";
}

export interface HostSources {
    /** The raw host from `connect.php`, dialled only when confirmed and not loopback. */
    fileHost?: string;
    fileHostConfirmed?: boolean;
    /** The old site's address, as the operator typed it. */
    siteAddress?: string;
    /** The FTP or SFTP server the operator signed in to. */
    filesHost?: string;
    /** A host the operator typed when the others failed. Tried alone. */
    manualHost?: string;
}

export type Resolve = (name: string) => Promise<string[]>;

export async function resolveAll(name: string): Promise<string[]> {
    if (isIP(name)) return [name];
    const found = await dns.lookup(name, { all: true, verbatim: true });
    return found.map((entry) => entry.address);
}

async function resolved(name: string, via: HostVia, resolve: Resolve): Promise<Candidate[]> {
    let ips: string[];
    try {
        ips = await resolve(name);
    } catch {
        return [{ host: name, via, skipped: "unresolved" }];
    }
    if (ips.length === 0) return [{ host: name, via, skipped: "unresolved" }];
    // One proxied address means the name points at the proxy, and the rest
    // are the proxy too.
    if (ips.some(inCloudflare)) return [{ host: name, via, skipped: "cloudflare" }];
    return ips.map((ip) => (isLoopback(ip)
        ? { host: ip, via, from: name, skipped: "loopback" as const }
        : { host: ip, via, from: name }));
}

/** Every host to try, in the order they are tried, with the ones passed over saying why. */
export async function candidateHosts(sources: HostSources, resolve: Resolve = resolveAll): Promise<Candidate[]> {
    const manual = hostnameOf(sources.manualHost ?? "") || sources.manualHost?.trim();
    if (manual) return [{ host: manual, via: "manual" }];

    const out: Candidate[] = [];
    const fileHost = sources.fileHost?.trim();
    if (fileHost && sources.fileHostConfirmed && !isLoopback(fileHost)) out.push({ host: fileHost, via: "file" });

    const site = hostnameOf(sources.siteAddress ?? "");
    if (site) out.push(...await resolved(site, "site", resolve));
    const files = hostnameOf(sources.filesHost ?? "");
    if (files) out.push(...await resolved(files, "files", resolve));

    const seen = new Set<string>();
    return out.filter((candidate) => {
        if (candidate.skipped) return true;
        if (seen.has(candidate.host)) return false;
        seen.add(candidate.host);
        return true;
    });
}

/** What one dial found. `denied` means a server answered and refused the user. */
export type DialOutcome = "ok" | "unreachable" | "refused" | "denied";

/**
 * Read from the driver's code rather than its sentence. A denied login is the
 * one worth telling apart: it proves the server is there, and on a shared
 * host it almost always means the user may only connect from the old
 * server itself.
 */
export function outcomeOf(err: unknown): DialOutcome {
    const code = String((err as { code?: unknown })?.code ?? "");
    const errno = Number((err as { errno?: unknown })?.errno);
    if (code === "ER_ACCESS_DENIED_ERROR" || code === "ER_HOST_NOT_PRIVILEGED" || code === "ER_DBACCESS_DENIED_ERROR"
        || errno === 1045 || errno === 1130 || errno === 1044) {
        return "denied";
    }
    if (code === "ECONNREFUSED") return "refused";
    return "unreachable";
}

export interface Attempt {
    host: string;
    via: HostVia;
    from?: string;
    outcome: DialOutcome | "skippedCloudflare" | "skippedLoopback" | "unresolved";
}

export interface Credentials {
    port: number;
    user: string;
    password: string;
    database: string;
}

export type Dial = (host: string, credentials: Credentials) => Promise<void>;

/** Long enough for a slow server, short enough that five hosts are still a page that answers. */
const DIAL_MS = 5000;

/** Signs in and leaves. Nothing is read. */
export async function dialMysql(host: string, credentials: Credentials): Promise<void> {
    const mysql = await import("mysql2/promise");
    const connection = await mysql.createConnection({
        host,
        port: credentials.port,
        user: credentials.user,
        password: credentials.password,
        database: credentials.database,
        connectTimeout: DIAL_MS,
    });
    await connection.end().catch(() => {});
}

/** Tries the candidates in order and stops at the first that signs in. */
export async function findDatabase(
    candidates: Candidate[],
    credentials: Credentials,
    dial: Dial = dialMysql,
): Promise<{ attempts: Attempt[]; host: string | null }> {
    const attempts: Attempt[] = [];
    for (const candidate of candidates) {
        const base = { host: candidate.host, via: candidate.via, ...(candidate.from ? { from: candidate.from } : {}) };
        if (candidate.skipped) {
            attempts.push({
                ...base,
                outcome: candidate.skipped === "cloudflare" ? "skippedCloudflare"
                    : candidate.skipped === "loopback" ? "skippedLoopback" : "unresolved",
            });
            continue;
        }
        try {
            await dial(candidate.host, credentials);
            attempts.push({ ...base, outcome: "ok" });
            return { attempts, host: candidate.host };
        } catch (err) {
            attempts.push({ ...base, outcome: outcomeOf(err) });
        }
    }
    return { attempts, host: null };
}

/**
 * This server's own public address, when its configured URL is a bare IP -
 * which is how most installs are reached for their first weeks. It is the
 * address the old host's "Remote MySQL" list needs. Nothing here asks an
 * outside service: core makes no such call, and a page should not start.
 */
export function serverAddress(appUrl: string, isPrivate: (host: string) => boolean): string | null {
    const host = hostnameOf(appUrl);
    if (!isIP(host) || isPrivate(isIP(host) === 6 ? `[${host}]` : host)) return null;
    return host;
}
