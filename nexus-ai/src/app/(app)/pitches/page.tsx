import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Card, Empty, Field, Notice, PageHeader } from "@/components/ui";
import { AutoRefresh, SubmitButton } from "@/components/client";
import { MessageEditor, type EditorMessage } from "@/components/message-editor";
import { requestPitch } from "@/app/actions/messages";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Pitch Generator" };

export default async function Pitches({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const tab = one(sp.tab) || "queue";
  const d = await withUser(user.id, async (tx) => {
    const statuses = tab === "queue" ? ["awaiting_approval", "draft", "failed", "sending"] : tab === "approved" ? ["approved"] : ["sent", "manual_sent"];
    const messages = await tx<EditorMessage[]>`select m.id, m.channel, m.kind, m.status, m.subject, m.body, m.to_address, m.review_notes, m.error, m.template_name, m.created_at, m.sent_at, m.project_id, m.followup_number, m.auto_sent, p.name as project_name
      from messages m left join projects p on p.id = m.project_id where m.direction = 'out' and m.kind in ('pitch','proposal') and m.status = any(${statuses})
      order by m.created_at desc limit 60`;
    const projects = await tx<{ id: string; name: string; score: number | null }[]>`select p.id, p.name, p.score from projects p where exists (select 1 from research_reports r where r.project_id = p.id) and p.status not in ('rejected','opted_out') and not p.archived order by p.score desc nulls last limit 300`;
    const [s] = await tx<{ outreach_mode: string }[]>`select outreach_mode from settings`;
    const gmail = await tx`select 1 from integrations where provider = 'gmail' and status = 'connected'`;
    const [{ running }] = await tx<{ running: number }[]>`select count(*)::int as running from tasks where type in ('pitch','pipeline') and status in ('queued','running')`;
    return { messages, projects, mode: s.outreach_mode, gmail: gmail.length > 0, running };
  });
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Pitch Generator" description="Personalised pitches written from each project's research and your real profile. Nothing is sent until you approve it. Check the highlighted notes before approving."
        actions={<AutoRefresh active={d.running > 0} />} />
      <Card title="Generate a pitch" className="mb-6">
        {d.projects.length ? (
          <form action={requestPitch} className="grid gap-3 md:grid-cols-[1fr_160px_1.4fr_auto] md:items-end">
            <Field label="Project (researched)"><select name="projectId" className="input" required>{d.projects.map((p) => <option key={p.id} value={p.id}>{p.name}{p.score != null ? ` (${p.score})` : ""}</option>)}</select></Field>
            <Field label="Channel"><select name="channel" className="input">{[["email", "Email"], ["x", "X DM"], ["telegram", "Telegram"], ["whatsapp", "WhatsApp"], ["proposal", "Formal proposal"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Extra instructions (optional)"><input name="instructions" className="input" placeholder="e.g. mention a 60-second explainer for their launch" /></Field>
            <SubmitButton pendingText="Starting…">Generate</SubmitButton>
          </form>
        ) : <p className="text-sm text-slate-500">Research a project first (<Link className="text-brand-700 underline" href="/research">Project Research</Link>).</p>}
        {d.running > 0 && <p className="mt-3 text-xs text-slate-500">{d.running} pitch/research task(s) running…</p>}
      </Card>
      <div className="mb-4 flex gap-2 text-sm">
        {[["queue", "Needs review"], ["approved", "Approved, waiting to send"], ["sent", "Sent"]].map(([v, l]) => (
          <Link key={v} href={`/pitches?tab=${v}`} className={`rounded-full px-3 py-1 ${tab === v ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l}</Link>
        ))}
      </div>
      <div className="space-y-4">
        {d.messages.map((m) => <MessageEditor key={m.id} m={m} mode={d.mode} gmailConnected={d.gmail} />)}
        {!d.messages.length && <Empty title={tab === "queue" ? "Nothing to review" : "Nothing here yet"}>{tab === "queue" ? "New pitches from the Command Center or Opportunities appear here." : null}</Empty>}
      </div>
    </>
  );
}
