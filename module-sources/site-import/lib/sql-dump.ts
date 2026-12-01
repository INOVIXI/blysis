/**
 * Reading rows out of a MySQL dump without running it.
 *
 * A dump is a program, and this site has no business executing somebody's
 * program against anything. What it needs from one is the rows of a few
 * tables, and those are written as `INSERT INTO` statements made of nothing
 * but literals. So a dump is split into statements, everything that is not a
 * `CREATE TABLE` or an `INSERT` for a wanted table is thrown away unread, and
 * what is kept is parsed as data by a grammar that knows literals and nothing
 * else. A value it does not recognise refuses the whole file rather than
 * being skipped: a row read wrong is a member imported wrong.
 *
 * The splitter runs in the browser as well as here. A whole dump is often
 * hundreds of megabytes, mostly logs, and the request that carries it stops at
 * ten (`proxyClientMaxBodySize`, silently, by cutting the body short). So the
 * screen cuts a dump down to the wanted tables before it sends anything, and
 * this side splits what arrived again with the same code, keeping only what
 * it would have kept from the whole file. No imports, for that reason.
 *
 * The `CREATE TABLE` is kept because mysqldump writes `INSERT INTO t VALUES`
 * without naming the columns unless told to, and the column order then lives
 * only in the table's definition.
 */

export type SqlValue = string | null;
export type SourceRow = Record<string, SqlValue>;

const HEAD = /^(?:INSERT\s+(?:IGNORE\s+)?INTO|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+(?:`[^`]+`\s*\.\s*)?`?([A-Za-z0-9_$]+)`?/i;

/** How much of a statement is read before deciding whether to keep it. */
const HEAD_CHARS = 200;

/**
 * Splits text fed in pieces into the statements worth keeping.
 *
 * It holds one statement at a time, and only one that is wanted: a discarded
 * statement is scanned for where it ends and never stored, which is what lets
 * a browser walk a large dump without holding it.
 */
export class DumpScanner {
    readonly kept: string[] = [];
    /** Called with each kept statement instead of holding it, when given. */
    private readonly onStatement: ((statement: string) => void) | null;
    private readonly wanted: Set<string>;
    private current = "";
    private keep: boolean | null = null;
    private quote: string | null = null;
    private escaped = false;
    private comment: "line" | "block" | null = null;
    /** A character held back because the next one decides what it starts. */
    private pending = "";

    constructor(tables: Iterable<string>, onStatement: ((statement: string) => void) | null = null) {
        this.wanted = new Set([...tables].map((name) => name.toLowerCase()));
        this.onStatement = onStatement;
    }

    push(chunk: string): void {
        const text = this.pending + chunk;
        this.pending = "";
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            const next = text[i + 1];

            if (this.comment === "line") {
                if (c === "\n") this.comment = null;
                continue;
            }
            if (this.comment === "block") {
                if (c === "*" && next === undefined) { this.pending = c; return; }
                if (c === "*" && next === "/") { this.comment = null; i++; }
                continue;
            }

            if (this.quote) {
                this.append(c);
                if (this.escaped) { this.escaped = false; continue; }
                if (c === "\\" && this.quote !== "`") { this.escaped = true; continue; }
                if (c === this.quote) this.quote = null;
                continue;
            }

            // Two-character openers need the next character, which may be in
            // the next piece.
            if ((c === "-" || c === "/") && next === undefined) { this.pending = c; return; }
            if (c === "-" && next === "-") {
                const after = text[i + 2];
                if (after === undefined) { this.pending = "--"; return; }
                if (after === " " || after === "\t" || after === "\n" || after === "\r") {
                    this.comment = "line";
                    continue;
                }
            }
            if (c === "#") { this.comment = "line"; continue; }
            if (c === "/" && next === "*") { this.comment = "block"; i++; continue; }

            if (c === ";") { this.finish(); continue; }
            if (c === "'" || c === "\"" || c === "`") this.quote = c;
            this.append(c);
        }
    }

    /** True when the text ended in the middle of a statement, a string or a comment. */
    end(): { complete: boolean } {
        const leftover = this.pending;
        this.pending = "";
        if (leftover) this.push(leftover + "\n");
        const complete = this.quote === null && this.comment !== "block" && this.current.trim() === "";
        return { complete };
    }

    private append(c: string): void {
        if (this.keep === false) return;
        if (this.current === "" && /\s/.test(c)) return;
        this.current += c;
        if (this.keep === null && this.current.length >= HEAD_CHARS) this.decide();
    }

    private decide(): void {
        const match = HEAD.exec(this.current);
        this.keep = match !== null && this.wanted.has(match[1].toLowerCase());
        if (!this.keep) this.current = "";
    }

    private finish(): void {
        if (this.keep === null) this.decide();
        if (this.keep) {
            const statement = this.current.trim();
            if (this.onStatement) this.onStatement(statement);
            else this.kept.push(statement);
        }
        this.current = "";
        this.keep = null;
    }
}

export class DumpError extends Error {}

/** The words a dump uses for a value, and only those. */
const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/;
const ESCAPES: Record<string, string> = { "0": "\0", b: "\b", n: "\n", r: "\r", t: "\t", Z: "\x1a" };

class Cursor {
    pos = 0;
    constructor(readonly text: string) {}

    skipSpace(): void {
        while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
    }

    expect(token: string): void {
        this.skipSpace();
        if (this.text.startsWith(token, this.pos)) { this.pos += token.length; return; }
        throw new DumpError(`expected ${token} at ${this.pos}`);
    }

    peek(): string {
        this.skipSpace();
        return this.text[this.pos] ?? "";
    }

    /** `name` or `` `name` ``. */
    identifier(): string {
        this.skipSpace();
        if (this.text[this.pos] === "`") {
            const close = this.text.indexOf("`", this.pos + 1);
            if (close < 0) throw new DumpError("unclosed name");
            const name = this.text.slice(this.pos + 1, close);
            this.pos = close + 1;
            return name;
        }
        const match = /^[A-Za-z0-9_$]+/.exec(this.text.slice(this.pos, this.pos + 128));
        if (!match) throw new DumpError(`expected a name at ${this.pos}`);
        this.pos += match[0].length;
        return match[0];
    }

    quoted(): string {
        const quote = this.text[this.pos];
        let out = "";
        this.pos++;
        while (this.pos < this.text.length) {
            const c = this.text[this.pos];
            if (c === "\\") {
                const next = this.text[this.pos + 1];
                if (next === undefined) break;
                out += ESCAPES[next] ?? next;
                this.pos += 2;
                continue;
            }
            if (c === quote) {
                if (this.text[this.pos + 1] === quote) { out += quote; this.pos += 2; continue; }
                this.pos++;
                return out;
            }
            out += c;
            this.pos++;
        }
        throw new DumpError("unclosed string");
    }

    value(): SqlValue {
        this.skipSpace();
        const rest = this.text.slice(this.pos, this.pos + 64);
        // A character-set introducer in front of a string: `_utf8mb4'x'`, `_binary'x'`.
        const introducer = /^_[A-Za-z0-9]+\s*(?=['"])/.exec(rest);
        if (introducer) this.pos += introducer[0].length;
        const c = this.text[this.pos];
        if (c === "'" || c === "\"") return this.quoted();
        if (/^NULL\b/i.test(rest)) { this.pos += 4; return null; }
        const hex = /^0x([0-9a-fA-F]*)/.exec(rest);
        if (hex) {
            this.pos += hex[0].length;
            return hexText(hex[1]);
        }
        const number = NUMBER.exec(rest);
        if (number) { this.pos += number[0].length; return number[0]; }
        throw new DumpError(`unreadable value at ${this.pos}`);
    }
}

function hexText(hex: string): string {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return new TextDecoder().decode(bytes);
}

/** The column names of a `CREATE TABLE`, in order. Keys and constraints are not columns. */
export function columnsOfCreate(statement: string): { table: string; columns: string[] } {
    const cursor = new Cursor(statement);
    const head = HEAD.exec(statement);
    if (!head) throw new DumpError("not a table definition");
    cursor.pos = head[0].length;
    cursor.expect("(");

    const columns: string[] = [];
    let depth = 1;
    let itemStart = true;
    while (cursor.pos < statement.length && depth > 0) {
        const c = cursor.peek();
        if (itemStart) {
            itemStart = false;
            if (c === "`") { columns.push(cursor.identifier()); continue; }
        }
        if (c === "'" || c === "\"") { cursor.quoted(); continue; }
        if (c === "`") { cursor.identifier(); continue; }
        cursor.pos++;
        if (c === "(") depth++;
        else if (c === ")") depth--;
        else if (c === "," && depth === 1) itemStart = true;
    }
    if (depth !== 0) throw new DumpError("unclosed table definition");
    return { table: head[1], columns };
}

/** The rows of one `INSERT`, as text, keyed by column name. */
/**
 * Which columns of a table to keep, by table name; null keeps them all. A row
 * holds only what an importer reads, which on a site of half a million
 * members is the difference between fitting in memory and not.
 */
export type ColumnFilter = (table: string) => Set<string> | null;

export function rowsOfInsert(statement: string, knownColumns: string[] | null, keep: Set<string> | null = null): { table: string; rows: SourceRow[] } {
    const head = HEAD.exec(statement);
    if (!head || !/^INSERT/i.test(statement)) throw new DumpError("not an insert");
    const cursor = new Cursor(statement);
    cursor.pos = head[0].length;

    let columns = knownColumns;
    if (cursor.peek() === "(") {
        cursor.expect("(");
        columns = [];
        for (;;) {
            columns.push(cursor.identifier());
            if (cursor.peek() === ",") { cursor.expect(","); continue; }
            cursor.expect(")");
            break;
        }
    }
    if (!columns) throw new DumpError(`no columns known for ${head[1]}`);

    cursor.skipSpace();
    if (!/^VALUES?\b/i.test(statement.slice(cursor.pos, cursor.pos + 8))) throw new DumpError("expected VALUES");
    cursor.pos += /^VALUES/i.test(statement.slice(cursor.pos, cursor.pos + 6)) ? 6 : 5;

    const rows: SourceRow[] = [];
    for (;;) {
        cursor.expect("(");
        const values: SqlValue[] = [];
        for (;;) {
            values.push(cursor.value());
            if (cursor.peek() === ",") { cursor.expect(","); continue; }
            cursor.expect(")");
            break;
        }
        if (values.length !== columns.length) throw new DumpError(`row of ${values.length} values for ${columns.length} columns`);
        // A plain object: one built from nothing is kept in V8's slow
        // dictionary form, about a kilobyte a row, and half a million rows
        // of that ran the server out of memory. The one key that could
        // reach a prototype is refused by name instead.
        const row: SourceRow = {};
        columns.forEach((name, index) => {
            if (name !== "__proto__" && (!keep || keep.has(name))) row[name] = values[index];
        });
        rows.push(row);
        if (cursor.peek() === ",") { cursor.expect(","); continue; }
        break;
    }
    // `ON DUPLICATE KEY UPDATE` and the like say what to do with the rows,
    // not what they are; anything after the last row is refused rather than
    // read past.
    cursor.skipSpace();
    if (cursor.pos < statement.length) throw new DumpError("text after the last row");
    return { table: head[1], rows };
}

/**
 * Rows gathered a statement at a time, so a statement is parsed the moment it
 * is complete and nothing but the rows is held.
 */
export class TableCollector {
    readonly tables = new Map<string, SourceRow[]>();
    private readonly columns = new Map<string, string[]>();

    constructor(private readonly keep: ColumnFilter = () => null) {}

    take(statement: string): void {
        if (/^CREATE/i.test(statement)) {
            const made = columnsOfCreate(statement);
            const name = made.table.toLowerCase();
            this.columns.set(name, made.columns);
            if (!this.tables.has(name)) this.tables.set(name, []);
            return;
        }
        const name = HEAD.exec(statement)?.[1]?.toLowerCase() ?? "";
        const read = rowsOfInsert(statement, this.columns.get(name) ?? null, this.keep(name));
        const into = this.tables.get(name) ?? [];
        // One by one: a dump's extended inserts run to thousands of rows, and
        // spreading them into a call is how a large table hits the engine's
        // argument limit.
        for (const row of read.rows) into.push(row);
        this.tables.set(name, into);
    }
}

/** Every row of every wanted table in the kept statements, by lowercased table name. */
export function tablesFromStatements(statements: string[], keep: ColumnFilter = () => null): Map<string, SourceRow[]> {
    const collector = new TableCollector(keep);
    for (const statement of statements) collector.take(statement);
    return collector.tables;
}
