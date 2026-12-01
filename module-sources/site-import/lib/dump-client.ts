/**
 * A dump, cut down in the browser to what the importers read, and sent.
 *
 * The file an operator has is the whole database: every log, every chat line,
 * every order, often hundreds of megabytes. The rows wanted - members, bans
 * and roles - are a part of it, so the file is read here as a stream, a
 * gzipped one unpacked on the way, only the wanted tables' statements are
 * kept (`sql-dump.ts`), and what is left is gzipped again.
 *
 * Even that can be far past the ten megabytes one request may carry: a real
 * site of 478,533 members came to 36 MB. So it is sent in parts, each sealed
 * by the server with a key made here and sent alongside (`upload-store.ts`),
 * and the preview and the apply name the upload rather than carrying it.
 *
 * Nothing here is trusted by the server: it splits what arrives again with
 * the same scanner and keeps only what it would have kept.
 */
import { DUMP_LENGTH_HEADER, DUMP_PART_BYTES, MAX_DUMP_PARTS, UPLOAD_HEADERS } from "./connection";
import { DumpScanner } from "./sql-dump";

export type CutRefusal = "incomplete" | "tooLarge";

export interface Upload {
    id: string;
    key: string;
    parts: number;
}

async function isGzip(file: File): Promise<boolean> {
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    return head[0] === 0x1f && head[1] === 0x8b;
}

export async function cutDump(file: File, tables: string[]): Promise<{ body: Blob } | { refuse: CutRefusal }> {
    const raw = file.stream();
    const bytes = (await isGzip(file)) ? raw.pipeThrough(new DecompressionStream("gzip")) : raw;
    const reader = bytes.pipeThrough(new TextDecoderStream()).getReader();

    const scanner = new DumpScanner(tables);
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            scanner.push(value);
        }
    } catch {
        // A gzip file that stops early fails here rather than at the end.
        return { refuse: "incomplete" };
    }
    if (!scanner.end().complete) return { refuse: "incomplete" };

    const text = scanner.kept.map((statement) => `${statement};\n`).join("");
    const packed = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    const body = await new Response(packed).blob();
    if (Math.ceil(body.size / DUMP_PART_BYTES) > MAX_DUMP_PARTS) return { refuse: "tooLarge" };
    return { body };
}

function hex(bytes: number): string {
    const out = new Uint8Array(bytes);
    crypto.getRandomValues(out);
    return Array.from(out, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Sends a cut dump in parts; the answer names the upload, or says which code refused it. */
export async function sendDump(body: Blob): Promise<Upload | { code: string }> {
    const upload: Upload = { id: hex(16), key: hex(32), parts: Math.max(1, Math.ceil(body.size / DUMP_PART_BYTES)) };
    for (let index = 0; index < upload.parts; index++) {
        const part = body.slice(index * DUMP_PART_BYTES, (index + 1) * DUMP_PART_BYTES);
        const res = await fetch("/api/v1/admin/site-import/dump-part", {
            method: "POST",
            headers: {
                "Content-Type": "application/octet-stream",
                [DUMP_LENGTH_HEADER]: String(part.size),
                [UPLOAD_HEADERS.id]: upload.id,
                [UPLOAD_HEADERS.part]: String(index),
                [UPLOAD_HEADERS.key]: upload.key,
            },
            body: part,
        });
        if (!res.ok) return { code: (await res.json().catch(() => ({})))?.code ?? "failed" };
    }
    return upload;
}
