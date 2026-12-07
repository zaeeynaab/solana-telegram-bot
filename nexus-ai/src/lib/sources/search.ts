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

const BROAD = new Set(["defi", "web3", "crypto", "blockchain", ""]);

/**
 * Build discovery queries from the user's filters. Each topic (chain or category) gets its own short
 * queries, because one long query mixing "DeFi RWA Solana video creators" matches almost nothing.
 * `news` queries use the date window; hiring queries search the general web.
 */
export function buildDiscoveryQueries(p: { chains: string[]; categories: string[]; stages: string[]; keywords: string[]; services: string[]; location?: string | null }): { query: string; news: boolean }[] {
  const topics = [...new Set([...p.chains, ...p.categories.filter((c) => !BROAD.has(c.toLowerCase()))])].slice(0, 3);
  if (!topics.length) topics.push(p.categories.find((c) => c) ?? "Web3");
  const loc = p.location ? ` ${p.location}` : "";
  // Most useful first: callers keep only the first few (each search uses one Tavily credit).
  const queries: { query: string; news: boolean }[] = topics.map((t) => ({ query: `new ${t} crypto project launch${loc}`, news: true }));
  queries.push({ query: `${topics.join(" OR ")} web3 project hiring content creator OR video editor OR community manager${loc}`, news: false });
  for (const t of topics) queries.push({ query: `${t} project raises seed funding${loc}`, news: true });
  queries.push({ query: `${topics[0]} crypto project TGE OR mainnet launch${loc}`, news: true });
  const seen = new Set<string>();
  return queries.filter((q) => !seen.has(q.query) && seen.add(q.query));
}
