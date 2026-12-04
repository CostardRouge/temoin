import { NextRequest, NextResponse } from "next/server";
import { scopedRequest } from "@/lib/auth/viewer";
import { getEnv } from "@/lib/server/runtime";
import { listRuns } from "@/lib/server/db";
import { intParam } from "@/lib/server/query";

export async function GET(req: NextRequest) {
  const env = getEnv();
  const scoped = await scopedRequest(env, req);
  if (scoped instanceof NextResponse) return scoped;
  const url = req.nextUrl;
  return NextResponse.json(
    listRuns(
      env,
      scoped.scope,
      intParam(url.searchParams, "limit", 50, 200),
      intParam(url.searchParams, "offset", 0, Number.MAX_SAFE_INTEGER)
    )
  );
}
