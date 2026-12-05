# Instructions for LLM agents (Claude Code, Codex, Cursor, etc.)

Agents read this file at the start of every session. These rules override the agent's default behaviour and apply for the whole session, not only the first turn.

## Context

- **Témoin** (formerly spotify-poller; the data volume, the database file and the systemd units keep the old name on purpose, `docs/memory/deployment.md`), a self-hosted Spotify listening-history collector: **Next.js 16** (App Router) + **React 19** + **Tailwind CSS 4** on **better-sqlite3**, TypeScript strict. **TypeScript 7 runs the type check** (`npm run typecheck` calls `node_modules/typescript7/bin/tsc` by path) while `typescript` is aliased to the TypeScript 6 compatibility package, because typescript-eslint (through `eslint-config-next`) and `next build` still need the JavaScript compiler API that 7 dropped — drop the alias the day they read 7, never "fix" it meanwhile. Node: `engines` states the floor (≥ 22; Node 20 left support on 2026-04-30) and the code actually runs on **24.18.0**, pinned exactly in `.nvmrc` (what CI's `setup-node` reads), in both Dockerfiles and in the showcase workflow. The pin is held back on purpose (Other rules): a floating `24` resolves to a release that crashes better-sqlite3, which is why `.nvmrc` carries the exact version and not the major the portfolio standard suggests. Dependabot (`.github/dependabot.yml`) raises npm packages, actions and Docker images monthly in the portfolio's C20 shape (one minor-and-patch PR, families moving together on a major), except the `node` image, which it is told to leave alone, `@types/node` majors and ESLint 10 (`docs/memory/deployment.md`). Deploys as a single container — image built and pushed to GHCR by `.github/workflows/docker-build.yml` on every push to `main`, pulled by the Home Lab stack (`docker-compose.prod.yml`); a GitHub Pages showcase is built by `.github/workflows/pages.yml`. Package manager: **npm** — the lockfile is `package-lock.json`.
- Verification commands that actually exist: `npm run lint` (ESLint flat config, invoked directly — `next lint` was removed in Next 16), `npm run typecheck` (TypeScript 7's `tsc --noEmit`, by path), `npm test` (Node's own runner through the `tsx` already installed, `tests/**/*.test.ts`: pure `lib/server` logic and one suite on an in-memory SQLite database — no network, no file outside a temp directory), `npm run build` (`next build`). **That is the gate, and `.github/workflows/ci.yml` runs it on every pull request and every push to `main`** (since 2026-10-19, on the Node of `.nvmrc`; `docker-build.yml` and `pages.yml` still run after the merge only). **The unit tests are young** — a handful of files over `lib/server` — so the acceptance checks remain the curl round-trips in `README.md`, run by hand, and a bug fix in `lib/server` ships with a test that fails without it. Operational scripts run through `tsx` without a build step: `npm run migrate`, `run:played`, `run:liked`, `run:artists`, `backup`, `export`, `import`, `seed:demo`. `make help` lists the Docker equivalents. `node .github/release.mjs check` checks `CHANGELOG.md` against `package.json`'s version (CI runs it on every pull request, rule 4).
- **This repository is PUBLIC** (measured 2026-10-19). So rule 3's public-repo restriction applies: a Registry block carries only `Project:`, ticked boxes and one `Log:` line — never a `Last point:` nor an open box. `registry.yml` reads the visibility itself, so nothing here needs changing if the repo goes private.
- Several agent sessions may run **in parallel** on this repo. Git history must stay readable: **one commit = one task**.
- **Local sessions: never `git push`** — the developer tests locally and pushes himself. **Cloud / web sessions (ephemeral container): push the working branch and open a pull request**, it is the only way the code gets out. Never push to `main` either way.

## Rule 1 — Automatic commit at the end of every task (MANDATORY)

As soon as a task requested by the user is finished (feature, fix, refactor, content…), the agent MUST create a commit before handing back. No need to ask permission: it is the expected behaviour.

### Exact procedure

1. **Check the state**: `git status --porcelain` and `git diff --stat`.
2. **Select only the task's files**:
   - Stage file by file with `git add <path>` (never `git add -A`, `git add .` or `git commit -a`).
   - A modified file unrelated to the task (parallel session, tooling noise) stays **unstaged**. Do not touch it, stash it or reset it.
   - If one file holds changes from this task AND another, prefer `git add -p <file>` to stage only the relevant hunks. If inextricable, stage the whole file and say so in the commit body ("also contains …").
   - Never stage: `.env` and any secret file, `.idea/`, `.vscode/`, `.next/`, `data/`, `backups/`, `site/`, `tsconfig.tsbuildinfo`, `node_modules/`, `.DS_Store` — unless the task is explicitly about them. A `.db` snapshot or an `.ndjson` export carries the Spotify refresh token in clear and is as sensitive as `.env`; it never goes near the index. If one of these turns out to be *tracked*, say so: it must be untracked and gitignored, not carefully avoided at every commit.
   - Check with `git diff --cached --stat` before committing.
3. **Commit with a readable message** (format below). Always use a HEREDOC to keep title + body, and end it with the attribution trailer(s) your harness asks for:

   ```bash
   git commit -m "$(cat <<'EOF'
   Imperative title, ≤ 72 characters, no trailing period

   Why this change, what it does concretely, non-obvious decisions.
   One line per idea. Mention the files/areas touched if useful.

   Co-Authored-By: …
   EOF
   )"
   ```

4. **Push only from a cloud session** (see Context). End the reply with a recap: short hash + commit title + the list of files that were modified but deliberately left uncommitted, if any, so the user knows where every change comes from.
5. If a git hook changes or refuses something: read the output, fix, recommit. Never `--no-verify`.

### Commit message format

- Title: English imperative, clear sentence, ≤ 72 chars, no `feat:`-style prefix, no trailing period. Real examples from this repo: `Pin Node to 24.18.0: the floating tag shipped the crash behind the 502s`, `Stop /api/export from starving the server, and stop timers dying silently`.
- Blank line, then a body, mandatory whenever the title is not enough: the why, the how in 2–6 lines, the trade-offs, what remains to do. The body is what lets someone find, weeks later, which feature produced this diff.
- A commit never mixes two tasks. If a session handles several distinct tasks, make several successive commits.
- No empty commit, no "WIP" commit, no commit for an unfinished task. If the task is interrupted, leave the work uncommitted and say so.

### When is a task "finished"?

- The requested code is written and verified — `npm run lint`, `npm run typecheck` and `npm test` green, `npm run build` when the change touches the app (that is exactly what `ci.yml` gates), or a visual check in the browser if it is rendering. The test suite is small: verification is those four commands plus, for collector or database work, the round-trips in `README.md` (idempotence, export/import, account isolation) — and a test beside the fix when the logic is pure.
- A plain question, an exploration or an explanation produces no commit (nothing to commit).

## Rule 2 — Project memory in `MEMORY.md` + `docs/memory/` (MANDATORY)

The repo carries its own long-term memory, read locally and in the cloud alike:

- `MEMORY.md` at the root — the index, imported below and therefore loaded every session: how to maintain the memory, how the maintainer works, direction and decisions at a glance, open items, and a table of topic files.
- `docs/memory/<topic>.md` — one file per area, loaded on demand. Not imported here on purpose: the split keeps the per-session prompt small.

Obligations:

- Read `MEMORY.md`, then the topic file(s) for the area you are about to touch, before acting — to understand previous choices and not re-propose what was rejected. The table at the bottom of `MEMORY.md` maps areas to files.
- Every task writes to memory by default. At the end of each task (feature, fix, refactor, content, and any exploration that learned something), ask: "what should a future agent know that is neither in the code nor in `git log`?" — decisions and their reasons, rejected options, traps and remedies, working preferences. Write it in the matching topic file (update the existing entry first; delete what became false; add a short dated decision → why → how to apply entry otherwise), and update the index if a cross-cutting decision, an open item or a new topic file is involved. If, exceptionally, there is nothing worth keeping, say so explicitly in the final message ("no memory update: …") — silence is not an option.
- The memory update is part of the task: it is staged in the same commit (rule 1).
- Memory is written in English, dense and factual; no session narration, no duplication of what the code, `git log` or this file already say; each fact stated once, cross-referenced by file name elsewhere.
- The project command `/memorize` (`.claude/commands/memorize.md`) does this consolidation on demand over a whole conversation.

@MEMORY.md

## Rule 3 — Report the project's state (MANDATORY)

The register of what is open is the private `second-brain` repository: one
folder per project, filed by group and domain and found by its slug (`spotify-poller`
here — a slug never changes, even after the rename to Témoin), whose `README.md` carries a typed front matter (`state`, `point`,
`repos`) and a `## To do` list of checkboxes. `PROJECTS.md` at its root is
GENERATED from those folders. That register is the source of truth — not this
conversation, not Claude's memory, not `git log`, which records what changed
and never what state the project is in.

A session that changes code here changes this project's state, and the state
reaches the register **through this repository: never touch `second-brain`**.
Do not attach it (`add_repo`), do not clone it, do not commit to it — locally
either, even though it sits beside this checkout. On every push to `main`,
`.github/workflows/registry.yml` reads the block below from the merged pull
request's description (or, when there is none, from the pushed commits'
messages) and sends it to `second-brain`, whose own workflow updates the fiche
and regenerates `PROJECTS.md`. Only what reaches `main` is reported.

Write the block in a cloud session in this repository's pull request
description, **inside an HTML comment** so the rendered pull request stays
clean and its French does not mix with an English description. The labels are
English, what follows them is French:

    <!-- Registry
    Project: spotify-poller
    Last point: <the project as it now stands, in French>
    - [x] <an existing box this work closes, copied from the fiche>
    - [ ] <a new open action, in French>
    Log: <one line for the fiche's log, in French>
    -->

In a local session, write the same lines at the end of the task's commit body,
after a line `Registry:`.

Every line but the first is optional. `Last point:` REPLACES the fiche's
paragraph: write what someone back after three months needs about the whole
project, not a changelog — the commit body already carries the detail. A
`- [x]` ticks a box only when its text matches one; copy it from the fiche
when you can read it (locally `../second-brain`, or through GitHub when the
session already has it — never attach it just to read it), otherwise leave the
ticking to the maintainer. A new box is one gesture, not a plan. The date is
the merge's, and `state:` is never written by a block: it is the
maintainer's call.

**Hidden is not private.** The API hands a pull request's description and a
commit's message to anyone who can read the repository. In a **public**
repository the block carries only what is already public: the `Project:` line,
ticked boxes (`- [x]`) and one `Log:` line — never a `Last point:`, never an
open box, nothing else. The `check` job of `registry.yml` checks every pull
request before it is merged: it fails on a malformed block, on a block left
visible under a heading, and, in a public repository, on any other line; and
the report strips such a line if it is merged anyway.

A change a returning reader does not need — tooling, a typo, a refactor —
carries no block. A question, an exploration or an explanation changes no
state and writes no block.

## Rule 4 — Versions and releases (MANDATORY)

The project carries **one version**, `version` in the root `package.json`, in
[Semantic Versioning](https://semver.org/spec/v2.0.0.html): `MAJOR.MINOR.PATCH`.
`CHANGELOG.md` says what each release brings to the people who use the
project, newest first, in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
shape. **It is written in English, like the code, even when the project
speaks French.** Each release has a **codename**: here a musical tempo marking, in alphabetical
order (1.0.0 Adagio, 2.0.0 Allegretto, 2.1.0 Allegro, 2.2.0 Andante; the next starts after
Andante — Andantino, Grave, Larghetto…). The major number 2 comes from the move to Next.js, which
changed the port and the sign-in.

- **Every pull request that changes what users get** adds its lines under
  `## [Unreleased]` (`### Added`, `### Changed`, `### Fixed`, `### Removed`,
  `### Security`), written for a user, not a developer. Tooling, a refactor or
  a test adds nothing there. It does not touch the version.
- **A release is its own pull request**, made when the owner asks for one: it
  moves the `Unreleased` lines under `## [x.y.z] - YYYY-MM-DD — Codename` and
  sets `package.json` to the same version, nothing else. PATCH for fixes only;
  MINOR for anything new; MAJOR when something users relied on stops working
  (stored data that does not carry over, a link, a protocol, a removed
  feature). Before 1.0.0, MINOR covers both. A new MINOR or MAJOR takes a new
  codename, never reused; a PATCH keeps its minor's. When a milestone ends or
  `Unreleased` holds something worth announcing, say so in the final message:
  the owner decides when to release.
- **Never tag nor publish a release by hand.** On `main`,
  `.github/workflows/release.yml` gives every section that has none its tag
  `vX.Y.Z` and its GitHub Release; on every pull request its `check` job
  refuses a `CHANGELOG.md` that disagrees with `package.json` or breaks the
  shape. Run `node .github/release.mjs check` before pushing a release.
- **A backfilled release** — a version given after the fact to a past state —
  is a section placed at its rank in the file, with
  `<!-- commit: <full sha> -->` right under its heading; the workflow tags that
  commit. It never rewrites a section that already has its release. GitHub
  refuses the workflow's own token a tag on a commit whose workflows differ
  from `main`'s, so here a backfill is skipped with a warning and the rest
  still ships; `second-brain`'s "Backfill releases" workflow, which holds the
  owner's token, publishes it (`release.mjs backfill`).
- **A repo that serves a page shows its version** where a user can find it (a
  footer, an about line, a settings screen), read from `package.json` at build
  time, so a phone in hand says which build it runs.

## Verification — trust the disk, not the context

- A tool answering "success" is not proof. Before saying a change is done, prove it through the repo: `git status --porcelain`, `git diff`, `grep` for the expected value, `git show HEAD:<file>` compared to the file on disk.
- What you hold in context (an earlier `Read`, an old `ls`, a summarised conversation) can be stale: it has produced sessions where `Edit` reported success while nothing changed on disk, and where an agent described a tree that had not existed for weeks. Signature: `git status` clean right after an announced change. Re-read from disk before concluding.
- Never state an absence ("this feature is missing", "that file does not exist") without a `git`/`grep` check made in the current turn.

## Other rules

- Never rewrite history (`rebase -i`, `commit --amend`, `reset --hard`, `push --force`, `filter-repo`) without an explicit request.
- Do not modify `.git/config`, the hooks or branch settings.
- **The Node version in `Dockerfile` and `Dockerfile.dev` is pinned on purpose, not by inertia.** node 24.19.0 crashes better-sqlite3 (nodejs/node#63642). Do not bump it, or float it back to `node:24-alpine`, as a side effect of another change; both files must move together, and only after checking that issue is fixed in the target release.
- **The database is irreplaceable.** Spotify only ever returns the last 50 plays. Never write a migration or a code path that drops, rewrites or de-duplicates rows in `events`, `raw_spotify`, `gaps` or `poller_runs` without saying so explicitly and loudly. **The one sanctioned exception** (2026-12-05, the owner's plan for several people): erasing an account at the explicit request of someone who may read it — its owner, or a token instance's operator — confirmed by typing its id (`lib/server/forget.ts`, `POST /api/accounts/forget`). It is scoped to that one `account_id`, never touches another account, `artists` or the global state, and nothing automatic may call it; do not widen it. Schema changes go in a new numbered file under `migrations/` — never by editing an existing one, which has already run on the maintainer's database.
- **Every collected table is partitioned by `account_id`**; the primary key is the pair, not the id alone. A new query, endpoint or table that forgets the account scope silently mixes two people's history — see `docs/memory/data-model.md`.
- Before touching the UI, read `PRODUCT.md`: it fixes the tone (instrument, honest, quiet), the anti-references and the accessibility floor, and it is the standard the maintainer reviews against.
- The `docs/*.md` decision records (`accounts.md`, `scheduling.md`, `backup.md`, `findings.md`) are the long-form rationale behind choices the memory only summarises. Update them when a decision they describe actually changes.

## Related files

- `AGENTS.md`: a symlink to this file, for tools that do not read `CLAUDE.md`.
- `MEMORY.md` + `docs/memory/`: project long-term memory (rule 2).
- `CHANGELOG.md`: what each release brought (rule 4); `.github/release.mjs` + `.github/workflows/release.yml` tag and publish it.
