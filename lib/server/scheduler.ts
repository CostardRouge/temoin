import { appBaseUrl, collectionAccounts } from "./spotify/auth";
import { runBackup } from "./backup";
import { collectPlayback } from "./collectors/playback";
import {
  getGlobalState,
  getState,
  listenTimesSince,
  logRun,
  purgePlaybackSamples,
  purgeRawRows,
  setGlobalState,
} from "./db";
import { notifyOnce, notifyRecovered } from "./notify";
import { resumePendingForgets } from "./forget";
import { runRound } from "./run-core";
import { type Cadence, type CadenceOptions, hourOfWeek, nextCadence, PROFILE_WEEKS, quietHours } from "./playback-cadence";
import { getRateLimit } from "./spotify/api";
import { Account, AuthError, Env, RunStatus, TransientError, nowIso } from "./types";

/**
 * Container-internal scheduling (decision §13, documented in
 * docs/scheduling.md): the long-running server carries the scheduling loop,
 * just as the Spotify Calendar carries everything in a single
 * `restart: unless-stopped` container.
 *
 *  - Collector 'played': every SCHEDULE_PLAYED_MINUTES (30 by default), first
 *    run shortly after startup — so a restart never loses more than one window.
 *  - Collector 'liked': cadence driven by the PERSISTED clock
 *    (`liked.last_success_at`), checked every hour — the daily cadence does not
 *    drift across container restarts.
 *    Exception: as long as the backfill is not finished, 'liked' runs at every
 *    hourly check to advance the backfill in bounded batches.
 *
 * Disabled by default (SCHEDULE_ENABLED=1 to turn it on): on bare metal the
 * systemd timers drive run-once.ts, and the API must not collect twice — even
 * though idempotence (I2) would make that duplicate harmless for the data.
 */

export interface SchedulerOptions {
  playedEveryMinutes: number;
  likedEveryHours: number;
  backupEveryHours: number;
  artistsEveryHours: number;
}

// SCHEDULE_A_MINUTES / SCHEDULE_B_HOURS stay readable as a fallback: a .env
// written before the rename must not silently fall back to the defaults.
export function schedulerOptionsFromProcess(): SchedulerOptions {
  return {
    playedEveryMinutes: Number(
      process.env.SCHEDULE_PLAYED_MINUTES ?? process.env.SCHEDULE_A_MINUTES ?? "30"
    ),
    likedEveryHours: Number(process.env.SCHEDULE_LIKED_HOURS ?? process.env.SCHEDULE_B_HOURS ?? "24"),
    backupEveryHours: Number(process.env.BACKUP_EVERY_HOURS ?? "24"),
    artistsEveryHours: Number(process.env.SCHEDULE_ARTISTS_HOURS ?? "24"),
  };
}

export function schedulerEnabled(): boolean {
  return process.env.SCHEDULE_ENABLED === "1";
}

const KEY_BACKUP_AT = "backup.last_success_at";

export function startScheduler(env: Env, opts: SchedulerOptions): void {
  // Anti-overlap lock: a run still in progress is never doubled up.
  // 'playback' is not here — it has its own self-rescheduling ticker below.
  const running: Record<"played" | "liked" | "artists", boolean> = {
    played: false,
    liked: false,
    artists: false,
  };

  // One round = the collector for every connected account, one after the
  // other (runRound, run-core.ts — docs/accounts.md step 3). `due` judges each
  // account on its own clock, so a friend's unfinished backfill never makes
  // the owner's liked run hourly, nor the reverse.
  const tick = async (collector: "played" | "liked" | "artists", due?: (accountId: string) => boolean): Promise<void> => {
    if (running[collector]) return;
    running[collector] = true;
    try {
      const results = await runRound(collector, "cron", env, due);
      if (results.length > 0) console.log(`[scheduler] collector ${collector}:`, JSON.stringify(results));
      // The strongest sign someone is listening, and a free one: this round
      // just read their recent plays. A play in the last 20 minutes wakes
      // that account's playback (playback-cadence.ts, point 4).
      if (collector === "played") {
        for (const r of results) {
          if (r.status !== "ok") continue;
          const last = getState(env, r.account_id, "played.last_played_at");
          if (last && Date.now() - Date.parse(last) < 20 * 60_000) wakePlayback(r.account_id, "a recent play");
        }
      }
    } catch (e) {
      // runRound already catches everything per account (I1) — this only
      // catches the unexpected.
      console.error(`[scheduler] collector ${collector}: uncaught error`, e);
    } finally {
      running[collector] = false;
    }
  };

  // Every cadence check reads SQLite SYNCHRONOUSLY from inside a timer
  // callback; runRound catches a throw from `due` per account, so a locked
  // database skips that account for one round instead of killing the timer.

  /**
   * 'liked' follows each account's persisted cursor: daily once its backfill
   * is done, at every hourly check while it is not.
   */
  const likedDue = (accountId: string): boolean => {
    if (getState(env, accountId, "liked.backfill_done") !== "1") return true;
    const last = getState(env, accountId, "liked.last_success_at");
    return !last || Date.now() - Date.parse(last) >= opts.likedEveryHours * 3_600_000;
  };

  /**
   * Same persisted-cursor cadence as 'liked', and the same exception: while a
   * backlog remains ('artists.backlog'), it runs at every hourly check to drain
   * it in bounded batches instead of waiting a day per 100 artists.
   */
  const artistsDue = (accountId: string): boolean => {
    if (getState(env, accountId, "artists.backlog") === "1") return true;
    const last = getState(env, accountId, "artists.last_success_at");
    return !last || Date.now() - Date.parse(last) >= opts.artistsEveryHours * 3_600_000;
  };

  // The backup's own check runs outside runRound, so it keeps its guard.
  const dueOrFalse = (name: string, check: () => boolean): boolean => {
    try {
      return check();
    } catch (e) {
      console.error(`[scheduler] ${name}: cadence check failed, skipping this tick`, e);
      return false;
    }
  };

  // Backup cadence is persisted like 'liked''s, so restarts do not make it
  // drift and a container that restarts often does not back up on every boot.
  const backupDue = (): boolean => {
    const last = getGlobalState(env, KEY_BACKUP_AT);
    return !last || Date.now() - Date.parse(last) >= opts.backupEveryHours * 3_600_000;
  };

  let backingUp = false;
  const backupTick = async (): Promise<void> => {
    if (backingUp || !dueOrFalse("backup", backupDue)) return;
    backingUp = true;
    try {
      const r = await runBackup(env);
      setGlobalState(env, KEY_BACKUP_AT, nowIso());
      console.log(`[scheduler] backup: ${r.file} (${(r.bytes / 1024 / 1024).toFixed(1)} MB)`);
      await notifyRecovered(env, "backup", {
        title: "Témoin — backups working again",
        message: `Backup written to ${r.file}.`,
      });
    } catch (e) {
      // A failing backup is silent by nature — nothing breaks until the day you
      // need it. It has to be loud.
      console.error("[scheduler] backup failed:", e);
      await notifyOnce(env, "backup", {
        title: "Témoin — backup FAILED",
        message: `${String(e)}\nThe history is no longer protected against a disk loss.`,
        priority: "high",
        tags: ["floppy_disk", "warning"],
      });
    } finally {
      backingUp = false;
    }
  };

  setTimeout(() => void tick("played"), 15_000);
  setInterval(() => void tick("played"), opts.playedEveryMinutes * 60_000);

  setTimeout(() => void tick("liked", likedDue), 60_000);
  setInterval(() => void tick("liked", likedDue), 3_600_000);

  // Enrichment, deliberately last in the startup stagger: it is the only
  // collector that guards nothing, so it yields the first minutes — and the
  // first slice of the app-wide rate limit — to the ones that do. Starting
  // after 'liked' also means a freshly backfilled library is enriched in the
  // same boot rather than a day later.
  setTimeout(() => void tick("artists", artistsDue), 240_000);
  setInterval(() => void tick("artists", artistsDue), 3_600_000);

  // An erasure a restart interrupted (lib/server/forget.ts) finishes here:
  // shortly after boot, then every hour. Bounded batches, never throws.
  setTimeout(() => void resumePendingForgets(env), 30_000);
  setInterval(() => void resumePendingForgets(env), 3_600_000);

  if (env.BACKUP_ENABLED) {
    setTimeout(() => void backupTick(), 120_000);
    setInterval(() => void backupTick(), 3_600_000);
  }

  // Retention on the raw request archive (opt-in, RAW_RETENTION_DAYS). Bounded
  // batches so a first enablement over a years-deep archive drains it across
  // hours instead of holding the event loop once for the whole backlog — the
  // /api/export lesson. Same timer-path rule as everything above: a throw here
  // must log and carry on, never take the interval down with it.
  if (env.RAW_RETENTION_DAYS > 0) {
    const rawPurgeTick = (): void => {
      try {
        const purged = purgeRawRows(env, env.RAW_RETENTION_DAYS);
        if (purged > 0) {
          console.log(`[scheduler] raw_spotify: purged ${purged} rows older than ${env.RAW_RETENTION_DAYS} d`);
        }
      } catch (e) {
        console.error("[scheduler] raw_spotify purge failed:", e);
      }
    };
    setTimeout(rawPurgeTick, 180_000);
    setInterval(rawPurgeTick, 3_600_000);
  }

  console.log(
    `[scheduler] active — played every ${opts.playedEveryMinutes} min, ` +
      `liked every ${opts.likedEveryHours} h (hourly check), ` +
      `artists every ${opts.artistsEveryHours} h (hourly check)` +
      (env.BACKUP_ENABLED ? `, backup every ${opts.backupEveryHours} h -> ${env.BACKUP_DIR}` : "") +
      (env.RAW_RETENTION_DAYS > 0 ? `, raw archive kept ${env.RAW_RETENTION_DAYS} d` : "")
  );
}

// ---------- playback ticker (opt-in) ----------

export interface PlaybackOptions extends CadenceOptions {
  retentionDays: number;
}

export function playbackEnabled(): boolean {
  return process.env.PLAYBACK_ENABLED === "1";
}

export function playbackOptionsFromProcess(): PlaybackOptions {
  return {
    // 30 s, was 15 (2026-12-04, the owner): completion is sampled, so it is
    // now accurate to about 30 s, and the cost per playing hour halves.
    pollSeconds: Number(process.env.PLAYBACK_POLL_SECONDS ?? "30"),
    idlePollSeconds: Number(process.env.PLAYBACK_IDLE_POLL_SECONDS ?? "60"),
    idleAfter: Number(process.env.PLAYBACK_IDLE_AFTER ?? "4"),
    idleMaxSeconds: Number(process.env.PLAYBACK_IDLE_MAX_SECONDS ?? "300"),
    quietMaxSeconds: Number(process.env.PLAYBACK_QUIET_MAX_SECONDS ?? "1800"),
    retentionDays: Number(process.env.PLAYBACK_RETENTION_DAYS ?? "30"),
  };
}

const SUMMARY_EVERY_MS = 3_600_000;

/**
 * Polls /me/player on a VARIABLE interval — hence setTimeout re-armed after
 * each tick rather than setInterval. Two consequences that are the whole point:
 * the cadence can drop to idlePollSeconds when nothing is playing, and ticks
 * structurally cannot overlap (the next one is only scheduled once the previous
 * has finished), so no anti-overlap flag is needed.
 *
 * Sub-minute polling is why this exists only inside the long-running server;
 * systemd timers cannot drive it, so bare-metal installs do not get playback.
 *
 * Since 2026-12-04 it follows EVERY connected account (docs/accounts.md, step
 * 3), each with its own clock: its own idle streak and next poll, its own pause
 * after a fatal error, its own hourly window. One loop serves them all: it
 * polls, one after the other, the accounts whose time has come, then sleeps
 * until the earliest next poll. The accounts are re-read at every tick, so a
 * connection or a disconnection takes effect without a restart.
 *
 * Unlike the other collectors it does NOT go through runCollector: one
 * poller_runs row per tick would be ~5760 rows a day per account. It writes an
 * hourly summary per account instead, and re-implements the three things
 * run-core gives the others — the accounts, the persisted 429 check, and
 * always closing a window with a logged row.
 */
interface PlaybackAccountState {
  idleStreak: number;
  nextAt: number;
  /** The delay chosen at the last poll, and why — shown on Now and in /api/metrics. */
  cadence: Cadence | null;
  /** The quiet hours of the week (null: too little history), refreshed daily. */
  quiet: Set<number> | null;
  quietAt: number;
  /** Last wake-up, so a burst of page loads wakes an account once. */
  wokenAt: number;
  /** Set on a fatal error so we stop hammering; re-checked on expiry, so a reconnection revives it. */
  pausedUntil: number;
  ticks: number;
  written: number;
  errors: number;
  windowStartedAt: string;
  lastSummaryAt: number;
}

/**
 * The running ticker's handle, shared through globalThis: instrumentation.ts
 * starts the ticker, while the layout and the routes that read or wake it may
 * be loaded as other module instances by Next.js, so a module variable would
 * not be the same one for both.
 */
interface PlaybackControl {
  wake(accountId: string, why: string): void;
  cadenceOf(accountId: string): { cadence: Cadence | null; nextAt: number; paused: boolean } | null;
}

declare global {
  var __temoinPlayback: PlaybackControl | undefined;
}

/**
 * A wake-up at most this often per account: a page load is a weak signal
 * (browsing is not listening), and a burst of them must not turn into a
 * burst of polls. A `played` run, every 30 min, is never throttled by it.
 */
const WAKE_MIN_INTERVAL_MS = 10 * 60_000;

/** Poll this account now, at the fast cadence for its next few polls (no-op without the ticker). */
export function wakePlayback(accountId: string, why: string): void {
  globalThis.__temoinPlayback?.wake(accountId, why);
}

/** The cadence the ticker chose for this account at its last poll, or null when it runs nowhere. */
export function playbackCadence(accountId: string): ReturnType<PlaybackControl["cadenceOf"]> {
  return globalThis.__temoinPlayback?.cadenceOf(accountId) ?? null;
}

export function startPlaybackTicker(env: Env, opts: PlaybackOptions): void {
  const states = new Map<string, PlaybackAccountState>();
  let lastPurgeAt = Date.now();
  // One pending timer at a time: a wake-up re-arms it to fire at once, and
  // `looping` keeps a wake-up during a tick from starting a second loop.
  let timer: ReturnType<typeof setTimeout> | null = null;
  let looping = false;
  const schedule = (ms: number): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void loop(), ms);
  };

  const stateOf = (accountId: string): PlaybackAccountState => {
    let st = states.get(accountId);
    if (!st) {
      st = {
        idleStreak: 0,
        nextAt: 0,
        cadence: null,
        quiet: null,
        quietAt: 0,
        wokenAt: 0,
        pausedUntil: 0,
        ticks: 0,
        written: 0,
        errors: 0,
        windowStartedAt: nowIso(),
        lastSummaryAt: Date.now(),
      };
      states.set(accountId, st);
    }
    return st;
  };

  // logRun writes to SQLite synchronously, and this is called from the error
  // path AND from the housekeeping — the two places where an exception is
  // most expensive. A failure to LOG a window must never cost us the window
  // itself, let alone the ticker: the counters are reset either way.
  const closeWindow = (accountId: string, st: PlaybackAccountState, status: RunStatus, error: string | null): void => {
    try {
      logRun(env, accountId, "playback", "cron", st.windowStartedAt, status, st.ticks, st.written, error);
    } catch (e) {
      console.error(`[playback] ${accountId}: could not log the run window:`, e);
    }
    st.ticks = 0;
    st.written = 0;
    st.errors = 0;
    st.windowStartedAt = nowIso();
    st.lastSummaryAt = Date.now();
  };

  // The quiet hours come from the account's own `played` history, read once a
  // day: eight weeks of timestamps through an index, never the payloads.
  const refreshQuiet = (accountId: string, st: PlaybackAccountState): void => {
    if (Date.now() - st.quietAt < 86_400_000) return;
    st.quietAt = Date.now();
    try {
      const since = new Date(Date.now() - PROFILE_WEEKS * 7 * 86_400_000).toISOString();
      st.quiet = quietHours(listenTimesSince(env, accountId, since), env.TIMEZONE, Date.now());
    } catch (e) {
      // No profile is the safe side: the plain idle ceiling applies.
      st.quiet = null;
      console.error(`[playback] ${accountId}: could not read the quiet hours:`, e);
    }
  };

  const pollOne = async (account: Account, st: PlaybackAccountState): Promise<void> => {
    let delayS = opts.pollSeconds;
    try {
      st.ticks++;
      const result = await collectPlayback(env, account);
      st.written += result.inserted;
      const playing = result.fetched > 0;
      st.idleStreak = playing ? 0 : st.idleStreak + 1;
      refreshQuiet(account.id, st);
      const quiet = st.quiet?.has(hourOfWeek(env.TIMEZONE, Date.now())) ?? false;
      st.cadence = nextCadence(playing, st.idleStreak, quiet, opts);
      delayS = st.cadence.seconds;
    } catch (e) {
      if (e instanceof TransientError) {
        // Silent by design (§8): the next tick catches up. Back off meanwhile.
        st.errors++;
        delayS = opts.idlePollSeconds;
      } else {
        const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        console.error(`[playback] ${account.id}:`, msg);
        closeWindow(account.id, st, "error", msg);
        // A missing scope or a dead token will not fix itself in 15 s, and the
        // alert must not fire on every tick.
        const fatal = e instanceof AuthError;
        st.pausedUntil = Date.now() + (fatal ? 3_600_000 : 600_000);
        await notifyOnce(
          env,
          fatal ? "auth" : "run-error",
          {
            title: fatal ? "Témoin — playback needs a reconnection" : "Témoin — playback collector failed",
            message: `${account.display_name ?? account.id}: ${msg}\n\nThe 'played' collector is unaffected: it keeps the history.`,
            priority: "default",
            tags: ["musical_note", "warning"],
            clickUrl: appBaseUrl(env),
          },
          account.id
        ).catch(() => {});
        delayS = 60;
      }
    }
    st.nextAt = Date.now() + delayS * 1000;
  };

  const loop = async (): Promise<void> => {
    looping = true;
    let sleepMs = opts.pollSeconds * 1000;
    try {
      // Querying during an active ban counts against the app and may extend
      // it — the same abstention run-core applies to the other collectors.
      const rl = getRateLimit(env);
      if (rl.limited) {
        sleepMs = Math.min(rl.retryAfterS + 1, 300) * 1000;
      } else {
        let accounts: Account[] = [];
        try {
          accounts = await collectionAccounts(env);
        } catch {
          // Nothing connected (or the legacy bootstrap refused): run-core's
          // rounds log and alert that; here, simply wait.
          sleepMs = 60_000;
        }
        const ids = new Set(accounts.map((a) => a.id));
        for (const id of [...states.keys()]) {
          if (!ids.has(id)) {
            // Disconnected: close its window so its last hour is not lost.
            const st = states.get(id)!;
            if (st.ticks > 0) closeWindow(id, st, st.errors > 0 ? "partial" : "ok", null);
            states.delete(id);
          }
        }
        for (const account of accounts) {
          const st = stateOf(account.id);
          const now = Date.now();
          if (now < st.pausedUntil || now < st.nextAt) continue;
          await pollOne(account, st);
          if (getRateLimit(env).limited) break; // a 429 just met: the others wait with it
        }
        if (accounts.length > 0) {
          const now = Date.now();
          const next = Math.min(...accounts.map((a) => Math.max(stateOf(a.id).nextAt, stateOf(a.id).pausedUntil)));
          sleepMs = Math.min(Math.max(next - now, 1_000), 60_000);
        }
      }
    } catch (e) {
      console.error("[playback] tick failed:", e);
      sleepMs = 60_000;
    } finally {
      // Whatever happens above, the LAST thing this block does is re-arm — the
      // ticker is self-rescheduling, so a throw escaping here (the hourly
      // summaries and the purge are synchronous SQLite writes) would stop
      // playback collection for good, with nothing left to restart it short of
      // a container restart. Hence the try around the housekeeping.
      try {
        for (const [id, st] of states) {
          if (Date.now() - st.lastSummaryAt >= SUMMARY_EVERY_MS && st.ticks > 0) {
            closeWindow(id, st, st.errors > 0 ? "partial" : "ok", st.errors > 0 ? `${st.errors} transient error(s)` : null);
          }
        }
        if (Date.now() - lastPurgeAt >= SUMMARY_EVERY_MS) {
          lastPurgeAt = Date.now();
          const purged = purgePlaybackSamples(env, opts.retentionDays);
          if (purged > 0) console.log(`[playback] purged ${purged} samples older than ${opts.retentionDays} d`);
        }
      } catch (e) {
        console.error("[playback] hourly housekeeping failed:", e);
      }
      looping = false;
      schedule(sleepMs);
    }
  };

  globalThis.__temoinPlayback = {
    wake(accountId, why) {
      const st = stateOf(accountId);
      const now = Date.now();
      if (now - st.wokenAt < WAKE_MIN_INTERVAL_MS && why !== "a recent play") return;
      if (now < st.pausedUntil) return; // paused after a fatal error: a wake-up does not override that
      st.wokenAt = now;
      st.idleStreak = 0;
      st.nextAt = now;
      console.log(`[playback] ${accountId}: woken (${why})`);
      if (!looping) schedule(0);
    },
    cadenceOf(accountId) {
      const st = states.get(accountId);
      return st ? { cadence: st.cadence, nextAt: st.nextAt, paused: Date.now() < st.pausedUntil } : null;
    },
  };

  schedule(20_000);
  console.log(
    `[playback] ticker active for every connected account — every ${opts.pollSeconds} s while playing, ` +
      `then ${opts.idlePollSeconds} s doubling after ${opts.idleAfter} idle polls up to ${opts.idleMaxSeconds} s ` +
      `(${opts.quietMaxSeconds} s in an account's quiet hours), samples kept ${opts.retentionDays} d`
  );
}
