import { ensureAppSchema } from './schema';
import { corsHeadersFor } from '../lib/cors';

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const db = env.RIZZBOT_DATA || env.RIZZBOT || env.RIZZBOT_DB || env.RIZZBOT_D1 || env.RIZZBOT_DATASET || env["rizzbot data"];

  // Add CORS headers
  const corsHeaders = {
    ...corsHeadersFor(request),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Content-Type': 'application/json',
  };

  // Handle preflight
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // Ensure authenticated user exists in context (populated by _middleware.ts)
  const authenticatedUser = data?.user;
  if (!authenticatedUser) {
    return new Response(JSON.stringify({ error: 'Unauthorized: No verified user context' }), {
      status: 401,
      headers: corsHeaders,
    });
  }

  const verifiedUid = authenticatedUser.uid;

  if (!db) {
    console.error('[users.ts] D1 binding not found. Available env keys:', Object.keys(env));
    return new Response(JSON.stringify({
      error: 'D1 binding not found',
      availableBindings: Object.keys(env).filter(k => !k.startsWith('__')),
      hint: 'Check Cloudflare Pages > Settings > Functions > D1 database bindings'
    }), {
      status: 500,
      headers: corsHeaders,
    });
  }

  try {
    await ensureAppSchema(db);

    if (request.method === 'GET') {
      const url = new URL(request.url);
      const reqUid = url.searchParams.get('firebase_uid') || url.searchParams.get('anon_id');

      // Enforce access control: request UID must match verified UID
      if (reqUid && reqUid !== verifiedUid) {
        return new Response(JSON.stringify({ error: 'Forbidden: Cannot access other users\' data' }), {
          status: 403,
          headers: corsHeaders,
        });
      }

      // Get user + latest payment status in one D1 round trip.
      let user;
      try {
        user = await db.prepare(
          `SELECT u.id, u.anon_id, u.email, u.display_name, u.photo_url, u.provider, u.is_premium, u.premium_until, u.created_at, u.last_login_at,
                  (SELECT p.status FROM payments p WHERE p.user_id = u.id ORDER BY p.created_at DESC LIMIT 1) AS payment_status
           FROM users u WHERE u.anon_id = ?`
        ).bind(verifiedUid).first();
      } catch (columnError: any) {
        // Fallback for a legacy database if ensureAppSchema hasn't completed migrations yet.
        try {
          user = await db.prepare(
            'SELECT id, anon_id, email, display_name, photo_url, provider, is_premium, premium_until, created_at, last_login_at FROM users WHERE anon_id = ?'
          ).bind(verifiedUid).first();
        } catch {
          user = await db.prepare(
            'SELECT id, anon_id, created_at FROM users WHERE anon_id = ?'
          ).bind(verifiedUid).first();
        }
      }

      if (!user) {
        // Return 404 to let client know user doesn't exist
        return new Response(JSON.stringify({ error: 'User not found' }), {
          status: 404,
          headers: corsHeaders,
        });
      }

      // Last-seen timestamp is bookkeeping: write it after the response without blocking startup.
      const touchLogin = db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
        .bind(new Date().toISOString(), user.id).run().catch(() => undefined);
      if (typeof context.waitUntil === 'function') context.waitUntil(touchLogin);
      else void touchLogin;

      // Surface the user's latest payment status (e.g. PENDING_RECONCILIATION)
      const { payment_status: paymentStatus = null, ...userRow } = user as any;
      return new Response(JSON.stringify({ user: { ...userRow, payment_status: paymentStatus ?? null } }), {
        headers: corsHeaders,
      });
    }

    if (request.method === 'POST') {
      const body = await request.json();

      // Auto-populate from verified token
      const firebaseUid = verifiedUid;
      // Allow body overrides if provided, otherwise fallback to token data
      const email = body.email || authenticatedUser.email || null;
      const displayName = body.display_name || authenticatedUser.name || null;
      const photoUrl = body.photo_url || authenticatedUser.picture || null;
      const provider = body.provider || 'firebase';

      // Check if user exists
      let user;
      let created = false;
      try {
        user = await db.prepare(
          'SELECT id, anon_id, email, display_name, photo_url, provider, is_premium, premium_until, created_at FROM users WHERE anon_id = ?'
        ).bind(firebaseUid).first();
      } catch (e) {
        // Try basic query if extended columns don't exist
        user = await db.prepare(
          'SELECT id, anon_id, created_at FROM users WHERE anon_id = ?'
        ).bind(firebaseUid).first();
      }

      if (!user) {
        // Create new user - race-safe: INSERT OR IGNORE prevents double-insert on concurrent first requests
        created = true;
        const now = new Date().toISOString();
        try {
          await db.prepare(
            'INSERT OR IGNORE INTO users (anon_id, email, display_name, photo_url, provider, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          ).bind(firebaseUid, email, displayName, photoUrl, provider, now, now).run();

          const row = await db.prepare(
            'SELECT id, anon_id, email, display_name, photo_url, provider, is_premium, premium_until, created_at FROM users WHERE anon_id = ?'
          ).bind(firebaseUid).first();
          user = row || {
            id: undefined,
            anon_id: firebaseUid,
            email,
            display_name: displayName,
            photo_url: photoUrl,
            provider,
            created_at: now
          };
        } catch (extendedError: any) {
          // Fall back to basic insert
          console.warn('[users.ts] Extended insert failed, trying basic:', extendedError.message);
          await db.prepare(
            'INSERT OR IGNORE INTO users (anon_id, created_at) VALUES (?, ?)'
          ).bind(firebaseUid, now).run();

          const basicRow = await db.prepare(
            'SELECT id, anon_id, created_at FROM users WHERE anon_id = ?'
          ).bind(firebaseUid).first();
          user = basicRow || {
            id: undefined,
            anon_id: firebaseUid,
            created_at: now
          };
        }
      }

      return new Response(JSON.stringify({ user, created }), {
        headers: corsHeaders,
      });
    }

    if (request.method === 'PUT') {
      const body = await request.json();
      const email = body.email;
      const displayName = body.display_name;
      const photoUrl = body.photo_url;
      const provider = body.provider;

      // Ensure the user actually exists and maps to this verifiedUid
      const user = await db.prepare('SELECT id FROM users WHERE anon_id = ?').bind(verifiedUid).first();

      if (!user) {
        return new Response(JSON.stringify({ error: 'Forbidden: User not found for update' }), {
          status: 403,
          headers: corsHeaders,
        });
      }

      const userId = user.id;

      // Build dynamic update query
      const updates: string[] = [];
      const values: any[] = [];

      if (email !== undefined) {
        updates.push('email = ?');
        values.push(email);
      }
      if (displayName !== undefined) {
        updates.push('display_name = ?');
        values.push(displayName);
      }
      if (photoUrl !== undefined) {
        updates.push('photo_url = ?');
        values.push(photoUrl);
      }
      if (provider !== undefined) {
        updates.push('provider = ?');
        values.push(provider);
      }

      // Always update last_login_at
      updates.push('last_login_at = ?');
      values.push(new Date().toISOString());

      values.push(userId);

      if (updates.length > 0) {
        await db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).bind(...values).run();
      }

      return new Response(JSON.stringify({ success: true }), {
        headers: corsHeaders,
      });
    }

    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: corsHeaders,
    });
  } catch (err: any) {
    console.error('[users.ts] Error:', err.message, err.stack);
    return new Response(JSON.stringify({
      error: 'Internal server error'
    }), {
      status: 500,
      headers: corsHeaders,
    });
  }
}

