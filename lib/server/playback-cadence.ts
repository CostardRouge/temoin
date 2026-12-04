/**
 * How often the playback ticker asks Spotify what is playing, per account
 * (docs/memory/collectors.md, "Playback's cadence is adaptive"; the owner's
 * ideas of 2026-11-30, built 2026-12-04). Pure, so the rules are tested
 * without a clock or Spotify (tests/playback-cadence.test.ts).
 *
 * Before: 15 s while playing, 60 s idle — about 2,000 calls a day per account
 * for three hours of listening, two thirds of them idle polls, and the one
 * collector whose quota cost grows with every person on the instance.
 *
 *  1. While playing, PLAYBACK_POLL_SECONDS (default 30, was 15): completion
 *     is estimated from sampled progress, so it is now accurate to about 30 s
 *     instead of 15 — the price the owner accepted.
 *  2. Once idle for PLAYBACK_IDLE_AFTER polls, the interval starts at
 *     PLAYBACK_IDLE_POLL_SECONDS and doubles at every further idle poll, up to
 *     PLAYBACK_IDLE_MAX_SECONDS (default 300).
 *  3. In a quiet hour — an hour of the week that carried no play in the
 *     account's own last eight weeks of `played` history — the ceiling is
 *     PLAYBACK_QUIET_MAX_SECONDS (default 1800) instead.
 *  4. A wake-up (a `played` run that found a recent play, a visit to the app)
 *     resets the idle streak, so the account is polled now and at the fast
 *     cadence for its next few polls.
 *
 * Why losing reactivity is acceptable: playback is not custodial. `played`
 * back-fills the history across any delay; a late wake-up only loses the
 * device and completion detail of a session's first tracks.
 */
export interface CadenceOptions {
  pollSeconds: number;
  idlePollSeconds: number;
  idleAfter: number;
  idleMaxSeconds: number;
  quietMaxSeconds: number;
}

export type CadenceReason = "playing" | "just idle" | "idle, backing off" | "quiet hour";

export interface Cadence {
  seconds: number;
  reason: CadenceReason;
}

/**
 * The delay before an account's next poll. `playing`: the last poll saw
 * something playing; `idleStreak`: consecutive idle polls so far (0 when
 * playing); `quiet`: the current hour of the week is a quiet one.
 */
export function nextCadence(playing: boolean, idleStreak: number, quiet: boolean, o: CadenceOptions): Cadence {
  if (playing) return { seconds: o.pollSeconds, reason: "playing" };
  if (idleStreak < o.idleAfter) return { seconds: o.pollSeconds, reason: "just idle" };
  const ceiling = quiet ? Math.max(o.quietMaxSeconds, o.idleMaxSeconds) : o.idleMaxSeconds;
  // 2^k grows past any ceiling within a few steps; capping the exponent keeps
  // the arithmetic finite however long an account stays idle.
  const steps = Math.min(idleStreak - o.idleAfter, 20);
  const seconds = Math.min(o.idlePollSeconds * 2 ** steps, ceiling);
  return { seconds: Math.max(seconds, o.pollSeconds), reason: quiet ? "quiet hour" : "idle, backing off" };
}

/** The hour of the week in the given zone: 0 = Monday 00:00–01:00, 167 = Sunday 23:00–24:00. */
export function hourOfWeek(tz: string, instantMs: number): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(instantMs));
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(
    parts.find((p) => p.type === "weekday")?.value ?? "Mon"
  );
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  return Math.max(day, 0) * 24 + hour;
}

/** The weeks of history a profile reads, and the least span it needs to say anything. */
export const PROFILE_WEEKS = 8;
export const PROFILE_MIN_DAYS = 14;

/**
 * The quiet hours of the week: those with no play at all in the history
 * given (the account's plays over the last PROFILE_WEEKS weeks). Null when
 * that history spans less than PROFILE_MIN_DAYS — too little to call an hour
 * quiet, so no hour is, and the plain idle ceiling applies.
 *
 * One play is enough to keep an hour out of the quiet set: a quiet hour is
 * one the account has given no reason at all to watch closely.
 */
export function quietHours(playTimesMs: number[], tz: string, nowMs: number): Set<number> | null {
  if (playTimesMs.length === 0) return null;
  const oldest = Math.min(...playTimesMs);
  if (nowMs - oldest < PROFILE_MIN_DAYS * 86_400_000) return null;
  const busy = new Set(playTimesMs.map((t) => hourOfWeek(tz, t)));
  const quiet = new Set<number>();
  for (let h = 0; h < 168; h++) if (!busy.has(h)) quiet.add(h);
  return quiet;
}
