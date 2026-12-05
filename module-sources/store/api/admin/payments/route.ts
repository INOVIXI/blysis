/**
 * GET /api/v1/store/admin/payments - every payment a gateway settled, newest first (admin).
 *
 * Query: ?page=1&status=&kind=order|topup&provider=&q=&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * An order says what was bought and a top-up how many credits were given;
 * this list says what money came in, whichever of the two it was for, and
 * what was left of it: the tax in it, the fee the buyer covered and the
 * processor's cut. An order paid from the balance is not here, because its
 * money arrived with the top-up that filled the balance.
 *
 * The totals are of the payments the filter matches that were paid and kept,
 * unless the filter asks for another status. A sum of refunded and kept
 * payments together is a figure nobody can use.
 */
import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { hasPermission, pageParams, prisma } from "@/core/sdk/server";
import { auth } from "@/core/sdk/auth";
import { PAYMENT_STATUSES, netOf, subtotalOf, type PaymentStatusName } from "../../../lib/payment-ledger";

/** Midnight UTC of a `YYYY-MM-DD`, or null for anything else. */
function day(value: string | null): Date | null {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) ? null : date;
}

function number(value: unknown): number {
    return Number(value ?? 0);
}

export async function GET(request: NextRequest) {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!(await hasPermission(session.user.id, "store.manage"))) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const params = request.nextUrl.searchParams;
    const { page, limit, skip, take } = pageParams(params, { defaultLimit: 25 });
    const asked = (params.get("status") ?? "").trim().toUpperCase();
    // The column is an enum, so a word that is not one of its members would
    // be an error from the database; anything else is no filter.
    const status = (PAYMENT_STATUSES as readonly string[]).includes(asked) ? (asked as PaymentStatusName) : null;
    const kind = (params.get("kind") ?? "").trim();
    const provider = (params.get("provider") ?? "").trim().slice(0, 64);
    const term = (params.get("q") ?? "").trim().slice(0, 64);
    const from = day(params.get("from"));
    const to = day(params.get("to"));
    // `to` names a day, and the day is in the window to its last moment.
    const until = to ? new Date(to.getTime() + 24 * 60 * 60 * 1000) : null;

    const named = { username: { contains: term, mode: "insensitive" as const } };
    const matching: Prisma.PaymentWhereInput = {
        ...(kind === "order" ? { orderId: { not: null } } : kind === "topup" ? { topUpId: { not: null } } : {}),
        ...(provider ? { provider } : {}),
        ...(from || until ? { createdAt: { ...(from ? { gte: from } : {}), ...(until ? { lt: until } : {}) } } : {}),
        ...(term
            ? {
                OR: [
                    { order: { user: named } },
                    { topUp: { user: named } },
                    { order: { orderNumber: { contains: term, mode: "insensitive" } } },
                    { providerId: { contains: term, mode: "insensitive" } },
                ],
            }
            : {}),
    };
    const where: Prisma.PaymentWhereInput = { ...matching, ...(status ? { status } : {}) };
    const summed: Prisma.PaymentWhereInput = { ...matching, status: status ?? "COMPLETED" };

    const [rows, total, providers, sums, uncosted] = await Promise.all([
        prisma.payment.findMany({
            where,
            orderBy: { createdAt: "desc" },
            skip,
            take,
            select: {
                id: true,
                amount: true,
                currency: true,
                status: true,
                provider: true,
                providerId: true,
                gross: true,
                tax: true,
                fee: true,
                commission: true,
                shopCurrency: true,
                createdAt: true,
                order: { select: { id: true, orderNumber: true, user: { select: { id: true, username: true } } } },
                topUp: { select: { id: true, credits: true, bonusCredits: true, user: { select: { id: true, username: true } } } },
            },
        }),
        prisma.payment.count({ where }),
        // The gateways this site has taken a payment through, for the filter.
        prisma.payment.groupBy({ by: ["provider"], orderBy: { provider: "asc" } }),
        prisma.payment.groupBy({
            by: ["shopCurrency"],
            where: summed,
            orderBy: { shopCurrency: "asc" },
            _count: { _all: true },
            _sum: { gross: true, tax: true, fee: true, commission: true },
        }),
        // A payment whose cut is unknown is left out of the cut and the net,
        // and the screen has to say how many those are.
        prisma.payment.groupBy({
            by: ["shopCurrency"],
            where: { ...summed, commission: null },
            orderBy: { shopCurrency: "asc" },
            _count: { _all: true },
            _sum: { gross: true },
        }),
    ]);

    const unknown = new Map(uncosted.map((row) => [row.shopCurrency, row]));

    return NextResponse.json({
        payments: rows.map((row) => {
            // A row from before the ledger whose order is gone has only what
            // the gateway collected.
            const gross = row.gross === null ? number(row.amount) : number(row.gross);
            const figures = {
                gross,
                tax: number(row.tax),
                fee: number(row.fee),
                commission: row.commission === null ? null : number(row.commission),
            };
            return {
                id: row.id,
                status: row.status,
                provider: row.provider,
                providerId: row.providerId,
                createdAt: row.createdAt,
                currency: (row.shopCurrency ?? row.currency).toUpperCase(),
                ...figures,
                subtotal: subtotalOf(figures),
                net: netOf(figures),
                collected: { amount: number(row.amount), currency: row.currency.toUpperCase() },
                user: row.order?.user ?? row.topUp?.user ?? null,
                order: row.order ? { id: row.order.id, orderNumber: row.order.orderNumber } : null,
                topUp: row.topUp ? { id: row.topUp.id, credits: row.topUp.credits + row.topUp.bonusCredits } : null,
            };
        }),
        totals: sums
            .filter((row) => row.shopCurrency !== null)
            .map((row) => {
                const gross = number(row._sum.gross);
                const commission = number(row._sum.commission);
                const missing = unknown.get(row.shopCurrency);
                return {
                    currency: row.shopCurrency as string,
                    count: row._count._all,
                    gross,
                    tax: number(row._sum.tax),
                    fee: number(row._sum.fee),
                    subtotal: subtotalOf({ gross, tax: number(row._sum.tax), fee: number(row._sum.fee) }),
                    commission,
                    // Of the payments whose cut is known only: taking nothing
                    // off the others would call their whole amount kept.
                    net: Math.round((gross - number(missing?._sum.gross) - commission) * 100) / 100,
                    uncosted: missing?._count._all ?? 0,
                };
            }),
        providers: providers.map((row) => row.provider),
        page,
        limit,
        total,
    });
}
