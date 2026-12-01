// @vitest-environment node
/**
 * A dump is split into statements and only literals are read out of it.
 *
 * The browser cuts a dump down before sending it, so the scanner sees the
 * file in whatever pieces a stream hands over: a statement, a string or a
 * comment can be split anywhere, and the result has to be the same as if the
 * whole file had arrived at once.
 */
import { describe, it, expect } from "vitest";
import { gzipSync } from "zlib";
import { DumpError, DumpScanner, TableCollector, rowsOfInsert } from "@/modules/site-import/lib/sql-dump";
import { dumpReader } from "@/modules/site-import/lib/source";

/** The shape mysqldump writes, with the traps a real LeaderOS dump has. */
const DUMP = `-- MySQL dump 10.13  Distrib 8.0.36
--
-- Host: localhost    Database: leaderos
-- Dump of the site's tables; taken before the move
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET NAMES utf8mb4 */;

DROP TABLE IF EXISTS \`Accounts\`;
CREATE TABLE \`Accounts\` (
  \`id\` int(11) NOT NULL AUTO_INCREMENT,
  \`username\` varchar(255) NOT NULL,
  \`realname\` varchar(255) NOT NULL,
  \`email\` varchar(255) DEFAULT 'your@email.com',
  \`password\` varchar(255) NOT NULL,
  \`credit\` decimal(8,2) unsigned NOT NULL DEFAULT '0.00',
  \`isVerified\` enum('0','1') NOT NULL DEFAULT '1',
  \`creationDate\` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`username\` (\`username\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

LOCK TABLES \`Accounts\` WRITE;
/*!40000 ALTER TABLE \`Accounts\` DISABLE KEYS */;
INSERT INTO \`Accounts\` VALUES (1,'steve','Steve','steve@example.com','$2y$10$abcdefghijklmnopqrstuuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZa',12.50,'1','2021-03-04 05:06:07'),(2,'o\\'brien','O\\'Brien','your@email.com','$SHA$0123456789abcdef$aa;bb -- not a comment',0.00,'1','2022-01-01 00:00:00'),(3,'semi','Semi;Colon',NULL,'',0.00,'0','0000-00-00 00:00:00');
/*!40000 ALTER TABLE \`Accounts\` ENABLE KEYS */;
UNLOCK TABLES;

DROP TABLE IF EXISTS \`Logs\`;
CREATE TABLE \`Logs\` (\`id\` int(11) NOT NULL, \`action\` text);
INSERT INTO \`Logs\` VALUES (1,'it\\'s /* not a comment either */ and; neither is this'),(2,NOW());
`;

const ACCOUNTS = [
    { id: "1", username: "steve", realname: "Steve", email: "steve@example.com", password: "$2y$10$abcdefghijklmnopqrstuuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZa", credit: "12.50", isVerified: "1", creationDate: "2021-03-04 05:06:07" },
    { id: "2", username: "o'brien", realname: "O'Brien", email: "your@email.com", password: "$SHA$0123456789abcdef$aa;bb -- not a comment", credit: "0.00", isVerified: "1", creationDate: "2022-01-01 00:00:00" },
    { id: "3", username: "semi", realname: "Semi;Colon", email: null, password: "", credit: "0.00", isVerified: "0", creationDate: "0000-00-00 00:00:00" },
];

function scan(pieces: string[]): DumpScanner {
    const scanner = new DumpScanner(["accounts"]);
    for (const piece of pieces) scanner.push(piece);
    expect(scanner.end().complete).toBe(true);
    return scanner;
}

const plain = (rows: unknown[]) => rows.map((row) => ({ ...(row as object) }));

describe("splitting a dump", () => {
    it("keeps the wanted table's definition and rows, and nothing else", () => {
        const scanner = scan([DUMP]);
        expect(scanner.kept).toHaveLength(2);
        expect(scanner.kept[0]).toMatch(/^CREATE TABLE `Accounts`/);
        expect(scanner.kept[1]).toMatch(/^INSERT INTO `Accounts`/);
    });

    it("reads every value as the dump wrote it, quotes and semicolons inside strings included", () => {
        const collector = new TableCollector();
        for (const statement of scan([DUMP]).kept) collector.take(statement);
        const tables = collector.tables;
        expect(plain(tables.get("accounts") ?? [])).toEqual(ACCOUNTS);
        // The table a function call sits in was never parsed at all.
        expect(tables.has("logs")).toBe(false);
    });

    it("gives the same answer however the text is cut into pieces", () => {
        const whole = scan([DUMP]).kept;
        for (let at = 1; at < DUMP.length; at += 7) {
            expect(scan([DUMP.slice(0, at), DUMP.slice(at)]).kept, `cut at ${at}`).toEqual(whole);
        }
        expect(scan([...DUMP]).kept).toEqual(whole);
    });

    it("says so when the file stops inside a statement", () => {
        const scanner = new DumpScanner(["accounts"]);
        scanner.push(DUMP.slice(0, DUMP.indexOf("(2,'o")));
        expect(scanner.end().complete).toBe(false);
    });
});

describe("reading the rows", () => {
    it("takes the columns from the statement when it names them", () => {
        const read = rowsOfInsert("INSERT INTO `BannedAccounts` (`accountID`,`categoryID`,`expiryDate`) VALUES (7,'1','1000-01-01 00:00:00')", null);
        expect(plain(read.rows)).toEqual([{ accountID: "7", categoryID: "1", expiryDate: "1000-01-01 00:00:00" }]);
    });

    it("refuses anything that is not a literal, rather than skipping it", () => {
        expect(() => rowsOfInsert("INSERT INTO `Logs` VALUES (2,NOW())", ["id", "action"])).toThrow(DumpError);
        expect(() => rowsOfInsert("INSERT INTO `Logs` VALUES (1,'a') ON DUPLICATE KEY UPDATE action='b'", ["id", "action"])).toThrow(DumpError);
    });

    it("never lets a column named after the prototype reach it", () => {
        const read = rowsOfInsert("INSERT INTO `accounts` (`__proto__`,`id`) VALUES ('x',1)", null);
        expect(Object.getPrototypeOf(read.rows[0])).toBe(Object.prototype);
        expect(Object.keys(read.rows[0])).toEqual(["id"]);
    });

    it("refuses a row that does not fit the table", () => {
        expect(() => rowsOfInsert("INSERT INTO `Logs` VALUES (1)", ["id", "action"])).toThrow(DumpError);
    });
});

describe("a dump as it arrives at the server", () => {
    it("is read gzipped or not, and a table is found whatever its case", async () => {
        for (const body of [Buffer.from(DUMP), gzipSync(DUMP)]) {
            const reader = dumpReader(body, ["Accounts"]);
            expect(plain((await reader.rows("ACCOUNTS")) ?? [])).toEqual(ACCOUNTS);
            expect(await reader.rows("BannedAccounts")).toBeNull();
        }
    });

    it("keeps only the columns the importers read", async () => {
        const withExtra = DUMP.replace("`isVerified` enum('0','1') NOT NULL DEFAULT '1',", "`isVerified` enum('0','1') NOT NULL DEFAULT '1',\n  `creationIP` varchar(40) NOT NULL,")
            .replace(/'(1|0)','(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)'\)/g, "'$1','10.0.0.1','$2')");
        const rows = (await dumpReader(Buffer.from(withExtra), ["Accounts"]).rows("Accounts")) ?? [];
        expect(rows).toHaveLength(3);
        expect(Object.keys(rows[0])).not.toContain("creationIP");
        expect(rows[0].realname).toBe("Steve");
    });

    it("is refused when it was cut short on the way", () => {
        const packed = gzipSync(DUMP);
        expect(() => dumpReader(packed.subarray(0, packed.length - 20), ["Accounts"])).toThrow(DumpError);
        expect(() => dumpReader(Buffer.from(DUMP.slice(0, DUMP.indexOf("(3,"))), ["Accounts"])).toThrow(DumpError);
    });
});
