/**
 * What a LeaderOS permission becomes here.
 *
 * The LeaderOS names are the ones its own code checks, read from both the 5.x
 * and the current source (`apps/dashboard`, `apps/main/core/User.php`). The
 * names on the right are this site's: core's, and those of modules that may
 * or may not be installed. Nothing here assumes one is: a name is kept only
 * if `sitePermissionNames()` offers it, so a shop permission on a site with
 * no shop drops out and the LeaderOS permission reads as having no
 * equivalent, which is what it is on that site.
 *
 * A permission LeaderOS grants that is not on this list - a forum category
 * permission, one a later LeaderOS added - is listed as having no equivalent
 * rather than guessed at. Guessing is how a support helper ends up able to
 * delete members.
 *
 * `SUPER_ADMIN` is not on the list at all. It is LeaderOS's "everything",
 * and the only thing here that means everything is the `admin` role, which
 * an import never hands out on its own (`staff-roles.ts`).
 */
export const SUPER_ADMIN = "SUPER_ADMIN";

export const LEADEROS_PERMISSIONS: Record<string, string[]> = {
    VIEW_DASHBOARD: ["admin.access"],
    VIEW_STATS: ["admin.observability"],
    MANAGE_SETTINGS: ["admin.settings"],
    MANAGE_THEME: ["admin.themes"],
    MANAGE_MODULES: ["admin.modules"],
    MANAGE_UPDATES: ["admin.modules"],
    MANAGE_LOGS: ["admin.observability"],
    MANAGE_ACCOUNTS: ["admin.users"],
    MANAGE_ROLES: ["admin.roles"],
    MANAGE_BANS: ["admin.moderation", "punishments.manage"],
    MANAGE_NOTIFICATIONS: ["admin.messaging"],
    MANAGE_BROADCAST: ["admin.messaging"],
    MANAGE_PAGES: ["custom-pages.manage"],
    MANAGE_BLOG: ["blog.manage"],
    MANAGE_ANNOUNCEMENTS: ["announcements.manage"],
    MANAGE_SLIDER: ["slider.manage"],
    MANAGE_DOWNLOADS: ["downloads.manage"],
    MANAGE_CHANGELOG: ["changelog.manage"],
    MANAGE_HELP_CENTER: ["help-center.manage"],
    MANAGE_HELP: ["help-center.manage"],
    MANAGE_SUPPORT: ["tickets.manage", "tickets.departments"],
    MANAGE_SUPPORT_TICKETS: ["tickets.view", "tickets.reply"],
    MANAGE_SUGGESTIONS: ["suggestions.manage", "suggestions.moderate"],
    MANAGE_FORUM: ["forum.manage", "forum.moderate"],
    MANAGE_STORE: ["store.manage", "store.orders"],
    MANAGE_PAYMENT: ["store.manage"],
    MANAGE_GIFTS: ["store.manage"],
    MANAGE_SERVERS: ["servers.manage"],
    MANAGE_GAMES: ["servers.manage"],
    MANAGE_VOTES: ["vote.manage"],
    MANAGE_CUSTOM_FORMS: ["custom-forms.manage"],
    MANAGE_APPLICATIONS: ["custom-forms.manage", "staff.manage"],
    MANAGE_LOTTERY: ["wheel.manage"],
};

/** The names a set of LeaderOS permissions becomes on this site, and the ones that become nothing. */
export function mapPermissions(names: string[], available: ReadonlySet<string>): { mapped: string[]; unmapped: string[] } {
    const mapped = new Set<string>();
    const unmapped: string[] = [];
    for (const name of names) {
        if (name === SUPER_ADMIN) continue;
        const here = (LEADEROS_PERMISSIONS[name] ?? []).filter((permission) => available.has(permission));
        if (here.length === 0) unmapped.push(name);
        for (const permission of here) mapped.add(permission);
    }
    return { mapped: [...mapped].sort(), unmapped: [...new Set(unmapped)].sort() };
}
