/**
 * Every account says whose it is (migration 0010, docs/accounts.md step 1):
 * who may connect or reconnect which account (lib/server/ownership.ts), and
 * how the database records and claims owners (lib/server/db.ts). An in-memory
 * database with every migration applied, as in events.test.ts.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { accountOwner, claimUnownedAccounts, getAccount, listAccounts, upsertAccount } from "../lib/server/db";
import { connectDecision } from "../lib/server/ownership";
import type { Env } from "../lib/server/types";

const MIGRATIONS = join(__dirname, "..", "migrations");

function freshEnv(): Env {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  return { DB: db } as unknown as Env;
}

const owner = { ownerSub: "sub-owner", isAdmin: true };
const friend = { ownerSub: "sub-friend", isAdmin: false };
const operator = { ownerSub: null, isAdmin: true }; // token or proxy instance

describe("connectDecision", () => {
  it("lets anyone connect a new account", () => {
    assert.equal(connectDecision(undefined, friend), "ok");
    assert.equal(connectDecision(undefined, owner), "ok");
  });

  it("lets the owner reconnect their own account", () => {
    assert.equal(connectDecision("sub-friend", friend), "ok");
    assert.equal(connectDecision(null, operator), "ok", "the operator's NULL is the operator's");
  });

  it("keeps the operator's accounts for an admin", () => {
    assert.equal(connectDecision(null, owner), "ok");
    assert.equal(connectDecision(null, friend), "owned-by-another");
  });

  it("never lets anyone replace someone else's token, admin included", () => {
    assert.equal(connectDecision("sub-owner", friend), "owned-by-another");
    assert.equal(connectDecision("sub-friend", owner), "owned-by-another");
    assert.equal(connectDecision("sub-friend", operator), "owned-by-another");
  });
});

describe("account owners in the database", () => {
  it("records the owner on creation and never changes it on a reconnect", () => {
    const env = freshEnv();
    upsertAccount(env, "spotify-a", "A", "refresh-1", null, "sub-friend");
    assert.equal(accountOwner(env, "spotify-a"), "sub-friend");
    upsertAccount(env, "spotify-a", "A", "refresh-2", null, "sub-other");
    assert.equal(accountOwner(env, "spotify-a"), "sub-friend", "COALESCE keeps the first owner");
    assert.equal(getAccount(env, "spotify-a")?.refresh_token, "refresh-2");
    env.DB.close();
  });

  it("tells a new account (undefined) from the operator's (null)", () => {
    const env = freshEnv();
    upsertAccount(env, "spotify-legacy", "Legacy", "refresh", null);
    assert.equal(accountOwner(env, "spotify-legacy"), null);
    assert.equal(accountOwner(env, "spotify-unknown"), undefined);
    env.DB.close();
  });

  it("lets the first admin claim only the accounts that have no owner, once", () => {
    const env = freshEnv();
    upsertAccount(env, "spotify-legacy", "Legacy", "refresh", null);
    upsertAccount(env, "spotify-friend", "Friend", "refresh", null, "sub-friend");
    assert.equal(claimUnownedAccounts(env, "sub-owner"), 1);
    assert.equal(accountOwner(env, "spotify-legacy"), "sub-owner");
    assert.equal(accountOwner(env, "spotify-friend"), "sub-friend", "a friend's account is never claimed");
    assert.equal(claimUnownedAccounts(env, "sub-owner"), 0, "nothing left the second time");
    env.DB.close();
  });

  it("never serves the owner's Sésame subject with the account list", () => {
    const env = freshEnv();
    upsertAccount(env, "spotify-a", "A", "refresh", null, "sub-friend");
    const [row] = listAccounts(env);
    assert.equal("owner_sub" in row, false);
    assert.equal("refresh_token" in row, false);
    env.DB.close();
  });
});
