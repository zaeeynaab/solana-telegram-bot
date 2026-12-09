import type { Evidence, Profile, ScoreFactor, Settings } from "../data";
import type { SiteSignals } from "../sources/website";

export const DEFAULT_WEIGHTS: Record<string, number> = {
  relevance: 25, marketing_activity: 15, launch_activity: 15, content_gap: 15, hiring: 10, contact_availability: 10, commercial: 10,
};
export const FACTOR_LABELS: Record<string, string> = {
  relevance: "Relevance to your services and interests",
  marketing_activity: "Evidence of marketing activity",
  launch_activity: "Product launch activity",
  content_gap: "Content gaps (especially video)",
  hiring: "Hiring signals",
  contact_availability: "Business contact available",
  commercial: "Commercial potential (funding, traction)",
};

export type ScoreInput = {
  project: { name: string; chains: string[]; category: string | null; description: string };
  evidence: Pick<Evidence, "kind" | "title" | "summary" | "published_at" | "observed_at">[];
  signals: Partial<SiteSignals> | null;
  ai: { relevance?: number; relevance_reason?: string; gaps?: { gap: string; confidence: string }[] } | null;
  contacts: { email: string | null; telegram_chat_id: string | number | null; x_handle: string | null; is_business_contact: boolean }[];
  profile: Pick<Profile, "interests" | "services">;
  now?: number;
};

const days = (d: Date | null | undefined, now: number) => (d ? (now - new Date(d).getTime()) / 86400_000 : Infinity);

export function computeScore(input: ScoreInput, settings: Pick<Settings, "scoring_weights" | "priority_thresholds">) {
  const now = input.now ?? Date.now();
  const weights = { ...DEFAULT_WEIGHTS, ...(settings.scoring_weights ?? {}) };
  const ev = input.evidence;
  const s = input.signals ?? {};
  const factors: ScoreFactor[] = [];
  const add = (key: string, value: number, reason: string) => {
    const v = Math.max(0, Math.min(1, value));
    factors.push({ key, label: FACTOR_LABELS[key], weight: weights[key] ?? 0, value: v, points: 0, reason });
  };

  // 1. Relevance
  const hay = `${input.project.chains.join(" ")} ${input.project.category ?? ""} ${input.project.description}`.toLowerCase();
  const FILLER = ["early", "stage", "newly", "launched", "projects", "project", "startups", "crypto", "web3", "ecosystem", "protocols", "protocol", "platforms", "apps", "the", "and"];
  const matched = input.profile.interests.filter((i) => {
    const words = i.toLowerCase().replace(/\(.*\)/, "").split(/[\s/,-]+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter((w) => w.length > 2 && !FILLER.includes(w));
    // The interest must appear as a phrase ("Real World Assets" must not match on "assets" alone).
    const phrase = words.length > 0 && new RegExp(`\\b${words.map((w) => w.replace(/s$/, "")).join("s?[\\s-]+")}s?\\b`).test(hay);
    return phrase
      || (i.toLowerCase().includes("real world") && /\brwa\b/.test(hay))
      || (i.toLowerCase().includes("tokeni") && /tokeni[sz]/.test(hay))
      || (i.toLowerCase().includes("infrastructure") && /\binfra(structure)?\b/.test(hay));
  });
  if (input.ai?.relevance != null) {
    add("relevance", input.ai.relevance / 100, `${input.ai.relevance_reason ?? "AI relevance rating from research."}${matched.length ? ` Matches your interests: ${matched.join(", ")}.` : ""}`);
  } else {
    add("relevance", matched.length ? Math.min(1, 0.5 + matched.length * 0.25) : 0.2,
      matched.length ? `Matches your interests: ${matched.join(", ")}.` : "No direct match with your listed interests found in the project data.");
  }

  // 2. Marketing activity
  const mk = ev.filter((e) => ["announcement", "content", "social", "search", "campaign"].includes(e.kind) && days(e.published_at ?? e.observed_at, now) < 90);
  const mkSignals = [s.blog_page && "has a blog/news page", s.socials?.x && "active X account linked", s.socials?.telegram && "Telegram community", s.socials?.discord && "Discord community"].filter(Boolean) as string[];
  add("marketing_activity", Math.min(1, mk.length * 0.25 + mkSignals.length * 0.15),
    mk.length || mkSignals.length ? `${mk.length} recent marketing/announcement item(s)${mkSignals.length ? `; ${mkSignals.join(", ")}` : ""}.` : "No recent marketing activity found.");

  // 3. Launch activity
  const listing = ev.find((e) => e.kind === "listing" && days(e.published_at, now) < 120);
  const launchEv = ev.filter((e) => e.kind === "launch" && days(e.published_at ?? e.observed_at, now) < 120);
  const kw = s.launch_keywords ?? [];
  const launchVal = (listing ? 0.4 : 0) + Math.min(0.4, launchEv.length * 0.2) + Math.min(0.4, kw.length * 0.1);
  add("launch_activity", launchVal, [
    listing && `Newly listed (${listing.title})`, launchEv.length && `${launchEv.length} launch announcement(s)`, kw.length && `Website mentions: ${kw.slice(0, 5).join(", ")}`,
  ].filter(Boolean).join("; ") || "No launch signals found.");

  // 4. Content gaps
  const highGaps = (input.ai?.gaps ?? []).filter((g) => g.confidence === "high").length;
  if (!s.reachable && s.reachable !== undefined) add("content_gap", 0.3, "Website could not be analysed, so content gaps are uncertain.");
  else if (!s.website) add("content_gap", 0.3, "No website analysed yet; content gaps unknown.");
  else {
    const noVideo = !s.has_youtube && !(s.embedded_videos ?? 0);
    add("content_gap", (noVideo ? 0.7 : 0.25) + Math.min(0.3, highGaps * 0.15),
      `${noVideo ? "No YouTube channel or embedded videos found on the website." : "Has some video presence."}${highGaps ? ` ${highGaps} high-confidence gap(s) identified in research.` : ""}`);
  }

  // 5. Hiring
  const hiringEv = ev.filter((e) => e.kind === "hiring" && days(e.published_at ?? e.observed_at, now) < 60);
  const roleMatch = hiringEv.some((e) => /(content|video|marketing|community|social|creator|writer|growth)/i.test(e.title));
  add("hiring", roleMatch ? 1 : hiringEv.length ? 0.6 : s.careers_page || (s.hiring_keywords ?? []).length ? 0.4 : 0,
    roleMatch ? `Hiring for a relevant role: ${hiringEv.find((e) => /(content|video|marketing|community|social|creator|writer|growth)/i.test(e.title))!.title}.`
      : hiringEv.length ? `Recent hiring activity: ${hiringEv[0].title}.` : s.careers_page ? "Has a careers page." : "No hiring signals found.");

  // 6. Contact availability
  const hasEmail = input.contacts.some((c) => c.email && c.is_business_contact) || (s.emails?.length ?? 0) > 0;
  const hasTg = input.contacts.some((c) => c.telegram_chat_id);
  const hasX = input.contacts.some((c) => c.x_handle) || !!s.x_handle;
  add("contact_availability", hasEmail || hasTg ? 1 : s.contact_page ? 0.6 : hasX ? 0.4 : 0,
    hasEmail ? "Public business email found." : hasTg ? "Telegram conversation available." : s.contact_page ? "Contact page found (no email)." : hasX ? "Only an X account is available (manual DM)." : "No public business contact found.");

  // 7. Commercial potential
  const funding = ev.filter((e) => e.kind === "funding" && days(e.published_at, now) < 365);
  const amount = Math.max(0, ...funding.map((f) => Number((f.title.match(/\$([\d.]+)M/) ?? [])[1] ?? 0)));
  add("commercial", funding.length ? Math.min(1, 0.6 + amount / 25) : listing ? 0.4 : 0.15,
    funding.length ? `Raised funding in the last 12 months (${funding[0].title}).` : listing ? "Listed protocol with on-chain activity." : "No funding or traction evidence found.");

  const totalWeight = factors.reduce((n, f) => n + f.weight, 0) || 1;
  for (const f of factors) f.points = Math.round((f.value * f.weight * 100) / totalWeight);
  const score = Math.max(0, Math.min(100, factors.reduce((n, f) => n + f.points, 0)));
  const t = settings.priority_thresholds ?? { high: 75, medium: 55, low: 35 };
  const priority = score >= t.high ? "high" : score >= t.medium ? "medium" : score >= t.low ? "low" : "not_qualified";
  return { score, priority, factors };
}
