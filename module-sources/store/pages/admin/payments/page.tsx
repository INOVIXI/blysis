"use client";

/**
 * Every payment a gateway settled, for an order or for a top-up: who paid,
 * what for, and what the money was made of. The totals above the list are of
 * what the filters match.
 */
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { dateLocaleTag, formatCurrency } from "@/core/sdk";
import { Link } from "@/core/sdk/navigation";
import { Badge, Card, CardContent, ListControls, Pagination, useLocalDateTime, type BadgeTone } from "@/core/sdk/ui";
import { AdminPageHeader, FilterChips } from "@/core/sdk/admin";
import { PAYMENT_STATUSES, type PaymentStatusName } from "../../../lib/payment-ledger";

interface PaymentRow {
    id: string;
    status: PaymentStatusName;
    provider: string;
    providerId: string | null;
    createdAt: string;
    /** The shop's currency, which every figure below is in. */
    currency: string;
    gross: number;
    subtotal: number;
    tax: number;
    fee: number;
    /** Null when nothing says what the processor kept. */
    commission: number | null;
    net: number | null;
    user: { id: string; username: string } | null;
    order: { id: string; orderNumber: string } | null;
    topUp: { id: string; credits: number } | null;
}

interface Totals {
    currency: string;
    count: number;
    gross: number;
    subtotal: number;
    tax: number;
    fee: number;
    commission: number;
    net: number;
    /** Payments whose cut is unknown, left out of `commission` and `net`. */
    uncosted: number;
}

const FILTERS = ["all", ...PAYMENT_STATUSES] as const;
const KINDS = ["", "order", "topup"] as const;
const PERIODS = ["", "today", "week", "month", "thisMonth"] as const;

const TONE: Record<string, BadgeTone> = {
    PENDING: "warning",
    COMPLETED: "success",
    FAILED: "neutral",
    REFUNDED: "danger",
};

function isoDay(date: Date): string {
    return date.toISOString().slice(0, 10);
}

/** The first day of a period that ends today, or null for all time. */
function periodStart(period: string): string | null {
    const now = new Date();
    if (period === "today") return isoDay(now);
    if (period === "week") return isoDay(new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000));
    if (period === "month") return isoDay(new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000));
    if (period === "thisMonth") return `${isoDay(now).slice(0, 8)}01`;
    return null;
}

export default function PaymentsPage() {
    const t = useTranslations("store");
    const dateTag = dateLocaleTag(useLocale());
    const when = useLocalDateTime();
    const [status, setStatus] = useState<string>("all");
    const [kind, setKind] = useState("");
    const [provider, setProvider] = useState("");
    const [period, setPeriod] = useState("");
    const [search, setSearch] = useState("");
    const [rows, setRows] = useState<PaymentRow[]>([]);
    const [totals, setTotals] = useState<Totals[]>([]);
    const [providers, setProviders] = useState<string[]>([]);
    const [page, setPage] = useState(1);
    const [pages, setPages] = useState(1);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        const query = new URLSearchParams({ page: String(page) });
        if (status !== "all") query.set("status", status);
        if (kind) query.set("kind", kind);
        if (provider) query.set("provider", provider);
        if (search.trim()) query.set("q", search.trim());
        const from = periodStart(period);
        if (from) query.set("from", from);
        try {
            const res = await fetch(`/api/v1/store/admin/payments?${query}`);
            if (!res.ok) throw new Error(String(res.status));
            const data = await res.json();
            setRows(data.payments ?? []);
            setTotals(data.totals ?? []);
            setProviders(data.providers ?? []);
            setTotal(data.total ?? 0);
            setPages(Math.max(1, Math.ceil((data.total ?? 0) / (data.limit ?? 25))));
        } catch {
            toast.error(t("pay_loadFailed"));
        } finally {
            setLoading(false);
        }
    }, [page, status, kind, provider, period, search, t]);

    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { load(); }, [load]);

    // Each row says its own currency: a payment is read in the currency it
    // was taken in, which a shop that changed currency no longer charges in.
    const shown = (amount: number, currency: string) => formatCurrency(amount, currency, dateTag);
    const head = "py-3 px-4 font-medium text-muted-foreground text-sm";

    return (
        <>
            <AdminPageHeader title={t("pay_title")} description={t("pay_subtitle")} />
            <FilterChips
                className="mb-4"
                label={t("pay_status")}
                active={status}
                onSelect={(next) => { setStatus(next); setPage(1); }}
                chips={FILTERS.map((id) => ({ id, label: t(`pay_status_${id}`) }))}
            />
            <ListControls
                className="mb-4"
                search={{ value: search, onChange: (term) => { setSearch(term); setPage(1); }, placeholder: t("pay_search") }}
                filters={[
                    {
                        id: "kind",
                        label: t("pay_for"),
                        value: kind,
                        options: KINDS.map((id) => ({ value: id, label: t(`pay_kind_${id || "all"}`) })),
                        onChange: (next) => { setKind(next); setPage(1); },
                    },
                    {
                        id: "provider",
                        label: t("pay_method"),
                        value: provider,
                        options: [
                            { value: "", label: t("pay_everyMethod") },
                            ...providers.map((id) => ({ value: id, label: id })),
                        ],
                        onChange: (next) => { setProvider(next); setPage(1); },
                    },
                    {
                        id: "period",
                        label: t("pay_period"),
                        value: period,
                        options: PERIODS.map((id) => ({ value: id, label: t(`pay_period_${id || "all"}`) })),
                        onChange: (next) => { setPeriod(next); setPage(1); },
                    },
                ]}
            />
            {totals.map((sum) => (
                <Card key={sum.currency} className="mb-4">
                    <CardContent className="p-4">
                        <p className="text-sm text-muted-foreground mb-3">
                            {t(status === "all" || status === "COMPLETED" ? "pay_totalsOfPaid" : "pay_totalsOfFilter", { count: sum.count })}
                        </p>
                        <dl className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
                            {([
                                ["pay_subtotal", sum.subtotal],
                                ["pay_tax", sum.tax],
                                ["pay_fee", sum.fee],
                                ["pay_gross", sum.gross],
                                ["pay_commission", sum.commission],
                                ["pay_net", sum.net],
                            ] as const).map(([key, amount]) => (
                                <div key={key}>
                                    <dt className="text-xs text-muted-foreground">{t(key)}</dt>
                                    <dd className="text-lg font-semibold tabular-nums">{shown(amount, sum.currency)}</dd>
                                </div>
                            ))}
                        </dl>
                        {sum.uncosted > 0 && (
                            <p className="text-xs text-warning mt-3">{t("pay_uncosted", { count: sum.uncosted })}</p>
                        )}
                    </CardContent>
                </Card>
            ))}
            <Card>
                <CardContent className="p-0">
                    {loading ? (
                        <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
                    ) : rows.length === 0 ? (
                        <p className="text-muted-foreground text-center py-8">{t("pay_empty")}</p>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full">
                                <thead>
                                    <tr className="border-b">
                                        <th className={`text-left ${head}`}>{t("pay_date")}</th>
                                        <th className={`text-left ${head}`}>{t("pay_payer")}</th>
                                        <th className={`text-left ${head}`}>{t("pay_for")}</th>
                                        <th className={`text-left ${head}`}>{t("pay_method")}</th>
                                        <th className={`text-right ${head}`}>{t("pay_subtotal")}</th>
                                        <th className={`text-right ${head}`}>{t("pay_tax")}</th>
                                        <th className={`text-right ${head}`}>{t("pay_fee")}</th>
                                        <th className={`text-right ${head}`}>{t("pay_gross")}</th>
                                        <th className={`text-right ${head}`}>{t("pay_commission")}</th>
                                        <th className={`text-right ${head}`}>{t("pay_net")}</th>
                                        <th className={`text-left ${head}`}>{t("pay_status")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((row) => (
                                        <tr key={row.id} className="border-b last:border-0 hover:bg-muted/50">
                                            <td className="py-3 px-4 text-sm text-muted-foreground whitespace-nowrap">{when(row.createdAt)}</td>
                                            <td className="py-3 px-4 text-sm">{row.user?.username ?? t("pay_noAccount")}</td>
                                            <td className="py-3 px-4 text-sm whitespace-nowrap">
                                                {row.order ? (
                                                    <Link href={`/admin/store/orders/${row.order.id}`} className="text-primary hover:underline">
                                                        {t("pay_forOrder", { number: row.order.orderNumber })}
                                                    </Link>
                                                ) : row.topUp ? (
                                                    t("pay_forTopUp", { count: row.topUp.credits })
                                                ) : (
                                                    t("pay_forNothing")
                                                )}
                                            </td>
                                            <td className="py-3 px-4 text-sm">
                                                {row.provider}
                                                {row.providerId && (
                                                    <p className="text-xs text-muted-foreground font-mono break-all">{row.providerId}</p>
                                                )}
                                            </td>
                                            <td className="py-3 px-4 text-sm text-right tabular-nums">{shown(row.subtotal, row.currency)}</td>
                                            <td className="py-3 px-4 text-sm text-right tabular-nums">{shown(row.tax, row.currency)}</td>
                                            <td className="py-3 px-4 text-sm text-right tabular-nums">{shown(row.fee, row.currency)}</td>
                                            <td className="py-3 px-4 text-sm text-right tabular-nums font-medium">{shown(row.gross, row.currency)}</td>
                                            <td className="py-3 px-4 text-sm text-right tabular-nums">
                                                {row.commission === null ? t("pay_unknown") : shown(row.commission, row.currency)}
                                            </td>
                                            <td className="py-3 px-4 text-sm text-right tabular-nums font-medium">
                                                {row.net === null ? t("pay_unknown") : shown(row.net, row.currency)}
                                            </td>
                                            <td className="py-3 px-4">
                                                <Badge tone={TONE[row.status]}>{t(`pay_status_${row.status}`)}</Badge>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    <Pagination page={page} pages={pages} total={total} onPageChange={setPage} />
                </CardContent>
            </Card>
        </>
    );
}
