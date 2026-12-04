import { NextRequest, NextResponse } from "next/server";
import { scopedRequest } from "@/lib/auth/viewer";
import { getEnv } from "@/lib/server/runtime";
import { onlyReadable } from "@/lib/server/access";
import { eventCountsByAccount, healthSnapshot } from "@/lib/server/db";
import { authStatus } from "@/lib/server/spotify/auth";
import { getRateLimit } from "@/lib/server/spotify/api";
import { schedulerEnabled, schedulerOptionsFromProcess } from "@/lib/server/scheduler";

export async function GET(req: NextRequest) {
  const env = getEnv();
  const scoped = await scopedRequest(env, req);
  if (scoped instanceof NextResponse) return scoped;
  const { access, scope } = scoped;
  return NextResponse.json({
    ...healthSnapshot(env, scope),
    scope,
    auth: authStatus(env, access),
    events_by_account: onlyReadable(access, eventCountsByAccount(env)),
    rate_limit: getRateLimit(env),
    scheduler: schedulerEnabled() ? schedulerOptionsFromProcess() : null,
    backup: { enabled: env.BACKUP_ENABLED, dir: env.BACKUP_DIR, keep: env.BACKUP_KEEP },
    notifications: { ntfy: !!env.NTFY_URL, heartbeat: !!env.WATCHDOG_URL },
    timezone: env.TIMEZONE,
  });
}
