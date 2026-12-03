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
    if (config.test) {
        // A hook can run with no request behind it, and `auth()` throws there:
        // then there is nobody to offer a test payment to.
        let viewer: string | null = null;
        try {
            viewer = (await auth())?.user?.id ?? null;
        } catch {
            viewer = null;
        }
        if (!(await mayPay(config, viewer))) return providers;
    }
    return [
        ...providers,
        {
            id: "payower",
            label: config.label,
            description: config.description,
            icon: "CreditCard",
        },
    ];
};

export default onPaymentProviders;
