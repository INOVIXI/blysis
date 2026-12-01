// @vitest-environment node
/**
 * The old site's `connect.php` is read as text, never run.
 *
 * Two LeaderOS layouts write the file in two places, and the installer passes
 * the password through `addcslashes($text, "'\\")`. A password holding a quote
 * or a backslash is common enough on a generated one, and reading it wrong
 * reads as "the database refused the password" with no hint why.
 */
import { describe, it, expect } from "vitest";
import { parseConnectPhp } from "@/modules/site-import/lib/connect-php";
import { candidatePaths, findConnectPhp, type FileClient } from "@/modules/site-import/lib/remote-config";

/** What `apps/install/app/controllers/InstallerController.php` writes, with `phpFileEscape` applied to the password. */
const CURRENT = `<?php
  define('DB_HOST', '127.0.0.1');
  define('DB_PORT', '3306');
  define('DB_USERNAME', 'leader');
  define('DB_PASSWORD', 'it\\'s a \\\\ secret');
  define('DB_NAME', 'leaderos');

  try {
    $db = new PDO("mysql:host=".DB_HOST.";port=".DB_PORT.";dbname=".DB_NAME.";charset=utf8mb4", DB_USERNAME, DB_PASSWORD);
  }
  catch (PDOException $e) {
    die("MySQL connection error: ".utf8_encode($e->getMessage()));
  }
?>`;

/** A 5.x file edited by hand to open several databases: no DB_NAME. */
const HAND_EDITED_5X = `<?php
  define('DB_HOST', 'db.example.net');
  define('DB_PORT', '3307');
  define('DB_USERNAME', 'lime');
  define('DB_PASSWORD', 'plain\\npass');

  function createDatabaseConnection($dbName) {
    return new PDO("mysql:host=".DB_HOST.";dbname=".$dbName, DB_USERNAME, DB_PASSWORD);
  }
  $db = createDatabaseConnection('lime_leaderos');
?>`;

describe("reading connect.php", () => {
    it("reads the current layout, undoing exactly the installer's escaping", () => {
        expect(parseConnectPhp(CURRENT)).toEqual({
            details: { host: "127.0.0.1", port: 3306, user: "leader", password: "it's a \\ secret", database: "leaderos" },
        });
    });

    it("leaves any other backslash as PHP does, and asks for a name the file does not define", () => {
        expect(parseConnectPhp(HAND_EDITED_5X)).toEqual({
            details: { host: "db.example.net", port: 3307, user: "lime", password: "plain\\npass", database: null },
        });
    });

    it("refuses a value that is code rather than a string", () => {
        const built = CURRENT.replace("'it\\'s a \\\\ secret'", "'x' . getenv('SECRET')");
        expect(parseConnectPhp(built)).toEqual({ refuse: "missing" });
    });

    it("refuses a file that defines the host twice rather than picking one", () => {
        const twice = CURRENT.replace("define('DB_PORT'", "// define('DB_HOST', 'old.example.net');\n  define('DB_PORT'");
        expect(parseConnectPhp(twice)).toEqual({ refuse: "ambiguous" });
    });

    it("refuses a port that is not one", () => {
        expect(parseConnectPhp(CURRENT.replace("'3306'", "'abc'"))).toEqual({ refuse: "bad-port" });
    });
});

describe("finding connect.php", () => {
    it("tries both layouts under the folder given, then the usual web roots", () => {
        const paths = candidatePaths("/home/site");
        expect(paths.slice(0, 2)).toEqual([
            "/home/site/apps/main/app/config/connect.php",
            "/home/site/apps/main/private/config/connect.php",
        ]);
        expect(paths).toContain("/home/site/public_html/apps/main/private/config/connect.php");
        expect(paths).toContain("/home/site/httpdocs/apps/main/app/config/connect.php");
        expect(paths).toContain("/home/site/www/apps/main/app/config/connect.php");
    });

    it("from the top of a login also tries where SFTP lands, the home folder", () => {
        expect(candidatePaths("/")).toContain("public_html/apps/main/app/config/connect.php");
    });

    it("walks the candidates until one is there, and closes the login", async () => {
        const read: string[] = [];
        let closed = false;
        const client: FileClient = {
            read: async (path) => {
                read.push(path);
                return path === "/public_html/apps/main/private/config/connect.php" ? HAND_EDITED_5X : null;
            },
            close: async () => { closed = true; },
        };
        const found = await findConnectPhp(
            { protocol: "sftp", host: "files.example.net", port: 22, user: "u", password: "p", root: "/" },
            async () => client,
        );
        expect(found).toMatchObject({ found: true, path: "/public_html/apps/main/private/config/connect.php" });
        expect(read[0]).toBe("/apps/main/app/config/connect.php");
        expect(closed).toBe(true);
    });
});
