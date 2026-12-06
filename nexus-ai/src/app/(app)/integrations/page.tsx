import type { ReactNode } from "react";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { env } from "@/lib/env";
import { Badge, Card, ExternalLink, Notice, PageHeader } from "@/components/ui";
import { CopyButton, SubmitButton } from "@/components/client";
import { connectProvider, disconnectProvider } from "@/app/actions/integrations";
import { gmailRedirectUri } from "@/lib/channels/gmail";
import { fmtDate } from "@/lib/time";
import type { SP } from "@/lib/page";

export const metadata = { title: "Integrations" };

type Row = { provider: string; status: string; account_label: string; config: Record<string, string>; last_error: string | null; connected_at: Date | null };

function Status({ row, envFallback }: { row?: Row; envFallback?: boolean }) {
  if (row?.status === "connected") return <Badge tone="green">Connected</Badge>;
  if (row?.status === "error") return <Badge tone="red">Needs attention</Badge>;
  if (envFallback) return <Badge tone="blue">Using server key</Badge>;
  return <Badge tone="amber">Pending configuration</Badge>;
}

function Section({ title, row, envFallback, why, cost, free, without, children }: { title: string; row?: Row; envFallback?: boolean; why: ReactNode; cost: ReactNode; free: ReactNode; without: ReactNode; children: ReactNode }) {
  return (
    <Card title={title} actions={<Status row={row} envFallback={envFallback} />}>
      <dl className="mb-4 grid gap-x-4 gap-y-1.5 text-xs text-slate-600 sm:grid-cols-[120px_1fr]">
        <dt className="font-semibold text-slate-700">Why</dt><dd className="min-w-0 break-words [&_code]:break-all">{why}</dd>
        <dt className="font-semibold text-slate-700">Cost</dt><dd className="min-w-0 break-words [&_code]:break-all">{cost}</dd>
        <dt className="font-semibold text-slate-700">Free option</dt><dd className="min-w-0 break-words [&_code]:break-all">{free}</dd>
        <dt className="font-semibold text-slate-700">Without it</dt><dd className="min-w-0 break-words [&_code]:break-all">{without}</dd>
      </dl>
      {row?.status === "connected" && row.account_label && <p className="mb-3 break-all text-xs text-emerald-700">Connected: {row.account_label}</p>}
      {row?.last_error && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{row.last_error}</p>}
      {children}
      {row && (
        <form action={disconnectProvider} className="mt-3 border-t border-slate-100 pt-3">
          <input type="hidden" name="provider" value={row.provider} />
          <SubmitButton className="btn-ghost btn-sm text-rose-600" confirm="Disconnect and delete the stored credentials?">Disconnect</SubmitButton>
          {row.connected_at && <span className="ml-2 text-xs text-slate-500">since {fmtDate(row.connected_at, false)}</span>}
        </form>
      )}
    </Card>
  );
}

const Secret = ({ name, placeholder }: { name: string; placeholder: string }) => <input name={name} type="password" autoComplete="off" required className="input" placeholder={placeholder} />;

export default async function Integrations({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const rows = await withUser(user.id, (tx) => tx<Row[]>`select provider, status, account_label, config, last_error, connected_at from integrations`);
  const get = (p: string) => rows.find((r) => r.provider === p);
  const gmail = get("gmail");
  const wa = get("whatsapp");
  const waWebhook = `${env.APP_URL}/api/webhooks/whatsapp`;
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Integrations" description="Keys and tokens are encrypted before they are stored and are only used on the server. They never reach your browser after saving. Every paid service below is optional: here is what it costs and what happens without it." />
      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Claude (Anthropic API)" row={get("anthropic")} envFallback={!!env.ANTHROPIC_API_KEY}
          why="Understands your instructions, analyses research, writes pitches and replies, classifies responses."
          cost={<>Pay-as-you-go, separate from your Claude Pro plan (Pro does not include API credits). Rough guide per project researched + pitched: about $0.15 with Opus 5.5, $0.08 with Sonnet 5.5, under $0.01 with Haiku 5.5. Choose the model in Settings; spending shows in Analytics. Set a monthly spend limit in the Claude Console.</>}
          free="Use the free “OpenAI-compatible” option below instead (e.g. Google Gemini free tier)."
          without="Discovery from DefiLlama and job boards, facts-only research, scoring and the basic command parser still work. Pitches, AI analysis and reply suggestions do not.">
          <form action={connectProvider} className="flex gap-2"><input type="hidden" name="provider" value="anthropic" /><Secret name="apiKey" placeholder="sk-ant-…" /><SubmitButton pendingText="Testing…">Save &amp; test</SubmitButton></form>
          <p className="mt-2 text-xs text-slate-500">Get a key: <ExternalLink href="https://platform.claude.com">platform.claude.com</ExternalLink> → sign in → API keys → Create key.</p>
        </Section>

        <Section title="Free / alternative AI (OpenAI-compatible)" row={get("openai_compat")}
          why="Alternative AI provider. Used only if no Claude key is connected."
          cost="Depends on provider. Google Gemini and Groq offer free tiers; Ollama runs free on your own computer."
          free={<>Gemini: base URL <code>https://generativelanguage.googleapis.com/v1beta/openai</code>, model e.g. <code>gemini-3.5-flash-lite</code>, key from aistudio.google.com. Note: free tiers may use your prompts to improve their models.</>}
          without="Same as without Claude.">
          <form action={connectProvider} className="grid gap-2 sm:grid-cols-2">
            <input type="hidden" name="provider" value="openai_compat" />
            <input name="baseUrl" required className="input" placeholder="Base URL" defaultValue={get("openai_compat")?.config.baseUrl ?? ""} />
            <input name="model" required className="input" placeholder="Model name" defaultValue={get("openai_compat")?.config.model ?? ""} />
            <input name="apiKey" type="password" autoComplete="off" className="input" placeholder="API key (blank for Ollama)" />
            <SubmitButton pendingText="Testing…">Save &amp; test</SubmitButton>
          </form>
        </Section>

        <Section title="Web search: Tavily (recommended) or Brave" row={get("tavily") ?? get("brave")} envFallback={!!(env.TAVILY_API_KEY || env.BRAVE_API_KEY)}
          why="Finds announcements, TGEs, hiring posts and public X posts across the web; finds recent news during research."
          cost="Tavily: 1,000 free searches per month (about 4 per discovery query set + 1 per project researched). Paid plans only if you need more. Brave: check its current plans."
          free="Tavily's free tier is enough for a few discovery runs a day."
          without="Discovery uses DefiLlama and job boards only; research uses the project website and DefiLlama.">
          <form action={connectProvider} className="flex flex-wrap gap-2">
            <select name="provider" className="input w-32"><option value="tavily">Tavily</option><option value="brave">Brave</option></select>
            <div className="min-w-48 flex-1"><Secret name="apiKey" placeholder="API key" /></div><SubmitButton pendingText="Testing…">Save &amp; test</SubmitButton>
          </form>
          <p className="mt-2 text-xs text-slate-500">Tavily key: <ExternalLink href="https://app.tavily.com">app.tavily.com</ExternalLink> (sign up → copy API key).</p>
        </Section>

        <Section title="Gmail" row={gmail}
          why="Sends approved emails from your own address, saves drafts, reads replies in those threads, and links replies to prospects."
          cost="Free. Uses Google's official OAuth and Gmail API."
          free="Yes, free."
          without="Copy email pitches and send them yourself, then click “Mark as sent”. Replies would need to be logged manually.">
          {gmail?.status === "connected" ? <p className="text-sm text-emerald-700">Connected as {gmail.account_label}.</p> : (env.GOOGLE_CLIENT_ID || gmail?.config.clientId) ? (
            <a href="/api/integrations/gmail/connect" className="btn-primary">Connect Gmail</a>
          ) : (
            <form action={connectProvider} className="space-y-2">
              <input type="hidden" name="provider" value="gmail" />
              <ol className="ml-4 list-decimal space-y-1 text-xs text-slate-600">
                <li>Open <ExternalLink href="https://console.cloud.google.com">console.cloud.google.com</ExternalLink>, create a project, enable the <b>Gmail API</b>.</li>
                <li>OAuth consent screen: External, add your Gmail address as a <b>test user</b>.</li>
                <li>Credentials → Create OAuth client ID → <b>Web application</b>. Authorised redirect URI: <code className="break-all">{gmailRedirectUri()}</code> <CopyButton text={gmailRedirectUri()} /></li>
                <li>Paste the Client ID and Client secret here.</li>
              </ol>
              <input name="clientId" required className="input" placeholder="Client ID (….apps.googleusercontent.com)" />
              <Secret name="clientSecret" placeholder="Client secret" />
              <SubmitButton>Save OAuth client</SubmitButton>
            </form>
          )}
          {gmail?.config.clientId && gmail.status !== "connected" && <p className="mt-2 text-xs text-slate-500">OAuth client saved. Click Connect Gmail and allow both permissions.</p>}
          <p className="mt-2 text-xs text-amber-800">Note: while your Google app is in “Testing” mode, Google ends the connection every 7 days and you reconnect with one click. Removing that limit requires Google verification of the app.</p>
        </Section>

        <Section title="Telegram (official Bot API)" row={get("telegram")}
          why="Lets prospects who start a chat with your bot message you, and lets you reply from NEXUS."
          cost="Free."
          free="Yes, free."
          without="No Telegram conversations in the inbox.">
          <p className="mb-2 text-xs text-slate-600">Telegram bots cannot message people first. NEXUS creates a personal invite link per contact (on the project page) that you can include in an email; once they tap Start, the chat appears in your inbox. The bot tells people it is automated.</p>
          <form action={connectProvider} className="flex gap-2"><input type="hidden" name="provider" value="telegram" /><Secret name="botToken" placeholder="Bot token from @BotFather" /><SubmitButton pendingText="Testing…">Save &amp; test</SubmitButton></form>
          <p className="mt-2 text-xs text-slate-500">In Telegram, message @BotFather → /newbot → choose a name → copy the token.</p>
        </Section>

        <Section title="WhatsApp Business Platform (Cloud API)" row={wa}
          why="Messages contacts who opted in to WhatsApp, receives their replies, and lets you answer within WhatsApp's 24-hour service window."
          cost="Meta charges per business-initiated (template) message, priced by country; replies within 24 hours of the customer's message are free. Requires a Meta Business account and a phone number not used in the regular WhatsApp app."
          free="Meta's free test number can message up to 5 verified recipients for testing."
          without="WhatsApp pitches can still be generated and copied, then sent by you and marked as sent.">
          <form action={connectProvider} className="grid gap-2 sm:grid-cols-2">
            <input type="hidden" name="provider" value="whatsapp" />
            <input name="phoneNumberId" required className="input" placeholder="Phone number ID" defaultValue={wa?.config.phoneNumberId ?? ""} />
            <input name="wabaId" required className="input" placeholder="WhatsApp Business Account ID" defaultValue={wa?.config.wabaId ?? ""} />
            <Secret name="accessToken" placeholder="Permanent access token (System User)" />
            <Secret name="appSecret" placeholder="Meta app secret (for webhook signatures)" />
            <input name="templateLanguage" className="input" placeholder="Template language (default en)" defaultValue={wa?.config.templateLanguage ?? ""} />
            <input name="graphVersion" className="input" placeholder="Graph API version (default v23.0)" defaultValue={wa?.config.graphVersion ?? ""} />
            <SubmitButton pendingText="Verifying…">Save &amp; verify</SubmitButton>
          </form>
          {wa?.config.verifyToken && (
            <div className="mt-3 space-y-1 rounded-lg bg-slate-50 p-3 text-xs">
              <p className="font-semibold">Register this webhook in your Meta app (WhatsApp → Configuration), subscribe to “messages”:</p>
              <p>Callback URL: <code className="break-all">{waWebhook}</code> <CopyButton text={waWebhook} /></p>
              <p>Verify token: <code className="break-all">{wa.config.verifyToken}</code> <CopyButton text={wa.config.verifyToken} /></p>
              {!env.APP_URL.startsWith("https://") && <p className="text-amber-700">Meta requires a public HTTPS address. This works once NEXUS is deployed.</p>}
            </div>
          )}
        </Section>

        <Section title="X (Twitter)"
          why="X DMs are often the best way to reach Web3 founders."
          cost="X API access is a paid product with changing tiers. Sending DMs via the API needs paid access."
          free="Manual sending: NEXUS writes the DM, you copy it, open their profile from the button, send it, and click “Mark as sent”. Follow-ups and the CRM still track it."
          without="This is how X works in NEXUS today.">
          <p className="text-xs text-slate-600"><b>Why sending is manual:</b> X's developer rules prohibit automated, unsolicited bulk DMs, and NEXUS will not bypass platform rules. Discovery already finds public X posts through web search. A proper integration point exists in the code (channel “x”) if X access and policy later allow approved, user-initiated sending.</p>
        </Section>
      </div>
    </>
  );
}
