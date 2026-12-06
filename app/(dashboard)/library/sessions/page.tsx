import { pageScope } from "@/lib/auth/viewer";
import { getEnv } from "@/lib/server/runtime";
import { listPlaybackSessions } from "@/lib/server/db";
import { formatTimestamp } from "@/lib/format";
import Icon from "@/components/Icon";

type Session = {
  id: string;
  title: string | null;
  subtitle: string | null;
  started_at: string;
  ended_at: string | null;
  completion_ratio: number | null;
  skipped: number | null;
  device_name: string | null;
  close_reason: string | null;
};

export default async function PlaybackPage({
  searchParams,
}: {
  searchParams: Promise<{ offset?: string; account?: string }>;
}) {
  const sp = await searchParams;
  const env = getEnv();

  if (!env.PLAYBACK_ENABLED) {
    return (
      <div className="panel">
        <div className="empty">
          <Icon name="playback" className="h-6 w-6" />
          <h3>Playback collection is off</h3>
          <p>
            Set <code className="font-[family-name:var(--mono)]">PLAYBACK_ENABLED=1</code> (with the in-process
            scheduler) to poll <code className="font-[family-name:var(--mono)]">/me/player</code> and record device,
            volume and skip/finish detail on top of the `played` collector.
          </p>
        </div>
      </div>
    );
  }

  const { scope } = await pageScope(env, sp.account);
  const limit = 50;
  const offset = Math.max(0, Number(sp.offset) || 0);
  const result = listPlaybackSessions(env, scope, { limit, offset });
  const items = result.items as Session[];

  return (
    <div>
      <div className="overflow-x-auto rounded-lg border border-[color:var(--line)]">
        <table className="records w-full text-left text-sm">
          <thead className="bg-[color:var(--panel-2)] text-xs uppercase tracking-wide text-[color:var(--muted)]">
            <tr>
              <th className="px-3 py-2">Started</th>
              <th className="px-3 py-2">Title</th>
              <th className="px-3 py-2">Device</th>
              <th className="px-3 py-2">Completion</th>
              <th className="px-3 py-2">Ended by</th>
            </tr>
          </thead>
          <tbody>
            {items.map((s) => (
              <tr key={s.id} className="border-t border-[color:var(--line-soft)]">
                <td data-label="Started" className="whitespace-nowrap px-3 py-2 text-[color:var(--muted)]">
                  {formatTimestamp(s.started_at, env.TIMEZONE)}
                </td>
                <td data-label="Title" className="rec-wide px-3 py-2 text-[color:var(--text)]">
                  {s.title ?? "—"}
                  {s.subtitle && <span className="text-[color:var(--muted)]"> — {s.subtitle}</span>}
                </td>
                <td data-label="Device" className="px-3 py-2 text-[color:var(--muted)]">{s.device_name ?? "—"}</td>
                <td data-label="Completion" className="px-3 py-2">
                  {s.completion_ratio != null ? `${Math.round(s.completion_ratio * 100)}%` : "—"}
                  {s.skipped === 1 && <span className="ml-1 text-xs text-[color:var(--warn-text)]">skipped</span>}
                </td>
                <td data-label="Ended by" className="px-3 py-2 text-[color:var(--muted)]">{s.close_reason ?? "in progress"}</td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={5}>
                  <div className="empty">
                    <Icon name="playback" className="h-6 w-6" />
                    <h3>No playback sessions yet</h3>
                    <p>Sessions appear here while the ticker observes something playing.</p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex items-center gap-3 text-sm">
        <a href={`?offset=${Math.max(0, offset - limit)}`} className="btn sm" aria-disabled={offset === 0}>
          ← Previous
        </a>
        <a href={`?offset=${offset + limit}`} className="btn sm" aria-disabled={offset + limit >= result.total}>
          Next →
        </a>
        <span className="ml-auto font-[family-name:var(--mono)] text-xs text-[color:var(--ink-2)]">
          {result.total === 0
            ? "0 of 0"
            : `${offset + 1}–${Math.min(offset + limit, result.total)} of ${result.total.toLocaleString()}`}
        </span>
      </div>
    </div>
  );
}
