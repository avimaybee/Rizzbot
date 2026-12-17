import { corsHeadersFor } from "../../lib/cors";
import { checkChatAllowlist, ensureChatSchema, resolveChatDb, utcNowIso } from "../../lib/chatStore";
import { sanitizeLedgerKind, truncateAtWord, type LedgerKind } from "../../lib/chatEngine";

export interface LedgerEntry {
  id: string;
  text: string;
  label?: string;
  person?: string;
  kind?: LedgerKind;
  source: "user" | "agent";
  createdAt?: string;
  updatedAt?: string;
  sourceThreadId?: string;
  sourceTurnId?: string;
}

const MAX_ENTRIES = 40;
const MAX_TEXT = 250;

function sanitizeIso(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, 40);
  if (!trimmed) return undefined;
  return Number.isNaN(Date.parse(trimmed)) ? undefined : trimmed;
}

function sanitizeEntries(raw: unknown): LedgerEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: LedgerEntry[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const o = e as any;
    if (typeof o.id !== "string" || !o.id) continue;
    if (typeof o.text !== "string") continue;
    const text = o.text.trim();
    if (!text || text.length > MAX_TEXT) continue;
    const label = typeof o.label === "string" && o.label.trim() ? o.label.trim().slice(0, 60) : undefined;
    const person = typeof o.person === "string" && o.person.trim() ? o.person.trim().slice(0, 40) : undefined;
    const kind = sanitizeLedgerKind(o.kind);
    const source = o.source === "agent" ? "agent" : "user";
    const createdAt = sanitizeIso(o.createdAt);
    const updatedAt = sanitizeIso(o.updatedAt);
    const sourceThreadId = typeof o.sourceThreadId === "string" && o.sourceThreadId.trim() ? o.sourceThreadId.trim().slice(0, 128) : undefined;
    const sourceTurnId = typeof o.sourceTurnId === "string" && o.sourceTurnId.trim() ? o.sourceTurnId.trim().slice(0, 128) : undefined;
    out.push({
      id: o.id.slice(0, 64),
      text,
      ...(label ? { label } : {}),
      ...(person ? { person } : {}),
      ...(kind ? { kind } : {}),
      source,
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(sourceThreadId ? { sourceThreadId } : {}),
      ...(sourceTurnId ? { sourceTurnId } : {}),
    });
  }
  return out.slice(0, MAX_ENTRIES);
}

export async function onRequest(context: any) {
  const { env, request, data } = context;
  const cors = { ...corsHeadersFor(request), "Content-Type": "application/json" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const uid = data?.user?.uid as string | undefined;
  if (!uid) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: cors });
  if (!checkChatAllowlist(env, uid)) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 403, headers: cors });
  }
  const db = resolveChatDb(env);
  if (!db) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
  await ensureChatSchema(db);

  let row: { entries_json: string; revision: number } | null;
  let entries: LedgerEntry[];
  try {
    row = await db.prepare(`SELECT entries_json, revision FROM chat_ledgers WHERE uid=?`).bind(uid).first();
    const raw = row ? safeParse(row.entries_json) : [];
    entries = sanitizeEntries(raw);
    // Never turn an unreadable ledger into an empty or partially overwritten one.
    if (!Array.isArray(raw) || entries.length !== raw.length) throw new Error("Invalid saved memories");
  } catch {
    return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: cors });
  }

  if (request.method === "GET") {
    return new Response(JSON.stringify({ entries, revision: row?.revision ?? 0, cap: MAX_ENTRIES }), { status: 200, headers: cors });
  }

  if (request.method === "PATCH") {
    let body: any;
    try { body = await request.json(); } catch {
      return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
    }
    const revision = typeof body?.revision === "number" ? body.revision : -1;
    if (revision < 0) return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });

    const currentRevision = row?.revision ?? 0;
    if (revision !== currentRevision) {
      return new Response(JSON.stringify({ error: "conflict", message: "Memory changed in another chat. Review the latest version before saving.", entries, revision: currentRevision }), { status: 409, headers: cors });
    }

    const now = utcNowIso();
    const op = body?.op as string | undefined;
    if (op === "clear") {
      entries = [];
    } else if (op === "add") {
      if (entries.length >= MAX_ENTRIES) {
        return new Response(JSON.stringify({ error: "limit", message: "Memory is full. Remove an entry to add another.", entries, revision: currentRevision }), { status: 409, headers: cors });
      }
      const rawText = typeof body?.text === "string" ? body.text.trim() : "";
      if (!rawText || rawText.length > MAX_TEXT) return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
      const text = truncateAtWord(rawText, MAX_TEXT);
      const label = typeof body?.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : undefined;
      const person = typeof body?.person === "string" && body.person.trim() ? body.person.trim().slice(0, 40) : undefined;
      const kind = sanitizeLedgerKind(body?.kind);
      entries = [
        ...entries,
        {
          id: `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          text,
          ...(label ? { label } : {}),
          ...(person ? { person } : {}),
          ...(kind ? { kind } : {}),
          source: "user" as const,
          createdAt: now,
          updatedAt: now,
        },
      ];
    } else if (op === "edit") {
      const id = typeof body?.id === "string" ? body.id : "";
      const rawText = typeof body?.text === "string" ? body.text.trim() : "";
      if (!id || !rawText || rawText.length > MAX_TEXT) return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
      const text = truncateAtWord(rawText, MAX_TEXT);
      let found = false;
      const hasLabel = typeof body?.label === "string";
      const nextLabel = hasLabel ? (body.label.trim() ? body.label.trim().slice(0, 60) : undefined) : undefined;
      const hasPerson = typeof body?.person === "string";
      const nextPerson = hasPerson ? (body.person.trim() ? body.person.trim().slice(0, 40) : undefined) : undefined;
      const hasKind = body?.kind === null || body?.kind === "" || typeof body?.kind === "string";
      const nextKind = hasKind ? sanitizeLedgerKind(body.kind) : undefined;
      entries = entries.map((e) => {
        if (e.id !== id) return e;
        found = true;
        const resolvedLabel = hasLabel ? nextLabel : e.label;
        const resolvedPerson = hasPerson ? nextPerson : e.person;
        const resolvedKind = hasKind ? nextKind : e.kind;
        return {
          ...e,
          text,
          label: resolvedLabel,
          person: resolvedPerson,
          kind: resolvedKind,
          source: "user" as const,
          updatedAt: now,
        };
      });
      if (!found) return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: cors });
    } else if (op === "delete") {
      const id = typeof body?.id === "string" ? body.id : "";
      if (!id) return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
      entries = entries.filter((e) => e.id !== id);
    } else {
      return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: cors });
    }

    const nextRev = currentRevision + 1;
    const json = JSON.stringify(entries);
    try {
      const result = await db.prepare(`INSERT INTO chat_ledgers (uid, entries_json, revision, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET entries_json=excluded.entries_json, revision=excluded.revision, updated_at=excluded.updated_at WHERE chat_ledgers.revision=?`)
        .bind(uid, json, nextRev, now, currentRevision).run();
      if (!(result.meta?.changes ?? result.changes)) {
        const latest = await db.prepare(`SELECT entries_json, revision FROM chat_ledgers WHERE uid=?`).bind(uid).first();
        return new Response(JSON.stringify({ error: "conflict", message: "Memory changed in another chat. Review the latest version before saving.", entries: sanitizeEntries(safeParse(latest?.entries_json)), revision: latest?.revision ?? currentRevision }), { status: 409, headers: cors });
      }
    } catch {
      return new Response(JSON.stringify({ error: "unavailable", message: "Couldn’t save memory. Try again." }), { status: 503, headers: cors });
    }
    return new Response(JSON.stringify({ entries, revision: nextRev }), { status: 200, headers: cors });
  }

  return new Response(JSON.stringify({ error: "invalid_input" }), { status: 405, headers: cors });
}

function safeParse(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string") return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export const onRequestGet = onRequest;
export const onRequestPatch = onRequest;
