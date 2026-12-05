/**
 * The administration page's facts (lib/server/admin.ts): every account's
 * collection health, the use of the instance, Spotify's answers per day —
 * and nothing about what anyone listens to, which is the promise "Your data"
 * makes about the admin. An in-memory database with every migration applied.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { adminOverview } from "../lib/server/admin";
import { insertEvents, insertGap, insertRaw, logRun, setAccountStatus, setState, upsertAccount } from "../lib/server/db";
import type { Env } from "../lib/server/types";

const MIGRATIONS = join(__dirname, "..", "migrations");

function instance(): Env {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  const env = { DB: db } as unknown as Env;
  upsertAccount(env, "owner_id", "Owner", "r1", null, "sub-owner");
  upsertAccount(env, "friend_id", "Friend", "r2", null, "sub-friend");
  setAccountStatus(env, "friend_id", "revoked");
  insertEvents(env, "friend_id", [
    {
      id: "e1",
      ts_utc: "2026-12-04T22:00:00Z",
      type: "listen",
      source: "spotify",
      duration_s: 200,
      title: "A Very Private Song",
      subtitle: "Secret Artist",
      payload: "{}",
    },
  ]);
  setState(env, "owner_id", "played.last_success_at", new Date().toISOString());
  logRun(env, "owner_id", "played", "cron", new Date().toISOString(), "ok", 50, 3, null);
  logRun(env, "friend_id", "played", "cron", new Date().toISOString(), "error", 0, 0, "AuthError: refresh token rejected\nbody");
  insertGap(env, "friend_id", "played", "2026-12-01T01:00:00Z", "2026-12-01T05:00:00Z", "outrun");
  insertRaw(env, "owner_id", "played", 200, "https://api.spotify.com/v1/me/player/recently-played", "{}");
  insertRaw(env, "friend_id", "played", 429, "https://api.spotify.com/v1/me/player/recently-played", null);
  return env;
}

describe("adminOverview", () => {
  it("reports every account's collection health", () => {
    const env = instance();
    const o = adminOverview(env, "sub-owner");
    assert.deepEqual(o.totals, { accounts: 2, ok: 1, revoked: 1, spotifyUsersCap: 5 });
    const owner = o.accounts.find((a) => a.id === "owner_id")!;
    const friend = o.accounts.find((a) => a.id === "friend_id")!;
    assert.equal(owner.yours, true);
    assert.equal(friend.yours, false);
    assert.equal(friend.status, "revoked");
    assert.deepEqual(owner.runs24h, { ok: 1, partial: 0, error: 0 });
    assert.deepEqual(friend.runs24h, { ok: 0, partial: 0, error: 1 });
    const played = friend.collectors.find((c) => c.collector === "played")!;
    assert.equal(played.lastRun?.status, "error");
    assert.equal(played.lastRun?.error, "AuthError: refresh token rejected", "the headline only");
    assert.equal(friend.gaps.count, 1);
    env.DB.close();
  });

  it("counts Spotify's answers per day, the 429s apart", () => {
    const env = instance();
    const o = adminOverview(env, "sub-owner");
    assert.equal(o.requestsByDay.length, 1);
    assert.deepEqual(o.requestsByDay[0].byStatus, { "200": 1, "429": 1 });
    assert.equal(o.requestsByDay[0].total, 2);
    assert.equal(o.rateLimit.responses429LastWeek, 1);
    env.DB.close();
  });

  it("says nothing about what anyone listens to", () => {
    const env = instance();
    const text = JSON.stringify(adminOverview(env, "sub-owner"));
    assert.doesNotMatch(text, /Private Song|Secret Artist/);
    assert.doesNotMatch(text, /items|fetched|inserted|events|plays/i, "no volume of listening either");
    env.DB.close();
  });

  it("treats every account as the operator's on a token or proxy instance", () => {
    const env = instance();
    assert.ok(adminOverview(env, null).accounts.every((a) => a.yours));
    env.DB.close();
  });
});
