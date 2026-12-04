import { NextRequest, NextResponse } from "next/server";
import { scopedRequest } from "@/lib/auth/viewer";
import { getAccount } from "@/lib/server/db";
import { getEnv } from "@/lib/server/runtime";
import { collectionAccounts } from "@/lib/server/spotify/auth";
import { COLLECTOR_IDS, parseCollectorId } from "@/lib/server/types";
import { runCollector } from "@/lib/server/run-core";

/**
 * Runs one collector now, for ONE account: the one the request reads
 * (`?account=`, else the person's default — lib/server/access.ts). Since every
 * account is collected on its own (docs/accounts.md, step 3), a run is no
 * longer an act on the instance: anyone signed in may run their own accounts,
 * and only those. The rate limit is the app's, so the persisted 429 cooldown
 * still stops a run during a ban (run-core.ts).
 */
export async function POST(req: NextRequest) {
  const env = getEnv();
  const collector = parseCollectorId(req.nextUrl.searchParams.get("collector"));
  if (collector === "playback" && !env.PLAYBACK_ENABLED) {
    return NextResponse.json({ error: "playback collector is off — set PLAYBACK_ENABLED=1" }, { status: 400 });
  }
  if (collector === null) {
    return NextResponse.json({ error: `collector must be one of: ${COLLECTOR_IDS.join(", ")}` }, { status: 400 });
  }
  const scoped = await scopedRequest(env, req);
  if (scoped instanceof NextResponse) return scoped;

  let account = getAccount(env, scoped.scope);
  if (!account && scoped.access.all) {
    // The single operator of an instance with no account yet: the legacy
    // bootstrap adopts SPOTIFY_REFRESH_TOKEN, or says loudly that nothing is
    // connected.
    try {
      account = (await collectionAccounts(env))[0] ?? null;
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 409 });
    }
  }
  if (!account) return NextResponse.json({ error: "no Spotify account connected" }, { status: 409 });

  const result = await runCollector(collector, "manual", env, account);
  return NextResponse.json(result, { status: result.status === "error" ? 500 : 200 });
}
