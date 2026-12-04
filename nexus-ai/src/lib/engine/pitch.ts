import { z } from "zod";
import type { Tx } from "../db";
import { aiJson } from "../ai";
import { logActivity } from "../activity";
import { activeEvidence, loadProfile, loadProject, loadSettings, setProjectStatus, type Profile } from "../data";
import { latestReport } from "./score";
import { FIELD_LABELS } from "./research";

export const CHANNELS = ["email", "x", "telegram", "whatsapp", "proposal"] as const;
export type Channel = (typeof CHANNELS)[number];

// Phrases that make messages sound robotic or salesy. Checked after generation.
export const BANNED_PHRASES = [
  "i hope this message finds you well", "i hope this email finds you well", "i hope you're doing well", "delve", "game-changer", "game changer",
  "revolutionize", "revolutionise", "synergy", "cutting-edge", "cutting edge", "in today's fast-paced", "unlock the full potential", "unleash",
  "elevate your", "seamless", "take it to the next level", "look no further", "i came across your project and was blown away", "as an ai",
  "touch base", "circle back", "world-class", "best-in-class", "tapestry", "embark", "navigate the landscape", "ever-evolving",
];

const CHANNEL_RULES: Record<Channel, { rules: string; maxChars: number }> = {
  email: { maxChars: 1600, rules: "Cold email. Subject: 3-8 words, specific to the project, no clickbait. Body: 80-160 words, short paragraphs, plain text, no markdown. End with the signature. Add a final short line telling them they can reply if it isn't relevant and you won't follow up." },
  x: { maxChars: 600, rules: "X (Twitter) DM. No subject (return empty string). Under 600 characters. Two or three short sentences, friendly, no hashtags, at most one link." },
  telegram: { maxChars: 700, rules: "Telegram message to someone who has already started a conversation with the bot. No subject. Under 700 characters." },
  whatsapp: { maxChars: 600, rules: "WhatsApp Business message to a contact who opted in. No subject. Under 600 characters." },
  proposal: { maxChars: 4500, rules: "Formal business proposal in plain text with these headings: Context, What I noticed, Proposed work, How we would work, Next steps. 300-550 words. Subject is the proposal title. No prices unless the rates policy gives explicit prices." },
};

export const PitchSchema = z.object({
  subject: z.string(),
  body: z.string(),
  research_points_used: z.array(z.string()),
  services_offered: z.array(z.string()),
});

export function qualityCheck(text: string, allowedUrls: string[], channel: Channel): string[] {
  const issues: string[] = [];
  const lower = text.toLowerCase();
  const banned = BANNED_PHRASES.filter((p) => lower.includes(p));
  if (banned.length) issues.push(`Contains phrases that sound robotic: ${banned.join(", ")}`);
  const urls = text.match(/https?:\/\/[^\s)>\]]+/g) ?? [];
  const allowed = allowedUrls.filter(Boolean).map((u) => u.replace(/\/$/, "").toLowerCase());
  const unknown = urls.filter((u) => !allowed.some((a) => u.replace(/[.,;]$/, "").replace(/\/$/, "").toLowerCase().startsWith(a)));
  if (unknown.length) issues.push(`Contains links that are not from your profile or the project: ${unknown.join(", ")}`);
  if (/\b\d+(\.\d+)?\s?(%|x\b|k\+|m\+)|\$\s?\d/i.test(text)) issues.push("Contains figures or prices: check they are accurate before approving.");
  if (text.length > CHANNEL_RULES[channel].maxChars) issues.push(`Longer than recommended for ${channel} (${text.length}/${CHANNEL_RULES[channel].maxChars} characters).`);
  if (/\[(name|your name|project|insert)[^\]]*\]/i.test(text)) issues.push("Contains an unfilled placeholder.");
  return issues;
}

export function profileBrief(p: Profile, portfolio: { title: string; url: string; description: string }[]) {
  return `NAME: ${p.display_name}
HEADLINE: ${p.headline}
BIO: ${p.bio}
SERVICES: ${p.services.map((s) => s.name + (s.description ? ` (${s.description})` : "")).join("; ")}
ACHIEVEMENTS (only these may be mentioned): ${p.achievements.length ? p.achievements.map((a) => `${a.title}${a.detail ? `: ${a.detail}` : ""}`).join("; ") : "none provided: do not mention any"}
PAST WORK / CLIENTS (only these may be mentioned): ${p.past_work.length ? p.past_work.map((w) => `${w.client}: ${w.project}${w.description ? ` (${w.description})` : ""}`).join("; ") : "none provided: do not mention any clients or results"}
PORTFOLIO LINKS (only these links may be used): ${portfolio.length ? portfolio.map((x) => `${x.title}: ${x.url || "(file, no public link)"}`).join("; ") : "none"}
BOOKING LINK: ${p.booking_url || "none"}
RATES POLICY: ${p.rates_policy || "Do not mention prices."}
TONE: ${p.tone_notes}
SIGNATURE: ${p.signature || p.display_name}`;
}

export const WRITING_SYSTEM = `You write outreach messages for a freelancer, in their voice (first person). Rules you must follow:
- Use only facts from the PROJECT RESEARCH and the FREELANCER PROFILE. Never invent clients, results, metrics, experience, qualifications, prices, or project facts.
- Only mention research that was actually done; refer to specifics that are marked verified. Do not present assumptions as facts.
- Simple English. Natural, conversational, confident, short. Professional but not stiff. No hype, no sales clichés, no flattery, no emojis unless the tone notes ask for them.
- Introduce the freelancer naturally, show genuine knowledge of the project, name one relevant opportunity, explain briefly how they can help and the business value, end with a natural low-pressure call to action.
- Never claim to be anyone else, never pretend a message is personal if it is not, never use fake urgency.`;

export async function generatePitch(tx: Tx, userId: string, opts: { projectId: string; channel: Channel; contactId?: string | null; campaignId?: string | null; instructions?: string }) {
  const project = await loadProject(tx, opts.projectId);
  if (!project) throw new Error("Project not found");
  if (["opted_out", "rejected"].includes(project.status)) throw new Error(`Not generating a pitch: the project is marked ${project.status.replace("_", " ")}.`);
  const [profile, settings, report, evidence] = await Promise.all([loadProfile(tx, userId), loadSettings(tx, userId), latestReport(tx, opts.projectId), activeEvidence(tx, opts.projectId)]);
  if (!report) throw new Error("Research this project first: pitches are only written from completed research.");
  const portfolio = await tx<{ title: string; url: string; description: string }[]>`select title, url, description from portfolio_items where approved_for_sharing order by created_at desc limit 8`;

  // Pick the recipient.
  const contacts = await tx<{ id: string; name: string; role: string; email: string | null; x_handle: string | null; telegram_chat_id: string | null; whatsapp_number: string | null; whatsapp_opt_in: boolean }[]>`
    select id, name, role, email, x_handle, telegram_chat_id::text, whatsapp_number, whatsapp_opt_in from contacts where project_id = ${opts.projectId} and not opted_out order by created_at`;
  const contact = opts.contactId ? contacts.find((c) => c.id === opts.contactId) : contacts.find((c) =>
    opts.channel === "email" ? c.email : opts.channel === "x" ? c.x_handle : opts.channel === "telegram" ? c.telegram_chat_id : opts.channel === "whatsapp" ? c.whatsapp_number && c.whatsapp_opt_in : true);
  const toAddress = opts.channel === "email" ? contact?.email : opts.channel === "x" ? (contact?.x_handle ?? project.x_handle) : opts.channel === "telegram" ? contact?.telegram_chat_id : opts.channel === "whatsapp" ? contact?.whatsapp_number : null;
  if (opts.channel !== "proposal" && !toAddress) throw new Error(`No eligible ${opts.channel} contact for ${project.name}. Add one on the Contacts page first.`);

  const r = report.report;
  const research = `Summary: ${r.summary}
${r.fields.map((f) => `- ${FIELD_LABELS[f.key] ?? f.key} [${f.status}]: ${f.value}`).join("\n")}
Marketing gaps: ${r.marketing_gaps.map((g) => `${g.gap} (${g.confidence} confidence: ${g.why})`).join("; ") || "none identified"}
Recommended services: ${r.recommended_services.map((s) => `${s.service}: ${s.reason}`).join("; ") || "not analysed"}
Recent evidence: ${evidence.slice(0, 6).map((e) => `${e.title} (${e.source_name}${e.published_at ? ", " + new Date(e.published_at).toISOString().slice(0, 10) : ""})`).join("; ")}`;

  const allowedUrls = [profile.website, profile.booking_url, ...portfolio.map((p) => p.url), project.website ?? "", project.x_handle ? `https://x.com/${project.x_handle}` : ""];
  const recipient = contact?.name ? `${contact.name}${contact.role ? ` (${contact.role})` : ""}` : "the team (name unknown: use a neutral greeting such as 'Hi' or 'Hi [Project] team', never invent a name)";
  let feedback = "";
  let out: z.infer<typeof PitchSchema> | null = null;
  let issues: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    out = await aiJson(tx, userId, {
      purpose: `pitch_${opts.channel}`,
      effort: "medium",
      system: WRITING_SYSTEM,
      prompt: `FREELANCER PROFILE\n${profileBrief(profile, portfolio)}\n\nPROJECT: ${project.name} (${project.website ?? "no website"})\nRECIPIENT: ${recipient}\n\nPROJECT RESEARCH\n${research}\n\nCHANNEL: ${CHANNEL_RULES[opts.channel].rules}\n${opts.instructions ? `EXTRA INSTRUCTIONS FROM THE FREELANCER: ${opts.instructions}\n` : ""}${feedback}\nWrite the message. In research_points_used list the specific research facts you relied on; in services_offered list the services you offered (from the profile).`,
      schema: PitchSchema,
    });
    issues = qualityCheck(`${out.subject}\n${out.body}`, allowedUrls, opts.channel);
    const fixable = issues.filter((i) => i.startsWith("Contains phrases") || i.startsWith("Contains links") || i.startsWith("Contains an unfilled") || i.startsWith("Longer"));
    if (!fixable.length) break;
    feedback = `\nYOUR PREVIOUS DRAFT HAD PROBLEMS, FIX THEM: ${fixable.join(" ")}\nPrevious draft:\n${out.body}\n`;
  }
  const status = settings.outreach_mode === "manual" ? "draft" : "awaiting_approval";
  await tx`update messages set status = 'rejected', review_notes = 'Replaced by a newer draft', updated_at = now()
    where project_id = ${opts.projectId} and channel = ${opts.channel} and kind = 'pitch' and status in ('draft','awaiting_approval')`;
  const [msg] = await tx<{ id: string }[]>`
    insert into messages (user_id, project_id, contact_id, campaign_id, channel, direction, kind, status, subject, body, to_address, ai_generated, review_notes)
    values (${userId}, ${opts.projectId}, ${contact?.id ?? null}, ${opts.campaignId ?? null}, ${opts.channel}, 'out', ${opts.channel === "proposal" ? "proposal" : "pitch"}, ${status},
      ${out!.subject.slice(0, 300)}, ${out!.body}, ${toAddress ?? null}, true, ${issues.join("\n")})
    returning id`;
  if (opts.channel !== "proposal") await setProjectStatus(tx, userId, opts.projectId, status === "draft" ? "pitch_generated" : "awaiting_approval", "ai");
  await logActivity(tx, userId, "ai", "pitch_generated", { entityType: "message", entityId: msg.id, details: { project: project.name, channel: opts.channel, issues: issues.length } });
  return { messageId: msg.id, status, issues };
}
