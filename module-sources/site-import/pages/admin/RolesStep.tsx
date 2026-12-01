"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { Badge, Card, CardContent, CardHeader, CardTitle, CheckboxField } from "@/core/sdk/ui";
import type { RoleChoice, RolePreview, RolesOptions } from "../../lib/role-plan";

/**
 * The roles step: what each old role becomes, with what it may do.
 *
 * Every mapped permission starts ticked and can be unticked; one with no
 * equivalent here is listed so the operator knows what did not come over.
 * A role that was LeaderOS's super-admin is shown with a warning and is not
 * this site's `admin` unless the operator ticks it: that role can do
 * everything, including remove the operator. Apply waits for the confirm box
 * at the bottom.
 *
 * Labels come from the same catalogue the roles screen reads, so a box reads
 * as it does there; a name the catalogue does not know shows as itself.
 */
interface RolesStepProps {
    roles: RolePreview[];
    value: RolesOptions;
    onChange: (next: RolesOptions) => void;
}

export function defaultRolesOptions(roles: RolePreview[]): RolesOptions {
    return {
        // Nothing to review is nothing to wait for.
        confirmed: roles.length === 0,
        roles: Object.fromEntries(roles.map((role) => [role.externalId, { permissions: role.mapped, admin: false, skip: false }])),
    };
}

export function RolesStep({ roles, value, onChange }: RolesStepProps) {
    const t = useTranslations("siteImport");
    const locale = useLocale();
    const [labels, setLabels] = useState<Record<string, string>>({});

    useEffect(() => {
        let cancelled = false;
        fetch(`/api/v1/admin/permission-catalogue?locale=${encodeURIComponent(locale)}`)
            .then((res) => (res.ok ? res.json() : Promise.reject(new Error("read failed"))))
            .then((data: { sections: { permissions: { name: string; label: string }[] }[] }) => {
                if (cancelled) return;
                setLabels(Object.fromEntries(data.sections.flatMap((section) => section.permissions.map((p) => [p.name, p.label]))));
            })
            // Without labels the boxes still say the permission's name.
            .catch(() => {});
        return () => { cancelled = true; };
    }, [locale]);

    if (roles.length === 0) return null;

    const set = (id: string, patch: Partial<RoleChoice>) => {
        const now = value.roles[id] ?? { permissions: [], admin: false, skip: false };
        // Any change asks for the confirmation again.
        onChange({ confirmed: false, roles: { ...value.roles, [id]: { ...now, ...patch } } });
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-base">{t("roles_title")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">{t("roles_hint")}</p>
                {roles.map((role) => {
                    const choice = value.roles[role.externalId] ?? { permissions: role.mapped, admin: false, skip: false };
                    return (
                        <fieldset key={role.externalId} className="space-y-3 rounded-md border border-border p-3">
                            <legend className="px-1 text-sm font-medium text-foreground">{role.name}</legend>
                            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                                <Badge tone="neutral">{t("roles_members", { count: role.members })}</Badge>
                                <span>
                                    {choice.admin ? t("roles_targetAdmin")
                                        : role.target.kind === "create" ? t("roles_targetCreate", { name: role.target.name })
                                            : role.target.kind === "merge" ? t("roles_targetMerge", { name: role.target.name })
                                                : t("roles_targetKnown", { name: role.target.name })}
                                </span>
                            </div>

                            <CheckboxField
                                checked={choice.skip}
                                onChange={(e) => set(role.externalId, { skip: e.target.checked })}
                                label={t("roles_skip")}
                            />

                            {role.superAdmin && !choice.skip && (
                                <div className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3">
                                    <p className="flex items-start gap-2 text-sm text-foreground">
                                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                                        <span>{t("roles_superAdmin")}</span>
                                    </p>
                                    <CheckboxField
                                        checked={choice.admin}
                                        onChange={(e) => set(role.externalId, { admin: e.target.checked })}
                                        label={t("roles_makeAdmin")}
                                    />
                                </div>
                            )}

                            {!choice.skip && !choice.admin && role.mapped.length > 0 && (
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    {role.mapped.map((permission) => (
                                        <CheckboxField
                                            key={permission}
                                            checked={choice.permissions.includes(permission)}
                                            onChange={(e) => set(role.externalId, {
                                                permissions: e.target.checked
                                                    ? [...choice.permissions, permission]
                                                    : choice.permissions.filter((p) => p !== permission),
                                            })}
                                            label={labels[permission] ?? permission}
                                            description={labels[permission] ? permission : undefined}
                                        />
                                    ))}
                                </div>
                            )}
                            {!choice.skip && role.unmapped.length > 0 && (
                                <p className="text-xs text-muted-foreground">{t("roles_unmapped", { names: role.unmapped.join(", ") })}</p>
                            )}
                        </fieldset>
                    );
                })}

                <div className="border-t border-border pt-3">
                    <CheckboxField
                        checked={value.confirmed}
                        onChange={(e) => onChange({ ...value, confirmed: e.target.checked })}
                        label={t("roles_confirm")}
                    />
                </div>
            </CardContent>
        </Card>
    );
}
