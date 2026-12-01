// @vitest-environment node
/**
 * A dump too large for one request arrives in parts and is read back whole.
 *
 * Measured on a real LeaderOS site of 478,533 members: the tables the
 * importers read come to 81 MB, 36 MB gzipped, and a request stops at ten.
 * So the browser sends the cut dump in parts, each sealed with a key only the
 * browser holds, and the steps read the parts back by the upload's id. What
 * sits on this server's disk between two clicks is ciphertext, and it goes
 * after the apply or after two hours, whichever is first.
 */
import { describe, it, expect, beforeEach } from "vitest";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { DumpError } from "@/modules/site-import/lib/sql-dump";
import { dropUpload, readUpload, storePart, sweepUploads, UPLOAD_ROOT } from "@/modules/site-import/lib/upload-store";

const id = () => crypto.randomBytes(16).toString("hex");
const key = () => crypto.randomBytes(32).toString("hex");

beforeEach(() => {
    expect(UPLOAD_ROOT.startsWith(os.tmpdir())).toBe(true);
});

describe("a dump sent in parts", () => {
    it("reads back exactly what was sent, in order", async () => {
        const upload = id();
        const secret = key();
        const whole = crypto.randomBytes(300_000);
        await storePart(upload, 1, secret, whole.subarray(100_000));
        await storePart(upload, 0, secret, whole.subarray(0, 100_000));
        expect((await readUpload(upload, secret, 2)).equals(whole)).toBe(true);
        await dropUpload(upload);
        expect(fs.existsSync(path.join(UPLOAD_ROOT, upload))).toBe(false);
    });

    it("keeps only ciphertext on disk", async () => {
        const upload = id();
        const text = Buffer.from("INSERT INTO `accounts` VALUES (1,'steve','steve@example.com');");
        await storePart(upload, 0, key(), text);
        const stored = fs.readFileSync(path.join(UPLOAD_ROOT, upload, "0.part"));
        expect(stored.includes(Buffer.from("steve@example.com"))).toBe(false);
        await dropUpload(upload);
    });

    it("refuses another key, a missing part, and an id that is not one", async () => {
        const upload = id();
        await storePart(upload, 0, key(), Buffer.from("a"));
        await expect(readUpload(upload, key(), 1)).rejects.toThrow(DumpError);
        await expect(readUpload(upload, key(), 2)).rejects.toThrow(DumpError);
        await expect(storePart("../etc", 0, key(), Buffer.from("a"))).rejects.toThrow();
        await expect(storePart(upload, 0, "short", Buffer.from("a"))).rejects.toThrow();
        await dropUpload(upload);
    });

    it("is swept once it is older than two hours", async () => {
        const upload = id();
        await storePart(upload, 0, key(), Buffer.from("a"));
        await sweepUploads(Date.now() + 3 * 60 * 60 * 1000);
        expect(fs.existsSync(path.join(UPLOAD_ROOT, upload))).toBe(false);
    });
});
