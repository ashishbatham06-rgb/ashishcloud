// Server-only audit log + simple in-memory rate limiter.
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export async function logAudit(opts: {
  actorId?: string | null;
  action: string;
  target?: string;
  meta?: Record<string, unknown>;
  ip?: string;
  ua?: string;
}) {
  try {
    await supabaseAdmin.from("audit_log").insert({
      actor_id: opts.actorId ?? null,
      action: opts.action,
      target: opts.target ?? null,
      meta: (opts.meta ?? {}) as never,
      ip: opts.ip ?? null,
      ua: opts.ua ?? null,
    });
  } catch (e) {
    console.error("audit log failed", e);
  }
}

// Best-effort in-memory rate limiter (per worker instance).
type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
export function rateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (b.count >= max) return false;
  b.count += 1;
  return true;
}

export async function durableRateLimit(key: string, max: number, windowSeconds: number): Promise<boolean> {
  if (!key || key.length > 256 || !Number.isInteger(max) || !Number.isInteger(windowSeconds)) return false;
  try {
    const { sha256 } = await import("@/lib/crypto.server");
    const { data, error } = await supabaseAdmin.rpc("consume_gateway_rate_limit", {
      p_bucket_hash: sha256(`ashish-gateway-rate-v1:${key}`),
      p_max_hits: max,
      p_window_seconds: windowSeconds,
    });
    if (error) {
      console.error("persistent rate limit failed", error.message);
      return false;
    }
    return data === true;
  } catch (error) {
    console.error("persistent rate limit failed", error);
    return false;
  }
}
