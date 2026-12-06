import { notFound, redirect } from "next/navigation";
import { pageAccess } from "@/lib/auth/viewer";
import { isAdmin } from "@/lib/server/access";
import { getEnv } from "@/lib/server/runtime";
import { systemLanding, withQuery } from "@/lib/nav";

/**
 * /system is the section's own address (2026-12-06). It lands on the first
 * view this person may open: Server for an admin, their Accounts for a `user`
 * (lib/auth/admin-paths.ts) — which is why it is not admin-only itself, where
 * it was while it was the Server page. Any query string goes along.
 */
export default async function SystemLanding({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const access = await pageAccess(getEnv());
  if (!access) notFound();
  redirect(withQuery(systemLanding(isAdmin(access)), await searchParams));
}
