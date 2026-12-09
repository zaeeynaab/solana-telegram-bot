import { describe, expect, it } from "vitest";
import { computeScore, DEFAULT_WEIGHTS } from "@/lib/engine/scoring";
import { keywordClassify } from "@/lib/engine/inbox";
import { rulePlan } from "@/lib/engine/command";
import { qualityCheck } from "@/lib/engine/pitch";
import { parseRobots } from "@/lib/sources/http";
import { parseJobFeed, relevantJobs } from "@/lib/sources/jobs";
import { filterNewProtocols, filterRaises } from "@/lib/sources/defillama";
import { buildDiscoveryQueries } from "@/lib/sources/search";
import { validateReport } from "@/lib/engine/research";
import { cleanXHandle, dedupeKey, domainOf } from "@/lib/sources/normalize";
import { buildMime } from "@/lib/channels/gmail";
import { encryptJson, decryptJson } from "@/lib/crypto";
import { inSendWindow } from "@/lib/time";
import { isValidCron, nextRun } from "@/lib/cron";
import { isTransientError } from "@/lib/tasks";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const day = 86400_000;
const profile = { interests: ["Solana ecosystem projects", "DeFi protocols", "Real World Assets (RWA)"], services: [{ name: "Video editing", description: "" }, { name: "Content strategy", description: "" }] };
const thresholds = { scoring_weights: {}, priority_thresholds: { high: 75, medium: 55, low: 35 } };

describe("scoring", () => {
  it("gives a strong, explained score to a well-matched active project", () => {
    const r = computeScore({
      project: { name: "Acme", chains: ["Solana"], category: "Dexs", description: "A DeFi exchange on Solana" },
      evidence: [
        { kind: "listing", title: "Listed on DefiLlama", summary: "", published_at: new Date(NOW - 10 * day), observed_at: new Date(NOW) },
        { kind: "funding", title: "Seed round of $5M", summary: "", published_at: new Date(NOW - 30 * day), observed_at: new Date(NOW) },
        { kind: "hiring", title: "Video Content Creator at Acme", summary: "", published_at: new Date(NOW - 5 * day), observed_at: new Date(NOW) },
        { kind: "announcement", title: "Mainnet launch", summary: "", published_at: new Date(NOW - 3 * day), observed_at: new Date(NOW) },
      ],
      signals: { website: "https://acme.xyz", reachable: true, has_youtube: false, embedded_videos: 0, emails: ["hello@acme.xyz"], socials: { x: "acme" }, blog_page: "https://acme.xyz/blog", launch_keywords: ["mainnet"] } as never,
      ai: null, contacts: [], profile, now: NOW,
    }, thresholds);
    expect(r.factors).toHaveLength(Object.keys(DEFAULT_WEIGHTS).length);
    for (const f of r.factors) expect(f.reason.length).toBeGreaterThan(5);
    expect(r.score).toBeGreaterThanOrEqual(75);
    expect(r.priority).toBe("high");
  });

  it("marks a project with no evidence as not qualified", () => {
    const r = computeScore({ project: { name: "X", chains: [], category: null, description: "" }, evidence: [], signals: null, ai: null, contacts: [], profile, now: NOW }, thresholds);
    expect(r.priority).toBe("not_qualified");
    expect(r.factors.find((f) => f.key === "contact_availability")!.reason).toMatch(/No public business contact/);
  });

  it("needs every word of a multi-word interest (no match on 'assets' alone)", () => {
    const r = computeScore({ project: { name: "Luck Games", chains: ["BSC"], category: "Gaming", description: "Play games and win digital assets. Real rewards, world-class fun" }, evidence: [], signals: null, ai: null, contacts: [], profile: { ...profile, interests: ["Real World Assets", "Solana", "Prediction markets"] }, now: NOW }, thresholds);
    expect(r.factors[0].reason).not.toMatch(/Real World Assets|Solana|Prediction/);
    const rwa = computeScore({ project: { name: "Ondo", chains: ["Ethereum"], category: "RWA", description: "Tokenized treasuries" }, evidence: [], signals: null, ai: null, contacts: [], profile: { ...profile, interests: ["Real World Assets"] }, now: NOW }, thresholds);
    expect(rwa.factors[0].reason).toMatch(/Real World Assets/);
  });
  it("respects custom weights (a zero weight contributes nothing)", () => {
    const r = computeScore({ project: { name: "X", chains: ["Solana"], category: null, description: "" }, evidence: [], signals: null, ai: null, contacts: [], profile, now: NOW },
      { scoring_weights: { relevance: 0 }, priority_thresholds: thresholds.priority_thresholds });
    expect(r.factors.find((f) => f.key === "relevance")!.points).toBe(0);
  });
});

describe("reply classification safety net", () => {
  it.each([
    ["STOP", "unsubscribe"], ["Please remove me from your list", "unsubscribe"], ["Don't contact me again", "unsubscribe"],
    ["I'm out of the office until Monday", "out_of_office"], ["Thanks, but we're not interested", "not_interested"],
    ["What are your rates?", "pricing"], ["Can you share your portfolio?", "portfolio"], ["Let's hop on a call next week", "meeting"],
    ["Sounds great, tell me more", null],
  ])("%s → %s", (text, expected) => expect(keywordClassify(text)).toBe(expected));
});

describe("rule-based command planner", () => {
  it("parses a discovery instruction", () => {
    const p = rulePlan("Find 20 new Solana projects that launched recently and prepare pitches");
    expect(p.intent).toBe("discover");
    expect(p.params.count).toBe(20);
    expect(p.params.chains).toEqual(["Solana"]);
    expect(p.params.generate_pitches).toBe(true);
  });
  it("parses named research", () => {
    const p = rulePlan("Research Jupiter, Drift and Kamino");
    expect(p.intent).toBe("research");
    expect(p.params.project_names).toEqual(["Jupiter", "Drift", "Kamino"]);
  });
  it("asks for clarification when research targets are missing", () => {
    const p = rulePlan("research");
    expect(p.needs_clarification).toBe(true);
  });
  it("recognises the no-response report and follow-ups", () => {
    expect(rulePlan("Show me everyone who hasn't replied").intent).toBe("no_response_report");
    expect(rulePlan("Who didn't respond to my emails?").intent).toBe("no_response_report");
    expect(rulePlan("Prepare follow-ups").intent).toBe("followups");
  });
  it("asks a question for unclear instructions", () => {
    const p = rulePlan("banana");
    expect(p.intent).toBe("unsupported");
    expect(p.needs_clarification).toBe(true);
  });
});

describe("pitch quality checks", () => {
  it("flags robotic phrases, unknown links, prices and placeholders", () => {
    const issues = qualityCheck("I hope this message finds you well! See https://evil.example.com. Only $500. Hi [Name]", ["https://acme.xyz"], "x");
    expect(issues.join(" ")).toMatch(/robotic/);
    expect(issues.join(" ")).toMatch(/evil\.example\.com/);
    expect(issues.join(" ")).toMatch(/prices/);
    expect(issues.join(" ")).toMatch(/placeholder/);
  });
  it("passes a clean message with allowed links", () => {
    expect(qualityCheck("Hey, saw your mainnet launch. I edit videos for Solana teams: https://acme.xyz/work. Open to a chat?", ["https://acme.xyz"], "x")).toEqual([]);
  });
  it("flags messages that are too long for the channel", () => {
    expect(qualityCheck("a ".repeat(400), [], "x").join(" ")).toMatch(/Longer than recommended/);
  });
});

describe("robots.txt", () => {
  it("collects disallow rules for * only", () => {
    const txt = "User-agent: Googlebot\nDisallow: /g\n\nUser-agent: *\nDisallow: /private\nDisallow:\nAllow: /\n";
    expect(parseRobots(txt)).toEqual(["/private"]);
  });
});

describe("job feeds", () => {
  const rss = `<?xml version="1.0"?><rss><channel>
    <item><title>Video Editor at Acme Labs</title><link>https://jobs.example/1</link><pubDate>${new Date(NOW - 3 * day).toUTCString()}</pubDate><description>&lt;p&gt;Edit videos&lt;/p&gt;</description></item>
    <item><title>Senior Rust Engineer at Foo</title><link>https://jobs.example/2</link><pubDate>${new Date(NOW - 3 * day).toUTCString()}</pubDate></item>
    <item><title>Community Manager at Old Co</title><link>https://jobs.example/3</link><pubDate>${new Date(NOW - 200 * day).toUTCString()}</pubDate></item>
  </channel></rss>`;
  it("parses RSS items and companies", () => {
    const posts = parseJobFeed(rss);
    expect(posts).toHaveLength(3);
    expect(posts[0]).toMatchObject({ company: "Acme Labs", url: "https://jobs.example/1", summary: "Edit videos" });
  });
  it("keeps only recent, relevant roles (no expired posts)", () => {
    expect(relevantJobs(parseJobFeed(rss), 45, NOW).map((p) => p.url)).toEqual(["https://jobs.example/1"]);
  });
});

describe("DefiLlama filters", () => {
  const s = NOW / 1000;
  it("returns only recent, live protocols on the requested chain", () => {
    const out = filterNewProtocols([
      { name: "New", slug: "new", chains: ["Solana"], category: "Dexs", listedAt: s - 5 * 86400, url: "https://new.xyz" },
      { name: "Old", chains: ["Solana"], listedAt: s - 100 * 86400 },
      { name: "Rug", chains: ["Solana"], listedAt: s - 2 * 86400, rugged: true },
      { name: "Eth", chains: ["Ethereum"], listedAt: s - 2 * 86400 },
    ], { days: 30, chains: ["solana"], now: NOW });
    expect(out.map((c) => c.name)).toEqual(["New"]);
    expect(out[0].evidence[0].source_url).toBe("https://defillama.com/protocol/new");
  });
  it("treats chains and categories as 'any of', and ignores broad words like DeFi", () => {
    const data = [
      { name: "SolDex", chains: ["Solana"], category: "Dexs", listedAt: s - 5 * 86400 },
      { name: "EthRwa", chains: ["Ethereum"], category: "RWA", listedAt: s - 5 * 86400 },
      { name: "EthDex", chains: ["Ethereum"], category: "Dexs", listedAt: s - 5 * 86400 },
    ];
    expect(filterNewProtocols(data, { days: 30, chains: ["Solana"], categories: ["DeFi", "RWA"], now: NOW }).map((c) => c.name).sort()).toEqual(["EthRwa", "SolDex"]);
    expect(filterNewProtocols(data, { days: 30, categories: ["DeFi"], now: NOW })).toHaveLength(3);
  });
  it("turns raises into dated funding evidence with expiry", () => {
    const out = filterRaises({ raises: [{ date: s - 10 * 86400, name: "Raiser", round: "Seed", amount: 3, chains: ["Solana"], leadInvestors: ["VC"] }, { date: s - 400 * 86400, name: "Ancient" }] }, { days: 90, now: NOW });
    expect(out).toHaveLength(1);
    expect(out[0].evidence[0].title).toBe("Seed round of $3M");
    expect(out[0].evidence[0].expires_at).toBeInstanceOf(Date);
  });
});

describe("discovery search queries", () => {
  it("builds short queries per topic and skips broad words", () => {
    const q = buildDiscoveryQueries({ chains: ["Solana"], categories: ["DeFi", "RWA"], stages: [], keywords: ["video creators", "content strategists"], services: [] });
    const text = q.map((x) => x.query).join(" | ");
    expect(text).toContain("new Solana crypto project launch");
    expect(text).toContain("new RWA crypto project launch");
    expect(text).not.toContain("new DeFi");
    expect(text).not.toContain("content strategists");
    const three = buildDiscoveryQueries({ chains: ["Solana", "Base"], categories: ["RWA"], stages: [], keywords: [], services: [] }).slice(0, 6);
    expect(three.some((x) => !x.news && /hiring/.test(x.query))).toBe(true);
  });
  it("falls back to Web3 when no topic is given", () => {
    expect(buildDiscoveryQueries({ chains: [], categories: [], stages: [], keywords: [], services: [] })[0].query).toBe("new Web3 crypto project launch");
  });
});

describe("research anti-fabrication", () => {
  it("downgrades unsourced facts and drops invented services and contacts", () => {
    const r = validateReport({
      summary: "s", stage: "growth", relevance: 140, relevance_reason: "",
      fields: [
        { key: "what_it_does", value: "A DEX", status: "verified", sources: ["https://acme.xyz/"] },
        { key: "stage", value: "Mainnet", status: "verified", sources: ["https://made-up.example"] },
      ],
      marketing_gaps: [], recommended_services: [{ service: "Video editing", reason: "" }, { service: "Smart contract audits", reason: "" }],
      contacts: [{ name: "", role: "", channel: "email", address: "hello@acme.xyz", source: "" }, { name: "", role: "", channel: "email", address: "ceo@acme.xyz", source: "" }],
    }, new Set(["https://acme.xyz"]), "Contact us at hello@acme.xyz", profile);
    expect(r.fields[0].status).toBe("verified");
    expect(r.fields[1].status).toBe("assumption");
    expect(r.recommended_services.map((s) => s.service)).toEqual(["Video editing"]);
    expect(r.contacts.map((c) => c.address)).toEqual(["hello@acme.xyz"]);
    expect(r.relevance).toBe(100);
    expect(r.validation_notes.length).toBe(3);
  });
});

describe("normalisation", () => {
  it("dedupes by domain except for generic hosts", () => {
    expect(dedupeKey("Acme", "https://www.Acme.xyz/app")).toBe("d:acme.xyz");
    expect(dedupeKey("Acme Labs", "https://x.com/acme")).toBe("n:acme-labs");
    expect(domainOf("acme.xyz")).toBe("acme.xyz");
  });
  it("cleans X handles", () => {
    expect(cleanXHandle("https://twitter.com/AcmeLabs")).toBe("AcmeLabs");
    expect(cleanXHandle("@acme_xyz")).toBe("acme_xyz");
    expect(cleanXHandle("https://x.com/intent/tweet")).toBe(null);
  });
});

describe("email building", () => {
  const decode = (raw: string) => Buffer.from(raw, "base64url").toString();
  it("builds a MIME message with unsubscribe header and threading", () => {
    const mime = decode(buildMime({ from: "me@gmail.com", fromName: "Lamza", to: "hello@acme.xyz", subject: "Quick idea", body: "Hi\nthere", inReplyTo: "<abc@mail>" }));
    expect(mime).toContain("List-Unsubscribe: <mailto:me@gmail.com?subject=unsubscribe>");
    expect(mime).toContain("In-Reply-To: <abc@mail>");
    const body = mime.split("\r\n\r\n")[1];
    expect(Buffer.from(body.replace(/\r\n/g, ""), "base64").toString()).toBe("Hi\r\nthere");
  });
  it("rejects header injection and invalid recipients", () => {
    expect(() => buildMime({ from: "me@gmail.com", to: "a@b.co\r\nBcc: x@y.z", subject: "s", body: "b" })).toThrow();
    expect(() => buildMime({ from: "me@gmail.com", to: "not-an-email", subject: "s", body: "b" })).toThrow();
  });
});

describe("crypto, time and cron", () => {
  it("round-trips encrypted secrets and detects tampering", () => {
    process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
    const enc = encryptJson({ apiKey: "secret" });
    expect(enc).not.toContain("secret");
    expect(decryptJson(enc)).toEqual({ apiKey: "secret" });
    const tampered = enc.slice(0, -4) + (enc.slice(-4) === "AAAA" ? "BBBB" : "AAAA");
    expect(() => decryptJson(tampered)).toThrow();
  });
  it("checks the sending window in Lagos time", () => {
    const s = { send_window_start: "09:00", send_window_end: "18:00", send_days: [1, 2, 3, 4, 5] };
    expect(inSendWindow(s, new Date("2026-12-01T09:30:00Z"))).toBe(true);   // Tue 10:30 WAT
    expect(inSendWindow(s, new Date("2026-12-01T17:30:00Z"))).toBe(false);  // Tue 18:30 WAT
    expect(inSendWindow(s, new Date("2026-12-05T10:00:00Z"))).toBe(false);  // Saturday
  });
  it("computes next runs in Lagos time", () => {
    expect(isValidCron("0 7 * * *")).toBe(true);
    expect(isValidCron("nonsense")).toBe(false);
    expect(nextRun("0 7 * * *", undefined, new Date("2026-12-01T05:00:00Z")).toISOString()).toBe("2026-12-01T06:00:00.000Z");
  });
});

describe("retry decisions", () => {
  it("treats busy or rate-limited services as temporary", () => {
    expect(isTransientError('AI provider error 503: {"error":{"message":"The model is overloaded"}}')).toBe(true);
    expect(isTransientError("AI provider error 429: Resource exhausted")).toBe(true);
    expect(isTransientError("fetch failed")).toBe(true);
    expect(isTransientError("AI provider error 404: model not found")).toBe(false);
    expect(isTransientError("Project not found")).toBe(false);
  });
});
