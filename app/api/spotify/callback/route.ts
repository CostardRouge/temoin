import { NextRequest, NextResponse } from "next/server";
import { ownerSubFor, readSession } from "@/lib/auth/session";
import { getEnv } from "@/lib/server/runtime";
import { appBaseUrl, exchangeCode, ForgettingError, OwnershipError } from "@/lib/server/spotify/auth";

const STATE_COOKIE = "sp_state";

export async function GET(req: NextRequest) {
  const env = getEnv();
  const clearState = { name: STATE_COOKIE, value: "", path: "/", maxAge: 0 } as const;
  const base = appBaseUrl(env);
  const url = req.nextUrl;
  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieState = req.cookies.get(STATE_COOKIE)?.value ?? null;

  if (error) {
    const res = NextResponse.redirect(`${base}/?auth_error=${encodeURIComponent(error)}`);
    res.cookies.set(clearState);
    return res;
  }
  if (!code || !state || state !== cookieState) {
    const res = NextResponse.redirect(`${base}/?auth_error=state_mismatch`);
    res.cookies.set(clearState);
    return res;
  }

  // Public route (Spotify redirects here), but the browser still carries the
  // session cookie on this top-level GET (SameSite=Lax), and the state cookie
  // was set by /api/spotify/login, which is behind the gate: whoever comes
  // back here started signed in. The account becomes theirs.
  const session = await readSession(req);
  if (!session) {
    const res = NextResponse.redirect(`${base}/?auth_error=signed_out`);
    res.cookies.set(clearState);
    return res;
  }

  try {
    const accountId = await exchangeCode(env, code, { ownerSub: ownerSubFor(session), isAdmin: session.role === "admin" });
    const res = NextResponse.redirect(`${base}/?connected=${encodeURIComponent(accountId)}`);
    res.cookies.set(clearState);
    return res;
  } catch (e) {
    if (e instanceof ForgettingError) {
      const res = NextResponse.redirect(`${base}/?auth_error=being_forgotten`);
      res.cookies.set(clearState);
      return res;
    }
    if (e instanceof OwnershipError) {
      console.warn(`[auth] ${e.message}: connection refused, nothing written`);
      const res = NextResponse.redirect(`${base}/?auth_error=owned_by_another`);
      res.cookies.set(clearState);
      return res;
    }
    console.error("OAuth code exchange failed:", e);
    const res = NextResponse.redirect(`${base}/?auth_error=exchange_failed`);
    res.cookies.set(clearState);
    return res;
  }
}
