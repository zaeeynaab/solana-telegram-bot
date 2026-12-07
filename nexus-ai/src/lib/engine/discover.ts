import { z } from "zod";
import type { Tx } from "../db";
import { aiJson, getAiConfig } from "../ai";
import { logActivity } from "../activity";
import { loadProfile, upsertCandidate } from "../data";
import { getSearchConfig } from "../integrations";
import { fetchProtocols, fetchRaises, filterNewProtocols, filterRaises, type Candidate } from "../sources/defillama";
import { buildDiscoveryQueries, webSearch, type SearchResult } from "../sources/search";
import { DEFAULT_JOB_FEEDS, fetchJobFeed, relevantJobs } from "../sources/jobs";
import { domainOf } from "../sources/normalize";

export const DiscoverParams = z.object({
  limit: z.number().int().min(1).max(50).default(15),
  chains: z.array(z.string()).default([]),
  categories: z.array(z.string()).default([]),
  stages: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  services: z.array(z.string()).default([]),
  location: z.string().nullish(),
  days: z.number().int().min(1).max(365).default(60),
  // DefiLlama's raises endpoint became a paid API (HTTP 402), so it is off unless asked for.
  sources: z.array(z.enum(["defillama_listing", "defillama_raise", "web_search", "job_boards"])).default(["defillama_listing", "web_search", "job_boards"]),
  pipeline: z.boolean().default(true),
  useInterests: z.boolean().default(false),
  job_feeds: z.array(z.string()).optional(),
});
export type DiscoverParams = z.infer<typeof DiscoverParams>;

/** Map the user's free-text interests to DefiLlama chain / category filters. */
export function interestsToFilters(interests: string[]) {
  const chains = new Set<string>(), categories = new Set<string>();
  for (const i of interests.map((x) => x.toLowerCase())) {
    if (i.includes("solana")) chains.add("Solana");
    if (i.includes("real world") || i.includes("rwa") || i.includes("tokeniz")) categories.add("RWA");
    if (i.includes("restaking")) { categories.add("Restaking"); categories.add("Liquid Restaking"); }
    if (i.includes("prediction")) categories.add("Prediction Market");
  }
  return { chains: [...chains], categories: [...categories] };
}

const SearchExtraction = z.object({
  projects: z.array(z.object({
    name: z.string(),
    website: z.string().nullable(),
    x_handle: z.string().nullable(),
    result_numbers: z.array(z.number()),
    evidence_kind: z.enum(["launch", "funding", "hiring", "announcement", "campaign", "other"]),
    evidence_summary: z.string(),
    chains: z.array(z.string()),
    category: z.string().nullable(),
  })),
});

async function candidatesFromSearch(tx: Tx, userId: string, p: DiscoverParams, interests: string[], stats: Record<string, number>): Promise<Candidate[]> {
  const cfg = await getSearchConfig(tx, userId);
  if (!cfg) throw new Error("No search API connected (add Tavily or Brave on the Integrations page).");
  if (!(await getAiConfig(tx, userId))) throw new Error("Web search results need an AI provider to identify projects.");
  const queries = buildDiscoveryQueries({ ...p, chains: p.chains, categories: p.categories.length || p.chains.length ? p.categories : interestsToFilters(interests).categories });
  const results: SearchResult[] = [];
  for (const q of queries.slice(0, 6)) {
    for (const r of await webSearch(cfg, q.query, { max: 8, days: q.news ? p.days : undefined, news: q.news })) if (!results.some((x) => x.url === r.url)) results.push(r);
  }
  stats.web_results = results.length;
  if (!results.length) return [];
  const listing = results.map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\nDate: ${r.published ?? "unknown"}\n${r.snippet}`).join("\n\n");
  const out = await aiJson(tx, userId, {
    purpose: "discover_extract",
    effort: "low",
    system: "You extract Web3 projects that could be potential clients from search results. Only use what the results say. Never invent websites, handles or facts. A project's website must be the project's own domain and must appear in a result URL or text; otherwise null. Skip media outlets, exchanges, aggregators, job boards and listicles themselves; extract the projects they mention instead. Skip results that are clearly older than the requested window.",
    prompt: `Looking for: ${[...p.categories, ...p.chains, ...p.keywords].join(", ") || "early-stage Web3 projects"}${p.location ? ` in ${p.location}` : ""} that may need content, video or marketing services.\n\nSearch results:\n${listing}\n\nReturn the distinct projects, citing the result numbers that mention each one.`,
    schema: SearchExtraction,
  });
  const resultDomains = new Set(results.map((r) => domainOf(r.url)));
  stats.web_projects_named = out.projects.length;
  return out.projects
    .map((x) => {
      // Some models omit or misnumber citations; fall back to the results that actually mention the project's name.
      let refs = x.result_numbers.map((n) => results[n - 1]).filter(Boolean);
      if (!refs.length) refs = results.filter((r) => `${r.title} ${r.snippet}`.toLowerCase().includes(x.name.toLowerCase()));
      return { x, refs };
    })
    .filter(({ refs }) => refs.length > 0)
    .map(({ x, refs }) => {
      const site = x.website && (resultDomains.has(domainOf(x.website)) || refs.some((r) => `${r.snippet} ${r.title}`.toLowerCase().includes(domainOf(x.website) ?? "~"))) ? x.website : null;
      return {
        name: x.name, website: site, x_handle: x.x_handle, chains: x.chains, category: x.category, description: "", source: "web_search",
        evidence: refs.slice(0, 3).map((r) => ({
          kind: x.evidence_kind === "other" ? "search" : x.evidence_kind,
          title: r.title.slice(0, 250), summary: x.evidence_summary, source_url: r.url, source_name: domainOf(r.url) ?? "web",
          published_at: r.published && !isNaN(Date.parse(r.published)) ? new Date(r.published) : null,
          expires_at: x.evidence_kind === "hiring" ? new Date(Date.now() + 45 * 86400_000) : null,
        })),
      };
    });
}

async function candidatesFromJobs(feeds: string[], failures: string[]): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const feed of feeds) {
    let posts;
    try { posts = await fetchJobFeed(feed); }
    catch (e) {
      const msg = (e as Error).message;
      failures.push(`${domainOf(feed) ?? feed} ${/40[13]/.test(msg) ? "refuses automated access (remove it in Settings)" : `failed (${msg.slice(0, 60)})`}`);
      continue; // one blocked feed must not stop the others
    }
    for (const job of relevantJobs(posts)) {
      if (!job.company) continue;
      const published = job.published && !isNaN(job.published.getTime()) ? job.published : null;
      out.push({
        name: job.company, chains: [], source: "job_board", description: "",
        evidence: [{
          kind: "hiring", title: job.title.slice(0, 250), summary: job.summary, source_url: job.url, source_name: domainOf(feed) ?? "job board",
          published_at: published, expires_at: new Date((published?.getTime() ?? Date.now()) + 45 * 86400_000),
        }],
      });
    }
  }
  if (failures.length === feeds.length && feeds.length) throw new Error(failures.join("; "));
  return out;
}

export async function runDiscovery(tx: Tx, userId: string, raw: unknown, progress: (pct: number, note: string) => Promise<void>) {
  const p = DiscoverParams.parse(raw ?? {});
  const profile = await loadProfile(tx, userId);
  if (p.useInterests && !p.chains.length && !p.categories.length) {
    const f = interestsToFilters(profile.interests);
    p.chains = f.chains; p.categories = f.categories;
  }
  const errors: Record<string, string> = {};
  const counts: Record<string, number> = {};
  const stats: Record<string, number> = {};
  const jobWarnings: string[] = [];
  const pools: Candidate[][] = [];
  const run = async (name: string, fn: () => Promise<Candidate[]>) => {
    try { const c = await fn(); counts[name] = c.length; pools.push(c); }
    catch (e) { errors[name] = (e as Error).message; counts[name] = 0; }
  };

  await progress(5, "Collecting candidates from sources");
  if (p.sources.includes("defillama_listing")) {
    // With no chain/category filter, DefiLlama listings are only a weak signal, so keep them to the chains/categories asked for or the user's interests.
    await run("defillama_listing", async () => filterNewProtocols(await fetchProtocols(), { days: p.days, chains: p.chains, categories: p.categories }));
  }
  await progress(20, "Checking recent funding rounds");
  if (p.sources.includes("defillama_raise")) await run("defillama_raise", async () => filterRaises(await fetchRaises(), { days: Math.max(p.days, 90), chains: p.chains, categories: p.categories }));
  await progress(35, "Searching the web");
  if (p.sources.includes("web_search")) await run("web_search", () => candidatesFromSearch(tx, userId, p, profile.interests, stats));
  await progress(55, "Checking Web3 job boards");
  if (p.sources.includes("job_boards")) await run("job_boards", () => candidatesFromJobs(p.job_feeds?.length ? p.job_feeds : DEFAULT_JOB_FEEDS, jobWarnings));
  if (jobWarnings.length && !errors.job_boards && counts.job_boards === 0) errors.job_boards = jobWarnings.join("; ");

  // Keywords rank candidates (matches first) but never exclude them: words like "video creators" describe
  // what the user offers, not what appears in a project's description. Scoring decides relevance later.
  const kw = p.keywords.map((k) => k.toLowerCase());
  const matchesKw = (c: Candidate) => kw.some((k) => `${c.name} ${c.description} ${c.category} ${c.evidence.map((e) => e.title + " " + e.summary).join(" ")}`.toLowerCase().includes(k));

  // Interleave sources so one source does not crowd out the others.
  const merged: Candidate[] = [];
  const seen = new Set<string>();
  for (let i = 0; merged.length < p.limit * 3 && pools.some((pool) => pool[i]); i++) {
    for (const pool of pools) {
      const c = pool[i];
      if (!c) continue;
      const k = c.name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k); merged.push(c);
    }
  }

  if (kw.length) merged.sort((a, b) => Number(matchesKw(b)) - Number(matchesKw(a)));

  await progress(70, `Saving up to ${p.limit} new projects`);
  const created: string[] = [];
  let updated = 0;
  for (const c of merged) {
    if (created.length >= p.limit) break;
    const r = await upsertCandidate(tx, userId, c);
    if (r.created) created.push(r.id); else updated++;
  }
  await logActivity(tx, userId, "ai", "discovery_completed", { details: { new: created.length, updated, counts, stats, errors, filters: { chains: p.chains, categories: p.categories, keywords: p.keywords } } });
  return { newProjectIds: created, updated, counts, stats, errors, pipeline: p.pipeline };
}
