"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { CheckboxField, Input, Label } from "@/core/sdk/ui";

/**
 * The last way in, offered once every connection has failed: a temporary
 * file on the old site that reads the database from there (`lib/bridge.ts`).
 *
 * Nothing about it is on by default. The operator reads what it is, sees the
 * exact file name and the folder it goes in, and ticks consent naming that
 * file. Plain HTTP is a second tick with its own warning. The name is drawn
 * here, so the consent can name it, from 24 random bytes.
 */
export interface BridgeSettings {
    fileName: string;
    siteAddress: string;
    allowHttp: boolean;
    consent: boolean;
}

export function newBridgeSettings(siteAddress: string): BridgeSettings {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const name = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return { fileName: `${name}.php`, siteAddress, allowHttp: false, consent: false };
}

interface BridgePanelProps {
    value: BridgeSettings;
    onChange: (next: BridgeSettings) => void;
    /** Where the file will go, as the FTP walk found the install. */
    folder: string;
}

export function BridgePanel({ value, onChange, folder }: BridgePanelProps) {
    const t = useTranslations("siteImport");
    const set = (patch: Partial<BridgeSettings>) => onChange({ ...value, ...patch });

    return (
        <details className="rounded-md border border-border p-4">
            <summary className="cursor-pointer text-sm font-medium text-foreground">{t("bridge_title")}</summary>
            <div className="mt-4 space-y-4">
                <p className="text-sm text-muted-foreground">{t("bridge_hint")}</p>
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-bridge-site">{t("files_siteAddress")}</Label>
                    <Input
                        id="site-import-bridge-site"
                        autoComplete="off"
                        placeholder="example.com"
                        value={value.siteAddress}
                        onChange={(e) => set({ siteAddress: e.target.value, consent: false })}
                    />
                </div>
                <CheckboxField
                    checked={value.allowHttp}
                    onChange={(e) => set({ allowHttp: e.target.checked })}
                    label={t("bridge_allowHttp")}
                    description={t("bridge_allowHttpWarning")}
                />
                <div className="rounded-md border border-warning/40 bg-warning/10 p-3">
                    <p className="mb-2 flex items-start gap-2 text-sm text-foreground">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                        <span>{t("bridge_what")}</span>
                    </p>
                    <CheckboxField
                        checked={value.consent}
                        disabled={!value.siteAddress.trim()}
                        onChange={(e) => set({ consent: e.target.checked })}
                        label={t("bridge_consent", { file: value.fileName, folder })}
                    />
                </div>
            </div>
        </details>
    );
}
