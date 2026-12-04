import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Badge, Card, Empty, Notice, PageHeader, type Tone } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { MessageEditor, type EditorMessage } from "@/components/message-editor";
import { conversationAction, runNow } from "@/app/actions/messages";
import { CATEGORIES, CATEGORY_LABELS } from "@/lib/engine/inbox";
import { fmtDate } from "@/lib/time";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Inbox" };

const CAT_TONE: Record<string, Tone> = { interested: "green", more_info: "blue", pricing: "violet", portfolio: "violet", meeting: "green", not_interested: "gray", out_of_office: "gray", unsubscribe: "red", other: "gray" };

export default async function InboxPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const cat = one(sp.cat);
  const selected = one(sp.c);
  const d = await withUser(user.id, async (tx) => {
    const convs = await tx<{ id: string; channel: string; subject: string; last_message_at: Date; last_classification: string | null; unread: boolean; project_id: string | null; name: string | null; contact: string | null; preview: string | null }[]>`
      select c.id, c.channel, c.subject, c.last_message_at, c.last_classification, c.unread, c.project_id, p.name,
        coalesce(nullif(ct.name, ''), ct.email, ct.telegram_username, ct.whatsapp_number) as contact,
        (select body from messages m where m.conversation_id = c.id order by coalesce(m.received_at, m.sent_at, m.created_at) desc limit 1) as preview
      from conversations c left join projects p on p.id = c.project_id left join contacts ct on ct.id = c.contact_id
      where exists (select 1 from messages m where m.conversation_id = c.id and m.direction = 'in') and (${cat} = '' or c.last_classification = ${cat})
      order by c.last_message_at desc limit 100`;
    const activeId = selected || convs[0]?.id;
    const thread = activeId ? await tx<(EditorMessage & { direction: string; received_at: Date | null; classification: string | null; classification_reason: string | null })[]>`
      select m.id, m.channel, m.kind, m.status, m.subject, m.body, m.to_address, m.review_notes, m.error, m.template_name, m.created_at, m.sent_at, m.project_id, m.followup_number, m.auto_sent,
        m.direction, m.received_at, m.classification, m.classification_reason, p.name as project_name
      from messages m left join projects p on p.id = m.project_id where m.conversation_id = ${activeId} and m.status <> 'rejected' order by coalesce(m.received_at, m.sent_at, m.created_at) asc` : [];
    if (activeId) await tx`update conversations set unread = false where id = ${activeId}`;
    const [s] = await tx<{ outreach_mode: string }[]>`select outreach_mode from settings`;
    const gmail = await tx`select 1 from integrations where provider = 'gmail' and status = 'connected'`;
    const connected = await tx<{ provider: string; last_checked_at: Date | null; last_error: string | null }[]>`select provider, last_checked_at, last_error from integrations where provider in ('gmail','telegram','whatsapp') and status = 'connected'`;
    return { convs, activeId, thread, mode: s.outreach_mode, gmail: gmail.length > 0, connected };
  });
  const active = d.convs.find((c) => c.id === d.activeId);
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Inbox" description="Replies from your connected channels, classified automatically. Suggested replies wait for your approval. Opt-outs and declines stop all further contact immediately."
        actions={<form action={runNow}><input type="hidden" name="type" value="sync_inbox" /><SubmitButton className="btn-secondary" pendingText="Starting…">Check inboxes now</SubmitButton></form>} />
      <p className="mb-4 text-xs text-slate-500">Connected: {d.connected.length ? d.connected.map((c) => `${c.provider}${c.last_checked_at ? ` (checked ${fmtDate(c.last_checked_at)})` : ""}`).join(" · ") : <>none. <Link href="/integrations" className="text-brand-700 underline">Connect Gmail, Telegram or WhatsApp</Link></>}</p>
      <div className="mb-4 flex flex-wrap gap-1.5 text-xs">
        <Link href="/inbox" className={`rounded-full px-2.5 py-1 ${!cat ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>All</Link>
        {CATEGORIES.map((c) => <Link key={c} href={`/inbox?cat=${c}`} className={`rounded-full px-2.5 py-1 ${cat === c ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{CATEGORY_LABELS[c]}</Link>)}
      </div>
      {!d.convs.length ? <Empty title="No replies yet">Replies to your outreach will appear here once a channel is connected.</Empty> : (
        <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
          <Card padded={false}>
            <ul className="max-h-[70vh] divide-y divide-slate-100 overflow-y-auto">
              {d.convs.map((c) => (
                <li key={c.id}>
                  <Link href={`/inbox?c=${c.id}${cat ? `&cat=${cat}` : ""}`} className={`block px-4 py-3 text-sm hover:bg-slate-50 ${c.id === d.activeId ? "bg-brand-50" : ""}`}>
                    <div className="flex items-center gap-2">
                      {c.unread && <span className="h-2 w-2 rounded-full bg-brand-500" />}
                      <span className="truncate font-medium text-slate-800">{c.name ?? c.contact ?? "Unknown"}</span>
                      <span className="ml-auto shrink-0 text-xs text-slate-400">{fmtDate(c.last_message_at, false)}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2"><span className="text-xs text-slate-500">{c.channel}</span>{c.last_classification && <Badge tone={CAT_TONE[c.last_classification]}>{CATEGORY_LABELS[c.last_classification]}</Badge>}</div>
                    <p className="mt-1 line-clamp-2 text-xs text-slate-500">{c.preview}</p>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          {active && (
            <div className="space-y-3">
              <Card title={<>{active.name ? <Link href={`/projects/${active.project_id}`} className="hover:text-brand-700">{active.name}</Link> : active.contact} <span className="font-normal text-slate-500">· {active.channel}{active.subject ? ` · ${active.subject}` : ""}</span></>}
                actions={<form action={conversationAction} className="flex gap-1"><input type="hidden" name="conversationId" value={active.id} /><input type="hidden" name="op" value="reclassify" />
                  <select name="category" defaultValue={active.last_classification ?? "other"} className="input py-1 text-xs">{CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}</select>
                  <SubmitButton className="btn-secondary btn-sm">Re-classify</SubmitButton></form>}>
                <ol className="space-y-3">
                  {d.thread.filter((m) => !["draft", "awaiting_approval", "approved", "failed"].includes(m.status)).map((m) => (
                    <li key={m.id} className={`rounded-lg p-3 text-sm ${m.direction === "in" ? "mr-8 bg-sky-50" : "ml-8 bg-slate-50"}`}>
                      <div className="mb-1 flex flex-wrap gap-2 text-xs text-slate-500">
                        <span className="font-medium text-slate-700">{m.direction === "in" ? "Them" : "You"}</span>
                        {m.classification && <Badge tone={CAT_TONE[m.classification]}>{CATEGORY_LABELS[m.classification]}</Badge>}
                        <span className="ml-auto">{fmtDate(m.received_at ?? m.sent_at ?? m.created_at)}</span>
                      </div>
                      <p className="prose-msg">{m.body}</p>
                      {m.classification_reason && m.direction === "in" && <p className="mt-1 text-xs italic text-slate-500">Why: {m.classification_reason}</p>}
                    </li>
                  ))}
                </ol>
              </Card>
              {d.thread.filter((m) => m.direction === "out" && ["draft", "awaiting_approval", "approved", "failed", "sending"].includes(m.status)).map((m) => <MessageEditor key={m.id} m={m} mode={d.mode} gmailConnected={d.gmail} />)}
              <Card title="Write your own reply">
                <form action={conversationAction} className="space-y-2">
                  <input type="hidden" name="conversationId" value={active.id} /><input type="hidden" name="op" value="compose" />
                  <textarea name="body" rows={4} className="input" placeholder="Type a reply. It is saved for review, then you approve and send it." required />
                  <SubmitButton className="btn-secondary">Save reply for sending</SubmitButton>
                </form>
              </Card>
            </div>
          )}
        </div>
      )}
    </>
  );
}
