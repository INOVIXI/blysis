/** Offers Paywant when it has credentials and the shop charges in lira, the only currency it takes. */
import type { HookHandlerFor } from "@/core/sdk";
import { isPaywantConfigured } from "../lib/paywant";

const onPaymentProviders: HookHandlerFor<"payment.providers", "filter"> = async (providers, context) => {
    if (context.currency.toUpperCase() !== "TRY") return providers;
    if (!(await isPaywantConfigured())) return providers;
    return [
        ...providers,
        {
            id: "paywant",
            label: "Paywant",
            description: "Card, bank transfer and mobile payment",
            icon: "CreditCard",
        },
    ];
};

export default onPaymentProviders;
