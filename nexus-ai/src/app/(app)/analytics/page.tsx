import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Card, PageHeader, Stat } from "@/components/ui";
import { DailyBars, Funnel } from "@/components/charts";
import { CATEGORY_LABELS } from "@/lib/engine/inbox";

export const metadata = { title: "Analytics" };

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : "—");

export default async function Analytics() {
  const user = await requireUser();
  const d = await withUser(user.id, async (tx) => {
    const [c] = await tx<Record<string, number>[]>`select
      (select count(*)::int from projects) as discovered,
      (select count(distinct project_id)::int from research_reports) as researched,
      (select count(*)::int from projects where priority in ('high','medium')) as qualified,
      (select count(*)::int from messages where direction = 'out' and kind in ('pitch','proposal') and ai_generated) as pitches,
      (select count(*)::int from messages where direction = 'out' and approved_at is not null) as approved,
      (select count(*)::int from messages where direction = 'out' and status in ('sent','manual_sent')) as sent,
      (select count(distinct project_id)::int from messages where direction = 'out' and status in ('sent','manual_sent') and project_id is not null) as contacted_projects,
      (select count(*)::int from messages where direction = 'in') as replies,
      (select count(distinct project_id)::int from messages where direction = 'in' and project_id is not null and project_id in (select project_id from messages where direction = 'out' and status in ('sent','manual_sent'))) as replied_projects,
      (select count(*)::int from messages where direction = 'in' and classification in ('interested','more_info','pricing','portfolio','meeting')) as positive,
      (select count(*)::int from messages where kind = 'followup' and status in ('sent','manual_sent')) as followups,
      (select count(*)::int from projects where status = 'meeting_scheduled' or (status in ('negotiating','client_acquired') and exists (select 1 from activity_log a where a.entity_id = projects.id and a.details->>'to' = 'meeting_scheduled'))) as meetings,
      (select count(*)::int from projects where status = 'client_acquired') as clients,
      (select count(*)::int from opt_outs) as optouts`;
    const byCat = await tx<{ classification: string; n: number }[]>`select coalesce(classification,'other') as classification, count(*)::int as n from messages where direction = 'in' group by 1 order by 2 desc`;
    const byChannel = await tx<{ channel: string; sent: number; replied: number }[]>`
      select m.channel, count(*)::int as sent,
        count(*) filter (where exists (select 1 from messages i where i.direction = 'in' and i.project_id = m.project_id and i.received_at > m.sent_at))::int as replied
      from messages m where m.direction = 'out' and m.status in ('sent','manual_sent') and m.kind = 'pitch' group by 1 order by 2 desc`;
    const days = await tx<{ day: string; sent: number; replies: number }[]>`
      select to_char(d, 'YYYY-MM-DD') as day,
        (select count(*)::int from messages m where m.direction = 'out' and m.status in ('sent','manual_sent') and (m.sent_at at time zone 'Africa/Lagos')::date = d) as sent,
        (select count(*)::int from messages m where m.direction = 'in' and (m.received_at at time zone 'Africa/Lagos')::date = d) as replies
      from generate_series((now() at time zone 'Africa/Lagos')::date - 29, (now() at time zone 'Africa/Lagos')::date, interval '1 day') d order by d`;
    const [ai] = await tx<{ month: number; total: number; calls: number }[]>`select coalesce(sum(cost_usd) filter (where created_at > date_trunc('month', now())), 0)::float as month, coalesce(sum(cost_usd), 0)::float as total, count(*)::int as calls from ai_usage`;
    return { c, byCat, byChannel, days, ai };
  });
  const c = d.c;
  return (
    <>
      <PageHeader title="Analytics" description="Calculated only from what NEXUS has recorded. Nothing here is estimated or invented. Rates show “—” until there is data." />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Response rate" value={pct(c.replied_projects, c.contacted_projects)} hint={`${c.replied_projects} of ${c.contacted_projects} contacted prospects replied`} />
        <Stat label="Positive reply rate" value={pct(c.positive, c.replies)} hint={`${c.positive} of ${c.replies} replies were positive`} />
        <Stat label="Client conversion" value={pct(c.clients, c.contacted_projects)} hint={`${c.clients} client(s) from ${c.contacted_projects} contacted`} />
        <Stat label="AI cost this month" value={`$${d.ai.month.toFixed(2)}`} hint={`$${d.ai.total.toFixed(2)} total · ${d.ai.calls} AI calls (Claude prices; other providers not priced)`} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Pipeline funnel">
          <Funnel steps={[
            { label: "Projects discovered", value: c.discovered }, { label: "Projects researched", value: c.researched }, { label: "Qualified prospects", value: c.qualified },
            { label: "Pitches generated", value: c.pitches }, { label: "Messages approved", value: c.approved }, { label: "Messages sent", value: c.sent },
            { label: "Replies received", value: c.replies }, { label: "Positive replies", value: c.positive }, { label: "Follow-ups completed", value: c.followups },
            { label: "Meetings booked", value: c.meetings }, { label: "Clients acquired", value: c.clients },
          ]} />
          <p className="mt-3 text-xs text-slate-500">Opt-outs recorded: {c.optouts}</p>
        </Card>
        <Card title="Last 30 days (Lagos time)">
          <div className="space-y-4">
            <DailyBars title="Messages sent per day" data={d.days.map((x) => ({ day: x.day, value: x.sent }))} />
            <DailyBars title="Replies received per day" data={d.days.map((x) => ({ day: x.day, value: x.replies }))} color="#0e7490" />
          </div>
        </Card>
        <Card title="Replies by type">
          {d.byCat.length ? <Funnel steps={d.byCat.map((x) => ({ label: CATEGORY_LABELS[x.classification] ?? x.classification, value: x.n }))} /> : <p className="text-sm text-slate-500">No replies yet.</p>}
        </Card>
        <Card title="First-contact performance by channel" padded={false}>
          <table className="table"><thead><tr><th>Channel</th><th>Pitches sent</th><th>Got a reply</th><th>Reply rate</th></tr></thead>
            <tbody>{d.byChannel.map((x) => <tr key={x.channel}><td>{x.channel}</td><td>{x.sent}</td><td>{x.replied}</td><td>{pct(x.replied, x.sent)}</td></tr>)}
              {!d.byChannel.length && <tr><td colSpan={4} className="py-6 text-center text-slate-500">No pitches sent yet.</td></tr>}</tbody></table>
        </Card>
      </div>
    </>
  );
}
