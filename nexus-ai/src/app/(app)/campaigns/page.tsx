import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Badge, Card, Notice, PageHeader, Stat, MSG_STATUS_LABELS, MSG_STATUS_TONE } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { runNow } from "@/app/actions/messages";
import { fmtDate, inSendWindow } from "@/lib/time";
import type { Settings } from "@/lib/data";
import type { SP } from "@/lib/page";

export const metadata = { title: "Outreach Campaigns" };

export default async function Campaigns({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const d = await withUser(user.id, async (tx) => {
    const [settings] = await tx<Settings[]>`select * from settings`;
    const [today] = await tx<{ sent: number }[]>`select count(*)::int as sent from messages where direction = 'out' and status = 'sent' and sent_at > date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos'`;
    const campaigns = await tx<{ id: string; name: string; channel: string; created_at: Date; total: number; awaiting: number; sent: number; replies: number }[]>`
      select c.id, c.name, c.channel, c.created_at,
        (select count(*)::int from messages m where m.campaign_id = c.id and m.status <> 'rejected') as total,
        (select count(*)::int from messages m where m.campaign_id = c.id and m.status = 'awaiting_approval') as awaiting,
        (select count(*)::int from messages m where m.campaign_id = c.id and m.status in ('sent','manual_sent')) as sent,
        (select count(distinct i.project_id)::int from messages i where i.direction = 'in' and i.project_id in (select project_id from messages m where m.campaign_id = c.id and m.status in ('sent','manual_sent'))) as replies
      from campaigns c order by c.created_at desc limit 30`;
    const outbox = await tx<{ id: string; status: string; channel: string; kind: string; to_address: string | null; subject: string; error: string | null; project_id: string | null; name: string | null; updated_at: Date }[]>`
      select m.id, m.status, m.channel, m.kind, m.to_address, m.subject, m.error, m.project_id, p.name, m.updated_at from messages m left join projects p on p.id = m.project_id
      where m.direction = 'out' and m.status in ('approved','sending','failed','sent','manual_sent') order by m.updated_at desc limit 50`;
    return { settings, today: today.sent, campaigns, outbox };
  });
  const s = d.settings;
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Outreach Campaigns" description="Every instruction that produces pitches becomes a campaign. The outbox shows what is queued, sent or failed, and every send passes the safety checks first."
        actions={<form action={runNow}><input type="hidden" name="type" value="send_approved" /><SubmitButton className="btn-secondary" pendingText="Starting…">Send approved messages now</SubmitButton></form>} />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Operating mode" value={<span className="text-lg">{{ manual: "Manual", approval: "Approval", automation: "Controlled automation" }[s.outreach_mode]}</span>} href="/settings" />
        <Stat label="Sent today (Lagos time)" value={`${d.today} / ${s.daily_send_limit}`} hint="Daily limit" />
        <Stat label="Sending window" value={<span className="text-lg">{s.send_window_start}–{s.send_window_end}</span>} hint={inSendWindow(s) ? "Open now" : "Closed now (scheduled sends wait)"} />
        <Stat label="Emergency stop" value={<span className={`text-lg ${s.emergency_stop ? "text-rose-600" : "text-emerald-600"}`}>{s.emergency_stop ? "ON" : "Off"}</span>} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2 [&>*]:min-w-0">
        <Card title="Campaigns" padded={false}>
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>Campaign</th><th>Messages</th><th>Awaiting</th><th>Sent</th><th>Replied</th></tr></thead>
              <tbody>
                {d.campaigns.map((c) => (
                  <tr key={c.id}><td><div className="font-medium text-slate-800">{c.name}</div><div className="text-xs text-slate-500">{fmtDate(c.created_at, false)}</div></td><td>{c.total}</td>
                    <td>{c.awaiting ? <Link href="/pitches" className="text-brand-700 underline">{c.awaiting}</Link> : 0}</td><td>{c.sent}</td><td>{c.replies}</td></tr>
                ))}
                {!d.campaigns.length && <tr><td colSpan={5} className="py-6 text-center text-slate-500">No campaigns yet. Run an instruction in the Command Center.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="Outbox" padded={false}>
          <ul className="divide-y divide-slate-100">
            {d.outbox.map((m) => (
              <li key={m.id} className="px-4 py-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  {m.project_id ? <Link href={`/projects/${m.project_id}`} className="font-medium text-slate-800 hover:text-brand-700">{m.name}</Link> : <span className="font-medium">Reply</span>}
                  <span className="text-xs text-slate-500">{m.channel} {m.kind}</span>
                  <Badge tone={MSG_STATUS_TONE[m.status]}>{MSG_STATUS_LABELS[m.status]}</Badge>
                  <span className="ml-auto text-xs text-slate-500">{fmtDate(m.updated_at)}</span>
                </div>
                <div className="truncate text-xs text-slate-500">{m.to_address} {m.subject && `· ${m.subject}`}</div>
                {m.error && <div className="text-xs text-rose-600">{m.error}</div>}
                {["failed", "sending", "approved"].includes(m.status) && <Link href={m.project_id ? `/projects/${m.project_id}` : "/pitches"} className="text-xs text-brand-700 underline">Review</Link>}
              </li>
            ))}
            {!d.outbox.length && <li className="px-4 py-6 text-center text-sm text-slate-500">Nothing sent yet.</li>}
          </ul>
        </Card>
      </div>
    </>
  );
}
