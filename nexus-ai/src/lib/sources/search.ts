import { fetchJson } from "./http";

export type SearchResult = { title: string; url: string; snippet: string; published?: string | null };

/** Web search through Tavily (free tier: 1,000 searches/month) or Brave Search API. */
export async function webSearch(cfg: { provider: "tavily" | "brave"; apiKey: string }, query: string, opts: { max?: number; days?: number; news?: boolean } = {}): Promise<SearchResult[]> {
  const max = Math.min(opts.max ?? 8, 20);
  if (cfg.provider === "tavily") {
    const data = await fetchJson<{ results: { title: string; url: string; content: string; published_date?: string }[] }>(
      "https://api.tavily.com/search",
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ query, max_results: max, search_depth: "basic", topic: opts.news ? "news" : "general", ...(opts.days ? { days: opts.days } : {}) }),
      },
    );
    return (data.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content?.slice(0, 600) ?? "", published: r.published_date ?? null }));
  }
  const freshness = opts.days ? (opts.days <= 1 ? "pd" : opts.days <= 7 ? "pw" : opts.days <= 31 ? "pm" : "py") : "";
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${max}${freshness ? `&freshness=${freshness}` : ""}`;
  const data = await fetchJson<{ web?: { results: { title: string; url: string; description: string; page_age?: string }[] } }>(url, {
    headers: { "x-subscription-token": cfg.apiKey },
  });
  return (data.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.description?.replace(/<[^>]+>/g, "") ?? "", published: r.page_age ?? null }));
}

/** Build discovery queries from the user's filters. */
export function buildDiscoveryQueries(p: { chains: string[]; categories: string[]; stages: string[]; keywords: string[]; services: string[]; location?: string | null }): string[] {
  const topic = [...p.categories, ...p.chains].slice(0, 3).join(" ") || "Web3";
  const loc = p.location ? ` ${p.location}` : "";
  const kw = p.keywords.length ? ` ${p.keywords.slice(0, 3).join(" ")}` : "";
  const queries = [
    `new ${topic} crypto project launch announcement${loc}${kw}`,
    `${topic} project TGE upcoming${loc}${kw}`,
    `${topic} startup raises seed funding${loc}`,
    `${topic} project hiring content creator OR video creator OR community manager${loc}`,
  ];
  if (p.stages.some((s) => /testnet|mainnet/i.test(s))) queries.push(`${topic} mainnet launch${loc}`);
  if (p.services.some((s) => /video/i.test(s))) queries.push(`${topic} protocol explainer video needed${loc}`);
  return [...new Set(queries)];
}
