import { z } from "zod";
import { withUser, type Tx } from "../db";
import { aiJson, getAiConfig } from "../ai";
import { logActivity } from "../activity";
import { isAhead, loadProfile, setProjectStatus } from "../data";
import { normalizeAddress } from "./outbox";
import { profileBrief, qualityCheck, WRITING_SYSTEM } from "./pitch";
import { getIntegration } from "../integrations";
import { gmailAccount, header, listThreadMessages, plainText, searchMessages, stripQuoted } from "../channels/gmail";
import { tgCall, type TgUpdate } from "../channels/telegram";
import { normalizeEmail } from "../sources/normalize";

export const CATEGORIES = ["interested", "more_info", "pricing", "portfolio", "meeting", "not_interested", "out_of_office", "unsubscribe", "other"] as const;
export const CATEGORY_LABELS: Record<string, string> = {
  interested: "Interested", more_info: "Asking for more information", pricing: "Asking about pricing", portfolio: "Requesting a portfolio",
  meeting: "Requesting a meeting", not_interested: "Not interested", out_of_office: "Out of office", unsubscribe: "Unsubscribe", other: "Other",
};

/** Deterministic safety net. Opt-out and decline wording is always honoured, even without AI. */
export function keywordClassify(text: string): (typeof CATEGORIES)[number] | null {
  const t = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (/^(stop|unsubscribe|remove me)\b/.test(t) || /\b(unsubscribe|remove me from|stop (emailing|messaging|contacting)|do not (contact|email|message)|don't (contact|email|message) me|opt[ -]?out)\b/.test(t)) return "unsubscribe";
  if (/\b(out of (the )?office|on (annual )?leave|auto-?reply|automatic reply|away until|limited access to email)\b/.test(t)) return "out_of_office";
  if (/\b(not interested|no thanks|no, thanks|not a fit|not looking|we('| a)re good|pass on this|not at this time|no need)\b/.test(t)) return "not_interested";
  if (/\b(rates?|pricing|price|cost|how much|budget|quote)\b/.test(t)) return "pricing";
  if (/\b(portfolio|samples?|previous work|examples of your work|past work)\b/.test(t)) return "portfolio";
  if (/\b(call|meeting|meet|calendly|schedule|book a time|hop on)\b/.test(t)) return "meeting";
  return null;
}

const ClassifySchema = z.object({
  category: z.enum(CATEGORIES),
  reason: z.string(),
  reply_needed: z.boolean(),
  suggested_reply: z.string(),
});

export type Inbound = {
  channel: "email" | "telegram" | "whatsapp"; externalId: string; from: string; fromName?: string; subject?: string; body: string;
  receivedAt: Date; threadId: string | null; rfcMessageId?: string | null;
};

async function findContact(tx: Tx, channel: string, from: string) {
  const a = normalizeAddress(channel, from);
  const rows = channel === "email"
    ? await tx<{ id: string; project_id: string | null }[]>`select id, project_id from contacts where lower(email) = ${a} limit 1`
    : channel === "telegram"
      ? await tx<{ id: string; project_id: string | null }[]>`select id, project_id from contacts where telegram_chat_id::text = ${a} limit 1`
      : await tx<{ id: string; project_id: string | null }[]>`select id, project_id from contacts where regexp_replace(coalesce(whatsapp_number,''), '\\D', '', 'g') = ${a} limit 1`;
  return rows[0] ?? null;
}

/** Stores one inbound message (idempotent), classifies it, applies status rules and drafts a reply. */
export async function ingestInbound(tx: Tx, userId: string, m: Inbound) {
  let contact = await findContact(tx, m.channel, m.from);
  if (!contact) {
    const [c] = await tx<{ id: string; project_id: string | null }[]>`insert into contacts (user_id, name, email, telegram_chat_id, whatsapp_number, role, is_business_contact)
      values (${userId}, ${m.fromName ?? ""}, ${m.channel === "email" ? normalizeEmail(m.from) : null}, ${m.channel === "telegram" ? m.from : null},
        ${m.channel === "whatsapp" ? m.from : null}, 'Inbound contact', true) returning id, project_id`;
    contact = c;
  }
  const thread = m.threadId ?? (m.channel === "email" ? null : m.from);
  let [conv] = thread ? await tx<{ id: string; project_id: string | null }[]>`select id, project_id from conversations where channel = ${m.channel} and external_thread_id = ${thread}` : [];
  if (!conv) {
    [conv] = await tx<{ id: string; project_id: string | null }[]>`insert into conversations (user_id, project_id, contact_id, channel, external_thread_id, subject)
      values (${userId}, ${contact.project_id}, ${contact.id}, ${m.channel}, ${thread}, ${m.subject ?? ""}) returning id, project_id`;
  }
  const projectId = conv.project_id ?? contact.project_id;
  const [msg] = await tx<{ id: string }[]>`
    insert into messages (user_id, project_id, contact_id, conversation_id, channel, direction, kind, status, subject, body, to_address, external_id, rfc_message_id, received_at)
    values (${userId}, ${projectId}, ${contact.id}, ${conv.id}, ${m.channel}, 'in', 'inbound', 'received', ${m.subject ?? ""}, ${m.body.slice(0, 20000)}, ${m.from}, ${m.externalId}, ${m.rfcMessageId ?? null}, ${m.receivedAt})
    on conflict (user_id, channel, external_id) where direction = 'in' and external_id is not null do nothing returning id`;
  if (!msg) return null; // already stored

  // Classify
  const kw = keywordClassify(m.body);
  let category: (typeof CATEGORIES)[number] = kw ?? "other";
  let reason = kw ? "Matched clear wording in the message." : "No AI provider connected; not classified.";
  let suggested = "";
  let replyNeeded = false;
  if (await getAiConfig(tx, userId)) {
    const profile = await loadProfile(tx, userId);
    const portfolio = await tx<{ title: string; url: string; description: string }[]>`select title, url, description from portfolio_items where approved_for_sharing order by created_at desc limit 8`;
    const history = await tx<{ direction: string; body: string; created_at: Date }[]>`select direction, body, created_at from messages where conversation_id = ${conv.id} and status in ('sent','received','manual_sent') order by coalesce(received_at, sent_at, created_at) desc limit 6`;
    const [proj] = projectId ? await tx<{ name: string }[]>`select name from projects where id = ${projectId}` : [];
    const r = await aiJson(tx, userId, {
      purpose: "classify_reply", effort: "low",
      system: `${WRITING_SYSTEM}
You also classify incoming replies. Categories: interested, more_info, pricing, portfolio, meeting, not_interested, out_of_office, unsubscribe, other.
For pricing: never state a price unless the RATES POLICY gives one; follow the policy. For portfolio: share only the PORTFOLIO LINKS listed. For meeting: offer the BOOKING LINK if there is one, otherwise ask for their availability.
For unsubscribe, not_interested and out_of_office: reply_needed = false and suggested_reply = "".`,
      prompt: `FREELANCER PROFILE\n${profileBrief(profile, portfolio)}\n\nPROJECT: ${proj?.name ?? "unknown"}\nCONVERSATION (newest first):\n${history.map((h) => `${h.direction === "in" ? "THEM" : "ME"}: ${h.body.slice(0, 1500)}`).join("\n---\n")}\n\nClassify the newest message from THEM and draft my reply if one is needed.`,
      schema: ClassifySchema,
    });
    // The keyword safety net wins for opt-outs and declines.
    category = kw && ["unsubscribe", "not_interested", "out_of_office"].includes(kw) ? kw : r.category;
    reason = r.reason; suggested = r.suggested_reply; replyNeeded = r.reply_needed && !["unsubscribe", "not_interested", "out_of_office"].includes(category);
  }
  await tx`update messages set classification = ${category}, classification_reason = ${reason} where id = ${msg.id}`;
  await tx`update conversations set last_message_at = ${m.receivedAt}, last_classification = ${category}, unread = true where id = ${conv.id}`;
  await applyReplyEffects(tx, userId, { projectId, contactId: contact.id, channel: m.channel, from: m.from, category });

  if (replyNeeded && suggested) {
    const profile = await loadProfile(tx, userId);
    const issues = qualityCheck(suggested, [profile.website, profile.booking_url, ...(await tx<{ url: string }[]>`select url from portfolio_items`).map((p) => p.url)], m.channel === "email" ? "email" : m.channel);
    await tx`insert into messages (user_id, project_id, contact_id, conversation_id, reply_to_message_id, channel, direction, kind, status, subject, body, to_address, ai_generated, review_notes)
      values (${userId}, ${projectId}, ${contact.id}, ${conv.id}, ${msg.id}, ${m.channel}, 'out', 'reply', 'awaiting_approval',
        ${m.subject ? (m.subject.toLowerCase().startsWith("re:") ? m.subject : `Re: ${m.subject}`) : ""}, ${suggested}, ${m.from}, true, ${issues.join("\n")})`;
  }
  await logActivity(tx, userId, "worker", "reply_received", { entityType: "message", entityId: msg.id, details: { channel: m.channel, category } });
  return { id: msg.id, category };
}

export async function applyReplyEffects(tx: Tx, userId: string, r: { projectId: string | null; contactId: string; channel: string; from: string; category: string }) {
  const cancelPending = async (why: string) => {
    await tx`update messages set status = 'rejected', review_notes = ${why}, updated_at = now()
      where direction = 'out' and status in ('draft','awaiting_approval','approved') and (contact_id = ${r.contactId} or (${r.projectId}::uuid is not null and project_id = ${r.projectId}))`;
    if (r.projectId) await tx`update projects set next_followup_at = null where id = ${r.projectId}`;
  };
  if (r.category === "unsubscribe") {
    await tx`insert into opt_outs (user_id, channel, address, reason) values (${userId}, ${r.channel}, ${normalizeAddress(r.channel, r.from)}, 'Requested in reply') on conflict do nothing`;
    await tx`update contacts set opted_out = true, opted_out_at = now() where id = ${r.contactId}`;
    await cancelPending("Cancelled: recipient opted out");
    if (r.projectId) await setProjectStatus(tx, userId, r.projectId, "opted_out", "worker", "Recipient asked not to be contacted");
    await logActivity(tx, userId, "worker", "opt_out_recorded", { entityType: "contact", entityId: r.contactId, details: { channel: r.channel } });
    return;
  }
  if (!r.projectId) return;
  const [p] = await tx<{ status: string }[]>`select status from projects where id = ${r.projectId}`;
  if (!p) return;
  if (r.category === "not_interested") {
    await cancelPending("Cancelled: prospect declined");
    await setProjectStatus(tx, userId, r.projectId, "rejected", "worker", "Prospect declined");
    return;
  }
  if (r.category === "out_of_office") {
    await tx`update projects set next_followup_at = now() + interval '7 days' where id = ${r.projectId}`;
    return;
  }
  // Any real reply stops automatic follow-ups for this prospect.
  await tx`update projects set next_followup_at = null where id = ${r.projectId}`;
  const target = r.category === "pricing" ? "negotiating" : ["interested", "more_info", "portfolio", "meeting"].includes(r.category) ? "interested" : "replied";
  if (isAhead(p.status, target)) await setProjectStatus(tx, userId, r.projectId, target, "worker", `Reply classified as ${CATEGORY_LABELS[r.category]}`);
  else if (isAhead(p.status, "replied")) await setProjectStatus(tx, userId, r.projectId, "replied", "worker");
}

// ---------------- channel sync ----------------

export async function syncGmail(userId: string) {
  return withUser(userId, async (tx) => {
    const gi = await getIntegration(tx, userId, "gmail");
    if (gi?.status !== "connected") return { skipped: "Gmail not connected" };
    const me = (await gmailAccount(tx, userId)).toLowerCase();
    let found = 0;
    const handle = async (gm: Awaited<ReturnType<typeof listThreadMessages>>[number]) => {
      const fromRaw = header(gm, "From");
      const from = (fromRaw.match(/<([^>]+)>/)?.[1] ?? fromRaw).trim().toLowerCase();
      if (!from || from === me || gm.labelIds?.includes("SENT") || gm.labelIds?.includes("DRAFT")) return;
      const body = stripQuoted(plainText(gm.payload)) || gm.snippet;
      const r = await ingestInbound(tx, userId, {
        channel: "email", externalId: gm.id, from, fromName: fromRaw.replace(/<[^>]+>/, "").replace(/"/g, "").trim(), subject: header(gm, "Subject"),
        body, receivedAt: new Date(Number(gm.internalDate)), threadId: gm.threadId, rfcMessageId: header(gm, "Message-ID") || null,
      });
      if (r) found++;
    };
    const threads = await tx<{ external_thread_id: string }[]>`select external_thread_id from conversations where channel = 'email' and external_thread_id is not null and last_message_at > now() - interval '60 days' order by last_message_at desc limit 40`;
    for (const t of threads) for (const gm of await listThreadMessages(tx, userId, t.external_thread_id)) await handle(gm);
    // Replies that started a new thread: search mail from contacts we have emailed.
    const addrs = await tx<{ to_address: string }[]>`select distinct to_address from messages where channel = 'email' and direction = 'out' and status = 'sent' and sent_at > now() - interval '60 days' and to_address is not null limit 60`;
    for (let i = 0; i < addrs.length; i += 15) {
      const q = `newer_than:7d from:(${addrs.slice(i, i + 15).map((a) => a.to_address).join(" OR ")})`;
      for (const gm of await searchMessages(tx, userId, q, 20)) await handle(gm);
    }
    await tx`update integrations set last_checked_at = now(), last_error = null where provider = 'gmail'`;
    return { newReplies: found };
  });
}

export async function pollTelegram(userId: string) {
  return withUser(userId, async (tx) => {
    const ti = await getIntegration(tx, userId, "telegram");
    if (ti?.status !== "connected") return { skipped: "Telegram not connected" };
    const token = ti.secrets.botToken;
    const [state] = await tx<{ last_update_id: string }[]>`select last_update_id from telegram_updates_state where user_id = ${userId}`;
    const offset = state ? Number(state.last_update_id) + 1 : 0;
    const updates = await tgCall<TgUpdate[]>(token, "getUpdates", { offset, timeout: 0, allowed_updates: ["message"] });
    let received = 0;
    const profile = await loadProfile(tx, userId);
    for (const u of updates) {
      const msg = u.message;
      if (msg?.text && msg.chat.type === "private" && !msg.from?.is_bot) {
        const chatId = String(msg.chat.id);
        const start = msg.text.match(/^\/start(?:\s+(\S+))?/);
        if (start) {
          const code = start[1];
          if (code) await tx`update contacts set telegram_chat_id = ${chatId}, telegram_username = ${msg.chat.username ?? null} where link_code = ${code}`;
          const known = await tx`select 1 from contacts where telegram_chat_id::text = ${chatId}`;
          if (!known.length) await tx`insert into contacts (user_id, name, telegram_chat_id, telegram_username, role) values (${userId}, ${[msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(" ")}, ${chatId}, ${msg.chat.username ?? null}, 'Started the Telegram bot')`;
          // The bot identifies itself as automated.
          await tgCall(token, "sendMessage", { chat_id: chatId, text: `Hi! This is ${profile.display_name}'s assistant bot (automated). Your message will reach ${profile.display_name}, who replies personally here. Send "stop" at any time and you won't be contacted again.` });
          await logActivity(tx, userId, "worker", "telegram_chat_started", { details: { chat: chatId, linked: !!code } });
        } else {
          const r = await ingestInbound(tx, userId, {
            channel: "telegram", externalId: `${chatId}:${msg.message_id}`, from: chatId, fromName: [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(" "),
            body: msg.text, receivedAt: new Date(msg.date * 1000), threadId: chatId,
          });
          if (r) received++;
        }
      }
      await tx`insert into telegram_updates_state (user_id, last_update_id) values (${userId}, ${u.update_id})
        on conflict (user_id) do update set last_update_id = excluded.last_update_id`;
    }
    return { received };
  });
}

export async function syncInbox(userId: string) {
  const out: Record<string, unknown> = {};
  for (const [name, fn] of [["gmail", syncGmail], ["telegram", pollTelegram]] as const) {
    try { out[name] = await fn(userId); } catch (e) { out[name] = { error: (e as Error).message }; }
  }
  return out;
}
