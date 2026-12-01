/**
 * The database details a LeaderOS install wrote into its own `connect.php`.
 *
 * The file is PHP, and PHP is the one thing never run here: it is read as text
 * by a pattern that accepts exactly the line the installer writes,
 *
 *     define('DB_PASSWORD', '<value>');
 *
 * and nothing that merely resembles it. The installer passes the password
 * through `addcslashes($text, "'\\")` and the other values through nothing, so
 * a value is a PHP single-quoted string: `\'` and `\\` are its only escapes and
 * any other backslash is itself.
 *
 * A name defined twice is refused rather than resolved. An operator who kept
 * the old line under a comment has two answers in the file, and picking one
 * by position is how an import connects to the database the site stopped
 * using a year ago.
 *
 * `DB_NAME` may be missing: an older install edited by hand passes the name to
 * a helper instead of defining it, and the screen asks for it then.
 */

/** Where an install keeps the file, newest layout first. */
export const CONNECT_PHP_PATHS = [
    "apps/main/app/config/connect.php",
    "apps/main/private/config/connect.php",
] as const;

/**
 * Where a LeaderOS install's root is, from the `connect.php` path that was
 * found under it: the folder its `apps/` sits in, which is the web root the
 * opt-in bridge is placed in.
 */
export function installRoot(connectPhpPath: string): string {
    const at = connectPhpPath.indexOf("apps/main/");
    if (at < 0) return ".";
    return connectPhpPath.slice(0, at).replace(/\/+$/, "") || (connectPhpPath.startsWith("/") ? "/" : ".");
}

export interface ConnectPhpDetails {
    host: string;
    port: number;
    user: string;
    password: string;
    /** Null when the file does not define it. */
    database: string | null;
}

export type ConnectPhpRefusal = "missing" | "ambiguous" | "bad-port";

/** A PHP single-quoted string: anything but a quote or a backslash, or a backslash and the next character. */
const QUOTED = "'((?:[^'\\\\]|\\\\[\\s\\S])*)'";

function defineOf(name: string): RegExp {
    return new RegExp(`\\bdefine\\(\\s*'${name}'\\s*,\\s*${QUOTED}\\s*\\)\\s*;`, "g");
}

function unquote(raw: string): string {
    return raw.replace(/\\(['\\])/g, "$1");
}

function readDefine(text: string, name: string): string | null | "ambiguous" {
    const found = [...text.matchAll(defineOf(name))];
    if (found.length === 0) return null;
    if (found.length > 1) return "ambiguous";
    return unquote(found[0][1]);
}

export function parseConnectPhp(text: string): { details: ConnectPhpDetails } | { refuse: ConnectPhpRefusal } {
    const host = readDefine(text, "DB_HOST");
    const port = readDefine(text, "DB_PORT");
    const user = readDefine(text, "DB_USERNAME");
    const password = readDefine(text, "DB_PASSWORD");
    const database = readDefine(text, "DB_NAME");

    const values = [host, port, user, password, database];
    if (values.includes("ambiguous")) return { refuse: "ambiguous" };
    if (host === null || user === null || password === null) return { refuse: "missing" };

    // The installer writes whatever was typed into the port box. MySQL's own
    // default is what an empty one meant to the PHP that read it.
    const portNumber = port === null || port === "" ? 3306 : Number(port);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65_535) return { refuse: "bad-port" };

    return {
        details: {
            host: host as string,
            port: portNumber,
            user: user as string,
            password: password as string,
            database: database === null || database === "" ? null : (database as string),
        },
    };
}
