# Project memory — decisions, reasons, traps

Long-term memory of this repo, read at the start of **every** agent session (imported by `CLAUDE.md`). It holds what the code and `git log` cannot tell you: the choices made and their reasons, what was tried and rejected, the traps that cost time, how the maintainer likes to work.

This file is the **always-loaded index**. The detail lives in `docs/memory/<topic>.md`, one file per area, loaded **on demand**: read the topic file(s) matching the area you are about to touch **before** acting (table at the bottom). Do not `@import` them into `CLAUDE.md` — the split exists to keep the per-session prompt small.

## How to maintain (mandatory — CLAUDE.md rule 2)

- **When**: at the end of every task, before its commit, in the same commit. Writing is the **default**; only skip if there is truly nothing a future agent could use, and say so explicitly in the final message.
- **What**: a design/product decision, a non-obvious technical choice, an explicit rejection ("the maintainer did not want X because Y"), a trap (browser, tooling, framework, hosting) and its remedy, a working preference. Not implementation detail readable in the diff, not what `git log` already says, not history ("this was fixed on…") — once a fix is committed, keep only the rule it taught.
- **Where**: the matching `docs/memory/<topic>.md`; a new file only when no topic fits (kebab-case name, add it to the table below with a "read when"). Cross-cutting rules, working style, decisions-at-a-glance and open items stay in this index.
- **How**: search first and **update** the existing entry rather than adding a near-duplicate; delete what became false. One entry = one short paragraph: *decision → why → how to apply*, dated `YYYY-MM-DD` on first write and on each revision. Say the same thing **once** — cross-reference other files by name instead of repeating.
- **Language**: **English**, dense, factual. No session narration.
- Budget: keep this index under ~200 lines and each topic file under ~150; if one outgrows that, split it.

## Working with Steeve Pommier

<!-- Fill in as you learn: how they validate work, how they phrase requests,
     what they want when an audit finds problems, what annoys them. -->

- 2026-08-20 — Almost all feature work reaches `main` through a Claude session on a `claude/<topic>-<id>` branch, merged by a GitHub pull request; the maintainer's own commits are rarer and mostly setup. Expect to work on a branch and open a PR, not to push to `main`.
- 2026-08-20 — Comments here explain **why**, at length, and are written to be read months later: `Dockerfile`, the compose files, `lib/server/notify.ts` and `eslint.config.mjs` each carry paragraph-long rationale next to the line it justifies. Match that density on non-obvious choices instead of stripping it — a bare value with no reason reads as an accident in this repo.
- 2026-08-20 — Precision about uncertainty is the house style (`PRODUCT.md`: "honest about what is inferred"; `docs/findings.md` keeps empirical questions open with empty **Result** fields rather than guessing). Mark an inference as an inference, and surface a caveat in the response rather than papering over it.
- 2026-08-20 — Failure modes get named and documented, not just fixed: the 502/404 sequence, the three ways a process can die, the Node × better-sqlite3 abort. A fix whose reasoning is not written down anywhere is half-delivered here.

## Direction in five lines

- One product for one person: the operator of a self-hosted homelab, who is also the only end user of the data (`PRODUCT.md`).
- The job is **custody of an irreplaceable stream** — Spotify exposes only the last 50 plays, so an uncollected window is gone permanently.
- The interface is a custody report: prove collection is alive, declare gaps rather than let an empty day read as silence, let the operator browse and export.
- Success criterion: healthy vs degraded, legible in under two seconds, from a phone.
- Tone: instrument, honest, quiet. Not a Grafana pastiche, not a Spotify surface — green means *healthy*, nothing else.

## Decisions at a glance (details in the topic files)

- Business logic lives in `lib/server/`, free of Next.js imports, because HTTP routes, the in-process scheduler and the `tsx` CLI scripts all drive it — `architecture.md`.
- Next is deliberately **not** built with `output: "standalone"`; `tsx` and `better-sqlite3` are runtime dependencies for that reason — `architecture.md`.
- Every collected table is partitioned by `account_id` with a composite primary key; `events.id` was never rewritten — `data-model.md`, long form in `docs/accounts.md`.
- Migrations are append-only and run at every container boot; the database is irreplaceable, so nothing deletes from `events` — `data-model.md`.
- 2026-11-27 — Raw response bodies are stored once per distinct content, gzipped, in `raw_payloads` (migration 0009); old rows are converted by the hand-run `npm run compact:raw`, never at boot — `data-model.md`.
- `recently-played` refetches the last 50 every run with no `after` cursor, and `429` is never retried within a run — `collectors.md`.
- Playback is inferred from sampled progress and never writes into `events` — `collectors.md`.
- Scheduling runs **inside** the long-running container (`SCHEDULE_ENABLED=1`); host cron, an Ofelia container and host systemd timers were all considered and rejected — `deployment.md`, long form in `docs/scheduling.md`.
- The Node base image is pinned to an exact version because a floating tag shipped a native-addon regression into production — `deployment.md`.
- The healthcheck is deliberately slack-tuned: for a single-instance origin, eviction from the proxy *is* the outage — `deployment.md`.
- Two secrets, not one: `ADMIN_TOKEN` unlocks the session, `JWT_SECRET` signs it — `auth.md`. Since 2026-11-16 `AUTH_MODE=sesame` lets the owner's Sésame (OpenID Connect) open that same session instead, with no token — `auth.md`.
- `/api/health` is liveness-only because it was once public *and* informative; detail moved to the gated `/api/status` — `observability.md`.
- Only the external watchdog can detect silence; ntfy and the Docker healthcheck structurally cannot — `observability.md`.
- 2026-11-26 — Phone and installed app: tables reflow into labelled records below md, `viewport-fit=cover` with safe-area insets, a service worker that serves an offline page and **caches nothing** (a cached "Healthy" would lie), `noindex` + `robots.txt` on the instance, a drawn OpenGraph card — `frontend.md`.
- 2026-11-27 — **The product is Témoin**: the owner's pick from the design lab — paper, ink and blue pen tokens (variable names unchanged), the voyant with a shape per state, the trace of each local day, a `/trace` page, self-hosted fonts, a new icon without green — `frontend.md`. Since the rename (same day) the repository, image, domain and Sésame app say `temoin` (the register slug stays `spotify-poller`, a slug never changes); the data volume, the database file and the systemd units keep `spotify-poller` — `deployment.md`.
- 2026-11-27 — **Navigation is five places + one account menu** (iteration 2 of the design lab, on the owner's word): Now, Trace, Journal (= Runs + Gaps + Stats, old routes redirect), Library (Plays/Sessions/Trends), System (Server/Accounts/Storage); the account menu replaced the settings dialog, the Viewing select and the phone's More sheet; each fact has one home (server rows only on System, run buttons only on Now) — `frontend.md`.
- A fourth collector, `artists`, exists only to enrich: it fetches artist genres, writes no `events` row and guards no history — `collectors.md`, and `artists` is the one table with no `account_id` — `data-model.md`.
- The Listening page cross-filters through the query string — every chart is a link, no client JavaScript — and draws volume in neutral ink because green means *healthy* — `frontend.md`; the aggregation is one temp-table materialisation per request, synchronous end to end — `architecture.md`.
- 2026-10-17 — **Versions (C13 in `second-brain`)**: one SemVer version in `package.json`, `CHANGELOG.md` in English as the source, tags and GitHub Releases made by `release.yml` on `main`, a release is its own PR on the maintainer's word; codenames are musical tempo markings, alphabetical. The first numbered release is **2.2.1 "Andante"**, not 1.0.0: `package.json` had said 2.0.0 since the Next.js migration, which changed the port (8787 → 3000) and replaced the bearer `ADMIN_TOKEN` with a login session — a MAJOR by SemVer's own test — so the vanilla-Node stack is backfilled as 1.0.0 "Adagio" and the history's turning points as 2.0.0–2.2.0. `manifest.json` lost its `version` field so the number lives in one place; the account menu and System read it through `lib/version.ts` — CLAUDE.md rule 4, `deployment.md`.

- 2026-10-19 — **The portfolio standard** (`COMMON-PROJECT-SPEC.md` in `second-brain`, C14–C19, adopted 2026-10-19): the repository is **public**, so a Registry block stays public-only; the commit trailer is whatever the harness asks for, never a spelling of this repo's own (K2); `AGENTS.md` is a symlink to `CLAUDE.md` (K1) and `/memorize` is the portfolio's canonical text, which pushes only from a cloud session (K6) — CLAUDE.md Context and rule 1. Toolchain (C14): Node pinned to the exact `24.18.0` in `.nvmrc` (not the major: the better-sqlite3 crash), `engines` `>=22`, TypeScript 7 for the type check beside a `typescript` 6 alias for the tools, Dependabot with the `node` image held — `deployment.md`. **2026-10-21 — Dependabot follows C20**: monthly, cooldown, one `minor-and-patch` group, family groups for majors; held: `@types/node` majors, the `node` image, ESLint 10 (crashes under `eslint-config-next` 16) — `deployment.md`. MIT licence (`LICENSE`, `package.json`), the owner's default for a public repository, like metube-extension and tamalou: without one nobody could reuse the code. The PR gate (C15) and the first unit tests (E3) — `testing.md`; the icon set, the manifest and the auth gate letting them through (C11) — `frontend.md`, `auth.md`; the showcase as a public page with a legal notice (C17), and its `llms.txt` (2026-10-22) — `testing.md`. **2026-10-25 — the showcase (only) counts visits with the owner's self-hosted Umami**, declinable (DNT, GPC, a switch in its notice); the website id lives once, in the page's inline loader — `testing.md`. The whole adoption, rule by rule — `deployment.md`, "The portfolio standard".

- A session that changes code reports this project's state to its fiche, project `spotify-poller` (its slug for good: second-brain never changes a slug, only the fiche's `name`, "Témoin" since 2026-11-27) in the private `second-brain` repo — the register is that repo, never Claude's memory nor `git log`. No session touches `second-brain` (since 2026-10-02): the session writes a Registry block — hidden in an HTML comment in its PR description (cloud), after a `Registry:` line in its commit body (local), and in a public repo nothing but the `Project:` line, ticked boxes and a `Log:` line, checked on the PR by `registry.yml`'s `check` job —, and `.github/workflows/registry.yml` sends it on every push to `main` to `second-brain`, which applies it mechanically and regenerates `PROJECTS.md`. **2026-10-04: everything a machine parses is English** (the block's `Project:` / `Last point:` / `Log:` labels, the workflow and its jobs, the register's paths), what a person reads stays French; a fiche is found by its slug because the register files it by group and domain (`create/apps/…`), which may move. The write token for `second-brain` lives in an environment still named `registre` that only `main` can read — renaming it needs `bin/registry-setup.sh` on the maintainer's machine. The workflow file is identical across the portfolio; C10 in `second-brain`'s `COMMON-PROJECT-SPEC.md` is the source. — CLAUDE.md rule 3.

## Open items (dated; remove when done)

- 2026-10-19 — **The test suite is young, and CI gates it**: `npm test` (Node's runner through `tsx`) runs five files over pure `lib/server` logic and one in-memory SQLite suite, and `ci.yml` runs it with lint, typecheck and build on every pull request (`testing.md`). The collectors' HTTP paths, the scheduler, the auth gate and every page have no test: grow the suite with each bug fix, and add a coverage threshold (C15 recommends one) once there is a suite worth measuring.
- 2026-08-20 — The seven empirical questions in `docs/findings.md` are all still unanswered (every **Result** field empty). Test 2 (offline listening — do timestamps reflect the listen or the sync?) constrains everything built on top of the data; test 1 (is `played_at` the start or the end?) is why playback sessions are kept out of `events`. Only the maintainer can run them: they need a real account and a real phone.
- 2026-08-20 — `.idea/` was untracked in commit `1931dfc` of this branch, although the maintainer had committed it deliberately in `916662a`. The files are untouched on disk. If sharing IDE project structure across machines was the intent, revert that and drop `.idea/` from `.gitignore` — the maintainer's call, not an agent's.

- 2026-11-26 — **The installed-app fixes were checked in Chromium's iPhone emulation, not on an iPhone**: emulation reports every safe-area inset as 0, so the tab bar's lift over the home indicator, and whether the `default` status bar ever overlays the page under `viewport-fit=cover`, are inferences until the owner re-adds the app to the home screen (iOS caches the manifest at install) and looks (`frontend.md`).
- 2026-11-27 — **The production stack lives in Portainer, outside this repo**: its HEALTHCHECK override was fixed on the OptiPlex to `/api/health` (and `/health` now answers anyway). If the owner keeps a master copy of that stack elsewhere (a homelab repo, a pasted copy), it still needs the same change or the next redeploy from it reverts the probe — unconfirmed whether such a copy exists (`deployment.md`).
- 2026-10-19 — **The Node pin is held by hand**: `.nvmrc` and both Dockerfiles say 24.18.0 and Dependabot is told to ignore the `node` image, because 24.19.0 and later abort better-sqlite3 (nodejs/node#63642; `deployment.md`). The issue's state was not re-checked on 2026-10-19. When a 24.x carries the fix, raise the three together and measure `seed:demo` ten times before trusting it.
- 2026-11-27 — **The rename to Témoin is in this repository, not yet outside it**: the repo side (package, compose service and container, image, links, showcase canonical, Sésame app `temoin`; the Registry block keeps `Project: spotify-poller`, a slug never changes) is one PR, to merge only after GitHub's rename. Left to the owner: the Spotify redirect URI for `temoin.steeve.website` in the dashboard, the new Sésame app's secret, the Portainer stack (service, container, image `ghcr.io/costardrouge/temoin`, Traefik host, `SESAME_*`, `SPOTIFY_REDIRECT_URI`; the volume key untouched) with the old host as a redirect, `steevepommier.com`, and the MAJOR release 3.0.0 "Grave". **Never rename** the Docker volume `spotify-poller-data` nor `life-events.db`; the systemd units and `/opt/spotify-poller` keep the old name too — `deployment.md`, "The rename to Témoin".
- 2026-10-17 — **The backfilled releases v1.0.0–v2.2.0 wait on `second-brain`'s "Backfill releases" workflow**, run once by the owner with his token (a tag on a commit older than `release.yml` is refused to the workflow's own token); `release.yml` publishes v2.2.1 itself on the merge.

- 2026-11-27 — **The production raw archive is not compacted yet**: after this ships, on the OptiPlex: `npm run backup`, `make prod-compact-raw` (read-only measure — the real numbers replace the code estimate in `data-model.md`), then `ARGS=--apply`, then `ARGS=--vacuum` with the poller stopped. Each step on the owner's word.

## Topic files — read before touching the area

| File | Read when you touch… |
| --- | --- |
| `docs/memory/architecture.md` | app structure, routing, where server logic lives, the CLI scripts, build config |
| `docs/memory/data-model.md` | SQLite schema, migrations, `events`/`raw_spotify`, account partitioning, backup/export |
| `docs/memory/collectors.md` | `played`/`liked`/`playback`, Spotify API calls, rate limits, idempotence, backfill |
| `docs/memory/deployment.md` | Dockerfiles, compose stacks, GHCR/CI, scheduling, systemd, the 502/404 failure mode |
| `docs/memory/auth.md` | login, JWT session, `proxy.ts`, OAuth connect/reconnect, scopes |
| `docs/memory/frontend.md` | pages, components, styling, theme, keyboard surface, the product bar |
| `docs/memory/observability.md` | `/api/health`, watchdog, ntfy, boot reports, what monitoring does and does not catch |
| `docs/memory/testing.md` | verification commands, CI workflows, the showcase pipeline, what is actually gated |
