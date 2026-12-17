/**
 * Server-side "now" and message timestamp formatting for model calls.
 * Timezone priority: explicit override -> browser X-Client-Timezone header ->
 * Cloudflare request timezone -> UTC.
 */
const nowFormatters = new Map<string, Intl.DateTimeFormat>();
const messageFormatters = new Map<string, Intl.DateTimeFormat>();

export function normalizeTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const candidate = value.trim();
  if (!candidate || candidate.length > 80) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(0);
    return candidate;
  } catch {
    return undefined;
  }
}

export function resolveTimeZone(request?: any, explicitTimeZone?: unknown): string {
  return normalizeTimeZone(explicitTimeZone)
    || normalizeTimeZone(typeof request?.headers?.get === "function" ? request.headers.get("X-Client-Timezone") : undefined)
    || normalizeTimeZone(request?.cf?.timezone)
    || "UTC";
}

export function parseMessageDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  let date = new Date(raw);
  if (Number.isNaN(date.getTime()) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    date = new Date(`${raw.replace(" ", "T")}Z`);
  }
  return Number.isNaN(date.getTime()) ? null : date;
}

function nowFormatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = nowFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
    nowFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function messageFormatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = messageFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
    messageFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Remove timestamp labels the model may have copied from old prompt formats or context. */
export function stripTimestampLabels(text: string): string {
  if (!text) return text;
  return text
    .split("\n")
    .map((line) => line.replace(/^[ \t]*(?:\[(?:Sent|Timestamp):[^\]\r\n]*\][ \t]*)+/i, ""))
    .join("\n")
    .replace(/^\n+/, "");
}

/** Format a thread message timestamp in the user's timezone, e.g. "Thu, Dec 17, 2026, 10:30 AM EST". */
export function formatMessageTimestamp(value: unknown, request?: any, explicitTimeZone?: unknown): string | undefined {
  const date = parseMessageDate(value);
  if (!date) return undefined;
  const timeZone = resolveTimeZone(request, explicitTimeZone);
  try {
    return messageFormatterFor(timeZone).format(date);
  } catch {
    return messageFormatterFor("UTC").format(date);
  }
}

export function currentTimeContext(request?: any, now: Date = new Date(), explicitTimeZone?: unknown): string {
  const timeZone = resolveTimeZone(request, explicitTimeZone);
  let effectiveZone = timeZone;
  let formatted: string;
  try {
    formatted = nowFormatterFor(timeZone).format(now);
  } catch {
    effectiveZone = "UTC";
    formatted = nowFormatterFor("UTC").format(now);
  }

  return `Current date and time: ${formatted}${effectiveZone === "UTC" ? "" : ` (${effectiveZone})`}. Use this as "now" to interpret relative dates and times like today, tonight, tomorrow, weekdays, and message timestamps. Each user message is prefixed with its sent timestamp; use those exact timestamps to track when things were said, response gaps, and timing. When the user asks when something was said or how long ago it happened, state the exact date/time from the relevant timestamp (you may add the relative gap too). NEVER output timestamps or labels like [Sent: ...] or [Timestamp: ...] in your reply. Do not mention the clock or timezone unless it is relevant to the user's question.`;
}

export function withTimeContext(systemPrompt: string, request?: any, now: Date = new Date(), explicitTimeZone?: unknown): string {
  return `${systemPrompt}\n\n${currentTimeContext(request, now, explicitTimeZone)}`;
}
