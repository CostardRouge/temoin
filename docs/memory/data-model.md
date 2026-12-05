# Data model, migrations, backup

Read before touching the SQLite schema, a migration, `events`/`raw_spotify`, account partitioning, or backup/export.

## The database is irreplaceable — this constrains every schema decision (2026-08-20)

Spotify's API only ever returns the **last 50 plays**. Anything not collected in time is gone permanently, and anything lost from the database is gone with it. **How to apply**: no migration and no code path may drop, rewrite or de-duplicate rows in `events`, `raw_spotify`, `gaps` or `poller_runs` without being stated explicitly and loudly. The only deletion in the codebase is the opt-in `raw_spotify` age purge (below), and it is careful never to touch `events`.

## `account_id` on every collected table, composite primary key (2026-08-20)

**Decision**: migration `0005` added `account_id` — the Spotify user id from `GET /v1/me` — to every collected table, with a composite primary key. **Why**: before it, `poller_state` keyed on `key` alone, so connecting a second Spotify account silently destroyed the first one's refresh token and cursors and mixed the two histories with no way to separate them. Given an irreplaceable stream, a silent overwrite is the worst possible failure. `events.id` was deliberately **not** rewritten: the key became `(account_id, id)`, which keeps the `INSERT OR IGNORE` dedup per-account without touching a single existing identifier. A string prefix on the ids was rejected — a delimiter to parse and unusable indexes. **How to apply**: a new query, endpoint or table that forgets the account scope silently mixes two people's history. Full rationale, including the legacy-row adoption transaction, in `docs/accounts.md`.

**Consequence for downstream readers**: `events.id` alone is no longer globally unique.

## `artists` is the one table outside the account partitioning (2026-08-20)

**Decision**: migration `0008` adds `artists (id, name, genres, popularity, followers, fetched_at)` with **no** `account_id`. **Why**: the partitioning rule protects *collected history* — two people's plays must never mix. This is not history: it is public reference data about a Spotify object, identical for every account, keyed by a globally unique id. Partitioning it would refetch the same artist once per connected account for nothing, and reveals nothing about anyone's listening. **How to apply**: `disconnectAccount` must not delete from it (those rows belong to no one), and a genre query joins `artists` on the ids inside `events.payload.artist_ids` — the account scope still comes from `events`, which is where it belongs. An empty `genres` array is a real answer from Spotify and must stay distinguishable from "not fetched yet", which is the **absence** of the row. `popularity` and `followers` stay NULL for rows fetched after the February 2026 API change, which stripped both fields from the artist object (2026-09-28); the columns are kept, not dropped — migrations are append-only and old rows still hold values.

## The `''` global scope (2026-08-20)

Account id `''` (`GLOBAL_SCOPE` in `lib/server/types.ts`) is reserved for app-wide state. The load-bearing one is `ratelimit.limited_until`: Spotify rate-limits per **app** (`client_id`), not per user, so scoping the cooldown per account would let an account switch keep querying during a ban — which only extends it (`lib/server/spotify/api.ts`). Also global: `accounts.active_id`, `notify.*` throttles, `backup.*`, `process.*` lifecycle markers.

## Every account collected; the viewed account is a choice of view (2026-08-20, rev. 2026-12-04)

Since 2026-12-04 every connected account is collected (`docs/accounts.md`, "Every account collected"); `accounts.active_id` is only the default view, used for someone who may read it. The **viewed** account is the one you are looking at (`?account=` on every read endpoint, resolved by `lib/server/access.ts`); looking still changes nothing. **How to apply**: never make collection depend on the pointer again — a round is over `collectionAccounts`; a UI label says "collected" or "reconnect" from the account's own status, never from the pointer.

## `raw_spotify` bodies are content-addressed snapshots since 0009 (2026-11-27)

**Decision**: migration `0009` moves response bodies into `raw_payloads (account_id, sha256, encoding, body, bytes, first_seen_at)`, gzipped, stored once per account and distinct content; `raw_spotify` keeps one row per call and points at it through `payload_sha256`. **Why**: invariant I3 wrote every body verbatim, and `played` refetches the same 50-track buffer every 30 min (no `after` cursor, `collectors.md`), so ~48 near-identical 150-300 KB JSON blobs a day, uncompressed, made `raw_spotify` almost the whole ~1 GB production file (a code estimate). **Measured after the production compaction (the owner, 2026-11-30): 52 MB for one person's history** — the figure to size a multi-account instance with (`docs/accounts.md`). I3 still holds: every call has its row, every distinct body reads back byte for byte (`readRawPayload`, `lib/server/raw-payload.ts`). gzip, not brotli: `insertRaw` runs on the event loop and gzip -9 takes milliseconds. Snapshots are account-partitioned like everything collected; `adoptLegacyRows` moves them with `UPDATE OR IGNORE`. **How to apply**: never read `raw_spotify.payload` directly — three row shapes coexist (inline legacy / snapshot / no body), documented in the migration header. Existing rows are converted by the hand-run `scripts/compact-raw.ts` (`npm run compact:raw`, `make prod-compact-raw`), never by a migration: rewriting 1 GB at boot would outlast the healthcheck. It is read-only by default (measures), `--apply` converts in 200-row transactions (safe with the server up), `--vacuum` must run with the poller stopped (exclusive lock, up to 2x the file free on disk) because SQLite never returns freed pages on its own. Rejected for now: stripping `available_markets` (alters the evidence; compression already takes most of it) and per-track snapshots (only if the measured result is still too big).

`RAW_RETENTION_DAYS` still opts into an hourly age purge (`purgeRawRows`, `lib/server/db.ts`), bounded to 5000 rows per call, followed by a bounded sweep of snapshots no remaining row points at (a snapshot can be shared by an old and a recent call, so never by age). **Why bounded**: it runs synchronously inside a timer of the process that also serves the UI — an unbounded `DELETE` there stalls the event loop, fails the container healthcheck and reads as a 502/404 outage (the PR #8 lesson, see `docs/memory/deployment.md`). Migration `0007` exists solely so that purge and the Database page's age probes hit `idx_raw_fetched_at` instead of walking the payload-heavy table.

## Migrations are append-only and run at every boot (2026-08-20)

Numbered SQL files in `migrations/`, applied by `scripts/migrate.ts`, which is idempotent and is invoked from the container `CMD` on every start. **How to apply**: a schema change is a **new** numbered file. Never edit an existing one — it has already run against the maintainer's production database, and editing it changes nothing there while silently diverging every fresh install. Migration `0004` (collector rename) must run **before** starting a version that expects the new names, or the likes backfill restarts from zero.

## Two backup artefacts, one of which is a secret (2026-08-20)

The `.db` snapshot contains the Spotify **refresh token in clear** and is therefore never downloadable over HTTP: `POST /api/backup` writes it to `BACKUP_DIR` and returns a path, never bytes. The NDJSON export carries `events` only, no secret, and may travel. Snapshots are taken through SQLite's online backup API, not `cp` — a plain copy of a WAL database while the poller writes can produce an unusable file — and land on a **host bind mount** outside the data volume, because a snapshot stored inside the volume it protects dies with it. Rotation happens only **after** a successful write. Restore procedure, including deleting the stale `-wal`/`-shm` files, is in `docs/backup.md`.

**How to apply**: treat `backups/` and any `*.ndjson` like `.env` — both are gitignored, and a `.db` file must never reach a commit, a log, or an HTTP response body.

## Timestamps are UTC in the database, always (2026-08-20)

`ts_utc` is the stored and queried value. `TIMEZONE` (IANA name, default `UTC`) is **display-only** and changes nothing in the database (`3d02cb0`). Do not convert on write.

## `accounts.owner_sub`: whose account it is (2026-12-02)

Migration `0010` adds the Sésame subject of whoever connected each account; NULL means the instance operator's (every account from before, and every account of a token or proxy instance). It belongs to `accounts` only — collected tables stay partitioned by `account_id` alone, and ownership is resolved through the account. **How to apply**: never serve it (`PublicAccount` omits it with the refresh token); write it only through `upsertAccount` after `connectDecision`, and `claimUnownedAccounts` — `docs/accounts.md`, step 1.

## Erasing one account is the one deletion of history (2026-12-05)

`lib/server/forget.ts` deletes everything partitioned by one `account_id` at its owner's typed request (`docs/accounts.md`, step 4; CLAUDE.md). **Traps it handles**: a disconnect also removes the `accounts` row but keeps the data, so a global `forget.pending.<id>` marker is what says "erase"; the deletion runs on the serving event loop, so it goes in 2,000-row batches with a yield between (the `/api/export` lesson); deleted rows stay readable in free pages and in the WAL unless `secure_delete` is on and the WAL is truncated — both done. **How to apply**: a new table with `account_id` joins `FORGET_TABLES` (the test enforces it); nothing automatic ever calls `requestForget`.

