import { redirect } from "next/navigation";
import { withQuery } from "@/lib/nav";

/**
 * /listening was Library's Trends view until 2026-12-06, when the views took the
 * names the navigation gives them, under /library (lib/nav.ts). The route stays
 * so a bookmark, an installed app's shortcut or a link pasted months ago still
 * lands on the same view, with its whole query string — filters and paging
 * included, not only ?account=.
 */
export default async function TrendsRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(withQuery("/library/trends", await searchParams));
}
