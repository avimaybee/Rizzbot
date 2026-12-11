import { decodeImageUpload, MediaInputError } from "../lib/mediaUpload";
import { corsHeadersFor } from "../lib/cors";
import { checkChatAllowlist, resolveChatDb } from "../lib/chatStore";

export async function onRequest(context: any) {
  const { env, request, data } = context;

  const corsHeaders: Record<string, string> = {
    ...corsHeadersFor(request),
    'Content-Type': 'application/json',
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const authenticatedUser = data?.user;
  if (!authenticatedUser) {
    return new Response(JSON.stringify({ error: 'Unauthorized: No verified user context' }), {
      status: 401,
      headers: corsHeaders,
    });
  }
  const uid = authenticatedUser.uid as string;

  const bucket = (env as any).RIZZBOT_MEDIA;
  if (!bucket) {
    return new Response(JSON.stringify({ error: 'RIZZBOT_MEDIA bucket binding not configured' }), {
      status: 503,
      headers: corsHeaders,
    });
  }


  const stripR2Prefix = (rawKey: string): string =>
    rawKey.startsWith('r2:') ? rawKey.slice(3) : rawKey;

  const isOwnedKey = (cleanKey: string, userId: string): boolean => {
    if (!userId || cleanKey.includes('..')) return false;
    return cleanKey.startsWith(`quick/${userId}/`) || cleanKey.startsWith(`chat/${userId}/`);
  };

  const isChatKey = (cleanKey: string): boolean => cleanKey.startsWith("chat/");


  if (request.method === 'POST') {
    let body: { images?: Array<{ data: string; mimeType?: string }> };
    try {
      body = (await request.json()) as { images?: Array<{ data: string; mimeType?: string }> };
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
        status: 400,
        headers: corsHeaders,
      });
    }

    let images: ReturnType<typeof decodeImageUpload>;
    try { images = decodeImageUpload(body?.images ?? []); }
    catch (error) { return new Response(JSON.stringify({ error: error.message }), { status: error instanceof MediaInputError ? error.status : 400, headers: corsHeaders }); }
    const keys: string[] = [];
    try {
      for (const image of images) {
        const key = `quick/${uid}/${crypto.randomUUID()}.${image.extension}`;
        await bucket.put(key, image.bytes, { httpMetadata: { contentType: image.mimeType, cacheControl: 'private, max-age=31536000, immutable' } });
        keys.push(`r2:${key}`);
      }
    } catch {
      await Promise.all(keys.map((key) => bucket.delete(key.slice(3)).catch(() => {})));
      return new Response(JSON.stringify({ error: "Couldn’t upload images. Try again." }), { status: 503, headers: corsHeaders });
    }

    return new Response(JSON.stringify({ keys }), { status: 200, headers: corsHeaders });
  }

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const rawKey = url.searchParams.get('key') || '';
    const cleanKey = stripR2Prefix(rawKey);

    if (!isOwnedKey(cleanKey, uid)) {
      return new Response(JSON.stringify({ error: 'Forbidden: invalid or unowned media key' }), {
        status: 403,
        headers: corsHeaders,
      });
    }

    // Chat media lives under an active-thread check so deleted threads stop serving bytes.
    if (isChatKey(cleanKey)) {
      const db = resolveChatDb(env);
      if (!db || !checkChatAllowlist(env, uid)) {
        return new Response(JSON.stringify({ error: 'Media object not found' }), { status: 404, headers: corsHeaders });
      }
      if (db) {
        try {
          const parts = cleanKey.split('/');
          // chat/<uid>/<threadId>/...
          const threadId = parts[2];
          if (!threadId) throw new Error("bad key");
          const row = await db.prepare(`SELECT id FROM chat_threads WHERE id=? AND uid=? AND deleting_at IS NULL`).bind(threadId, uid).first();
          if (!row) {
            return new Response(JSON.stringify({ error: 'Media object not found' }), { status: 404, headers: corsHeaders });
          }
        } catch {
          return new Response(JSON.stringify({ error: 'Media object not found' }), { status: 404, headers: corsHeaders });
        }
      }
    }

    const obj = await bucket.get(cleanKey);
    if (!obj) {
      return new Response(JSON.stringify({ error: 'Media object not found' }), {
        status: 404,
        headers: corsHeaders,
      });
    }

    const headers = new Headers();
    if (typeof obj.writeHttpMetadata === 'function') {
      obj.writeHttpMetadata(headers);
    }
    if (obj.httpEtag) headers.set('ETag', obj.httpEtag);
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'image/webp');
    }
    headers.set('Cache-Control', isChatKey(cleanKey) ? 'private, no-store' : 'private, max-age=31536000, immutable');
    for (const [name, value] of Object.entries(corsHeadersFor(request))) headers.set(name, value);
    headers.set('X-Content-Type-Options', 'nosniff');

    return new Response(obj.body, { status: 200, headers });
  }

  if (request.method === 'DELETE') {
    const url = new URL(request.url);
    const rawKey = url.searchParams.get('key') || '';
    const cleanKey = stripR2Prefix(rawKey);

    if (!isOwnedKey(cleanKey, uid)) {
      return new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: corsHeaders,
      });
    }

    await bucket.delete(cleanKey);
    return new Response(JSON.stringify({ deleted: cleanKey }), {
      status: 200,
      headers: corsHeaders,
    });
  }

  return new Response(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: corsHeaders,
  });
}

