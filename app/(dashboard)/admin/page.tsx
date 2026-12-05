import { notFound } from "next/navigation";
import { pageAccess } from "@/lib/auth/viewer";
import { isAdmin } from "@/lib/server/access";
import { adminOverview } from "@/lib/server/admin";
import { getEnv } from "@/lib/server/runtime";
import { playbackCadence } from "@/lib/server/scheduler";
import { scopeStatus } from "@/lib/server/spotify/auth";
import { relativeFromNow } from "@/lib/format";

/**
 * Administration (docs/accounts.md, step 5): is the instance used, by how
 * many accounts, how many Spotify calls, and does each account's collection
 * work. Admin only — in the gate (lib/auth/admin-paths.ts) and again here.
 *
 * Health, never listening (lib/server/admin.ts): what is on this page is what
 * "Your data" tells every person the admin can see. A new fact here that says
 * something about what someone listens to breaks that promise.
 */
const TONE: Record<string, string> = { ok: "ok", partial: "warn", error: "bad" };

export default async function AdminPage() {
  const env = getEnv();
  const access = await pageAccess(env);
  if (!access || !isAdmin(access)) notFound();
  const viewerSub = access.all ? null : access.session.sub;
  const o = adminOverview(env, viewerSub);

  return (
    <div className="flex flex-col gap-4">
      <section className="panel">
        <header>
          <h2>Use</h2>
        </header>
        <div className="grid gap-3 px-4 py-3 text-sm sm:grid-cols-3">
          <p>
            <span className="block font-[family-name:var(--display)] text-2xl font-bold">{o.totals.accounts}</span>
            Spotify {o.totals.accounts === 1 ? "account" : "accounts"} connected, of the {o.totals.spotifyUsersCap}{" "}
            Spotify allows this app in Development Mode
          </p>
          <p>
            <span className="block font-[family-name:var(--display)] text-2xl font-bold">{o.totals.ok}</span>
            collected · <span className={o.totals.revoked ? "tone-bad" : ""}>{o.totals.revoked} with a revoked token</span>
          </p>
          <p>
            <span className="block font-[family-name:var(--display)] text-2xl font-bold">
              {(o.requestsByDay[0]?.total ?? 0).toLocaleString()}
            </span>
            Spotify calls logged today (UTC)
            {o.rateLimit.limited ? (
              <span className="block tone-warn">rate-limited until {o.rateLimit.until}</span>
            ) : (
              <span className="block text-[color:var(--ink-2)]">
                {o.rateLimit.responses429LastWeek} rate-limit {o.rateLimit.responses429LastWeek === 1 ? "answer" : "answers"} in
                7 days
              </span>
            )}
          </p>
        </div>
      </section>

      <section className="panel">
        <header>
          <h2>Accounts</h2>
          <span className="hint">collection health only — never what anyone listens to</span>
        </header>
        <div className="overflow-x-auto">
          <table className="records w-full text-left text-sm">
            <thead className="bg-[color:var(--surface-2)] text-xs uppercase tracking-wide text-[color:var(--ink-2)]">
              <tr>
                <th className="px-3 py-2">Account</th>
                <th className="px-3 py-2">Token</th>
                <th className="px-3 py-2">Last success</th>
                <th className="px-3 py-2">Runs, 24 h</th>
                <th className="px-3 py-2">Gaps</th>
                <th className="px-3 py-2">Playback</th>
              </tr>
            </thead>
            <tbody>
              {o.accounts.map((a) => {
                const sc = scopeStatus(env, a.scope);
                const live = playbackCadence(a.id);
                return (
                  <tr key={a.id} className="border-t border-[color:var(--line)] align-top">
                    <td className="px-3 py-2">
                      <div className="text-[color:var(--ink)]">
                        {a.displayName ?? a.id}
                        {a.yours && <span className="ml-1.5 text-xs text-[color:var(--ink-2)]">(you)</span>}
                      </div>
                      <div className="font-[family-name:var(--mono)] text-xs text-[color:var(--ink-3)]">
                        connected {relativeFromNow(a.connectedAt)}
                      </div>
                    </td>
                    <td data-label="Token" className="px-3 py-2">
                      <span className={a.status === "ok" ? "tone-ok" : "tone-bad"}>{a.status}</span>
                      {sc.state === "missing" && (
                        <span className="block text-xs tone-warn">missing {sc.missing.join(", ")}</span>
                      )}
                    </td>
                    <td data-label="Last success" className="px-3 py-2 font-[family-name:var(--mono)] text-xs">
                      {a.collectors
                        .filter((c) => c.lastSuccessAt || c.lastRun)
                        .map((c) => (
                          <div key={c.collector} title={c.lastRun?.error ?? undefined}>
                            {c.collector}: {c.lastSuccessAt ? relativeFromNow(c.lastSuccessAt) : "never"}
                            {c.lastRun && c.lastRun.status !== "ok" && (
                              <span className={`ml-1 tone-${TONE[c.lastRun.status]}`}>· last {c.lastRun.status}</span>
                            )}
                          </div>
                        ))}
                    </td>
                    <td data-label="Runs, 24 h" className="px-3 py-2 font-[family-name:var(--mono)] text-xs">
                      {a.runs24h.ok} ok
                      {a.runs24h.partial > 0 && <span className="tone-warn"> · {a.runs24h.partial} partial</span>}
                      {a.runs24h.error > 0 && <span className="tone-bad"> · {a.runs24h.error} failed</span>}
                    </td>
                    <td data-label="Gaps" className="px-3 py-2 font-[family-name:var(--mono)] text-xs">
                      {a.gaps.count}
                      {a.gaps.latestDetectedAt && (
                        <span className="text-[color:var(--ink-2)]"> · last {relativeFromNow(a.gaps.latestDetectedAt)}</span>
                      )}
                    </td>
                    <td data-label="Playback" className="px-3 py-2 font-[family-name:var(--mono)] text-xs">
                      {!env.PLAYBACK_ENABLED
                        ? "off"
                        : live?.paused
                          ? "paused after an error"
                          : live?.cadence
                            ? `every ${live.cadence.seconds < 120 ? `${live.cadence.seconds} s` : `${Math.round(live.cadence.seconds / 60)} min`} · ${live.cadence.reason}`
                            : "not polled yet"}
                    </td>
                  </tr>
                );
              })}
              {o.accounts.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-[color:var(--ink-2)]">
                    No Spotify account is connected.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <header>
          <h2>Spotify calls</h2>
          <span className="hint">logged per UTC day and answer; playback logs only its changes, so its share is a floor</span>
        </header>
        <div className="overflow-x-auto">
          <table className="records w-full text-left text-sm">
            <thead className="bg-[color:var(--surface-2)] text-xs uppercase tracking-wide text-[color:var(--ink-2)]">
              <tr>
                <th className="px-3 py-2">Day</th>
                <th className="px-3 py-2">Calls</th>
                <th className="px-3 py-2">Answers</th>
              </tr>
            </thead>
            <tbody>
              {o.requestsByDay.map((d) => (
                <tr key={d.day} className="border-t border-[color:var(--line)]">
                  <td className="px-3 py-2 font-[family-name:var(--mono)]">{d.day}</td>
                  <td data-label="Calls" className="px-3 py-2 font-[family-name:var(--mono)]">{d.total.toLocaleString()}</td>
                  <td data-label="Answers" className="px-3 py-2 font-[family-name:var(--mono)] text-xs">
                    {Object.entries(d.byStatus)
                      .sort(([a], [b]) => Number(a) - Number(b))
                      .map(([status, n]) => (
                        <span
                          key={status}
                          className={`mr-3 ${status === "200" ? "" : status === "429" || status === "0" || status.startsWith("5") ? "tone-bad" : "tone-warn"}`}
                        >
                          {status === "0" ? "no answer" : status} × {n.toLocaleString()}
                        </span>
                      ))}
                  </td>
                </tr>
              ))}
              {o.requestsByDay.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-3 py-4 text-[color:var(--ink-2)]">
                    No call logged in the last 14 days.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
