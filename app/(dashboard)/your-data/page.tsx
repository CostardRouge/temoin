import { notFound } from "next/navigation";
import { pageAccess } from "@/lib/auth/viewer";
import { forgetRemaining, pendingForgets } from "@/lib/server/forget";
import { getEnv } from "@/lib/server/runtime";
import { formatTimestamp } from "@/lib/format";
import ForgetAccount from "@/components/ForgetAccount";

/**
 * "Your data" (docs/accounts.md, step 4): what Témoin keeps for the person
 * signed in, who can see it, how to take it away and how to erase it. Every
 * fact here must stay true of the code — a new table, a new reader of an
 * account, a new backup changes this page in the same commit.
 */
const ROWS: Record<string, string> = {
  events: "plays and likes",
  playback_sessions: "playback sessions (device, completion)",
  playback_samples: "playback samples",
  raw_spotify: "Spotify calls logged",
  raw_payloads: "Spotify responses kept, compressed",
  poller_runs: "collection runs",
  gaps: "declared gaps",
  poller_state: "collection cursors",
};

export default async function DataPage() {
  const env = getEnv();
  const access = await pageAccess(env);
  if (!access) notFound();
  const pending = pendingForgets(env);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <section className="panel">
        <header>
          <h2>What Témoin keeps for you</h2>
        </header>
        <div className="flex flex-col gap-4 px-4 py-3 text-sm">
          <p>
            For each Spotify account you connect: the plays and likes Spotify reports, what is playing when it is
            sampled, the raw responses those came from (so a parsing mistake can be replayed), when each collection ran
            and what it found, and a Spotify <em>refresh token</em> that lets Témoin keep collecting. Nothing about you
            from outside Spotify, and no password.
          </p>
          {access.accounts.length === 0 && <p className="text-[color:var(--ink-2)]">You have no account connected.</p>}
          {access.accounts.map((a) => {
            const rows = forgetRemaining(env, a.id);
            return (
              <div key={a.id} className="flex flex-col gap-2 border-t border-[color:var(--line)] pt-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong>{a.display_name ?? a.id}</strong>
                  <span className="font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)]">
                    connected {formatTimestamp(a.connected_at, env.TIMEZONE)}
                  </span>
                </div>
                <ul className="grid gap-x-6 gap-y-0.5 font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)] sm:grid-cols-2">
                  {Object.entries(ROWS).map(([table, label]) => (
                    <li key={table}>
                      {(rows[table] ?? 0).toLocaleString()} {label}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </section>

      <section className="panel">
        <header>
          <h2>Who can see it</h2>
        </header>
        <div className="flex flex-col gap-2 px-4 py-3 text-sm">
          <p>
            <strong>You.</strong> Every page shows only your own accounts; an address naming someone else&rsquo;s
            answers as if it did not exist.
          </p>
          <p>
            <strong>The instance&rsquo;s administrator</strong> sees whether your account&rsquo;s collection works
            (runs, gaps, a revoked token) — never what you listen to.
          </p>
          <p>
            <strong>Whoever runs the machine</strong> can read the database file itself, as with any service you
            trust with data. Témoin sends none of it anywhere else.
          </p>
        </div>
      </section>

      <section className="panel">
        <header>
          <h2>Take it with you</h2>
        </header>
        <div className="flex flex-col gap-2 px-4 py-3 text-sm">
          <p>Your plays and likes as NDJSON, one event per line — the format Témoin itself imports.</p>
          <div className="flex flex-wrap gap-2">
            {access.accounts.map((a) => (
              <a key={a.id} href={`/api/export?account=${encodeURIComponent(a.id)}`} className="btn sm">
                Download {a.display_name ?? a.id}
              </a>
            ))}
          </div>
        </div>
      </section>

      <section className="panel">
        <header>
          <h2>Erase it</h2>
        </header>
        <div className="flex flex-col gap-3 px-4 py-3 text-sm">
          <p>
            Erasing an account deletes its token and every row listed above, at once and for good. Spotify only ever
            hands over your last 50 plays, so what is erased can never be collected again: download it first if you
            may want it.
          </p>
          <p className="text-[color:var(--ink-2)]">
            What erasing cannot reach: backups already taken.{" "}
            {env.BACKUP_ENABLED
              ? `Témoin's own snapshots keep a copy until they rotate — the ${env.BACKUP_KEEP} most recent are kept.`
              : "Témoin takes no snapshot of its own on this instance."}{" "}
            Any other backup the instance&rsquo;s operator keeps follows its own schedule: ask them. To withdraw
            Témoin&rsquo;s access at Spotify itself, remove it at spotify.com/account/apps.
          </p>
          {access.accounts.map((a) => (
            <div key={a.id} className="border-t border-[color:var(--line)] pt-3">
              <ForgetAccount id={a.id} name={a.display_name ?? a.id} />
            </div>
          ))}
          {pending.length > 0 && access.all && (
            <p className="font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)]">
              Erasure still running for: {pending.join(", ")}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
