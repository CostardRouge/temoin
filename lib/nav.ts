/**
 * The five places of Témoin (2026-11-27, the design lab's iteration 2 —
 * "Atelier design — spotify-poller", page "Itération 2 — navigation").
 *
 * The ten flat sidebar entries mixed three jobs — watching collection,
 * reading the history back, and configuring the instrument — and several
 * pages repeated each other (Stats was Now's numbers plus Runs' list; the
 * "Server" rows lived on Now AND in the settings dialog). Each job is now a
 * group, each piece of information has one home, and a section owns the
 * routes it absorbed so the sidebar, the tab bar, the top bar and the
 * palette all agree on which place is "current":
 *
 *   Watch       Now · Trace · Journal (runs + gaps + the old Stats)
 *   History     Library (trends /library/trends · plays /library/plays · sessions /library/sessions)
 *   Instrument  System (server /system · accounts /accounts · storage /database)
 *
 * The old /runs, /gaps and /stats URLs redirect to /journal, so bookmarks and
 * the jump keys people learnt keep landing somewhere sensible.
 *
 * Library's views (2026-12-06, the owner's word): their addresses say what the
 * navigation says — /library/trends, /library/plays, /library/sessions — where
 * they were /listening, /events and /playback, three names for the same
 * things the page never used. Trends comes first and is where Library lands
 * (/library redirects there). The old addresses redirect with their whole
 * query string, so a filtered link still opens the same view.
 */

import { isAdminOnlyPath } from "./auth/admin-paths";

export type SectionId = "now" | "trace" | "journal" | "library" | "system";

export interface Section {
  id: SectionId;
  label: string;
  href: string;
  icon: string;
  group: "Watch" | "History" | "Instrument";
  /** Every route this section owns; the first is its landing page. */
  routes: string[];
}

/** Where Library lands: its first view, Trends (/library redirects here too). */
export const LIBRARY_LANDING = "/library/trends";

export const SECTIONS: Section[] = [
  { id: "now", label: "Now", href: "/", icon: "overview", group: "Watch", routes: ["/"] },
  { id: "trace", label: "Trace", href: "/trace", icon: "trace", group: "Watch", routes: ["/trace"] },
  { id: "journal", label: "Journal", href: "/journal", icon: "journal", group: "Watch", routes: ["/journal", "/runs", "/gaps", "/stats"] },
  { id: "library", label: "Library", href: LIBRARY_LANDING, icon: "events", group: "History", routes: ["/library/trends", "/library/plays", "/library/sessions"] },
  { id: "system", label: "System", href: "/system", icon: "system", group: "Instrument", routes: ["/system", "/accounts", "/database", "/admin", "/your-data"] },
];

export const GROUPS: Section["group"][] = ["Watch", "History", "Instrument"];

/**
 * What a `user` sees in place of System (docs/accounts.md, step 2): the server
 * and storage pages are the admin's (lib/auth/admin-paths.ts), so the section
 * becomes their Accounts page — where they connect and reconnect their own
 * Spotify — under the same id, so the jump keys and the "current" logic hold.
 */
const ACCOUNTS_ONLY: Section = {
  id: "system",
  label: "Accounts",
  href: "/accounts",
  icon: "accounts",
  group: "Instrument",
  routes: ["/accounts", "/your-data"],
};

/** The sections this person is offered: the five for an admin, Accounts for System otherwise. */
export function sectionsFor(isAdmin: boolean): Section[] {
  return isAdmin ? SECTIONS : SECTIONS.map((s) => (s.id === "system" ? ACCOUNTS_ONLY : s));
}

/** The section a pathname belongs to, or null for a route outside the five. */
export function sectionOf(pathname: string, isAdmin = true): Section | null {
  return sectionsFor(isAdmin).find((s) => s.routes.includes(pathname)) ?? null;
}

/** The views inside a section, shown as a segmented row at the top of its pages. */
export const SUBVIEWS: Partial<Record<SectionId, { href: string; label: string }[]>> = {
  library: [
    { href: "/library/trends", label: "Trends" },
    { href: "/library/plays", label: "Plays" },
    { href: "/library/sessions", label: "Sessions" },
  ],
  system: [
    { href: "/system", label: "Server" },
    { href: "/accounts", label: "Accounts" },
    { href: "/database", label: "Storage" },
    { href: "/admin", label: "Admin" },
    { href: "/your-data", label: "Your data" },
  ],
};

/** A section's views for this person: an admin-only view is left out, and a single view needs no row. */
export function subviewsFor(id: SectionId, isAdmin: boolean): { href: string; label: string }[] | undefined {
  const views = SUBVIEWS[id];
  if (!views || isAdmin) return views;
  const kept = views.filter((v) => !isAdminOnlyPath(v.href));
  return kept.length > 1 ? kept : undefined;
}

/**
 * `path` with a page's search params carried over, repeated keys kept — what a
 * redirect from an old address forwards (app/(dashboard)/events and its kin).
 */
export function withQuery(path: string, searchParams: Record<string, string | string[] | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(searchParams)) {
    for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) q.append(k, one);
  }
  return q.size ? `${path}?${q}` : path;
}
