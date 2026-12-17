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

function searchSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(9_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function searchTavily(query: string, apiKey: string, maxResults: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: searchSignal(signal),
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
  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint.url, { headers, signal: searchSignal(signal) });
      if (!res.ok) continue;
      const results = endpoint.parse(await res.text());
      if (results.length) return results.slice(0, maxResults);
    } catch {
      // Try the next keyless endpoint.
    }
  }
  return [];
}

/**
 * Live web search for the chat search_web tool.
 * Uses Tavily when TAVILY_API_KEY is configured; otherwise falls back to keyless DuckDuckGo HTML/Lite.
 */
export async function webSearch(
  query: string,
  opts: { apiKey?: string; maxResults?: number; signal?: AbortSignal } = {},
): Promise<WebSearchResult[]> {
  const cleaned = query.replace(/\s+/g, " ").trim().slice(0, 400);
  if (!cleaned) return [];
  const maxResults = Math.max(1, Math.min(opts.maxResults ?? 5, 8));
  if (opts.apiKey && opts.apiKey.trim()) {
    const tavily = await searchTavily(cleaned, opts.apiKey.trim(), maxResults, opts.signal);
    if (tavily.length) return tavily;
  }
  return searchDuckDuckGo(cleaned, maxResults, opts.signal);
}
