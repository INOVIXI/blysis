/**
 * Offers Payower when it has both its keys. Without the webhook secret a
 * payment could be taken and never reported, so one key alone offers nothing.
 * A site in test mode offers it to an administrator only (`mayPay`).
 */
import type { HookHandlerFor } from "@/core/sdk";
import { auth } from "@/core/sdk/auth";
import { getPayowerConfig, mayPay } from "../lib/payower";

const onPaymentProviders: HookHandlerFor<"payment.providers", "filter"> = async (providers) => {
    const config = await getPayowerConfig();
    if (!config) return providers;
    if (config.test && !(await mayPay(config, (await auth())?.user?.id))) return providers;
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
