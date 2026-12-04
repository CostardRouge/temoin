import { NextRequest, NextResponse } from "next/server";
import { scopedRequest } from "@/lib/auth/viewer";
import { getEnv } from "@/lib/server/runtime";
import { listeningStats, parseListeningFilter } from "@/lib/server/listening";

/**
 * The Listening page's numbers, as JSON — same filter vocabulary as the page,
 * so a URL that draws a chart also fetches the data behind it.
 *
 * Deliberately not paginated: this is an aggregate, and the expensive part is
 * the pass over the history, not the response. See `lib/server/listening.ts`
 * for what that pass costs.
 */
export async function GET(req: NextRequest) {
  const env = getEnv();
  const scoped = await scopedRequest(env, req);
  if (scoped instanceof NextResponse) return scoped;
  return NextResponse.json(listeningStats(env, scoped.scope, parseListeningFilter(req.nextUrl.searchParams)));
}
