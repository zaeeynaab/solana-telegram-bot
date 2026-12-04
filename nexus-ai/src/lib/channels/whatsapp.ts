// WhatsApp Business Platform (Cloud API, by Meta). Business-initiated conversations require an
// approved template and the contact's opt-in; free-form text is only allowed within 24 hours of
// the contact's last message.
import crypto from "node:crypto";
import type { Tx } from "../db";
import { getIntegration } from "../integrations";

export async function waConfig(tx: Tx, userId: string) {
  const i = await getIntegration(tx, userId, "whatsapp");
  if (!i || i.status !== "connected" || !i.secrets.accessToken) throw new Error("WhatsApp Business is not connected.");
  return {
    token: i.secrets.accessToken, phoneNumberId: i.config.phoneNumberId as string, wabaId: i.config.wabaId as string,
    version: (i.config.graphVersion as string) || "v23.0", templateLanguage: (i.config.templateLanguage as string) || "en",
  };
}

async function graph<T>(cfg: { token: string; version: string }, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://graph.facebook.com/${cfg.version}/${path}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000),
  });
  const data = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok || data.error) throw new Error(`WhatsApp: ${data.error?.message ?? res.status}`);
  return data;
}

export async function verifyWhatsApp(token: string, phoneNumberId: string, version = "v23.0") {
  return graph<{ display_phone_number: string; verified_name: string }>({ token, version }, `${phoneNumberId}?fields=display_phone_number,verified_name`);
}

export async function listTemplates(tx: Tx, userId: string) {
  const cfg = await waConfig(tx, userId);
  const r = await graph<{ data: { name: string; language: string; status: string; category: string; components: { type: string; text?: string }[] }[] }>(cfg, `${cfg.wabaId}/message_templates?status=APPROVED&limit=100`);
  return r.data;
}

export async function sendWhatsApp(tx: Tx, userId: string, m: { to: string; text?: string; template?: { name: string; language?: string; bodyParams?: string[] } }) {
  const cfg = await waConfig(tx, userId);
  const to = m.to.replace(/[^\d]/g, "");
  const payload = m.template
    ? { messaging_product: "whatsapp", to, type: "template", template: { name: m.template.name, language: { code: m.template.language ?? cfg.templateLanguage },
        ...(m.template.bodyParams?.length ? { components: [{ type: "body", parameters: m.template.bodyParams.map((t) => ({ type: "text", text: t })) }] } : {}) } }
    : { messaging_product: "whatsapp", to, type: "text", text: { body: m.text, preview_url: false } };
  const r = await graph<{ messages: { id: string }[] }>(cfg, `${cfg.phoneNumberId}/messages`, payload);
  return { id: r.messages[0]?.id };
}

export function verifySignature(rawBody: string, signatureHeader: string | null, appSecret: string): boolean {
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const got = signatureHeader.slice(7);
  return got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

export type WaWebhook = {
  entry?: { changes?: { value?: {
    metadata?: { phone_number_id: string };
    contacts?: { wa_id: string; profile?: { name?: string } }[];
    messages?: { id: string; from: string; timestamp: string; type: string; text?: { body: string }; button?: { text: string } }[];
    statuses?: { id: string; status: string; errors?: { title: string }[] }[];
  } }[] }[];
};
