import { getModuleStates } from "@/core/lib/module-cache";
import { moduleSystem } from "@/core/lib/modules";

/**
 * Every permission this site can grant right now: core's own, and those of
 * every module that is not switched off.
 *
 * The same list the roles screen offers (`/api/v1/admin/permission-catalogue`),
 * as names. A module that writes role permissions - an importer carrying roles
 * over from another system - checks against it, so a permission that belongs
 * to a module this site does not run is never written as a row nobody can
 * see or change.
 */
export async function sitePermissionNames(): Promise<string[]> {
    return moduleSystem.permissionCatalogue(await getModuleStates()).map((entry) => entry.name);
}
