import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Card, Empty, Notice, PageHeader } from "@/components/ui";
import { AutoRefresh, SubmitButton } from "@/components/client";
import { MessageEditor, type EditorMessage } from "@/components/message-editor";
import { runNow } from "@/app/actions/messages";
import { dueFollowups } from "@/lib/engine/followups";
import { fmtDate } from "@/lib/time";
import type { SP } from "@/lib/page";

export const metadata = { title: "Follow-ups" };

export default async function Followups({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const d = await withUser(user.id, async (tx) => {
    const [s] = await tx<{ outreach_mode: string; followup_interval_days: number; max_followups: number }[]>`select outreach_mode, followup_interval_days, max_followups from settings`;
    const due = await dueFollowups(tx, user.id);
    const queue = await tx<EditorMessage[]>`select m.id, m.channel, m.kind, m.status, m.subject, m.body, m.to_address, m.review_notes, m.error, m.template_name, m.created_at, m.sent_at, m.project_id, m.followup_number, m.auto_sent, p.name as project_name
      from messages m left join projects p on p.id = m.project_id where m.kind = 'followup' and m.status in ('draft','awaiting_approval','approved','failed','sending') order by m.created_at desc`;
    const upcoming = await tx<{ id: string; name: string; next_followup_at: Date; last_contacted_at: Date }[]>`select id, name, next_followup_at, last_contacted_at from projects where status = 'contacted' and next_followup_at > now() order by next_followup_at limit 30`;
    const sent = await tx<{ n: number }[]>`select count(*)::int as n from messages where kind = 'followup' and status in ('sent','manual_sent')`;
    const gmail = await tx`select 1 from integrations where provider = 'gmail' and status = 'connected'`;
    const [{ running }] = await tx<{ running: number }[]>`select count(*)::int as running from tasks where type = 'followups' and status in ('queued','running')`;
    return { s, due, queue, upcoming, sent: sent[0].n, gmail: gmail.length > 0, running };
  });
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Follow-ups" description={<>Prospects who have not replied after {d.s.followup_interval_days} days get a short, personalised follow-up, at most {d.s.max_followups} per prospect. Follow-ups stop immediately when someone replies, declines or opts out. <Link className="text-brand-700 underline" href="/settings">Change these rules</Link>.</>}
        actions={<><AutoRefresh active={d.running > 0} /><form action={runNow}><input type="hidden" name="type" value="followups" /><SubmitButton pendingText="Starting…">Prepare follow-ups now</SubmitButton></form></>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <h2 className="text-sm font-semibold text-slate-700">Follow-up queue {d.s.outreach_mode === "automation" && <span className="font-normal text-slate-500">(controlled automation: approved follow-ups send automatically in your window, with a disclosure line)</span>}</h2>
          {d.queue.map((m) => <MessageEditor key={m.id} m={m} mode={d.s.outreach_mode} gmailConnected={d.gmail} />)}
          {!d.queue.length && <Empty title="No follow-ups waiting">Prepared follow-ups appear here.</Empty>}
        </div>
        <div className="space-y-6">
          <Card title={`Due now (${d.due.length})`}>
            {d.due.length ? <ul className="space-y-1.5 text-sm">{d.due.map((x) => <li key={x.project_id}><Link href={`/projects/${x.project_id}`} className="text-brand-700 hover:underline">{x.name}</Link> <span className="text-xs text-slate-500">last contact {fmtDate(x.last_sent, false)} · {x.followups_sent} sent</span></li>)}</ul> : <p className="text-sm text-slate-500">Nobody is due a follow-up.</p>}
          </Card>
          <Card title="Coming up">
            {d.upcoming.length ? <ul className="space-y-1.5 text-sm">{d.upcoming.map((x) => <li key={x.id}><Link href={`/projects/${x.id}`} className="text-brand-700 hover:underline">{x.name}</Link> <span className="text-xs text-slate-500">{fmtDate(x.next_followup_at, false)}</span></li>)}</ul> : <p className="text-sm text-slate-500">Nothing scheduled.</p>}
          </Card>
          <Card title="Completed"><p className="text-2xl font-semibold">{d.sent}</p><p className="text-xs text-slate-500">follow-ups sent so far</p></Card>
        </div>
      </div>
    </>
  );
}
