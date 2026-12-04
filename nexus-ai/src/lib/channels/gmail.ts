// Gmail through Google's official OAuth 2.0 and Gmail REST API (no third-party libraries).
import type { Tx } from "../db";
import { env } from "../env";
import { getIntegration, saveIntegration } from "../integrations";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.compose",   // create drafts and send
  "https://www.googleapis.com/auth/gmail.readonly",  // read replies in threads
];

export async function googleApp(tx: Tx, userId: string) {
  const i = await getIntegration(tx, userId, "gmail");
  const clientId = env.GOOGLE_CLIENT_ID || i?.config.clientId || "";
  const clientSecret = env.GOOGLE_CLIENT_SECRET || i?.secrets.clientSecret || "";
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export const gmailRedirectUri = () => `${env.APP_URL}/api/integrations/gmail/callback`;

export function gmailAuthUrl(clientId: string, state: string) {
  const p = new URLSearchParams({
    client_id: clientId, redirect_uri: gmailRedirectUri(), response_type: "code", access_type: "offline", prompt: "consent",
    include_granted_scopes: "true", scope: GMAIL_SCOPES.join(" "), state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

export async function exchangeCode(app: { clientId: string; clientSecret: string }, code: string) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: gmailRedirectUri(), grant_type: "authorization_code" }),
  });
  const data = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; scope?: string };
  if (!res.ok || !data.access_token) throw new Error(data.error_description ?? `Google token exchange failed (${res.status})`);
  return data;
}

async function accessToken(tx: Tx, userId: string): Promise<{ token: string; email: string }> {
  const i = await getIntegration(tx, userId, "gmail");
  if (!i || i.status !== "connected" || !i.secrets.refreshToken) throw new Error("Gmail is not connected.");
  if (i.secrets.accessToken && Number(i.secrets.expiresAt) > Date.now() + 60_000) return { token: i.secrets.accessToken, email: i.account_label };
  const app = await googleApp(tx, userId);
  if (!app) throw new Error("Google OAuth client is not configured.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, refresh_token: i.secrets.refreshToken, grant_type: "refresh_token" }),
  });
  const data = await res.json() as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !data.access_token) {
    const msg = data.error === "invalid_grant"
      ? "Gmail access expired or was revoked. Reconnect Gmail (apps in Google's 'Testing' mode expire every 7 days)."
      : data.error_description ?? "Token refresh failed";
    await saveIntegration(tx, userId, "gmail", { status: "error", last_error: msg });
    throw new Error(msg);
  }
  await saveIntegration(tx, userId, "gmail", { status: "connected", secrets: { ...i.secrets, accessToken: data.access_token, expiresAt: String(Date.now() + (data.expires_in ?? 3600) * 1000) } });
  return { token: data.access_token, email: i.account_label };
}

async function gmail<T>(tx: Tx, userId: string, path: string, init: RequestInit = {}): Promise<T> {
  const { token } = await accessToken(tx, userId);
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Gmail API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

export async function gmailProfile(token: string) {
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Gmail profile ${res.status}`);
  return (await res.json()) as { emailAddress: string };
}

const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`);

export function buildMime(m: { from: string; fromName?: string; to: string; subject: string; body: string; inReplyTo?: string | null; references?: string | null }) {
  for (const v of [m.from, m.fromName, m.to, m.inReplyTo, m.references]) {
    if (v && /[\r\n]/.test(v)) throw new Error("Invalid line break in an email header.");
  }
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(m.to)) throw new Error(`"${m.to}" is not a valid email address.`);
  const headers = [
    `From: ${m.fromName ? `${encodeHeader(m.fromName)} <${m.from}>` : m.from}`,
    `To: ${m.to}`,
    `Subject: ${encodeHeader(m.subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    `List-Unsubscribe: <mailto:${m.from}?subject=unsubscribe>`,
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.references ?? m.inReplyTo}`] : []),
  ];
  const raw = `${headers.join("\r\n")}\r\n\r\n${Buffer.from(m.body.replace(/\r?\n/g, "\r\n")).toString("base64").replace(/.{76}/g, "$&\r\n")}`;
  return Buffer.from(raw).toString("base64url");
}

type GmailMsg = { id: string; threadId: string; labelIds?: string[]; internalDate: string; snippet: string; payload: GmailPart };
type GmailPart = { mimeType: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: GmailPart[] };

export function header(m: { payload: GmailPart }, name: string) {
  return m.payload.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
}

export function plainText(part: GmailPart): string {
  if (part.mimeType === "text/plain" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  for (const p of part.parts ?? []) { const t = plainText(p); if (t) return t; }
  if (part.mimeType === "text/html" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  return "";
}

/** Strip quoted history from a reply so classification sees only the new text. */
export function stripQuoted(text: string): string {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex((l) => /^On .+wrote:\s*$/.test(l.trim()) || /^-{2,}\s*Original Message/i.test(l) || /^From:\s/.test(l));
  return (cut > 0 ? lines.slice(0, cut) : lines).filter((l) => !l.startsWith(">")).join("\n").trim();
}

export async function sendGmail(tx: Tx, userId: string, m: { to: string; subject: string; body: string; threadId?: string | null; inReplyTo?: string | null; fromName?: string }) {
  const { email } = await accessToken(tx, userId);
  const raw = buildMime({ from: email, fromName: m.fromName, to: m.to, subject: m.subject, body: m.body, inReplyTo: m.inReplyTo });
  const sent = await gmail<{ id: string; threadId: string }>(tx, userId, "messages/send", { method: "POST", body: JSON.stringify({ raw, ...(m.threadId ? { threadId: m.threadId } : {}) }) });
  const full = await gmail<GmailMsg>(tx, userId, `messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`);
  return { id: sent.id, threadId: sent.threadId, messageIdHeader: header(full, "Message-ID") };
}

export async function createGmailDraft(tx: Tx, userId: string, m: { to: string; subject: string; body: string; fromName?: string }) {
  const { email } = await accessToken(tx, userId);
  const raw = buildMime({ from: email, fromName: m.fromName, to: m.to, subject: m.subject, body: m.body });
  return gmail<{ id: string }>(tx, userId, "drafts", { method: "POST", body: JSON.stringify({ message: { raw } }) });
}

export async function listThreadMessages(tx: Tx, userId: string, threadId: string) {
  const t = await gmail<{ messages: GmailMsg[] }>(tx, userId, `threads/${threadId}?format=full`);
  return t.messages ?? [];
}

export async function searchMessages(tx: Tx, userId: string, q: string, max = 25) {
  const list = await gmail<{ messages?: { id: string; threadId: string }[] }>(tx, userId, `messages?q=${encodeURIComponent(q)}&maxResults=${max}`);
  const out: GmailMsg[] = [];
  for (const m of list.messages ?? []) out.push(await gmail<GmailMsg>(tx, userId, `messages/${m.id}?format=full`));
  return out;
}

export async function gmailAccount(tx: Tx, userId: string) {
  return (await accessToken(tx, userId)).email;
}
