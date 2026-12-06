/**
 * The instance's pages and actions are the admin's (lib/auth/admin-paths.ts):
 * the gate checks them, and the navigation never offers them to a `user`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { isAdminOnlyPath } from "../lib/auth/admin-paths";
import { SECTIONS, sectionOf, sectionsFor, subviewsFor } from "../lib/nav";

describe("isAdminOnlyPath", () => {
  it("covers the instance: server, storage and backups", () => {
    for (const p of ["/system/server", "/system/storage", "/system/admin", "/admin", "/database", "/api/database", "/api/backup"]) {
      assert.equal(isAdminOnlyPath(p), true, p);
    }
  });

  it("leaves a person's own pages and actions open", () => {
    for (const p of [
      "/",
      "/trace",
      "/journal",
      "/library/trends",
      "/library/plays",
      "/library/sessions",
      "/system", // the landing: it routes a user to their Accounts
      "/system/accounts",
      "/system/your-data",
      "/accounts",
      "/your-data",
      "/api/accounts",
      "/api/accounts/forget",
      "/api/accounts/disconnect",
      "/api/events",
      "/api/export",
      "/api/status",
      "/api/spotify/login",
      "/api/run", // a person runs their own accounts since step 3
      "/systemic", // a prefix is a path segment, not a string prefix
    ]) {
      assert.equal(isAdminOnlyPath(p), false, p);
    }
  });

  it("is what the gate checks", () => {
    const proxy = readFileSync(join(__dirname, "..", "proxy.ts"), "utf8");
    assert.match(proxy, /session\.role !== "admin" && isAdminOnlyPath\(pathname\)/);
  });
});

describe("navigation by role", () => {
  it("offers an admin the five places unchanged", () => {
    assert.deepEqual(sectionsFor(true), SECTIONS);
    assert.deepEqual(subviewsFor("system", true)?.map((v) => v.href), ["/system/server", "/system/accounts", "/system/storage", "/system/admin", "/system/your-data"]);
  });

  it("offers a user their Accounts page in place of System, and no admin-only link", () => {
    const sections = sectionsFor(false);
    assert.equal(sections.length, SECTIONS.length);
    for (const s of sections) {
      for (const r of s.routes) assert.equal(isAdminOnlyPath(r), false, `${s.id} owns ${r}`);
      assert.equal(isAdminOnlyPath(s.href), false, `${s.id} links ${s.href}`);
    }
    assert.equal(sectionOf("/system/accounts", false)?.label, "Accounts");
    assert.equal(sectionOf("/system/your-data", false)?.label, "Accounts");
    assert.deepEqual(subviewsFor("system", false)?.map((v) => v.href), ["/system/accounts", "/system/your-data"], "their accounts and their data");
    assert.deepEqual(subviewsFor("library", false)?.map((v) => v.href), ["/library/trends", "/library/plays", "/library/sessions"]);
  });
});
