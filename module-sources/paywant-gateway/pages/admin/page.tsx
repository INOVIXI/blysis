"use client";

import { useTranslations } from "next-intl";
import { SettingsForm } from "@/core/sdk/admin";

export default function PaywantSettingsPage() {
    const t = useTranslations("paywantGateway");
    return (
        <SettingsForm
            title={t("adm_title")}
            subtitle={t("adm_subtitle")}
            fields={[
                { key: "paywant_api_key", label: t("adm_apiKey"), type: "password", placeholder: "", description: t("adm_apiKeyDesc") },
                { key: "paywant_api_secret", label: t("adm_apiSecret"), type: "password", placeholder: "", description: t("adm_apiSecretDesc") },
                { key: "paywant_payment_channels", label: t("adm_channels"), placeholder: "0", description: t("adm_channelsDesc") },
                { key: "paywant_commission_type", label: t("adm_commission"), placeholder: "1", description: t("adm_commissionDesc") },
            ]}
        />
    );
}
