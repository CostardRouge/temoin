/**
 * Every connected account is collected (docs/accounts.md, step 3): a round
 * runs a collector for each account, one after the other, each on its own
 * clock, and one account's failure stays that account's (lib/server/run-core.ts).
 * Alerts are throttled per account (lib/server/notify.ts). No network: the
 * collector run and ntfy are stubbed; an in-memory database as elsewhere.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { setAccountStatus, upsertAccount } from "../lib/server/db";
import { notifyOnce, notifyRecovered } from "../lib/server/notify";
import { ROUND_SPACING_MS, type RoundDeps, runRound } from "../lib/server/run-core";
import { collectionAccounts } from "../lib/server/spotify/auth";
import { type Account, AuthError, type Env, GLOBAL_SCOPE } from "../lib/server/types";

const MIGRATIONS = join(__dirname, "..", "migrations");

function freshEnv(extra: Partial<Env> = {}): Env {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  return { DB: db, NTFY_THROTTLE_HOURS: 6, ...extra } as unknown as Env;
}

const account = (id: string) => ({ id, display_name: id, status: "ok" }) as Account;

function deps(accounts: Account[], run: RoundDeps["run"], slept: number[] = []): RoundDeps {
  return {
    accounts: async () => accounts,
    run,
    sleep: async (ms) => {
      slept.push(ms);
    },
  };
}

describe("runRound", () => {
  it("runs every due account in order, spaced, and skips the others", async () => {
    const env = freshEnv();
    const ran: string[] = [];
    const slept: number[] = [];
    const results = await runRound(
      "liked",
      "cron",
      env,
      (id) => id !== "b",
      deps(
        [account("a"), account("b"), account("c")],
        async (_c, _t, _e, acc) => {
          ran.push(acc.id);
          return { status: "ok", fetched: 0, inserted: 0, account_id: acc.id };
        },
        slept
      )
    );
    assert.deepEqual(ran, ["a", "c"]);
    assert.deepEqual(results.map((r) => r.account_id), ["a", "c"]);
    assert.deepEqual(slept, [ROUND_SPACING_MS], "one pause between two runs, none before the first");
    env.DB.close();
  });

  it("keeps one account's failure to that account", async () => {
    const env = freshEnv();
    const results = await runRound(
      "played",
      "cron",
      env,
      undefined,
      deps([account("broken"), account("fine")], async (_c, _t, _e, acc) => {
        if (acc.id === "broken") throw new Error("unexpected");
        return { status: "ok", fetched: 1, inserted: 1, account_id: acc.id };
      })
    );
    assert.deepEqual(
      results.map((r) => [r.account_id, r.status]),
      [
        ["broken", "error"],
        ["fine", "ok"],
      ]
    );
    env.DB.close();
  });

  it("skips an account whose cadence check throws, and runs the next", async () => {
    const env = freshEnv();
    const ran: string[] = [];
    await runRound(
      "liked",
      "cron",
      env,
      (id) => {
        if (id === "a") throw new Error("database is locked");
        return true;
      },
      deps([account("a"), account("b")], async (_c, _t, _e, acc) => {
        ran.push(acc.id);
        return { status: "ok", fetched: 0, inserted: 0, account_id: acc.id };
      })
    );
    assert.deepEqual(ran, ["b"]);
    env.DB.close();
  });

  it("logs a run under the global scope when there is no account to collect (I1)", async () => {
    const env = freshEnv();
    const results = await runRound("played", "cron", env, undefined, {
      ...deps([], async () => assert.fail("nothing to run")),
      accounts: async () => {
        throw new AuthError("no connected account");
      },
    });
    assert.deepEqual(results, [{ status: "error", fetched: 0, inserted: 0, account_id: GLOBAL_SCOPE }]);
    const row = env.DB.prepare(`SELECT account_id, status, error FROM poller_runs`).get() as {
      account_id: string;
      status: string;
      error: string;
    };
    assert.equal(row.account_id, GLOBAL_SCOPE);
    assert.equal(row.status, "error");
    assert.match(row.error, /no connected account/);
    env.DB.close();
  });
});

describe("collectionAccounts", () => {
  it("collects every account, revoked included, in connection order", async () => {
    const env = freshEnv();
    upsertAccount(env, "first", "First", "r1", null, "sub-a");
    upsertAccount(env, "second", "Second", "r2", null, "sub-b");
    setAccountStatus(env, "second", "revoked");
    assert.deepEqual(
      (await collectionAccounts(env)).map((a) => [a.id, a.status]),
      [
        ["first", "ok"],
        ["second", "revoked"],
      ],
      "a revoked account is retried: its run tries the token once more"
    );
    env.DB.close();
  });

  it("says loudly that nothing is connected, without a legacy token", async () => {
    const env = freshEnv();
    await assert.rejects(collectionAccounts(env), AuthError);
    env.DB.close();
  });
});

describe("notifyOnce per account", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("throttles each account on its own, and recovers each on its own", async () => {
    const env = freshEnv({ NTFY_URL: "http://ntfy.invalid/temoin" });
    const sent: string[] = [];
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      sent.push(String(init?.body));
      return new Response("");
    }) as typeof fetch;
    const msg = (who: string) => ({ title: "revoked", message: who });

    assert.equal(await notifyOnce(env, "auth", msg("owner"), "owner"), true);
    assert.equal(await notifyOnce(env, "auth", msg("owner again"), "owner"), false, "same account: throttled");
    assert.equal(await notifyOnce(env, "auth", msg("friend"), "friend"), true, "another account still alerts");

    await notifyRecovered(env, "auth", { title: "back", message: "friend back" }, "friend");
    await notifyRecovered(env, "auth", { title: "back", message: "nobody" }, "never-alerted");
    assert.deepEqual(sent, ["owner", "friend", "friend back"]);
    env.DB.close();
  });
});
