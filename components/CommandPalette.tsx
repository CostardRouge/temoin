"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { isAdminOnlyPath } from "@/lib/auth/admin-paths";
import { cycleTheme } from "@/lib/theme";

interface Command {
  label: string;
  group: "Go to" | "Action" | "View";
  run: () => void;
}

/**
 * ⌘K palette plus the global shortcuts the old debug UI (and PRODUCT.md)
 * promise: 1…9 jump to a section, / focuses the events search, T cycles the
 * theme, R refreshes the current view, ? opens the shortcut list. All of them
 * stand down while an input, textarea or dialog has focus.
 */
// The five places and their views (lib/nav.ts), in sidebar order. Since
// 2026-11-27 Runs, Gaps and Stats are one Journal, Database is Storage under
// System, and Events/Playback/Listening are Library's Plays/Sessions/Trends —
// at /library/plays, /library/sessions and /library/trends since 2026-12-06,
// when System's views moved under /system too.
const SECTIONS = [
  { label: "Now", href: "/" },
  { label: "Trace", href: "/trace" },
  { label: "Journal — runs and gaps", href: "/journal" },
  { label: "Declared gaps", href: "/journal?gaps=1" },
  { label: "Library — trends", href: "/library/trends" },
  { label: "Library — plays", href: "/library/plays" },
  { label: "Library — sessions", href: "/library/sessions" },
  { label: "System", href: "/system/server" },
  { label: "System — accounts", href: "/system/accounts" },
  { label: "System — storage", href: "/system/storage" },
  { label: "System — admin", href: "/system/admin" },
  { label: "Your data — export or erase", href: "/system/your-data" },
];

/** `isAdmin`: a `user` is not offered the instance's pages (lib/auth/admin-paths.ts). */
export default function CommandPalette({ isAdmin }: { isAdmin: boolean }) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const sections = useMemo(
    () => (isAdmin ? SECTIONS : SECTIONS.filter((s) => !isAdminOnlyPath(s.href.split("?")[0]))),
    [isAdmin]
  );

  const commands: Command[] = useMemo(() => {
    const go = (href: string) => () => {
      close();
      router.push(href);
    };
    const runCollector = (collector: string) => async () => {
      close();
      setNotice(`running ${collector}…`);
      // The account being viewed, as the page's own Run buttons do.
      const params = new URLSearchParams({ collector });
      const account = new URLSearchParams(window.location.search).get("account");
      if (account) params.set("account", account);
      const res = await fetch(`/api/run?${params}`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      setNotice(
        res.ok
          ? `${collector}: ${body.status} — ${body.inserted ?? 0} new`
          : `${collector}: ${body.error ?? "failed"}`
      );
      setTimeout(() => setNotice(null), 5000);
      router.refresh();
    };
    return [
      ...sections.map((s) => ({ label: s.label, group: "Go to" as const, run: go(s.href) })),
      { label: "Run played collector", group: "Action", run: runCollector("played") },
      { label: "Run liked collector", group: "Action", run: runCollector("liked") },
      { label: "Run artists collector", group: "Action", run: runCollector("artists") },
      {
        label: "Export events as NDJSON",
        group: "Action",
        run: () => {
          close();
          window.location.href = "/api/export";
        },
      },
      {
        label: "Connect or reconnect Spotify",
        group: "Action",
        run: () => {
          close();
          window.location.href = "/api/spotify/login";
        },
      },
      {
        label: "Search events",
        group: "Action",
        run: () => {
          close();
          router.push("/library/plays");
          setTimeout(() => document.getElementById("event-search")?.focus(), 150);
        },
      },
      {
        label: "Cycle theme",
        group: "View",
        run: () => {
          const next = cycleTheme();
          window.dispatchEvent(new Event("sp:theme-changed"));
          setNotice(`theme: ${next}`);
          setTimeout(() => setNotice(null), 2000);
          close();
        },
      },
      {
        label: "Account and settings",
        group: "View",
        run: () => {
          close();
          window.dispatchEvent(new Event("sp:open-account"));
        },
      },
      {
        label: "Keyboard shortcuts",
        group: "View",
        run: () => {
          close();
          window.dispatchEvent(new Event("sp:open-shortcuts"));
        },
      },
    ];
     
  }, [router, sections]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(needle));
  }, [commands, query]);

  function open() {
    setQuery("");
    setIndex(0);
    dialogRef.current?.showModal();
    setTimeout(() => inputRef.current?.focus(), 0);
  }
  function close() {
    dialogRef.current?.close();
  }

  useEffect(() => {
    const onOpen = () => open();
    window.addEventListener("sp:open-palette", onOpen);
    return () => window.removeEventListener("sp:open-palette", onOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (dialogRef.current?.open) close();
        else open();
        return;
      }
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      if (typing || e.altKey || e.metaKey || e.ctrlKey) return;
      if (document.querySelector("dialog[open]")) return;

      // Appended, never reordered: 1…7 have been muscle memory since the old
      // UI, and renumbering them to match the sidebar would cost more than the
      // consistency is worth. Since 2026-11-27 each key lands where its page's
      // content went (3 Runs, 4 Gaps and 5 Stats are the Journal), and 0 is System.
      const jump: Record<string, string> = {
        "1": "/",
        "2": "/library/plays",
        "3": "/journal",
        "4": "/journal?gaps=1",
        "5": "/journal",
        "6": "/system/accounts",
        "7": "/library/sessions",
        "8": "/library/trends",
        "9": "/trace",
        "0": isAdmin ? "/system/server" : "/system/accounts",
      };
      if (jump[e.key]) {
        router.push(jump[e.key]);
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        router.push("/library/plays");
        setTimeout(() => document.getElementById("event-search")?.focus(), 150);
        return;
      }
      if (e.key.toLowerCase() === "t") {
        cycleTheme();
        window.dispatchEvent(new Event("sp:theme-changed"));
        return;
      }
      if (e.key.toLowerCase() === "r") {
        router.refresh();
        return;
      }
      if (e.key === "?") {
        window.dispatchEvent(new Event("sp:open-shortcuts"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
     
  }, [router, isAdmin]);

  let lastGroup = "";

  return (
    <>
      <dialog
        ref={dialogRef}
        onClick={(e) => {
          if (e.target === dialogRef.current) close();
        }}
        className="mx-auto mt-24 w-full max-w-md rounded-lg border border-[color:var(--line)] bg-[color:var(--panel)] p-0 text-[color:var(--text)]"
        aria-label="Command palette"
      >
        <div className="border-b border-[color:var(--line-soft)] px-4 py-3">
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-autocomplete="list"
            placeholder="Search sections and actions…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, filtered.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                filtered[index]?.run();
              }
            }}
            className="w-full bg-transparent text-sm text-[color:var(--text)] outline-none placeholder:text-[color:var(--faint)]"
          />
        </div>
        <ul id="palette-list" role="listbox" aria-label="Commands" className="max-h-72 overflow-y-auto p-2">
          {filtered.map((c, i) => {
            const showGroup = c.group !== lastGroup;
            lastGroup = c.group;
            return (
              <li key={c.label} role="option" aria-selected={i === index}>
                {showGroup && (
                  <p className="px-2 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-[color:var(--faint)]">
                    {c.group}
                  </p>
                )}
                <button
                  type="button"
                  onClick={c.run}
                  onMouseEnter={() => setIndex(i)}
                  className={
                    "w-full rounded-md px-2 py-1.5 text-left text-sm " +
                    (i === index
                      ? "bg-[color:var(--accent-wash)] text-[color:var(--text)]"
                      : "text-[color:var(--muted)]")
                  }
                >
                  {c.label}
                </button>
              </li>
            );
          })}
          {filtered.length === 0 && (
            <li className="px-2 py-4 text-center text-sm text-[color:var(--muted)]">No matching command.</li>
          )}
        </ul>
      </dialog>
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-md border border-[color:var(--line)] bg-[color:var(--panel)] px-3 py-1.5 text-sm text-[color:var(--text)] shadow-md md:bottom-6"
        >
          {notice}
        </div>
      )}
    </>
  );
}
