import { importX509, jwtVerify } from "jose";
import { corsHeadersFor } from "../lib/cors";

// Cached Google public keys and imported verification keys (per isolate)
let publicKeys: Record<string, any> = {};
let keysExpiration = 0;
let publicKeysPromise: Promise<Record<string, any>> | null = null;
let importedPublicKeys = new Map<string, Promise<CryptoKey>>();

/**
 * Fetch Google's public keys for Firebase token verification.
 * Deduplicates concurrent cold-isolate requests and asks Cloudflare's cache to
 * hold the cert response at the edge so cold isolates do not each pay a round trip.
 */
async function getGooglePublicKeys(): Promise<Record<string, any>> {
    const now = Date.now();
    if (Object.keys(publicKeys).length > 0 && now < keysExpiration) {
        return publicKeys;
    }
    if (publicKeysPromise) return publicKeysPromise;

    publicKeysPromise = (async () => {
        const response = await fetch(
            "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com",
            { cf: { cacheTtl: 3600, cacheEverything: true } } as RequestInit
        );
        if (!response.ok) {
            throw new Error("Failed to fetch Google public keys");
        }
        const fetched = await response.json();
        publicKeys = fetched;
        importedPublicKeys = new Map();
        // Cache keys based on Cache-Control header, default to 1 hour
        const cacheControl = response.headers.get("cache-control");
        let maxAge = 3600;
        if (cacheControl) {
            const match = cacheControl.match(/max-age=(\d+)/);
            if (match) maxAge = parseInt(match[1], 10);
        }
        keysExpiration = Date.now() + maxAge * 1000;
        return fetched;
    })();

    try {
        return await publicKeysPromise;
    } finally {
        publicKeysPromise = null;
    }
}

async function getGooglePublicKeyForKid(kid: string): Promise<CryptoKey> {
    const keys = await getGooglePublicKeys();
    const certificate = keys[kid];
    if (!certificate) throw new Error("Public key not found for token kid");
    let pending = importedPublicKeys.get(kid);
    if (!pending) {
        pending = importX509(certificate, "RS256");
        importedPublicKeys.set(kid, pending);
        pending.catch(() => {
            if (importedPublicKeys.get(kid) === pending) importedPublicKeys.delete(kid);
        });
    }
    return pending;
}

/**
 * Verify a Firebase ID Token manually using jose (compatible with Cloudflare Workers)
 */
async function verifyFirebaseToken(token: string, projectId: string) {
    try {
        // 1. Decode header to get the key ID (kid)
        const headerBase64 = token.split('.')[0];
        const headerStr = atob(headerBase64);
        const header = JSON.parse(headerStr);
        const kid = header.kid;

        if (!kid) throw new Error("Token missing kid in header");

        // 2. Import (and cache) the matching public key certificate
        const publicKey = await getGooglePublicKeyForKid(kid);

        // 3. Verify the JWT
        const { payload } = await jwtVerify(token, publicKey, {
            issuer: `https://securetoken.google.com/${projectId}`,
            audience: projectId,
            algorithms: ["RS256"]
        });

        // 4. Additional Firebase checks
        const now = Math.floor(Date.now() / 1000);
        if (!payload.sub || typeof payload.sub !== "string") {
            throw new Error("Invalid subject (uid)");
        }
        if (payload.auth_time && typeof payload.auth_time === "number" && payload.auth_time > now) {
            throw new Error("Auth time is in the future");
        }

        return payload;
    } catch (error) {
        console.error("Token verification failed:", error);
        return null;
    }
}

/**
 * Pages Functions Middleware
 * Intercepts requests to /api/* to verify Firebase authentication.
 */

// D1-backed per-UID sliding-window rate limiting for AI proxy endpoints.
// Fail-open: any storage error skips limiting rather than blocking requests.
// Table is created lazily; each isolate caches readiness after first success.
const AI_RATE_LIMIT_WINDOW_MS = 60_000;
const AI_RATE_LIMIT_MAX = 15;
// Passive learning is an expensive vision call; cap it separately so it cannot
// drain foreground AI quota and cannot be hammered without limit.
const LEARN_RATE_LIMIT_MAX = 6;
let rateTableReady = false;

function isPassiveLearnEndpoint(pathname: string): boolean {
  return pathname === "/api/voice/learn" || pathname.startsWith("/api/voice/learn/");
}

function isAiEndpoint(pathname: string): boolean {
  if (isPassiveLearnEndpoint(pathname)) return false;
  // A resume stream only reattaches to an already-started/paid turn job; don't
  // count it against the generation quota.
  if (pathname === "/api/opencode/turn") return false;
  return (
    pathname.startsWith("/api/opencode") ||
    pathname.startsWith("/api/voice")
  );
}

function resolveDb(env: any): any {
  return (
    env.RIZZBOT_DATA ||
    env.RIZZBOT ||
    env.RIZZBOT_DB ||
    env.RIZZBOT_D1 ||
    env.RIZZBOT_DATASET ||
    env["rizzbot data"]
  );
}

async function checkAiRateLimit(
  db: any,
  uid: string,
  max: number,
  now: number
): Promise<{ limited: boolean; retryAfterSeconds: number }> {
  try {
    if (!db) return { limited: false, retryAfterSeconds: 0 };
    if (!rateTableReady) {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS ai_rate_limits (uid TEXT NOT NULL, ts INTEGER NOT NULL)`
        )
        .run();
      await db
        .prepare(`CREATE INDEX IF NOT EXISTS idx_ai_rate_limits_uid_ts ON ai_rate_limits(uid, ts)`)
        .run();
      rateTableReady = true;
    }
    const cutoff = now - AI_RATE_LIMIT_WINDOW_MS;
    // Global expiry keeps the table tiny (single-user scale: a handful of rows)
    await db.prepare(`DELETE FROM ai_rate_limits WHERE ts < ?`).bind(cutoff).run();
    const row = (await db
      .prepare(`SELECT COUNT(*) as n, MIN(ts) as oldest FROM ai_rate_limits WHERE uid = ? AND ts >= ?`)
      .bind(uid, cutoff)
      .first()) as any;
    if ((row?.n ?? 0) >= max) {
      const oldest = typeof row?.oldest === "number" ? row.oldest : cutoff;
      const retryAfterSeconds = Math.min(
        Math.ceil(AI_RATE_LIMIT_WINDOW_MS / 1000),
        Math.max(1, Math.ceil((oldest + AI_RATE_LIMIT_WINDOW_MS - now) / 1000))
      );
      return { limited: true, retryAfterSeconds };
    }
    await db.prepare(`INSERT INTO ai_rate_limits (uid, ts) VALUES (?, ?)`).bind(uid, now).run();
    return { limited: false, retryAfterSeconds: 0 };
  } catch {
    return { limited: false, retryAfterSeconds: 0 };
  }
}

export async function onRequest(context: any) {
    const { request, env, next } = context;
    const url = new URL(request.url);

    // Allow preflight requests
    if (request.method === "OPTIONS") {
        return next();
    }

    // Internal durable-job runner calls this endpoint from the chat worker.
    // Authenticate with the shared server-side secret and skip Firebase auth.
    const internalHeader = request.headers.get("X-Rizzbot-Internal-Token") || "";
    const internalSecret = typeof env?.INTERNAL_JOB_TOKEN === "string" ? env.INTERNAL_JOB_TOKEN : "";
    if (url.pathname === "/api/opencode/thread" && internalHeader && internalSecret && internalHeader === internalSecret) {
        return next();
    }

    // We only want to protect /api/* routes
    // The middleware runs on all paths in its directory (functions/api)
    // Let's exclude some paths if necessary, but right now all /api/ endpoints need protection.
    // One exception: if a specific endpoint needs to be public, handle it here.

    // Extract token from Authorization header
    const authHeader = request.headers.get("Authorization");
    let token = null;

    if (authHeader && authHeader.startsWith("Bearer ")) {
        token = authHeader.split("Bearer ")[1];
    }

    if (!token) {
        // Return 401 Unauthorized if no token is provided
        return new Response(JSON.stringify({ error: "Unauthorized: Missing authentication token" }), {
            status: 401,
            headers: {
                "Content-Type": "application/json",
                ...corsHeadersFor(request),
            }
        });
    }

    // Verify token
    const projectId = env.FIREBASE_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID || "rizzbot-auth";

    let decodedToken;

    // Support a mock token for local testing ONLY (explicitly gated by env flag)
    if (token === "mock_token" && env.ENVIRONMENT === "local") {
        decodedToken = {
            sub: "test_uid",
            email: "test@example.com",
            email_verified: true,
            name: "Test User",
            picture: ""
        };
    } else {
        const payload = await verifyFirebaseToken(token, projectId);
        if (!payload) {
            return new Response(JSON.stringify({ error: "Unauthorized: Invalid token" }), {
                status: 401,
                headers: {
                    "Content-Type": "application/json",
                    ...corsHeadersFor(request),
                }
            });
        }
        decodedToken = payload;
    }

    // Inject the decoded user information into the context data
    context.data = context.data || {};
    context.data.user = {
        uid: decodedToken.sub,
        email: decodedToken.email,
        email_verified: decodedToken.email_verified,
        name: decodedToken.name,
        picture: decodedToken.picture
    };

    // Rate-limit AI proxy endpoints strictly; passive learning has its own bucket
    // and data CRUD endpoints remain exempt.
    const uidKey = String(decodedToken.sub || "anon");
    const limit = isAiEndpoint(url.pathname)
      ? { key: uidKey, max: AI_RATE_LIMIT_MAX }
      : isPassiveLearnEndpoint(url.pathname)
        ? { key: `${uidKey}:learn`, max: LEARN_RATE_LIMIT_MAX }
        : null;
    if (limit) {
      const rate = await checkAiRateLimit(resolveDb(env), limit.key, limit.max, Date.now());
      if (rate.limited) {
        return new Response(
          JSON.stringify({
            error: "rate_limited",
            message: `You're going a bit fast — try again in ${rate.retryAfterSeconds}s.`,
          }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              ...corsHeadersFor(request),
              "Retry-After": String(rate.retryAfterSeconds),
            }
          }
        );
      }
    }

    // Process the actual API route handler
    return next();
}

