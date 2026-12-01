/**
 * The temporary PHP file the opt-in bridge puts on the old site.
 *
 * It is a string here, never a `.php` file in this module: nothing on this
 * side runs it, and a `.php` among a module's sources would be served or
 * packed as something it is not. `bridge.ts` fills the four markers and
 * uploads the result under a random name, then deletes it.
 *
 * What the file may do is written into it, not asked of the caller:
 *
 * - It stops working at a fixed moment written in as a number, answers 410
 *   after it and deletes itself on that request, whether or not this site
 *   ever calls again.
 * - Every request is signed with a key that exists only in this file and in
 *   the request that made it, over the job, the table, the position and the
 *   time; the signature is compared with `hash_equals`, and a time more than
 *   two minutes off is refused.
 * - It runs only the SELECTs it can build from `ALLOWED`, which this module
 *   writes in. The table a request names is a key into that list and never
 *   part of the statement; the position is an integer. No SQL travels in a
 *   request.
 * - It reads the database through LeaderOS's own `connect.php`, from the two
 *   places an install keeps it, with its output swallowed, and never prints a
 *   value from it. The one secret it returns is the password hash the members
 *   importer already brings over.
 *
 * `tests/modules/site-import/a-bridge-is-temporary-and-signed.test.ts` reads
 * this text for each of those, since PHP is not run in CI.
 */

import { SOURCE_TABLES } from "./source-columns";

/** What the bridge may read, and how it pages each table: the importers' own list. */
export const ALLOWED = SOURCE_TABLES;

/** Rows per request. The importer reads until a page comes back short. */
export const BRIDGE_PAGE = 1000;

export const BRIDGE_TEMPLATE = `<?php
// A temporary, read-only bridge written by Blysis site import for one job.
// It stops working at the time below and deletes itself. Delete it by hand
// if you find it after that.
declare(strict_types=1);
ini_set('display_errors', '0');
const BLYSIS_EXPIRES = __EXPIRES__;
const BLYSIS_JOB = '__JOB__';
const BLYSIS_SECRET = '__SECRET__';
const BLYSIS_PAGE = __PAGE__;
header('Content-Type: application/json');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');

if (time() > BLYSIS_EXPIRES) {
    http_response_code(410);
    @unlink(__FILE__);
    exit;
}

$allowed = json_decode('__ALLOWED__', true);
$table = isset($_GET['t']) && is_string($_GET['t']) ? $_GET['t'] : '';
$offset = isset($_GET['o']) && is_string($_GET['o']) ? $_GET['o'] : '';
$stamp = isset($_GET['ts']) && is_string($_GET['ts']) ? $_GET['ts'] : '';
$signature = isset($_GET['s']) && is_string($_GET['s']) ? $_GET['s'] : '';
if (!is_array($allowed) || !isset($allowed[$table]) || !ctype_digit($offset) || !ctype_digit($stamp) || abs(time() - (int) $stamp) > 120) {
    http_response_code(400);
    exit;
}
$expected = hash_hmac('sha256', BLYSIS_JOB . "\\n" . $table . "\\n" . $offset . "\\n" . $stamp, (string) hex2bin(BLYSIS_SECRET));
if (!hash_equals($expected, $signature)) {
    http_response_code(403);
    exit;
}

$db = null;
ob_start(static function (): string { return ''; });
foreach ([__DIR__ . '/apps/main/app/config/connect.php', __DIR__ . '/apps/main/private/config/connect.php'] as $config) {
    if (is_file($config)) {
        require $config;
        break;
    }
}
ob_end_clean();
if (!($db instanceof PDO)) {
    http_response_code(500);
    exit;
}

$spec = $allowed[$table];
try {
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    // The table as this server spells it: a host with case-sensitive names
    // can hold LeaderOS's tables in lowercase. The name comes from the server
    // and must equal an allowed one but for case, so nothing from the
    // request reaches the statement.
    $name = null;
    foreach ($db->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN) as $existing) {
        if (strtolower((string) $existing) === strtolower($spec['name']) && preg_match('/^[A-Za-z0-9_]+$/', (string) $existing) === 1) {
            $name = (string) $existing;
            break;
        }
    }
    if ($name === null) {
        echo json_encode(['missing' => true]);
        exit;
    }
    // Only the allowed columns this table has: an older LeaderOS lacks some,
    // and naming one it never had would fail the whole read.
    $present = [];
    foreach ($db->query('SHOW COLUMNS FROM \`' . $name . '\`')->fetchAll(PDO::FETCH_COLUMN) as $column) {
        $present[strtolower((string) $column)] = (string) $column;
    }
    $picked = [];
    foreach ($spec['columns'] as $column) {
        if (isset($present[strtolower($column)])) {
            $picked[] = $present[strtolower($column)];
        }
    }
    $columns = '\`' . implode('\`, \`', $picked) . '\`';
    if ($spec['key'] !== null) {
        $statement = $db->prepare('SELECT ' . $columns . ' FROM \`' . $name . '\` WHERE \`' . $spec['key'] . '\` > ? ORDER BY \`' . $spec['key'] . '\` LIMIT ' . BLYSIS_PAGE);
        $statement->execute([(int) $offset]);
    } else {
        $statement = $db->prepare('SELECT ' . $columns . ' FROM \`' . $name . '\` ORDER BY \`' . implode('\`, \`', $spec['order']) . '\` LIMIT ' . BLYSIS_PAGE . ' OFFSET ' . (int) $offset);
        $statement->execute();
    }
    $rows = $statement->fetchAll(PDO::FETCH_ASSOC);
} catch (Throwable $error) {
    http_response_code(500);
    exit;
}

$next = null;
if (count($rows) === BLYSIS_PAGE) {
    $next = $spec['key'] !== null ? (string) $rows[count($rows) - 1][$spec['key']] : (string) ((int) $offset + BLYSIS_PAGE);
}
echo json_encode(['rows' => $rows, 'next' => $next], JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
`;
