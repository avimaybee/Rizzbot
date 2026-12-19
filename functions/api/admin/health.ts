import { corsHeadersFor } from "../../lib/cors";
import { resolveChatDb } from "../../lib/chatStore";

interface ModelCallRow {
  endpoint: string | null;
  model: string | null;
  latency_ms: number | null;
  ok: number | null;
  error: string | null;
  created_at: string | null;
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

function isAdminUser(env: any, user: any): boolean {
  const configured = String(env?.ADMIN_EMAIL || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!configured.length) return false;
  const email = String(user?.email || "").trim().toLowerCase();
  if (!email) return false;
  if (user?.email_verified === false) return false;
  return configured.includes(email);
}

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const cors = { ...corsHeadersFor(request), "Content-Type": "application/json" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405, headers: cors });
  }

  if (!data?.user?.uid) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: cors });
  }
  if (!isAdminUser(env, data.user)) {
    return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: cors });
  }

  const db = resolveChatDb(env);
  if (!db) {
    return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
  }

  const windowHours = 24;
  let rows: ModelCallRow[] = [];
  try {
    const res = await db
      .prepare(
        `SELECT endpoint, model, latency_ms, ok, error, created_at
         FROM model_calls
         WHERE created_at >= datetime('now', '-24 hours')
         ORDER BY created_at DESC
         LIMIT 1000`
      )
      .all();
    rows = Array.isArray(res?.results) ? (res.results as ModelCallRow[]) : [];
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.toLowerCase().includes("no such table")) {
      return new Response(
        JSON.stringify({ windowHours, endpoints: [], recentErrors: [] }),
        { status: 200, headers: cors }
      );
    }
    return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
  }

  const groups = new Map<
    string,
    { endpoint: string; model: string; total: number; ok: number; failed: number; latencies: number[] }
  >();
  const recentErrors: Array<{
    endpoint: string;
    model: string;
    latencyMs: number;
    error: string;
    createdAt: string;
  }> = [];

  for (const row of rows) {
    const endpoint = String(row.endpoint || "unknown").slice(0, 64);
    const model = String(row.model || "unknown").slice(0, 80);
    const latencyMs = typeof row.latency_ms === "number" && Number.isFinite(row.latency_ms) && row.latency_ms >= 0
      ? Math.round(row.latency_ms)
      : 0;
    const isOk = Number(row.ok) === 1;
    const key = `${endpoint}||${model}`;
    let entry = groups.get(key);
    if (!entry) {
      entry = { endpoint, model, total: 0, ok: 0, failed: 0, latencies: [] };
      groups.set(key, entry);
    }
    entry.total += 1;
    if (isOk) entry.ok += 1;
    else entry.failed += 1;
    if (latencyMs > 0) entry.latencies.push(latencyMs);

    if (!isOk && recentErrors.length < 10) {
      recentErrors.push({
        endpoint,
        model,
        latencyMs,
        error: String(row.error || "failed").slice(0, 180),
        createdAt: String(row.created_at || ""),
      });
    }
  }

  const endpoints = Array.from(groups.values())
    .map((g) => {
      g.latencies.sort((a, b) => a - b);
      return {
        endpoint: g.endpoint,
        model: g.model,
        total: g.total,
        ok: g.ok,
        failed: g.failed,
        p50Ms: percentile(g.latencies, 50),
        p95Ms: percentile(g.latencies, 95),
      };
    })
    .sort((a, b) => b.total - a.total || a.endpoint.localeCompare(b.endpoint));

  return new Response(
    JSON.stringify({ windowHours, endpoints, recentErrors }),
    { status: 200, headers: cors }
  );
}
