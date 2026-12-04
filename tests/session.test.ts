/**
 * The session says who is signed in and with which role (lib/auth/jwt.ts,
 * lib/auth/session.ts — docs/accounts.md, "Toward several people", step 1).
 * What matters: a token round-trips; a cookie minted before identities
 * existed keeps the single operator signed in under AUTH_MODE=token but names
 * nobody under Sésame; a token-mode cookie is worthless after a switch to
 * Sésame; only an exact `admin` claim is admin.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { SignJWT } from "jose";
import { LOCAL_SUB, SESAME_SESSION_MAX_AGE_S, SESSION_MAX_AGE_S, signSessionToken, verifySessionToken } from "../lib/auth/jwt";
import { ownerSubFor, roleFromClaim, sessionFromClaims } from "../lib/auth/session";

const SECRET = "test-jwt-secret-0123456789abcdef0123456789";

before(() => {
  process.env.JWT_SECRET = SECRET;
});

/** A token as the server signed them before 2026-12-02. */
async function legacyToken(): Promise<string> {
  return new SignJWT({ sub: "admin" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(new TextEncoder().encode(SECRET));
}

describe("signSessionToken / verifySessionToken", () => {
  it("round-trips the subject and the role", async () => {
    const claims = await verifySessionToken(await signSessionToken({ sub: "sesame-sub-1", role: "user" }));
    assert.equal(sessionFromClaims(claims, "sesame")?.sub, "sesame-sub-1");
    assert.equal(sessionFromClaims(claims, "sesame")?.role, "user");
  });

  it("lasts a day under Sésame and thirty days by default", async () => {
    assert.equal(SESAME_SESSION_MAX_AGE_S, 86_400, "a role change reaches Témoin within a day");
    assert.equal(SESSION_MAX_AGE_S, 30 * 86_400);
    const life = async (ttl?: number) => {
      const claims = (await verifySessionToken(await signSessionToken({ sub: "s", role: "user" }, ttl))) as {
        iat: number;
        exp: number;
      };
      return claims.exp - claims.iat;
    };
    assert.equal(await life(SESAME_SESSION_MAX_AGE_S), 86_400);
    assert.equal(await life(), 30 * 86_400);
  });

  it("refuses a token signed with another secret, or tampered with", async () => {
    const forged = await new SignJWT({ sub: "x", role: "admin", v: 2 })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("another-secret-entirely-0123456789"));
    assert.equal(await verifySessionToken(forged), null);
    const good = await signSessionToken({ sub: "a", role: "user" });
    const [h, , sig] = good.split(".");
    const promoted = Buffer.from(JSON.stringify({ sub: "a", role: "admin", v: 2 })).toString("base64url");
    assert.equal(await verifySessionToken(`${h}.${promoted}.${sig}`), null, "a role edited in the cookie fails the signature");
  });
});

describe("sessionFromClaims", () => {
  it("keeps a pre-identity cookie signed in as the operator in token mode", async () => {
    const claims = await verifySessionToken(await legacyToken());
    assert.deepEqual(sessionFromClaims(claims, "token"), { sub: LOCAL_SUB, role: "admin" });
  });

  it("refuses a pre-identity cookie under Sésame: it names nobody", async () => {
    const claims = await verifySessionToken(await legacyToken());
    assert.equal(sessionFromClaims(claims, "sesame"), null);
  });

  it("refuses a token-mode session once the instance runs on Sésame", () => {
    assert.equal(sessionFromClaims({ sub: LOCAL_SUB, role: "admin", v: 2 }, "sesame"), null);
    assert.deepEqual(sessionFromClaims({ sub: LOCAL_SUB, role: "admin", v: 2 }, "token"), { sub: LOCAL_SUB, role: "admin" });
  });

  it("refuses malformed claims", () => {
    assert.equal(sessionFromClaims(null, "token"), null);
    assert.equal(sessionFromClaims({ sub: "", role: "admin", v: 2 }, "sesame"), null);
    assert.equal(sessionFromClaims({ sub: "a", role: "root", v: 2 }, "sesame"), null);
    assert.equal(sessionFromClaims({ sub: 42, role: "user", v: 2 }, "sesame"), null);
    assert.equal(sessionFromClaims({ sub: "someone" }, "token"), null, "only the exact legacy shape is adopted");
  });
});

describe("roleFromClaim", () => {
  it("is admin only for exactly 'admin'", () => {
    assert.equal(roleFromClaim("admin"), "admin");
    for (const claim of [undefined, null, "", "Admin", "user", "viewer", ["admin"], { role: "admin" }]) {
      assert.equal(roleFromClaim(claim), "user", `${JSON.stringify(claim)} is not admin`);
    }
  });
});

describe("ownerSubFor", () => {
  it("is the Sésame subject, or null for the operator of a token or proxy instance", () => {
    assert.equal(ownerSubFor({ sub: "sesame-sub-1", role: "user" }), "sesame-sub-1");
    assert.equal(ownerSubFor({ sub: LOCAL_SUB, role: "admin" }), null);
    assert.equal(ownerSubFor(null), null);
  });
});
