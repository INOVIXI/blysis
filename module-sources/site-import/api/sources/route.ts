/**
 * GET /api/v1/admin/site-import - what can be brought over, and from where.
 *
 * The screen cuts a dump down to the tables named here before it sends it,
 * and those are whatever the installed importers read, so the list is asked
 * for rather than written into the screen.
 */
import { NextResponse } from "next/server";
import { auth } from "@/core/sdk/auth";
import { isAdmin } from "@/core/sdk/server";
import { listImporters, sourcesOf, tablesFor } from "../../lib/importers";

export async function GET() {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    // An admin only, whatever the menu permission says: what an import
    // writes is accounts, credits, roles and `admin` itself, from rows the
    // caller chose (`only-an-admin-runs-an-import.test.ts`).
    if (!(await isAdmin(session.user.id))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const importers = await listImporters();
    return NextResponse.json({
        importers: importers.map((one) => ({ id: one.id, labelKey: one.labelKey })),
        sources: sourcesOf(importers).map((id) => ({ id, tables: tablesFor(importers, id) })),
    }, { headers: { "Cache-Control": "private, no-store" } });
}
