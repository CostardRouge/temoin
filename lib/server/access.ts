/**
 * Who may read which account's history (docs/accounts.md, "Toward several
 * people", step 2). No Next.js import: routes and pages build an Access from
 * the session (lib/auth/access.ts) and hand it here.
 *
 * The rules, decided by the owner on 2026-11-30:
 *
 *  - Under Sésame a person reads the accounts they own (`accounts.owner_sub`,
 *    migration 0010) and nothing else. The `admin` role does NOT widen this:
 *    the admin sees friends' collection HEALTH on the administration pages
 *    (step 5), never their listening ("ça serait trop confidentiel").
 *  - A token or proxy instance has one operator (`sub: "local"`): they read
 *    every account, as before owners existed, and `?account=` is taken at its
 *    word, so nothing changes for a single-person install.
 *  - With no `?account=`, the view falls on the active account when the
 *    person may read it, else on their first account, else on NO_ACCOUNT,
 *    which matches no row: someone with nothing connected sees empty pages,
 *    never another person's history by default.
 *  - A `?account=` naming an account the person may not read is refused —
 *    the caller answers 404, the same as for an account that does not exist,
 *    so the answer does not even confirm the id.
 */
import { LOCAL_SUB, type Session } from "../auth/jwt";
import { getActiveAccountId, listAccounts } from "./db";
import { Env, GLOBAL_SCOPE, PublicAccount } from "./types";

/**
 * The scope of a person with no account. No Spotify user id contains a NUL
 * character, so no row of any collected table carries it.
 */
export const NO_ACCOUNT = "\u0000no-account";

export interface Access {
  session: Session;
  /** The single operator of a token or proxy instance: every account, any id. */
  all: boolean;
  /** The accounts this person may read, in connection order. */
  accounts: PublicAccount[];
}

export function accessFor(env: Env, session: Session): Access {
  const all = session.sub === LOCAL_SUB;
  if (all) return { session, all, accounts: listAccounts(env) };
  const owned = new Set(
    (env.DB.prepare(`SELECT id FROM accounts WHERE owner_sub = ?`).all(session.sub) as { id: string }[]).map((r) => r.id)
  );
  return { session, all, accounts: listAccounts(env).filter((a) => owned.has(a.id)) };
}

export function isAdmin(access: Access): boolean {
  return access.session.role === "admin";
}

export function canRead(access: Access, accountId: string): boolean {
  return access.all || access.accounts.some((a) => a.id === accountId);
}

/** Only the entries of a per-account record this person may read. */
export function onlyReadable<T>(access: Access, byAccount: Record<string, T>): Record<string, T> {
  if (access.all) return byAccount;
  return Object.fromEntries(Object.entries(byAccount).filter(([id]) => canRead(access, id)));
}

/** The account a page shows when the URL names none. */
export function defaultScope(env: Env, access: Access): string {
  const active = getActiveAccountId(env);
  if (access.all) return active ?? GLOBAL_SCOPE;
  if (active !== null && canRead(access, active)) return active;
  return access.accounts[0]?.id ?? NO_ACCOUNT;
}

/**
 * The account to read for a request: the one it names, if readable, else the
 * default. Null means refused (answer 404).
 */
export function resolveScope(env: Env, access: Access, requested: string | null | undefined): string | null {
  if (requested === null || requested === undefined || requested === "") return defaultScope(env, access);
  if (access.all) return requested;
  return canRead(access, requested) ? requested : null;
}
