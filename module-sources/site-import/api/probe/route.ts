/**
 * POST /api/v1/admin/site-import/probe - which host the old site's database
 * answers on, given everything else `connect.php` said.
 *
 * Each host is signed in to and left at once, and every one tried comes back
 * with what happened, so the screen can say which hosts were tried and why
 * each failed. The ones tried are the operator's own words or what they
 * resolve to (`lib/hosts.ts`); the file's host joins them only once the
 * operator has confirmed it.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isPrivateHost } from "@/core/sdk";
import { auth } from "@/core/sdk/auth";
import { isAdmin, readJsonBody, resolveAppUrl } from "@/core/sdk/server";
import { candidateHosts, findDatabase, serverAddress } from "../../lib/hosts";

const bodySchema = z.object({
    credentials: z.object({
        port: z.number().int().min(1).max(65_535).default(3306),
        user: z.string().min(1).max(128),
        password: z.string().max(512),
        database: z.string().trim().min(1).max(64),
    }),
    fileHost: z.string().max(255).optional(),
    fileHostConfirmed: z.boolean().default(false),
    siteAddress: z.string().max(512).optional(),
    filesHost: z.string().max(255).optional(),
    manualHost: z.string().max(255).optional(),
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
    const { credentials, ...sources } = parsed.data;

    const found = await findDatabase(await candidateHosts(sources), credentials);
    return NextResponse.json({
        ...found,
        serverIp: serverAddress(resolveAppUrl(), isPrivateHost),
    }, { headers: { "Cache-Control": "private, no-store" } });
}
