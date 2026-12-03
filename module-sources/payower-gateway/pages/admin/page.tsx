"use client";

import { useTranslations } from "next-intl";
import { SettingsForm } from "@/core/sdk/admin";

export default function PayowerSettingsPage() {
    const t = useTranslations("payowerGateway");
    return (
        <SettingsForm
            title={t("adm_title")}
            subtitle={t("adm_subtitle")}
            fields={[
                { key: "payower_secret_key", label: t("adm_secretKey"), type: "password", placeholder: "pw_sk_live_...", description: t("adm_secretKeyDesc") },
                { key: "payower_webhook_secret", label: t("adm_webhookSecret"), type: "password", placeholder: "", description: t("adm_webhookSecretDesc") },
                {
                    key: "payower_mode",
                    label: t("adm_mode"),
                    type: "select",
                    options: [
                        { value: "live", label: t("adm_modeLive") },
                        { value: "test", label: t("adm_modeTest") },
                    ],
                    description: t("adm_modeDesc"),
                },
                { key: "payower_label", label: t("adm_label"), placeholder: "Payower", description: t("adm_labelDesc") },
                { key: "payower_description", label: t("adm_description"), placeholder: "", description: t("adm_descriptionDesc") },
                { key: "payower_statement_suffix", label: t("adm_statementSuffix"), placeholder: "", description: t("adm_statementSuffixDesc") },
            ]}
        />
    );
}
