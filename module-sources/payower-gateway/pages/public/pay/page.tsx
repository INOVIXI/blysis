"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2, Lock } from "lucide-react";
import { Button, Card, CardContent, LoadFailed, NativeSelect } from "@/core/sdk/ui";
import { Footer, Navbar } from "@/core/sdk/layout";

interface Payment {
    status: string;
    amount: number;
    currency: string;
    test: boolean;
    sandbox: boolean;
    clientSecret: string | null;
    publishableKey: string | null;
    stripeAccountId: string | null;
    badge: boolean;
    successUrl: string;
    cancelUrl: string;
}

/** As much of Stripe.js as this page calls. */
interface StripeElements {
    create(type: "payment"): { mount(node: HTMLElement): void; unmount(): void };
}
interface StripeClient {
    elements(options: { clientSecret: string; locale?: string; appearance?: { theme: "stripe" | "night" } }): StripeElements;
    confirmPayment(options: { elements: StripeElements; confirmParams: { return_url: string } }): Promise<unknown>;
}
type StripeFactory = (key: string, options: { stripeAccount: string }) => StripeClient;

const STRIPE_JS = "https://js.stripe.com/v3/";
const TEST_CARDS = ["success", "declined", "insufficient"] as const;

/** Stripe allows its script from its own address only, so it is not bundled. */
function loadStripe(): Promise<StripeFactory> {
    const ready = () => (window as unknown as { Stripe?: StripeFactory }).Stripe;
    return new Promise((resolve, reject) => {
        const loaded = ready();
        if (loaded) return resolve(loaded);
        const script = document.createElement("script");
        script.src = STRIPE_JS;
        script.async = true;
        script.onload = () => {
            const stripe = ready();
            if (stripe) resolve(stripe);
            else reject(new Error("Stripe.js did not load"));
        };
        script.onerror = () => reject(new Error("Stripe.js did not load"));
        document.head.appendChild(script);
    });
}

/**
 * Where a buyer pays with Payower.
 *
 * The checkout sends the buyer here with the payment's id. With a live key the
 * card goes into Stripe's own form, which posts it to Stripe and never to this
 * site; the order is marked paid by Payower's webhook, not by this page, so
 * leaving after a successful payment loses nothing.
 *
 * A site in test mode says so above the form. With a sandbox key there is no
 * form at all: the buyer picks one of Stripe's test cards by name and the
 * server tries it.
 */
export default function PayowerPayPage() {
    const t = useTranslations("payowerGateway");
    const locale = useLocale();
    const [id, setId] = useState<string | null>(null);
    const [payment, setPayment] = useState<Payment | null>(null);
    const [state, setState] = useState<"loading" | "ready" | "failed" | "missing">("loading");
    const [reloadKey, setReloadKey] = useState(0);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [card, setCard] = useState<(typeof TEST_CARDS)[number]>("success");
    const [formReady, setFormReady] = useState(false);
    const formNode = useRef<HTMLDivElement>(null);
    const stripe = useRef<{ client: StripeClient; elements: StripeElements } | null>(null);

    useEffect(() => {
        const wanted = new URLSearchParams(window.location.search).get("p");
        if (!wanted) { setState("missing"); return; }
        setId(wanted);
        let cancelled = false;
        fetch(`/api/v1/payower/payment/${encodeURIComponent(wanted)}`)
            .then(async (r) => {
                if (r.status === 404) return null;
                if (!r.ok) throw new Error("load failed");
                return ((await r.json()) as { payment: Payment }).payment;
            })
            .then((found) => {
                if (cancelled) return;
                if (!found) { setState("missing"); return; }
                // Paid already: a reload or the back button, not a second charge.
                if (found.status === "SETTLED") { window.location.replace(found.successUrl); return; }
                setPayment(found);
                setState("ready");
            })
            .catch(() => { if (!cancelled) setState("failed"); });
        return () => { cancelled = true; };
    }, [reloadKey]);

    useEffect(() => {
        if (!payment || payment.sandbox) return;
        const { clientSecret, publishableKey, stripeAccountId } = payment;
        if (!clientSecret || !publishableKey || !stripeAccountId) { setState("failed"); return; }
        let cancelled = false;
        let mounted: ReturnType<StripeElements["create"]> | null = null;
        loadStripe()
            .then((factory) => {
                if (cancelled || !formNode.current) return;
                const client = factory(publishableKey, { stripeAccount: stripeAccountId });
                const dark = document.documentElement.getAttribute("data-mode") === "dark";
                const elements = client.elements({ clientSecret, locale, appearance: { theme: dark ? "night" : "stripe" } });
                mounted = elements.create("payment");
                mounted.mount(formNode.current);
                stripe.current = { client, elements };
                setFormReady(true);
            })
            .catch(() => { if (!cancelled) setState("failed"); });
        return () => {
            cancelled = true;
            mounted?.unmount();
            stripe.current = null;
        };
    }, [payment, locale]);

    const payByCard = async () => {
        if (!payment || !stripe.current) return;
        setBusy(true);
        setError(null);
        try {
            // Stripe leaves the page for `return_url` when the card goes
            // through, so this only comes back with a refusal. Stripe's own
            // form shows what was wrong with the card, in the buyer's language.
            await stripe.current.client.confirmPayment({
                elements: stripe.current.elements,
                confirmParams: { return_url: payment.successUrl },
            });
            setError(t("pay_refused"));
        } catch {
            setError(t("pay_refused"));
        } finally {
            setBusy(false);
        }
    };

    const payInSandbox = async () => {
        if (!payment || !id) return;
        setBusy(true);
        setError(null);
        try {
            const response = await fetch(`/api/v1/payower/payment/${encodeURIComponent(id)}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ card }),
            });
            const answer = (await response.json().catch(() => ({}))) as { paid?: boolean };
            if (response.ok && answer.paid) { window.location.assign(payment.successUrl); return; }
            setError(t("pay_refused"));
        } catch {
            setError(t("pay_refused"));
        } finally {
            setBusy(false);
        }
    };

    const price = payment
        ? new Intl.NumberFormat(locale, { style: "currency", currency: payment.currency }).format(payment.amount)
        : "";

    return (
        <div className="min-h-screen flex flex-col bg-muted">
            <Navbar />
            <main className="container mx-auto px-4 py-12 flex-1 flex items-start justify-center">
                <Card className="max-w-md w-full">
                    <CardContent className="p-6 space-y-5">
                        {state === "loading" && (
                            <div className="flex justify-center py-10"><Loader2 className="w-8 h-8 animate-spin text-muted-foreground" /></div>
                        )}
                        {state === "failed" && (
                            <LoadFailed onRetry={() => { setState("loading"); setPayment(null); setReloadKey((k) => k + 1); }} />
                        )}
                        {state === "missing" && (
                            <p className="py-10 text-center text-muted-foreground">{t("pay_missing")}</p>
                        )}
                        {state === "ready" && payment && (
                            <>
                                <div className="flex items-baseline justify-between gap-4">
                                    <h1 className="text-xl font-bold text-foreground">{t("pay_title")}</h1>
                                    <span className="text-xl font-semibold text-foreground tabular-nums">{price}</span>
                                </div>

                                {payment.test && (
                                    <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">{t("pay_sandboxNote")}</p>
                                )}

                                {payment.sandbox ? (
                                    <div className="space-y-3">
                                        <label className="block space-y-1.5 text-sm font-medium text-foreground">
                                            <span>{t("pay_sandboxCard")}</span>
                                            <NativeSelect value={card} onChange={(e) => setCard(e.target.value as (typeof TEST_CARDS)[number])} disabled={busy}>
                                                <option value="success">{t("pay_sandboxSuccess")}</option>
                                                <option value="declined">{t("pay_sandboxDeclined")}</option>
                                                <option value="insufficient">{t("pay_sandboxInsufficient")}</option>
                                            </NativeSelect>
                                        </label>
                                    </div>
                                ) : (
                                    <div ref={formNode} className="min-h-24" />
                                )}

                                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

                                <Button
                                    className="w-full"
                                    onClick={payment.sandbox ? payInSandbox : payByCard}
                                    disabled={busy || (!payment.sandbox && !formReady)}
                                >
                                    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                                    {t("pay_button", { amount: price })}
                                </Button>

                                <div className="flex items-center justify-between gap-4 text-sm">
                                    <a href={payment.cancelUrl} className="text-muted-foreground hover:underline">{t("pay_cancel")}</a>
                                    {payment.badge && <span className="text-xs text-muted-foreground">{t("pay_badge")}</span>}
                                </div>
                            </>
                        )}
                    </CardContent>
                </Card>
            </main>
            <Footer />
        </div>
    );
}
