import { corsHeadersFor } from "../../lib/cors";
import { ensureChatSchema, resolveChatDb, utcNowIso, deleteChatMedia } from "../../lib/chatStore";

export type AssistantVibe = "unfiltered" | "balanced" | "gentle";

export interface AppSettingsWire {
  vibe: AssistantVibe;
  autoLearnVoice: boolean;
  autoSaveMemory: boolean;
  hapticsEnabled: boolean;
}

const DEFAULT_SETTINGS: AppSettingsWire = {
  vibe: "unfiltered",
  autoLearnVoice: true,
  autoSaveMemory: true,
  hapticsEnabled: true,
};

function sanitizeSettings(row: any): AppSettingsWire {
  const vibe = row?.vibe === "balanced" || row?.vibe === "gentle" ? row.vibe : "unfiltered";
  return {
    vibe,
    autoLearnVoice: row?.auto_learn_voice === 0 ? false : true,
    autoSaveMemory: row?.auto_save_memory === 0 ? false : true,
    hapticsEnabled: row?.haptics_enabled === 0 ? false : true,
  };
}

async function readSettings(db: any, uid: string): Promise<AppSettingsWire> {
  const row = await db
    .prepare(`SELECT vibe, auto_learn_voice, auto_save_memory, haptics_enabled FROM user_settings WHERE uid=?`)
    .bind(uid)
    .first();
  return row ? sanitizeSettings(row) : DEFAULT_SETTINGS;
}

// A missing row is a new user. A failed read is not permission to learn.
export async function loadUserSettings(db: any, uid: string): Promise<AppSettingsWire> {
  const unavailable = { ...DEFAULT_SETTINGS, autoLearnVoice: false, autoSaveMemory: false };
  if (!db || !uid) return unavailable;
  return readSettings(db, uid).catch(() => unavailable);
}

async function loadSettingsStats(db: any, uid: string): Promise<{ memoryCount: number; memoryCap: number; threadCount: number }> {
  let memoryCount = 0;
  let threadCount = 0;
  // Counts are independent reads; fetch both in parallel instead of sequentially.
  const [ledgerRow, tRow] = await Promise.all([
    db.prepare(`SELECT entries_json FROM chat_ledgers WHERE uid=?`).bind(uid).first().catch(() => null) as Promise<any>,
    db.prepare(`SELECT COUNT(*) AS cnt FROM chat_threads WHERE uid=? AND deleting_at IS NULL`).bind(uid).first().catch(() => null) as Promise<any>,
  ]);
  try {
    if (ledgerRow?.entries_json) {
      const parsed = JSON.parse(ledgerRow.entries_json);
      if (Array.isArray(parsed)) memoryCount = parsed.length;
    }
  } catch { /* ignore */ }
  try {
    threadCount = typeof tRow?.cnt === "number" ? tRow.cnt : Number(tRow?.cnt) || 0;
  } catch { /* ignore */ }
  return { memoryCount, memoryCap: 40, threadCount };
}

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const cors = { ...corsHeadersFor(request), "Content-Type": "application/json" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

  const uid = data?.user?.uid as string | undefined;
  if (!uid) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: cors });

  const db = resolveChatDb(env);
  if (!db) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
  await ensureChatSchema(db);

  if (request.method === "GET") {
    const [settings, stats] = await Promise.all([readSettings(db, uid).catch(() => null), loadSettingsStats(db, uid)]);
    if (!settings) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
    return new Response(JSON.stringify({ ...settings, ...stats }), {
      status: 200,
      headers: cors,
    });
  }

  if (request.method === "PUT") {
    let body: any;
    try { body = await request.json(); } catch {
      return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
    }
    // On conflict the SQL preserves every unspecified column.
    const cur = DEFAULT_SETTINGS;
    const next: AppSettingsWire = {
      vibe: body?.vibe === "balanced" || body?.vibe === "gentle" || body?.vibe === "unfiltered" ? body.vibe : cur.vibe,
      autoLearnVoice: typeof body?.autoLearnVoice === "boolean" ? body.autoLearnVoice : cur.autoLearnVoice,
      autoSaveMemory: typeof body?.autoSaveMemory === "boolean" ? body.autoSaveMemory : cur.autoSaveMemory,
      hapticsEnabled: typeof body?.hapticsEnabled === "boolean" ? body.hapticsEnabled : cur.hapticsEnabled,
    };
    const now = utcNowIso();
    await db
      .prepare(
        `INSERT INTO user_settings (uid, vibe, auto_learn_voice, auto_save_memory, haptics_enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(uid) DO UPDATE SET
           vibe=CASE WHEN ? THEN excluded.vibe ELSE user_settings.vibe END,
           auto_learn_voice=CASE WHEN ? THEN excluded.auto_learn_voice ELSE user_settings.auto_learn_voice END,
           auto_save_memory=CASE WHEN ? THEN excluded.auto_save_memory ELSE user_settings.auto_save_memory END,
           haptics_enabled=CASE WHEN ? THEN excluded.haptics_enabled ELSE user_settings.haptics_enabled END,
           updated_at=excluded.updated_at`
      )
      .bind(uid, next.vibe, next.autoLearnVoice ? 1 : 0, next.autoSaveMemory ? 1 : 0, next.hapticsEnabled ? 1 : 0, now,
        ["unfiltered", "balanced", "gentle"].includes(body?.vibe) ? 1 : 0,
        typeof body?.autoLearnVoice === "boolean" ? 1 : 0,
        typeof body?.autoSaveMemory === "boolean" ? 1 : 0,
        typeof body?.hapticsEnabled === "boolean" ? 1 : 0)
      .run();
    const [settings, stats] = await Promise.all([readSettings(db, uid).catch(() => null), loadSettingsStats(db, uid)]);
    if (!settings) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
    return new Response(JSON.stringify({ ...settings, ...stats }), { status: 200, headers: cors });
  }

  if (request.method === "DELETE") {
    const url = new URL(request.url);
    const scope = url.searchParams.get("scope") || "chats";

    if (scope === "voice_samples") {
      try {
        const uRow = (await db.prepare(`SELECT id FROM users WHERE anon_id=?`).bind(uid).first()) as any;
        if (uRow?.id) {
          await db
            .prepare(`UPDATE style_profiles SET learned_samples='[]', cadence_notes='', sample_count=0, updated_at=? WHERE user_id=?`)
            .bind(utcNowIso(), uRow.id)
            .run();
        }
      } catch { return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors }); }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: cors });
    }

    if (scope === "chats") {
      try {
        await db.prepare(`UPDATE chat_threads SET deleting_at=COALESCE(deleting_at, ?) WHERE uid=?`).bind(utcNowIso(), uid).run();
        const doomed = (await db.prepare(`SELECT id FROM chat_threads WHERE uid=? AND deleting_at IS NOT NULL`).bind(uid).all()).results || [];
        for (const thread of doomed) await deleteChatMedia(env.RIZZBOT_MEDIA, uid, thread.id);
        await db.batch([
          db.prepare(`DELETE FROM chat_turns WHERE uid=? AND thread_id IN (SELECT id FROM chat_threads WHERE uid=? AND deleting_at IS NOT NULL)`).bind(uid, uid),
          db.prepare(`DELETE FROM chat_threads WHERE uid=? AND deleting_at IS NOT NULL`).bind(uid),
        ]);
      } catch {
        return new Response(JSON.stringify({ error: "unavailable", message: "Couldn’t finish deleting chats. Try again." }), { status: 503, headers: cors });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: cors });
    }

    return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
  }

  return new Response(JSON.stringify({ error: "invalid_input" }), { status: 405, headers: cors });
}

export const onRequestGet = onRequest;
export const onRequestPut = onRequest;
export const onRequestDelete = onRequest;
