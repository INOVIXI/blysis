"use client";

import { useTranslations } from "next-intl";

/**
 * How to let this server into the old database, for the panels shared hosts
 * run on.
 *
 * A refused or silent database on a shared host is nearly always the same
 * thing: the user may connect only from the old server itself, or the port is
 * closed to everything else. The fix is a few clicks the operator has never
 * had to make, in a panel they rarely open, so the steps are written out.
 * Where a step needs this server's address it says it, when the site's own
 * address is an IP; otherwise it says "this server's IP".
 *
 * The SQL for a server of their own is built here rather than translated:
 * statements are the same in every language, and an apostrophe in a message
 * is ICU's quote character, which a translator would trip on.
 */
interface HostingGuidesProps {
    serverIp: string | null;
    user: string;
    database: string;
}

const PANELS = [
    { id: "cpanel", steps: ["guide_cpanel_1", "guide_cpanel_2", "guide_cpanel_3", "guide_cpanel_4"] },
    { id: "plesk", steps: ["guide_plesk_1", "guide_plesk_2", "guide_plesk_3", "guide_plesk_4"] },
    { id: "directadmin", steps: ["guide_directadmin_1", "guide_directadmin_2", "guide_directadmin_3", "guide_directadmin_4"] },
    { id: "vps", steps: ["guide_vps_1", "guide_vps_2", "guide_vps_3", "guide_vps_4"] },
] as const;

export function HostingGuides({ serverIp, user, database }: HostingGuidesProps) {
    const t = useTranslations("siteImport");
    const ip = serverIp ?? t("guide_thisServerIp");
    const address = serverIp ?? "<IP>";
    const grant = [
        `CREATE USER '${user}'@'${address}' IDENTIFIED BY '...';`,
        `GRANT SELECT ON \`${database}\`.* TO '${user}'@'${address}';`,
    ].join("\n");

    return (
        <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">{t("guide_title")}</p>
            {PANELS.map((panel) => (
                <details key={panel.id} className="rounded-md border border-border px-3 py-2">
                    <summary className="cursor-pointer text-sm text-foreground">{t(`guide_${panel.id}`)}</summary>
                    <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
                        {panel.steps.map((step) => <li key={step}>{t(step, { ip })}</li>)}
                    </ol>
                    {panel.id === "vps" && (
                        <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 text-xs text-foreground">{grant}</pre>
                    )}
                </details>
            ))}
        </div>
    );
}
