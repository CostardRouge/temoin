/**
 * What only an `admin` reaches (docs/accounts.md, step 2). Checked in the gate
 * (proxy.ts), so a page and the routes behind it can never disagree, and read
 * by the navigation (lib/nav.ts) so a `user` is never shown a link that would
 * only bounce.
 *
 * The instance, not a person's history: the server's configuration (System →
 * Server, /system/server), the database and its storage (/system/storage,
 * /api/database), every account's collection health (/system/admin), and the
 * backups, which hold every account's refresh token (/api/backup). Running a
 * collector is a person's own act since every account is collected on its own
 * (docs/accounts.md, step 3): /api/run runs the account the request reads.
 *
 * In token and proxy modes the one operator is admin, so nothing changes there.
 */
export const ADMIN_ONLY_PATHS = [
  "/system/server",
  "/system/storage",
  "/system/admin", // every account's collection health (docs/accounts.md, step 5)
  // The views' addresses before 2026-12-06 (lib/nav.ts): redirect stubs now,
  // kept here so a `user` with an old link is sent to Now in one hop. /system
  // itself is not listed: it is the section's landing, and routes a `user` to
  // their Accounts (app/(dashboard)/system/page.tsx).
  "/database",
  "/admin",
  "/api/backup",
  "/api/database",
] as const;

export function isAdminOnlyPath(pathname: string): boolean {
  return ADMIN_ONLY_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
