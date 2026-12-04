/**
 * Two DISTINCT alerting channels. Conflating them would lose the protection
 * that matters most.
 *
 *  1. Heartbeat (WATCHDOG_URL) — a dead man's switch. It alerts on SILENCE:
 *     the poller pings on every successful A run, and the remote side shouts
 *     when the pings stop. This is the only thing that catches a powered-off
 *     host, a killed container or a full disk. Works with healthchecks.io or,
 *     for a fully self-hosted setup, an Uptime Kuma "Push" monitor — same
 *     contract: an URL to hit periodically.
 *
 *  2. ntfy (NTFY_URL) — a push channel. It can only deliver a message that
 *     something CHOSE to send, so it can never report silence: a dead poller
 *     sends nothing. It carries what is actionable and immediate, above all
 *     "your refresh token was revoked, reconnect the account".
 *
 * ntfy therefore complements the heartbeat, it does not replace it.
 *
 * Anti-spam: a revoked token would otherwise notify every 30 minutes, forever.
 * Each notification kind is throttled through poller_state and reset when the
 * situation recovers, so you get one alert, then one all-clear.
 */
import { getState, setState } from "./db";
import { Env, GLOBAL_SCOPE, nowIso } from "./types";

export type NotifyKind = "auth" | "run-error" | "backup" | "gap" | "process";

/** ntfy priorities: 1 min, 3 default, 5 max. */
export type NotifyPriority = "min" | "low" | "default" | "high" | "urgent";

export interface NotifyOptions {
  title: string;
  message: string;
  priority?: NotifyPriority;
  tags?: string[];
  /** URL opened when the notification is tapped — makes an alert actionable. */
  clickUrl?: string;
}

const throttleKey = (kind: NotifyKind): string => `notify.last.${kind}`;

/**
 * HTTP header values are ByteStrings: any character above U+00FF makes fetch()
 * throw, which would silently kill every notification — the one failure mode
 * you would never notice, since the symptom is "no alerts". ntfy reads RFC 2047
 * encoded-words, so non-ASCII titles and tags go out base64-encoded.
 * The message itself travels in the body and needs no encoding.
 */
function encodeHeader(value: string): string {
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** Fire-and-forget POST to the ntfy topic. Never throws. */
export async function notify(env: Env, opts: NotifyOptions): Promise<void> {
  if (!env.NTFY_URL) return;
  const headers: Record<string, string> = {
    Title: encodeHeader(opts.title),
    Priority: opts.priority ?? "default",
  };
  if (opts.tags?.length) headers.Tags = encodeHeader(opts.tags.join(","));
  if (opts.clickUrl) headers.Click = opts.clickUrl;
  if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;

  try {
    await fetch(env.NTFY_URL, { method: "POST", headers, body: opts.message.slice(0, 4000) });
  } catch (e) {
    // A notification that fails to send must never fail the run it describes.
    console.error("[notify] ntfy delivery failed:", e);
  }
}

/**
 * Sends at most one notification of this kind per NTFY_THROTTLE_HOURS.
 * Returns whether it actually went out.
 *
 * `scope` is whose throttle it is: an account's id for what happens to one
 * account (a revoked token, a failed run, a gap), the global scope for the
 * instance (backups, the process). Since every account is collected
 * (docs/accounts.md, step 3), a shared key would let one friend's revoked
 * token silence the owner's for six hours — and the owner's recovery would
 * announce an all-clear for a friend still broken.
 */
export async function notifyOnce(
  env: Env,
  kind: NotifyKind,
  opts: NotifyOptions,
  scope: string = GLOBAL_SCOPE
): Promise<boolean> {
  if (!env.NTFY_URL) return false;
  const last = getState(env, scope, throttleKey(kind));
  const windowMs = env.NTFY_THROTTLE_HOURS * 3_600_000;
  if (last && Date.now() - Date.parse(last) < windowMs) return false;

  setState(env, scope, throttleKey(kind), nowIso());
  await notify(env, opts);
  return true;
}

/**
 * Clears the throttle for a kind and, if an alert had been sent, announces the
 * recovery. Called when a collector goes back to 'ok'. Same `scope` as the
 * alert it answers.
 */
export async function notifyRecovered(
  env: Env,
  kind: NotifyKind,
  opts: NotifyOptions,
  scope: string = GLOBAL_SCOPE
): Promise<void> {
  if (!env.NTFY_URL) return;
  if (!getState(env, scope, throttleKey(kind))) return; // nothing was ever alerted
  setState(env, scope, throttleKey(kind), "");
  await notify(env, { ...opts, priority: opts.priority ?? "low", tags: opts.tags ?? ["white_check_mark"] });
}

// ---------- heartbeat (dead man's switch, spec §9) ----------

/**
 * healthchecks.io / Uptime Kuma push convention:
 *   GET <url>       -> success ping
 *   GET <url>/fail  -> immediate alert
 */
export async function heartbeat(env: Env): Promise<void> {
  if (!env.WATCHDOG_URL) return; // local dev only — mandatory in production
  try {
    await fetch(env.WATCHDOG_URL, { method: "GET" });
  } catch {
    // A failed ping must not fail the run: the silence will trigger the alert
    // on the watchdog side, that is its job.
  }
}

export async function heartbeatFail(env: Env, reason: string): Promise<void> {
  if (!env.WATCHDOG_URL) return;
  try {
    await fetch(`${env.WATCHDOG_URL}/fail`, { method: "POST", body: reason.slice(0, 1000) });
  } catch {
    /* same */
  }
}
