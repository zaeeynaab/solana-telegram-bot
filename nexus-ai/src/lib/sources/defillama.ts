import { fetchJson } from "./http";

export type Candidate = {
  name: string;
  website?: string | null;
  x_handle?: string | null;
  chains: string[];
  category?: string | null;
  description?: string;
  source: string;
  evidence: {
    kind: string; title: string; summary: string; source_url: string | null; source_name: string;
    published_at: Date | null; expires_at?: Date | null;
  }[];
};

type LlamaProtocol = {
  name: string; slug?: string; url?: string; description?: string; chain?: string; chains?: string[];
  category?: string; twitter?: string | null; listedAt?: number; tvl?: number | null; deadUrl?: boolean; rugged?: boolean;
};

/** Protocols newly listed on DefiLlama (free public API, no key). */
export function filterNewProtocols(data: LlamaProtocol[], opts: { days: number; chains?: string[]; categories?: string[]; now?: number }): Candidate[] {
  const now = opts.now ?? Date.now();
  const since = now / 1000 - opts.days * 86400;
  const chains = (opts.chains ?? []).map((c) => c.toLowerCase());
  // Every DefiLlama protocol is DeFi, so broad words are not a category filter.
  const cats = (opts.categories ?? []).map((c) => c.toLowerCase()).filter((c) => !["defi", "web3", "crypto", "blockchain"].includes(c));
  const chainOk = (p: LlamaProtocol) => (p.chains ?? [p.chain ?? ""]).some((c) => chains.includes(c.toLowerCase()));
  const catOk = (p: LlamaProtocol) => cats.some((c) => (p.category ?? "").toLowerCase().includes(c));
  return data
    .filter((p) => p.listedAt && p.listedAt >= since && !p.deadUrl && !p.rugged)
    // "Solana, DeFi and RWA projects" means any of them, not all at once.
    .filter((p) => (!chains.length && !cats.length) || (chains.length && chainOk(p)) || (cats.length && catOk(p)))
    .sort((a, b) => (b.listedAt ?? 0) - (a.listedAt ?? 0))
    .map((p) => {
      const listed = new Date((p.listedAt ?? 0) * 1000);
      const src = p.slug ? `https://defillama.com/protocol/${p.slug}` : "https://defillama.com";
      return {
        name: p.name, website: p.url || null, x_handle: p.twitter || null,
        chains: p.chains?.length ? p.chains : p.chain ? [p.chain] : [],
        category: p.category ?? null, description: p.description ?? "", source: "defillama_listing",
        evidence: [{
          kind: "listing", title: `Listed on DefiLlama (${p.category ?? "protocol"})`,
          summary: `Added to DefiLlama on ${listed.toISOString().slice(0, 10)}${p.tvl ? `; TVL about $${Math.round(p.tvl).toLocaleString("en-US")}` : ""}.`,
          source_url: src, source_name: "DefiLlama", published_at: listed,
        }],
      };
    });
}

type LlamaRaise = {
  date: number; name: string; round?: string | null; amount?: number | null; chains?: string[]; sector?: string | null;
  category?: string | null; leadInvestors?: string[]; otherInvestors?: string[]; source?: string | null;
};

/** Recent funding rounds tracked by DefiLlama. */
export function filterRaises(data: { raises: LlamaRaise[] }, opts: { days: number; chains?: string[]; categories?: string[]; now?: number }): Candidate[] {
  const now = opts.now ?? Date.now();
  const since = now / 1000 - opts.days * 86400;
  const chains = (opts.chains ?? []).map((c) => c.toLowerCase());
  const cats = (opts.categories ?? []).map((c) => c.toLowerCase());
  return (data.raises ?? [])
    .filter((r) => r.date >= since)
    .filter((r) => !chains.length || (r.chains ?? []).some((c) => chains.includes(c.toLowerCase())))
    .filter((r) => !cats.length || cats.some((c) => `${r.category ?? ""} ${r.sector ?? ""}`.toLowerCase().includes(c)))
    .sort((a, b) => b.date - a.date)
    .map((r) => {
      const d = new Date(r.date * 1000);
      const investors = [...(r.leadInvestors ?? []), ...(r.otherInvestors ?? [])].slice(0, 4).join(", ");
      return {
        name: r.name, website: null, x_handle: null, chains: r.chains ?? [], category: r.category ?? r.sector ?? null,
        description: r.sector ?? "", source: "defillama_raise",
        evidence: [{
          kind: "funding",
          title: `${r.round ?? "Funding"} round${r.amount ? ` of $${r.amount}M` : ""}`,
          summary: `Raised on ${d.toISOString().slice(0, 10)}${investors ? ` with ${investors}` : ""}.`,
          source_url: r.source || "https://defillama.com/raises", source_name: "DefiLlama Raises", published_at: d,
          expires_at: new Date(d.getTime() + 365 * 86400_000),
        }],
      };
    });
}

let protocolsCache: { at: number; data: LlamaProtocol[] } | null = null;
export async function fetchProtocols(): Promise<LlamaProtocol[]> {
  if (protocolsCache && Date.now() - protocolsCache.at < 3600_000) return protocolsCache.data;
  const data = await fetchJson<LlamaProtocol[]>("https://api.llama.fi/protocols", {}, 60_000);
  protocolsCache = { at: Date.now(), data };
  return data;
}

export async function fetchRaises(): Promise<{ raises: LlamaRaise[] }> {
  return fetchJson<{ raises: LlamaRaise[] }>("https://api.llama.fi/raises", {}, 60_000);
}

/** Look up a project on DefiLlama by domain or name (used by research). */
export function findProtocol(data: LlamaProtocol[], name: string, domain: string | null): LlamaProtocol | null {
  const n = name.toLowerCase();
  return data.find((p) => domain && p.url && p.url.toLowerCase().includes(domain)) ?? data.find((p) => p.name.toLowerCase() === n) ?? null;
}
