/**
 * A dump that arrives in parts, held between the preview and the apply.
 *
 * One request stops at ten megabytes (`connection.ts`), and a real LeaderOS
 * site of 478,533 members needed 36 MB even cut down and gzipped. So the
 * screen sends the cut dump in parts and the steps name the upload instead of
 * carrying it.
 *
 * What waits on disk is the old site's members with their password hashes, so
 * it waits sealed: each part is AES-256-GCM under a key the browser made and
 * sends with every request, which this server never writes down. A part
 * stolen from the disk is noise without the open tab, and a part sealed with
 * another key fails to open rather than being read wrong. The upload is
 * removed after an apply, and anything older than two hours is swept on the
 * next upload, so an abandoned preview does not keep it.
 */
import crypto from "crypto";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { MAX_DUMP_PARTS } from "./connection";
import { DumpError } from "./sql-dump";

export const UPLOAD_ROOT = path.join(os.tmpdir(), "blysis-site-import");

const MAX_PARTS = MAX_DUMP_PARTS;
const MAX_AGE_MS = 2 * 60 * 60 * 1000;

const UPLOAD_ID = /^[0-9a-f]{32}$/;
const KEY = /^[0-9a-f]{64}$/;

function folder(id: string): string {
    if (!UPLOAD_ID.test(id)) throw new DumpError("not an upload");
    return path.join(UPLOAD_ROOT, id);
}

function keyOf(key: string): Buffer {
    if (!KEY.test(key)) throw new DumpError("not a key");
    return Buffer.from(key, "hex");
}

function partIndex(index: number): number {
    if (!Number.isInteger(index) || index < 0 || index >= MAX_PARTS) throw new DumpError("not a part");
    return index;
}

export async function storePart(id: string, index: number, key: string, body: Buffer): Promise<void> {
    const dir = folder(id);
    const secret = keyOf(key);
    const at = partIndex(index);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", secret, iv);
    const sealed = Buffer.concat([cipher.update(body), cipher.final()]);
    await fs.writeFile(path.join(dir, `${at}.part`), Buffer.concat([iv, cipher.getAuthTag(), sealed]), { mode: 0o600 });
}

export async function readUpload(id: string, key: string, parts: number): Promise<Buffer> {
    const dir = folder(id);
    const secret = keyOf(key);
    if (!Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS) throw new DumpError("not a part count");
    const out: Buffer[] = [];
    for (let index = 0; index < parts; index++) {
        let stored: Buffer;
        try {
            stored = await fs.readFile(path.join(dir, `${index}.part`));
        } catch {
            throw new DumpError("the file is not complete");
        }
        try {
            const decipher = crypto.createDecipheriv("aes-256-gcm", secret, stored.subarray(0, 12));
            decipher.setAuthTag(stored.subarray(12, 28));
            out.push(Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]));
        } catch {
            throw new DumpError("the upload does not open with this key");
        }
    }
    return Buffer.concat(out);
}

export async function dropUpload(id: string): Promise<void> {
    await fs.rm(folder(id), { recursive: true, force: true });
}

/** Removes every upload last written before `now` less two hours. */
export async function sweepUploads(now: number = Date.now()): Promise<void> {
    let entries: string[];
    try {
        entries = await fs.readdir(UPLOAD_ROOT);
    } catch {
        return;
    }
    for (const entry of entries) {
        if (!UPLOAD_ID.test(entry)) continue;
        const dir = path.join(UPLOAD_ROOT, entry);
        try {
            const stat = await fs.stat(dir);
            if (now - stat.mtimeMs > MAX_AGE_MS) await fs.rm(dir, { recursive: true, force: true });
        } catch {
            // Gone already, which is the point.
        }
    }
}
