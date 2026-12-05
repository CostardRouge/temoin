/**
 * Collection health as Prometheus metrics, for the homelab's Prometheus +
 * Grafana + ntfy (CostardRouge/homelab, install/monitoring/). That stack is
 * what notices Témoin going quiet since 2026-11-30 (docs/memory/observability.md):
 * Grafana alerts when `played` has not succeeded for too long, when an account
 * needs reconnecting, when a 429 cooldown lasts, when a gap is declared. The
 * process itself dying is already caught there ("A metrics source is down",
 * cAdvisor's container rules), so nothing here tries to prove liveness.
 *
 * What is exposed is the custody report's health, never the listening: no
 * track, no play count, no listening hour. Accounts appear under an opaque
 * label — the first 8 hex characters of the SHA-256 of the Spotify user id —
 * so Prometheus' fifteen days of history hold no Spotify identity. Opaque is
 * not secret: anyone who knows an id can compute its label, which is exactly
 * how the owner maps an alert back to an account.
 *
 * Everything is read from the database at scrape time (every 30 s in the
 * homelab), on the event loop of the process that also collects and serves
 * the UI — so every query is bounded: the per-account state keys, the latest
 * run per collector, and two 24-hour windows over indexed `started_at` /
 * `fetched_at` (idx_raw_fetched_at, migration 0007). No pass over `events`.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { statSync } from "node:fs";
import { getGlobalState, getState } from "./db";
import { playbackCadence } from "./scheduler";
import { getRateLimit } from "./spotify/api";
import { COLLECTOR_IDS, Env, GLOBAL_SCOPE } from "./types";

export type MetricType = "gauge" | "counter";

export interface Sample {
  labels?: Record<string, string>;
  value: number;
}

export interface Metric {
  name: string;
  help: string;
  type: MetricType;
  samples: Sample[];
}

/** Opaque, stable label for a Spotify account (see the header). */
export function accountLabel(accountId: string): string {
  if (accountId === GLOBAL_SCOPE) return "none";
  return createHash("sha256").update(accountId).digest("hex").slice(0, 8);
}

/** ISO-8601 → Unix seconds, or null for an absent or unparsable value. */
function seconds(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

const RUN_STATUSES = ["ok", "partial", "error"] as const;
const DAY_MS = 86_400_000;

export interface CollectOptions {
  version: string;
  schedulerEnabled: boolean;
  now?: number;
}

export function collectMetrics(env: Env, opts: CollectOptions): Metric[] {
  const now = opts.now ?? Date.now();
  const since = new Date(now - DAY_MS).toISOString();

  const accounts = env.DB.prepare(`SELECT id, status FROM accounts ORDER BY connected_at ASC`).all() as {
    id: string;
    status: string;
  }[];

  const byStatus: Record<string, number> = { ok: 0, revoked: 0 };
  for (const a of accounts) byStatus[a.status] = (byStatus[a.status] ?? 0) + 1;

  const lastSuccess: Sample[] = [];
  const lastRun: Sample[] = [];
  const latestRun = env.DB.prepare(
    `SELECT status FROM poller_runs
     WHERE account_id = ? AND collector = ? AND finished_at IS NOT NULL
     ORDER BY id DESC LIMIT 1`
  );
  for (const a of accounts) {
    const account = accountLabel(a.id);
    for (const collector of COLLECTOR_IDS) {
      const at = seconds(getState(env, a.id, `${collector}.last_success_at`));
      if (at !== null) lastSuccess.push({ labels: { account, collector }, value: at });
      const row = latestRun.get(a.id, collector) as { status: string | null } | undefined;
      // One-hot, only for collectors that have run: a collector that never ran
      // (playback off, artists on a fresh install) has no "last run" to report.
      if (row?.status) {
        for (const status of RUN_STATUSES) {
          lastRun.push({ labels: { account, collector, status }, value: row.status === status ? 1 : 0 });
        }
      }
    }
  }

  const runs24h = env.DB.prepare(
    `SELECT account_id, collector, status, COUNT(*) AS n FROM poller_runs
     WHERE started_at >= ? AND status IS NOT NULL
     GROUP BY account_id, collector, status`
  ).all(since) as { account_id: string; collector: string; status: string; n: number }[];

  const requests24h = env.DB.prepare(
    `SELECT collector, http_status, COUNT(*) AS n FROM raw_spotify
     WHERE fetched_at >= ?
     GROUP BY collector, http_status`
  ).all(since) as { collector: string; http_status: number; n: number }[];

  const gaps = env.DB.prepare(`SELECT account_id, COUNT(*) AS n FROM gaps GROUP BY account_id`).all() as {
    account_id: string;
    n: number;
  }[];

  const rl = getRateLimit(env);
  const backupAt = seconds(getGlobalState(env, "backup.last_success_at"));

  const metrics: Metric[] = [
    {
      name: "temoin_build_info",
      help: "The running release, from package.json.",
      type: "gauge",
      samples: [{ labels: { version: opts.version }, value: 1 }],
    },
    {
      name: "temoin_scheduler_enabled",
      help: "1 when the in-process scheduler collects (SCHEDULE_ENABLED=1); 0 means nothing collects on its own.",
      type: "gauge",
      samples: [{ value: opts.schedulerEnabled ? 1 : 0 }],
    },
    {
      name: "temoin_accounts",
      help: "Connected Spotify accounts by status; revoked means the refresh token was refused and collection is stopped.",
      type: "gauge",
      samples: Object.entries(byStatus).map(([status, n]) => ({ labels: { status }, value: n })),
    },
    {
      name: "temoin_account_connected",
      help: "Per account (opaque label): 1 while its token works, 0 once revoked (reconnect it).",
      type: "gauge",
      samples: accounts.map((a) => ({ labels: { account: accountLabel(a.id) }, value: a.status === "ok" ? 1 : 0 })),
    },
    {
      name: "temoin_collector_last_success_timestamp_seconds",
      help: "Unix time of each collector's last successful run, per account. Absent until it first succeeds.",
      type: "gauge",
      samples: lastSuccess,
    },
    {
      name: "temoin_collector_last_run_status",
      help: "Status of each collector's latest finished run, per account, one-hot over ok/partial/error.",
      type: "gauge",
      samples: lastRun,
    },
    {
      name: "temoin_collector_runs_24h",
      help: "Runs started in the last 24 hours, per account, collector and status. Playback logs one hourly summary, not every tick.",
      type: "gauge",
      samples: runs24h.map((r) => ({
        labels: { account: accountLabel(r.account_id), collector: r.collector, status: r.status },
        value: r.n,
      })),
    },
    {
      name: "temoin_spotify_requests_24h",
      help: "Spotify API requests logged in the last 24 hours, by collector and HTTP status (0 = no response). Playback logs only state changes and errors, so its count is a floor.",
      type: "gauge",
      samples: requests24h.map((r) => ({
        labels: { collector: r.collector, code: String(r.http_status) },
        value: r.n,
      })),
    },
    {
      name: "temoin_rate_limited",
      help: "1 while a Spotify 429 cooldown is in progress (it is per app: it pauses every account).",
      type: "gauge",
      samples: [{ value: rl.limited ? 1 : 0 }],
    },
    {
      name: "temoin_rate_limited_until_timestamp_seconds",
      help: "Unix time the current 429 cooldown ends; 0 when there is none.",
      type: "gauge",
      samples: [{ value: rl.limited ? (seconds(rl.until) ?? 0) : 0 }],
    },
    {
      name: "temoin_gaps",
      help: "Declared gaps in the history, per account: windows Spotify's 50-play buffer outran. Lost for good; alert on an increase.",
      type: "gauge",
      samples: gaps.map((g) => ({ labels: { account: accountLabel(g.account_id) }, value: g.n })),
    },
  ];

  // The playback ticker's chosen interval per account (playback-cadence.ts):
  // present only while the ticker runs in this process and has polled it.
  const cadence: Sample[] = [];
  for (const a of accounts) {
    const live = playbackCadence(a.id);
    if (live?.cadence) {
      cadence.push({ labels: { account: accountLabel(a.id), reason: live.cadence.reason }, value: live.cadence.seconds });
    }
  }
  if (cadence.length > 0) {
    metrics.push({
      name: "temoin_playback_poll_interval_seconds",
      help: "Seconds until the playback ticker polls this account again, and why (playing, just idle, idle backing off, quiet hour).",
      type: "gauge",
      samples: cadence,
    });
  }

  if (backupAt !== null) {
    metrics.push({
      name: "temoin_backup_last_success_timestamp_seconds",
      help: "Unix time of the last successful in-container .db snapshot (BACKUP_ENABLED=1).",
      type: "gauge",
      samples: [{ value: backupAt }],
    });
  }

  const size = databaseBytes(env);
  if (size !== null) {
    metrics.push({
      name: "temoin_database_bytes",
      help: "Size of the SQLite database on disk, its write-ahead log included.",
      type: "gauge",
      samples: [{ value: size }],
    });
  }

  return metrics;
}

/** The database file plus its -wal, or null for an in-memory database. */
function databaseBytes(env: Env): number | null {
  const file = env.DB.name;
  if (!file || file === ":memory:") return null;
  let total = 0;
  for (const path of [file, `${file}-wal`]) {
    try {
      total += statSync(path).size;
    } catch {
      // No -wal between checkpoints is normal; a missing main file reads as 0
      // rather than failing the whole scrape.
    }
  }
  return total;
}

/** Label values are free text in the format: backslash, quote and newline must be escaped. */
function escapeLabel(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

/** Prometheus text exposition format 0.0.4. */
export function renderMetrics(metrics: Metric[]): string {
  const lines: string[] = [];
  for (const m of metrics) {
    lines.push(`# HELP ${m.name} ${m.help.replace(/\\/g, "\\\\").replace(/\n/g, "\\n")}`);
    lines.push(`# TYPE ${m.name} ${m.type}`);
    for (const s of m.samples) {
      const entries = Object.entries(s.labels ?? {});
      const labels = entries.length
        ? `{${entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(",")}}`
        : "";
      lines.push(`${m.name}${labels} ${s.value}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export type MetricsAccess = "off" | "denied" | "ok";

/**
 * Who may read the metrics. The endpoint sits outside the session gate
 * (proxy.ts) because Prometheus has no session; it answers only to
 * `Authorization: Bearer <METRICS_TOKEN>`. An unset token switches it off
 * entirely (404), so an instance that never configured it exposes nothing.
 * The comparison runs over SHA-256 digests so it is constant-time whatever
 * the lengths.
 */
export function metricsAccess(authorization: string | null, token: string | undefined): MetricsAccess {
  if (!token) return "off";
  const m = /^Bearer\s+(.+)$/i.exec(authorization?.trim() ?? "");
  if (!m) return "denied";
  const given = createHash("sha256").update(m[1]).digest();
  const expected = createHash("sha256").update(token).digest();
  return timingSafeEqual(given, expected) ? "ok" : "denied";
}
