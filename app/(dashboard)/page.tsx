import Link from "next/link";
import { pageScope } from "@/lib/auth/viewer";
import { NO_ACCOUNT, canRead } from "@/lib/server/access";
import { getEnv } from "@/lib/server/runtime";
import { healthSnapshot, statsSnapshot } from "@/lib/server/db";
import {
  playbackCadence,
  playbackOptionsFromProcess,
  schedulerEnabled,
  schedulerOptionsFromProcess,
} from "@/lib/server/scheduler";
import { authStatus } from "@/lib/server/spotify/auth";
import { getRateLimit } from "@/lib/server/spotify/api";
import { pollsToday, traceDays } from "@/lib/server/trace";
import { formatTimestamp, relativeFromNow } from "@/lib/format";
import { ago, verdict } from "@/lib/verdict";
import { renderTime } from "@/lib/clock";
import type { RowTone } from "@/components/Row";
import RunNowButton from "@/components/RunNowButton";
import TraceStrip, { traceLabel, weekdayOf } from "@/components/TraceStrip";

type RecentRun = {
  collector: string;
  trigger_kind: string;
  started_at: string;
  status: "ok" | "partial" | "error";
  items_fetched: number;
  items_inserted: number;
};

type Gap = { id: number; collector: string; from_utc: string; to_utc: string; note: string | null };

const RUN_TONE: Record<RecentRun["status"], "ok" | "warn" | "bad"> = { ok: "ok", partial: "warn", error: "bad" };

/** Same freshness bands as the old UI: ok within the expected window, warn to 4×, bad past that. */
function freshness(iso: string | null, expectedMs: number): RowTone {
  if (!iso) return "none";
  const age = Date.now() - Date.parse(iso);
  if (age <= expectedMs) return "ok";
  if (age <= expectedMs * 4) return "warn";
  return "bad";
}

const FRESH_WORD: Record<string, string> = { ok: "on time", warn: "late", bad: "stale", none: "never" };

/** "in 23 min" / "due now" — when the in-process scheduler should poll next. */
function nextPoll(lastSuccess: string | null, everyMinutes: number, nowMs: number): string {
  if (!lastSuccess) return "due now";
  const due = Date.parse(lastSuccess) + everyMinutes * 60_000;
  const m = Math.ceil((due - nowMs) / 60_000);
  return m <= 0 ? "due now" : `in ${m} min`;
}

/** The hours under every trace: the strip is a local day, midnight to midnight. */
function HourAxis() {
  return (
    <div className="flex justify-between font-[family-name:var(--mono)] text-[11px] text-[color:var(--ink-2)]" aria-hidden>
      <span>00</span>
      <span>06</span>
      <span>12</span>
      <span>18</span>
      <span>24</span>
    </div>
  );
}

/**
 * The Overview — Témoin's "now" (the design lab's fusion, 2026-11-27).
 *
 * Order of reading, on every viewport: the voyant and one sentence (healthy or
 * not, in under two seconds), what to do about it, then the evidence — today's
 * trace on a phone, the dial and the week on a desk — and the details last.
 * Since 2026-11-27 (design lab iteration 2) the "Stored data" and "Server"
 * panels are gone from here: the counts live beside the runs on the Journal,
 * the server read-out on System. Each fact has one home.
 * The verdict comes from lib/verdict.ts, the same tree the top bar uses on
 * every other page, so the two can never disagree.
 */
/** "every 4 min · idle, backing off" — the cadence the ticker chose, or its rule when it has not polled yet. */
function playbackLine(
  live: ReturnType<typeof playbackCadence>,
  o: { pollSeconds: number; idleMaxSeconds: number }
): string {
  const every = (s: number) => (s < 120 ? `every ${s} s` : `every ${Math.round(s / 60)} min`);
  if (live?.paused) return "paused after an error";
  if (!live || !live.cadence) return `${every(o.pollSeconds)} while playing, slower when idle`;
  return `${every(live.cadence.seconds)} · ${live.cadence.reason}`;
}

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; auth_error?: string; account?: string }>;
}) {
  const { connected, auth_error, account } = await searchParams;
  const env = getEnv();
  const now = renderTime();
  const { access, scope } = await pageScope(env, account);
  // /api/run runs the account being viewed (docs/accounts.md, step 3), so the
  // buttons show whenever there is one of this person's accounts to run.
  const canRun = scope !== NO_ACCOUNT && (access.all || canRead(access, scope));
  const health = healthSnapshot(env, scope);
  const stats = statsSnapshot(env, scope);
  const sched = schedulerEnabled() ? schedulerOptionsFromProcess() : null;
  const pb = playbackOptionsFromProcess();
  const auth = authStatus(env, access);
  const rate = getRateLimit(env);
  const tz = env.TIMEZONE;

  // The account on screen: every account is collected (docs/accounts.md, step 3),
  // so the verdict speaks of the one being viewed, not of an "active" pointer.
  const active = auth.accounts.find((a) => a.id === scope);
  const v = verdict(
    {
      playedLastSuccess: health.collector_played_last_success,
      connected: auth.connected,
      activeRevoked: active?.status === "revoked",
      rateLimitedUntil: rate.limited ? rate.until : null,
      playedEveryMinutes: sched?.playedEveryMinutes ?? null,
    },
    now
  );

  const week = traceDays(env, scope, tz, now, 7);
  const today = week[week.length - 1];
  const polls = pollsToday(env, scope, tz, now);
  const weekPlays = week.reduce((n, d) => n + d.total, 0);

  const expPlayed = (sched ? sched.playedEveryMinutes * 3 : 90) * 60_000;
  const expLiked = (sched ? sched.likedEveryHours * 1.5 : 36) * 3_600_000;
  const collectors = [
    { id: "played", iso: health.collector_played_last_success, cadence: sched ? `every ${sched.playedEveryMinutes} min` : "systemd timer", tone: freshness(health.collector_played_last_success, expPlayed) },
    { id: "liked", iso: health.collector_liked_last_success, cadence: sched ? `every ${sched.likedEveryHours} h` : "systemd timer", tone: freshness(health.collector_liked_last_success, expLiked) },
    ...(health.playback.enabled
      ? [
          {
            id: "playback",
            iso: health.playback.last_success,
            // The live cadence, and why (lib/server/playback-cadence.ts): honest
            // about a poll that is slow on purpose. Fresh within 1.5 × the
            // slowest it is allowed to be, the quiet-hour ceiling.
            cadence: playbackLine(playbackCadence(scope), pb),
            tone: freshness(health.playback.last_success, pb.quietMaxSeconds * 1500),
          },
        ]
      : []),
  ];

  const gaps = stats.gaps as Gap[];
  const recentRuns = (stats.last_20_runs as RecentRun[]).slice(0, 5);
  const latestGap = gaps[0];

  // The dial: one tick per poll where it happened, hour marks for the rest of
  // the day, and the pen at "now". Angles are fractions of the LOCAL day.
  const nowFrac = today.until / 96;
  const dial = [
    ...Array.from({ length: 24 }, (_, h) => ({ deg: h * 15, cls: "bg-[color:var(--line-strong)]", len: h % 6 === 0 ? 14 : 8 })),
    ...polls.polls.map((p) => ({ deg: p.at * 360, cls: p.ok ? "bg-[color:var(--ink)]" : "bg-[color:var(--warn)]", len: 14 })),
    { deg: nowFrac * 360, cls: "bg-[color:var(--pen)]", len: 22 },
  ];

  const lastLine = `Last poll ${ago(health.collector_played_last_success, now)}${sched ? ` · next ${nextPoll(health.collector_played_last_success, sched.playedEveryMinutes, now)}` : ""}`;

  return (
    // @container: the top pair splits on the width of the page column, not of
    // the viewport. Beside a 240 px sidebar, a 1024 px window leaves ~720 px,
    // where the 1.3:1 split squeezed the status card's collectors to ~30 px
    // ("6m ago · on time" broke letter by letter, Run now overflowed the card,
    // and Safari scrolled the whole page sideways). Below 56rem the two cards
    // stack, each full width.
    <div className="@container grid max-w-6xl gap-4 md:gap-5">
      {connected && (
        <div role="status" className="alert">
          <p>
            Account <strong>{connected}</strong> connected — collection targets it from the next run.
          </p>
        </div>
      )}
      {auth_error === "being_forgotten" ? (
        <div role="alert" className="alert bad">
          <p>That Spotify account is still being erased. Nothing was changed: connect it again in a minute.</p>
        </div>
      ) : auth_error === "owned_by_another" ? (
        <div role="alert" className="alert bad">
          <p>
            That Spotify account belongs to another person of this instance. Nothing was changed: only they can
            reconnect it.
          </p>
        </div>
      ) : auth_error && (
        <div role="alert" className="alert bad">
          <p>
            Spotify connection failed: <code className="font-[family-name:var(--mono)]">{auth_error}</code>. Try
            again from the Accounts page.
          </p>
        </div>
      )}

      <div className="grid gap-4 md:gap-5 @4xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        {/* The verdict. On a phone it sits on the paper itself; on a desk it is a sheet. */}
        <section className="flex min-w-0 flex-col gap-3 pt-2 md:rounded-[24px] md:border md:border-[color:var(--line)] md:bg-[color:var(--surface)] md:p-8">
          <div className="flex items-center gap-2.5">
            <span aria-hidden className={`voyant lg ${v.tone}`} />
            <span className={`text-sm font-semibold tone-${v.tone}`}>{v.text}</span>
          </div>
          <h1 className="text-[2.5rem] font-bold leading-[1.02] tracking-[-0.04em] text-[color:var(--ink)] md:text-[3.25rem]">
            {v.headline}
          </h1>
          <p className="font-[family-name:var(--mono)] text-sm text-[color:var(--ink-2)]">
            {v.tone === "ok" ? lastLine : v.why}
          </p>
          <div className="mt-2 flex flex-wrap gap-2.5">
            {canRun && (
              <>
                <RunNowButton collector="played" label="Run played now" variant={v.tone === "ok" ? "outline" : "primary"} />
                <RunNowButton collector="liked" label="Run liked" variant="outline" />
              </>
            )}
            {/* Wrapped: .btn sets its own display, unlayered, so a `hidden` on
                the link itself would lose to it. The phone exports from Library. */}
            <span className="hidden md:inline">
              <a href="/api/export" className="btn lg">
                Export NDJSON
              </a>
            </span>
          </div>
        </section>

        {/* Desk: the dial of today's polls, and the collectors with their own Run now. */}
        {/* Its own @container: the dial sits beside the collectors only when the
            card leaves them ~10rem (176 px dial + gap + 10rem = 21rem);
            narrower, the dial goes on top, centred, and the rows take the width. */}
        <section className="@container hidden min-w-0 rounded-[24px] border border-[color:var(--line)] bg-[color:var(--surface)] p-6 md:block">
          <div className="grid h-full items-center gap-6 @[21rem]:grid-cols-[176px_minmax(0,1fr)]">
            <div className="relative h-44 w-44 justify-self-center" role="img" aria-label={`${polls.ok} successful polls today${polls.failed ? `, ${polls.failed} failed` : ""}`}>
              {dial.map((t, i) => (
                <span
                  key={i}
                  aria-hidden
                  className={`absolute left-1/2 top-0 w-[2px] rounded-full ${t.cls}`}
                  style={{ height: t.len, transformOrigin: "1px 88px", transform: `translateX(-50%) rotate(${t.deg}deg)` }}
                />
              ))}
              <div className="absolute inset-9 flex flex-col items-center justify-center text-center">
                <span className="font-[family-name:var(--display)] text-3xl font-bold tracking-[-0.03em]">{polls.ok}</span>
                <span className="text-xs text-[color:var(--ink-2)]">{polls.ok === 1 ? "poll" : "polls"} today</span>
                {polls.failed > 0 && <span className="mt-1 font-[family-name:var(--mono)] text-xs tone-warn">{polls.failed} failed</span>}
              </div>
            </div>
            <div className="flex min-w-0 flex-col">
              {collectors.map((c, i) => (
                // Wraps rather than squeezes: when the row is too narrow for the
                // text and the button side by side, Run now drops under the text
                // instead of overlapping it, and the age never breaks mid-word.
                <div key={c.id} className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-2.5 ${i ? "border-t border-[color:var(--line)]" : ""}`}>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-sm font-semibold capitalize">{c.id}</span>
                    <span className="whitespace-nowrap font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)]">
                      {c.iso ? relativeFromNow(c.iso) : "never"} · <span className={`tone-${c.tone === "none" ? "warn" : c.tone}`}>{FRESH_WORD[c.tone ?? "none"]}</span>
                    </span>
                    <span className="font-[family-name:var(--mono)] text-xs text-[color:var(--ink-3)]">{c.cadence}</span>
                  </div>
                  {canRun && <RunNowButton collector={c.id} />}
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* Phone: today as the pen drew it, then the collectors in one row. */}
      <section className="flex flex-col gap-2.5 rounded-[22px] border border-[color:var(--line)] bg-[color:var(--surface)] p-4 md:hidden">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-bold">Today</h2>
          <span className="font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)]">
            {today.total} plays · {polls.ok} {polls.ok === 1 ? "poll" : "polls"}{polls.failed ? ` · ${polls.failed} failed` : ""}
          </span>
        </div>
        <TraceStrip day={today} height={88} label={traceLabel(today)} />
        <HourAxis />
      </section>
      <div
        className="grid border-y border-[color:var(--line-strong)] md:hidden"
        style={{ gridTemplateColumns: `repeat(${Math.min(3, collectors.length)}, minmax(0, 1fr))` }}
      >
        {collectors.slice(0, 3).map((c, i) => (
          <div key={c.id} className={`flex flex-col gap-0.5 px-1.5 py-3 ${i ? "border-l border-[color:var(--line-strong)]" : ""}`}>
            <span className="text-[13px] font-semibold capitalize">{c.id}</span>
            <span className="font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)]">{c.iso ? relativeFromNow(c.iso) : "never"}</span>
          </div>
        ))}
      </div>
      <Link href="/trace" className="flex items-center justify-between px-1.5 py-1 text-sm md:hidden">
        <span>
          <strong>{weekPlays.toLocaleString()}</strong> plays this week · <strong>{week.reduce((n, d) => n + d.gaps.length, 0)}</strong> declared gap
          {week.reduce((n, d) => n + d.gaps.length, 0) === 1 ? "" : "s"}
        </span>
        <span aria-hidden>→</span>
      </Link>

      {/* Desk: the week, one strip per day. */}
      <section className="hidden rounded-[24px] border border-[color:var(--line)] bg-[color:var(--surface)] px-6 py-5 md:block">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-xl font-bold">The week, as a trace</h2>
          <span className="font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)]">
            {weekPlays.toLocaleString()} plays · dashed = needle lifted, declared
          </span>
        </div>
        <div className="mt-2 grid grid-cols-[52px_minmax(0,1fr)_84px] items-center">
          <span />
          <HourAxis />
          <span />
          {week.map((d) => (
            <div key={d.date} className="contents">
              <span className="border-t border-[color:var(--line)] py-1 text-[13px] font-semibold">{weekdayOf(d.date)}</span>
              <div className="border-t border-[color:var(--line)] py-1">
                <TraceStrip day={d} height={34} label={traceLabel(d)} />
              </div>
              <span className="border-t border-[color:var(--line)] py-1 text-right font-[family-name:var(--mono)] text-xs leading-[34px] text-[color:var(--ink-2)]">
                {d.total} {d.until < 96 ? "so far" : "plays"}
              </span>
            </div>
          ))}
        </div>
      </section>

      <div className="grid gap-4 md:gap-5 @3xl:grid-cols-2">
        <section className="panel">
          <header>
            <h2>Recent runs</h2>
            <Link href="/journal" className="hint underline">
              the journal
            </Link>
          </header>
          <div className="flex flex-col px-4 py-1">
            {recentRuns.map((r, i) => (
              <div key={`${r.started_at}-${i}`} className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5 text-sm ${i ? "border-t border-[color:var(--line)]" : ""}`}>
                <div className="flex min-w-0 flex-col">
                  <span>
                    <span className="font-semibold">{r.collector}</span>{" "}
                    <span className="text-[color:var(--ink-2)]">
                      {r.items_fetched} fetched · {r.items_inserted} new
                    </span>
                  </span>
                  <span className="font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)]">
                    {formatTimestamp(r.started_at, tz)} · {r.trigger_kind}
                  </span>
                </div>
                <span className={`flex items-center gap-1.5 font-[family-name:var(--mono)] text-xs tone-${RUN_TONE[r.status]}`}>
                  <span aria-hidden className={`voyant ${RUN_TONE[r.status]}`} />
                  {r.status}
                </span>
              </div>
            ))}
            {recentRuns.length === 0 && <p className="py-6 text-center text-sm text-[color:var(--ink-2)]">No runs logged yet.</p>}
          </div>
        </section>

        {latestGap ? (
          <section className="flex flex-col gap-2 rounded-[20px] bg-[color:var(--warn-soft)] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <span className="gap-dash" aria-hidden />
              <h2 className="text-base font-bold">
                {gaps.length} declared gap{gaps.length === 1 ? "" : "s"}
              </h2>
            </div>
            <p className="font-[family-name:var(--mono)] text-xs">
              Latest: {formatTimestamp(latestGap.from_utc, tz)} → {formatTimestamp(latestGap.to_utc, tz)} · {latestGap.collector}
              {latestGap.note ? ` · ${latestGap.note}` : ""}
            </p>
            <p className="text-sm leading-relaxed text-[color:var(--ink-2)]">
              Plays from a gap are recovered on the next poll if they were still among your last 50. The window stays
              declared, so an empty stretch never reads as silence.
            </p>
            <Link href="/journal?gaps=1" className="btn sm mt-auto self-start">
              Review
            </Link>
          </section>
        ) : (
          <section className="flex flex-col justify-center gap-1 rounded-[20px] border border-[color:var(--line)] bg-[color:var(--surface)] px-5 py-4">
            <h2 className="text-base font-bold">No declared gap</h2>
            <p className="text-sm text-[color:var(--ink-2)]">No window is known to be missing.</p>
          </section>
        )}
      </div>
    </div>
  );
}
