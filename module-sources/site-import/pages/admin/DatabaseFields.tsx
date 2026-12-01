"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { CheckboxField, Input, Label } from "@/core/sdk/ui";

/**
 * The old site's database, as the operator typed it or as its files said.
 *
 * Details read from `connect.php` arrive here marked as such, and the host is
 * then a question rather than an answer: it is shown with what it means, and
 * nothing is sent until the operator ticks that they mean it. Typing over the
 * host makes it theirs, which is also an answer.
 */
export interface DatabaseForm {
    host: string;
    port: string;
    user: string;
    password: string;
    database: string;
    hostFrom: "typed" | "file";
    hostConfirmed: boolean;
    /** Where the details were read from, when they were. */
    readFrom: string | null;
    /** True when the file's host only the old server itself can reach. */
    hostIsLocal: boolean;
}

export const EMPTY_DATABASE: DatabaseForm = {
    host: "",
    port: "3306",
    user: "",
    password: "",
    database: "",
    hostFrom: "typed",
    hostConfirmed: false,
    readFrom: null,
    hostIsLocal: false,
};

interface DatabaseFieldsProps {
    value: DatabaseForm;
    onChange: (next: DatabaseForm) => void;
}

export function DatabaseFields({ value, onChange }: DatabaseFieldsProps) {
    const t = useTranslations("siteImport");
    const set = (patch: Partial<DatabaseForm>) => onChange({ ...value, ...patch });

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-db-host">{t("db_host")}</Label>
                    <Input
                        id="site-import-db-host"
                        value={value.host}
                        autoComplete="off"
                        onChange={(e) => set({ host: e.target.value, hostFrom: "typed", hostConfirmed: false })}
                    />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-db-port">{t("db_port")}</Label>
                    <Input id="site-import-db-port" inputMode="numeric" value={value.port} onChange={(e) => set({ port: e.target.value })} />
                </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-db-user">{t("db_user")}</Label>
                    <Input id="site-import-db-user" autoComplete="off" value={value.user} onChange={(e) => set({ user: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-db-password">{t("db_password")}</Label>
                    <Input
                        id="site-import-db-password"
                        type="password"
                        autoComplete="new-password"
                        value={value.password}
                        onChange={(e) => set({ password: e.target.value })}
                    />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-db-name">{t("db_name")}</Label>
                    <Input id="site-import-db-name" autoComplete="off" value={value.database} onChange={(e) => set({ database: e.target.value })} />
                </div>
            </div>
            <p className="text-xs text-muted-foreground">{t("db_notStored")}</p>

            {value.hostFrom === "file" && (
                <div className="space-y-3 rounded-md border border-warning/40 bg-warning/10 p-3">
                    <p className="flex items-start gap-2 text-sm text-foreground">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                        <span>
                            {t("db_fromFile", { path: value.readFrom ?? "connect.php", host: value.host })}
                            {value.hostIsLocal && <> {t("db_fromFileLocal")}</>}
                        </span>
                    </p>
                    <CheckboxField
                        checked={value.hostConfirmed}
                        onChange={(e) => set({ hostConfirmed: e.target.checked })}
                        label={t("db_confirmHost", { host: value.host })}
                    />
                </div>
            )}
        </div>
    );
}
