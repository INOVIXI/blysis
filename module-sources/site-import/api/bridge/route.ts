/**
 * POST /api/v1/admin/site-import/bridge - preview or apply, reading the old
 * database through a temporary file on the old site (`lib/bridge.ts`).
 *
 * Refused before anything is opened unless the request carries the
 * operator's consent and a file name random enough to be the one the consent
 * named. Every answer says whether the file was removed, success or not, so
 * the screen can say where it is when it was not.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/core/sdk/auth";
import { isAdmin, readJsonBody } from "@/core/sdk/server";
import { BRIDGE_NAME, readThroughBridge, type BridgeCleanup } from "../../lib/bridge";
import { STEPS, decisionsSchema, fileLoginSchema, optionsSchema } from "../../lib/connection";
import { unreachable } from "../../lib/errors";
import { listImporters, tablesFor } from "../../lib/importers";
import { findConnectPhp, openFiles } from "../../lib/remote-config";
import { assertConfirmed, runImport } from "../../lib/run";

const bodySchema = z.object({
    source: z.string().min(1).max(64),
    step: z.enum(STEPS),
    decisions: decisionsSchema,
    options: optionsSchema,
    login: fileLoginSchema,
    siteAddress: z.string().trim().min(1).max(512),
    allowHttp: z.boolean().default(false),
    fileName: z.string().regex(BRIDGE_NAME),
    consent: z.literal(true),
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
    if (!parsed.success) {
        const noConsent = parsed.error.issues.some((issue) => issue.path[0] === "consent" || issue.path[0] === "fileName");
        return NextResponse.json(
            { error: "Invalid input", code: noConsent ? "consent_required" : "invalid_request" },
            { status: 400 },
        );
    }
    const { source, step, decisions, options, login, siteAddress, allowHttp, fileName } = parsed.data;

    let found;
    try {
        found = await findConnectPhp(login);
    } catch (err) {
        return unreachable(err, "reading connect.php for the bridge");
    }
    if (!found.found) return NextResponse.json({ error: "No usable connect.php", code: `config_${found.refuse}` }, { status: 404 });

    const importers = await listImporters();
    try {
        assertConfirmed(importers, { step, options, source });
    } catch (err) {
        return unreachable(err, "the bridge");
    }
    let files;
    try {
        files = await openFiles(login);
    } catch (err) {
        return unreachable(err, "signing in to place the bridge");
    }
    let cleanup: BridgeCleanup | null = null;
    try {
        const read = await readThroughBridge({
            files,
            connectPhpPath: found.path,
            siteAddress,
            allowHttp,
            fileName,
            tables: tablesFor(importers, source),
        });
        cleanup = read.cleanup;
        if (!read.reader) {
            const refusal = unreachable(read.error, `the ${step} through the bridge`);
            const refused = await refusal.json();
            return NextResponse.json({ ...refused, bridge: read.cleanup }, { status: refusal.status });
        }
        const outcomes = await runImport(read.reader, { source, step, decisions, options, actorId: session.user.id });
        return NextResponse.json({ importers: outcomes, bridge: read.cleanup }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (err) {
        const refusal = unreachable(err, `the ${step} through the bridge`);
        return NextResponse.json({ ...(await refusal.json()), bridge: cleanup }, { status: refusal.status });
    } finally {
        await files.close().catch(() => {});
    }
}
