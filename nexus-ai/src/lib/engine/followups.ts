import { z } from "zod";
import type { Tx } from "../db";
import { aiJson, getAiConfig } from "../ai";
import { logActivity } from "../activity";
import { loadProfile, loadSettings } from "../data";
import { isOptedOut } from "./outbox";
import { latestReport } from "./score";
import { profileBrief, qualityCheck, WRITING_SYSTEM, type Channel } from "./pitch";

type Candidate = {
  project_id: string; name: string; status: string; contact_id: string | null; channel: string; to_address: string | null;
  conversation_id: string | null; subject: string; last_body: string; last_sent: Date; followups_sent: number;
};

/** Prospects who were contacted, have not replied, and are due a follow-up under the user's rules. */
export async function dueFollowups(tx: Tx, userId: string): Promise<Candidate[]> {
  const s = await loadSettings(tx, userId);
  return tx<Candidate[]>`
    with last_out as (
      select distinct on (m.project_id) m.project_id, m.contact_id, m.channel, m.to_address, m.conversation_id, m.subject, m.body as last_body, m.sent_at as last_sent
      from messages m where m.direction = 'out' and m.status in ('sent','manual_sent') and m.project_id is not null and m.kind in ('pitch','followup')
      order by m.project_id, m.sent_at desc
    )
    select p.id as project_id, p.name, p.status, lo.contact_id, lo.channel, lo.to_address, lo.conversation_id, lo.subject, lo.last_body, lo.last_sent,
      (select count(*)::int from messages f where f.project_id = p.id and f.kind = 'followup' and f.status in ('sent','manual_sent')) as followups_sent
    from projects p join last_out lo on lo.project_id = p.id
    where p.status = 'contacted'
      and lo.last_sent < now() - make_interval(days => ${s.followup_interval_days})
      and (p.next_followup_at is null or p.next_followup_at <= now())
      and not exists (select 1 from messages i where i.project_id = p.id and i.direction = 'in' and i.received_at > lo.last_sent)
      and not exists (select 1 from messages q where q.project_id = p.id and q.kind = 'followup' and q.status in ('draft','awaiting_approval','approved','sending'))
      and (select count(*) from messages f where f.project_id = p.id and f.kind = 'followup' and f.status in ('sent','manual_sent')) < ${s.max_followups}
    order by lo.last_sent asc limit 30`;
}

const FollowupSchema = z.object({ subject: z.string(), body: z.string() });

export async function prepareFollowups(tx: Tx, userId: string) {
  const settings = await loadSettings(tx, userId);
  if (!(await getAiConfig(tx, userId))) return { prepared: 0, note: "AI provider not connected" };
  const due = await dueFollowups(tx, userId);
  const profile = await loadProfile(tx, userId);
  const portfolio = await tx<{ title: string; url: string; description: string }[]>`select title, url, description from portfolio_items where approved_for_sharing order by created_at desc limit 5`;
  let prepared = 0;
  for (const d of due) {
    if (await isOptedOut(tx, d.channel, d.to_address, d.contact_id)) continue;
    const n = d.followups_sent + 1;
    const report = await latestReport(tx, d.project_id);
    const out = await aiJson(tx, userId, {
      purpose: "followup", effort: "low", system: WRITING_SYSTEM,
      prompt: `FREELANCER PROFILE\n${profileBrief(profile, portfolio)}\n\nPROJECT: ${d.name}\nRESEARCH SUMMARY: ${report?.report.summary ?? "n/a"}\n\nMY PREVIOUS MESSAGE (sent ${new Date(d.last_sent).toISOString().slice(0, 10)}, no reply yet):\n${d.last_body}\n\nWrite follow-up number ${n} of at most ${settings.max_followups}. Keep it to 2-4 short sentences, add one small new piece of value or context (from the research only), no guilt-tripping, no "just checking in" or "bumping this". ${n >= settings.max_followups ? "This is the last follow-up: say politely you won't follow up again." : ""} For email, keep the subject as "Re: <previous subject>".`,
      schema: FollowupSchema,
    });
    const auto = settings.outreach_mode === "automation";
    const status = settings.outreach_mode === "manual" ? "draft" : auto ? "approved" : "awaiting_approval";
    const issues = qualityCheck(out.body, [profile.website, profile.booking_url, ...portfolio.map((p) => p.url)], (d.channel as Channel) ?? "email");
    // In automation mode a follow-up with quality issues still waits for approval.
    const finalStatus = auto && issues.length ? "awaiting_approval" : status;
    const [m] = await tx<{ id: string }[]>`insert into messages (user_id, project_id, contact_id, conversation_id, channel, direction, kind, status, followup_number, subject, body, to_address, ai_generated, auto_sent, review_notes, approved_at)
      values (${userId}, ${d.project_id}, ${d.contact_id}, ${d.conversation_id}, ${d.channel}, 'out', 'followup', ${finalStatus}, ${n},
        ${d.channel === "email" ? (d.subject.toLowerCase().startsWith("re:") ? d.subject : `Re: ${d.subject}`) : ""}, ${out.body}, ${d.to_address}, true,
        ${finalStatus === "approved"}, ${issues.join("\n")}, ${finalStatus === "approved" ? new Date() : null}) returning id`;
    await tx`update projects set next_followup_at = null where id = ${d.project_id}`;
    await logActivity(tx, userId, "ai", "followup_prepared", { entityType: "message", entityId: m.id, details: { project: d.name, number: n, status: finalStatus } });
    prepared++;
  }
  return { prepared, due: due.length };
}
