/**
 * Which payment buttons the checkout page should draw.
 *
 * Public: it names the gateways an operator installed and configured, which is
 * the same thing the checkout page shows anyone who reaches it. It carries no
 * keys and no amounts.
 *
 * Each method carries the fee it passes on, in the shop's currency, so the
 * cart can show it before the buyer pays: a surcharge first seen on a
 * processor's page is a chargeback waiting. A method whose fee cannot be put
 * into this currency says so, because the checkout will refuse it.
 *
 * And the tax a sale would carry, from the same `store.tax` filter the
 * checkout asks, so the cart can show a tax added on top and work the fee out
 * on the taxed total. The buyer's country is passed when the cart has one;
 * without it the answer is the shop's default, and `taxCountryKnown` says so.
 *
 * It also answers whether the checkout has to ask for a tax identity. The page
 * needs that before the buyer presses anything: finding out by being refused
 * means filling in the form twice. Answered twice, for a payment a gateway
 * takes and for an order paid from the credit balance, because the second
 * carries no tax and a listener may ask only for the first.
 */
import { NextRequest, NextResponse } from "next/server";
import { applyFiltersAsync } from "@/core/sdk";
import { getClientIP, prisma } from "@/core/sdk/server";
import { listPaymentProviders } from "../../lib/payments";
import { paymentFeeFor, readPaymentFees } from "../../lib/payment-fee-server";
import { resolveCurrency } from "../../lib/currency";
import { headerReader, resolveTax } from "../../lib/tax-server";

const COUNTRY = /^[A-Za-z]{2}$/;

export async function GET(request: NextRequest) {
    const requested = request.nextUrl.searchParams.get("currency");
    // The same setting the checkout route prices an order in - asking the
    // gateways about a different currency would draw buttons for gateways that
    // cannot take the money once the order exists.
    const configured = await prisma.setting.findUnique({ where: { key: "default_currency" } });
    // The requested value comes off the query string, so it is the caller's
    // to choose; resolving it means a chosen one is used only if a gateway
    // could actually be asked about it.
    const currency = resolveCurrency(requested, configured?.value as string);

    const params = request.nextUrl.searchParams;
    const sentCountry = params.get("country") ?? "";
    const country = COUNTRY.test(sentCountry) ? sentCountry.toUpperCase() : null;
    const clientIp = getClientIP(request.headers);

    const [listed, billingRequired, billingRequiredFromBalance, fees, tax] = await Promise.all([
        listPaymentProviders(currency),
        // The total is not known until the cart is priced, and a module that
        // wants an identity above a threshold still gets asked again at
        // checkout, where the real number is. Zero here means "for a sale in
        // this currency, in principle".
        applyFiltersAsync("store.billing.required", false, { currency, total: 0, paidFromBalance: false }),
        applyFiltersAsync("store.billing.required", false, { currency, total: 0, paidFromBalance: true }),
        readPaymentFees(),
        resolveTax({
            channel: "checkout",
            currency,
            billing: country
                ? {
                      kind: params.get("kind") === "company" ? "company" : "individual",
                      country,
                      taxNumber: (params.get("taxNumber") ?? "").slice(0, 40),
                  }
                : null,
            ip: clientIp === "unknown" ? null : clientIp,
            header: headerReader(request.headers),
        }),
    ]);

    const providers = await Promise.all(
        listed.map(async (provider) => {
            const fee = await paymentFeeFor(provider, currency, fees);
            // The smallest payment the method takes, so the page can say so
            // before the buyer presses anything; the checkout refuses it too.
            const minimum = fees[provider.id]?.minimum || null;
            return fee.ok ? { ...provider, fee: fee.fee, minimum } : { ...provider, fee: null, minimum, unavailable: fee.code };
        }),
    );

    return NextResponse.json({
        providers,
        billingRequired,
        billingRequiredFromBalance,
        // The rate and how to name it, not the evidence: the evidence is the
        // order's, and this answers anybody who asks.
        tax: { rate: tax.rate, included: tax.included, label: tax.label, country: tax.country },
        taxCountryKnown: tax.country !== null,
    });
}
