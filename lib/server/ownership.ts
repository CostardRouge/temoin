/**
 * Who may connect which Spotify account (docs/accounts.md, "Toward several
 * people"). Pure, so the rule is tested without Spotify (tests/ownership.test.ts).
 *
 * Connecting an account that already exists REPLACES its refresh token
 * (upsertAccount), so it is a write on someone's account, not a read: only
 * its owner may do it. Concretely:
 *
 *  - a new Spotify account: anyone signed in, and it becomes theirs;
 *  - an account they own (same Sésame subject, or both the operator's NULL
 *    on a token or proxy instance): yes, that is the reconnect remedy;
 *  - the operator's account (owner NULL, connected before owners existed):
 *    only an `admin` — a `user` who reached the owner's Spotify login would
 *    otherwise take the account over;
 *  - someone else's: no, admin included. The admin sees collection health,
 *    never a friend's listening (2026-11-30), and replacing a friend's token
 *    would be both.
 */
export interface Connector {
  /** `accounts.owner_sub` for this session (lib/auth/session.ts `ownerSubFor`). */
  ownerSub: string | null;
  isAdmin: boolean;
}

export type ConnectDecision = "ok" | "owned-by-another";

/** `existingOwner`: `accountOwner()`'s answer — undefined when the account is new. */
export function connectDecision(existingOwner: string | null | undefined, connector: Connector): ConnectDecision {
  if (existingOwner === undefined) return "ok";
  if (existingOwner === connector.ownerSub) return "ok";
  if (existingOwner === null) return connector.isAdmin ? "ok" : "owned-by-another";
  return "owned-by-another";
}
