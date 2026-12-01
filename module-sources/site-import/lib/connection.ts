/**
 * What a request to read the old site carries, and when it may be dialled.
 *
 * A host the operator typed is theirs to point anywhere: moving a site
 * between two folders of one server is common, and `127.0.0.1` is then the
 * right answer. A host that came out of the old site's `connect.php` is not
 * theirs yet. It was written by whoever installed the old site, it is
 * usually `127.0.0.1` meaning a machine that is not this one, and dialling it
 * unseen would send the old site's password to whatever answers here. So a
 * host from a file is shown first, and a request carrying one is refused
 * until the operator has confirmed it - which the screen asks for by name,
 * next to the host it is about.
 *
 * No credential is stored. The screen holds them while it is open and sends
 * them with each step; a step reads, answers and forgets them. A job row
 * holding sealed credentials would have to be cleaned up on every way a job
 * can end, including the ones nobody watches, and an import is two clicks a
 * minute apart: retyping nothing and storing nothing is smaller and safer.
 */
import { z } from "zod";

export const STEPS = ["preview", "apply"] as const;

/**
 * The proxy's default ceiling on a request body (`proxyClientMaxBodySize`).
 * A body this long may already have lost its end, so neither side lets one
 * reach it; see `api/dump/route.ts`.
 */
export const MAX_DUMP_BODY = 10 * 1024 * 1024;

/** The header a dump's sender states its length in. */
export const DUMP_LENGTH_HEADER = "x-site-import-length";

/** Where a dump part says which upload it belongs to, its place, and the key it is sealed with. */
export const UPLOAD_HEADERS = {
    id: "x-site-import-upload",
    part: "x-site-import-part",
    key: "x-site-import-key",
} as const;

/** Each part well under `MAX_DUMP_BODY`, so none is ever cut short. */
export const DUMP_PART_BYTES = 8 * 1024 * 1024;

/** 512 MB gzipped: room for a site many times the largest one measured. */
export const MAX_DUMP_PARTS = 64;

/** Each importer's own step, by importer id; every importer checks its own. */
export const optionsSchema = z.record(z.string().max(64), z.unknown()).default({});

export const decisionsSchema = z.record(z.string().max(64), z.enum(["merge", "skip"])).default({});

export const databaseSchema = z.object({
    host: z.string().trim().min(1).max(255),
    port: z.number().int().min(1).max(65_535).default(3306),
    user: z.string().min(1).max(128),
    password: z.string().max(512),
    database: z.string().trim().min(1).max(64),
    /** Whether the operator typed the host or it was read from the old site's files. */
    hostFrom: z.enum(["typed", "file"]).default("typed"),
    hostConfirmed: z.boolean().default(false),
});

export type DatabaseRequest = z.infer<typeof databaseSchema>;

export const fileLoginSchema = z.object({
    protocol: z.enum(["sftp", "ftps", "ftp"]),
    host: z.string().trim().min(1).max(255),
    port: z.number().int().min(1).max(65_535),
    user: z.string().min(1).max(128),
    password: z.string().max(512),
    root: z.string().max(512).refine((value) => !value.includes("\0")).default("/"),
});

export type FileProtocol = z.infer<typeof fileLoginSchema>["protocol"];

export const DEFAULT_PORTS: Record<FileProtocol, number> = { sftp: 22, ftps: 21, ftp: 21 };

/** False for a host read from a file that nobody has looked at. */
export function mayDial(request: Pick<DatabaseRequest, "hostFrom" | "hostConfirmed">): boolean {
    return request.hostFrom === "typed" || request.hostConfirmed;
}
