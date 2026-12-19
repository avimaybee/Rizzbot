export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchSourceLink {
  title: string;
  url: string;
}

export type WebSearchOutcome =
  | { status: "results"; results: WebSearchResult[]; provider: string; queryUsed: string; elapsedMs: number }
  | { status: "no_matches"; provider: string; queryUsed: string; elapsedMs: number }
  | { status: "provider_unavailable"; provider: string; reason: string; queryUsed: string; elapsedMs: number }
  | { status: "cancelled"; provider?: string; queryUsed: string; elapsedMs: number };

type ProviderAttempt =
  | { kind: "results"; results: WebSearchResult[] }
  | { kind: "no_matches" }
  | { kind: "unavailable"; reason: string }
  | { kind: "cancelled" };

const DEFAULT_SEARCH_DEADLINE_MS = 10_000;
const TAVILY_TIMEOUT_MS = 4_000;
const GROQ_SEARCH_TIMEOUT_MS = 9_000;
const JINA_TIMEOUT_MS = 5_000;
const WIKI_TIMEOUT_MS = 3_000;
const GROQ_SEARCH_MODEL = "openai/gpt-oss-20b";

function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ""; }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(parseInt(dec, 10)); } catch { return ""; }
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function stripHtml(input: string): string {
  return decodeEntities(input.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Decode a DuckDuckGo redirect once. URLSearchParams.get already percent-decodes uddg. */
export function normalizeDuckDuckGoUrl(raw: string): string {
  let href = decodeEntities(raw).trim();
  if (href.startsWith("//")) href = `https:${href}`;
  try {
    const parsed = new URL(href);
    const target = parsed.searchParams.get("uddg");
    if (target) {
      const trimmed = target.trim();
      if (trimmed.startsWith("//")) return `https:${trimmed}`;
      return trimmed;
    }
    return href;
  } catch {
    return href;
  }
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const match of rawAttrs.matchAll(re)) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeEntities(value);
  }
  return attrs;
}

function hasClass(attrs: Record<string, string>, className: string): boolean {
  const cls = attrs.class || "";
  return cls.split(/\s+/).includes(className);
}

function extractElementsWithClass(html: string, className: string): Array<{ attrs: Record<string, string>; inner: string; index: number; end: number }> {
  const out: Array<{ attrs: Record<string, string>; inner: string; index: number; end: number }> = [];
  const tagRe = /<([a-zA-Z0-9]+)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
  for (const match of html.matchAll(tagRe)) {
    const attrs = parseAttributes(match[2] || "");
    if (!hasClass(attrs, className)) continue;
    out.push({
      attrs,
      inner: match[3] || "",
      index: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    });
  }
  return out;
}

function extractAnchorsWithClass(html: string, className: string): Array<{ attrs: Record<string, string>; text: string; index: number; end: number }> {
  const out: Array<{ attrs: Record<string, string>; text: string; index: number; end: number }> = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const match of html.matchAll(anchorRe)) {
    const attrs = parseAttributes(match[1] || "");
    if (!hasClass(attrs, className)) continue;
    out.push({
      attrs,
      text: match[2] || "",
      index: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    });
  }
  return out;
}

function parseResultList(
  html: string,
  maxResults: number,
  anchorClass: string,
  snippetClass: string,
): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const anchors = extractAnchorsWithClass(html, anchorClass);
  const allSnippets = extractElementsWithClass(html, snippetClass);
  for (let i = 0; i < anchors.length && results.length < maxResults; i++) {
    const anchor = anchors[i];
    const nextStart = i + 1 < anchors.length ? anchors[i + 1].index : html.length;
    const snippetEl = allSnippets.find((el) => el.index >= anchor.end && el.index < nextStart);
    const url = normalizeDuckDuckGoUrl(anchor.attrs.href || "");
    if (!/^https?:\/\//i.test(url)) continue;
    const title = stripHtml(anchor.text);
    const snippet = snippetEl ? stripHtml(snippetEl.inner) : "";
    if (!title && !snippet) continue;
    results.push({ title: title || url, url, snippet: snippet.slice(0, 600) });
  }
  return results;
}

export function parseDuckDuckGoHtml(html: string, maxResults = 5): WebSearchResult[] {
  return parseResultList(html, maxResults, "result__a", "result__snippet");
}

export function parseDuckDuckGoLite(html: string, maxResults = 5): WebSearchResult[] {
  return parseResultList(html, maxResults, "result-link", "result-snippet");
}

function cleanMarkdown(input: string): string {
  return decodeEntities(
    input
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " "),
  ).trim();
}

function isUrlLike(text: string): boolean {
  return /^(?:https?:\/\/|www\.)\S+$/i.test(text) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i.test(text);
}

export function parseJinaDuckDuckGoMarkdown(markdown: string, maxResults = 5): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  let current: { title: string; url: string; snippets: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    if (/^https?:\/\//i.test(current.url)) {
      const snippet = current.snippets.filter((line) => line && !isUrlLike(line)).join(" ").slice(0, 600);
      if (current.title || snippet) results.push({ title: current.title || current.url, url: current.url, snippet });
    }
    current = null;
  };
  const headingRe = /^\s{0,3}#{1,3}\s+\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\s*$/;
  // r.jina.ai renders DuckDuckGo Lite as a numbered list (`1.[Title](url)`).
  const listItemRe = /^\s*(?:\d+[.)]|[-*])\s*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\s*$/;
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(headingRe) || line.match(listItemRe);
    if (match) {
      flush();
      if (results.length >= maxResults) break;
      const url = normalizeDuckDuckGoUrl(match[2]);
      if (!/^https?:\/\//i.test(url)) continue;
      current = { title: cleanMarkdown(match[1]), url, snippets: [] };
      continue;
    }
    if (!current) continue;
    if (/^(?:URL Source|Final URL|Markdown Content):/i.test(line.trim())) continue;
    const cleaned = cleanMarkdown(line);
    if (cleaned && !/^feedback$/i.test(cleaned)) current.snippets.push(cleaned);
  }
  flush();
  return results.slice(0, maxResults);
}

function cleanQuery(query: string): string {
  return String(query || "").replace(/\s+/g, " ").trim().slice(0, 400);
}

function simplifySearchQuery(query: string): string {
  return cleanQuery(query.replace(/["\u201c\u201d'\u2018\u2019]/g, " "));
}

function isLiveInfoQuery(query: string): boolean {
  return /\b(?:news|latest|today|tonight|yesterday|tomorrow|weather|forecast|price|prices|stock|stocks|score|scores|schedule|live|current|currently|now|trending|release|released|box office|election|poll|tweet|tweets|match|game|202[4-9])\b/i.test(query);
}

/** Wikipedia is only a bounded fallback for encyclopedic/general queries, not live claims or casual chat. */
export function isEncyclopedicQuery(query: string): boolean {
  const cleaned = cleanQuery(query);
  if (!cleaned) return false;
  if (isLiveInfoQuery(cleaned)) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length <= 2) return true;
  const markers = /\b(?:history|biography|meaning|definition|lyrics|discography|album|song|film|movie|book|author|artist|actor|actress|rapper|singer|band|country|capital|species|planet|war|treaty|theory|language|etymology|origin|founded|born|died)\b|^(?:who|what|when|where)\s+(?:is|was|are|were)\b/i;
  if (markers.test(cleaned)) return true;
  const capitalized = words.filter((word) => /^[A-Z][A-Za-z0-9'.-]+$/.test(word)).length;
  return capitalized >= 1 && words.length <= 5;
}

function remainingMs(deadlineAt: number): number {
  return Math.max(0, deadlineAt - Date.now());
}

function timeoutSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, ms));
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function normalizeResultUrl(raw: string): string | null {
  const value = String(raw || "").trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

function dedupeResults(results: WebSearchResult[], maxResults: number): WebSearchResult[] {
  const seen = new Set<string>();
  const out: WebSearchResult[] = [];
  for (const item of results) {
    if (out.length >= maxResults) break;
    const url = normalizeResultUrl(item.url);
    if (!url) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const title = String(item.title || "").trim().slice(0, 240) || url;
    const snippet = String(item.snippet || "").trim().slice(0, 600);
    out.push({ title, url, snippet });
  }
  return out;
}

/** Convert provider results into safe, deduped source links shown next to sourced turns. */
export function sanitizeSearchSources(results: WebSearchResult[], maxSources = 4): SearchSourceLink[] {
  const out: SearchSourceLink[] = [];
  for (const item of results) {
    if (out.length >= maxSources) break;
    const url = normalizeResultUrl(item.url);
    if (!url) continue;
    if (out.some((link) => link.url === url)) continue;
    let fallbackTitle = url;
    try { fallbackTitle = new URL(url).hostname.replace(/^www\./i, ""); } catch { /* keep url */ }
    out.push({ title: String(item.title || "").trim().slice(0, 160) || fallbackTitle, url: url.slice(0, 500) });
  }
  return out;
}

function classifyFetchError(error: any, outerSignal?: AbortSignal): ProviderAttempt {
  if (outerSignal?.aborted) return { kind: "cancelled" };
  const name = String(error?.name || "");
  if (name === "TimeoutError" || name === "AbortError") return { kind: "unavailable", reason: "timeout" };
  return { kind: "unavailable", reason: "network_error" };
}

async function searchTavilyOutcome(
  query: string,
  apiKey: string,
  maxResults: number,
  signal: AbortSignal | undefined,
  deadlineAt: number,
): Promise<ProviderAttempt> {
  const budget = Math.min(TAVILY_TIMEOUT_MS, remainingMs(deadlineAt));
  if (budget <= 0) return { kind: "unavailable", reason: "timeout" };
  if (signal?.aborted) return { kind: "cancelled" };
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: timeoutSignal(signal, budget),
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: maxResults,
        search_depth: "basic",
        include_answer: false,
        include_raw_content: false,
      }),
    });
    if (!res.ok) return { kind: "unavailable", reason: `http_${res.status}` };
    let data: any;
    try { data = await res.json(); } catch { return { kind: "unavailable", reason: "invalid_json" }; }
    if (!Array.isArray(data?.results)) return { kind: "unavailable", reason: "unexpected_response" };
    const results = dedupeResults(
      data.results.map((item: any) => ({
        title: String(item?.title || "").trim().slice(0, 240),
        url: String(item?.url || "").trim(),
        snippet: String(item?.content || "").trim().slice(0, 600),
      })),
      maxResults,
    );
    return results.length ? { kind: "results", results } : { kind: "no_matches" };
  } catch (error: any) {
    return classifyFetchError(error, signal);
  }
}

function looksLikeJinaErrorPage(text: string): boolean {
  return /^(?:Warning|Error):/im.test(text)
    || /Target URL returned error/i.test(text)
    || /SecurityCompromiseError|DDoS|rate limit|too many requests/i.test(text);
}

async function searchDuckDuckGoViaJinaOutcome(
  query: string,
  maxResults: number,
  signal: AbortSignal | undefined,
  deadlineAt: number,
): Promise<ProviderAttempt> {
  const budget = Math.min(JINA_TIMEOUT_MS, remainingMs(deadlineAt));
  if (budget <= 0) return { kind: "unavailable", reason: "timeout" };
  if (signal?.aborted) return { kind: "cancelled" };
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/plain, text/markdown",
  };
  try {
    const url = `https://r.jina.ai/http://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers, signal: timeoutSignal(signal, budget) });
    if (!res.ok) return { kind: "unavailable", reason: `http_${res.status}` };
    const text = await res.text();
    if (looksLikeJinaErrorPage(text)) return { kind: "unavailable", reason: "provider_error_page" };
    const parsed = dedupeResults(parseJinaDuckDuckGoMarkdown(text, maxResults), maxResults);
    if (parsed.length) return { kind: "results", results: parsed };
    if (/no results|no results found|could not find|couldn't find/i.test(text)) return { kind: "no_matches" };
    return { kind: "unavailable", reason: "unexpected_markup" };
  } catch (error: any) {
    return classifyFetchError(error, signal);
  }
}

async function searchWikipediaOutcome(
  query: string,
  maxResults: number,
  signal: AbortSignal | undefined,
  deadlineAt: number,
): Promise<ProviderAttempt> {
  const budget = Math.min(WIKI_TIMEOUT_MS, remainingMs(deadlineAt));
  if (budget <= 0) return { kind: "unavailable", reason: "timeout" };
  if (signal?.aborted) return { kind: "cancelled" };
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${maxResults}&origin=*`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Rizzbot/1.0 (web search)", Accept: "application/json" },
      signal: timeoutSignal(signal, budget),
    });
    if (!res.ok) return { kind: "unavailable", reason: `http_${res.status}` };
    let data: any;
    try { data = await res.json(); } catch { return { kind: "unavailable", reason: "invalid_json" }; }
    if (!data || typeof data !== "object" || !data.query || !Array.isArray(data.query.search)) {
      return { kind: "unavailable", reason: "unexpected_response" };
    }
    const results = dedupeResults(
      data.query.search.map((row: any) => ({
        title: String(row?.title || "").trim(),
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(row?.title || "").replace(/ /g, "_"))}`,
        snippet: stripHtml(String(row?.snippet || "")).slice(0, 600),
      })),
      maxResults,
    );
    return results.length ? { kind: "results", results } : { kind: "no_matches" };
  } catch (error: any) {
    return classifyFetchError(error, signal);
  }
}

function cleanGroqSummary(raw: string): string {
  return String(raw || "")
    .replace(/【[^】]*】/g, "")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}

function cleanGroqPageExcerpt(raw: string): string {
  return String(raw || "")
    .replace(/^L\d+:\s?/gm, "")
    .replace(/【[^】]*】/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

async function searchGroqOutcome(
  query: string,
  groqApiKey: string,
  maxResults: number,
  signal: AbortSignal | undefined,
  deadlineAt: number,
): Promise<ProviderAttempt> {
  const budget = Math.min(GROQ_SEARCH_TIMEOUT_MS, remainingMs(deadlineAt));
  if (budget <= 0) return { kind: "unavailable", reason: "timeout" };
  if (signal?.aborted) return { kind: "cancelled" };
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${groqApiKey}`,
      },
      signal: timeoutSignal(signal, budget),
      body: JSON.stringify({
        model: GROQ_SEARCH_MODEL,
        reasoning_effort: "low",
        temperature: 0,
        max_tokens: 450,
        tools: [{ type: "browser_search" }],
        tool_choice: "required",
        messages: [
          {
            role: "system",
            content:
              "You are a fast web search relay. Call browser.search passing the user's query string verbatim (never drop short names like Ye, SZA, or acronyms). Open at most 1 top result only if search titles lack the key fact, then write a concise 2-3 sentence factual summary with exact names, numbers, and dates.",
          },
          { role: "user", content: `Query: ${query}` },
        ],
      }),
    });
    if (!res.ok) return { kind: "unavailable", reason: `http_${res.status}` };
    let data: any;
    try { data = await res.json(); } catch { return { kind: "unavailable", reason: "invalid_json" }; }
    const msg = data?.choices?.[0]?.message;
    const tools = Array.isArray(msg?.executed_tools) ? msg.executed_tools : [];
    const summary = cleanGroqSummary(typeof msg?.content === "string" ? msg.content : "");

    const openedSnippets = new Map<string, string>();
    const rawItems: WebSearchResult[] = [];
    let ranSearchTool = false;

    for (const tool of tools) {
      if (!tool || typeof tool !== "object") continue;
      const toolName = String(tool.name || tool.type || "").toLowerCase();
      if (toolName.includes("search") || toolName.includes("browser")) ranSearchTool = true;
      const sr = tool.search_results;
      const rows = Array.isArray(sr) ? sr : (Array.isArray(sr?.results) ? sr.results : []);
      for (const row of rows) {
        const url = normalizeResultUrl(row?.url);
        if (!url) continue;
        const rawTitle = String(row?.title || "").trim();
        const rawContent = cleanGroqPageExcerpt(String(row?.content || row?.snippet || ""));
        const isOpenView = /viewing lines \[\d+/i.test(rawTitle) || toolName.includes("open");
        if (isOpenView) {
          if (rawContent && !openedSnippets.has(url)) openedSnippets.set(url, rawContent);
          continue;
        }
        rawItems.push({
          title: rawTitle.slice(0, 240) || url,
          url,
          snippet: rawContent,
        });
      }
    }

    const enriched = rawItems.map((item, idx) => {
      const opened = openedSnippets.get(item.url) || "";
      let snippet = item.snippet || opened;
      if (idx === 0 && summary) {
        snippet = snippet ? `${summary} — ${snippet}`.slice(0, 600) : summary;
      }
      return { ...item, snippet };
    });

    const results = dedupeResults(enriched, maxResults);
    if (results.length) return { kind: "results", results };
    if (ranSearchTool) return { kind: "no_matches" };
    return { kind: "unavailable", reason: "unexpected_response" };
  } catch (error: any) {
    return classifyFetchError(error, signal);
  }
}

/**
 * One primary provider (Tavily when configured, else Groq browser_search when
 * GROQ_API_KEY is configured, otherwise Jina-backed DuckDuckGo HTML) plus at
 * most one bounded fallback (Wikipedia, encyclopedic queries only).
 * Lookup and quote-stripped retry share a single short deadline. Outcomes are
 * explicit so callers can distinguish no matches, provider failure and cancel.
 */
export async function runWebSearch(
  query: string,
  opts: { apiKey?: string; groqApiKey?: string; maxResults?: number; signal?: AbortSignal; deadlineMs?: number } = {},
): Promise<WebSearchOutcome> {
  const startedAt = Date.now();
  const cleaned = cleanQuery(query);
  const maxResults = Math.max(1, Math.min(opts.maxResults ?? 5, 8));
  const deadlineMs = Math.max(500, Math.min(opts.deadlineMs ?? DEFAULT_SEARCH_DEADLINE_MS, 15_000));
  const deadlineAt = startedAt + deadlineMs;
  const signal = opts.signal;
  const apiKey = opts.apiKey && opts.apiKey.trim() ? opts.apiKey.trim() : "";
  const groqApiKey = opts.groqApiKey && opts.groqApiKey.trim() ? opts.groqApiKey.trim() : "";
  const primaryProvider = apiKey ? "tavily" : groqApiKey ? "groq_search" : "duckduckgo_jina";
  const elapsed = () => Date.now() - startedAt;

  if (!cleaned) return { status: "no_matches", provider: primaryProvider, queryUsed: cleaned, elapsedMs: 0 };
  if (signal?.aborted) return { status: "cancelled", provider: primaryProvider, queryUsed: cleaned, elapsedMs: elapsed() };

  const runPrimary = (q: string) => apiKey
    ? searchTavilyOutcome(q, apiKey, maxResults, signal, deadlineAt)
    : groqApiKey
      ? searchGroqOutcome(q, groqApiKey, maxResults, signal, deadlineAt)
      : searchDuckDuckGoViaJinaOutcome(q, maxResults, signal, deadlineAt);

  let queryUsed = cleaned;
  let attempt = await runPrimary(cleaned);
  if (attempt.kind === "results") {
    return { status: "results", results: attempt.results, provider: primaryProvider, queryUsed, elapsedMs: elapsed() };
  }
  if (attempt.kind === "cancelled" || signal?.aborted) {
    return { status: "cancelled", provider: primaryProvider, queryUsed, elapsedMs: elapsed() };
  }

  if (attempt.kind === "no_matches") {
    const simplified = simplifySearchQuery(cleaned);
    if (simplified && simplified !== cleaned && remainingMs(deadlineAt) > 150) {
      const retry = await runPrimary(simplified);
      if (retry.kind === "results") {
        return { status: "results", results: retry.results, provider: primaryProvider, queryUsed: simplified, elapsedMs: elapsed() };
      }
      if (retry.kind === "cancelled" || signal?.aborted) {
        return { status: "cancelled", provider: primaryProvider, queryUsed: simplified, elapsedMs: elapsed() };
      }
      if (retry.kind === "unavailable") {
        attempt = retry;
      } else {
        queryUsed = simplified;
        attempt = retry;
      }
    }
  }

  if (isEncyclopedicQuery(cleaned) && remainingMs(deadlineAt) > 150) {
    const wiki = await searchWikipediaOutcome(cleaned, maxResults, signal, deadlineAt);
    if (wiki.kind === "results") {
      return { status: "results", results: wiki.results, provider: "wikipedia", queryUsed: cleaned, elapsedMs: elapsed() };
    }
    if (wiki.kind === "cancelled" || signal?.aborted) {
      return { status: "cancelled", provider: primaryProvider, queryUsed: cleaned, elapsedMs: elapsed() };
    }
    if (wiki.kind === "unavailable") {
      if (attempt.kind === "no_matches") {
        return {
          status: "provider_unavailable",
          provider: "wikipedia",
          reason: `wikipedia:${wiki.reason}`.slice(0, 80),
          queryUsed: cleaned,
          elapsedMs: elapsed(),
        };
      }
      return {
        status: "provider_unavailable",
        provider: primaryProvider,
        reason: `${attempt.reason};wikipedia:${wiki.reason}`.slice(0, 80),
        queryUsed: cleaned,
        elapsedMs: elapsed(),
      };
    }
  }

  if (attempt.kind === "unavailable") {
    return { status: "provider_unavailable", provider: primaryProvider, reason: attempt.reason.slice(0, 80), queryUsed, elapsedMs: elapsed() };
  }
  return { status: "no_matches", provider: primaryProvider, queryUsed, elapsedMs: elapsed() };
}

/** Compatibility wrapper for callers that only need result rows. */
export async function webSearch(
  query: string,
  opts: { apiKey?: string; groqApiKey?: string; maxResults?: number; signal?: AbortSignal; deadlineMs?: number } = {},
): Promise<WebSearchResult[]> {
  const outcome = await runWebSearch(query, opts);
  return outcome.status === "results" ? outcome.results : [];
}
