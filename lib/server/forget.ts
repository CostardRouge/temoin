/**
 * Forgetting one account: the ONE sanctioned deletion of collected history
 * (CLAUDE.md, "The database is irreplaceable", amended 2026-12-05;
 * docs/accounts.md, "Toward several people", step 4).
 *
 * The no-delete rule protects the owner's irreplaceable history from code
 * that would lose it by accident. A friend who leaves is another matter: the
 * history is theirs, and they must be able to take it away (Sillon's "Forget
 * my data", the GDPR's right to erasure). So this deletes, loudly and only:
 *
 *  - at the explicit request of someone who may read the account
 *    (lib/server/access.ts) — its owner, or the single operator of a token or
 *    proxy instance —, confirmed by typing the account's id;
 *  - everything partitioned by that `account_id`, and nothing else: never
 *    another account's row, never the shared `artists` cache (it belongs to
 *    no one), never the instance's global state.
 *
 * How:
 *
 *  1. `requestForget`, one transaction: the `accounts` row goes (token and
 *     owner with it, so collection stops at the next round — no new row can
 *     arrive), and a marker `forget.pending.<id>` is written in the global
 *     scope. Disconnecting also removes the `accounts` row but KEEPS the data;
 *     the marker is what tells the two apart.
 *  2. `forgetStep` deletes at most FORGET_BATCH rows from the first table
 *     that still holds some, by rowid, with SQLite's `secure_delete` on so the
 *     freed pages are overwritten rather than left readable in the file. It
 *     runs on the event loop of the process that also collects and serves, so
 *     it is bounded — the /api/export lesson (docs/memory/observability.md).
 *  3. `drainForget` repeats steps, yielding between them, until nothing is
 *     left; then the marker goes and the WAL is checkpointed so the old pages
 *     leave it too. A crash mid-way leaves the marker: the scheduler resumes
 *     any pending forget every hour (`resumePendingForgets`).
 *
 * What it cannot reach, and says so (the "Your data" page): backups already
 * taken — Témoin's own `.db` snapshots until they rotate (BACKUP_KEEP), and
 * any backup the instance's operator keeps outside Témoin.
 */
import { deleteState, getActiveAccountId, getGlobalState, setGlobalState } from "./db";
import { Env, GLOBAL_SCOPE, nowIso } from "./types";

/** Every table partitioned by account_id, in the order they are emptied. Not `artists`: it belongs to no one. */
export const FORGET_TABLES = [
  "playback_samples",
  "playback_sessions",
  "raw_spotify",
  "raw_payloads",
  "events",
  "gaps",
  "poller_runs",
  "poller_state",
] as const;

export const FORGET_BATCH = 2000;

const PREFIX = "forget.pending.";
const markerKey = (accountId: string): string => `${PREFIX}${accountId}`;

/** Accounts whose forgetting was asked and is not finished. */
export function pendingForgets(env: Env): string[] {
  const rows = env.DB.prepare(`SELECT key FROM poller_state WHERE account_id = ? AND key LIKE ?`).all(
    GLOBAL_SCOPE,
    `${PREFIX}%`
  ) as { key: string }[];
  return rows.map((r) => r.key.slice(PREFIX.length));
}

export function isForgetting(env: Env, accountId: string): boolean {
  return getGlobalState(env, markerKey(accountId)) !== null;
}

/**
 * Step 1: the account stops existing — its row, token and owner — and the
 * deletion of its history is recorded as pending, in one transaction.
 */
export function requestForget(env: Env, accountId: string): void {
  if (accountId === GLOBAL_SCOPE) throw new Error("refusing to forget the global scope");
  env.DB.transaction(() => {
    env.DB.prepare(`DELETE FROM accounts WHERE id = ?`).run(accountId);
    if (getActiveAccountId(env) === accountId) deleteState(env, GLOBAL_SCOPE, "accounts.active_id");
    setGlobalState(env, markerKey(accountId), nowIso());
  })();
}

/** Step 2: up to FORGET_BATCH rows of this account, from the first table that still has some. Returns how many. */
export function forgetStep(env: Env, accountId: string, batch: number = FORGET_BATCH): number {
  if (accountId === GLOBAL_SCOPE) throw new Error("refusing to forget the global scope");
  env.DB.pragma("secure_delete = ON");
  try {
    for (const table of FORGET_TABLES) {
      const deleted = env.DB.prepare(
        `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE account_id = ? LIMIT ?)`
      ).run(accountId, batch).changes;
      if (deleted > 0) return deleted;
    }
    return 0;
  } finally {
    // Per connection, and this connection serves everything else: only the
    // forget pays the overwrite.
    env.DB.pragma("secure_delete = OFF");
  }
}

/** What is left of this account's history, per table (for the page that says how far it got). */
export function forgetRemaining(env: Env, accountId: string): Record<string, number> {
  return Object.fromEntries(
    FORGET_TABLES.map((t) => [
      t,
      (env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE account_id = ?`).get(accountId) as { n: number }).n,
    ])
  );
}

const yieldToEventLoop = (): Promise<void> => new Promise((r) => setImmediate(r));

const draining = new Set<string>();

/**
 * Step 3: every step until nothing is left, yielding between them so the
 * server keeps answering; then the marker goes and the WAL is truncated.
 * Returns the rows deleted. A second call while one runs for the same account
 * returns 0 at once.
 */
export async function drainForget(env: Env, accountId: string): Promise<number> {
  if (draining.has(accountId)) return 0;
  draining.add(accountId);
  let total = 0;
  try {
    for (;;) {
      const n = forgetStep(env, accountId);
      total += n;
      if (n === 0) break;
      await yieldToEventLoop();
    }
    deleteState(env, GLOBAL_SCOPE, markerKey(accountId));
    try {
      env.DB.pragma("wal_checkpoint(TRUNCATE)");
    } catch {
      // A busy checkpoint is retried by SQLite later; the rows are gone already.
    }
    console.log(`[forget] ${accountId}: ${total} rows deleted, done`);
    return total;
  } finally {
    draining.delete(accountId);
  }
}

/** Resumes every forget a crash or a restart interrupted. Never throws. */
export async function resumePendingForgets(env: Env): Promise<void> {
  for (const id of pendingForgets(env)) {
    try {
      await drainForget(env, id);
    } catch (e) {
      console.error(`[forget] ${id}: could not finish, will retry`, e);
    }
  }
}
