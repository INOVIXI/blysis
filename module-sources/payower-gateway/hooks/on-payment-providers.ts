/**
 * Offers Payower when it has both its keys. Without the webhook secret a
 * payment could be taken and never reported, so one key alone offers nothing.
 */
import type { HookHandlerFor } from "@/core/sdk";
import { isPayowerConfigured } from "../lib/payower";

const onPaymentProviders: HookHandlerFor<"payment.providers", "filter"> = async (providers) => {
    if (!(await isPayowerConfigured())) return providers;
    return [
        ...providers,
        {
            id: "payower",
            label: "Payower",
            description: "Credit and debit cards",
            icon: "CreditCard",
        },
    ];
};

export default onPaymentProviders;
