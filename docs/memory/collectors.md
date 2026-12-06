# Collectors and the Spotify API

Read before touching `played` / `liked` / `playback`, Spotify API calls, rate limiting, idempotence or the likes backfill.

## Four collectors, one of which is the critical one (2026-08-20)

| id | Endpoint | Cadence | Role |
|---|---|---|---|
| `played` | `/v1/me/player/recently-played` | 30 min | authoritative history; its last success is what the monitoring alerts on (`observability.md`) |
| `liked` | `/v1/me/tracks` | daily (hourly while backfilling) | liked tracks + paginated initial backfill |
| `playback` | `/v1/me/player` | 15 s playing / 60 s idle | opt-in, adds device/volume/context/completion |
| `artists` | `/v1/artists/{id}` | daily (hourly while a backlog remains) | enrichment only: artist genres for the already-collected history |

`played` is authoritative because it reads Spotify's 50-track buffer and therefore **back-fills across downtime**. `playback` only sees what happens while the process is up, so it complements `played` and can never replace it (`lib/server/collectors/playback.ts`).

## `artists` is an enrichment collector, and the distinction is load-bearing (2026-08-20)

**Decision**: `lib/server/collectors/artists.ts` fetches `GET /v1/artists/{id}` for the artist ids already present in `events.payload.artist_ids` and caches them in `artists` (migration `0008`). It writes **no** `events` row, no alert watches it, and its failure is cosmetic. **Why it exists at all**: Spotify attaches genres to the **artist** object — a play carries track, album and artist ids, never a genre — so no amount of collected history can answer "what kind of music" without this second call. **How to apply**: keep it last in the startup stagger and bounded (100 artists per run, 400 ms apart); the rate limit is per app, so an enrichment run that eats it costs `played` the window that actually matters. It needs no OAuth scope — `/v1/artists` is public catalogue data — so it never triggers the reconnection banner.

**One request per artist since 2026-09-28, and not by choice**: Spotify removed the bulk `GET /v1/artists?ids=` for Development Mode apps in the February 2026 Web API change (existing apps migrated 2026-03-09), so every run of the 50-id version failed on its first request and the genre panel never filled. Genres cannot come from the plays themselves — a play's track, album and simplified artists carry none. Each artist is upserted as soon as it is answered, so a 429 mid-run keeps what was paid for. The per-artist code was only tested against a mocked Spotify; check the first real run's `poller_runs` row and the Listening page's coverage line.

**Ids Spotify answers 404 (or `null`) for get a cache row anyway**, with `name` NULL. Without that placeholder the id is forever "not fetched yet" and every run re-requests it: a backlog that cannot drain. Same reasoning as any negative cache — the absence of a row means "unknown", never "unknowable".

## Collector ids are `played`/`liked`, and `A`/`B` still resolve (2026-08-20)

**Decision** (`2266734`): the collectors were renamed from `A`/`B` to what they collect, and the same id is used in the URL, the CLI, the Makefile, the UI and every database row. The old letters are still accepted by `/api/run` and `run-once.ts`, and `SCHEDULE_A_MINUTES`/`SCHEDULE_B_HOURS` are still read as fallbacks in `lib/server/scheduler.ts`. **Why the fallbacks stay**: an already-installed systemd unit or a `.env` written before the rename must not silently fall back to defaults. **How to apply**: do not remove the aliases as dead code; the maintainer's own install is the thing they protect.

## No `after` parameter on recently-played — deliberate (2026-08-20)

**Decision**: `collectRecentlyPlayed` refetches the last 50 on every run and lets `INSERT OR IGNORE` sort it out; `played.last_played_at` is used **only** for gap detection, never to build the request (`lib/server/collectors/recently-played.ts`, spec §5). **Why**: a cursor that drifts or is corrupted silently stops collecting, and the data it would skip is unrecoverable. Refetching is cheap and idempotent (invariant I2). **How to apply**: an optimisation that passes `after=` to reduce payload size trades an unrecoverable failure mode for a negligible saving — do not propose it again.

## 429 is never retried in the same run (2026-08-20)

**Decision**: on a `429`, the `Retry-After` cooldown is **persisted** to `poller_state` and the run aborts; subsequent runs check the cooldown before any call (`lib/server/spotify/api.ts`). Network errors and 5xx get a **bounded** back-off (3 retries) so every call terminates in finite time. **Why persisted rather than in-process**: the poller is driven by short repeated runs, not a long-lived request loop, so a memory-only cooldown dies with the process. Querying during an active ban counts against the app and can extend it. `noteRateLimit` never shortens a cooldown already in progress. An isolated `401` gets exactly one token refresh and one retry; a refresh-token failure raises `AuthError` — loud, immediate: an ntfy alert and the account marked revoked (`temoin_account_connected` 0).

## The raw layer is written before parsing — except in playback (2026-08-20)

Invariant I3: every attempt writes its `raw_spotify` row before anything is parsed, so the evidence survives a parsing bug. The `playback` collector deliberately departs: it passes `logRaw:false` and writes a raw row only on **state changes** and errors, because polling every 15 s would otherwise mean ~5760 blobs a day. I3's intent is preserved — every transition is recorded, and the derived data is built from transitions. Same reasoning for `playback_samples` rows; the open session's aggregates are `UPDATE`d on every tick, so nothing is lost.

## "Played in full" is inferred, not reported (2026-08-20)

Spotify exposes no completion field. It is estimated by sampling `progress_ms`, accurate to about one polling interval. Seeking makes progress non-monotonic, so completion is computed from the **furthest point reached**, never the last value read. A return to ~0 counts as a replay only when the previous maximum had passed `NEAR_END_RATIO`, so a rewind does not fabricate a second listen. `SEEK_TOLERANCE_MS` (5 s) separates a seek from ordinary playback. **How to apply**: anywhere this number surfaces in the UI it must be marked as an estimate (`PRODUCT.md`: honest about what is inferred). Whether the heuristic actually holds is open test 7 in `docs/findings.md`.

## Playback sessions are never written into `events` (2026-08-20)

**Decision**: results land in `playback_sessions` and `playback_samples`; no `events` row is created or mutated. **Why**: `played` writes its own listen rows up to 30 min later keyed on `played_at`, and whether `played_at` marks the start or the end of a track is still unanswered (`docs/findings.md`, test 1). Writing both would risk double-counting an irreplaceable history. A session carries a best-effort `event_id` link, filled in after a `played` run; `NULL` is a **normal** outcome, not a bug.

## Playback requires the in-process scheduler (2026-08-20)

`PLAYBACK_ENABLED=1` does nothing without `SCHEDULE_ENABLED=1`: sub-minute polling cannot be driven by a systemd timer, and one process spawn per tick would be absurd. The server logs that playback stays off rather than failing silently (`instrumentation.ts`). The ticker re-arms a `setTimeout` after each tick instead of using `setInterval` — that is what lets the cadence drop to 60 s when idle, and it makes overlapping ticks structurally impossible, so unlike the two collectors it needs no anti-overlap lock. It also needs the `user-read-playback-state` scope; enabling it raises the scope banner until the account is reconnected (`docs/memory/auth.md`).

## Cadences are read from the database, not from process uptime (2026-08-20)

The scheduler reads `liked.last_success_at` rather than counting hours since boot, so a container that restarts often does not make the daily cadence drift. While the backfill is unfinished, `liked` runs at **every** hourly check to advance it in bounded batches. `played`'s first run is ~15 s after startup, so a crash-loop shows up immediately in `poller_runs` and a restart never costs more than one 30-minute window. Details in `docs/scheduling.md`.

## Playback's cadence is adaptive (direction 2026-11-30, built 2026-12-04)

**Decision** (the owner's ideas, `lib/server/playback-cadence.ts`, per account): 30 s while playing (was 15 — completion accuracy is now ~30 s, accepted) and for the first `PLAYBACK_IDLE_AFTER` idle polls; then 60 s doubling at each idle poll up to 300 s, or up to 1800 s in the account's **quiet hours** — the hours of the week with no play in its last eight weeks (`quietHours`, read daily through `listenTimesSince`, none before two weeks of history, one play enough to make an hour busy). **Wake-ups** reset the idle streak and poll at once: a `played` round that finds a play in the last 20 min (free, the strongest signal) and a visit to the app (weak — browsing is not listening — so at most once per 10 min per account). **Why losing reactivity is acceptable**: playback is not custodial; `played` back-fills the history, a late wake-up only loses the first minutes' device/completion detail. **Cost**, for three hours of listening a day: ~360 calls playing plus a few hundred idle, against ~2,000 before. **Traps**: the ticker's handle lives on `globalThis.__temoinPlayback`, because instrumentation and the routes/layout may be separate module instances under Next — a module variable would not be shared; the "fresh" threshold of playback on Now is 1.5 × the quiet ceiling, or a deliberate 30-min wait would read as stale. **How to apply**: a new wake signal goes through `wakePlayback(accountId, why)`; the cadence shown (Now, `temoin_playback_poll_interval_seconds`) is the one chosen, never a configured constant.

## Every account is collected, one round at a time (2026-12-04)

**Decision** (`docs/accounts.md`, step 3): a collector runs as a round over every connected account (`runRound`, `lib/server/run-core.ts`), sequentially and `ROUND_SPACING_MS` (3 s) apart, because Spotify's rate limit is per app — five back-to-back requests share one rolling window, and a 429 met by one account must stop the next through the persisted cooldown, not be hammered. Revoked accounts stay in the round: their run retries the token once, and `getAccessToken` un-flags an account whose token works again — so a refusal Spotify takes back never silently ends an account's collection, at the cost of one token request per run. The playback ticker keeps a state per account and sleeps until the earliest next poll. **How to apply**: a new collector goes through `runRound` with a per-account `due`; per-account state stays in the account's scope; a new alert passes the account as `notifyOnce`'s scope (`observability.md`).

