import Icon, { IconName } from "./Icon";
import type { AuthStatusView } from "@/lib/server/spotify/auth";

interface AlertItem {
  tone: "warn" | "bad";
  icon: IconName;
  body: React.ReactNode;
  action?: React.ReactNode;
}

/**
 * The contextual alert banners the old UI rendered above every tab: connect,
 * revoked token, scope drift, unknown grant, active rate limit. Server
 * component fed by the layout so every page shows them — a problem with
 * collection must never be more than one glance away (PRODUCT.md).
 */
export default function Alerts({
  auth,
  rateLimit,
  playbackEnabled,
}: {
  auth: AuthStatusView;
  rateLimit: { limited: boolean; until: string | null };
  playbackEnabled: boolean;
}) {
  // Every account the person may read is collected (docs/accounts.md, step 3),
  // so each one's trouble is theirs to see — not only the one an "active"
  // pointer used to name. `auth` is already filtered to their accounts.
  const revoked = auth.accounts.filter((a) => a.status === "revoked");
  const missing = auth.accounts.filter((a) => a.scope_state === "missing");
  const unknown = auth.accounts.filter((a) => a.scope_state === "unknown");
  const names = (list: { display_name: string | null; id: string }[]) => list.map((a) => a.display_name || a.id).join(", ");
  const items: AlertItem[] = [];
  const connectBtn = (label: string) => (
    <a href="/api/spotify/login" className="btn primary sm">
      {label}
    </a>
  );

  if (!auth.connected) {
    items.push({
      tone: "bad",
      icon: "link",
      body: (
        <>
          No Spotify account is connected, so nothing is being collected. Spotify only keeps the last 50 played
          tracks: every hour without a connection is history you cannot get back.
        </>
      ),
      action: connectBtn("Connect Spotify"),
    });
  } else if (revoked.length > 0) {
    items.push({
      tone: "bad",
      icon: "power",
      body: (
        <>
          Spotify revoked the token for <strong>{names(revoked)}</strong>. Collection is stopped for{" "}
          {revoked.length === 1 ? "it" : "them"} until you reconnect.
        </>
      ),
      action: connectBtn("Reconnect"),
    });
  }

  // Scope drift: Spotify keeps honouring the OLD grant, so a newly required
  // scope only surfaces as a 403 deep inside a collector. Say it up front.
  if (auth.connected && missing.length > 0) {
    const scopes = [...new Set(missing.flatMap((a) => a.scopes_missing))];
    items.push({
      tone: "warn",
      icon: "gaps",
      body: (
        <>
          <strong>{names(missing)}</strong> {missing.length === 1 ? "is" : "are"} missing a Spotify permission:{" "}
          <code className="font-[family-name:var(--mono)]">{scopes.join(", ")}</code>. Collection continues without
          that feature until you reconnect.
        </>
      ),
      action: connectBtn("Reconnect"),
    });
  } else if (auth.connected && unknown.length > 0 && playbackEnabled) {
    items.push({
      tone: "warn",
      icon: "gaps",
      body: (
        <>
          The grant for <strong>{names(unknown)}</strong> was never recorded, so we cannot tell whether{" "}
          <code className="font-[family-name:var(--mono)]">user-read-playback-state</code> was given. Reconnect to
          be sure.
        </>
      ),
      action: connectBtn("Reconnect"),
    });
  }

  if (rateLimit.limited) {
    items.push({
      tone: "warn",
      icon: "info",
      body: (
        <>
          Spotify is rate limiting this app until{" "}
          <span className="font-[family-name:var(--mono)]">{rateLimit.until}</span>. Requests are being held back
          automatically.
        </>
      ),
    });
  }

  if (items.length === 0) return null;
  return (
    <div className="grid gap-2 px-4 pt-4 sm:px-8">
      {items.map((a, i) => (
        <div key={i} role="alert" className={`alert ${a.tone}`}>
          <span className="icon">
            <Icon name={a.icon} className="h-4 w-4" />
          </span>
          <p>{a.body}</p>
          {a.action}
        </div>
      ))}
    </div>
  );
}
