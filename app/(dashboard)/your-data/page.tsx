import { redirect } from "next/navigation";
import { withQuery } from "@/lib/nav";

/**
 * /your-data was a System view until 2026-12-06, when the views took the names the
 * navigation gives them, under /system (lib/nav.ts) — as Library's did. The
 * route stays so a bookmark or an old link still lands on the same view, with
 * its whole query string.
 */
export default async function YourDataRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(withQuery("/system/your-data", await searchParams));
}
