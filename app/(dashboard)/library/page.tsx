import { redirect } from "next/navigation";
import { LIBRARY_LANDING, withQuery } from "@/lib/nav";

/**
 * /library is the section's own address and lands on Trends, its first view
 * (2026-12-06, the owner's word: "clicking Library brings me to Trends"). Any
 * query string — ?account= first of all — goes along.
 */
export default async function LibraryLanding({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(withQuery(LIBRARY_LANDING, await searchParams));
}
