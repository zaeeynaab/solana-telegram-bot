// Telegram Bot API. A bot can only message people who have started a chat with it, so
// prospects are invited with a personal deep link (t.me/<bot>?start=<code>).
import type { Tx } from "../db";
import { getIntegration } from "../integrations";

export type TgUpdate = {
  update_id: number;
  message?: { message_id: number; date: number; text?: string; chat: { id: number; type: string; username?: string; first_name?: string; last_name?: string }; from?: { id: number; is_bot: boolean; username?: string; first_name?: string; last_name?: string } };
};

export async function tgCall<T>(token: string, method: string, body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: body ? "POST" : "GET", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const data = (await res.json()) as { ok: boolean; result: T; description?: string };
  if (!data.ok) throw new Error(`Telegram: ${data.description ?? res.status}`);
  return data.result;
}

export async function telegramToken(tx: Tx, userId: string) {
  const i = await getIntegration(tx, userId, "telegram");
  if (!i || i.status !== "connected" || !i.secrets.botToken) throw new Error("Telegram bot is not connected.");
  return { token: i.secrets.botToken, username: i.config.botUsername as string };
}

export async function sendTelegram(tx: Tx, userId: string, chatId: string, text: string) {
  const { token } = await telegramToken(tx, userId);
  const r = await tgCall<{ message_id: number }>(token, "sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });
  return { id: String(r.message_id) };
}

export function inviteLink(botUsername: string, code: string) {
  return `https://t.me/${botUsername}?start=${code}`;
}
