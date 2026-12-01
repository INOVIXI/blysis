import { applyFiltersAsync } from "@/core/sdk";
import { MEMBERS_IMPORTER } from "./members";
import { ROLES_IMPORTER } from "./staff-roles";

/**
 * Everything this site can bring over, asked of whatever is installed.
 *
 * The members and their roles are core's own and always first, in that
 * order: a role is granted to the account a member became, and every other
 * importer attaches what it brings to those accounts too.
 */
const OWN = [MEMBERS_IMPORTER, ROLES_IMPORTER];

export async function listImporters(): Promise<SiteImporter[]> {
    const offered = await applyFiltersAsync("site-import.importers", [...OWN]);
    const own = new Set(OWN.map((importer) => importer.id));
    return [...OWN, ...offered.filter((one) => !own.has(one.id))];
}

/** Every table any importer reads from one source, which is what a dump is cut down to. */
export function tablesFor(importers: SiteImporter[], source: string): string[] {
    const names = new Map<string, string>();
    for (const importer of importers) {
        for (const table of importer.tables[source] ?? []) names.set(table.toLowerCase(), table);
    }
    return [...names.values()];
}

/** The sources some importer reads. */
export function sourcesOf(importers: SiteImporter[]): string[] {
    return [...new Set(importers.flatMap((importer) => Object.keys(importer.tables)))];
}
