import { NextResponse, type NextRequest } from "next/server";
import { sqlAdmin, withUser } from "@/lib/db";
import { env } from "@/lib/env";
import { decryptJson, timingSafeEqualStr } from "@/lib/crypto";
import { verifySignature, type WaWebhook } from "@/lib/channels/whatsapp";
import { ingestInbound } from "@/lib/engine/inbox";

// Meta calls GET once to verify the webhook.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const token = q.get("hub.verify_token") ?? "";
  if (q.get("hub.mode") !== "subscribe" || !token) return new NextResponse("Forbidden", { status: 403 });
  const rows = await sqlAdmin()<{ id: string }[]>`select id from integrations where provider = 'whatsapp' and config->>'verifyToken' = ${token}`;
  const ok = rows.length > 0 || (!!env.WHATSAPP_VERIFY_TOKEN && timingSafeEqualStr(token, env.WHATSAPP_VERIFY_TOKEN));
  return ok ? new NextResponse(q.get("hub.challenge") ?? "", { status: 200 }) : new NextResponse("Forbidden", { status: 403 });
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  let payload: WaWebhook;
  try { payload = JSON.parse(raw); } catch { return new NextResponse("Bad request", { status: 400 }); }
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      const phoneNumberId = v?.metadata?.phone_number_id;
      if (!v || !phoneNumberId) continue;
      const [integ] = await sqlAdmin()<{ user_id: string; secrets_enc: string | null }[]>`select user_id, secrets_enc from integrations where provider = 'whatsapp' and status = 'connected' and config->>'phoneNumberId' = ${phoneNumberId}`;
      if (!integ) continue;
      const appSecret = decryptJson<{ appSecret?: string }>(integ.secrets_enc)?.appSecret || env.WHATSAPP_APP_SECRET;
      if (!appSecret || !verifySignature(raw, req.headers.get("x-hub-signature-256"), appSecret)) return new NextResponse("Invalid signature", { status: 401 });
      await withUser(integ.user_id, async (tx) => {
        for (const m of v.messages ?? []) {
          const text = m.text?.body ?? m.button?.text;
          if (!text) continue;
          const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name;
          await ingestInbound(tx, integ.user_id, { channel: "whatsapp", externalId: m.id, from: m.from, fromName: name, body: text, receivedAt: new Date(Number(m.timestamp) * 1000), threadId: m.from });
        }
        for (const s of v.statuses ?? []) {
          if (s.status === "failed") await tx`update messages set status = 'failed', error = ${s.errors?.[0]?.title ?? "Delivery failed"} where external_id = ${s.id} and channel = 'whatsapp'`;
        }
      });
    }
  }
  return NextResponse.json({ ok: true });
}
