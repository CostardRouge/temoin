# Decision: per-account partitioning

## The problem

Before migration `0005`, everything was implicitly single-account:

- `poller_state` had a primary key on `key` alone, so `auth.refresh_token`,
  `A.last_played_at` and `B.backfill_offset` were **global**;
- `storeRefreshToken()` overwrote that single key;
- `events.id` was `spotify:listen:<played_at>`, with no notion of owner.

Connecting a second Spotify account therefore **silently destroyed** the first
one's token and cursors, and dropped its events into the same table with no way
to tell them apart. The history is irreplaceable (the API only ever returns the
last 50 plays), so a silent overwrite is the worst possible failure mode.

## The decision

**One column, `account_id`, on every collected table**, and a composite primary
key. The discriminator is the **Spotify user id** returned by `GET /v1/me`:
stable, never reused, and available with the scopes we already request
(`id` and `display_name` need no extra scope, so no re-consent).

Deliberately **not** a string prefix on the existing keys: no delimiter to
parse, no collision, and the indexes stay usable.

`events.id` is **not** rewritten. The primary key becomes `(account_id, id)`,
which makes the `INSERT OR IGNORE` dedup (invariant I2) per-account without
touching a single existing identifier.

> **Consequence for downstream consumers** (a website reading this database):
> `events.id` alone is no longer globally unique. The key is the pair
> `(account_id, id)`.

## Every account collected (since 2026-12-04)

Until 2026-12-04 exactly **one account was active** — the one the scheduler
collected for, `accounts.active_id` — and the others only kept their data and
token. Since step 3 of "Toward several people" (below) **every connected
account is collected**, each on its own clocks (`liked`, `artists` and the
playback ticker judge each account separately), one after the other
(`runRound`, `lib/server/run-core.ts`). The pointer `accounts.active_id`
survives only as the default view, and only for someone who may read it
(`lib/server/access.ts`); `POST /api/accounts/activate` and "Collect this one"
are gone.

What still holds: the **viewed** account (`?account=` on every read endpoint)
is a choice of what to look at, and looking changes nothing — but there is no
longer a "dormant" account to look at: a revoked one is the only account not
collected, and its run retries the token at every round.

## What stays global

The `''` account scope is reserved for app-wide state. The important one:

- **`ratelimit.limited_until`** — Spotify computes its rate limit per app
  (`client_id`), not per user. Scoping the cooldown per account would let an
  account switch keep querying during a ban, which only extends it.
- `accounts.active_id`, `notify.*` (alert throttling), `backup.*`.

## Adopting a pre-existing database

The migration cannot resolve the Spotify id — that needs a network call. So
existing rows get `account_id = ''` (unattributed), and `adoptLegacyRows()`
claims them the first time the id is known, in a **single transaction**:

1. `resolveActiveAccount()` finds no account but does find a legacy refresh
   token, either in `poller_state` (`auth.refresh_token`) or in
   `SPOTIFY_REFRESH_TOKEN`;
2. it calls `/v1/me`, creates the `accounts` row and makes it active;
3. every `''` row in `events`, `raw_spotify`, `poller_runs` and `gaps` is
   stamped with that id, and the collector cursors move into its scope;
4. the legacy `auth.*` keys are **deleted**, not moved — the refresh token must
   exist in exactly one place, or a later reader could pick up a stale copy.

It runs at most once, is logged (`[auth] adopted legacy data …`), and is a no-op
afterwards. Nothing is deleted and no counter changes: verify with

```sql
SELECT account_id, COUNT(*) FROM events GROUP BY account_id;
```

## Connecting another account

The "Connect Spotify" button forces `show_dialog=true`, so you can pick a
*different* Spotify account rather than silently reconnecting the current one.
On return, `exchangeCode()` resolves `/v1/me` **before** writing anything — a
profile lookup failure can never leave a token stored under an unknown identity
— then upserts the account and makes it active.

The previous account is untouched: same token, same cursors, same events.

## Toward several people (decided 2026-11-30, not built)

The owner wants Témoin to serve several people, as Sillon already does: the
owner and up to four friends, each invited through Sésame and allow-listed in
the Spotify dashboard (Development Mode caps an app at **five users, owner
included**; Témoin's Spotify app is not Sillon's, so the cap and the quota are
Témoin's own). Steps 1–3 are built; "Every account collected" above is the
state since step 3.

**What already holds.** The partitioning is the hard part and it is done:
every collected table, every cursor and every refresh token is per account,
connecting one account never touches another, and the rate-limit cooldown is
already global — right, since Spotify's quota is per app. One person's 429
pauses everyone; that is accepted, as in Sillon. `artists` is shared reference
data and enriches everyone for the same price.

**What has to change**, as five pull requests in this order:

1. **Identity — done 2026-12-02.** The session (`lib/auth/jwt.ts`) carries
   `{sub, role, v: 2}`: the Sésame subject and the ID token's `role` claim
   (scope `openid profile email role`), `admin` only for exactly `admin`,
   `user` otherwise (`lib/auth/session.ts`). Token and proxy instances sign
   their one operator as `sub: "local"`, `admin`. A cookie from before
   (`sub: "admin"`, no `v`) still opens a token instance but names nobody
   under Sésame, so it is refused there and the next visit signs in again.
   Migration `0010` adds `accounts.owner_sub` (NULL = the instance
   operator's); the first `admin` to sign in through Sésame claims every
   NULL account (`claimUnownedAccounts`). Connecting goes through
   `connectDecision` (`lib/server/ownership.ts`) **before** anything is
   written: a new account becomes the connector's, an account is reconnected
   only by its owner, the operator's NULL accounts only by an admin, nobody
   else's ever, admin included. Only an admin's connection makes an account
   the active one. **Not yet**: a role change takes effect at the person's
   next sign-in, up to 30 days later (the session's lifetime) — step 2 must
   decide whether that delay is acceptable once roles gate pages. **Do not
   invite friends before steps 2 and 3**: until then everyone signed in sees
   every account.
2. **Authorization — done 2026-12-04.** `lib/server/access.ts` holds the
   rules, `lib/auth/viewer.ts` reads the session for routes (`scopedRequest`)
   and pages (`pageScope`); `scopeParam` is gone. Under Sésame a person reads
   the accounts they own, **admin included** (the admin's view of friends'
   health is step 5); with no `?account=`, the collected account if it is
   theirs, else their first, else `NO_ACCOUNT` (a NUL-prefixed id no row
   carries); someone else's account answers 404, like one that does not
   exist. Token and proxy operators (`sub: "local"`) read everything, as
   before. Every list the layout hands to client components is filtered
   server-side (`accounts`, counts, the collected mark, `authStatus(env,
   access)`), so no friend's id reaches a browser. The instance is admin-only
   in the gate (`lib/auth/admin-paths.ts`: `/system` and `/database` — since
   2026-12-06 `/system/server`, `/system/storage` —,
   `/api/backup`, `/api/database` (and, until step 3, `/api/run` and the
   since-removed `/api/accounts/activate`) —
   403 on the API, a redirect to Now for a page); a `user`'s navigation shows
   "Accounts" in place of System (`sectionsFor`, `subviewsFor` in
   `lib/nav.ts`), no Run buttons, no backup row. Disconnect stays open to an
   account's owner. **The session lasts a day under Sésame** (thirty in token
   mode): a role or membership change reaches Témoin within that day; the
   lapse is invisible while Sésame's own session is open. Checked end to end
   against a stand-in Sésame with an admin and a friend.
3. **Every account collected — done 2026-12-04**, with the adaptive playback
   cadence (`docs/memory/collectors.md`) in its own pull request the same day.
   The scheduler runs each collector as a round over every connected account
   (`collectionAccounts`: all of them, revoked included, since a run retries
   the token and a token that works again un-flags the account), sequentially
   and 3 s apart (the rate limit is the app's), one error per account
   (`runRound`), `liked` and `artists` judged on each account's own cursor. The
   playback ticker keeps a state per account (idle streak, next poll, pause
   after a fatal error, hourly window) and re-reads the accounts every tick.
   ntfy throttles are per account (`notifyOnce(…, scope)`), the instance's
   (backups, the process) stay global. `POST /api/run` runs ONE account, the
   one the request reads, so it left the admin-only list: anyone runs their
   own. `/api/accounts/activate` and "Collect this one" are removed; the
   pointer is the default view. `scripts/run-once.ts` runs a round. Open: the
   home lab's "Témoin stopped collecting" rule still takes the freshest
   account; it can now become per account.
4. **Leaving — done 2026-12-05.** "Your data" (`/your-data`, `/system/your-data` since 2026-12-06, linked from the
   account menu, the palette and Accounts) says what is kept per account (the
   live row counts), who sees what (you; the admin sees health, never
   listening; whoever runs the machine can read the file), offers the NDJSON
   export of each account, and erases one: `POST /api/accounts/forget`, the
   id typed back as confirmation, for someone who may read it. Erasure
   (`lib/server/forget.ts`): the `accounts` row and a global marker go in one
   transaction (collection stops), then bounded batches of 2,000 rows by rowid
   from every table carrying `account_id` — `tests/forget.test.ts` fails if a
   new one is missing from `FORGET_TABLES` — with `secure_delete` on, then
   the marker goes and the WAL is truncated; the scheduler resumes an
   interrupted erasure at boot and hourly; reconnecting the account meanwhile
   is refused. Backups already taken keep a copy until they rotate, and the
   page says so (on the owner's instance the home lab's restic keeps monthly
   snapshots for a year). CLAUDE.md names this as the one sanctioned deletion.
5. **The administration page — done 2026-12-05.** `/admin` (`/system/admin` since 2026-12-06; admin only, in
   the gate and in the page; linked from System's views and the palette):
   how many Spotify accounts against the five Development Mode allows, how
   many are collected or revoked, Spotify's answers per UTC day over 14 days
   (the 429s and failures Spotify's own dashboard does not show), and per
   account its token, scopes, each collector's last success and last run,
   runs over 24 h, declared gaps and playback cadence
   (`lib/server/admin.ts`). Never a title, an artist, a play count or an
   item count: `tests/admin.test.ts` fails if one reaches the overview, since
   "Your data" promises every person the admin sees health only.

**The admin sees collection health, never friends' listening** (the owner,
2026-11-30: « ça serait trop confidentiel »). The `admin` role opens the
administration pages — runs, gaps, calls, cooldowns, last activity, per
account — but it does **not** widen `scopeParam`: the history pages (Trace,
Library, export) answer only for the accounts tied to the signed-in `sub`,
admin included. The database holds everything, the interface does not show
it: the "Your data" page says both.

**Sizing**: 52 MB per person after the production compaction, so five people
fit comfortably. Without playback, five accounts make a few hundred Spotify
calls a day (`played` alone is 48 per account); playback dominates, which is
why its cadence becomes adaptive first.
