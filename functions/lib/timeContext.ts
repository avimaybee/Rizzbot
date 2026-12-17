/**
 * Server-side "now" context for model calls.
 * Uses Cloudflare's request timezone when available, otherwise UTC.
 */
export function currentTimeContext(request?: any, now: Date = new Date()): string {
  let timeZone = "UTC";
  const candidate = request?.cf?.timezone;
  if (typeof candidate === "string" && candidate.trim()) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: candidate });
      timeZone = candidate;
    } catch {
      timeZone = "UTC";
    }
  }

  let formatted: string;
  try {
    formatted = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(now);
  } catch {
    timeZone = "UTC";
    formatted = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(now);
  }

  return `Current date and time: ${formatted}${timeZone === "UTC" ? "" : ` (${timeZone})`}. Use this as "now" to interpret relative dates and times like today, tonight, tomorrow, weekdays, and message timestamps. Do not mention the clock or timezone unless it is relevant to the user's question.`;
}

export function withTimeContext(systemPrompt: string, request?: any, now: Date = new Date()): string {
  return `${systemPrompt}\n\n${currentTimeContext(request, now)}`;
}
