/**
 * The Prometheus endpoint (lib/server/metrics.ts): what the homelab's Grafana
 * alerts on must read back from the database as written, the text must be the
 * exposition format, the token must gate it, and no Spotify identity may leak
 * into Prometheus' history. An in-memory database with every migration
 * applied, as in events.test.ts; nothing touches a file or the network.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { insertGap, insertRaw, logRun, setAccountStatus, setGlobalState, setState, upsertAccount } from "../lib/server/db";
import { accountLabel, collectMetrics, type Metric, metricsAccess, renderMetrics } from "../lib/server/metrics";
import type { Env } from "../lib/server/types";

const MIGRATIONS = join(__dirname, "..", "migrations");

function freshEnv(): Env {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  return { DB: db } as unknown as Env;
}

/** The value of one sample, found by metric name and an exact label set. */
function value(metrics: Metric[], name: string, labels: Record<string, string> = {}): number | undefined {
  const m = metrics.find((x) => x.name === name);
  const want = JSON.stringify(Object.entries(labels).sort());
  return m?.samples.find((s) => JSON.stringify(Object.entries(s.labels ?? {}).sort()) === want)?.value;
}

describe("collectMetrics", () => {
  it("reads collection health back per account, under an opaque label", () => {
    const env = freshEnv();
    const now = Date.now();
    const recent = new Date(now - 60_000).toISOString();
    upsertAccount(env, "owner_spotify_id", "Owner", "refresh-a", "user-read-recently-played");
    upsertAccount(env, "friend_spotify_id", "Friend", "refresh-b", null);
    setAccountStatus(env, "friend_spotify_id", "revoked");

    setState(env, "owner_spotify_id", "played.last_success_at", "2026-12-01T10:00:00.000Z");
    logRun(env, "owner_spotify_id", "played", "cron", recent, "ok", 50, 3, null);
    logRun(env, "friend_spotify_id", "played", "cron", recent, "error", 0, 0, "AuthError: refused");
    insertRaw(env, "owner_spotify_id", "played", 200, "https://api.spotify.com/v1/me/player/recently-played", "{}");
    insertRaw(env, "owner_spotify_id", "played", 429, "https://api.spotify.com/v1/me/player/recently-played", null);
    insertGap(env, "owner_spotify_id", "played", "2026-11-30T01:00:00Z", "2026-11-30T05:00:00Z", "buffer outrun");
    setGlobalState(env, "ratelimit.limited_until", new Date(now + 600_000).toISOString());

    const m = collectMetrics(env, { version: "9.9.9", schedulerEnabled: true, now });
    const owner = accountLabel("owner_spotify_id");
    const friend = accountLabel("friend_spotify_id");

    assert.equal(value(m, "temoin_build_info", { version: "9.9.9" }), 1);
    assert.equal(value(m, "temoin_scheduler_enabled"), 1);
    assert.equal(value(m, "temoin_accounts", { status: "ok" }), 1);
    assert.equal(value(m, "temoin_accounts", { status: "revoked" }), 1);
    assert.equal(value(m, "temoin_account_connected", { account: owner }), 1);
    assert.equal(value(m, "temoin_account_connected", { account: friend }), 0);
    assert.equal(
      value(m, "temoin_collector_last_success_timestamp_seconds", { account: owner, collector: "played" }),
      Date.parse("2026-12-01T10:00:00.000Z") / 1000
    );
    assert.equal(
      value(m, "temoin_collector_last_success_timestamp_seconds", { account: friend, collector: "played" }),
      undefined,
      "absent until a first success, so an alert cannot read a fake zero as ancient"
    );
    assert.equal(value(m, "temoin_collector_last_run_status", { account: friend, collector: "played", status: "error" }), 1);
    assert.equal(value(m, "temoin_collector_last_run_status", { account: friend, collector: "played", status: "ok" }), 0);
    assert.equal(value(m, "temoin_collector_runs_24h", { account: owner, collector: "played", status: "ok" }), 1);
    assert.equal(value(m, "temoin_spotify_requests_24h", { collector: "played", code: "200" }), 1);
    assert.equal(value(m, "temoin_spotify_requests_24h", { collector: "played", code: "429" }), 1);
    assert.equal(value(m, "temoin_gaps", { account: owner }), 1);
    assert.equal(value(m, "temoin_rate_limited"), 1);
    assert.ok((value(m, "temoin_rate_limited_until_timestamp_seconds") ?? 0) > now / 1000);
    assert.equal(m.find((x) => x.name === "temoin_database_bytes"), undefined, "nothing to measure in memory");
    env.DB.close();
  });

  it("never writes a Spotify id or display name into the exposition", () => {
    const env = freshEnv();
    upsertAccount(env, "owner_spotify_id", "Owner Name", "refresh-a", null);
    setState(env, "owner_spotify_id", "played.last_success_at", new Date().toISOString());
    const text = renderMetrics(collectMetrics(env, { version: "1.0.0", schedulerEnabled: false }));
    assert.doesNotMatch(text, /owner_spotify_id|Owner Name|refresh-a/);
    assert.match(text, new RegExp(`account="${accountLabel("owner_spotify_id")}"`));
    env.DB.close();
  });

  it("reports no cooldown once it has expired", () => {
    const env = freshEnv();
    setGlobalState(env, "ratelimit.limited_until", new Date(Date.now() - 1000).toISOString());
    const m = collectMetrics(env, { version: "1.0.0", schedulerEnabled: true });
    assert.equal(value(m, "temoin_rate_limited"), 0);
    assert.equal(value(m, "temoin_rate_limited_until_timestamp_seconds"), 0);
    env.DB.close();
  });
});

describe("accountLabel", () => {
  it("is stable, eight hex characters, and names the global scope plainly", () => {
    assert.equal(accountLabel("abc"), accountLabel("abc"));
    assert.match(accountLabel("abc"), /^[0-9a-f]{8}$/);
    assert.notEqual(accountLabel("abc"), accountLabel("abd"));
    assert.equal(accountLabel(""), "none");
  });
});

describe("renderMetrics", () => {
  it("writes HELP and TYPE once per metric, then one line per sample, escaping label values", () => {
    const text = renderMetrics([
      { name: "a_total", help: "First.", type: "counter", samples: [{ value: 3 }] },
      { name: "b", help: "Second.", type: "gauge", samples: [{ labels: { x: 'q"uo\\te\nnl', y: "2" }, value: 1.5 }] },
    ]);
    assert.equal(
      text,
      [
        "# HELP a_total First.",
        "# TYPE a_total counter",
        "a_total 3",
        "# HELP b Second.",
        "# TYPE b gauge",
        'b{x="q\\"uo\\\\te\\nnl",y="2"} 1.5',
        "",
      ].join("\n")
    );
  });
});

describe("metricsAccess", () => {
  it("is off while no token is configured, whatever the request carries", () => {
    assert.equal(metricsAccess("Bearer anything", undefined), "off");
    assert.equal(metricsAccess(null, ""), "off");
  });

  it("answers only to the exact bearer token", () => {
    const token = "a-long-random-metrics-token-for-tests";
    assert.equal(metricsAccess(`Bearer ${token}`, token), "ok");
    assert.equal(metricsAccess(`bearer ${token}`, token), "ok", "the scheme is case-insensitive");
    assert.equal(metricsAccess(null, token), "denied");
    assert.equal(metricsAccess(token, token), "denied", "a bare token is not a bearer credential");
    assert.equal(metricsAccess(`Bearer ${token}x`, token), "denied");
    assert.equal(metricsAccess("Basic Zm9vOmJhcg==", token), "denied");
  });
});
