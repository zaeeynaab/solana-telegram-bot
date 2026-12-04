import { NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { sqlAdmin, withUser } from "@/lib/db";
import { randomToken } from "@/lib/crypto";
import { env } from "@/lib/env";
import { gmailAuthUrl, googleApp } from "@/lib/channels/gmail";

export async function GET() {
  const user = await getUser();
  if (!user) return NextResponse.redirect(`${env.APP_URL}/login`);
  const app = await withUser(user.id, (tx) => googleApp(tx, user.id));
  if (!app) return NextResponse.redirect(`${env.APP_URL}/integrations?err=${encodeURIComponent("Add your Google OAuth client first.")}`);
  const state = randomToken(24);
  await sqlAdmin()`delete from oauth_states where created_at < now() - interval '1 hour'`;
  await sqlAdmin()`insert into oauth_states (state, user_id, provider) values (${state}, ${user.id}, 'gmail')`;
  return NextResponse.redirect(gmailAuthUrl(app.clientId, state));
}
