/**
 * POST /api/v1/admin/site-import/database - preview or apply, reading the old
 * site's MySQL database directly.
 *
 * The connection arrives with every request and leaves with it
 * (`lib/connection.ts`). A host read from the old site's files is refused
 * until the operator has confirmed it.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/core/sdk/auth";
import { isAdmin, readJsonBody } from "@/core/sdk/server";
import { STEPS, databaseSchema, decisionsSchema, mayDial, optionsSchema } from "../../lib/connection";
import { unreachable } from "../../lib/errors";
import { runImport } from "../../lib/run";
import { withDatabase } from "../../lib/source";

const bodySchema = z.object({
    source: z.string().min(1).max(64),
    step: z.enum(STEPS),
    decisions: decisionsSchema,
    options: optionsSchema,
    connection: databaseSchema,
});

export async function POST(request: NextRequest) {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    // An admin only, whatever the menu permission says: what an import
    // writes is accounts, credits, roles and `admin` itself, from rows the
    // caller chose (`only-an-admin-runs-an-import.test.ts`).
    if (!(await isAdmin(session.user.id))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const body = await readJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Invalid input", code: "invalid_request" }, { status: 400 });
    const { source, step, decisions, options, connection } = parsed.data;

    if (!mayDial(connection)) {
        return NextResponse.json({ error: "Confirm the host first", code: "host_unconfirmed" }, { status: 400 });
    }

    try {
        const importers = await withDatabase(connection, (reader) => runImport(reader, {
            source,
            step,
            decisions,
            options,
            actorId: session.user.id,
        }));
        return NextResponse.json({ importers }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (err) {
        return unreachable(err, `the ${step} against a database`);
    }
}
