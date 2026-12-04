import { z } from "zod";
import type { Tx } from "../db";
import { aiJson, getAiConfig } from "../ai";
import { logActivity } from "../activity";
import { activeEvidence, loadProfile, loadProject, setProjectStatus, type Profile, type Project } from "../data";
import { getSearchConfig } from "../integrations";
import { analyzeWebsite, type PageExtract, type SiteSignals } from "../sources/website";
import { webSearch } from "../sources/search";
import { fetchProtocols, findProtocol } from "../sources/defillama";
import { cleanXHandle, domainOf, normalizeEmail, slugify } from "../sources/normalize";

export const FIELD_KEYS = ["what_it_does", "products", "target_audience", "blockchain", "stage", "recent_announcements", "marketing_activity", "content_strategy", "existing_videos", "community_activity", "hiring_activity", "business_contacts"] as const;
export const FIELD_LABELS: Record<string, string> = {
  what_it_does: "What the project does", products: "Products and services", target_audience: "Target audience", blockchain: "Blockchain",
  stage: "Project stage", recent_announcements: "Recent announcements", marketing_activity: "Marketing activities", content_strategy: "Content strategy",
  existing_videos: "Existing videos", community_activity: "Community activity", hiring_activity: "Hiring activity", business_contacts: "Public business contacts",
};

export const ResearchSchema = z.object({
  summary: z.string(),
  fields: z.array(z.object({ key: z.enum(FIELD_KEYS), value: z.string(), status: z.enum(["verified", "assumption", "unknown"]), sources: z.array(z.string()) })),
  stage: z.enum(["idea", "pre_launch", "testnet", "early_mainnet", "growth", "established", "unknown"]),
  marketing_gaps: z.array(z.object({ gap: z.string(), why: z.string(), confidence: z.enum(["high", "medium", "low"]), sources: z.array(z.string()) })),
  recommended_services: z.array(z.object({ service: z.string(), reason: z.string() })),
  relevance: z.number(),
  relevance_reason: z.string(),
  contacts: z.array(z.object({ name: z.string(), role: z.string(), channel: z.enum(["email", "x", "telegram", "other"]), address: z.string(), source: z.string() })),
});
export type ResearchReport = z.infer<typeof ResearchSchema> & { generated_by: "ai" | "rules"; validation_notes: string[] };

/** Enforce "no fabrication" rules on the AI output using the material we actually fetched. */
export function validateReport(r: z.infer<typeof ResearchSchema>, knownUrls: Set<string>, corpus: string, profile: Pick<Profile, "services">): ResearchReport {
  const notes: string[] = [];
  const norm = (u: string) => u.replace(/\/$/, "");
  const known = new Set([...knownUrls].map(norm));
  const okSources = (s: string[]) => s.filter((u) => known.has(norm(u)));
  const fields = r.fields.map((f) => {
    const sources = okSources(f.sources);
    if (f.status === "verified" && !sources.length) {
      notes.push(`"${FIELD_LABELS[f.key]}" was marked verified without a fetched source; downgraded to assumption.`);
      return { ...f, sources, status: "assumption" as const };
    }
    return { ...f, sources };
  });
  const serviceNames = profile.services.map((s) => s.name.toLowerCase());
  const services = r.recommended_services.filter((s) => {
    const ok = serviceNames.includes(s.service.toLowerCase());
    if (!ok) notes.push(`Removed recommended service "${s.service}" because it is not in your profile.`);
    return ok;
  });
  const lowerCorpus = corpus.toLowerCase();
  const contacts = r.contacts.filter((c) => {
    const ok = c.address && lowerCorpus.includes(c.address.toLowerCase().replace(/^@/, ""));
    if (!ok) notes.push(`Dropped contact "${c.address}" because it does not appear in any fetched source.`);
    return ok;
  });
  return {
    ...r, fields, contacts, recommended_services: services, relevance: Math.max(0, Math.min(100, Math.round(r.relevance))),
    marketing_gaps: r.marketing_gaps.map((g) => ({ ...g, sources: okSources(g.sources) })), generated_by: "ai", validation_notes: notes,
  };
}

/** Report built purely from extracted facts, used when no AI provider is connected. */
export function rulesReport(project: Project, signals: SiteSignals | null, evidence: { kind: string; title: string; source_url: string | null }[]): ResearchReport {
  const f = (key: (typeof FIELD_KEYS)[number], value: string, sources: (string | null | undefined)[], status: "verified" | "unknown" = value ? "verified" : "unknown") =>
    ({ key, value: value || "Not found in fetched sources.", status, sources: sources.filter(Boolean) as string[] });
  const s = signals;
  const ann = evidence.filter((e) => ["announcement", "launch", "funding", "listing"].includes(e.kind));
  const hiring = evidence.filter((e) => e.kind === "hiring");
  const gaps: ResearchReport["marketing_gaps"] = [];
  if (s?.reachable && !s.has_youtube && !s.embedded_videos) gaps.push({ gap: "No video content found on the website", why: "No YouTube channel link or embedded videos on the pages checked.", confidence: "medium", sources: [s.website] });
  if (s?.reachable && !s.blog_page) gaps.push({ gap: "No blog or news section found", why: "No blog, Medium, Mirror or news link on the pages checked.", confidence: "low", sources: [s.website] });
  return {
    summary: s?.description || project.description || "Automatic summary not available (no AI provider connected).",
    fields: [
      f("what_it_does", s?.description || project.description, [s?.website]),
      f("blockchain", project.chains.join(", "), evidence.map((e) => e.source_url)),
      f("recent_announcements", ann.slice(0, 4).map((e) => e.title).join("; "), ann.map((e) => e.source_url)),
      f("existing_videos", s ? (s.has_youtube ? `YouTube: ${s.socials.youtube}` : s.embedded_videos ? `${s.embedded_videos} embedded video link(s)` : "") : "", [s?.website]),
      f("community_activity", s ? [s.socials.telegram && "Telegram", s.socials.discord && "Discord", s.socials.x && "X"].filter(Boolean).join(", ") : "", [s?.website]),
      f("hiring_activity", hiring.map((e) => e.title).join("; ") || (s?.careers_page ? `Careers page: ${s.careers_page}` : ""), [...hiring.map((e) => e.source_url), s?.careers_page]),
      f("business_contacts", s?.emails.join(", ") ?? "", [s?.contact_page ?? s?.website]),
    ],
    stage: "unknown", marketing_gaps: gaps, recommended_services: [], relevance: -1, relevance_reason: "", contacts: [],
    generated_by: "rules", validation_notes: ["Built from extracted facts only; connect an AI provider for analysis of gaps and fit."],
  };
}

async function findWebsite(tx: Tx, userId: string, name: string): Promise<string | null> {
  const cfg = await getSearchConfig(tx, userId);
  if (!cfg) return null;
  const results = await webSearch(cfg, `${name} crypto official website`, { max: 6 });
  const slug = slugify(name).replace(/-/g, "");
  const hit = results.find((r) => (domainOf(r.url) ?? "").replace(/[^a-z0-9]/g, "").includes(slug));
  return hit ? new URL(hit.url).origin : null;
}

export async function runResearch(tx: Tx, userId: string, projectId: string, progress: (pct: number, note: string) => Promise<void>) {
  const project = await loadProject(tx, projectId);
  if (!project) throw new Error("Project not found");
  const profile = await loadProfile(tx, userId);
  if (["discovered", "qualified"].includes(project.status)) await setProjectStatus(tx, userId, projectId, "researching", "ai");
  const sources: { url: string; title: string; ok: boolean; note?: string }[] = [];

  let website = project.website;
  if (!website) {
    await progress(10, "Looking for the official website");
    try {
      website = await findWebsite(tx, userId, project.name);
      if (website) {
        await tx`update projects set website = ${website}, domain = ${domainOf(website)} where id = ${projectId}`;
        sources.push({ url: website, title: "Official website (found via search, matched by name)", ok: true });
      }
    } catch (e) { sources.push({ url: "search", title: "Website search failed", ok: false, note: (e as Error).message }); }
  }

  let signals: SiteSignals | null = null;
  let pages: PageExtract[] = [];
  if (website) {
    await progress(25, `Reading ${domainOf(website)}`);
    const r = await analyzeWebsite(website);
    signals = r.signals; pages = r.pages;
    for (const pg of r.signals.pages) sources.push({ url: pg.url, title: pg.title || pg.url, ok: pg.ok, note: pg.skipped_reason });
    const xh = signals.x_handle ?? null;
    if (xh && !project.x_handle) await tx`update projects set x_handle = ${xh} where id = ${projectId}`;
  }

  await progress(45, "Checking DefiLlama and recent news");
  try {
    const proto = findProtocol(await fetchProtocols(), project.name, domainOf(website));
    if (proto) {
      await tx`update projects set category = coalesce(category, ${proto.category ?? null}),
        chains = (select array(select distinct unnest(chains || ${proto.chains ?? []}::text[]))),
        x_handle = coalesce(x_handle, ${cleanXHandle(proto.twitter)}) where id = ${projectId}`;
      sources.push({ url: `https://defillama.com/protocol/${proto.slug ?? slugify(proto.name)}`, title: `DefiLlama: ${proto.name}`, ok: true });
    }
  } catch (e) { sources.push({ url: "https://api.llama.fi/protocols", title: "DefiLlama lookup", ok: false, note: (e as Error).message }); }

  const news: { title: string; url: string; snippet: string; published?: string | null }[] = [];
  const searchCfg = await getSearchConfig(tx, userId);
  if (searchCfg) {
    try {
      const results = await webSearch(searchCfg, `"${project.name}" crypto announcement OR launch OR partnership`, { max: 6, days: 120, news: true });
      const nameRe = new RegExp(project.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      for (const r of results.filter((x) => nameRe.test(`${x.title} ${x.snippet}`))) {
        news.push(r);
        sources.push({ url: r.url, title: r.title, ok: true });
        await tx`insert into evidence (user_id, project_id, kind, title, summary, source_url, source_name, published_at)
          values (${userId}, ${projectId}, 'announcement', ${r.title.slice(0, 300)}, ${r.snippet.slice(0, 1000)}, ${r.url}, ${domainOf(r.url) ?? "web"},
            ${r.published && !isNaN(Date.parse(r.published)) ? new Date(r.published) : null}) on conflict do nothing`;
      }
    } catch (e) { sources.push({ url: "search", title: "News search failed", ok: false, note: (e as Error).message }); }
  }

  // Public business emails found on the official website become contacts.
  if (signals) {
    for (const email of signals.emails) {
      const e = normalizeEmail(email);
      const exists = await tx`select 1 from contacts where project_id = ${projectId} and lower(email) = ${e}`;
      if (!exists.length) {
        await tx`insert into contacts (user_id, project_id, email, role, source_url, is_business_contact)
          values (${userId}, ${projectId}, ${e}, 'Public business contact (from website)', ${signals.contact_page ?? signals.website}, true)`;
      }
    }
  }

  const fresh = (await loadProject(tx, projectId))!;
  const evidence = await activeEvidence(tx, projectId);
  let report: ResearchReport;
  let model: string | null = null;
  const ai = await getAiConfig(tx, userId);
  if (ai) {
    await progress(65, "Analysing findings with AI");
    const corpusParts = [
      ...pages.map((p) => `SOURCE: ${p.url}\nTITLE: ${p.title}\nDESCRIPTION: ${p.description}\nTEXT: ${p.text.slice(0, 3500)}\nLINKS: ${p.links.filter((l) => !l.href.startsWith("javascript")).slice(0, 40).map((l) => l.href).join(" ")}`),
      ...evidence.filter((e) => e.source_url).map((e) => `SOURCE: ${e.source_url}\nTYPE: ${e.kind}\nTITLE: ${e.title}\nDATE: ${e.published_at ? new Date(e.published_at).toISOString().slice(0, 10) : "unknown"}\nTEXT: ${e.summary}`),
      ...news.map((n) => `SOURCE: ${n.url}\nTITLE: ${n.title}\nDATE: ${n.published ?? "unknown"}\nTEXT: ${n.snippet}`),
    ];
    const corpus = corpusParts.join("\n\n---\n\n").slice(0, 40_000);
    const knownUrls = new Set<string>([...pages.map((p) => p.url), ...evidence.map((e) => e.source_url).filter(Boolean) as string[], ...news.map((n) => n.url), ...sources.filter((s) => s.ok).map((s) => s.url)]);
    const raw = await aiJson(tx, userId, {
      purpose: "research",
      effort: "medium",
      system: `You are a careful research analyst preparing a prospect brief for a freelancer. Use ONLY the sources provided. Rules:
- Every field: status "verified" only when a provided source states it, and list those source URLs exactly as given. Use "assumption" for reasonable inferences (say it is an inference in the value) and "unknown" when sources are silent. Never invent facts, people, dates, numbers or URLs.
- Marketing gaps must be grounded in what the sources show or clearly do not show (for example "no video content on the pages checked"). Do not assume the project needs services just because it is new.
- recommended_services must be chosen only from the freelancer's service list, exactly as written.
- contacts: only business contact details that appear verbatim in the sources. Never guess email formats or personal accounts.
- relevance (0-100): how well this project fits the freelancer's services and interests, based on evidence.`,
      prompt: `FREELANCER SERVICES: ${profile.services.map((s) => s.name).join("; ")}
FREELANCER INTERESTS: ${profile.interests.join("; ")}

PROJECT: ${fresh.name}
Website: ${fresh.website ?? "unknown"} | X: ${fresh.x_handle ? "@" + fresh.x_handle : "unknown"} | Chains: ${fresh.chains.join(", ") || "unknown"} | Category: ${fresh.category ?? "unknown"}
EXTRACTED SIGNALS (from the website, factual): ${JSON.stringify(signals ? { ...signals, pages: undefined } : { reachable: false })}

SOURCES:
${corpus || "(no sources could be fetched)"}`,
      schema: ResearchSchema,
    });
    report = validateReport(raw, knownUrls, corpus + " " + JSON.stringify(signals ?? {}), profile);
    model = ai.model;
    if (report.stage !== "unknown") await tx`update projects set stage = ${report.stage} where id = ${projectId}`;
    if (!fresh.description && report.summary) await tx`update projects set description = ${report.summary.slice(0, 2000)} where id = ${projectId}`;
    for (const c of report.contacts) {
      if (c.channel === "email") {
        const e = normalizeEmail(c.address);
        const exists = await tx`select 1 from contacts where project_id = ${projectId} and lower(email) = ${e}`;
        if (!exists.length) await tx`insert into contacts (user_id, project_id, name, role, email, source_url) values (${userId}, ${projectId}, ${c.name}, ${c.role}, ${e}, ${c.source})`;
      } else if (c.channel === "x") {
        const h = cleanXHandle(c.address);
        const exists = h ? await tx`select 1 from contacts where project_id = ${projectId} and lower(x_handle) = lower(${h})` : [1];
        if (h && !exists.length) await tx`insert into contacts (user_id, project_id, name, role, x_handle, source_url) values (${userId}, ${projectId}, ${c.name}, ${c.role}, ${h}, ${c.source})`;
      }
    }
  } else {
    await progress(65, "No AI provider connected: building a facts-only report");
    report = rulesReport(fresh, signals, evidence);
  }

  const [saved] = await tx<{ id: string }[]>`insert into research_reports (user_id, project_id, signals, report, sources, ai_model)
    values (${userId}, ${projectId}, ${tx.json((signals ?? {}) as never)}, ${tx.json(report as never)}, ${tx.json(sources as never)}, ${model}) returning id`;
  await logActivity(tx, userId, "ai", "research_completed", { entityType: "project", entityId: projectId, details: { report_id: saved.id, sources: sources.length, generated_by: report.generated_by } });
  return { reportId: saved.id, generatedBy: report.generated_by, sources: sources.length };
}
