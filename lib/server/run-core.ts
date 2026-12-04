import { appBaseUrl, collectionAccounts } from "./spotify/auth";
import { collectRecentlyPlayed } from "./collectors/recently-played";
import { collectLikedTracks } from "./collectors/liked-tracks";
import { collectArtists } from "./collectors/artists";
import { collectPlayback } from "./collectors/playback";
import { finishRun, lastRunStatus, startRun, touchAccount } from "./db";
import { heartbeat, heartbeatFail, notifyOnce, notifyRecovered } from "./notify";
import { getRateLimit } from "./spotify/api";
import { Account, AuthError, CollectorId, CollectorResult, Env, GLOBAL_SCOPE, TransientError } from "./types";

/**
 * Spec §8, unchanged by the move to self-hosting:
 *  - poller_runs row written at start, completed in a finally (I1)
 *  - AuthError / DB error / unexpected exception -> 'error' + immediate alert
 *  - TransientError -> 'partial', silent: the next run catches up
 *  - collector 'played' success -> heartbeat ping (dead man's switch, §9)
 *
 * The heartbeat matters MORE here than on Workers: there are more causes of
 * silence (reboot, local network outage, full disk, process crash) and the UPS
 * only covers a loss of mains power. ntfy adds actionable alerts on top of it —
 * see notify.ts for why one cannot replace the other.
 *
 * Every run targets ONE account, the one it is given. Since 2026-12-04
 * (docs/accounts.md, step 3) the scheduler runs each collector for EVERY
 * connected account, one after the other (runRound below); there is no
 * longer a single "active" account that collection follows.
 */
export async function runCollector(
  collector: CollectorId,
  trigger: "cron" | "manual",
  env: Env,
  account: Account
): Promise<CollectorResult & { account_id: string }> {
  let runId: number | null = null;
  let result: CollectorResult = { status: "error", fetched: 0, inserted: 0 };
  let errorMsg: string | null = null;
  let previousStatus: string | null = null;

  try {
    previousStatus = lastRunStatus(env, account.id, collector);
    runId = startRun(env, account.id, collector, trigger);

    // Persisted 429 cooldown (spotify-api.ts): querying during an active ban
    // counts against the app and may extend it — we abstain, the run is still
    // logged (I1) and the next one catches up. The ban is per APP, so during
    // one every account's run abstains.
    const rl = getRateLimit(env);
    if (rl.limited) {
      result = { status: "partial", fetched: 0, inserted: 0, note: `rate-limited, resuming after ${rl.until}` };
    } else {
      if (collector === "played") {
        result = await collectRecentlyPlayed(env, account);
      } else if (collector === "liked") {
        result = await collectLikedTracks(env, account);
      } else if (collector === "artists") {
        result = await collectArtists(env, account);
      } else {
        // 'playback' normally runs from the ticker, which bypasses this wrapper
        // to avoid one poller_runs row every 15 s. Coming through here means a
        // manual POST /run?collector=playback — a single tick, worth logging.
        result = await collectPlayback(env, account);
      }
      touchAccount(env, account.id);
    }
  } catch (e) {
    if (e instanceof TransientError) {
      result = { status: "partial", fetched: 0, inserted: 0, note: e.message };
    } else {
      errorMsg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      result = { status: "error", fetched: 0, inserted: 0 };
      await heartbeatFail(env, `[${collector}] ${account.id}: ${errorMsg}`);
      await alertOnError(env, collector, e, errorMsg, account);
    }
  } finally {
    if (runId !== null) {
      try {
        finishRun(env, runId, result.status, result.fetched, result.inserted, errorMsg ?? result.note ?? null);
      } catch {
        // A logging failure must not mask the real result.
      }
    }
  }

  if (result.status === "ok") {
    if (collector === "played") await heartbeat(env);
    if (previousStatus === "error") {
      // Each of these is a no-op unless that kind actually alerted for THIS
      // account, so a recovery produces one all-clear, not a burst.
      await notifyRecovered(
        env,
        "auth",
        {
          title: "Témoin — account reconnected",
          message: `Collection resumed for ${account.display_name ?? account.id}.`,
        },
        account.id
      );
      await notifyRecovered(
        env,
        "run-error",
        {
          title: `Témoin — collector ${collector} recovered`,
          message: `Collector ${collector} is collecting again for ${account.display_name ?? account.id} (${result.inserted} new events).`,
        },
        account.id
      );
    }
    if (result.gap) {
      // A gap is history lost for good: the API only ever returns the last 50
      // plays, so nothing will bring those back. Worth waking someone up.
      await notifyOnce(
        env,
        "gap",
        {
          title: "Témoin — gap in the history",
          message:
            `No collection for ${account.display_name ?? account.id} between ${result.gap.from} and ${result.gap.to}: ` +
            `the 50-track buffer was fully renewed in the meantime, those plays are lost.`,
          priority: "default",
          tags: ["hole"],
          clickUrl: appBaseUrl(env),
        },
        account.id
      );
    }
  }

  return { ...result, account_id: account.id };
}

export interface RoundDeps {
  accounts: (env: Env) => Promise<Account[]>;
  run: typeof runCollector;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Pause between two accounts in a round. Spotify's rate limit is per APP, so
 * five accounts asked back to back are five requests in the same second of
 * the same rolling window; a few seconds apart, a round of 'played' stays
 * well inside it, and a 429 met by one account stops the next ones through
 * the persisted cooldown instead of being hammered.
 */
export const ROUND_SPACING_MS = 3_000;

const defaultDeps: RoundDeps = {
  accounts: collectionAccounts,
  run: runCollector,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/**
 * One collector for every connected account, sequentially, an error per
 * account rather than per round: one friend's dead token is that account's
 * 'error' row and alert, and the others still run.
 *
 * `due` lets a cadence be judged per account (liked and artists keep their own
 * clocks in each account's scope). A failure to list accounts at all — nothing
 * connected, or the legacy bootstrap refused — is still logged as a run, under
 * the global scope since it belongs to no one (I1), and alerted.
 */
export async function runRound(
  collector: CollectorId,
  trigger: "cron" | "manual",
  env: Env,
  due: (accountId: string) => boolean = () => true,
  deps: RoundDeps = defaultDeps
): Promise<(CollectorResult & { account_id: string })[]> {
  let accounts: Account[];
  try {
    accounts = await deps.accounts(env);
  } catch (e) {
    const errorMsg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    try {
      const orphan = startRun(env, GLOBAL_SCOPE, collector, trigger);
      finishRun(env, orphan, "error", 0, 0, errorMsg);
    } catch {
      /* logging must never mask the real result */
    }
    await heartbeatFail(env, `[${collector}] ${errorMsg}`);
    await alertOnError(env, collector, e, errorMsg, null);
    return [{ status: "error", fetched: 0, inserted: 0, account_id: GLOBAL_SCOPE }];
  }

  const results: (CollectorResult & { account_id: string })[] = [];
  let first = true;
  for (const account of accounts) {
    let isDue = false;
    try {
      isDue = due(account.id);
    } catch (e) {
      // A cadence check reads SQLite; a failure there skips this account for
      // this round, it never stops the others.
      console.error(`[run] ${collector} ${account.id}: cadence check failed, skipped`, e);
    }
    if (!isDue) continue;
    if (!first) await deps.sleep(ROUND_SPACING_MS);
    first = false;
    try {
      results.push(await deps.run(collector, trigger, env, account));
    } catch (e) {
      // runCollector catches everything (I1); this only catches the unexpected,
      // and only for this account.
      console.error(`[run] ${collector} ${account.id}: uncaught error`, e);
      results.push({ status: "error", fetched: 0, inserted: 0, account_id: account.id });
    }
  }
  return results;
}

/**
 * A revoked refresh token is the one failure that never fixes itself: the
 * notification has to be actionable, hence the link straight to the UI where
 * the reconnect button lives. Throttled per account (notify.ts).
 */
async function alertOnError(
  env: Env,
  collector: CollectorId,
  e: unknown,
  errorMsg: string,
  account: Account | null
): Promise<void> {
  const who = account?.display_name ?? account?.id ?? "no account";
  const scope = account?.id ?? GLOBAL_SCOPE;
  if (e instanceof AuthError) {
    await notifyOnce(
      env,
      "auth",
      {
        title: "Témoin — reconnection required",
        message: `Collection is STOPPED for ${who}.\n${errorMsg}\n\nReconnect the account to resume.`,
        priority: "high",
        tags: ["rotating_light", "musical_note"],
        clickUrl: appBaseUrl(env),
      },
      scope
    );
    return;
  }
  await notifyOnce(
    env,
    "run-error",
    {
      title: `Témoin — collector ${collector} failed`,
      message: `${errorMsg}\naccount: ${who}`,
      priority: "high",
      tags: ["warning"],
      clickUrl: appBaseUrl(env),
    },
    scope
  );
}
