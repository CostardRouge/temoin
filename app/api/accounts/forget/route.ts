import { NextRequest, NextResponse } from "next/server";
import { requestAccess } from "@/lib/auth/viewer";
import { canRead } from "@/lib/server/access";
import { getAccount } from "@/lib/server/db";
import { drainForget, requestForget } from "@/lib/server/forget";
import { getEnv } from "@/lib/server/runtime";

/**
 * POST /api/accounts/forget?id=<spotify id>, body {"confirm": "<the same id>"}
 * — erases one account and everything collected for it (lib/server/forget.ts).
 *
 * Only for someone who may read the account (its owner; the operator of a
 * token or proxy instance). Someone else's account answers 404, like one that
 * does not exist. The confirmation must repeat the id exactly: there is no
 * undo, and a forgotten history cannot be collected again (Spotify keeps only
 * the last 50 plays). The rows go in bounded batches after the answer (202);
 * the account itself is gone before it.
 */
export async function POST(req: NextRequest) {
  const env = getEnv();
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "missing id" }, { status: 400 });
  const access = await requestAccess(env, req);
  if (!access || !getAccount(env, id) || !canRead(access, id)) {
    return NextResponse.json({ error: "unknown account" }, { status: 404 });
  }
  const { confirm } = (await req.json().catch(() => ({}))) as { confirm?: unknown };
  if (confirm !== id) {
    return NextResponse.json({ error: "confirm must repeat the account id exactly" }, { status: 400 });
  }

  requestForget(env, id);
  console.warn(`[forget] ${id}: erasure requested by ${access.session.sub === "local" ? "the operator" : "its owner"}`);
  void drainForget(env, id).catch((e) => console.error(`[forget] ${id}: interrupted, the scheduler resumes it`, e));
  return NextResponse.json(
    {
      forgetting: id,
      note:
        "The account and its token are gone; its history is being deleted now. Backups already taken keep a copy until they rotate. " +
        "Spotify has no revocation endpoint: to withdraw Témoin's access for good, remove it at spotify.com/account/apps.",
    },
    { status: 202 }
  );
}
