import { isEmberModel, type ModelReasoningLevel } from "./chatModels";

const OPENCODE_API_BASE = "https://opencode.ai/inference/go/openai/v1";

export interface ModelImagePart {
  mimeType: string;
  data: string;
}

export interface ModelMessage {
  role: string;
  content: any;
}

export interface ModelToolCall {
  name: string;
  args: any;
  id?: string;
  argsInvalid?: boolean;
}

function toDataUrl(mimeType: string, data: string): string {
  return data.startsWith("data:") ? data : `data:${mimeType || "image/webp"};base64,${data}`;
}

/** Build OpenAI chat-completions style user content parts (images followed by text). */
export function buildUserContent(text: string, images: ModelImagePart[] = []): any[] {
  const parts: any[] = images.map((img) => ({
    type: "image_url",
    image_url: { url: toDataUrl(img.mimeType, img.data) },
  }));
  parts.push({ type: "text", text });
  return parts;
}

/** Convert chat-completions style messages into Responses API input items. */
export function toResponsesInput(messages: ModelMessage[]): any[] {
  return messages
    .filter((message) => message && message.role !== "system")
    .map(({ role, content }) => ({
      role,
      content: Array.isArray(content)
        ? content.map((part: any) => {
            if (part?.type === "image_url") {
              const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url || "";
              return { type: "input_image", image_url: url };
            }
            return { type: "input_text", text: typeof part?.text === "string" ? part.text : String(part?.text ?? "") };
          })
        : content,
    }));
}

function toResponsesTools(tools: any[]): any[] {
  return tools.filter(Boolean).map((tool: any) => {
    if (tool.type === "function" && tool.function) {
      return { type: "function", ...tool.function, strict: false };
    }
    return tool;
  });
}

function extractResponsesText(data: any): string {
  let raw = typeof data?.output_text === "string" ? data.output_text : "";
  if (!raw && Array.isArray(data?.output)) {
    raw = data.output
      .flatMap((item: any) => (item?.type === "message" && Array.isArray(item.content)
        ? item.content.map((part: any) => (typeof part?.text === "string" ? part.text : ""))
        : []))
      .join("");
  }
  return raw;
}

function extractChatCompletionText(data: any): string {
  return data?.choices?.[0]?.message?.content ?? "";
}

function authHeaders(apiKey: string, sessionTag: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "User-Agent": "Rizzbot/1.0",
    "x-opencode-session": sessionTag,
  };
}

/**
 * Non-streaming raw text request with optional JSON-object output.
 * Routes Ember through the Responses API and DeepSeek through chat completions.
 */
export async function requestModelRawText(args: {
  apiKey: string;
  sessionTag: string;
  model: string;
  effort: ModelReasoningLevel;
  system: string;
  userContent: string | any[];
  signal?: AbortSignal;
  responseFormatJson?: boolean;
}): Promise<{ text: string; model: string }> {
  const ember = isEmberModel(args.model);
  const userParts = typeof args.userContent === "string"
    ? [{ type: "text", text: args.userContent }]
    : args.userContent;
  const body = ember
    ? {
        model: args.model,
        instructions: args.system,
        input: toResponsesInput([{ role: "user", content: userParts }]),
        reasoning: { effort: args.effort },
        ...(args.responseFormatJson ? { text: { format: { type: "json_object" } } } : {}),
      }
    : {
        model: args.model,
        reasoning_effort: args.effort,
        messages: [
          { role: "system", content: args.system },
          { role: "user", content: userParts },
        ],
        ...(args.responseFormatJson ? { response_format: { type: "json_object" } } : {}),
      };
  const res = await fetch(`${OPENCODE_API_BASE}/${ember ? "responses" : "chat/completions"}`, {
    method: "POST",
    headers: authHeaders(args.apiKey, args.sessionTag),
    signal: args.signal,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(`${args.model} HTTP ${res.status}: ${errBody.slice(0, 240)}`);
  }
  const data = (await res.json()) as any;
  const rawText = ember ? extractResponsesText(data) : extractChatCompletionText(data);
  if (!rawText.trim()) throw new Error(`${args.model} empty response`);
  return { text: rawText, model: args.model };
}

/**
 * Streaming conversational reply with tool-call accumulation.
 * Uses Responses events for Ember and chat-completions chunks for DeepSeek.
 */
export async function streamModelReply(args: {
  apiKey: string;
  sessionTag: string;
  model: string;
  effort: ModelReasoningLevel;
  system: string;
  messages: ModelMessage[];
  tools?: any[];
  signal: AbortSignal;
  onText: (text: string) => Promise<void>;
}): Promise<{ toolCalls: ModelToolCall[]; model: string }> {
  const ember = isEmberModel(args.model);
  const body = ember
    ? {
        model: args.model,
        instructions: args.system,
        input: toResponsesInput(args.messages),
        reasoning: { effort: args.effort },
        stream: true,
        ...(args.tools?.length ? { tools: toResponsesTools(args.tools) } : {}),
      }
    : {
        model: args.model,
        reasoning_effort: args.effort,
        stream: true,
        messages: [{ role: "system", content: args.system }, ...args.messages],
        ...(args.tools?.length ? { tools: args.tools, tool_choice: "auto" } : {}),
      };
  const res = await fetch(`${OPENCODE_API_BASE}/${ember ? "responses" : "chat/completions"}`, {
    method: "POST",
    headers: authHeaders(args.apiKey, args.sessionTag),
    signal: args.signal,
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) throw new Error(`upstream ${args.model} HTTP ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const acc = new Map<number, { name: string; argsText: string; id?: string }>();
  let completed = false;
  const flushText = async (text: string) => {
    if (text) await args.onText(text);
  };

  const handleEvent = async (evt: any) => {
    if (evt.error || evt.type === "error" || evt.type === "response.failed" || evt.type === "response.incomplete") {
      throw new Error("upstream generation failed");
    }
    if (ember) {
      if (evt.type === "response.output_text.delta" && typeof evt.delta === "string") {
        await flushText(evt.delta);
        return;
      }
      if (evt.type === "response.output_item.added" && evt.item?.type === "function_call") {
        const idx = typeof evt.output_index === "number" ? evt.output_index : acc.size;
        const cur = acc.get(idx) || { name: "", argsText: "" };
        if (typeof evt.item.name === "string" && evt.item.name) cur.name = evt.item.name;
        const callId = evt.item.call_id || evt.item.id;
        if (typeof callId === "string" && callId) cur.id = callId;
        if (typeof evt.item.arguments === "string" && evt.item.arguments) cur.argsText = evt.item.arguments;
        acc.set(idx, cur);
        return;
      }
      if (evt.type === "response.function_call_arguments.delta" && typeof evt.delta === "string") {
        const idx = typeof evt.output_index === "number" ? evt.output_index : Math.max(0, acc.size - 1);
        const cur = acc.get(idx) || { name: "", argsText: "" };
        cur.argsText += evt.delta;
        acc.set(idx, cur);
        return;
      }
      if (evt.type === "response.function_call_arguments.done") {
        const idx = typeof evt.output_index === "number" ? evt.output_index : Math.max(0, acc.size - 1);
        const cur = acc.get(idx) || { name: "", argsText: "" };
        if (typeof evt.arguments === "string") cur.argsText = evt.arguments;
        if (typeof evt.name === "string" && evt.name) cur.name = evt.name;
        acc.set(idx, cur);
        return;
      }
      if (evt.type === "response.output_item.done" && evt.item?.type === "function_call") {
        const idx = typeof evt.output_index === "number" ? evt.output_index : acc.size;
        const cur = acc.get(idx) || { name: "", argsText: "" };
        const argsStr = typeof evt.item.arguments === "string"
          ? evt.item.arguments
          : evt.item.arguments && typeof evt.item.arguments === "object"
            ? JSON.stringify(evt.item.arguments)
            : "";
        const callId = evt.item.call_id || evt.item.id || cur.id;
        acc.set(idx, {
          name: evt.item.name || cur.name || "",
          argsText: argsStr || cur.argsText || "",
          ...(typeof callId === "string" && callId ? { id: callId } : {}),
        });
        return;
      }
      if (evt.type === "response.completed") {
        completed = true;
        for (const [index, item] of (evt.response?.output ?? []).entries()) {
          if (item?.type !== "function_call") continue;
          const argsStr = typeof item.arguments === "string"
            ? item.arguments
            : item.arguments && typeof item.arguments === "object"
              ? JSON.stringify(item.arguments)
              : "";
          const existing = acc.get(index);
          const callId = item.call_id || item.id || existing?.id;
          acc.set(index, {
            name: item.name || existing?.name || "",
            argsText: argsStr || existing?.argsText || "",
            ...(typeof callId === "string" && callId ? { id: callId } : {}),
          });
        }
      }
      return;
    }

    if (["stop", "tool_calls"].includes(evt.choices?.[0]?.finish_reason)) completed = true;
    const delta = evt.choices?.[0]?.delta || {};
    if (typeof delta.content === "string" && delta.content) await flushText(delta.content);
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === "number" ? tc.index : 0;
        const cur = acc.get(idx) || { name: "", argsText: "" };
        if (typeof tc.id === "string" && tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name = tc.function.name;
        if (typeof tc.function?.arguments === "string") cur.argsText += tc.function.arguments;
        acc.set(idx, cur);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done && !buf.trim()) break;
    buf += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") {
        completed = true;
        continue;
      }
      if (!payload) continue;
      let evt: any;
      try {
        evt = JSON.parse(payload);
      } catch {
        continue;
      }
      await handleEvent(evt);
    }
    if (done) break;
  }
  if (!completed) throw new Error("upstream stream interrupted");

  const calls: ModelToolCall[] = [];
  for (const [, entry] of [...acc.entries()].sort((a, b) => a[0] - b[0])) {
    if (!entry.name) continue;
    let args: any = {};
    let argsInvalid = false;
    if (entry.argsText.trim()) {
      try {
        const parsed = JSON.parse(entry.argsText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed;
        else argsInvalid = true;
      } catch {
        argsInvalid = true;
      }
    }
    calls.push({
      name: entry.name,
      args,
      ...(entry.id ? { id: entry.id } : {}),
      ...(argsInvalid ? { argsInvalid: true } : {}),
    });
  }
  return { toolCalls: calls, model: args.model };
}
