"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { back, str } from "@/lib/action";
import { getIntegration, saveIntegration, PROVIDERS, type Provider } from "@/lib/integrations";
import { testAiConfig } from "@/lib/ai";
import { webSearch } from "@/lib/sources/search";
import { tgCall } from "@/lib/channels/telegram";
import { verifyWhatsApp } from "@/lib/channels/whatsapp";
import { randomToken } from "@/lib/crypto";
import { fetchJobFeed } from "@/lib/sources/jobs";
import { DEFAULT_JOB_FEEDS } from "@/lib/sources/jobs";
import { CLAUDE_MODELS } from "@/lib/ai/models";

const P = "/integrations";

export async function connectProvider(fd: FormData) {
  const user = await requireUser();
  const provider = str(fd, "provider") as Provider;
  if (!PROVIDERS.includes(provider)) back(P, "Unknown integration.", true);
  let message = "";
  let failure = "";
  try {
    if (provider === "anthropic") {
      const apiKey = str(fd, "apiKey");
      if (!apiKey.startsWith("sk-ant-")) throw new Error("That does not look like a Claude API key (it should start with sk-ant-).");
      const model = await testAiConfig({ provider: "anthropic", apiKey, model: CLAUDE_MODELS[CLAUDE_MODELS.length - 1].id });
      await withUser(user.id, (tx) => saveIntegration(tx, user.id, "anthropic", { status: "connected", account_label: `Key ending ${apiKey.slice(-4)}`, secrets: { apiKey } }));
      message = `Claude API key works (tested with ${model}).`;
    } else if (provider === "openai_compat") {
      const baseUrl = str(fd, "baseUrl").replace(/\/$/, ""), model = str(fd, "model"), apiKey = str(fd, "apiKey");
      if (!/^https?:\/\//.test(baseUrl) || !model) throw new Error("Enter the provider's base URL and a model name.");
      await testAiConfig({ provider: "openai_compat", apiKey, baseUrl, model });
      await withUser(user.id, (tx) => saveIntegration(tx, user.id, "openai_compat", { status: "connected", account_label: `${new URL(baseUrl).hostname} · ${model}`, config: { baseUrl, model }, secrets: { apiKey } }));
      message = "AI provider works.";
    } else if (provider === "tavily" || provider === "brave") {
      const apiKey = str(fd, "apiKey");
      const r = await webSearch({ provider, apiKey }, "Solana DeFi project launch", { max: 3 });
      await withUser(user.id, (tx) => saveIntegration(tx, user.id, provider, { status: "connected", account_label: `Key ending ${apiKey.slice(-4)}`, secrets: { apiKey } }));
      message = `Search works (${r.length} test results).`;
    } else if (provider === "telegram") {
      const botToken = str(fd, "botToken");
      const me = await tgCall<{ username: string; first_name: string }>(botToken, "getMe");
      await tgCall(botToken, "deleteWebhook", { drop_pending_updates: false }); // NEXUS reads updates by polling
      await withUser(user.id, (tx) => saveIntegration(tx, user.id, "telegram", { status: "connected", account_label: `@${me.username}`, config: { botUsername: me.username }, secrets: { botToken } }));
      message = `Telegram bot @${me.username} connected.`;
    } else if (provider === "whatsapp") {
      const accessToken = str(fd, "accessToken"), phoneNumberId = str(fd, "phoneNumberId"), wabaId = str(fd, "wabaId"), appSecret = str(fd, "appSecret");
      const graphVersion = str(fd, "graphVersion") || "v23.0", templateLanguage = str(fd, "templateLanguage") || "en";
      if (!/^\d+$/.test(phoneNumberId) || !/^\d+$/.test(wabaId)) throw new Error("Phone number ID and WhatsApp Business Account ID are numbers from Meta's WhatsApp > API Setup page.");
      const info = await verifyWhatsApp(accessToken, phoneNumberId, graphVersion);
      const existing = await withUser(user.id, (tx) => getIntegration(tx, user.id, "whatsapp"));
      const verifyToken = (existing?.config.verifyToken as string) || randomToken(18);
      await withUser(user.id, (tx) => saveIntegration(tx, user.id, "whatsapp", {
        status: "connected", account_label: `${info.verified_name} (${info.display_phone_number})`,
        config: { phoneNumberId, wabaId, graphVersion, templateLanguage, verifyToken }, secrets: { accessToken, appSecret },
      }));
      message = "WhatsApp Business number verified. Finish by registering the webhook shown on this page.";
    } else if (provider === "gmail") {
      const clientId = str(fd, "clientId"), clientSecret = str(fd, "clientSecret");
      if (!clientId.endsWith(".apps.googleusercontent.com") || !clientSecret) throw new Error("Paste the OAuth Client ID (ends with .apps.googleusercontent.com) and Client secret.");
      await withUser(user.id, (tx) => saveIntegration(tx, user.id, "gmail", { status: "disconnected", config: { clientId }, secrets: { clientSecret } }));
      message = "Google OAuth client saved. Now click 'Connect Gmail'.";
    }
    await withUser(user.id, (tx) => logActivity(tx, user.id, "user", "integration_connected", { details: { provider } }));
  } catch (e) {
    failure = (e as Error).message;
  }
  revalidatePath(P);
  if (failure) back(P, `Could not connect: ${failure}`, true);
  back(P, message);
}

export async function disconnectProvider(fd: FormData) {
  const user = await requireUser();
  const provider = str(fd, "provider") as Provider;
  await withUser(user.id, async (tx) => {
    const i = await getIntegration(tx, user.id, provider);
    if (provider === "gmail" && i?.secrets.refreshToken) {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(i.secrets.refreshToken)}`, { method: "POST" }).catch(() => null);
    }
    await tx`delete from integrations where provider = ${provider}`;
    await logActivity(tx, user.id, "user", "integration_disconnected", { details: { provider } });
  });
  revalidatePath(P);
  back(P, "Disconnected and stored credentials deleted.");
}

export async function testJobFeeds() {
  const user = await requireUser();
  const feeds = await withUser(user.id, async (tx) => (await tx<{ job_feeds: string[] }[]>`select job_feeds from settings`)[0].job_feeds);
  const results: string[] = [];
  for (const f of feeds.length ? feeds : DEFAULT_JOB_FEEDS) {
    try { results.push(`${new URL(f).hostname}: ${(await fetchJobFeed(f)).length} posts`); } catch (e) { results.push(`${new URL(f).hostname}: failed (${(e as Error).message.slice(0, 80)})`); }
  }
  back("/settings#sources", results.join(" · "), results.every((r) => r.includes("failed")));
}
