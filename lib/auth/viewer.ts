/**
 * The Next.js side of access control: read the session from a route's request
 * or a page's cookies, and turn it into an Access (lib/server/access.ts, which
 * holds the rules and imports nothing from Next).
 *
 * The gate (proxy.ts) has already refused a request with no session before a
 * page or a gated route runs, so a null here is an edge case — a cookie that
 * expired between the gate and the handler. It reads as no access at all.
 */
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { type NextRequest, NextResponse } from "next/server";
import { type Access, accessFor, resolveScope } from "@/lib/server/access";
import type { Env } from "@/lib/server/types";
import { readSession } from "./session";

export async function requestAccess(env: Env, req: NextRequest): Promise<Access | null> {
  const session = await readSession(req);
  return session ? accessFor(env, session) : null;
}

/** For server components and layouts, which have no request object. */
export async function pageAccess(env: Env): Promise<Access | null> {
  const session = await readSession({ cookies: await cookies(), headers: await headers() });
  return session ? accessFor(env, session) : null;
}

/**
 * A route's access and the account it reads, or the response that refuses it:
 * 401 without a session (the gate normally answered already), 404 for an
 * `?account=` this person may not read — the same answer as for an account
 * that does not exist, so it confirms nothing.
 */
export async function scopedRequest(
  env: Env,
  req: NextRequest
): Promise<{ access: Access; scope: string } | NextResponse> {
  const access = await requestAccess(env, req);
  if (!access) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const scope = resolveScope(env, access, req.nextUrl.searchParams.get("account"));
  if (scope === null) return NextResponse.json({ error: "unknown account" }, { status: 404 });
  return { access, scope };
}

/**
 * A page's access and the account it shows. An `?account=` this person may not
 * read is a 404 page, as for an account that does not exist.
 */
export async function pageScope(env: Env, requested: string | null | undefined): Promise<{ access: Access; scope: string }> {
  const access = await pageAccess(env);
  const scope = access ? resolveScope(env, access, requested) : null;
  if (!access || scope === null) notFound();
  return { access, scope };
}
