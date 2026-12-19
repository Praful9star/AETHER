// A per-IP rolling-window limiter, shared by the routes that had none.
//
// The three LLM routes each grew their own copy of this when they were
// written, and those copies are left alone deliberately: they work, they are
// under test, and a refactor of working paid-API paths is not worth the
// regression risk today. This file is for the routes that were never
// protected at all.
//
// The gap this closes is /api/save, which is unauthenticated by design — an
// anonymous thought still gets stored, which is the behaviour the product had
// before accounts existed. Unauthenticated and unthrottled together is the
// problem: a script can write rows into the database as fast as it can post,
// with nothing to spend. On a free project that fills the storage quota; on a
// paid one it is somebody else deciding your bill.
//
// Known limits, stated rather than papered over: the counter lives in this
// instance's memory, so it resets on a cold start and is not shared between
// concurrent serverless instances. That makes it a guardrail against a burst
// from one client, not a defence against a distributed flood. The real fix is
// a shared store (Upstash, or Postgres with a short TTL), which is worth
// adding when there is traffic to justify the dependency. X-Forwarded-For is
// also client-supplied and spoofable; on Vercel the edge rewrites it, so the
// first entry is trustworthy there and should not be relied on elsewhere.

export type Limit = { max: number; windowMs: number };

/** The caller's IP, as far as the platform will tell us. */
export function ipOf(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

/**
 * One limiter per route. Each gets its own bucket map, so a person using the
 * app normally cannot be locked out of saving because they asked the model
 * several questions.
 */
export function limiter({ max, windowMs }: Limit) {
  const hits = new Map<string, number[]>();

  return function isLimited(ip: string): boolean {
    const now = Date.now();
    const stamps = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
    stamps.push(now);
    hits.set(ip, stamps);

    // Bound memory: without this, a flood from many addresses turns the
    // limiter itself into the way to exhaust the instance.
    if (hits.size > 5000) {
      const cutoff = now - windowMs;
      Array.from(hits.entries()).forEach(([k, v]) => {
        if (!v.some((t) => t > cutoff)) hits.delete(k);
      });
    }

    return stamps.length > max;
  };
}

/** The 429 every limited route returns, so they stay identical. */
export function tooMany(): Response {
  return Response.json(
    { ok: false, reason: "rate_limited" },
    { status: 429, headers: { "retry-after": "60" } }
  );
}
