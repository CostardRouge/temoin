import { NextRequest, NextResponse } from "next/server";
import { requestAccess } from "@/lib/auth/viewer";
import { canRead, onlyReadable } from "@/lib/server/access";
import { eventCountsByAccount, getActiveAccountId } from "@/lib/server/db";
import { getEnv } from "@/lib/server/runtime";

/** The accounts this person may read (lib/server/access.ts), and which one is collected if it is one of them. */
export async function GET(req: NextRequest) {
  const env = getEnv();
  const access = await requestAccess(env, req);
  if (!access) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const active = getActiveAccountId(env);
  return NextResponse.json({
    active_account_id: active !== null && canRead(access, active) ? active : null,
    events_by_account: onlyReadable(access, eventCountsByAccount(env)),
    items: access.accounts,
  });
}
