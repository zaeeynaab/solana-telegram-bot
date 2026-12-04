import Link from "next/link";
import { Badge, MSG_STATUS_LABELS, MSG_STATUS_TONE } from "./ui";
import { CopyButton, DownloadTextButton, SubmitButton } from "./client";
import { messageAction } from "@/app/actions/messages";
import { fmtDate } from "@/lib/time";

export type EditorMessage = {
  id: string; channel: string; kind: string; status: string; subject: string; body: string; to_address: string | null; review_notes: string;
  error: string | null; template_name: string | null; created_at: Date; sent_at?: Date | null; project_id: string | null; project_name?: string | null; followup_number?: number; auto_sent?: boolean;
};

const CHANNEL_LABEL: Record<string, string> = { email: "Email", x: "X DM", telegram: "Telegram", whatsapp: "WhatsApp", proposal: "Proposal" };

export function MessageEditor({ m, mode, gmailConnected }: { m: EditorMessage; mode: string; gmailConnected: boolean }) {
  const editable = ["draft", "awaiting_approval", "approved", "failed"].includes(m.status);
  const manualChannel = m.channel === "x" || m.channel === "proposal" || mode === "manual";
  const full = `${m.subject ? `${m.subject}\n\n` : ""}${m.body}`;
  return (
    <article id={`m-${m.id}`} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {m.project_id ? <Link href={`/projects/${m.project_id}`} className="font-semibold text-slate-800 hover:text-brand-700">{m.project_name ?? "Project"}</Link> : <span className="font-semibold">{m.project_name ?? "Conversation"}</span>}
        <Badge tone="violet">{CHANNEL_LABEL[m.channel] ?? m.channel}{m.kind === "followup" ? ` follow-up #${m.followup_number}` : m.kind === "reply" ? " reply" : ""}</Badge>
        <Badge tone={MSG_STATUS_TONE[m.status]}>{MSG_STATUS_LABELS[m.status] ?? m.status}</Badge>
        {m.auto_sent && <Badge tone="blue">Automated (disclosed)</Badge>}
        <span className="ml-auto text-xs text-slate-500">{m.sent_at ? `Sent ${fmtDate(m.sent_at)}` : `Created ${fmtDate(m.created_at)}`}</span>
      </div>
      {m.review_notes && editable && (
        <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="font-semibold">Check before approving:</span>
          <ul className="ml-4 list-disc">{m.review_notes.split("\n").map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      {m.error && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{m.error}</p>}
      {m.status === "sending" && (
        <form action={messageAction} className="mb-3 rounded-lg bg-sky-50 p-3 text-sm text-sky-900">
          <p className="mb-2">The send was interrupted, so the outcome is unknown. Check your sent folder, then record what happened. It will never be re-sent automatically.</p>
          <input type="hidden" name="messageId" value={m.id} />
          <div className="flex gap-2"><SubmitButton name="op" value="manual_sent" className="btn-secondary btn-sm">It was sent</SubmitButton><SubmitButton name="op" value="sending_failed" className="btn-secondary btn-sm">It was not sent</SubmitButton></div>
        </form>
      )}
      {editable ? (
        <form action={messageAction} className="space-y-2">
          <input type="hidden" name="messageId" value={m.id} />
          <div className="grid gap-2 sm:grid-cols-2">
            {m.channel !== "proposal" && <label className="block"><span className="label">To</span><input name="to_address" defaultValue={m.to_address ?? ""} className="input" /></label>}
            {(m.channel === "email" || m.channel === "proposal") && <label className="block"><span className="label">{m.channel === "proposal" ? "Title" : "Subject"}</span><input name="subject" defaultValue={m.subject} className="input" /></label>}
            {m.channel === "whatsapp" && <label className="block"><span className="label">Approved template name (needed outside the 24-hour window)</span><input name="template_name" defaultValue={m.template_name ?? ""} className="input" placeholder="e.g. intro_message" /></label>}
          </div>
          <label className="block"><span className="label">Message</span><textarea name="body" defaultValue={m.body} rows={Math.min(22, Math.max(6, Math.ceil(m.body.length / 75)))} className="input font-[450] leading-relaxed" /></label>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {m.status !== "approved" && (manualChannel
              ? <SubmitButton name="op" value="approve">Approve</SubmitButton>
              : mode === "approval"
                ? <SubmitButton name="op" value="approve" confirm="Approve and send this message now?">Approve &amp; send</SubmitButton>
                : <><SubmitButton name="op" value="approve">Approve (send in window)</SubmitButton><SubmitButton name="op" value="approve_send" className="btn-secondary" confirm="Send this message now?">Send now</SubmitButton></>)}
            {m.status === "approved" && !manualChannel && <SubmitButton name="op" value="approve_send" confirm="Send this message now?">Send now</SubmitButton>}
            <SubmitButton name="op" value="save" className="btn-secondary">Save edits</SubmitButton>
            {(manualChannel || m.channel === "telegram" || m.channel === "whatsapp" || m.channel === "email") && <SubmitButton name="op" value="manual_sent" className="btn-secondary" confirm="Mark as sent? Only do this if you sent it yourself.">Mark as sent</SubmitButton>}
            {m.channel === "email" && gmailConnected && <SubmitButton name="op" value="gmail_draft" className="btn-secondary">Save to Gmail drafts</SubmitButton>}
            <CopyButton text={full} />
            {m.channel === "proposal" && <DownloadTextButton filename={`${(m.project_name ?? "proposal").replace(/\W+/g, "-")}-proposal.txt`} text={full} />}
            {m.channel === "x" && m.to_address && <a className="btn-secondary btn-sm" target="_blank" rel="noopener noreferrer" href={`https://x.com/${m.to_address.replace(/^@/, "")}`}>Open X profile</a>}
            <SubmitButton name="op" value="reject" className="btn-ghost ml-auto text-rose-600" confirm="Discard this message?">Discard</SubmitButton>
          </div>
        </form>
      ) : (
        <div>
          {m.subject && <p className="mb-1 text-sm font-medium">{m.subject}</p>}
          <p className="prose-msg">{m.body}</p>
          {m.to_address && <p className="mt-2 text-xs text-slate-500">To: {m.to_address}</p>}
        </div>
      )}
    </article>
  );
}
