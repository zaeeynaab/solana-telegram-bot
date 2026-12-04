import { withUser, type Tx } from "../db";
import { logActivity, type Actor } from "../activity";
import { loadProfile, loadSettings, setProjectStatus, isAhead, type Settings } from "../data";
import { inSendWindow, startOfZonedDay } from "../time";
import { normalizeEmail } from "../sources/normalize";
import { sendGmail } from "../channels/gmail";
import { sendTelegram } from "../channels/telegram";
import { sendWhatsApp } from "../channels/whatsapp";

export type OutMessage = {
  id: string; project_id: string | null; contact_id: string | null; conversation_id: string | null; reply_to_message_id: string | null;
  channel: string; kind: string; status: string; subject: string; body: string; to_address: string | null; template_name: string | null;
  followup_number: number; auto_sent: boolean; approved_at: Date | null;
};

export function normalizeAddress(channel: string, address: string) {
  if (channel === "email") return normalizeEmail(address);
  if (channel === "whatsapp") return address.replace(/[^\d]/g, "");
  if (channel === "x") return address.replace(/^@/, "").toLowerCase();
  return address.trim();
}

export async function isOptedOut(tx: Tx, channel: string, address: string | null, contactId: string | null) {
  if (contactId) {
    const [c] = await tx<{ opted_out: boolean }[]>`select opted_out from contacts where id = ${contactId}`;
    if (c?.opted_out) return true;
  }
  if (!address) return false;
  const a = normalizeAddress(channel, address);
  const rows = await tx`select 1 from opt_outs where (channel = ${channel} or channel = 'any') and address = ${a} limit 1`;
  return rows.length > 0;
}

/** Every rule that must pass before a message leaves. `automated` = sent by the scheduler, not a click. */
export async function checkSendable(tx: Tx, userId: string, m: OutMessage, settings: Settings, automated: boolean): Promise<{ ok: true } | { ok: false; reason: string; retryLater?: boolean }> {
  if (settings.emergency_stop) return { ok: false, reason: "Emergency stop is on.", retryLater: true };
  if (settings.outreach_mode === "manual") return { ok: false, reason: "Manual mode: NEXUS does not send. Copy the message and mark it as sent." };
  if (m.status !== "approved") return { ok: false, reason: "Message is not approved." };
  if (m.channel === "x") return { ok: false, reason: "X DMs are sent manually (automated cold DMs are not permitted by X). Copy the text and mark as sent." };
  if (m.channel === "proposal") return { ok: false, reason: "Proposals are documents: copy or download them, or paste into an email." };
  if (!m.to_address) return { ok: false, reason: "No recipient address." };
  if (automated && m.kind === "pitch" && !m.approved_at) return { ok: false, reason: "First-contact messages always need your approval." };
  if (await isOptedOut(tx, m.channel, m.to_address, m.contact_id)) return { ok: false, reason: "Recipient has opted out." };
  if (m.project_id) {
    const [p] = await tx<{ status: string }[]>`select status from projects where id = ${m.project_id}`;
    if (p && ["opted_out", "rejected"].includes(p.status) && m.kind !== "reply") return { ok: false, reason: `Project is marked ${p.status.replace("_", " ")}.` };
  }
  const [{ count }] = await tx<{ count: number }[]>`select count(*)::int as count from messages where direction = 'out' and status = 'sent' and sent_at >= ${startOfZonedDay()}`;
  if (count >= settings.daily_send_limit) return { ok: false, reason: `Daily sending limit reached (${settings.daily_send_limit}).`, retryLater: true };
  if (automated && !inSendWindow(settings)) return { ok: false, reason: "Outside your sending window.", retryLater: true };
  if (m.kind === "pitch") {
    const dup = await tx`select 1 from messages where id <> ${m.id} and direction = 'out' and status in ('sent','manual_sent') and kind = 'pitch'
      and ((${m.contact_id}::uuid is not null and contact_id = ${m.contact_id}) or (channel = ${m.channel} and to_address = ${m.to_address})) limit 1`;
    if (dup.length) return { ok: false, reason: "A first-contact message was already sent to this person. Use a follow-up instead." };
  }
  const same = await tx`select 1 from messages where id <> ${m.id} and direction = 'out' and status = 'sent' and to_address = ${m.to_address} and body = ${m.body} limit 1`;
  if (same.length) return { ok: false, reason: "An identical message was already sent to this recipient." };
  if (m.channel === "telegram") {
    const chat = await tx`select 1 from contacts where telegram_chat_id::text = ${m.to_address} limit 1`;
    if (!chat.length) return { ok: false, reason: "Telegram bots can only message people who started a chat with the bot." };
  }
  if (m.channel === "whatsapp") {
    const [c] = await tx<{ whatsapp_opt_in: boolean }[]>`select whatsapp_opt_in from contacts where id = ${m.contact_id}`;
    if (!c?.whatsapp_opt_in) return { ok: false, reason: "WhatsApp requires the contact's opt-in. Record it on the contact first." };
    const recent = await tx`select 1 from messages where direction = 'in' and channel = 'whatsapp' and contact_id = ${m.contact_id} and received_at > now() - interval '24 hours' limit 1`;
    if (!recent.length && !m.template_name) return { ok: false, reason: "Outside WhatsApp's 24-hour window: choose an approved message template." };
  }
  return { ok: true };
}

async function ensureConversation(tx: Tx, userId: string, m: OutMessage, threadId: string | null) {
  if (m.conversation_id) {
    await tx`update conversations set last_message_at = now(), external_thread_id = coalesce(external_thread_id, ${threadId}) where id = ${m.conversation_id}`;
    return m.conversation_id;
  }
  const ext = threadId ?? (m.channel === "email" ? null : m.to_address);
  if (ext) {
    const [found] = await tx<{ id: string }[]>`select id from conversations where channel = ${m.channel} and external_thread_id = ${ext}`;
    if (found) { await tx`update conversations set last_message_at = now() where id = ${found.id}`; return found.id; }
  }
  const [c] = await tx<{ id: string }[]>`insert into conversations (user_id, project_id, contact_id, channel, external_thread_id, subject)
    values (${userId}, ${m.project_id}, ${m.contact_id}, ${m.channel}, ${ext}, ${m.subject}) returning id`;
  return c.id;
}

/**
 * Sends one message after all checks, in three short transactions (reserve -> call API -> record),
 * so a crash or rollback can never cause a message to be sent twice. A message left in "sending"
 * means the outcome is unknown and must be checked by the user; it is never retried automatically.
 */
export async function sendMessage(userId: string, messageId: string, actor: Actor, automated: boolean): Promise<{ sent: boolean; reason?: string; retryLater?: boolean }> {
  // 1. Reserve
  const reserved = await withUser(userId, async (tx) => {
    const [m] = await tx<OutMessage[]>`select * from messages where id = ${messageId} for update`;
    if (!m || m.status === "sent" || m.status === "sending") return { error: "Already sent, sending, or missing." } as const;
    const settings = await loadSettings(tx, userId);
    const check = await checkSendable(tx, userId, m, settings, automated);
    if (!check.ok) {
      if (!check.retryLater) await tx`update messages set error = ${check.reason}, updated_at = now() where id = ${m.id}`;
      return { error: check.reason, retryLater: check.retryLater } as const;
    }
    // Automatic, unreviewed follow-ups say so (never pretend automation is a human).
    let body = m.body;
    if (m.auto_sent && settings.automation_disclosure && !body.includes(settings.automation_disclosure)) body = `${body}\n\n${settings.automation_disclosure}`;
    let threadId: string | null = null, inReplyTo: string | null = null;
    if (m.conversation_id) {
      const [conv] = await tx<{ external_thread_id: string | null }[]>`select external_thread_id from conversations where id = ${m.conversation_id}`;
      threadId = conv?.external_thread_id ?? null;
      const [last] = await tx<{ rfc_message_id: string | null }[]>`select rfc_message_id from messages where conversation_id = ${m.conversation_id} and rfc_message_id is not null order by coalesce(received_at, sent_at) desc limit 1`;
      inReplyTo = last?.rfc_message_id ?? null;
    }
    const profile = await loadProfile(tx, userId);
    await tx`update messages set status = 'sending', body = ${body}, error = null, updated_at = now() where id = ${m.id}`;
    return { m, body, threadId, inReplyTo, fromName: profile.display_name } as const;
  });
  if ("error" in reserved) return { sent: false, reason: reserved.error, retryLater: "retryLater" in reserved ? reserved.retryLater : undefined };
  const { m, body, inReplyTo, fromName } = reserved;

  // 2. Call the channel API
  let externalId: string | undefined, threadId = reserved.threadId, rfcId: string | null = null, error: string | null = null;
  try {
    await withUser(userId, async (tx) => {
      if (m.channel === "email") {
        const r = await sendGmail(tx, userId, { to: m.to_address!, subject: m.subject || "Hello", body, threadId, inReplyTo, fromName });
        externalId = r.id; threadId = r.threadId; rfcId = r.messageIdHeader || null;
      } else if (m.channel === "telegram") {
        externalId = (await sendTelegram(tx, userId, m.to_address!, body)).id;
      } else if (m.channel === "whatsapp") {
        externalId = (await sendWhatsApp(tx, userId, m.template_name ? { to: m.to_address!, template: { name: m.template_name } } : { to: m.to_address!, text: body })).id;
      }
    });
  } catch (e) {
    error = (e as Error).message;
  }

  // 3. Record the outcome
  return withUser(userId, async (tx) => {
    if (error) {
      await tx`update messages set status = 'failed', error = ${error}, updated_at = now() where id = ${m.id}`;
      await logActivity(tx, userId, actor, "message_failed", { entityType: "message", entityId: m.id, details: { error } });
      return { sent: false, reason: error };
    }
    const convId = await ensureConversation(tx, userId, m, threadId);
    await tx`update messages set status = 'sent', sent_at = now(), external_id = ${externalId ?? null}, rfc_message_id = ${rfcId}, conversation_id = ${convId}, updated_at = now() where id = ${m.id}`;
    if (m.project_id) {
      const settings = await loadSettings(tx, userId);
      await tx`update projects set last_contacted_at = now(), next_followup_at = now() + make_interval(days => ${settings.followup_interval_days}) where id = ${m.project_id}`;
      const [p] = await tx<{ status: string }[]>`select status from projects where id = ${m.project_id}`;
      if (p && isAhead(p.status, "contacted")) await setProjectStatus(tx, userId, m.project_id, "contacted", actor);
    }
    await logActivity(tx, userId, actor, "message_sent", { entityType: "message", entityId: m.id, details: { channel: m.channel, to: m.to_address, kind: m.kind, automated } });
    return { sent: true };
  });
}

/** Scheduled job: sends approved messages within limits and the sending window. */
export async function sendApproved(userId: string) {
  const { settings, queue } = await withUser(userId, async (tx) => ({
    settings: await loadSettings(tx, userId),
    queue: await tx<{ id: string }[]>`select id from messages where status = 'approved' and direction = 'out' and channel in ('email','telegram','whatsapp') order by approved_at nulls last limit 25`,
  }));
  if (settings.emergency_stop || settings.outreach_mode === "manual") return { sent: 0, skipped: "mode or emergency stop" };
  let sent = 0; const problems: string[] = [];
  for (const q of queue) {
    const r = await sendMessage(userId, q.id, "worker", true);
    if (r.sent) sent++;
    else { problems.push(r.reason ?? "unknown"); if (r.retryLater) break; }
  }
  return { sent, queued: queue.length, problems: [...new Set(problems)] };
}
