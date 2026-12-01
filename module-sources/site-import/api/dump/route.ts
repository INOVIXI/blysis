/**
 * POST /api/v1/admin/site-import/dump - preview or apply, from a dump of the
 * old site's database, for when that database cannot be reached from here.
 * On a shared host it almost never can: it answers on the old server's own
 * loopback and nowhere else.
 *
 * The dump itself arrived beforehand, cut down in the browser to the tables
 * the importers read, gzipped and sent in sealed parts (`dump-part`). This
 * names the upload and carries its key; the parts are opened, joined and
 * split again here with the same scanner, keeping only what it would have
 * kept from the whole file. An apply removes the upload once it has run.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/core/sdk/auth";
import { isAdmin, readJsonBody } from "@/core/sdk/server";
import { MAX_DUMP_PARTS, STEPS, decisionsSchema, optionsSchema } from "../../lib/connection";
import { unreachable } from "../../lib/errors";
import { listImporters, tablesFor } from "../../lib/importers";
import { runImport } from "../../lib/run";
import { dumpReader } from "../../lib/source";
import { dropUpload, readUpload } from "../../lib/upload-store";

const bodySchema = z.object({
    source: z.string().min(1).max(64),
    step: z.enum(STEPS),
    decisions: decisionsSchema,
    options: optionsSchema,
    upload: z.object({
        id: z.string().regex(/^[0-9a-f]{32}$/),
        key: z.string().regex(/^[0-9a-f]{64}$/),
        parts: z.number().int().min(1).max(MAX_DUMP_PARTS),
    }),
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
    const { source, step, decisions, options, upload } = parsed.data;

    try {
        const importers = await listImporters();
        const reader = dumpReader(await readUpload(upload.id, upload.key, upload.parts), tablesFor(importers, source));
        const outcomes = await runImport(reader, { source, step, decisions, options, actorId: session.user.id });
        if (step === "apply") await dropUpload(upload.id);
        return NextResponse.json({ importers: outcomes }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (err) {
        return unreachable(err, `the ${step} from a dump`);
    }
}
