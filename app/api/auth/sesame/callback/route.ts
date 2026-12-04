import { NextRequest, NextResponse } from "next/server";
import * as oidc from "openid-client";
import { SESAME_SESSION_MAX_AGE_S, SESSION_COOKIE, type Session, signSessionToken } from "@/lib/auth/jwt";
import { roleFromClaim } from "@/lib/auth/session";
import { sesameClient, sesameSettings } from "@/lib/auth/sesame";
import { SESAME_FLOW_COOKIE, SESAME_FLOW_PATH, type SesameError, originFrom, readFlow } from "@/lib/auth/sesame-flow";
import { claimUnownedAccounts } from "@/lib/server/db";
import { getEnv } from "@/lib/server/runtime";

export const dynamic = "force-dynamic";

/**
 * GET /api/auth/sesame/callback — Sésame's answer. Public (proxy.ts). The code
 * is exchanged with the verifier this browser's flow cookie kept; openid-client
 * checks the state and the ID token; then the SAME `sp_session` the token
 * used to open, now naming the person (their Sésame `sub`) and their role
 * here (the ID token's `role` claim, lib/auth/session.ts). Who may reach this
 * point with a code is Sésame's decision; what they may do here is the role's.
 *
 * An admin signing in also claims the accounts that have no owner yet — the
 * ones connected before owners existed (migration 0010) — so the instance
 * owner's accounts become his at his first sign-in after the upgrade.
 */
export async function GET(req: NextRequest) {
  const here = originFrom(req.headers, req.nextUrl.origin);
  const settings = sesameSettings();
  const secret = process.env.JWT_SECRET;
  const flow = secret ? await readFlow(req.cookies.get(SESAME_FLOW_COOKIE)?.value, secret) : null;
  const done = (to: string) => {
    const res = NextResponse.redirect(new URL(to, here), 303);
    res.cookies.set(SESAME_FLOW_COOKIE, "", { path: SESAME_FLOW_PATH, maxAge: 0 });
    return res;
  };
  const failed = (why: SesameError) => done(`/login?next=${encodeURIComponent(flow?.next ?? "/")}&sesame=${why}`);

  if (process.env.AUTH_MODE !== "sesame" || !settings) return done("/login");
  if (!flow) return failed("expired");
  // An `error` instead of a `code`: Sésame refused this person.
  if (req.nextUrl.searchParams.has("error")) return failed("refused");
  let session: Session;
  try {
    // The URL as the browser called it: the redirect_uri must match exactly.
    const current = new URL(`${here}${req.nextUrl.pathname}${req.nextUrl.search}`);
    const tokens = await oidc.authorizationCodeGrant(await sesameClient(settings), current, {
      pkceCodeVerifier: flow.verifier,
      expectedState: flow.state,
    });
    const claims = tokens.claims();
    if (!claims?.sub) return failed("failed");
    session = { sub: claims.sub, role: roleFromClaim(claims.role) };
  } catch {
    return failed("failed");
  }
  if (session.role === "admin") {
    try {
      const claimed = claimUnownedAccounts(getEnv(), session.sub);
      if (claimed > 0) console.log(`[auth] ${claimed} account(s) with no owner claimed by the admin signing in`);
    } catch (e) {
      // The sign-in stands: an unclaimed account stays the operator's (NULL)
      // and the next admin sign-in tries again.
      console.error("[auth] could not claim the accounts with no owner:", e);
    }
  }
  const res = done(flow.next);
  res.cookies.set(SESSION_COOKIE, await signSessionToken(session, SESAME_SESSION_MAX_AGE_S), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESAME_SESSION_MAX_AGE_S,
  });
  return res;
}
