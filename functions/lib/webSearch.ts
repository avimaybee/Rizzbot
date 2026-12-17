export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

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

function normalizeDuckDuckGoUrl(raw: string): string {
  let href = decodeEntities(raw).trim();
  if (href.startsWith("//")) href = `https:${href}`;
  try {
    const parsed = new URL(href);
    const target = parsed.searchParams.get("uddg");
    if (target) return decodeURIComponent(target);
    return href;
  } catch {
    return href;
  }
}

export function parseDuckDuckGoHtml(html: string, maxResults = 5): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const anchorRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...html.matchAll(anchorRe)];
  for (let i = 0; i < anchors.length && results.length < maxResults; i++) {
    const anchor = anchors[i];
    const start = (anchor.index ?? 0) + anchor[0].length;
    const next = i + 1 < anchors.length ? (anchors[i + 1].index ?? html.length) : html.length;
    const range = html.slice(start, next);
    const snippetMatch = range.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i)
      || range.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)(?=<)/i);
    const url = normalizeDuckDuckGoUrl(anchor[1]);
    if (!/^https?:\/\//i.test(url)) continue;
    const title = stripHtml(anchor[2]);
    const snippet = snippetMatch ? stripHtml(snippetMatch[1]) : "";
    if (!title && !snippet) continue;
    results.push({ title: title || url, url, snippet: snippet.slice(0, 600) });
  }
  return results;
}

export function parseDuckDuckGoLite(html: string, maxResults = 5): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const anchorRe = /<a[^>]+class="result-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...html.matchAll(anchorRe)];
  for (let i = 0; i < anchors.length && results.length < maxResults; i++) {
    const anchor = anchors[i];
    const start = (anchor.index ?? 0) + anchor[0].length;
    const next = i + 1 < anchors.length ? (anchors[i + 1].index ?? html.length) : html.length;
    const range = html.slice(start, next);
    const snippetMatch = range.match(/class="result-snippet"[^>]*>([\s\S]*?)</i);
    const url = normalizeDuckDuckGoUrl(anchor[1]);
    if (!/^https?:\/\//i.test(url)) continue;
    const title = stripHtml(anchor[2]);
    const snippet = snippetMatch ? stripHtml(snippetMatch[1]) : "";
    if (!title && !snippet) continue;
    results.push({ title: title || url, url, snippet: snippet.slice(0, 600) });
  }
  return results;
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

function searchSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// Keep each provider attempt short so one stalled endpoint cannot consume the
// whole continuation budget and starve the later fallbacks.
const TAVILY_TIMEOUT_MS = 3_500;
const DDG_TIMEOUT_MS = 3_000;
const JINA_TIMEOUT_MS = 4_500;
const WIKI_TIMEOUT_MS = 3_000;

async function searchTavily(query: string, apiKey: string, maxResults: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: searchSignal(signal, TAVILY_TIMEOUT_MS),
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: maxResults,
        search_depth: "basic",
        include_answer: false,
        include_raw_content: false,
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as any;
    if (!Array.isArray(data?.results)) return [];
    return data.results
      .slice(0, maxResults)
      .map((item: any) => ({
        title: String(item?.title || "").trim().slice(0, 240),
        url: String(item?.url || "").trim(),
        snippet: String(item?.content || "").trim().slice(0, 600),
      }))
      .filter((item: WebSearchResult) => /^https?:\/\//i.test(item.url) && (item.title || item.snippet));
  } catch {
    return [];
  }
}

async function searchDuckDuckGo(query: string, maxResults: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
  };
  const endpoints: Array<{ url: string; parse: (html: string) => WebSearchResult[] }> = [
    {
      url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      parse: (html) => parseDuckDuckGoHtml(html, maxResults),
    },
    {
      url: `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
      parse: (html) => parseDuckDuckGoLite(html, maxResults),
    },
  ];
  const settled = await Promise.all(endpoints.map(async (endpoint) => {
    try {
      const res = await fetch(endpoint.url, { headers, signal: searchSignal(signal, DDG_TIMEOUT_MS) });
      if (!res.ok) return [];
      return endpoint.parse(await res.text()).slice(0, maxResults);
    } catch {
      return [];
    }
  }));
  return settled.find((results) => results.length > 0) || [];
}

async function searchJinaDuckDuckGo(query: string, maxResults: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/plain, text/markdown",
  };
  const endpoints = [
    `https://r.jina.ai/http://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    `https://r.jina.ai/http://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
  ];
  const settled = await Promise.all(endpoints.map(async (endpoint) => {
    try {
      const res = await fetch(endpoint, { headers, signal: searchSignal(signal, JINA_TIMEOUT_MS) });
      if (!res.ok) return [];
      return parseJinaDuckDuckGoMarkdown(await res.text(), maxResults).slice(0, maxResults);
    } catch {
      return [];
    }
  }));
  return settled.find((results) => results.length > 0) || [];
}

async function searchWikipedia(query: string, maxResults: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${maxResults}&origin=*`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Rizzbot/1.0 (web search)", Accept: "application/json" },
      signal: searchSignal(signal, WIKI_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as any;
    const rows = Array.isArray(data?.query?.search) ? data.query.search : [];
    return rows.slice(0, maxResults).map((row: any) => ({
      title: String(row?.title || "").trim(),
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(row?.title || "").replace(/ /g, "_"))}`,
      snippet: stripHtml(String(row?.snippet || "")).slice(0, 600),
    })).filter((item: WebSearchResult) => item.title && item.url);
  } catch {
    return [];
  }
}

async function runSearchChain(query: string, maxResults: number, apiKey?: string, signal?: AbortSignal): Promise<WebSearchResult[]> {
  if (apiKey && apiKey.trim()) {
    const tavily = await searchTavily(query, apiKey.trim(), maxResults, signal);
    if (tavily.length) return tavily;
  }
  const ddg = await searchDuckDuckGo(query, maxResults, signal);
  if (ddg.length) return ddg;
  const jina = await searchJinaDuckDuckGo(query, maxResults, signal);
  if (jina.length) return jina;
  return searchWikipedia(query, maxResults, signal);
}

/** Models often quote phrases ("top floor boss") plus add question words; retry unquoted if the literal query comes back empty. */
function simplifySearchQuery(query: string): string {
  return query.replace(/["“”'‘’]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
}

/**
 * Live web search for the chat search_web tool.
 * Uses Tavily when TAVILY_API_KEY is configured; otherwise falls back to keyless
 * DuckDuckGo HTML/Lite, then Jina-backed DuckDuckGo, then Wikipedia search.
 */
export async function webSearch(
  query: string,
  opts: { apiKey?: string; maxResults?: number; signal?: AbortSignal } = {},
): Promise<WebSearchResult[]> {
  const cleaned = query.replace(/\s+/g, " ").trim().slice(0, 400);
  if (!cleaned) return [];
  const maxResults = Math.max(1, Math.min(opts.maxResults ?? 5, 8));
  const primary = await runSearchChain(cleaned, maxResults, opts.apiKey, opts.signal);
  if (primary.length) return primary;
  const simplified = simplifySearchQuery(cleaned);
  if (simplified && simplified !== cleaned) {
    return runSearchChain(simplified, maxResults, opts.apiKey, opts.signal);
  }
  return [];
}
