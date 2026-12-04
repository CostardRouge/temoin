/**
 * What only an `admin` reaches (docs/accounts.md, step 2). Checked in the gate
 * (proxy.ts), so a page and the routes behind it can never disagree, and read
 * by the navigation (lib/nav.ts) so a `user` is never shown a link that would
 * only bounce.
 *
 * The instance, not a person's history: the server's configuration (System,
 * /system), the database and its storage (/database, /api/database), the
 * backups, which hold every account's refresh token (/api/backup), and the
 * two actions on the collector, which still collects ONE account at a time
 * and so acts for everyone (/api/run, /api/accounts/activate — until step 3).
 *
 * In token and proxy modes the one operator is admin, so nothing changes there.
 */
export const ADMIN_ONLY_PATHS = [
  "/system",
  "/database",
  "/api/backup",
  "/api/database",
  "/api/run",
  "/api/accounts/activate",
] as const;

export function isAdminOnlyPath(pathname: string): boolean {
  return ADMIN_ONLY_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
