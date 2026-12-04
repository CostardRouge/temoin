/**
 * Who reads which account's history (lib/server/access.ts, docs/accounts.md
 * step 2), on an in-memory database with every migration applied: a person
 * under Sésame reads their own accounts only, admin included; the single
 * operator of a token or proxy instance reads everything, as before; a
 * person with no account defaults to nothing, never to someone else's.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { LOCAL_SUB } from "../lib/auth/jwt";
import { NO_ACCOUNT, accessFor, canRead, defaultScope, onlyReadable, resolveScope } from "../lib/server/access";
import { insertEvents, listEvents, setActiveAccountId, upsertAccount } from "../lib/server/db";
import { authStatus } from "../lib/server/spotify/auth";
import { type Env, GLOBAL_SCOPE } from "../lib/server/types";

const MIGRATIONS = join(__dirname, "..", "migrations");

/** Two people: the owner (admin) with one account, collected; a friend with one. */
function twoPeople(): Env {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  const env = { DB: db, PLAYBACK_ENABLED: false } as unknown as Env;
  upsertAccount(env, "spotify-owner", "Owner", "refresh-o", "user-read-recently-played user-library-read", "sub-owner");
  upsertAccount(env, "spotify-friend", "Friend", "refresh-f", "user-read-recently-played user-library-read", "sub-friend");
  setActiveAccountId(env, "spotify-owner");
  return env;
}

const owner = { sub: "sub-owner", role: "admin" as const };
const friend = { sub: "sub-friend", role: "user" as const };
const newcomer = { sub: "sub-newcomer", role: "user" as const };
const operator = { sub: LOCAL_SUB, role: "admin" as const };

describe("accessFor", () => {
  it("gives a person under Sésame their own accounts, admin included", () => {
    const env = twoPeople();
    assert.deepEqual(accessFor(env, owner).accounts.map((a) => a.id), ["spotify-owner"]);
    assert.deepEqual(accessFor(env, friend).accounts.map((a) => a.id), ["spotify-friend"]);
    assert.equal(canRead(accessFor(env, owner), "spotify-friend"), false, "admin does not read a friend's history");
    env.DB.close();
  });

  it("gives the operator of a token or proxy instance every account", () => {
    const env = twoPeople();
    const a = accessFor(env, operator);
    assert.equal(a.all, true);
    assert.deepEqual(a.accounts.map((x) => x.id).sort(), ["spotify-friend", "spotify-owner"]);
    env.DB.close();
  });
});

describe("resolveScope", () => {
  it("defaults to the collected account when it is theirs, else to their own", () => {
    const env = twoPeople();
    assert.equal(defaultScope(env, accessFor(env, owner)), "spotify-owner");
    assert.equal(defaultScope(env, accessFor(env, friend)), "spotify-friend", "never the owner's collected account");
    env.DB.close();
  });

  it("defaults to nothing for someone with no account", () => {
    const env = twoPeople();
    const scope = resolveScope(env, accessFor(env, newcomer), null);
    assert.equal(scope, NO_ACCOUNT);
    insertEvents(env, "spotify-owner", [
      { id: "e1", ts_utc: "2026-12-01T08:00:00Z", type: "listen", source: "spotify", duration_s: 200, title: "T", subtitle: "A", payload: "{}" },
    ]);
    assert.equal(listEvents(env, scope!, { limit: 10, offset: 0 }).total, 0, "NO_ACCOUNT matches no row");
    env.DB.close();
  });

  it("refuses an account the person may not read, whatever their role", () => {
    const env = twoPeople();
    assert.equal(resolveScope(env, accessFor(env, friend), "spotify-owner"), null);
    assert.equal(resolveScope(env, accessFor(env, owner), "spotify-friend"), null);
    assert.equal(resolveScope(env, accessFor(env, friend), GLOBAL_SCOPE), "spotify-friend", "an empty id is no id");
    assert.equal(resolveScope(env, accessFor(env, friend), "spotify-friend"), "spotify-friend");
    env.DB.close();
  });

  it("takes the operator's ?account= at its word, as before owners existed", () => {
    const env = twoPeople();
    assert.equal(resolveScope(env, accessFor(env, operator), "spotify-friend"), "spotify-friend");
    assert.equal(resolveScope(env, accessFor(env, operator), "whatever"), "whatever");
    env.DB.close();
  });
});

describe("onlyReadable and authStatus", () => {
  it("drop every account the person may not read", () => {
    const env = twoPeople();
    const a = accessFor(env, friend);
    assert.deepEqual(onlyReadable(a, { "spotify-owner": 10, "spotify-friend": 3 }), { "spotify-friend": 3 });
    const status = authStatus(env, a);
    assert.deepEqual(status.accounts.map((x) => x.id), ["spotify-friend"]);
    assert.equal(status.active_account_id, null, "the owner's collected account is not named to a friend");
    assert.equal(authStatus(env, accessFor(env, owner)).active_account_id, "spotify-owner");
    assert.equal(authStatus(env).accounts.length, 2, "without an access (CLI, scheduler): every account");
    env.DB.close();
  });
});
