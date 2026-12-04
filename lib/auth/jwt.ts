/**
 * Session tokens (JWT, HS256, via `jose` — Edge- and Node-compatible so the
 * same code verifies a session in `proxy.ts` and in a route handler).
 *
 * This is a SEPARATE secret from ADMIN_TOKEN: ADMIN_TOKEN is the login
 * password (compared once, at /api/auth/login); JWT_SECRET signs the session
 * that password unlocks. Reusing one secret for both would mean a leaked
 * session cookie and a leaked login password compromise the same key.
 *
 * Since 2026-12-02 the session says WHO is signed in, not only that someone
 * is (docs/accounts.md, "Toward several people", step 1): `sub` is the
 * person's Sésame subject in AUTH_MODE=sesame, or LOCAL_SUB for the single
 * operator of a token or proxy instance; `role` is `admin` or `user`; `v: 2`
 * marks the shape. What a token's claims MEAN — including the cookies minted
 * before, which carry `sub: "admin"` and nothing else — is decided in
 * lib/auth/session.ts (`sessionFromClaims`), which knows the auth mode.
 */
import { SignJWT, jwtVerify } from "jose";

const COOKIE_NAME = "sp_session";
const SESSION_TTL_S = 60 * 60 * 24 * 30; // 30 days — a homelab tool for a handful of people, not a bank

/**
 * Under Sésame the session lasts one day (decided 2026-12-04, step 2). A role
 * is read only when the session is minted, so the session's lifetime is how
 * long a demotion, or a removal from the Sésame app, takes to reach Témoin:
 * thirty days was too long once roles gate pages. A day matches Grafana's
 * `LOGIN_MAXIMUM_LIFETIME_DURATION=24h` in the home lab, and costs nearly
 * nothing: when it lapses the gate sends the browser to Sésame, which answers
 * at once while its own session is open. Token mode keeps thirty days: there
 * the token IS the identity, and typing it again every day would buy nothing.
 */
const SESAME_SESSION_TTL_S = 60 * 60 * 24;

export type Role = "admin" | "user";

/** Who is signed in. */
export interface Session {
  sub: string;
  role: Role;
}

/** The raw claims of a verified token, before session.ts interprets them. */
export interface SessionClaims {
  sub?: unknown;
  role?: unknown;
  v?: unknown;
}

/**
 * The identity of a token or proxy instance's one operator: there is no
 * identity provider to name them, and they own every account (an account with
 * no owner, `accounts.owner_sub` NULL, is theirs).
 */
export const LOCAL_SUB = "local";

function secretKey(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("missing environment variable: JWT_SECRET");
  return new TextEncoder().encode(secret);
}

export async function signSessionToken(session: Session, ttlSeconds: number = SESSION_TTL_S): Promise<string> {
  return new SignJWT({ sub: session.sub, role: session.role, v: 2 })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(secretKey());
}

/** The claims of a token this server signed and that has not expired, or null. */
export async function verifySessionToken(token: string): Promise<SessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), { algorithms: ["HS256"] });
    return payload as SessionClaims;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = COOKIE_NAME;
export const SESSION_MAX_AGE_S = SESSION_TTL_S;
export const SESAME_SESSION_MAX_AGE_S = SESAME_SESSION_TTL_S;
