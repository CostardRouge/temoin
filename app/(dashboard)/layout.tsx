import { notFound } from "next/navigation";
import { pageAccess } from "@/lib/auth/viewer";
import { canRead, isAdmin as isAdminAccess, onlyReadable } from "@/lib/server/access";
import { getEnv } from "@/lib/server/runtime";
import { eventCountsByAccount, gapCountsByAccount, getActiveAccountId } from "@/lib/server/db";
import { authStatus } from "@/lib/server/spotify/auth";
import { getRateLimit } from "@/lib/server/spotify/api";
import { VERSION } from "@/lib/version";
import Sidebar from "@/components/Sidebar";
import BottomNav from "@/components/BottomNav";
import CommandPalette from "@/components/CommandPalette";
import ShortcutsDialog from "@/components/ShortcutsDialog";
import Topbar from "@/components/Topbar";
import Alerts from "@/components/Alerts";
import AccountDialog from "@/components/AccountMenu";
import { systemChecks } from "@/lib/server/system";
import { wakePlayback } from "@/lib/server/scheduler";

// Every page under this layout reads live SQLite state (and requires the
// session the proxy already enforces) — never prerender it statically.
export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const env = getEnv();
  // Every list below is this person's (lib/server/access.ts): the account
  // selector, the counts, the "collected" mark. A friend's account never
  // reaches a component, so no client code can show it.
  const access = await pageAccess(env);
  if (!access) notFound();
  const isAdmin = isAdminAccess(access);
  // A visit is a weak sign of listening, the owner's idea: it wakes this
  // person's playback, at most once per 10 minutes per account (scheduler.ts).
  for (const a of access.accounts) wakePlayback(a.id, "app visit");
  const accounts = access.accounts.map((a) => ({ id: a.id, display_name: a.display_name, status: a.status }));
  const active = getActiveAccountId(env);
  const activeAccountId = active !== null && canRead(access, active) ? active : null;
  const eventsByAccount = onlyReadable(access, eventCountsByAccount(env));
  const gapsByAccount = onlyReadable(access, gapCountsByAccount(env));
  const auth = authStatus(env, access);
  const rateLimit = getRateLimit(env);
  // What System wants looked at, counted once for the sidebar and the menu —
  // the admin's concern only, since System is theirs.
  const toCheck = isAdmin ? systemChecks(env).filter((c) => c.warn).length : 0;

  // overflow-x-clip: whatever a page lets overflow sideways, the window never
  // scrolls horizontally. Without it, a card wider than its column (the Now
  // page's status card at mid widths, 2026-11-27) dragged the whole layout
  // left in Safari, so the sidebar lost its left padding and "Viewing" touched
  // the edge. `clip`, not `hidden`: it makes no scroll container, so nothing
  // sticky inside stops sticking.
  return (
    <div className="flex min-h-screen overflow-x-clip bg-[color:var(--bg)]">
      <Sidebar
        accounts={accounts}
        activeAccountId={activeAccountId}
        eventsByAccount={eventsByAccount}
        gapsByAccount={gapsByAccount}
        toCheck={toCheck}
        isAdmin={isAdmin}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar accounts={accounts} activeAccountId={activeAccountId} isAdmin={isAdmin} />
        <Alerts auth={auth} rateLimit={rateLimit} playbackEnabled={env.PLAYBACK_ENABLED} />
        <main className="tabbar-clearance min-w-0 flex-1 overflow-x-hidden px-4 pt-6 sm:px-8">{children}</main>
      </div>
      <BottomNav activeAccountId={activeAccountId} gapsByAccount={gapsByAccount} />
      <CommandPalette isAdmin={isAdmin} />
      <ShortcutsDialog />
      <AccountDialog
        accounts={accounts}
        activeId={activeAccountId}
        eventsByAccount={eventsByAccount}
        info={{ version: VERSION, backupDir: env.BACKUP_DIR, backupEnabled: env.BACKUP_ENABLED, toCheck, isAdmin }}
      />
    </div>
  );
}
