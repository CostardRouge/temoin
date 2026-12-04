import { LOCAL_SUB, type Role, SESSION_COOKIE, type Session, type SessionClaims, verifySessionToken } from "./jwt";

export type AuthMode = "token" | "proxy" | "sesame";

export function authMode(): AuthMode {
  const mode = process.env.AUTH_MODE;
  return mode === "proxy" || mode === "sesame" ? mode : "token";
}

/**
 * The role a Sésame ID token grants here. The Sésame app `temoin` declares the
 * roles and gives each member one (`member add temoin <email> --role admin`,
 * homelab `docs/sesame.md`); the claim is a plain string, as Tamalou's
 * `/admin/` and Grafana read it. Anything but exactly `admin` — absent, empty,
 * another role — is `user`: the safe side, since `admin` is what will open the
 * administration pages (docs/accounts.md, step 2).
 */
export function roleFromClaim(claim: unknown): Role {
  return claim === "admin" ? "admin" : "user";
}

/**
 * What a verified token's claims mean in this auth mode.
 *
 *  - A token of the current shape (`v: 2`, a subject, a role) is taken as is.
 *    In sesame mode it must name a Sésame subject, never LOCAL_SUB: a cookie
 *    minted under AUTH_MODE=token stays worthless after a switch to Sésame.
 *  - A cookie minted before identities existed (`sub: "admin"`, no `v`) is
 *    the single operator in token mode, so nobody is signed out by the
 *    upgrade; in sesame mode it names nobody, so it is refused, and the next
 *    page visit goes through Sésame — silently while Sésame's own session is
 *    open — and comes back with a session that says who.
 */
export function sessionFromClaims(claims: SessionClaims | null, mode: AuthMode): Session | null {
  if (!claims) return null;
  if (claims.v === 2) {
    if (typeof claims.sub !== "string" || claims.sub === "") return null;
    if (claims.role !== "admin" && claims.role !== "user") return null;
    if (mode === "sesame" && claims.sub === LOCAL_SUB) return null;
    return { sub: claims.sub, role: claims.role };
  }
  if (claims.sub === "admin" && mode !== "sesame") return { sub: LOCAL_SUB, role: "admin" };
  return null;
}

/** What readSession needs from a request: a route's NextRequest, or a page's cookies() and headers(). */
export interface SessionSource {
  cookies: { get(name: string): { value: string } | undefined };
  headers: { get(name: string): string | null };
}

/**
 * Who is signed in, from a request's cookie (or, in proxy mode, from the
 * proxy's word):
 *
 *  - 'token' (default): a valid `sp_session` JWT cookie, minted by
 *    /api/auth/login after checking ADMIN_TOKEN — always the single operator.
 *  - 'sesame': the same cookie, minted by /api/auth/sesame/callback after a
 *    round trip to Sésame (lib/auth/sesame.ts), carrying the person's Sésame
 *    subject and role.
 *  - 'proxy': the reverse proxy authenticates (Cloudflare Access, Traefik…)
 *    and names nobody Témoin can use, so the request is the single operator.
 *    PROXY_AUTH_HEADER must be present so a request that reaches the origin
 *    directly — bypassing the proxy — is still rejected; without it, every
 *    request that reaches the process is trusted (warned about at startup).
 */
export async function readSession(req: SessionSource): Promise<Session | null> {
  const mode = authMode();
  if (mode === "proxy") {
    const header = process.env.PROXY_AUTH_HEADER;
    if (header) {
      const value = req.headers.get(header);
      if (!value) return null;
    }
    return { sub: LOCAL_SUB, role: "admin" };
  }
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return sessionFromClaims(await verifySessionToken(token), mode);
}

/**
 * The value `accounts.owner_sub` takes for an account this session connects:
 * the Sésame subject, or NULL for the single operator of a token or proxy
 * instance — NULL meaning "the operator's", which is what every account was
 * before owners existed (migration 0010).
 */
export function ownerSubFor(session: Session | null): string | null {
  if (!session || session.sub === LOCAL_SUB) return null;
  return session.sub;
}
