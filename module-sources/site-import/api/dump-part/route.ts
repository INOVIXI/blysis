/**
 * POST /api/v1/admin/site-import/dump-part - one part of a cut, gzipped dump
 * (`lib/upload-store.ts`).
 *
 * The body is the part's bytes. The upload's id, its key and the part's place
 * travel in headers, and the stated length is checked against what arrived:
 * the proxy in front of every API route cuts a body past ten megabytes short
 * with nothing but a log line, and a part cut short is members missing.
 */
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/core/sdk/auth";
import { isAdmin } from "@/core/sdk/server";
import { DUMP_LENGTH_HEADER, MAX_DUMP_BODY, UPLOAD_HEADERS } from "../../lib/connection";
import { unreachable } from "../../lib/errors";
import { storePart, sweepUploads } from "../../lib/upload-store";

export async function POST(request: NextRequest) {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    // An admin only, whatever the menu permission says: what an import
    // writes is accounts, credits, roles and `admin` itself, from rows the
    // caller chose (`only-an-admin-runs-an-import.test.ts`).
    if (!(await isAdmin(session.user.id))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const declared = Number(request.headers.get(DUMP_LENGTH_HEADER));
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length >= MAX_DUMP_BODY) {
        return NextResponse.json({ error: "The part is too large", code: "dump_too_large" }, { status: 413 });
    }
    if (!Number.isInteger(declared) || declared !== body.length) {
        return NextResponse.json({ error: "The file did not arrive whole", code: "dump_incomplete" }, { status: 400 });
    }

    try {
        await sweepUploads();
        await storePart(
            request.headers.get(UPLOAD_HEADERS.id) ?? "",
            Number(request.headers.get(UPLOAD_HEADERS.part)),
            request.headers.get(UPLOAD_HEADERS.key) ?? "",
            body,
        );
        return NextResponse.json({ stored: true });
    } catch (err) {
        return unreachable(err, "storing a dump part");
    }
}
