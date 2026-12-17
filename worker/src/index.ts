/**
 * Durable chat turn runner.
 *
 * One Durable Object instance owns one regular Chat turn (uid:threadId:turnId).
 * An alarm performs the actual model call by invoking the Pages Function's
 * internal turn endpoint. Because the alarm — not the browser connection — owns
 * that fetch, closing the tab or navigating away never cancels generation.
 * Connected clients attach to the DO's NDJSON event stream (with replay).
 */

interface TurnJob {
  uid: string;
  threadId: string;
  turnId: string;
  attempt: number;
  text: string;
  attachmentKeys?: string[];
  ref?: any;
  replyQuote?: any;
  action?: "draft" | "refine";
  timeZone?: string;
}

interface BufferedEvent {
  seq: number;
  event: any;
}

interface Subscriber {
  send: (line: string) => void;
  close: () => void;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function parseAttachments(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === "string") as string[];
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === "string") as string[];
    } catch { /* ignore */ }
  }
  return [];
}

function parseJson(raw: unknown): any {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}

function jobFromRow(row: any): TurnJob {
  const ref = row.ref_source_turn_id ? {
    sourceTurnId: row.ref_source_turn_id,
    ...(row.ref_tone ? { tone: row.ref_tone } : {}),
    ...(typeof row.ref_option_index === "number" ? { optionIndex: row.ref_option_index } : {}),
    ...(typeof row.ref_bubble_index === "number" ? { bubbleIndex: row.ref_bubble_index } : {}),
  } : undefined;
  const replyQuote = parseJson(row.reply_quote);
  return {
    uid: String(row.uid),
    threadId: String(row.thread_id),
    turnId: String(row.id),
    attempt: Number(row.attempt) || 1,
    text: typeof row.user_text === "string" ? row.user_text : "",
    attachmentKeys: parseAttachments(row.attachments),
    ...(ref ? { ref } : {}),
    ...(replyQuote ? { replyQuote } : {}),
    ...(row.request_action === "draft" || row.request_action === "refine" ? { action: row.request_action } : {}),
  };
}

function doneEventFromRow(row: any): any {
  const card = parseJson(row.card_json);
  const quote = parseJson(row.reply_quote);
  const ref = row.ref_source_turn_id ? {
    sourceTurnId: row.ref_source_turn_id,
    tone: row.ref_tone || undefined,
    optionIndex: typeof row.ref_option_index === "number" ? row.ref_option_index : undefined,
    bubbleIndex: typeof row.ref_bubble_index === "number" ? row.ref_bubble_index : undefined,
  } : undefined;
  return {
    type: "done",
    turn: {
      id: row.id,
      threadId: row.thread_id,
      userText: row.user_text || "",
      attachments: parseAttachments(row.attachments),
      attachmentsUnavailable: 0,
      ...(ref ? { ref } : {}),
      ...(quote ? { replyQuote: quote } : {}),
      assistantText: row.assistant_text || "",
      ...(card !== undefined ? { card } : {}),
      status: "complete",
      attempt: row.attempt,
    },
  };
}

function errorEventFromRow(row: any): any {
  const status = String(row?.status || "");
  if (status === "stopped") return { type: "error", code: "aborted", message: "Stopped." };
  if (status === "draft_failed") return { type: "error", code: "draft_failed", message: "Couldn’t finish those options." };
  if (status === "expired") return { type: "error", code: "timeout", message: "That reply took too long. Retry to try again." };
  return { type: "error", code: "upstream", message: "Couldn’t finish that reply." };
}

function staticNdjson(events: any[]): Response {
  const body = events.map((evt) => JSON.stringify(evt) + "\n").join("");
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

export class ChatTurnRunner {
  private state: any;
  private env: any;
  private events: BufferedEvent[] = [];
  private seq = 0;
  private running = false;
  private finished = false;
  private cancelRequested = false;
  private controller: AbortController | null = null;
  private subscribers = new Set<Subscriber>();
  private progressText = "";
  private lastProgressWrite = 0;

  constructor(state: any, env: any) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const token = request.headers.get("X-Rizzbot-Internal-Token") || "";
    const expected = typeof this.env.INTERNAL_JOB_TOKEN === "string" ? this.env.INTERNAL_JOB_TOKEN : "";
    if (!expected || token !== expected) return json({ error: "forbidden" }, 403);

    if (url.pathname === "/start" && request.method === "POST") return this.handleStart(request);
    if (url.pathname === "/cancel" && request.method === "POST") return this.handleCancel(url);
    if (url.pathname === "/stream" && request.method === "GET") return this.handleStream(url);
    return json({ error: "not_found" }, 404);
  }

  private async queryRow(job: Pick<TurnJob, "uid" | "threadId" | "turnId">): Promise<any | null> {
    const db = this.env.RIZZBOT_DATA;
    if (!db) return null;
    try {
      return await db.prepare(`SELECT * FROM chat_turns WHERE id=? AND thread_id=? AND uid=?`)
        .bind(job.turnId, job.threadId, job.uid)
        .first();
    } catch {
      return null;
    }
  }

  private async markFailed(job: TurnJob): Promise<void> {
    const db = this.env.RIZZBOT_DATA;
    if (!db) return;
    try {
      await db.prepare(`UPDATE chat_turns SET
        status=CASE WHEN status='drafting' THEN 'draft_failed' ELSE 'failed' END,
        assistant_text=CASE WHEN assistant_text='' THEN ? ELSE assistant_text END
        WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status IN ('pending','drafting')`)
        .bind(this.progressText.slice(0, 8000), job.turnId, job.threadId, job.uid, job.attempt)
        .run();
    } catch { /* best effort; stale expiry remains the fallback */ }
  }

  private scheduleProgress(job: TurnJob): void {
    const now = Date.now();
    if (now - this.lastProgressWrite < 900 || !this.progressText) return;
    this.lastProgressWrite = now;
    const db = this.env.RIZZBOT_DATA;
    if (!db) return;
    void db.prepare(`UPDATE chat_turns SET assistant_text=?
      WHERE id=? AND thread_id=? AND uid=? AND attempt=? AND status IN ('pending','drafting')`)
      .bind(this.progressText.slice(0, 8000), job.turnId, job.threadId, job.uid, job.attempt)
      .run()
      .catch(() => {});
  }

  private emit(event: any): void {
    const item = { seq: ++this.seq, event };
    this.events.push(item);
    const line = JSON.stringify(event) + "\n";
    for (const sub of [...this.subscribers]) sub.send(line);
  }

  private async emitFinal(event: any, job: TurnJob): Promise<void> {
    const item = { seq: ++this.seq, event };
    this.events.push(item);
    this.finished = true;
    const line = JSON.stringify(event) + "\n";
    for (const sub of [...this.subscribers]) {
      sub.send(line);
      sub.close();
    }
    this.subscribers.clear();
    try {
      await this.state.storage.put("result", { attempt: job.attempt, event });
    } catch { /* D1 keeps the completed turn if this snapshot doesn't fit */ }
  }

  private async handleStart(request: Request): Promise<Response> {
    let job: TurnJob;
    try { job = await request.json() as TurnJob; } catch { return json({ error: "invalid_input" }, 400); }
    if (!job || !job.uid || !job.threadId || !job.turnId || !Number.isFinite(Number(job.attempt))) {
      return json({ error: "invalid_input" }, 400);
    }
    job.attempt = Number(job.attempt);
    const existing = await this.state.storage.get("job") as TurnJob | undefined;
    const result = await this.state.storage.get("result");
    if (existing && existing.uid === job.uid && existing.threadId === job.threadId && existing.turnId === job.turnId && Number(existing.attempt) === job.attempt) {
      if (this.running || result) return json({ ok: true, existing: true });
      await this.state.storage.setAlarm(Date.now() + 25);
      return json({ ok: true, existing: true });
    }

    if (this.running && this.controller) {
      this.cancelRequested = true;
      this.controller.abort();
    }
    this.events = [];
    this.seq = 0;
    this.finished = false;
    this.cancelRequested = false;
    this.progressText = "";
    this.lastProgressWrite = 0;
    await this.state.storage.put("job", job);
    await this.state.storage.delete("result");
    await this.state.storage.setAlarm(Date.now() + 25);
    return json({ ok: true });
  }

  private async handleCancel(url: URL): Promise<Response> {
    const uid = url.searchParams.get("uid") || "";
    const threadId = url.searchParams.get("threadId") || "";
    const turnId = url.searchParams.get("turnId") || "";
    const job = await this.state.storage.get("job") as TurnJob | undefined;
    if (job && uid && job.uid !== uid) return json({ error: "not_found" }, 404);
    if (threadId && job && job.threadId !== threadId) return json({ error: "not_found" }, 404);
    if (turnId && job && job.turnId !== turnId) return json({ error: "not_found" }, 404);

    this.cancelRequested = true;
    if (this.controller) this.controller.abort();
    if (!this.running && job) {
      await this.state.storage.deleteAlarm().catch(() => {});
      const row = await this.queryRow(job);
      if (row && (row.status === "pending" || row.status === "drafting")) {
        // The abort endpoint updates D1 first; if it hasn't landed yet, wait a tick.
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const refreshed = row ? await this.queryRow(job) : null;
      const event = refreshed ? errorEventFromRow(refreshed) : { type: "error", code: "aborted", message: "Stopped." };
      if (!this.finished) await this.emitFinal(event, job);
    }
    return json({ ok: true });
  }

  private async handleStream(url: URL): Promise<Response> {
    const uid = url.searchParams.get("uid") || "";
    const threadId = url.searchParams.get("threadId") || "";
    const turnId = url.searchParams.get("turnId") || "";
    if (!uid || !threadId || !turnId) return json({ error: "invalid_input" }, 400);

    let job = await this.state.storage.get("job") as TurnJob | undefined;
    if (job && (job.uid !== uid || job.threadId !== threadId || job.turnId !== turnId)) job = undefined;

    if (!job) {
      const row = await this.queryRow({ uid, threadId, turnId });
      if (!row || row.uid !== uid) return json({ error: "not_found" }, 404);
      if (row.status === "pending" || row.status === "drafting") {
        // Recover a pending row created before the Durable Object owned the job.
        job = jobFromRow(row);
        this.progressText = String(row.assistant_text || "");
        await this.state.storage.put("job", job);
        this.finished = false;
        this.events = [];
        this.seq = 0;
        if (!this.running) await this.state.storage.setAlarm(Date.now() + 25);
      } else if (row.status === "complete") {
        return staticNdjson([
          { type: "accepted", turnId: row.id, attempt: row.attempt },
          doneEventFromRow(row),
        ]);
      } else {
        return staticNdjson([
          { type: "accepted", turnId: row.id, attempt: row.attempt },
          errorEventFromRow(row),
        ]);
      }
    }

    if (this.events.length === 0) {
      const stored = await this.state.storage.get("result") as { attempt?: number; event?: any } | undefined;
      if (stored?.event) {
        return staticNdjson([
          { type: "accepted", turnId: job.turnId, attempt: job.attempt },
          stored.event,
        ]);
      }
      const row = await this.queryRow(job);
      if (row && row.status !== "pending" && row.status !== "drafting") {
        if (row.status === "complete") {
          return staticNdjson([
            { type: "accepted", turnId: row.id, attempt: row.attempt },
            doneEventFromRow(row),
          ]);
        }
        return staticNdjson([
          { type: "accepted", turnId: row.id, attempt: row.attempt },
          errorEventFromRow(row),
        ]);
      }
      if (!this.running) {
        const alarm = await this.state.storage.getAlarm().catch(() => null);
        if (!alarm) await this.state.storage.setAlarm(Date.now() + 25);
      }
    }

    const encoder = new TextEncoder();
    const replay = [...this.events];
    const alreadyFinished = this.finished;
    let active: Subscriber | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let closed = false;
        let ping: any = null;
        const close = () => {
          if (closed) return;
          closed = true;
          if (ping) clearInterval(ping);
          ping = null;
          if (active) this.subscribers.delete(active);
          try { controller.close(); } catch { /* ignore */ }
        };
        const sub: Subscriber = {
          send: (line: string) => {
            if (closed) return;
            try { controller.enqueue(encoder.encode(line)); } catch { close(); }
          },
          close,
        };
        active = sub;
        for (const item of replay) sub.send(JSON.stringify(item.event) + "\n");
        if (alreadyFinished) {
          close();
          return;
        }
        this.subscribers.add(sub);
        ping = setInterval(() => sub.send(JSON.stringify({ type: "ping", ts: Date.now() }) + "\n"), 10_000);
      },
      cancel: () => {
        if (active) {
          const sub = active;
          active = null;
          this.subscribers.delete(sub);
          sub.close();
        }
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  }

  async alarm(): Promise<void> {
    const job = await this.state.storage.get("job") as TurnJob | undefined;
    if (!job || this.running || this.finished) return;
    this.running = true;
    this.finished = false;
    this.events = [];
    this.seq = 0;
    this.cancelRequested = false;
    this.progressText = "";
    this.lastProgressWrite = 0;
    const controller = new AbortController();
    this.controller = controller;
    let sawFinal = false;

    try {
      const origin = String(this.env.PAGES_ORIGIN || "https://rizzbot.pages.dev").replace(/\/+$/, "");
      const originHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Rizzbot-Internal-Token": String(this.env.INTERNAL_JOB_TOKEN || ""),
      };
      if (job.timeZone) originHeaders["X-Client-Timezone"] = job.timeZone;
      const res = await fetch(`${origin}/api/opencode/thread`, {
        method: "POST",
        headers: originHeaders,
        body: JSON.stringify({ ...job, internalJob: true }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        let message = "Couldn’t finish that reply.";
        try {
          const text = await res.text();
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed.message === "string") message = parsed.message;
        } catch { /* ignore */ }
        await this.emitFinal({ type: "error", code: "upstream", message }, job);
        sawFinal = true;
        await this.markFailed(job);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const handleLine = async (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let evt: any;
        try { evt = JSON.parse(trimmed); } catch { return; }
        if (!evt || typeof evt !== "object") return;
        if (evt.type === "delta" && typeof evt.text === "string") {
          this.progressText += evt.text;
          this.scheduleProgress(job);
        }
        if (evt.type === "done" || evt.type === "error") {
          sawFinal = true;
          await this.emitFinal(evt, job);
          return;
        }
        this.emit(evt);
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buf += decoder.decode();
          break;
        }
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) await handleLine(line);
      }
      if (buf.trim()) await handleLine(buf);
      if (!sawFinal) {
        const row = await this.queryRow(job);
        const event = row && row.status !== "pending" && row.status !== "drafting" ? errorEventFromRow(row) : {
          type: "error", code: "upstream", message: "Couldn’t finish that reply.",
        };
        await this.emitFinal(event, job);
        if (!row || row.status === "pending" || row.status === "drafting") await this.markFailed(job);
      }
    } catch {
      if (!sawFinal) {
        if (controller.signal.aborted) {
          const row = await this.queryRow(job);
          const event = row && row.status !== "pending" && row.status !== "drafting"
            ? errorEventFromRow(row)
            : { type: "error", code: this.cancelRequested ? "aborted" : "timeout", message: this.cancelRequested ? "Stopped." : "That reply took too long. Retry to try again." };
          await this.emitFinal(event, job);
          if (!row || row.status === "pending" || row.status === "drafting") await this.markFailed(job);
        } else {
          await this.emitFinal({ type: "error", code: "upstream", message: "Couldn’t finish that reply." }, job);
          await this.markFailed(job);
        }
      }
    } finally {
      this.running = false;
      this.controller = null;
    }
  }
}

export default {
  async fetch(): Promise<Response> {
    return json({ error: "not_found" }, 404);
  },
};
