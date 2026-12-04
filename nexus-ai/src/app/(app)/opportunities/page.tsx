import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Card, Notice, PageHeader, PriorityBadge, PRIORITY_LABELS, StatusBadge } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { requestPitch } from "@/app/actions/messages";
import type { ScoreFactor } from "@/lib/data";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Opportunities" };

export default async function Opportunities({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const pr = one(sp.priority);
  const rows = await withUser(user.id, (tx) => tx<{ id: string; name: string; score: number; priority: string; status: string; score_breakdown: ScoreFactor[]; category: string | null; chains: string[]; has_pitch: boolean; email: boolean }[]>`
    select p.id, p.name, p.score, p.priority, p.status, p.score_breakdown, p.category, p.chains,
      exists (select 1 from messages m where m.project_id = p.id and m.direction = 'out' and m.status <> 'rejected') as has_pitch,
      exists (select 1 from contacts c where c.project_id = p.id and c.email is not null and not c.opted_out) as email
    from projects p where p.score is not null and not p.archived and (${pr} = '' or p.priority = ${pr}) and p.status not in ('opted_out')
    order by p.score desc limit 200`);
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Opportunities" description="Every researched project is scored 0–100 on seven factors. The score is calculated by transparent rules from the evidence, and the reasons are shown below. Adjust weights in Settings."
        actions={<Link href="/settings#scoring" className="btn-secondary">Scoring preferences</Link>} />
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        {["", "high", "medium", "low", "not_qualified"].map((v) => (
          <Link key={v} href={v ? `/opportunities?priority=${v}` : "/opportunities"} className={`rounded-full px-3 py-1 ${pr === v ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{v ? PRIORITY_LABELS[v] : "All"}</Link>
        ))}
      </div>
      <div className="space-y-3">
        {rows.map((p) => {
          const top = [...p.score_breakdown].sort((a, b) => b.points - a.points);
          return (
            <Card key={p.id}>
              <div className="flex flex-col gap-3 md:flex-row md:items-start">
                <div className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-brand-50 text-xl font-bold tabular-nums text-brand-700">{p.score}</div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/projects/${p.id}`} className="font-semibold text-slate-900 hover:text-brand-700">{p.name}</Link>
                    <PriorityBadge priority={p.priority} /><StatusBadge status={p.status} />
                    <span className="text-xs text-slate-500">{[p.category, ...p.chains.slice(0, 3)].filter(Boolean).join(" · ")}</span>
                  </div>
                  <ul className="mt-2 grid gap-x-6 gap-y-1 text-xs text-slate-600 sm:grid-cols-2">
                    {top.map((f) => <li key={f.key}><span className="font-medium text-slate-700">{f.label} ({f.points}):</span> {f.reason}</li>)}
                  </ul>
                </div>
                {!p.has_pitch && ["qualified", "discovered"].includes(p.status) && p.priority !== "not_qualified" && (
                  <form action={requestPitch} className="flex shrink-0 gap-1">
                    <input type="hidden" name="projectId" value={p.id} />
                    <select name="channel" defaultValue={p.email ? "email" : "x"} className="input w-28 py-1 text-xs"><option value="email">Email</option><option value="x">X DM</option><option value="telegram">Telegram</option><option value="proposal">Proposal</option></select>
                    <SubmitButton className="btn-primary btn-sm">Write pitch</SubmitButton>
                  </form>
                )}
              </div>
            </Card>
          );
        })}
        {!rows.length && <Card><p className="text-sm text-slate-500">No scored projects{pr ? " in this group" : ""} yet.</p></Card>}
      </div>
    </>
  );
}
