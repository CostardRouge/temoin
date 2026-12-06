# Témoin — continuous listening-history collection

*Formerly spotify-poller: the product took its name on 2026-11-27, and the
repository, image, domain and Sésame app followed. The data volume
(`spotify-poller-data`), the database file (`life-events.db`) and the bare-metal
paths and unit names keep the old name on purpose: renaming them would strand
an existing install's history.*

**[Showcase / screenshots →](https://costardrouge.github.io/temoin/)**

Continuously and unattended, collects the listening history (and likes) of a
personal Spotify account into a local SQLite database. See the spec for the
why; the gist: the Spotify API only exposes the **last 50 tracks**, so any
period not collected in time is lost forever.

A Next.js dashboard sits on top — the custody report: is collection still
alive, and did I lose anything, answerable in under two seconds, from a
phone (`PRODUCT.md`).

**What stays critical whatever the deployment mode**: something outside the
process that alerts on *silence*. Here that is a Prometheus scraping
`/api/metrics` and a Grafana alerting when an account's `played` stops
succeeding (see "Prometheus metrics" below). The UPS protects against power
loss, nothing else. ISP outage, reboot without a clean restart, full disk,
silent process crash: only a monitor that notices what *stopped* makes those
loud — and only if it runs on another machine, for the ones that take the
whole host down. (`WATCHDOG_URL`, a dead man's switch pinged by each
successful run, did this job until 4.0.0 and was removed.)

Two things it is worth being precise about, because both are easy to
over-trust:

- **the Docker `HEALTHCHECK` does not restart anything.** Under plain Compose
  (as opposed to Swarm), an `unhealthy` container just stays `unhealthy` — the
  status is reported, not acted upon. It is a diagnosis, not a cure; add a
  companion `autoheal` container if you want the cure.
- **ntfy cannot detect silence.** It is a push channel: it only delivers
  messages something chose to send, so a dead poller sends nothing and your
  phone stays quiet. ntfy carries what is *actionable* (see below); detecting
  silence is a different job. See `lib/server/notify.ts`.

## Stack

- **Next.js 16** (App Router), API routes under `app/api/*`, route-group
  layouts (`app/(dashboard)/layout.tsx` is the sidebar app shell).
- **Tailwind CSS 4**, on top of a small set of CSS custom properties (paper
  background, one accent, status colour always paired with a word —
  `app/globals.css`, `PRODUCT.md`).
- **JWT sessions** (`jose`, HS256): `/login` checks `ADMIN_TOKEN` once, mints a
  signed `sp_session` cookie; `proxy.ts` gates every page and admin route on it
  (or on the reverse-proxy header, in `AUTH_MODE=proxy`).
- **better-sqlite3**, unchanged from before the migration — the poller's
  business logic (collectors, scheduler, rate-limit handling, backup/export)
  lives in `lib/server/`, organised as nested modules (`lib/server/spotify/`,
  `lib/server/collectors/`) rather than one flat directory.
- Operational CLI scripts (`scripts/migrate.ts`, `run-once.ts`, `backup.ts`,
  `export.ts`, `import.ts`) run directly against the TypeScript source via
  `tsx` — no separate build step, same commands work in Docker, bare metal and
  CI.

## The collectors

Named after what they collect — the same id is used in the URL, the CLI, the
Makefile, the UI buttons and every database row:

| id | Source | Cadence | Role |
|---|---|---|---|
| `played` | `GET /v1/me/player/recently-played` | every 30 min | the critical one: Spotify only keeps the **last 50** tracks, and its last success is what the monitoring watches |
| `liked` | `GET /v1/me/tracks` | daily (hourly while the backfill is running) | liked tracks, plus the paginated initial backfill |
| `artists` | `GET /v1/artists/{id}` | daily (hourly while a backlog remains) | **enrichment, not history**: genres of the artists already collected, so the Listening page can answer "what kind of music, and when" |

`playback` is a fourth, opt-in collector with its own section further down.

`artists` is the odd one out and is meant to be: it writes no `events` row, it
guards nothing, no alert watches it, and a failed run costs nothing but
a stale genre breakdown. It exists because Spotify attaches genres to the
**artist** object and never to a play, so the collected history alone can never
say what kind of music was playing. It needs no extra OAuth scope (`/v1/artists`
is public catalogue data), and it looks up at most 100 artists per run, one
paced request each (Spotify removed the 50-at-a-time bulk endpoint for
Development Mode apps in February 2026), so it never eats the app-wide rate
limit the history collectors depend on. Results land in the `artists` table
(migration `0008`), the one table deliberately not partitioned by account —
the reason is written at the top of the migration.

```bash
curl -X POST "http://127.0.0.1:3000/api/run?collector=played" -b "sp_session=<cookie>"
make run-played        # same thing through the dev container
```

These ids replace the former `A` (= `played`) and `B` (= `liked`). The old
letters are still accepted by `/api/run` and `run-once.ts` so an
already-installed systemd unit keeps working, but everything now displays and
documents the explicit names. Existing databases are converted by
`migrations/0004_collector_names.sql` — run `make migrate` (or `make
prod-migrate`) **before** starting the new version, otherwise the likes
backfill restarts from zero.

## Recommended deployment: Docker (Spotify Calendar conventions)

```bash
make init          # creates .env from .env.example + builds the dev image
# edit .env: SPOTIFY_CLIENT_ID/SECRET, SPOTIFY_REDIRECT_URI, ADMIN_TOKEN, JWT_SECRET, METRICS_TOKEN
make up            # starts the dev stack (http://127.0.0.1:3000)
make logs
```

Then open http://127.0.0.1:3000, sign in with the `ADMIN_TOKEN` (`/login`) and,
from **Accounts**, click **"Connect Spotify"**: the refresh token is stored in
the database (`accounts` table, on the data volume), so the throwaway script is
no longer needed. The `SPOTIFY_REFRESH_TOKEN` fallback in `.env` is still
supported (`scripts/get-refresh-token.mjs`) and is adopted into `accounts` on
first use.

Connecting a **different** Spotify account later is safe: it creates a new
scope and never overwrites the first one's data, cursors or token. See
`docs/accounts.md`.

### Home Lab (OptiPlex)

The image is built and published to GHCR by
`.github/workflows/docker-build.yml` on every push to `main` — same scheme as
the Spotify Calendar (moving `main`/`latest` tags + immutable `sha-<short>`
for rollback, optional Watchtower redeployment).

```bash
make prod-pull && make prod-up     # or: make prod-deploy
make prod-logs
make prod-run-played               # manual run of the 'played' collector
```

Non-negotiable points, wired into `docker-compose.prod.yml`:

- **the SQLite database lives on the named volume `spotify-poller-data`** —
  never in the container's writable layer: the data is irreplaceable and must
  be included in the host's backups. It keeps the old name: Docker cannot
  rename a volume, and a new name would start empty;
- **no secret in the image** — everything comes from `.env` via `env_file` at
  launch time;
- **container-internal scheduling** (`SCHEDULE_ENABLED=1`): `played` every
  30 min, `liked` daily, started from `instrumentation.ts` when the Next.js
  server boots. Decision and alternatives: `docs/scheduling.md`;
- Docker healthcheck on `/api/health`, complementing the external monitoring (`/api/metrics`).

### If the UI answers 502 (then 404 on refresh, then recovers)

That sequence is the signature of the container leaving the reverse proxy's
rotation: 502 while the router still points at a dead/stalled origin, 404 once
the proxy drops an unhealthy container entirely (Traefik's docker provider
does), recovery once a probe succeeds again. Two distinct causes, two places
to look:

1. **The process died.** The next start announces itself on ntfy and in
   `docker logs` with the previous run's cause — a clean stop (deploy,
   `docker stop`), a crash (with the exception), or an *unclean exit*, which
   is a SIGKILL: kernel OOM-killer, power loss. For OOM verdicts, the evidence
   is on the **host**: `dmesg -T | grep -i 'killed process'`. Restart history:
   `docker inspect --format '{{.RestartCount}} {{.State.StartedAt}}' temoin`.
2. **The process stalled** long enough to fail the healthcheck's full retry
   budget without dying (the `/api/export` case, fixed in PR #8). The probe now
   tolerates 10 s stalls and only evicts after ~2.5 min of consecutive
   failures, because for a single-instance origin eviction *is* the outage.
3. **The process was aborted from below JavaScript.** A native assertion (an
   `Assertion failed: … ----- Native stack trace -----` block in `docker logs`,
   just above the next boot's startup lines) means Node itself or a native
   addon died — no JS handler can catch it, so the boot report files it under
   *unclean exit*. This is what a bad Node × better-sqlite3 combination looks
   like, which is why the Dockerfile pins Node to an exact version: node
   24.19.0 shipped exactly such a regression (nodejs/node#63642).

### Makefile targets

`make help` lists everything — same conventions as the Spotify Calendar
(`init/build/up/start/stop/down/restart/reset/logs/shell`, `prod-*`), plus the
poller operations: `migrate`, `run-played`, `run-liked`, `backup`, `export`,
`import` (and their `prod-` variants).

## Dashboard

Served by the Next.js app, behind the JWT session gate (`proxy.ts`). Minimal,
paper-styled, designed to verify collection (`PRODUCT.md` — instrument,
honest, quiet):

- **Dashboard** (`/`) — freshness of `played`/`liked` (and `playback` when
  enabled), the scope banner (missing OAuth scopes), the rate-limit banner,
  manual collector triggers, maintenance actions (backup, export), the five
  most recent runs, event counts by type;
- **System — Accounts** (`/system/accounts`) — Spotify account connection (Authorization Code
  flow, spec §7 — stable token stored in the `accounts` table), **Connect**,
  and per-account **Activate**/**Disconnect**;
- **Library — Plays** (`/library/plays`) — browsing of all collected events: type filter,
  title/artist search, date bounds, sort order, pagination, filtered NDJSON
  export, and a per-row payload inspector (native dialog);
- **Library — Trends** (`/library/trends`, where Library lands) — what the collected history says about the
  listening itself: hour of the day, day of the week, week × hour, month of the
  year, day of the month, year, a month-by-month and day-by-day timeline, top
  artists/tracks/albums, genres (overall and per part of the day), inferred
  sessions, streaks, first-time artists, repetition, likes and their latency
  from the first collected listen. **Every chart is a filter**: clicking a bar,
  a heatmap cell, a calendar square or a ranked row adds that value to the query
  string and every other chart redraws inside it, so the axes cross —
  *Sunday nights*, *techno in the morning*, *this artist by month*. Plain links
  and a GET form: no client JavaScript, bookmarkable, and the same numbers are
  served as JSON by `/api/listening` for the same query string;
- **Journal** (`/journal`) — every collection attempt (`poller_runs`) and
  every declared gap (`gaps`) in one thread, by local day, filterable by
  collector or down to gaps alone, with the last 7 days' counts and the stored
  volumes beside it (custody, as opposed to the listening statistics above).
  `/runs`, `/gaps` and `/stats` redirect here;
- **System — Server** (`/system/server`) — the instrument: database and disk,
  backups and metrics, the connected accounts, and the server configuration
  read-out; beside it **Storage** (`/system/storage`), **Admin**
  (`/system/admin`) and **Your data** (`/system/your-data`). `/system` lands on
  the first of these views the person may open, and the old `/accounts`,
  `/database`, `/admin` and `/your-data` addresses redirect, query string
  included;
- **Library — Sessions** (`/library/sessions`) — playback sessions; always in
  the navigation, and the page itself explains how to enable the collector
  when it is off. The old `/events`, `/listening` and `/playback` addresses
  redirect to these three, query string included.

Around the pages, the app shell carries the rest of the operator surface:

- a **sidebar** with five places in three groups (Watch: Now, Trace, Journal;
  History: Library = Trends, Plays, Sessions; Instrument: System = Server,
  Accounts, Storage), the health voyant with its word, a "Jump to…" field for
  the palette, and a **now-playing widget** while the playback collector
  observes a listen;
- an **account menu** (the button at the foot of the sidebar, the round button
  in a phone's header): the viewed account (looking is not collecting — it
  only changes `?account=`), theme, NDJSON export, backup, keyboard shortcuts,
  System with what is left to set up, version, sign out;
- a **command palette** on <kbd>⌘K</kbd> — sections and actions, searchable;
  plus global shortcuts: <kbd>1</kbd>…<kbd>9</kbd> and <kbd>0</kbd> jump to a
  section, <kbd>/</kbd> focuses the events search, <kbd>T</kbd> cycles the
  theme, <kbd>R</kbd> refreshes, <kbd>?</kbd> shows the shortcut list, and
  <kbd>Esc</kbd> closes any overlay;
- on phones a **bottom tab bar** (Now, Trace, Library, Journal) and the account
  menu as a sheet — every operator action stays reachable on a 360 px screen
  (PRODUCT.md).

`AUTH_MODE=token` (default): sign in once at `/login` with `ADMIN_TOKEN`; a
signed JWT cookie (`JWT_SECRET`) carries the session for 30 days.
`AUTH_MODE=sesame`: a signed-out visit goes straight to Sésame (the owner's
OpenID Connect provider), which opens the same session; no token exists. Behind an
authenticating reverse proxy, set `AUTH_MODE=proxy` and the sign-in screen is
skipped — see **Authentication** below.

Every timestamp is stored and queried in UTC (`ts_utc`) — the `TIMEZONE` env
var (IANA name, e.g. `Europe/Paris`, defaults to `UTC`) only controls how the
dashboard *displays* them; it changes nothing in the database.

## Endpoints

| Route | Auth | Role |
|---|---|---|
| `GET /api/health` | — | liveness only: `{status, auth_mode}` |
| `GET /api/status` | session | last success, counters, accounts, rate limit, scheduler, display timezone |
| `GET /api/spotify/login` | session | starts the Spotify OAuth connection flow |
| `GET /api/spotify/callback` | state cookie | Spotify return, stores the refresh token |
| `GET /auth/login`, `GET /auth/callback` | same | pre-Next.js aliases of the two above — an already-registered Redirect URI keeps working |
| `POST /api/run?collector=played\|liked\|playback\|artists[&account=]` | session | manual trigger for one of your accounts (the one viewed by default; idempotent) |
| `GET /api/stats` | session | volumes, gaps, last 20 runs |
| `GET /api/listening` | session | listening statistics — same filter vocabulary as the page: `type`, `from`, `to`, `q`, `artist`, `album`, `track`, `genre`, `context`, `hour`, `weekday`, `mday`, `month`, `year` |
| `GET /api/events` | session | pagination + `type`, `q`, `from`, `to`, `order` filters |
| `GET /api/playback` | session | playback sessions, pagination + `from`, `to` |
| `GET /api/runs`, `GET /api/gaps` | session | paginated logs |
| `GET /api/accounts` | session | connected accounts (never their tokens) |
| `POST /api/accounts/disconnect?id=` | session | forget an account's token — its data is kept |
| `GET /api/export` | session | NDJSON export of the events — no secret inside |
| `POST /api/backup` | session | writes a `.db` snapshot to `BACKUP_DIR` (not downloadable) |
| `POST /api/auth/login` | — | checks `ADMIN_TOKEN`, mints the JWT session cookie |
| `POST /api/auth/logout` | — | clears the session cookie |

Every read endpoint accepts `?account=<spotify-user-id>` — one of your own
accounts under Sésame — and defaults to your first account. Every connected
account is collected, each on its own schedule.

### Reconnecting and disconnecting

**Reconnect** is just `/api/spotify/login` again (the **Connect Spotify**
button on `/system/accounts`): the authorize URL carries `show_dialog=true`, so
Spotify re-shows the consent screen and signing back in as the same account
overwrites its grant. That matters because Spotify otherwise keeps honouring
the existing grant silently — a scope added later would never be requested,
and the newly scoped endpoint would simply start answering `403`.

The dashboard compares the scopes an account actually granted
(`accounts.scope`) against what the current configuration requires, and raises
a banner naming the missing one. `unknown` means the grant was never recorded
— an account adopted from a legacy token — in which case reconnecting is the
only way to be sure.

**Disconnect** (`POST /api/accounts/disconnect?id=`) drops the account row and
its token. Everything it collected is **kept**, and so are its cursors, so
reconnecting the same Spotify id resumes instead of replaying the whole liked
backfill. Two caveats it reports rather than hides:

- if `SPOTIFY_REFRESH_TOKEN` is set, the next run re-bootstraps an account from
  it — the response says so (`env_fallback_active`);
- Spotify has no revocation endpoint. Withdrawing access for good is done by
  the user at [spotify.com/account/apps](https://www.spotify.com/account/apps/).

## Playback collector (opt-in)

Off by default. `PLAYBACK_ENABLED=1` turns on a third collector that polls
`GET /me/player` for every connected account, each at its own adaptive cadence
(`lib/server/playback-cadence.ts`):

- every 30 s while something plays (`PLAYBACK_POLL_SECONDS`), and for the first
  four idle polls (`PLAYBACK_IDLE_AFTER`);
- then every 60 s (`PLAYBACK_IDLE_POLL_SECONDS`), doubling at each idle poll up
  to 5 min (`PLAYBACK_IDLE_MAX_SECONDS`);
- up to 30 min (`PLAYBACK_QUIET_MAX_SECONDS`) in an account's **quiet hours**:
  the hours of the week that carried no play in its last eight weeks of
  history (none until two weeks of history exist);
- polled at once and fast again when a `played` run finds a play in the last
  20 minutes, or when its owner opens Témoin (at most once per 10 minutes).

The Now page shows the cadence chosen and why; `/api/metrics` carries it as
`temoin_playback_poll_interval_seconds`. A late wake-up loses only the device
and completion detail of a session's first minutes: `played` still collects
every play.

It **complements** `played`, it does not replace it. `played` remains the
authoritative history: it reads Spotify's 50-track buffer and therefore
back-fills across downtime, whereas the playback ticker only sees what happens
while the process is running. What it adds is everything `recently-played`
cannot tell you: **which device**, **what volume**, which playlist the track
came from, shuffle/repeat state, private-session flag, and whether the track
was **finished or skipped**.

Two things to know about the data:

- *"Played in full"* is not a field Spotify exposes — it is inferred by
  sampling `progress_ms`, so it is an estimate accurate to about one polling
  interval — 30 s by default. Seeking makes progress non-monotonic, so completion is computed
  from the **furthest point reached**, never the last value read. A return to
  ~0 counts as a replay only when the previous maximum had reached the end, so
  a rewind does not fabricate a second listen.
- Results land in `playback_sessions` (one row per listen) and
  `playback_samples` (a transition log), both partitioned by `account_id` like
  every other table. They are **not** written into `events`: `played` writes
  its listen rows up to 30 min later keyed on `played_at`, and whether
  `played_at` marks the start or the end of a track is still an open question
  (`docs/findings.md`). A session carries a best-effort `event_id` link
  instead, filled in after a `played` run — `NULL` is a normal outcome, and no
  `events` row is ever mutated.

It requires `SCHEDULE_ENABLED=1`: sub-minute polling cannot be driven by a
systemd timer, so bare-metal installs do not get playback (the server logs this
at startup rather than failing silently). It also requires the
`user-read-playback-state` scope — after enabling it, the dashboard raises the
scope banner until you reconnect.

`GET /api/health` is deliberately almost empty. It used to return the collector
timestamps and the per-type event counters while being public — enough to leak
listening volume and activity windows to anyone who could reach the port. That
detail lives on `/api/status`, behind the session gate; the Docker healthcheck
only ever needed liveness.

### Authentication

`AUTH_MODE=token` (default) — sign in once at `/login` with `ADMIN_TOKEN`; a
JWT session cookie (`JWT_SECRET`, HS256, 30-day expiry) then gates every page
and admin route (`proxy.ts`). Deliberately two separate secrets: `ADMIN_TOKEN`
is the login password, `JWT_SECRET` signs the session it unlocks — a leaked
cookie must not also leak (or let you derive) the password.

`AUTH_MODE=sesame` — a signed-out visit goes straight to the owner's OpenID
Connect provider (`costardrouge/sesame`), which opens the same JWT session; no
`ADMIN_TOKEN` exists. `/login` only shows itself after a sign-out or when
Sésame refused or failed, with « Sign in with Sésame » to try again. Set `SESAME_ISSUER`, `SESAME_CLIENT_ID` and
`SESAME_CLIENT_SECRET` from the app `temoin` in Sésame, whose redirect
is `<this origin>/api/auth/sesame/callback`; who may sign in is decided there.
The session names the person (their Sésame subject) and their **role**, read
from the ID token's `role` claim: declare `admin` and `user` on the app
`temoin` in Sésame and give yourself `admin` (`member add temoin <email>
--role admin`); anyone else, or anyone without a role, is `user`. Each
connected Spotify account records who connected it; your accounts from before
are yours at your first sign-in as `admin`. Everyone reads only their own
accounts' history — the admin too; only the admin reaches System, Storage,
the backups and the Run buttons. A session lasts a day under Sésame, so a role
change or a removal reaches Témoin within a day (Sésame usually signs you back
in without a click).

`AUTH_MODE=proxy` — your reverse proxy authenticates (Cloudflare Access,
Traefik basic auth…) and the sign-in screen is skipped entirely. Set
`PROXY_AUTH_HEADER` (e.g. `Cf-Access-Authenticated-User-Email`) so a request
that reaches the origin **directly**, bypassing the proxy, is still rejected;
without it every request that reaches the process is trusted, and the server
says so loudly at startup.

## Notifications

Two jobs, deliberately separate:

- **Silence** — a collection that stopped happening — is caught outside the
  process: a Prometheus reads `/api/metrics` and a Grafana alerts (section
  "Prometheus metrics"). `WATCHDOG_URL`, the dead man's switch that did this
  until 4.0.0, is no longer read.
- **`NTFY_URL`** (`lib/server/notify.ts`) — actionable alerts: revoked token (*reconnect the account*,
  high priority, tapping the notification opens the dashboard), failed run,
  failed backup, detected gap. Each kind is throttled to one message per
  `NTFY_THROTTLE_HOURS` (default 6) — a revoked token would otherwise notify
  every 30 minutes — and an all-clear follows the recovery.

The server also announces every start (`lib/server/lifecycle.ts`), labelled
with how the *previous* run ended: a clean stop (docker stop, redeploy) at
`min` priority, a crash with the exception's own message, or an **unclean
exit** — no signal seen, no crash recorded — which means OOM-kill, SIGKILL or
power loss, reported with the last known timestamp and memory footprint. A
restart you didn't order stops being a mystery.

## Prometheus metrics

`GET /api/metrics` serves collection health in Prometheus' text format, for a
Prometheus + Grafana that alerts on it (the owner's homelab does). Set
**`METRICS_TOKEN`** to a long random string and give Prometheus the same value
as a bearer token; while it is unset the endpoint answers 404.

```yaml
scrape_configs:
  - job_name: temoin
    authorization:
      credentials_file: /etc/prometheus/temoin-metrics-token
    static_configs:
      - targets: [temoin:3000]
```

What it says: the accounts and whether their token still works, each
collector's last success and last run status, runs and Spotify requests by
HTTP status over the last 24 hours, the 429 cooldown, declared gaps, the last
backup and the database's size (`lib/server/metrics.ts` has the list). What it
never says: a track, a play count, an hour of listening. Accounts carry an
opaque label, the first 8 hex characters of the SHA-256 of their Spotify id.

Alerts worth writing on it: `time() - temoin_collector_last_success_timestamp_seconds{collector="played"} > 3600`
(collection has stopped), `temoin_account_connected == 0` (reconnect the
account), `temoin_rate_limited == 1` for more than two hours, and
`delta(temoin_gaps[1h]) > 0` (history lost for good; a gauge, hence `delta`).

## Backup and export

`make backups-dir` once, then `BACKUP_ENABLED=1` for a daily snapshot.

- **`.db` snapshot** (`make prod-backup`, `POST /api/backup`): the whole
  database, taken through SQLite's online backup API — consistent in WAL mode,
  no service interruption. Lands on the `./backups` host bind mount, outside
  the data volume. **It contains the Spotify refresh token in clear**, so it is
  never downloadable over HTTP.
- **NDJSON export** (`make prod-export`, `GET /api/export`): the events only,
  no secret, restorable with `make prod-import FILE=…`.

Full rationale, restore procedures and off-site advice: `docs/backup.md`.

## Rate limit & API resilience (carried over from the Spotify Calendar)

- **bounded** retry (exponential backoff) on network errors and 5xx — every
  call terminates in finite time;
- `429`: never retried within the same run; the `Retry-After` cooldown is
  **persisted** (`poller_state`) and subsequent runs abstain while it lasts —
  querying during a ban extends it;
- every attempt writes its `raw_spotify` row before any parsing (I3). That
  archive is kept forever by default; on a long-running install it is the main
  thing making the database grow — set `RAW_RETENTION_DAYS` to age it out
  (hourly purge, bounded batches; `events` is never touched);
- isolated `401`: one token refresh, then a single retry;
- refresh-token failure: `AuthError`, loud: an ntfy alert, and the account
  marked revoked (`temoin_account_connected` 0 for the monitoring).

## Bare-metal alternative: systemd (legacy mode)

<details>
<summary>Deploying directly on the OptiPlex without Docker (expanded)</summary>

### Prerequisites

```bash
node --version   # Node 22+ (`engines`); the container and CI run 24.18.0 (`.nvmrc`)
sudo apt install -y build-essential python3   # better-sqlite3 compiles at install time
```

### Installation

```bash
sudo mkdir -p /opt/spotify-poller/data
sudo useradd --system --home /opt/spotify-poller --shell /usr/sbin/nologin poller
sudo chown -R poller:poller /opt/spotify-poller

cd /opt/spotify-poller
npm install
npm run build     # next build — required before the systemd services start

cp .env.example .env
chmod 600 .env
sudo chown poller:poller .env
sudo -u poller npm run migrate
```

### Systemd

The units and `/opt/spotify-poller` keep the project's old name on purpose.
Renamed units would not replace the ones an existing install already enabled:
both sets of timers would fire, and units pointing at a new folder would not
find the database. A fresh install loses nothing by the old name.

```bash
sudo cp systemd/*.service systemd/*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now spotify-poller-played.timer
sudo systemctl enable --now spotify-poller-liked.timer
sudo systemctl enable --now spotify-poller-api.service
```

Upgrading an install that predates the collector rename: the units were called
`spotify-poller-a.*` / `spotify-poller-b.*`. Disable them before enabling the
new ones, otherwise both fire and collection runs twice (harmless for the data
thanks to I2, just wasted API calls):

```bash
sudo systemctl disable --now spotify-poller-a.timer spotify-poller-b.timer
sudo rm /etc/systemd/system/spotify-poller-[ab].{service,timer}
sudo systemctl daemon-reload
```

On bare metal, leave `SCHEDULE_ENABLED` unset: the systemd timers drive
`scripts/run-once.ts`, never two schedulers in parallel (`docs/scheduling.md`).

`Persistent=true` on the timers guarantees that a run missed during a restart
is caught up as soon as the machine comes back.

### Self-host security

- dedicated system service (`poller`), unprivileged, no shell;
- `ProtectSystem=strict` + `ReadWritePaths` restricted to `data/`;
- `.env` at `600`, never committed.

</details>

## Acceptance tests

Unit tests first: `npm test` runs Node's own test runner through `tsx` over
`tests/` — pure server logic (query parsing, the local-clock arithmetic, the
backup rotation, the Listening filter) and the insert invariant on an
in-memory SQLite database with the migrations applied. CI runs it with lint,
typecheck and build on every pull request. The round-trips below check what
those cannot: a real account, a real run, a real file.

```bash
# Idempotence (I2): replay 'played' twice in a row (through the dashboard's
# session cookie, or curl -b/-c against /api/auth/login)
curl -c cookies.txt -X POST "http://127.0.0.1:3000/api/auth/login" \
  -H "Content-Type: application/json" -d "{\"token\":\"$ADMIN_TOKEN\"}"
curl -b cookies.txt -X POST "http://127.0.0.1:3000/api/run?collector=played"
# -> inserted > 0, then replay: inserted: 0

# Silence: stop the service, wait for Grafana's "A metrics source is down"
# (5 min), or stop only the scheduler and wait for "Témoin stopped collecting" (1 h)
make down   # (or systemctl stop spotify-poller-played.timer)

# Reboot resilience: sudo reboot, then check
docker ps            # restart: unless-stopped must have brought the container back
make prod-logs       # first 'played' run ~15 s after startup

# No overwrite when switching account: note the counts, connect a SECOND
# Spotify account from /accounts, then check the first one is intact
curl -s -b cookies.txt "http://127.0.0.1:3000/api/accounts"
# -> both accounts listed, each with its own event count

# Backup / restore round-trip
make prod-backup
make prod-export > /tmp/events.ndjson
grep -c refresh /tmp/events.ndjson    # -> 0: the export carries no secret
make prod-import FILE=/tmp/events.ndjson
# -> "0 inserted, N already present": the import is idempotent
```

## Likes backfill

The dashboard's "Run liked" button (`/`, or `make run-liked`), to be re-run
until `note: "backfill complete"` — or just let the daily cadence finish (while
the backfill is in progress, the scheduler runs `liked` every hour in bounded
batches).

## The 5 empirical tests

`docs/findings.md` — unchanged, independent of the infrastructure. Test 2
(offline) remains the most important.

## Showcase (GitHub Pages)

`.github/workflows/pages.yml` builds the app, seeds fixture data
(`scripts/seed-demo.ts` — no real Spotify account involved), captures real
screenshots with Playwright (`scripts/showcase-screenshots.mjs`) and deploys
`showcase/index.html` to GitHub Pages on every push to `main`. One-time repo
setup: **Settings → Pages → Source: "GitHub Actions"**. The page carries its
own legal notice (publisher, host, audience measurement), a canonical address
and link-preview tags pointing at the dashboard screenshot.

**The showcase is measured; the app is not.** Its visits are counted with the
owner's self-hosted Umami (`insight.steevepommier.com`): no cookie, no event,
no personal data, the IP not stored, counted only on `costardrouge.github.io`.
A small loader in the page's `<head>` loads nothing for a visitor who sends Do
Not Track or Global Privacy Control, or who pressed the switch in the legal
notice (it sets Umami's own `umami.disabled` key in `localStorage`). The
website id lives once, in that loader (`WEBSITE_ID`, public, not a secret):
empty it to turn measurement off entirely. `tests/showcase-audience.test.ts`
holds the loader and the notice to each other. The dashboard behind its login
loads no tracker.

## Licence

[MIT](LICENSE). Reuse it, fork it, run it on your own box.

## Out of scope (unchanged, §14 of the spec)

Correlation, photos, GPX, audio analysis, GDPR export import, `raw_spotify`
purge.

---

**Infrastructure-independent reminder**: request the GDPR
"Extended streaming history" export at spotify.com/account/privacy (~30-day delay).
