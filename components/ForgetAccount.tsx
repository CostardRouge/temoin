"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Icon from "./Icon";

/**
 * Erases one account and its whole history (POST /api/accounts/forget). The
 * button only arms once the account id is typed back exactly: there is no
 * undo, and Spotify will never hand those plays over again.
 */
export default function ForgetAccount({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function forget() {
    setBusy(true);
    try {
      const res = await fetch(`/api/accounts/forget?id=${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: typed }),
      });
      const body = (await res.json().catch(() => ({}))) as { note?: string; error?: string };
      setResult(res.ok ? { ok: true, text: body.note ?? "Erasure started." } : { ok: false, text: body.error ?? "failed" });
      if (res.ok) router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (result?.ok) {
    return (
      <div role="status" className="alert">
        <p>
          <strong>{name}</strong> is forgotten. {result.text}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-sm">
        <span>
          To erase <strong>{name}</strong> and everything collected for it, type its id:{" "}
          <code className="font-[family-name:var(--mono)]">{id}</code>
        </span>
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="field font-[family-name:var(--mono)]"
          aria-label={`Type ${id} to confirm`}
        />
      </label>
      <div>
        <button type="button" disabled={busy || typed !== id} onClick={forget} className="btn sm danger">
          <Icon name="power" className="h-3.5 w-3.5" />
          {busy ? "Erasing…" : "Erase this account and its history"}
        </button>
      </div>
      {result && !result.ok && (
        <p role="alert" className="text-sm tone-bad">
          {result.text}
        </p>
      )}
    </div>
  );
}
