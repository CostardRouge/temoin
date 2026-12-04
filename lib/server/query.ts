
/** An absent param must fall back, not read as 0 — Number(null) is 0. */
export function intParam(searchParams: URLSearchParams, name: string, fallback: number, max: number): number {
  const s = searchParams.get(name);
  if (s === null || s.trim() === "") return fallback;
  const raw = Number(s);
  if (!Number.isFinite(raw) || raw < 0) return fallback;
  return Math.min(Math.floor(raw), max);
}
