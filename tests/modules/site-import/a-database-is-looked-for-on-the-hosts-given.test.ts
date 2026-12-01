// @vitest-environment node
/**
 * When the old site's file names a host this server cannot use, the database
 * is looked for on the hosts the operator gave, and every try is reported.
 *
 * On a shared host `connect.php` says `127.0.0.1`, and everything else in it
 * is right. The old site's own address and the FTP server are usually the
 * same machine as the database, so those are tried, in that order, before the
 * operator is asked for anything. An address behind Cloudflare is the proxy,
 * not the server, and is passed over. The file's own host is still never
 * dialled without the operator's tick.
 */
import { describe, it, expect } from "vitest";
import { candidateHosts, findDatabase, inCloudflare, outcomeOf, serverAddress } from "@/modules/site-import/lib/hosts";

const DNS: Record<string, string[]> = {
    "oldsite.example": ["203.0.113.10"],
    "ftp.host.example": ["198.51.100.7", "198.51.100.8"],
    // A proxied game site: one of Cloudflare's published addresses.
    "proxied.example": ["104.21.3.4", "172.67.1.2"],
};
const resolve = async (name: string) => {
    if (!DNS[name]) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    return DNS[name];
};
const credentials = { port: 3306, user: "leader", password: "s3cret", database: "leaderos" };

describe("the hosts tried", () => {
    it("after a loopback host in the file, are the old site's address and then the file server", async () => {
        const hosts = await candidateHosts({
            fileHost: "127.0.0.1",
            fileHostConfirmed: true,
            siteAddress: "https://oldsite.example/store",
            filesHost: "ftp.host.example",
        }, resolve);
        expect(hosts.map((one) => [one.host, one.via])).toEqual([
            ["203.0.113.10", "site"],
            ["198.51.100.7", "files"],
            ["198.51.100.8", "files"],
        ]);
    });

    it("pass over a domain behind Cloudflare, every address of it", async () => {
        expect(inCloudflare("104.21.3.4")).toBe(true);
        expect(inCloudflare("2606:4700::1")).toBe(true);
        expect(inCloudflare("203.0.113.10")).toBe(false);
        const hosts = await candidateHosts({ siteAddress: "proxied.example", filesHost: "ftp.host.example" }, resolve);
        expect(hosts[0]).toEqual({ host: "proxied.example", via: "site", skipped: "cloudflare" });
        expect(hosts.slice(1).every((one) => one.via === "files" && !one.skipped)).toBe(true);
    });

    it("leave out the file's host until the operator has ticked it, and put it first once they have", async () => {
        const unticked = await candidateHosts({ fileHost: "db.oldhost.example", filesHost: "ftp.host.example" }, resolve);
        expect(unticked.some((one) => one.via === "file")).toBe(false);
        const ticked = await candidateHosts({ fileHost: "db.oldhost.example", fileHostConfirmed: true, filesHost: "ftp.host.example" }, resolve);
        expect(ticked[0]).toEqual({ host: "db.oldhost.example", via: "file" });
    });

    it("are only the one the operator typed, when they typed one", async () => {
        const hosts = await candidateHosts({ manualHost: "10.0.0.5", siteAddress: "oldsite.example", filesHost: "ftp.host.example" }, resolve);
        expect(hosts).toEqual([{ host: "10.0.0.5", via: "manual" }]);
    });
});

describe("trying them", () => {
    it("stops at the first that signs in and reports every one before it", async () => {
        const failures: Record<string, unknown> = {
            "203.0.113.10": Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }),
            "198.51.100.7": Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
        };
        const dialled: string[] = [];
        const found = await findDatabase(
            await candidateHosts({ fileHost: "localhost", siteAddress: "oldsite.example", filesHost: "ftp.host.example" }, resolve),
            credentials,
            async (host) => {
                dialled.push(host);
                if (failures[host]) throw failures[host];
            },
        );
        expect(found.host).toBe("198.51.100.8");
        expect(found.attempts.map((one) => one.outcome)).toEqual(["unreachable", "refused", "ok"]);
        expect(dialled).not.toContain("localhost");
    });

    it("tells a denied login from a server that is not there", () => {
        expect(outcomeOf(Object.assign(new Error("Access denied for user"), { code: "ER_ACCESS_DENIED_ERROR", errno: 1045 }))).toBe("denied");
        expect(outcomeOf(Object.assign(new Error("Host is not allowed to connect"), { errno: 1130 }))).toBe("denied");
        expect(outcomeOf(Object.assign(new Error("refused"), { code: "ECONNREFUSED" }))).toBe("refused");
        expect(outcomeOf(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }))).toBe("unreachable");
    });

    it("never dials a host it passed over", async () => {
        const dialled: string[] = [];
        const found = await findDatabase(
            await candidateHosts({ siteAddress: "proxied.example" }, resolve),
            credentials,
            async (host) => { dialled.push(host); },
        );
        expect(dialled).toEqual([]);
        expect(found).toEqual({ attempts: [{ host: "proxied.example", via: "site", outcome: "skippedCloudflare" }], host: null });
    });
});

describe("this server's address for the remote-access steps", () => {
    const isPrivate = (host: string) => host.startsWith("10.") || host === "127.0.0.1";
    it("is the site's own address when that is a public IP, and unknown otherwise", () => {
        expect(serverAddress("http://203.0.113.50:3000", isPrivate)).toBe("203.0.113.50");
        expect(serverAddress("http://10.0.0.2:3000", isPrivate)).toBeNull();
        expect(serverAddress("https://shop.example", isPrivate)).toBeNull();
    });
});
