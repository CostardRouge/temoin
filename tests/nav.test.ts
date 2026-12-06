/**
 * Library's and System's addresses (2026-12-06): the views are named in the
 * URL as in the navigation, under their section; Library lands on Trends,
 * System on the first view the person may open; the old addresses forward
 * their whole query string (lib/nav.ts).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { isAdminOnlyPath } from "../lib/auth/admin-paths";
import { LIBRARY_LANDING, SECTIONS, sectionOf, SUBVIEWS, systemLanding, withQuery } from "../lib/nav";

const DASHBOARD = join(__dirname, "..", "app", "(dashboard)");

describe("Library's views", () => {
  it("lists Trends first, and lands there", () => {
    assert.deepEqual(
      SUBVIEWS.library?.map((v) => [v.label, v.href]),
      [
        ["Trends", "/library/trends"],
        ["Plays", "/library/plays"],
        ["Sessions", "/library/sessions"],
      ],
    );
    assert.equal(LIBRARY_LANDING, "/library/trends");
    assert.equal(SECTIONS.find((s) => s.id === "library")?.href, LIBRARY_LANDING);
    for (const v of SUBVIEWS.library ?? []) assert.equal(sectionOf(v.href)?.id, "library", v.href);
  });

  it("redirects /library and the old addresses to the view they named", () => {
    for (const [route, target] of [
      ["library", "LIBRARY_LANDING"],
      ["listening", '"/library/trends"'],
      ["events", '"/library/plays"'],
      ["playback", '"/library/sessions"'],
    ]) {
      const page = readFileSync(join(DASHBOARD, route, "page.tsx"), "utf8");
      assert.ok(page.includes(`redirect(withQuery(${target}, await searchParams))`), `/${route} forwards to ${target}`);
    }
  });
});

describe("System's views", () => {
  it("live under /system, named as in the navigation", () => {
    assert.deepEqual(
      SUBVIEWS.system?.map((v) => [v.label, v.href]),
      [
        ["Server", "/system/server"],
        ["Accounts", "/system/accounts"],
        ["Storage", "/system/storage"],
        ["Admin", "/system/admin"],
        ["Your data", "/system/your-data"],
      ],
    );
    for (const v of SUBVIEWS.system ?? []) assert.equal(sectionOf(v.href)?.id, "system", v.href);
  });

  it("land on the first view the person may open", () => {
    assert.equal(systemLanding(true), "/system/server");
    assert.equal(systemLanding(false), "/system/accounts");
    assert.equal(isAdminOnlyPath(systemLanding(false)), false);
    const page = readFileSync(join(DASHBOARD, "system", "page.tsx"), "utf8");
    assert.ok(page.includes("redirect(withQuery(systemLanding(isAdmin(access)), await searchParams))"));
  });

  it("redirects the old addresses to the view they named", () => {
    for (const [route, target] of [
      ["accounts", "/system/accounts"],
      ["database", "/system/storage"],
      ["admin", "/system/admin"],
      ["your-data", "/system/your-data"],
    ]) {
      const page = readFileSync(join(DASHBOARD, route, "page.tsx"), "utf8");
      assert.ok(page.includes(`redirect(withQuery("${target}", await searchParams))`), `/${route} forwards to ${target}`);
    }
  });
});

describe("withQuery", () => {
  it("returns the bare path when there is nothing to carry", () => {
    assert.equal(withQuery("/library/trends", {}), "/library/trends");
    assert.equal(withQuery("/library/trends", { day: undefined }), "/library/trends");
  });

  it("carries every parameter, repeated ones included, encoded", () => {
    assert.equal(
      withQuery("/library/trends", { account: "a b", artist: ["X", "Y&Z"], hour: "22" }),
      "/library/trends?account=a+b&artist=X&artist=Y%26Z&hour=22",
    );
  });
});
