"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

/**
 * Runs one collector on demand, for the account being viewed: the page's
 * `?account=`, which /api/run reads like every other route (absent, the
 * person's default account). The small "Run now" of the collector rows by
 * default; the Overview's verdict card uses it as its main action too, with its
 * own label and weight (`variant`).
 */
const VARIANT = { sm: "btn sm", primary: "btn primary lg", outline: "btn outline lg" } as const;

export default function RunNowButton({
  collector,
  label = "Run now",
  variant = "sm",
}: {
  collector: string;
  label?: string;
  variant?: keyof typeof VARIANT;
}) {
  const router = useRouter();
  const account = useSearchParams().get("account");
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    try {
      const params = new URLSearchParams({ collector });
      if (account) params.set("account", account);
      await fetch(`/api/run?${params}`, { method: "POST" });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" disabled={busy} onClick={run} className={VARIANT[variant]}>
      {busy ? "Running…" : label}
    </button>
  );
}
