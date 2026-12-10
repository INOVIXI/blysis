import { NextRequest, NextResponse } from "next/server";
import { wouldStrandTheSite } from "@/core/lib/last-administrator";
import { ensureHooks } from "@/core/lib/hooks-bootstrap";
import { auth } from "@/core/lib/auth";
import { prisma } from "@/core/lib/db";
import { hasPermission, isAdmin, mayActOn, mayAssignRole } from "@/core/lib/permissions";
import { grantRole, revokeRole } from "@/core/lib/roles";
import { logActivity } from "@/core/lib/activity-log";
import { readJsonBody } from "@/core/lib/api-body";
import { usernameTaken } from "@/core/lib/username-taken";
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH } from "@/core/lib/constants";
import { USERNAME_SHAPE, checkUsername } from "@/core/lib/registration-rules";
import { getUsernameRule } from "@/core/lib/security-settings";
import { z } from "zod";

/**
 * What an admin may change about another account. `username` and `email` used
 * to reach the user row untyped, so either could be written as an object (a
 * 500 from Prisma) or as a string with no ceiling at all.
 */
const adminUpdateUserSchema = z.object({
    roleId: z.string().max(64).optional(),
    username: z.string().min(USERNAME_MIN_LENGTH).max(USERNAME_MAX_LENGTH).regex(USERNAME_SHAPE).optional(),
    email: z.string().email().max(254).optional(),
    isBanned: z.boolean().optional(),
    banReason: z.string().max(500).optional().nullable(),
});

type RouteParams = { params: Promise<{ id: string }> };

/**
 * GET /api/v1/users/[id] - one member, for whoever may open the member list.
 *
 * `can` says what else the reader may do with this account, so the screen
 * offers only that. Changing it is a question of rank as much as of
 * permission: see `mayActOn`.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    await ensureHooks();
    const session = await auth();
    if (!session?.user?.id) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await hasPermission(session.user.id, "admin.users"))) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    try {
        const { id } = await params;

        const user = await prisma.user.findUnique({
            where: { id },
            select: {
                id: true, email: true, username: true, avatar: true,
                locale: true, currency: true, createdAt: true, updatedAt: true,
                isBanned: true, banReason: true, bannedAt: true,
                emailVerified: true, twoFactorEnabled: true,
                role: { select: { id: true, name: true, displayName: true, color: true, priority: true } },
            },
        });

        if (!user) {
            return NextResponse.json({ error: "User not found" }, { status: 404 });
        }

        // Taking a copy of everything a member has, deleting them and signing
        // in as them stay with administrators: each is the whole account at
        // once, and none of them is member support.
        const [edit, administer] = await Promise.all([
            mayActOn(session.user.id, id, "admin.users"),
            isAdmin(session.user.id),
        ]);
        return NextResponse.json({ user, can: { edit, export: administer, delete: administer, impersonate: administer } });
    } catch {
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

/**
 * PATCH /api/v1/users/[id] - change a member's account under `admin.users`.
 *
 * Only an account ranked below the caller's, and only to a role ranked below
 * it: `mayActOn` and `mayAssignRole` say why. An administrator is held to
 * neither.
 *
 * `roleId` is the role the member wears, as the panel shows it, and changing
 * it changes what they hold. It used to write the column alone, which is a
 * cache of the top of the roles held: the badge changed, the permissions did
 * not, and the next grant from anywhere put the old badge back. The role
 * chosen is granted and the one it replaces is taken away, unless that was
 * the default role every member stands on.
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
    await ensureHooks();
    const session = await auth();
    if (!session?.user?.id) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    try {
        const { id } = await params;
        if (!(await mayActOn(session.user.id, id, "admin.users"))) {
            return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
        const body = await readJsonBody(request);
        if (body instanceof NextResponse) return body;

        const parsed = adminUpdateUserSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
                { status: 400 },
            );
        }
        const fields = parsed.data;

        const existing = await prisma.user.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: "User not found" }, { status: 404 });
        }

        // Ban and demotion are the two ways an account stops being able to
        // administer the site, and on a single-admin install either one of
        // them locks the installation out of its own panel with no way back
        // through any screen this product ships.
        const losesAuthority =
            fields.isBanned === true ||
            (fields.roleId !== undefined && fields.roleId !== existing.roleId);
        if (losesAuthority && (await wouldStrandTheSite(id))) {
            return NextResponse.json(
                {
                    error: "This is the only administrator who can still sign in. Make somebody else an administrator first.",
                    code: "last_administrator",
                },
                { status: 400 },
            );
        }

        const data: Record<string, unknown> = {};

        const changesRole = fields.roleId !== undefined && fields.roleId !== (existing.roleId ?? "");
        if (changesRole && fields.roleId) {
            const role = await prisma.role.findUnique({
                where: { id: fields.roleId },
                select: { name: true, priority: true },
            });
            if (!role) {
                return NextResponse.json({ error: "Role not found" }, { status: 400 });
            }
            if (!(await mayAssignRole(session.user.id, role))) {
                return NextResponse.json({ error: "Forbidden", code: "role_above_your_own" }, { status: 403 });
            }
        }

        if (fields.username) {
            // An admin is not held to the narrower rule a member picks from,
            // but a prefix is only a name's first character where the site
            // turned one on.
            const naming = await getUsernameRule();
            if (fields.username !== existing.username && !checkUsername(fields.username, "default", USERNAME_MIN_LENGTH, naming.prefix).ok) {
                return NextResponse.json({ error: "That username is not allowed here", code: "username_not_allowed" }, { status: 400 });
            }
            if (await usernameTaken(fields.username, id)) {
                return NextResponse.json({ error: "Username already taken", code: "username_taken" }, { status: 409 });
            }
            data.username = fields.username;
        }
        if (fields.email) data.email = fields.email;

        // Ban/unban
        if (fields.isBanned !== undefined) {
            data.isBanned = fields.isBanned;
            data.banReason = fields.isBanned ? (fields.banReason || null) : null;
            data.bannedAt = fields.isBanned ? new Date() : null;
        }

        if (changesRole) {
            if (fields.roleId) await grantRole(id, fields.roleId, { source: "manual" });
            const replaced = existing.roleId
                ? await prisma.role.findUnique({ where: { id: existing.roleId }, select: { isDefault: true } })
                : null;
            if (existing.roleId && replaced && !replaced.isDefault) await revokeRole(id, existing.roleId);
        }

        const user = await prisma.user.update({
            where: { id },
            data,
            select: {
                id: true, email: true, username: true, avatar: true,
                locale: true, currency: true, createdAt: true, updatedAt: true,
                isBanned: true, banReason: true, bannedAt: true,
                emailVerified: true, twoFactorEnabled: true,
                role: { select: { id: true, name: true, displayName: true, color: true, priority: true } },
            },
        });

        // Audit log
        if (changesRole) {
            logActivity({
                userId: session.user.id,
                action: "user.role.change",
                entity: "user",
                entityId: id,
                metadata: {
                    targetUsername: user.username,
                    from: existing.roleId,
                    to: fields.roleId,
                },
            }).catch(() => {});
        }
        if (fields.isBanned !== undefined) {
            logActivity({
                userId: session.user.id,
                action: fields.isBanned ? "user.ban" : "user.unban",
                entity: "user",
                entityId: id,
                metadata: {
                    targetUsername: user.username,
                    reason: fields.isBanned ? (fields.banReason || null) : null,
                },
            }).catch(() => {});
        }

        // Modules that mirror an account elsewhere (a game server whitelist,
        // a Discord role) need to hear about an admin editing it. Both are
        // fire-and-forget: a listener must not be able to fail a write that
        // has already happened.
        import("@/core/lib/hooks")
            .then(async ({ doActionAsync, HookNames }) => {
                await doActionAsync(HookNames.USER_UPDATED, { userId: id, changes: { ...data } });
                if (fields.isBanned !== undefined) {
                    await doActionAsync(HookNames.USER_BANNED, {
                        userId: id,
                        banned: fields.isBanned,
                        reason: fields.isBanned ? (fields.banReason || null) : null,
                    });
                }
            })
            .catch(() => {});

        return NextResponse.json({ user });
    } catch {
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}
