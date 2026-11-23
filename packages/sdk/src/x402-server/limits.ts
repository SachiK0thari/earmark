// Rails adapted from web/src/app/api/relay/route.ts in qday-io/aevum-starter-kit @ e87bcff (MIT, PQA Labs):
// sliding one-minute windows, a daily transaction cap, and a client IP that callers cannot choose.
// Counters live in this process's memory. On serverless, move them to a shared store.

export function rateLimiter(maxPerMinute: number): (bucket: string) => boolean {
  const hits = new Map<string, number[]>();
  /** True when the bucket is over its limit. */
  return (bucket) => {
    const now = Date.now();
    const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= maxPerMinute) return true;
    recent.push(now);
    hits.set(bucket, recent);
    if (hits.size > 10_000) for (const [k, times] of hits) if (times.every((t) => now - t >= 60_000)) hits.delete(k);
    return false;
  };
}

export function dailyCap(limit: number) {
  let day = "";
  let used = 0;
  const roll = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) [day, used] = [today, 0];
  };
  return {
    reached: () => (roll(), used >= limit),
    count: () => (roll(), void used++),
  };
}

/**
 * The caller's IP. A client can write any X-Forwarded-For, so its first entry is never trusted: set
 * `trustedHeader` to the header your host sets (cf-connecting-ip, x-vercel-forwarded-for), otherwise the
 * entry your own proxy appended last is used.
 */
export function clientIp(headers: Headers, trustedHeader?: string): string {
  if (trustedHeader) return headers.get(trustedHeader)?.split(",")[0]?.trim() || "unknown";
  return headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || headers.get("x-real-ip")?.trim() || "unknown";
}
