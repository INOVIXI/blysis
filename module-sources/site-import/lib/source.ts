/**
 * The old site's tables, from either place they can be read.
 *
 * A table is asked for by the name LeaderOS's schema gives it and found
 * whatever its case: MySQL on Linux keeps a table's name as written, a host
 * set to `lower_case_table_names` keeps it lowercase, and a dump taken on one
 * and read on the other has whichever it had.
 */
import { gunzipSync } from "zlib";
import { wantedColumns } from "./source-columns";
import { DumpError, DumpScanner, TableCollector, type SourceRow } from "./sql-dump";

/** A megabyte of text per push. */
const DECODE_SLICE = 1024 * 1024;

export interface SourceReader {
    /** Every row of one table, or null when the old site has no such table. */
    rows(table: string): Promise<SourceRow[] | null>;
}

export interface DatabaseDetails {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
}

/** Far more than any site's members, and far less than this server's memory. */
export const MAX_DUMP_TEXT = 256 * 1024 * 1024;

/**
 * A dump that arrived cut down to the wanted tables, gzipped or not.
 *
 * It is split again here with the same scanner the browser used, keeping only
 * the tables asked for: what reached this side is whatever the request said,
 * and the browser's cut is a convenience, not a guarantee.
 */
export function dumpReader(body: Buffer, tables: string[]): SourceReader {
    const gzipped = body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b;
    let raw: Buffer;
    try {
        raw = gzipped ? gunzipSync(body, { maxOutputLength: MAX_DUMP_TEXT }) : body;
    } catch {
        // A gzip stream that stops early is what a body cut short in transit
        // looks like from here.
        throw new DumpError("the file is not complete");
    }
    // Decoded a slice at a time and each statement parsed as it completes, so
    // what is held is the rows and nothing else: the whole text as one string,
    // and every statement kept beside it, cost a large site its memory.
    const collector = new TableCollector(wantedColumns);
    const scanner = new DumpScanner(tables, (statement) => collector.take(statement));
    const decoder = new TextDecoder("utf-8");
    for (let at = 0; at < raw.length; at += DECODE_SLICE) {
        scanner.push(decoder.decode(raw.subarray(at, at + DECODE_SLICE), { stream: true }));
    }
    scanner.push(decoder.decode());
    if (!scanner.end().complete) throw new DumpError("the file ends in the middle of a statement");
    const read = collector.tables;
    return { rows: async (table) => read.get(table.toLowerCase()) ?? null };
}

/** Long enough for a large table over a slow link; short enough that a page still answers. */
const CONNECT_MS = 10_000;
const QUERY_MS = 300_000;

function asText(value: unknown): string | null {
    if (value === null || value === undefined) return null;
    if (typeof value === "string") return value;
    if (Buffer.isBuffer(value)) return value.toString("utf8");
    return String(value);
}

/**
 * A connection to the old site's database, open for one step.
 *
 * Opened per request and closed after, as `external-data` does, and told it
 * may not write: the credentials an operator pastes here are usually the old
 * site's own, which can write everything, and an import has no reason to.
 * Dates and decimals come back as text, the way a dump has them, so the two
 * readers hand the importers the same thing.
 */
export async function withDatabase<T>(details: DatabaseDetails, work: (reader: SourceReader) => Promise<T>): Promise<T> {
    // The callback connection, for its row stream; its promise face for the rest.
    const mysql = await import("mysql2");
    const core = mysql.createConnection({
        host: details.host,
        port: details.port,
        user: details.user,
        password: details.password,
        database: details.database,
        connectTimeout: CONNECT_MS,
        multipleStatements: false,
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        decimalNumbers: false,
        charset: "utf8mb4",
    });
    // An error after the connection is made reaches the query waiting on it;
    // one nobody listens for would be an uncaught exception.
    core.on("error", () => {});
    const connection = core.promise();
    try {
        await connection.query("SET SESSION TRANSACTION READ ONLY");
        const [listed] = await connection.query("SHOW TABLES");
        const names = new Map<string, string>();
        for (const row of listed as Record<string, unknown>[]) {
            const name = asText(Object.values(row)[0]);
            if (name) names.set(name.toLowerCase(), name);
        }
        return await work({
            rows: async (table) => {
                const actual = names.get(table.toLowerCase());
                if (!actual) return null;
                // Names SHOW TABLES and SHOW COLUMNS gave back, never ones a
                // request carried, and quoted besides.
                const quoted = (name: string) => `\`${name.replace(/`/g, "``")}\``;
                const wanted = wantedColumns(table);
                let list = "*";
                if (wanted) {
                    const [columns] = await connection.query(`SHOW COLUMNS FROM ${quoted(actual)}`);
                    const picked = (columns as { Field: unknown }[]).map((column) => asText(column.Field) ?? "").filter((name) => wanted.has(name));
                    if (picked.length > 0) list = picked.map(quoted).join(", ");
                }
                // Streamed rather than read whole: the driver would otherwise
                // hold every row twice while this copied it, which on a site
                // of half a million members was this server's memory.
                const rows: SourceRow[] = [];
                const stream = core.query({ sql: `SELECT ${list} FROM ${quoted(actual)}`, timeout: QUERY_MS }).stream();
                for await (const row of stream as AsyncIterable<Record<string, unknown>>) {
                    const out: SourceRow = {};
                    for (const [key, value] of Object.entries(row)) if (key !== "__proto__") out[key] = asText(value);
                    rows.push(out);
                }
                return rows;
            },
        });
    } finally {
        await connection.end().catch(() => {});
    }
}
