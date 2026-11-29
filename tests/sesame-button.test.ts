/**
 * « Sign in with Sésame » is copied from Sésame's reference (/brand on Sésame,
 * src/lib/signin-button.ts there): these tests hold the copy to it, so a local
 * "improvement" fails here instead of drifting from the other apps.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SesameButton } from "../components/SesameButton";
import { SESAME_ERRORS } from "../lib/auth/sesame-errors";

describe("the Sésame button", () => {
  it("draws the reference's plate, arch with its vermilion dot, and words", () => {
    const html = renderToStaticMarkup(
      createElement(SesameButton, { href: "/api/auth/sesame/login?next=%2F", size: "lg", wide: true }),
    );
    assert.match(html, /^<a class="sesame-button lg wide" href="\/api\/auth\/sesame\/login\?next=%2F">/);
    assert.match(html, /<svg class="sesame-arch" viewBox="14 14 36 36"/);
    assert.match(html, /stroke="currentColor"/);
    assert.match(html, /fill="#d9442a"/);
    assert.match(html, /<span>Sign in with Sésame<\/span><\/a>$/);
  });

  it("ships the reference's CSS, in Sésame's colours", () => {
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    for (const rule of [
      ".sesame-button { display: inline-flex; align-items: center; justify-content: center; gap: 10px; box-sizing: border-box; min-height: 44px; padding: 0 18px 0 14px; border: 1.5px solid #1b1813; border-radius: 10px; background: #1b1813; color: #f4f0e7; font: inherit; font-size: 15px; font-weight: 600; line-height: 1.2; text-decoration: none; white-space: nowrap; cursor: pointer; }",
      ".sesame-button.lg { min-height: 52px; font-size: 16px; }",
    ]) {
      assert.ok(css.includes(rule), rule.slice(0, 40));
    }
  });

  it("says the house's three failures in the reference's words", () => {
    assert.deepEqual(SESAME_ERRORS, {
      expired: "The sign-in with Sésame took too long or started in another tab. Try again.",
      refused: "Sésame did not let you into Témoin. Ask the person who runs it for access.",
      failed: "Sésame could not be reached, or its answer could not be checked. Try again in a moment.",
    });
  });
});
