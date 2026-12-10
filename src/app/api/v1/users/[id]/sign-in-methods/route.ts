import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/core/lib/auth";
import { mayActOn } from "@/core/lib/permissions";
import { hasPassword, signInMethodsOf } from "@/core/lib/sign-in-methods";

type RouteParams = { params: Promise<{ id: string }> };

/** GET - a member's connected sign-in methods, for their screen in the panel. */
export async function GET(_request: NextRequest, { params }: RouteParams) {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await params;
    // Read by whoever may change them, which is the only reason to read them.
    if (!(await mayActOn(session.user.id, id, "admin.users"))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const [methods, password] = await Promise.all([signInMethodsOf(id), hasPassword(id)]);
    return NextResponse.json({ methods, hasPassword: password });
}
