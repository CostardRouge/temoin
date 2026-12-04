import { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/server/runtime";
import { collectMetrics, metricsAccess, renderMetrics } from "@/lib/server/metrics";
import { schedulerEnabled } from "@/lib/server/scheduler";
import { VERSION } from "@/lib/version";

// Read at every scrape, never cached: a stale "last success" is the one lie
// a monitoring endpoint must not tell.
export const dynamic = "force-dynamic";

/**
 * Prometheus scrape target (lib/server/metrics.ts). Public in proxy.ts, guarded
 * here by METRICS_TOKEN as a bearer token; 404 while it is unset.
 */
export async function GET(req: NextRequest) {
  const env = getEnv();
  const access = metricsAccess(req.headers.get("authorization"), env.METRICS_TOKEN);
  if (access === "off") return new NextResponse("Not Found\n", { status: 404 });
  if (access === "denied") {
    return new NextResponse("unauthorized\n", {
      status: 401,
      headers: { "WWW-Authenticate": 'Bearer realm="temoin-metrics"' },
    });
  }
  const body = renderMetrics(collectMetrics(env, { version: VERSION, schedulerEnabled: schedulerEnabled() }));
  return new NextResponse(body, {
    status: 200,
    headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" },
  });
}
