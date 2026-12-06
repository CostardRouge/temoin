/**
 * The administration page's facts (`/system/admin`, docs/accounts.md, step 5): how
 * the instance is used and whether each account's collection works — the
 * owner's original question, "is the app used, by how many, how many API
 * calls" — read from what the database already holds.
 *
 * Health, never listening (the owner, 2026-11-30: « ça serait trop
 * confidentiel »; and what "Your data" promises every person): per account
 * its connection, its token, when each collector last succeeded and how its
 * runs went, its declared gaps and the playback cadence — no track, no play
 * count, no listening hour, no number of items a run brought in. What Spotify's
 * own dashboard already shows (users of the app, request volume per endpoint)
 * is not rebuilt here beyond the per-day status codes that dashboard does not
 * give: the 429s and the failures.
 *
 * Bounded like /api/metrics: per-account state keys, the latest run per
 * collector, windows on indexed timestamps — never a pass over `events`.
 */
import { getRateLimit } from "./spotify/api";
import { getState } from "./db";
import { COLLECTOR_IDS, CollectorId, Env, RunStatus } from "./types";

/** Spotify's Development Mode accepts five users per app, the owner included (docs/memory, Sillon's notes). */
export const SPOTIFY_DEV_MODE_USERS = 5;

export interface CollectorHealth {
  collector: CollectorId;
  lastSuccessAt: string | null;
  lastRun: { status: RunStatus; finishedAt: string | null; error: string | null } | null;
}

export interface AccountHealth {
  id: string;
  displayName: string | null;
  status: "ok" | "revoked";
  scope: string | null;
  connectedAt: string;
  lastSeenAt: string | null;
  /** Owned by the admin looking: the admin's own accounts are marked, not hidden. */
  yours: boolean;
  collectors: CollectorHealth[];
  runs24h: Record<RunStatus, number>;
  gaps: { count: number; latestDetectedAt: string | null };
}

export interface AdminOverview {
  accounts: AccountHealth[];
  totals: { accounts: number; ok: number; revoked: number; spotifyUsersCap: number };
  /** Spotify requests logged per UTC day and HTTP status, newest day first. */
  requestsByDay: { day: string; byStatus: Record<string, number>; total: number }[];
  rateLimit: { limited: boolean; until: string | null; responses429LastWeek: number };
}

const DAY_MS = 86_400_000;

/** The first line of an error, cut short: enough to tell a revoked token from a 500, nothing more. */
function headline(error: string | null): string | null {
  if (!error) return null;
  const line = error.split("\n")[0];
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
}

export function adminOverview(env: Env, viewerSub: string | null, now: number = Date.now(), days = 14): AdminOverview {
  const accounts = env.DB.prepare(
    `SELECT id, display_name, status, scope, connected_at, last_seen_at, owner_sub FROM accounts
     ORDER BY connected_at ASC, id ASC`
  ).all() as {
    id: string;
    display_name: string | null;
    status: "ok" | "revoked";
    scope: string | null;
    connected_at: string;
    last_seen_at: string | null;
    owner_sub: string | null;
  }[];

  const latestRun = env.DB.prepare(
    `SELECT status, finished_at, error FROM poller_runs
     WHERE account_id = ? AND collector = ? AND finished_at IS NOT NULL
     ORDER BY id DESC LIMIT 1`
  );
  const since24h = new Date(now - DAY_MS).toISOString();
  const runsSince = env.DB.prepare(
    `SELECT status, COUNT(*) AS n FROM poller_runs
     WHERE account_id = ? AND started_at >= ? AND status IS NOT NULL GROUP BY status`
  );
  const gaps = env.DB.prepare(`SELECT COUNT(*) AS n, MAX(detected_at) AS latest FROM gaps WHERE account_id = ?`);

  const health: AccountHealth[] = accounts.map((a) => {
    const runs24h: Record<RunStatus, number> = { ok: 0, partial: 0, error: 0 };
    for (const r of runsSince.all(a.id, since24h) as { status: RunStatus; n: number }[]) runs24h[r.status] = r.n;
    const g = gaps.get(a.id) as { n: number; latest: string | null };
    return {
      id: a.id,
      displayName: a.display_name,
      status: a.status,
      scope: a.scope,
      connectedAt: a.connected_at,
      lastSeenAt: a.last_seen_at,
      // NULL owner = the operator's (migration 0010): the admin's own on a Sésame instance once claimed.
      yours: viewerSub === null ? true : a.owner_sub === viewerSub || a.owner_sub === null,
      collectors: COLLECTOR_IDS.map((collector) => {
        const run = latestRun.get(a.id, collector) as
          | { status: RunStatus; finished_at: string | null; error: string | null }
          | undefined;
        return {
          collector,
          lastSuccessAt: getState(env, a.id, `${collector}.last_success_at`),
          lastRun: run ? { status: run.status, finishedAt: run.finished_at, error: headline(run.error) } : null,
        };
      }),
      runs24h,
      gaps: { count: g.n, latestDetectedAt: g.latest },
    };
  });

  const sinceDays = new Date(now - days * DAY_MS).toISOString();
  const rows = env.DB.prepare(
    `SELECT substr(fetched_at, 1, 10) AS day, http_status AS status, COUNT(*) AS n FROM raw_spotify
     WHERE fetched_at >= ? GROUP BY day, http_status`
  ).all(sinceDays) as { day: string; status: number; n: number }[];
  const byDay = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const d = byDay.get(r.day) ?? {};
    d[String(r.status)] = (d[String(r.status)] ?? 0) + r.n;
    byDay.set(r.day, d);
  }
  const requestsByDay = [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, byStatus]) => ({ day, byStatus, total: Object.values(byStatus).reduce((x, y) => x + y, 0) }));

  const rl = getRateLimit(env);
  const responses429LastWeek = (
    env.DB.prepare(`SELECT COUNT(*) AS n FROM raw_spotify WHERE fetched_at >= ? AND http_status = 429`).get(
      new Date(now - 7 * DAY_MS).toISOString()
    ) as { n: number }
  ).n;

  return {
    accounts: health,
    totals: {
      accounts: accounts.length,
      ok: accounts.filter((a) => a.status === "ok").length,
      revoked: accounts.filter((a) => a.status === "revoked").length,
      spotifyUsersCap: SPOTIFY_DEV_MODE_USERS,
    },
    requestsByDay,
    rateLimit: { limited: rl.limited, until: rl.until, responses429LastWeek },
  };
}
