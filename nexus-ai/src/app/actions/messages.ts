"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { back, referer, str } from "@/lib/action";
import { enqueueTask } from "@/lib/tasks";
import { isAhead, loadProfile, loadSettings, setProjectStatus } from "@/lib/data";
import { sendMessage, normalizeAddress } from "@/lib/engine/outbox";
import { applyReplyEffects, CATEGORIES } from "@/lib/engine/inbox";
import { createGmailDraft } from "@/lib/channels/gmail";
import { CHANNELS } from "@/lib/engine/pitch";

export async function requestPitch(fd: FormData) {
  const user = await requireUser();
  const projectId = str(fd, "projectId");
  const channel = str(fd, "channel");
  if (!(CHANNELS as readonly string[]).includes(channel)) back(await referer("/pitches"), "Choose a channel.", true);
  await withUser(user.id, (tx) => enqueueTask(tx, user.id, "pitch", { projectId, channel, contactId: str(fd, "contactId") || null, instructions: str(fd, "instructions").slice(0, 1000) || undefined }));
  back(await referer("/pitches"), "Writing the pitch now. It will appear in the approval queue in a moment.");
}

const Edit = z.object({ subject: z.string().max(300), body: z.string().min(1, "The message cannot be empty").max(20000), to_address: z.string().max(300), template_name: z.string().max(200) });

async function saveEdits(userId: string, id: string, fd: FormData) {
  if (!fd.has("body")) return;
  const e = Edit.safeParse({ subject: str(fd, "subject"), body: String(fd.get("body") ?? "").trim(), to_address: str(fd, "to_address"), template_name: str(fd, "template_name") });
  if (!e.success) throw new Error(e.error.issues[0].message);
  await withUser(userId, (tx) => tx`update messages set subject = ${e.data.subject}, body = ${e.data.body}, to_address = coalesce(nullif(${e.data.to_address}, ''), to_address),
    template_name = nullif(${e.data.template_name}, ''), updated_at = now() where id = ${id} and status in ('draft','awaiting_approval','approved','failed')`);
}

/** One endpoint for the message editor buttons: save, approve, approve_send, reject, manual_sent, gmail_draft, retry. */
export async function messageAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "messageId");
  const op = str(fd, "op");
  const path = await referer("/pitches");
  let notice = "";
  let error = "";
  try {
    await saveEdits(user.id, id, fd);
    if (op === "save") notice = "Changes saved.";
    else if (op === "approve" || op === "approve_send") {
      const mode = await withUser(user.id, async (tx) => {
        const s = await loadSettings(tx, user.id);
        const [m] = await tx<{ kind: string; project_id: string | null; channel: string }[]>`update messages set status = 'approved', approved_at = now(), auto_sent = false, error = null, updated_at = now()
          where id = ${id} and status in ('draft','awaiting_approval','failed') returning kind, project_id, channel`;
        if (!m) throw new Error("This message can no longer be approved.");
        await logActivity(tx, user.id, "user", "message_approved", { entityType: "message", entityId: id });
        return { mode: s.outreach_mode, channel: m.channel };
      });
      if (op === "approve_send" || mode.mode === "approval") {
        if (["x", "proposal"].includes(mode.channel) || mode.mode === "manual") notice = "Approved. This channel is sent by you: copy the text, send it, then click 'Mark as sent'.";
        else {
          const r = await sendMessage(user.id, id, "user", false);
          notice = r.sent ? "Approved and sent." : `Approved, but not sent: ${r.reason}`;
          if (!r.sent && !r.retryLater) error = notice;
        }
      } else notice = "Approved. It will be sent automatically within your sending window and limits.";
    } else if (op === "reject") {
      await withUser(user.id, async (tx) => {
        const [m] = await tx<{ project_id: string | null; kind: string }[]>`update messages set status = 'rejected', updated_at = now() where id = ${id} and status in ('draft','awaiting_approval','approved','failed') returning project_id, kind`;
        if (m?.project_id && m.kind === "pitch") {
          const [p] = await tx<{ status: string }[]>`select status from projects where id = ${m.project_id}`;
          if (p && ["awaiting_approval", "pitch_generated"].includes(p.status)) await setProjectStatus(tx, user.id, m.project_id, "qualified", "user", "Pitch discarded");
        }
        await logActivity(tx, user.id, "user", "message_discarded", { entityType: "message", entityId: id });
      });
      notice = "Message discarded.";
    } else if (op === "manual_sent") {
      await withUser(user.id, async (tx) => {
        const [m] = await tx<{ project_id: string | null; channel: string; to_address: string | null; contact_id: string | null }[]>`
          update messages set status = 'manual_sent', sent_at = now(), updated_at = now() where id = ${id} and status in ('draft','awaiting_approval','approved','failed','sending')
          returning project_id, channel, to_address, contact_id`;
        if (!m) throw new Error("This message cannot be marked as sent.");
        if (m.to_address && ["x", "telegram", "whatsapp"].includes(m.channel)) {
          const ext = normalizeAddress(m.channel, m.to_address);
          const [conv] = await tx<{ id: string }[]>`insert into conversations (user_id, project_id, contact_id, channel, external_thread_id) values (${user.id}, ${m.project_id}, ${m.contact_id}, ${m.channel}, ${ext})
            on conflict (user_id, channel, external_thread_id) do update set last_message_at = now() returning id`;
          await tx`update messages set conversation_id = ${conv.id} where id = ${id}`;
        }
        if (m.project_id) {
          const s = await loadSettings(tx, user.id);
          await tx`update projects set last_contacted_at = now(), next_followup_at = now() + make_interval(days => ${s.followup_interval_days}) where id = ${m.project_id}`;
          const [p] = await tx<{ status: string }[]>`select status from projects where id = ${m.project_id}`;
          if (p && isAhead(p.status, "contacted")) await setProjectStatus(tx, user.id, m.project_id, "contacted", "user");
        }
        await logActivity(tx, user.id, "user", "message_sent_manually", { entityType: "message", entityId: id, details: { channel: m.channel } });
      });
      notice = "Marked as sent. Follow-up timing has started.";
    } else if (op === "sending_failed") {
      await withUser(user.id, (tx) => tx`update messages set status = 'failed', error = 'Marked as not sent by you' where id = ${id} and status = 'sending'`);
      notice = "Marked as not sent. You can retry it.";
    } else if (op === "gmail_draft") {
      await withUser(user.id, async (tx) => {
        const [m] = await tx<{ to_address: string | null; subject: string; body: string; channel: string }[]>`select to_address, subject, body, channel from messages where id = ${id}`;
        if (m.channel !== "email" || !m.to_address) throw new Error("Only email messages with a recipient can be saved as Gmail drafts.");
        const p = await loadProfile(tx, user.id);
        await createGmailDraft(tx, user.id, { to: m.to_address, subject: m.subject, body: m.body, fromName: p.display_name });
        await logActivity(tx, user.id, "user", "gmail_draft_saved", { entityType: "message", entityId: id });
      });
      notice = "Saved to your Gmail drafts.";
    } else throw new Error("Unknown action.");
  } catch (e) {
    error = (e as Error).message;
  }
  revalidatePath("/", "layout");
  if (error) back(path, error, true);
  back(path, notice);
}

export async function runNow(fd: FormData) {
  const user = await requireUser();
  const type = str(fd, "type");
  if (!["followups", "sync_inbox", "send_approved"].includes(type)) back(await referer("/dashboard"), "Unknown job.", true);
  await withUser(user.id, (tx) => enqueueTask(tx, user.id, type, {}));
  const label = { followups: "Preparing follow-ups", sync_inbox: "Checking inboxes", send_approved: "Sending approved messages" }[type];
  back(await referer("/dashboard"), `${label}. Results appear in a moment.`);
}

export async function conversationAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "conversationId");
  const op = str(fd, "op");
  const path = await referer(`/inbox?c=${id}`);
  await withUser(user.id, async (tx) => {
    if (op === "read") await tx`update conversations set unread = false where id = ${id}`;
    if (op === "reclassify") {
      const cat = str(fd, "category");
      if (!(CATEGORIES as readonly string[]).includes(cat)) return;
      const [m] = await tx<{ id: string; project_id: string | null; contact_id: string; channel: string; to_address: string }[]>`
        select id, project_id, contact_id, channel, to_address from messages where conversation_id = ${id} and direction = 'in' order by received_at desc limit 1`;
      if (!m) return;
      await tx`update messages set classification = ${cat}, classification_reason = 'Set by you' where id = ${m.id}`;
      await tx`update conversations set last_classification = ${cat} where id = ${id}`;
      await applyReplyEffects(tx, user.id, { projectId: m.project_id, contactId: m.contact_id, channel: m.channel, from: m.to_address, category: cat });
      await logActivity(tx, user.id, "user", "reply_reclassified", { entityType: "message", entityId: m.id, details: { category: cat } });
    }
    if (op === "compose") {
      const body = String(fd.get("body") ?? "").trim();
      if (!body) return;
      const [c] = await tx<{ project_id: string | null; contact_id: string | null; channel: string; subject: string; external_thread_id: string | null }[]>`select project_id, contact_id, channel, subject, external_thread_id from conversations where id = ${id}`;
      const [last] = await tx<{ to_address: string | null }[]>`select to_address from messages where conversation_id = ${id} and to_address is not null order by created_at desc limit 1`;
      await tx`insert into messages (user_id, project_id, contact_id, conversation_id, channel, direction, kind, status, subject, body, to_address)
        values (${user.id}, ${c.project_id}, ${c.contact_id}, ${id}, ${c.channel}, 'out', 'reply', 'awaiting_approval', ${c.subject ? (c.subject.startsWith("Re:") ? c.subject : `Re: ${c.subject}`) : ""}, ${body}, ${last?.to_address ?? (c.channel === "email" ? null : c.external_thread_id)})`;
    }
  });
  back(path, op === "compose" ? "Reply drafted. Review and send it below." : "Updated.");
}
