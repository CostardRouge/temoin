/**
 * Forgetting an account (lib/server/forget.ts) is the one sanctioned deletion
 * of collected history (CLAUDE.md, amended 2026-12-05): it must take every row
 * of that account from every partitioned table, and not one row of anything
 * else — another account, the shared `artists` cache, the instance's state.
 * An in-memory database with every migration applied, as elsewhere.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import {
  getAccount,
  getActiveAccountId,
  getGlobalState,
  insertEvents,
  insertGap,
  insertRaw,
  logRun,
  setActiveAccountId,
  setGlobalState,
  setState,
  upsertAccount,
  upsertArtists,
} from "../lib/server/db";
import {
  FORGET_TABLES,
  drainForget,
  forgetRemaining,
  forgetStep,
  isForgetting,
  pendingForgets,
  requestForget,
  resumePendingForgets,
} from "../lib/server/forget";
import { type Env, GLOBAL_SCOPE } from "../lib/server/types";

const MIGRATIONS = join(__dirname, "..", "migrations");

/** Two accounts with a little of everything, plus shared and global rows. */
function twoAccounts(): Env {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  const env = { DB: db } as unknown as Env;
  for (const id of ["leaving", "staying"]) {
    upsertAccount(env, id, id, `refresh-${id}`, null, `sub-${id}`);
    insertEvents(
      env,
      id,
      Array.from({ length: 5 }, (_, i) => ({
        id: `e${i}`,
        ts_utc: `2026-12-0${i + 1}T08:00:00Z`,
        type: "listen",
        source: "spotify",
        duration_s: 200,
        title: `T${i}`,
        subtitle: "A",
        payload: "{}",
      }))
    );
    insertRaw(env, id, "played", 200, "https://api.spotify.com/v1/me/player/recently-played", `{"who":"${id}"}`);
    logRun(env, id, "played", "cron", "2026-12-01T08:00:00Z", "ok", 5, 5, null);
    insertGap(env, id, "played", "2026-11-30T01:00:00Z", "2026-11-30T03:00:00Z", "gap");
    setState(env, id, "played.last_success_at", "2026-12-01T08:00:00Z");
    db.prepare(
      `INSERT INTO playback_samples (account_id, observed_at, is_playing) VALUES (?, '2026-12-01T08:00:00Z', 1)`
    ).run(id);
    db.prepare(
      `INSERT INTO playback_sessions (account_id, id, item_id, item_type, started_at, updated_at)
       VALUES (?, 'spotify:play:t1:2026-12-01T08:00:00Z', 't1', 'track', '2026-12-01T08:00:00Z', '2026-12-01T08:03:00Z')`
    ).run(id);
  }
  upsertArtists(env, [{ id: "artist1", name: "Shared", genres: [], popularity: null, followers: null }]);
  setActiveAccountId(env, "leaving");
  setGlobalState(env, "ratelimit.limited_until", "2026-12-01T00:00:00Z");
  return env;
}

const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

describe("forgetting an account", () => {
  it("removes the account at once and marks the erasure pending", () => {
    const env = twoAccounts();
    requestForget(env, "leaving");
    assert.equal(getAccount(env, "leaving"), null, "token gone: collection stops");
    assert.equal(getActiveAccountId(env), null, "the default view no longer points at it");
    assert.equal(isForgetting(env, "leaving"), true);
    assert.deepEqual(pendingForgets(env), ["leaving"]);
    env.DB.close();
  });

  it("deletes every row of that account in every table, and nothing else", async () => {
    const env = twoAccounts();
    const before = forgetRemaining(env, "staying");
    assert.ok(total(forgetRemaining(env, "leaving")) > 0);
    for (const t of FORGET_TABLES) assert.ok(forgetRemaining(env, "leaving")[t] > 0, `the fixture fills ${t}`);

    requestForget(env, "leaving");
    await drainForget(env, "leaving");

    assert.equal(total(forgetRemaining(env, "leaving")), 0);
    assert.deepEqual(forgetRemaining(env, "staying"), before, "the other account is untouched");
    assert.ok(getAccount(env, "staying"));
    assert.equal(
      (env.DB.prepare(`SELECT COUNT(*) AS n FROM artists`).get() as { n: number }).n,
      1,
      "the shared artist cache belongs to no one"
    );
    assert.equal(getGlobalState(env, "ratelimit.limited_until"), "2026-12-01T00:00:00Z", "the instance's state stays");
    assert.deepEqual(pendingForgets(env), [], "the marker goes once done");
    env.DB.close();
  });

  it("works in bounded steps, and a resumed erasure finishes the job", async () => {
    const env = twoAccounts();
    requestForget(env, "leaving");
    assert.equal(forgetStep(env, "leaving", 2), 1, "one table at a time, at most a batch");
    assert.ok(total(forgetRemaining(env, "leaving")) > 0, "interrupted: some rows left");
    await resumePendingForgets(env);
    assert.equal(total(forgetRemaining(env, "leaving")), 0);
    assert.deepEqual(pendingForgets(env), []);
    env.DB.close();
  });

  it("covers every table that carries an account_id — a new one must join the list", () => {
    const env = twoAccounts();
    const tables = (env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[])
      .map((t) => t.name)
      .filter((name) =>
        (env.DB.prepare(`SELECT name FROM pragma_table_info(?)`).all(name) as { name: string }[]).some(
          (c) => c.name === "account_id"
        )
      )
      .sort();
    assert.deepEqual(tables, [...FORGET_TABLES].sort());
    env.DB.close();
  });

  it("refuses the global scope", () => {
    const env = twoAccounts();
    assert.throws(() => requestForget(env, GLOBAL_SCOPE));
    assert.throws(() => forgetStep(env, GLOBAL_SCOPE));
    env.DB.close();
  });
});
