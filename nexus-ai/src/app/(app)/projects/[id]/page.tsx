import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Badge, Card, ExternalLink, Field, Notice, PageHeader, PriorityBadge, StatusBadge, STATUS_LABELS, MSG_STATUS_LABELS } from "@/components/ui";
import { AutoRefresh, SubmitButton } from "@/components/client";
import { MessageEditor, type EditorMessage } from "@/components/message-editor";
import { archiveProject, contactOptOut, createTelegramInvite, deleteContact, deleteProject, runProjectTask, saveContact, updateProject } from "@/app/actions/projects";
import { requestPitch } from "@/app/actions/messages";
import { FIELD_LABELS, type ResearchReport } from "@/lib/engine/research";
import type { ScoreFactor } from "@/lib/data";
import { inviteLink } from "@/lib/channels/telegram";
import { fmtDate } from "@/lib/time";
import type { SP } from "@/lib/page";

export const metadata = { title: "Project" };

const STATUS_FIELD_TONE = { verified: "green", assumption: "amber", unknown: "gray" } as const;

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await withUser(user.id, async (tx) => {
    const [p] = await tx<{ id: string; name: string; website: string | null; x_handle: string | null; chains: string[]; category: string | null; stage: string | null; description: string; status: string; score: number | null; priority: string | null; score_breakdown: ScoreFactor[]; scored_at: Date | null; notes: string; discovered_via: string; last_contacted_at: Date | null; next_followup_at: Date | null; archived: boolean; created_at: Date }[]>`select * from projects where id = ${id}`;
    if (!p) return null;
    const [report] = await tx<{ report: ResearchReport; sources: { url: string; title: string; ok: boolean; note?: string }[]; signals: Record<string, unknown>; created_at: Date; ai_model: string | null }[]>`select report, sources, signals, created_at, ai_model from research_reports where project_id = ${id} order by created_at desc limit 1`;
    const evidence = await tx<{ id: string; kind: string; title: string; summary: string; source_url: string | null; source_name: string; published_at: Date | null; expires_at: Date | null }[]>`select * from evidence where project_id = ${id} order by coalesce(published_at, observed_at) desc`;
    const contacts = await tx<{ id: string; name: string; role: string; email: string | null; x_handle: string | null; telegram_username: string | null; telegram_chat_id: string | null; whatsapp_number: string | null; whatsapp_opt_in: boolean; link_code: string | null; source_url: string | null; opted_out: boolean; notes: string }[]>`select id, name, role, email, x_handle, telegram_username, telegram_chat_id::text, whatsapp_number, whatsapp_opt_in, link_code, source_url, opted_out, notes from contacts where project_id = ${id} order by created_at`;
    const messages = await tx<(EditorMessage & { direction: string; received_at: Date | null; classification: string | null })[]>`select id, channel, kind, status, subject, body, to_address, review_notes, error, template_name, created_at, sent_at, project_id, followup_number, auto_sent, direction, received_at, classification from messages where project_id = ${id} order by coalesce(received_at, sent_at, created_at) desc`;
    const [running] = await tx<{ n: number }[]>`select count(*)::int as n from tasks where status in ('queued','running') and params->>'projectId' = ${id}`;
    const [s] = await tx<{ outreach_mode: string }[]>`select outreach_mode from settings`;
    const tg = await tx<{ config: { botUsername?: string } }[]>`select config from integrations where provider = 'telegram' and status = 'connected'`;
    const gmail = await tx`select 1 from integrations where provider = 'gmail' and status = 'connected'`;
    return { p, report, evidence, contacts, messages, running: running.n, mode: s.outreach_mode, bot: tg[0]?.config.botUsername, gmail: gmail.length > 0 };
  });
  if (!d) notFound();
  const { p, report } = d;
  const r = report?.report;
  const pending = d.messages.filter((m) => m.direction === "out" && ["draft", "awaiting_approval", "approved", "failed", "sending"].includes(m.status));
  const history = d.messages.filter((m) => !pending.includes(m));

  return (
    <>
      <Notice params={sp} />
      <PageHeader title={p.name}
        description={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={p.status} /><PriorityBadge priority={p.priority} score={p.score} />{p.archived && <Badge>Archived</Badge>}
          {p.website && <ExternalLink href={p.website} />}{p.x_handle && <ExternalLink href={`https://x.com/${p.x_handle}`}>@{p.x_handle}</ExternalLink>}</span>}
        actions={<>
          <AutoRefresh active={d.running > 0} />
          <form action={runProjectTask}><input type="hidden" name="projectId" value={p.id} /><input type="hidden" name="type" value="pipeline" /><SubmitButton className="btn-secondary" pendingText="Starting…">{report ? "Re-research" : "Research now"}</SubmitButton></form>
          {report && <form action={runProjectTask}><input type="hidden" name="projectId" value={p.id} /><input type="hidden" name="type" value="score" /><SubmitButton className="btn-secondary">Re-score</SubmitButton></form>}
        </>} />
      {d.running > 0 && <p className="mb-4 rounded-lg bg-sky-50 px-4 py-2 text-sm text-sky-800">A task for this project is running. This page refreshes automatically.</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Research report" actions={report && <span className="text-xs text-slate-500">{fmtDate(report.created_at)} · {r?.generated_by === "ai" ? `AI analysis (${report.ai_model})` : "facts only"}</span>}>
            {!r ? <p className="text-sm text-slate-500">Not researched yet. Click “Research now”.</p> : (
              <div className="space-y-4 text-sm">
                <p className="text-slate-700">{r.summary}</p>
                <div className="flex flex-wrap gap-2 text-xs"><Badge tone="green">verified = stated in a source</Badge><Badge tone="amber">assumption = inferred</Badge><Badge>unknown = not found</Badge></div>
                <dl className="divide-y divide-slate-100">
                  {r.fields.map((f) => (
                    <div key={f.key} className="grid gap-1 py-2 sm:grid-cols-[180px_1fr]">
                      <dt className="text-xs font-medium text-slate-500">{FIELD_LABELS[f.key] ?? f.key}</dt>
                      <dd>
                        <div className="flex items-start gap-2"><span className="shrink-0"><Badge tone={STATUS_FIELD_TONE[f.status]}>{f.status}</Badge></span><span className="min-w-0 text-slate-800">{f.value}</span></div>
                        {f.sources.length > 0 && <div className="mt-1 flex flex-wrap gap-x-3 text-xs">{f.sources.map((s) => <ExternalLink key={s} href={s}>{new URL(s).hostname}</ExternalLink>)}</div>}
                      </dd>
                    </div>
                  ))}
                </dl>
                {r.marketing_gaps.length > 0 && (
                  <div><h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Potential marketing gaps</h3>
                    <ul className="space-y-1.5">{r.marketing_gaps.map((g) => <li key={g.gap}><span className="font-medium">{g.gap}</span> <Badge tone={g.confidence === "high" ? "green" : g.confidence === "medium" ? "amber" : "gray"}>{g.confidence} confidence</Badge><div className="text-slate-600">{g.why}</div></li>)}</ul></div>
                )}
                {r.recommended_services.length > 0 && (
                  <div><h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Services you could offer</h3>
                    <ul className="space-y-1">{r.recommended_services.map((s) => <li key={s.service}><span className="font-medium">{s.service}:</span> <span className="text-slate-600">{s.reason}</span></li>)}</ul></div>
                )}
                {r.validation_notes?.length > 0 && <details className="text-xs text-slate-500"><summary className="cursor-pointer">Automatic accuracy checks ({r.validation_notes.length})</summary><ul className="ml-4 mt-1 list-disc">{r.validation_notes.map((n) => <li key={n}>{n}</li>)}</ul></details>}
                <details className="text-xs"><summary className="cursor-pointer text-slate-600">Sources checked ({report.sources.length})</summary>
                  <ul className="mt-1 space-y-0.5">{report.sources.map((s, i) => <li key={i} className={s.ok ? "" : "text-slate-400"}>{s.ok ? "✓" : "✗"} {/^https?:/.test(s.url) ? <ExternalLink href={s.url}>{s.title || s.url}</ExternalLink> : s.title} {s.note && `(${s.note})`}</li>)}</ul>
                </details>
              </div>
            )}
          </Card>

          <Card title="Opportunity score" actions={p.scored_at && <span className="text-xs text-slate-500">{fmtDate(p.scored_at)}</span>}>
            {p.score_breakdown.length ? (
              <div className="space-y-2.5 text-sm">
                {p.score_breakdown.map((f) => (
                  <div key={f.key}>
                    <div className="flex justify-between"><span className="font-medium text-slate-700">{f.label}</span><span className="tabular-nums text-slate-500">{f.points} pts</span></div>
                    <div className="my-1 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-brand-500" style={{ width: `${Math.round(f.value * 100)}%` }} /></div>
                    <p className="text-xs text-slate-500">{f.reason}</p>
                  </div>
                ))}
                <p className="pt-1 text-xs text-slate-500">Weights and priority thresholds can be adjusted in <Link className="text-brand-700 underline" href="/settings#scoring">Settings</Link>.</p>
              </div>
            ) : <p className="text-sm text-slate-500">Scored after research.</p>}
          </Card>

          {pending.length > 0 && <div className="space-y-3"><h2 className="text-sm font-semibold text-slate-700">Messages waiting for you</h2>{pending.map((m) => <MessageEditor key={m.id} m={{ ...m, project_name: p.name }} mode={d.mode} gmailConnected={d.gmail} />)}</div>}

          <Card title="Write a pitch">
            {!report ? <p className="text-sm text-slate-500">Research the project first: pitches are written only from research.</p> : (
              <form action={requestPitch} className="grid gap-3 sm:grid-cols-[160px_1fr_auto] sm:items-end">
                <input type="hidden" name="projectId" value={p.id} />
                <Field label="Channel"><select name="channel" className="input">{[["email", "Email"], ["x", "X DM"], ["telegram", "Telegram"], ["whatsapp", "WhatsApp"], ["proposal", "Formal proposal"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
                <Field label="Extra instructions (optional)"><input name="instructions" className="input" placeholder="e.g. focus on an explainer video for their mainnet launch" /></Field>
                <SubmitButton pendingText="Starting…">Generate</SubmitButton>
              </form>
            )}
          </Card>

          <Card title="Conversation and pitch history">
            {history.length ? (
              <ul className="space-y-3">
                {history.map((m) => (
                  <li key={m.id} className={`rounded-lg p-3 text-sm ${m.direction === "in" ? "bg-sky-50" : "bg-slate-50"}`}>
                    <div className="mb-1 flex flex-wrap gap-2 text-xs text-slate-500">
                      <span className="font-medium text-slate-700">{m.direction === "in" ? "They replied" : "You"}</span><span>{m.channel}{m.kind === "followup" ? ` · follow-up #${m.followup_number}` : ""}</span>
                      <span>{MSG_STATUS_LABELS[m.status]}</span>{m.classification && <Badge tone="blue">{m.classification.replace("_", " ")}</Badge>}<span className="ml-auto">{fmtDate(m.received_at ?? m.sent_at ?? m.created_at)}</span>
                    </div>
                    {m.subject && <p className="font-medium">{m.subject}</p>}
                    <p className="prose-msg line-clamp-6">{m.body}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-500">No messages yet.</p>}
          </Card>
        </div>

        <div className="space-y-6">
          <Card title="Evidence">
            {d.evidence.length ? (
              <ul className="space-y-3 text-sm">
                {d.evidence.map((e) => {
                  const expired = e.expires_at && new Date(e.expires_at) < new Date();
                  return (
                    <li key={e.id} className={expired ? "opacity-50" : ""}>
                      <div className="flex flex-wrap items-center gap-2"><Badge tone="violet">{e.kind}</Badge>{expired && <Badge tone="red">expired</Badge>}<span className="text-xs text-slate-500">{e.published_at ? fmtDate(e.published_at, false) : "date unknown"}</span></div>
                      <p className="mt-0.5 font-medium text-slate-800">{e.title}</p>
                      {e.summary && <p className="line-clamp-3 text-xs text-slate-600">{e.summary}</p>}
                      {e.source_url && <ExternalLink href={e.source_url}>{e.source_name || "source"}</ExternalLink>}
                    </li>
                  );
                })}
              </ul>
            ) : <p className="text-sm text-slate-500">No evidence stored.</p>}
          </Card>

          <Card title="Contacts">
            <ul className="space-y-3 text-sm">
              {d.contacts.map((c) => (
                <li key={c.id} className="rounded-lg border border-slate-100 p-2.5">
                  <div className="flex items-center justify-between"><span className="font-medium">{c.name || "Unnamed"}</span>{c.opted_out && <Badge tone="red">Opted out</Badge>}</div>
                  {c.role && <div className="text-xs text-slate-500">{c.role}</div>}
                  <div className="mt-1 space-y-0.5 text-xs">
                    {c.email && <div>✉ {c.email}</div>}{c.x_handle && <div>X: @{c.x_handle}</div>}
                    {c.telegram_chat_id ? <div>Telegram: chat linked{c.telegram_username ? ` (@${c.telegram_username})` : ""}</div> : c.telegram_username ? <div>Telegram: @{c.telegram_username} (not linked yet)</div> : null}
                    {c.whatsapp_number && <div>WhatsApp: {c.whatsapp_number} {c.whatsapp_opt_in ? "(opted in)" : "(no opt-in)"}</div>}
                    {c.source_url && <div>Found at: <ExternalLink href={c.source_url}>{new URL(c.source_url).hostname}</ExternalLink></div>}
                  </div>
                  {d.bot && !c.telegram_chat_id && (c.link_code ? <p className="mt-1 break-all text-xs">Telegram invite: <code className="rounded bg-slate-100 px-1">{inviteLink(d.bot, c.link_code)}</code></p>
                    : <form action={createTelegramInvite} className="mt-1"><input type="hidden" name="contactId" value={c.id} /><SubmitButton className="btn-ghost btn-sm">Create Telegram invite link</SubmitButton></form>)}
                  <div className="mt-2 flex gap-1">
                    <form action={contactOptOut}><input type="hidden" name="contactId" value={c.id} /><SubmitButton className="btn-ghost btn-sm">{c.opted_out ? "Remove opt-out" : "Mark opted out"}</SubmitButton></form>
                    <form action={deleteContact}><input type="hidden" name="contactId" value={c.id} /><SubmitButton className="btn-ghost btn-sm text-rose-600" confirm="Delete this contact?">Delete</SubmitButton></form>
                  </div>
                </li>
              ))}
            </ul>
            <details className="mt-3"><summary className="cursor-pointer text-sm font-medium text-brand-700">Add a contact</summary>
              <form action={saveContact} className="mt-2 space-y-2">
                <input type="hidden" name="projectId" value={p.id} />
                <input name="name" className="input" placeholder="Name" /><input name="role" className="input" placeholder="Role (e.g. Head of Marketing)" />
                <input name="email" type="email" className="input" placeholder="Business email" /><input name="x_handle" className="input" placeholder="X handle" />
                <input name="telegram_username" className="input" placeholder="Telegram username" /><input name="whatsapp_number" className="input" placeholder="WhatsApp number (+234…)" />
                <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="whatsapp_opt_in" /> This person agreed to be contacted on WhatsApp</label>
                <input name="source_url" className="input" placeholder="Where you found it (URL)" />
                <SubmitButton className="btn-secondary">Save contact</SubmitButton>
              </form>
            </details>
          </Card>

          <Card title="CRM details">
            <form action={updateProject} className="space-y-2">
              <input type="hidden" name="projectId" value={p.id} />
              <Field label="Status"><select name="status" defaultValue={p.status} className="input">{Object.entries(STATUS_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
              <Field label="Website"><input name="website" defaultValue={p.website ?? ""} className="input" /></Field>
              <Field label="X handle"><input name="x_handle" defaultValue={p.x_handle ?? ""} className="input" /></Field>
              <Field label="Category"><input name="category" defaultValue={p.category ?? ""} className="input" /></Field>
              <Field label="Chains"><input name="chains" defaultValue={p.chains.join(", ")} className="input" /></Field>
              <Field label="Notes"><textarea name="notes" defaultValue={p.notes} rows={4} className="input" /></Field>
              <div className="text-xs text-slate-500">Last contacted: {fmtDate(p.last_contacted_at)} · Next follow-up: {fmtDate(p.next_followup_at)}<br />Discovered via {p.discovered_via.replace("_", " ")} on {fmtDate(p.created_at, false)}{p.stage ? ` · Stage: ${p.stage.replace("_", " ")}` : ""}</div>
              <SubmitButton>Save</SubmitButton>
            </form>
            <div className="mt-3 flex gap-2 border-t border-slate-100 pt-3">
              <form action={archiveProject}><input type="hidden" name="projectId" value={p.id} /><SubmitButton className="btn-ghost btn-sm">{p.archived ? "Unarchive" : "Archive"}</SubmitButton></form>
              <form action={deleteProject}><input type="hidden" name="projectId" value={p.id} /><SubmitButton className="btn-ghost btn-sm text-rose-600" confirm="Delete this project and all its research, contacts and messages?">Delete</SubmitButton></form>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
