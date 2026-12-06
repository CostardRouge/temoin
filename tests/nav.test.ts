/**
 * Library's addresses (2026-12-06): the views are named in the URL as in the
 * navigation, Trends first and where Library lands, and the old addresses
 * forward their whole query string (lib/nav.ts).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { LIBRARY_LANDING, SECTIONS, sectionOf, SUBVIEWS, withQuery } from "../lib/nav";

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
