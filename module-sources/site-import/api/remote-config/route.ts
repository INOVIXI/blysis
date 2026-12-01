/**
 * POST /api/v1/admin/site-import/remote-config - the old site's database
 * details, read off its own `connect.php` over FTP or SFTP.
 *
 * The answer includes the database password. It has to: the screen fills
 * the database form with it, and the operator holding the FTP login can read
 * the same file themselves. It is not kept here and not logged. What this
 * never does is use the details: `lib/remote-config.ts` says why a host out
 * of that file is shown and not dialled.
 */
import { NextRequest, NextResponse } from "next/server";
import { isPrivateHost } from "@/core/sdk";
import { auth } from "@/core/sdk/auth";
import { isAdmin, readJsonBody } from "@/core/sdk/server";
import { fileLoginSchema } from "../../lib/connection";
import { unreachable } from "../../lib/errors";
import { findConnectPhp } from "../../lib/remote-config";

export async function POST(request: NextRequest) {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    // An admin only, whatever the menu permission says: what an import
    // writes is accounts, credits, roles and `admin` itself, from rows the
    // caller chose (`only-an-admin-runs-an-import.test.ts`).
    if (!(await isAdmin(session.user.id))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const body = await readJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = fileLoginSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Invalid input", code: "invalid_login" }, { status: 400 });

    let found;
    try {
        found = await findConnectPhp(parsed.data);
    } catch (err) {
        return unreachable(err, "reading connect.php");
    }
    if (!found.found) {
        return NextResponse.json({ error: "No usable connect.php", code: `config_${found.refuse}`, path: found.path ?? null }, { status: 404 });
    }

    return NextResponse.json({
        path: found.path,
        details: found.details,
        // A host only the old server can reach - which is what the installer
        // writes by default - would reach this server from here. The screen
        // says so beside the confirmation it asks for.
        hostIsLocal: isPrivateHost(found.details.host),
    }, { headers: { "Cache-Control": "private, no-store" } });
}
