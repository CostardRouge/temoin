/**
 * The adaptive playback cadence (lib/server/playback-cadence.ts): fast while
 * playing and right after, doubling once idle up to a ceiling, a higher
 * ceiling in the hours the account's own history leaves empty.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type CadenceOptions, hourOfWeek, nextCadence, PROFILE_MIN_DAYS, quietHours } from "../lib/server/playback-cadence";

const o: CadenceOptions = { pollSeconds: 30, idlePollSeconds: 60, idleAfter: 4, idleMaxSeconds: 300, quietMaxSeconds: 1800 };

describe("nextCadence", () => {
  it("polls at the fast cadence while playing and for the first idle polls", () => {
    assert.deepEqual(nextCadence(true, 0, true, o), { seconds: 30, reason: "playing" });
    assert.deepEqual(nextCadence(false, 3, true, o), { seconds: 30, reason: "just idle" });
  });

  it("doubles once idle, up to the idle ceiling", () => {
    assert.deepEqual(
      [4, 5, 6, 7, 8, 50].map((n) => nextCadence(false, n, false, o).seconds),
      [60, 120, 240, 300, 300, 300]
    );
    assert.equal(nextCadence(false, 6, false, o).reason, "idle, backing off");
  });

  it("goes up to the quiet ceiling in a quiet hour", () => {
    assert.deepEqual(
      [4, 6, 8, 9, 10_000].map((n) => nextCadence(false, n, true, o).seconds),
      [60, 240, 960, 1800, 1800]
    );
    assert.equal(nextCadence(false, 9, true, o).reason, "quiet hour");
  });

  it("never polls faster than the playing cadence, whatever the settings", () => {
    assert.equal(nextCadence(false, 4, false, { ...o, idlePollSeconds: 5 }).seconds, 30);
  });
});

describe("hourOfWeek", () => {
  it("counts from Monday midnight in the given zone", () => {
    // 2026-11-30 is a Monday.
    assert.equal(hourOfWeek("UTC", Date.parse("2026-11-30T00:30:00Z")), 0);
    assert.equal(hourOfWeek("UTC", Date.parse("2026-12-06T23:30:00Z")), 167);
    // 23:30 UTC on Sunday is already Monday 00:30 in Paris (UTC+1 in winter).
    assert.equal(hourOfWeek("Europe/Paris", Date.parse("2026-12-06T23:30:00Z")), 0);
  });
});

describe("quietHours", () => {
  const day = 86_400_000;
  const now = Date.parse("2026-12-04T12:00:00Z");

  it("says nothing on less than two weeks of history", () => {
    assert.equal(quietHours([], "UTC", now), null);
    assert.equal(quietHours([now - (PROFILE_MIN_DAYS - 1) * day], "UTC", now), null);
  });

  it("is every hour of the week no play ever fell in", () => {
    // Plays every evening at 20:xx for three weeks.
    const plays = Array.from({ length: 21 }, (_, i) => Date.parse("2026-11-13T20:15:00Z") + i * day);
    const quiet = quietHours(plays, "UTC", now)!;
    for (let d = 0; d < 7; d++) assert.equal(quiet.has(d * 24 + 20), false, `day ${d} at 20:00 is busy`);
    assert.equal(quiet.has(3), true, "Monday 03:00 never carried a play");
    assert.equal(quiet.size, 168 - 7);
  });
});
