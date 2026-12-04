import { NextResponse, type NextRequest } from "next/server";
import { getUser } from "@/lib/auth";
import { sqlAdmin, withUser } from "@/lib/db";
import { env } from "@/lib/env";
import { logActivity } from "@/lib/activity";
import { saveIntegration } from "@/lib/integrations";
import { exchangeCode, gmailProfile, googleApp, GMAIL_SCOPES } from "@/lib/channels/gmail";

const fail = (msg: string) => NextResponse.redirect(`${env.APP_URL}/integrations?err=${encodeURIComponent(msg)}`);

export async function GET(req: NextRequest) {
  const user = await getUser();
  if (!user) return NextResponse.redirect(`${env.APP_URL}/login`);
  const q = req.nextUrl.searchParams;
  if (q.get("error")) return fail(`Google sign-in was cancelled (${q.get("error")}).`);
  const [st] = await sqlAdmin()<{ user_id: string }[]>`delete from oauth_states where state = ${q.get("state") ?? ""} and provider = 'gmail' and created_at > now() - interval '15 minutes' returning user_id`;
  if (!st || st.user_id !== user.id) return fail("The sign-in link expired or did not match. Please try again.");
  try {
    const app = await withUser(user.id, (tx) => googleApp(tx, user.id));
    if (!app) return fail("Google OAuth client is not configured.");
    const tokens = await exchangeCode(app, q.get("code") ?? "");
    const granted = (tokens.scope ?? "").split(" ");
    if (!GMAIL_SCOPES.every((s) => granted.includes(s))) return fail("Please allow both Gmail permissions (send/drafts and read) when connecting.");
    if (!tokens.refresh_token) return fail("Google did not return a long-lived token. Remove NEXUS AI from your Google account's third-party access, then connect again.");
    const profile = await gmailProfile(tokens.access_token!);
    await withUser(user.id, async (tx) => {
      const existing = await tx<{ config: Record<string, string>; secrets_enc: string | null }[]>`select config, secrets_enc from integrations where provider = 'gmail'`;
      const { decryptJson } = await import("@/lib/crypto");
      const prevSecrets = decryptJson<Record<string, string>>(existing[0]?.secrets_enc) ?? {};
      await saveIntegration(tx, user.id, "gmail", {
        status: "connected", account_label: profile.emailAddress, config: existing[0]?.config ?? {},
        secrets: { ...prevSecrets, refreshToken: tokens.refresh_token!, accessToken: tokens.access_token!, expiresAt: String(Date.now() + (tokens.expires_in ?? 3600) * 1000) },
      });
      await logActivity(tx, user.id, "user", "integration_connected", { details: { provider: "gmail", account: profile.emailAddress } });
    });
    return NextResponse.redirect(`${env.APP_URL}/integrations?ok=${encodeURIComponent(`Gmail connected: ${profile.emailAddress}`)}`);
  } catch (e) {
    return fail((e as Error).message);
  }
}
