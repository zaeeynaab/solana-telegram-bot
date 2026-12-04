import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { env } from "@/lib/env";
import { Card, Empty, Notice, PageHeader, PriorityBadge, Stat, StatusBadge } from "@/components/ui";
import { ActivityList } from "@/components/activity";
import { fmtDate } from "@/lib/time";
import type { SP } from "@/lib/page";

export const metadata = { title: "Dashboard" };

export default async function Dashboard({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const d = await withUser(user.id, async (tx) => {
    const [c] = await tx<Record<string, number>[]>`select
      (select count(*)::int from projects where not archived) as discovered,
      (select count(*)::int from projects where priority in ('high','medium')) as qualified,
      (select count(*)::int from messages where status = 'awaiting_approval') as approvals,
      (select count(*)::int from messages where direction = 'out' and status in ('sent','manual_sent') and sent_at > now() - interval '30 days') as sent30,
      (select count(*)::int from messages where direction = 'in' and received_at > now() - interval '30 days') as replies30,
      (select count(*)::int from projects where status = 'client_acquired') as clients`;
    const integrations = await tx<{ provider: string; status: string }[]>`select provider, status from integrations`;
    const [profile] = await tx<{ services: unknown[]; bio: string; signature: string }[]>`select services, bio, signature from profiles`;
    const [{ portfolio }] = await tx<{ portfolio: number }[]>`select count(*)::int as portfolio from portfolio_items`;
    const approvals = await tx<{ id: string; subject: string; body: string; channel: string; name: string | null; kind: string }[]>`
      select m.id, m.subject, m.body, m.channel, m.kind, p.name from messages m left join projects p on p.id = m.project_id where m.status = 'awaiting_approval' order by m.created_at desc limit 5`;
    const replies = await tx<{ id: string; body: string; classification: string | null; name: string | null; conversation_id: string; received_at: Date }[]>`
      select m.id, m.body, m.classification, p.name, m.conversation_id, m.received_at from messages m left join projects p on p.id = m.project_id where m.direction = 'in' order by m.received_at desc limit 5`;
    const top = await tx<{ id: string; name: string; score: number; priority: string; status: string }[]>`select id, name, score, priority, status from projects where score is not null and not archived and status not in ('rejected','opted_out') order by score desc limit 6`;
    const activity = await tx<{ id: number; actor: string; action: string; details: Record<string, unknown>; created_at: Date }[]>`select id, actor, action, details, created_at from activity_log order by id desc limit 12`;
    return { c, integrations, profile, portfolio, approvals, replies, top, activity };
  });
  const has = (p: string) => d.integrations.some((i) => i.provider === p && i.status === "connected");
  const checklist = [
    { done: has("anthropic") || has("openai_compat") || !!env.ANTHROPIC_API_KEY, label: "Connect an AI provider (Claude, or a free OpenAI-compatible one)", href: "/integrations" },
    { done: has("tavily") || has("brave") || !!env.TAVILY_API_KEY || !!env.BRAVE_API_KEY, label: "Connect web search (Tavily free tier recommended)", href: "/integrations" },
    { done: has("gmail"), label: "Connect Gmail to send and receive email", href: "/integrations" },
    { done: !!d.profile?.signature, label: "Add your email signature and review your profile", href: "/profile" },
    { done: d.portfolio > 0, label: "Add portfolio links or files (pitches can only reference what you add)", href: "/profile#portfolio" },
  ];
  const pending = checklist.filter((c) => !c.done);
  return (
    <>
      <Notice params={sp} />
      <PageHeader title={`Welcome back${user.name ? `, ${user.name.split(" ")[0]}` : ""}`} description="Your client acquisition pipeline at a glance. Every number here comes from your recorded data."
        actions={<Link href="/command" className="btn-primary">Give NEXUS an instruction</Link>} />
      {pending.length > 0 && (
        <Card title={`Finish setting up (${checklist.length - pending.length}/${checklist.length})`} className="mb-6">
          <ul className="space-y-2 text-sm">
            {checklist.map((c) => (
              <li key={c.label} className="flex items-center gap-2">
                <span className={`grid h-5 w-5 place-items-center rounded-full text-xs ${c.done ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-400"}`}>{c.done ? "✓" : "•"}</span>
                {c.done ? <span className="text-slate-500 line-through">{c.label}</span> : <Link href={c.href} className="text-brand-700 hover:underline">{c.label}</Link>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Projects discovered" value={d.c.discovered} href="/research" />
        <Stat label="Qualified (high/medium)" value={d.c.qualified} href="/opportunities" />
        <Stat label="Awaiting your approval" value={d.c.approvals} href="/pitches" />
        <Stat label="Messages sent (30 days)" value={d.c.sent30} href="/campaigns" />
        <Stat label="Replies (30 days)" value={d.c.replies30} href="/inbox" />
        <Stat label="Clients acquired" value={d.c.clients} href="/contacts?status=client_acquired" />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Awaiting your approval" actions={<Link href="/pitches" className="text-xs text-brand-700 hover:underline">Open queue</Link>}>
          {d.approvals.length ? (
            <ul className="divide-y divide-slate-100">
              {d.approvals.map((m) => (
                <li key={m.id} className="py-2 text-sm">
                  <Link href={`/pitches#m-${m.id}`} className="font-medium text-slate-800 hover:text-brand-700">{m.name ?? "Reply"} · {m.channel}{m.kind !== "pitch" ? ` ${m.kind}` : ""}</Link>
                  <p className="line-clamp-2 text-slate-500">{m.subject || m.body}</p>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-500">Nothing waiting. New pitches appear here for review.</p>}
        </Card>
        <Card title="Latest replies" actions={<Link href="/inbox" className="text-xs text-brand-700 hover:underline">Open inbox</Link>}>
          {d.replies.length ? (
            <ul className="divide-y divide-slate-100">
              {d.replies.map((m) => (
                <li key={m.id} className="py-2 text-sm">
                  <Link href={`/inbox?c=${m.conversation_id}`} className="font-medium text-slate-800 hover:text-brand-700">{m.name ?? "Unknown project"}</Link>
                  <span className="ml-2 text-xs text-slate-500">{m.classification?.replace("_", " ")} · {fmtDate(m.received_at)}</span>
                  <p className="line-clamp-2 text-slate-500">{m.body}</p>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-500">No replies yet.</p>}
        </Card>
        <Card title="Top opportunities" actions={<Link href="/opportunities" className="text-xs text-brand-700 hover:underline">All opportunities</Link>}>
          {d.top.length ? (
            <ul className="divide-y divide-slate-100">
              {d.top.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <Link href={`/projects/${p.id}`} className="font-medium text-slate-800 hover:text-brand-700">{p.name}</Link>
                  <span className="flex gap-1"><PriorityBadge priority={p.priority} score={p.score} /><StatusBadge status={p.status} /></span>
                </li>
              ))}
            </ul>
          ) : <Empty title="No scored projects yet">Ask the Command Center to find projects, or use Discover.</Empty>}
        </Card>
        <Card title="What NEXUS has been doing" actions={<Link href="/activity" className="text-xs text-brand-700 hover:underline">Full activity log</Link>}>
          <ActivityList items={d.activity} />
        </Card>
      </div>
    </>
  );
}
