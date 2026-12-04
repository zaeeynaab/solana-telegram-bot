import { z } from "zod";
import type { Tx } from "../db";
import { aiJson, getAiConfig } from "../ai";
import { loadProfile, loadSettings } from "../data";

export const INTENTS = ["discover", "research", "pitch", "followups", "no_response_report", "inbox_check", "list_prospects", "unsupported"] as const;

export const PlanSchema = z.object({
  intent: z.enum(INTENTS),
  needs_clarification: z.boolean(),
  clarification_question: z.string(),
  params: z.object({
    count: z.number().nullable(),
    chains: z.array(z.string()),
    categories: z.array(z.string()),
    stages: z.array(z.string()),
    keywords: z.array(z.string()),
    services: z.array(z.string()),
    location: z.string().nullable(),
    project_names: z.array(z.string()),
    channel: z.enum(["auto", "email", "x", "telegram", "whatsapp", "proposal"]),
    generate_pitches: z.boolean(),
    min_score: z.number().nullable(),
    days: z.number().nullable(),
  }),
  plan_steps: z.array(z.string()),
  reply: z.string(),
});
export type Plan = z.infer<typeof PlanSchema>;

const CHAINS = ["Solana", "Ethereum", "Base", "Arbitrum", "Optimism", "Polygon", "BSC", "Avalanche", "Sui", "Aptos", "TON", "Bitcoin", "Cosmos", "Near", "Berachain", "Monad", "Hyperliquid", "Sei", "Starknet", "zkSync", "Linea", "Scroll", "Blast", "Mantle", "Tron"];
const CATEGORY_WORDS: [RegExp, string][] = [
  [/\bdefi\b/i, "DeFi"], [/\b(rwa|real[- ]world assets?)\b/i, "RWA"], [/tokeni[sz]ation/i, "RWA"], [/restaking/i, "Restaking"],
  [/prediction market/i, "Prediction Market"], [/\b(dex|exchange)\b/i, "Dexs"], [/lending/i, "Lending"], [/\bnft/i, "NFT"],
  [/gaming|gamefi/i, "Gaming"], [/infrastructure|infra\b/i, "Infrastructure"], [/\bai\b|agents?\b/i, "AI"], [/perp/i, "Derivatives"], [/stablecoin/i, "Stablecoins"],
];

/** Rule-based planner used when no AI provider is connected (handles the common instructions). */
export function rulePlan(text: string): Plan {
  const t = text.toLowerCase();
  const count = Number((t.match(/\b(\d{1,3})\b/) ?? [])[1]) || null;
  const chains = CHAINS.filter((c) => new RegExp(`\\b${c}\\b`, "i").test(text));
  const categories = [...new Set(CATEGORY_WORDS.filter(([re]) => re.test(text)).map(([, c]) => c))].filter((c) => c !== "DeFi");
  const services = [/video/i.test(t) && "video", /(writ|ghost)/i.test(t) && "writing", /(strateg)/i.test(t) && "content strategy", /(community)/i.test(t) && "community growth"].filter(Boolean) as string[];
  const stages = [/early[- ]stage/i.test(t) && "early-stage", /(tge|launch)/i.test(t) && "pre-launch", /testnet/i.test(t) && "testnet", /mainnet/i.test(t) && "mainnet"].filter(Boolean) as string[];
  const base: Plan = {
    intent: "unsupported", needs_clarification: false, clarification_question: "",
    params: { count, chains, categories, stages, keywords: [], services, location: null, project_names: [], channel: /\bemail/i.test(t) ? "email" : /\b(x|twitter) dm/i.test(t) ? "x" : "auto", generate_pitches: /pitch|message|contact|outreach/i.test(t), min_score: null, days: null },
    plan_steps: [], reply: "",
  };
  if (/(not (yet )?respond|no respon|(haven|hasn|didn)['’]?t (yet )?(repl(y|ied)|respond(ed)?|answer(ed)?|g[eo]t back)|(have|has|did) not (yet )?(repl(y|ied)|respond(ed)?)|not replied|no repl(y|ies))/i.test(t)) return { ...base, intent: "no_response_report", reply: "Here is everyone you contacted who has not replied yet." };
  if (/follow[- ]?up/i.test(t)) return { ...base, intent: "followups", plan_steps: ["Find contacted prospects with no reply past your follow-up interval", "Prepare personalised follow-ups for your approval"], reply: "Preparing follow-ups." };
  if (/(check|sync).*(inbox|repl|email)/i.test(t)) return { ...base, intent: "inbox_check", plan_steps: ["Check connected inboxes for new replies"], reply: "Checking your inboxes." };
  if (/\b(find|discover|search|look for|get me)\b/i.test(t)) {
    return { ...base, intent: "discover", params: { ...base.params, count: Math.min(count ?? 15, 50), generate_pitches: base.params.generate_pitches || /pitch|contact/i.test(t) },
      plan_steps: ["Search configured sources for matching projects", "Research each new project", "Score each opportunity", ...(base.params.generate_pitches ? ["Write personalised pitches for qualified prospects and queue them for approval"] : [])],
      reply: "Starting discovery (rule-based planner: connect an AI provider for better understanding of instructions)." };
  }
  if (/\b(pitch|pitches|messages?)\b/i.test(t) && /(prepare|write|generate|draft|create)/i.test(t)) return { ...base, intent: "pitch", plan_steps: ["Select qualified prospects without a pitch", "Write personalised pitches for approval"], reply: "Preparing pitches for qualified prospects." };
  if (/\bresearch\b/i.test(t)) {
    const after = text.split(/\bresearch\b/i)[1] ?? "";
    const names = after.replace(/^\s*(these|the following|this)?\s*(\d+\s*)?(projects?)?\s*:?/i, "").split(/,|\band\b|\n/).map((x) => x.trim().replace(/[.]$/, "")).filter((x) => x && x.length < 60 && !/identify|their|marketing|needs?$/i.test(x));
    if (names.length) return { ...base, intent: "research", params: { ...base.params, project_names: names }, plan_steps: ["Research each named project", "Score each opportunity"], reply: `Researching ${names.join(", ")}.` };
    return { ...base, intent: "research", needs_clarification: true, clarification_question: "Which projects should I research? List their names or websites, separated by commas.", reply: "" };
  }
  if (/(show|list).*(prospect|qualified|projects)/i.test(t)) return { ...base, intent: "list_prospects", reply: "Here are your top qualified prospects." };
  return { ...base, intent: "unsupported", needs_clarification: true, clarification_question: "I'm not sure what to do with that. You can ask me to find projects, research named projects, prepare pitches or follow-ups, check inboxes, or show who hasn't replied.", reply: "" };
}

export async function planCommand(tx: Tx, userId: string, text: string): Promise<Plan & { planner: "ai" | "rules" }> {
  if (!(await getAiConfig(tx, userId))) {
    return { ...rulePlan(text), planner: "rules" };
  }
  const [profile, settings] = await Promise.all([loadProfile(tx, userId), loadSettings(tx, userId)]);
  const plan = await aiJson(tx, userId, {
    purpose: "command_plan", effort: "low",
    system: `You are the planner of NEXUS AI, a client-acquisition assistant for a Web3 freelancer. Convert the instruction into one supported intent:
- discover: find new projects (params: count, chains, categories like DeFi/RWA/Restaking/Prediction Market, stages, keywords, services needed, location, days = how recent). generate_pitches=true if they want pitches/messages/contact.
- research: research specific projects named in project_names.
- pitch: write pitches for existing qualified prospects (or project_names).
- followups: prepare follow-ups for people who have not replied.
- no_response_report: list everyone contacted who has not responded.
- inbox_check: check connected inboxes for replies.
- list_prospects: show qualified prospects.
- unsupported: anything else (explain in reply).
Rules: count must be 1-50; if they ask for more than 50, set needs_clarification and ask them to confirm 50. Ask for clarification (needs_clarification=true, with a short clear question) only when the instruction is genuinely ambiguous, e.g. "research these projects" without names. Never promise to send messages: messages are queued for the user's approval (current mode: ${settings.outreach_mode}). Mention that in reply when they ask to contact people. plan_steps are short plain-English steps. reply is one or two friendly sentences.`,
    prompt: `User's interests: ${profile.interests.join(", ")}\nUser's services: ${profile.services.map((s) => s.name).join(", ")}\n\nINSTRUCTION: ${text}`,
    schema: PlanSchema,
  });
  if (plan.params.count && plan.params.count > 50) { plan.needs_clarification = true; plan.clarification_question ||= "I can handle up to 50 projects per run. Should I go ahead with 50?"; }
  return { ...plan, planner: "ai" };
}

export async function noResponseReport(tx: Tx) {
  return tx<{ project_id: string; name: string; channel: string; to_address: string; sent_at: Date; followups: number }[]>`
    select distinct on (p.id) p.id as project_id, p.name, m.channel, m.to_address, m.sent_at,
      (select count(*)::int from messages f where f.project_id = p.id and f.kind = 'followup' and f.status in ('sent','manual_sent')) as followups
    from projects p join messages m on m.project_id = p.id and m.direction = 'out' and m.status in ('sent','manual_sent')
    where p.status = 'contacted' and not exists (select 1 from messages i where i.project_id = p.id and i.direction = 'in')
    order by p.id, m.sent_at asc`;
}

