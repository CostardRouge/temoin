import {
  accountOwner,
  adoptLegacyRows,
  countAccounts,
  getAccount,
  getActiveAccountId,
  getGlobalState,
  listAccounts,
  setAccountStatus,
  setActiveAccountId,
  updateAccountToken,
  upsertAccount,
} from "../db";
import { type Access, canRead } from "../access";
import { isForgetting } from "../forget";
import { type Connector, connectDecision } from "../ownership";
import { Account, AuthError, Env, PublicAccount, TransientError } from "../types";

/**
 * The account exists and belongs to someone else (lib/server/ownership.ts):
 * nothing was written. Distinct from AuthError, which means Spotify refused.
 */
export class OwnershipError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "OwnershipError";
  }
}

/** The account is being erased (lib/server/forget.ts): nothing was written; reconnect once it is done. */
export class ForgettingError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ForgettingError";
  }
}

/**
 * Authorization Code Flow with client_secret (spec §7):
 * the refresh token is STABLE (no PKCE rotation).
 * The access token lives 1 h — we refresh it on every run, without caching.
 *
 * Tokens are stored PER ACCOUNT in the `accounts` table, keyed by the Spotify
 * user id. Connecting a second account creates a row, it never overwrites the
 * first one — which is exactly what the previous single-key design did.
 *
 * Legacy sources, adopted into `accounts` on first use:
 *  1. poller_state 'auth.refresh_token', written by the pre-multi-account UI;
 *  2. SPOTIFY_REFRESH_TOKEN, from the scripts/get-refresh-token.mjs install.
 */

const TOKEN_URL = "https://accounts.spotify.com/api/token";
const ME_URL = "https://api.spotify.com/v1/me";
const LEGACY_KEY_REFRESH = "auth.refresh_token";

/** Scope the playback collector cannot work without (GET /me/player). */
export const PLAYBACK_SCOPE = "user-read-playback-state";

/** What 'played' and 'liked' need — always required. */
const BASE_SCOPES = ["user-read-recently-played", "user-library-read"];

/**
 * What we ASK for on the consent screen: always the full set, even when the
 * playback collector is off. One consent covers every feature, so turning
 * PLAYBACK_ENABLED on later never forces a second reconnection.
 */
export const ALL_SCOPES = [...BASE_SCOPES, PLAYBACK_SCOPE];

const MAX_TOKEN_RETRIES = 2; // network only — bounded, like spotify-api.ts

function basicAuthHeader(env: Env): string {
  return "Basic " + Buffer.from(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`).toString("base64");
}

export function redirectUri(env: Env): string {
  return env.SPOTIFY_REDIRECT_URI ?? "http://127.0.0.1:3000/api/spotify/callback";
}

/**
 * Public base URL of the UI, derived from the redirect URI — never from the
 * request host, which behind Docker would be the container's internal host
 * (appBaseUrl convention from the Spotify Calendar).
 */
export function appBaseUrl(env: Env): string {
  // Both callback shapes strip: the current /api/spotify/callback and the
  // pre-Next.js /auth/callback, which is still served as an alias so an
  // already-registered Spotify Redirect URI keeps working.
  return redirectUri(env).replace(/\/(api\/spotify|auth)\/callback\/?$/, "");
}

/** Spotify authorization URL for the UI connection flow. */
export function buildAuthorizeUrl(env: Env, state: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.SPOTIFY_CLIENT_ID,
    scope: ALL_SCOPES.join(" "),
    redirect_uri: redirectUri(env),
    state,
    // Force the consent screen so that a scope added later gets re-approved —
    // without it, Spotify silently reuses the old grant and refreshed tokens
    // 401 on newly scoped endpoints ("scope drift", Spotify Calendar
    // convention). It also lets you pick a DIFFERENT account instead of
    // silently reconnecting the one already signed in.
    show_dialog: "true",
  });
  return "https://accounts.spotify.com/authorize?" + params.toString();
}

// ---------- token plumbing ----------

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  scope?: string;
}

/** Raw refresh call. Bounded network retry; maps Spotify's verdict to our errors. */
async function requestAccessToken(env: Env, refreshToken: string): Promise<TokenResponse> {
  let res: Response | null = null;
  for (let attempt = 0; res === null; attempt++) {
    try {
      res = await fetch(TOKEN_URL, {
        method: "POST",
        headers: {
          Authorization: basicAuthHeader(env),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      });
    } catch (e) {
      if (attempt < MAX_TOKEN_RETRIES) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      // Network: transient, the next run catches up.
      throw new TransientError(`token endpoint unreachable: ${String(e)}`);
    }
  }

  if (res.status === 400 || res.status === 401 || res.status === 403) {
    // Invalid/revoked refresh token: collection stops for good.
    // Must be LOUD (§8) — AuthError triggers the immediate alert.
    const body = await res.text().catch(() => "");
    throw new AuthError(`refresh token rejected (${res.status}): ${body.slice(0, 300)}`);
  }
  if (!res.ok) {
    throw new TransientError(`token endpoint ${res.status}`);
  }

  const json = (await res.json()) as TokenResponse;
  if (!json.access_token) {
    throw new AuthError("token response missing access_token");
  }
  return json;
}

/**
 * Identifies the account behind an access token. `id` and `display_name` are
 * returned with any valid token — no extra scope needed, so this adds no
 * re-consent step for an already connected account.
 */
export async function fetchProfile(accessToken: string): Promise<{ id: string; display_name: string | null }> {
  let res: Response;
  try {
    res = await fetch(ME_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
  } catch (e) {
    throw new TransientError(`/v1/me unreachable: ${String(e)}`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new AuthError(`/v1/me rejected the token (${res.status})`);
  }
  if (!res.ok) {
    throw new TransientError(`/v1/me returned ${res.status}`);
  }
  const json = (await res.json()) as { id?: string; display_name?: string | null };
  if (!json.id) throw new AuthError("/v1/me response missing id");
  return { id: json.id, display_name: json.display_name ?? null };
}

/**
 * Access token for a specific account. On rotation the new refresh token is
 * persisted against THAT account only. On rejection the account is flagged
 * 'revoked' so the UI and /status can say which one needs reconnecting.
 */
export async function getAccessToken(env: Env, account: Account): Promise<string> {
  let json: TokenResponse;
  try {
    json = await requestAccessToken(env, account.refresh_token);
  } catch (e) {
    if (e instanceof AuthError) setAccountStatus(env, account.id, "revoked");
    throw e;
  }
  // Spotify may occasionally return a new refresh token even in the classic
  // code flow: persist it so we never keep going with a stale one.
  if (json.refresh_token) {
    updateAccountToken(env, account.id, json.refresh_token, json.scope ?? null);
    account.refresh_token = json.refresh_token;
  }
  // A token that works again is no longer revoked: a refusal Spotify takes
  // back (an outage answering 400) must not leave the account flagged.
  if (account.status === "revoked") {
    setAccountStatus(env, account.id, "ok");
    account.status = "ok";
  }
  return json.access_token as string;
}

/**
 * Every account the scheduler collects (docs/accounts.md, step 3): all the
 * connected ones, revoked included — each run retries its token once, which
 * is how an account recovers on its own when Spotify's refusal was not final,
 * and costs one token request per run otherwise. With no account at all, the
 * legacy bootstrap (resolveActiveAccount) adopts SPOTIFY_REFRESH_TOKEN or a
 * pre-accounts token, or throws the loud AuthError that says nothing is
 * connected.
 */
export async function collectionAccounts(env: Env): Promise<Account[]> {
  if (countAccounts(env) === 0) return [await resolveActiveAccount(env)];
  return env.DB.prepare(`SELECT * FROM accounts ORDER BY connected_at ASC, id ASC`).all() as Account[];
}

// ---------- connection flow ----------

/**
 * Exchanges the authorization code, identifies the account and stores its
 * token. Returns the account id so the caller can report which one was
 * connected.
 *
 * Note the ordering: we resolve /v1/me BEFORE writing anything, so a profile
 * lookup failure cannot leave a token stored under an unknown identity — and
 * the ownership check (lib/server/ownership.ts) runs on that identity, also
 * before anything is written, so someone else's account keeps its token.
 *
 * Only an admin's connection moves the `accounts.active_id` pointer. Since
 * every account is collected (docs/accounts.md, step 3) it only says which
 * account a page shows by default — and for whom: lib/server/access.ts uses
 * it only when the person may read it.
 */
export async function exchangeCode(env: Env, code: string, connector: Connector): Promise<string> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(env),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(env),
    }),
  });
  if (!res.ok) {
    throw new AuthError(`token exchange failed (${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
  }
  const json = (await res.json()) as TokenResponse;
  if (!json.refresh_token || !json.access_token) {
    throw new AuthError("token response missing refresh_token or access_token");
  }

  const profile = await fetchProfile(json.access_token);
  // An account being erased cannot come back mid-way: its new rows would be
  // swept with the old ones (lib/server/forget.ts). Reconnect once it is done.
  if (isForgetting(env, profile.id)) {
    throw new ForgettingError(`Spotify account ${profile.id} is being forgotten; reconnect once that is done`);
  }
  if (connectDecision(accountOwner(env, profile.id), connector) !== "ok") {
    throw new OwnershipError(`Spotify account ${profile.id} belongs to another person of this instance`);
  }
  upsertAccount(env, profile.id, profile.display_name, json.refresh_token, json.scope ?? null, connector.ownerSub);
  if (connector.isAdmin) setActiveAccountId(env, profile.id);
  return profile.id;
}

/**
 * Turns a legacy refresh token into a proper account row, then claims the rows
 * collected before the migration. Runs at most once per legacy token: after it,
 * everything goes through `accounts`.
 */
async function bootstrapLegacyAccount(env: Env, refreshToken: string, origin: string): Promise<Account> {
  const json = await requestAccessToken(env, refreshToken);
  const profile = await fetchProfile(json.access_token as string);

  upsertAccount(env, profile.id, profile.display_name, json.refresh_token ?? refreshToken, json.scope ?? null);
  setActiveAccountId(env, profile.id);

  const adopted = adoptLegacyRows(env, profile.id);
  console.log(
    `[auth] adopted legacy data (${origin}) into account ${profile.id}:`,
    JSON.stringify(adopted)
  );

  const account = getAccount(env, profile.id);
  if (!account) throw new AuthError("account vanished right after being created");
  return account;
}

/**
 * The pointer account (`accounts.active_id`), resolved. Since every account
 * is collected (docs/accounts.md, step 3), collection no longer follows it:
 * it is the default view, and — through collectionAccounts — the legacy
 * bootstrap when no account exists at all.
 *
 * Resolution order:
 *  1. the explicitly active account;
 *  2. the only/most recent connected account, if the pointer is stale;
 *  3. a legacy token (poller_state, then env), which gets adopted;
 *  4. nothing — AuthError, loud, because collection cannot proceed.
 */
export async function resolveActiveAccount(env: Env): Promise<Account> {
  const activeId = getActiveAccountId(env);
  if (activeId) {
    const account = getAccount(env, activeId);
    if (account) return account;
  }

  if (countAccounts(env) > 0) {
    const first = listAccounts(env)[0];
    const account = getAccount(env, first.id);
    if (account) {
      setActiveAccountId(env, account.id);
      console.log(`[auth] no active account set — falling back to ${account.id}`);
      return account;
    }
  }

  const legacyDbToken = getGlobalState(env, LEGACY_KEY_REFRESH);
  if (legacyDbToken) return bootstrapLegacyAccount(env, legacyDbToken, "poller_state");
  if (env.SPOTIFY_REFRESH_TOKEN) {
    return bootstrapLegacyAccount(env, env.SPOTIFY_REFRESH_TOKEN, "SPOTIFY_REFRESH_TOKEN");
  }

  // No connected account: collection is dead for good — be loud.
  throw new AuthError(
    "no connected account: connect one through the UI (/auth/login) or set SPOTIFY_REFRESH_TOKEN"
  );
}

// ---------- scopes ----------

export type ScopeState = "ok" | "missing" | "unknown";

/**
 * What the CURRENT configuration actually needs — deliberately narrower than
 * ALL_SCOPES: an install that leaves the playback collector off must not be
 * nagged about a scope it never uses.
 */
export function requiredScopes(env: Env): string[] {
  return env.PLAYBACK_ENABLED ? [...BASE_SCOPES, PLAYBACK_SCOPE] : [...BASE_SCOPES];
}

/**
 * Compares the scopes Spotify granted an account (persisted in accounts.scope
 * at connection time) against what the configuration requires — this is what
 * lets the UI say "reconnect, you are missing X" instead of letting a collector
 * die on an opaque 403.
 *
 * Spotify keeps honouring an OLD grant silently: adding a scope later does not
 * invalidate anything, the newly scoped endpoint simply starts refusing. That
 * is exactly what makes this worth surfacing.
 *
 * 'unknown' when the scope was never recorded: an account adopted from a legacy
 * token whose response carried none. We genuinely cannot tell what was granted,
 * so we say so rather than claiming something is broken.
 */
export function scopeStatus(
  env: Env,
  granted: string | null
): { state: ScopeState; granted: string[] | null; missing: string[] } {
  const required = requiredScopes(env);
  if (!granted) return { state: "unknown", granted: null, missing: [] };
  const held = granted.split(/\s+/).filter(Boolean);
  const missing = required.filter((s) => !held.includes(s));
  return { state: missing.length > 0 ? "missing" : "ok", granted: held, missing };
}

/** An account plus the verdict on its grant, as served to the UI. */
export type AccountWithScope = PublicAccount & {
  scope_state: ScopeState;
  scopes_missing: string[];
};

/** The shape authStatus serves — shared with the UI components that render it. */
export type AuthStatusView = ReturnType<typeof authStatus>;

/**
 * Non-throwing variant for status endpoints, which must answer even when broken.
 *
 * With an Access, only the accounts that person may read (lib/server/access.ts):
 * a friend's page never lists the owner's account, nor names the account being
 * collected when it is not theirs. Without one — the CLI, the scheduler — all.
 */
export function authStatus(env: Env, access?: Access | null): {
  connected: boolean;
  active_account_id: string | null;
  accounts: AccountWithScope[];
  legacy_token_pending: boolean;
  scope_state: ScopeState;
  scopes_missing: string[];
} {
  const everyAccount = listAccounts(env);
  const accounts = access ? everyAccount.filter((a) => canRead(access, a.id)) : everyAccount;
  const active = getActiveAccountId(env);
  const activeId = active !== null && (!access || canRead(access, active)) ? active : null;
  // The legacy bootstrap is the instance's, not a person's: only when there is
  // no account at all, and only told to someone who reads every account.
  const legacyPending =
    everyAccount.length === 0 &&
    (!access || access.all || access.session.role === "admin") &&
    (getGlobalState(env, LEGACY_KEY_REFRESH) !== null || !!env.SPOTIFY_REFRESH_TOKEN);

  const withScope: AccountWithScope[] = accounts.map((a) => {
    const sc = scopeStatus(env, a.scope);
    return { ...a, scope_state: sc.state, scopes_missing: sc.missing };
  });

  // Top-level verdict = the ACTIVE account's, since that is the one collecting.
  // Falling back to the first account keeps the banner honest while the pointer
  // is stale, which is exactly what resolveActiveAccount would do.
  const shown = withScope.find((a) => a.id === activeId) ?? withScope[0];
  return {
    connected: accounts.length > 0 || legacyPending,
    active_account_id: activeId,
    accounts: withScope,
    legacy_token_pending: legacyPending,
    scope_state: shown?.scope_state ?? "unknown",
    scopes_missing: shown?.scopes_missing ?? [],
  };
}
