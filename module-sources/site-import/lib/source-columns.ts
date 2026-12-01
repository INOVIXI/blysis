/**
 * The columns of the old site's tables that this module's importers read.
 *
 * Every reader keeps these and drops the rest. A real LeaderOS site of 478,533
 * members ran this server out of memory reading `accounts` whole: each row
 * carried a UUID, a sign-up IP and more that nothing here looks at, and the
 * database driver held a second copy of every row while it was being read.
 * The bridge uses the same list as the only columns its file may select.
 *
 * A table not named here, one an importer from another module reads, comes
 * whole: this module cannot know what that importer needs from it.
 */
export const SOURCE_TABLES: Record<string, { columns: string[]; key: string | null; order?: string[] }> = {
    Accounts: { key: "id", columns: ["id", "username", "realname", "email", "password", "credit", "isVerified", "creationDate", "regdate"] },
    BannedAccounts: { key: "id", columns: ["id", "accountID", "categoryID", "expiryDate", "creationDate"] },
    Roles: { key: "id", columns: ["id", "name", "slug", "priority"] },
    Permissions: { key: "id", columns: ["id", "name"] },
    RolePermissions: { key: null, order: ["roleID", "permissionID"], columns: ["roleID", "permissionID"] },
    AccountRoles: { key: null, order: ["accountID", "roleID"], columns: ["accountID", "roleID", "expiryDate"] },
    AccountPermissions: { key: null, order: ["accountID", "permissionID"], columns: ["accountID", "permissionID"] },
};

const BY_NAME = new Map(Object.entries(SOURCE_TABLES).map(([name, spec]) => [name.toLowerCase(), spec]));

/** The columns to keep of a table, by any spelling of its name, or null to keep them all. */
export function wantedColumns(table: string): Set<string> | null {
    const spec = BY_NAME.get(table.toLowerCase());
    return spec ? new Set(spec.columns) : null;
}
