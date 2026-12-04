import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Badge, Card, Notice, PageHeader, PriorityBadge, StatusBadge } from "@/components/ui";
import { AutoRefresh, SubmitButton } from "@/components/client";
import { bulkResearch } from "@/app/actions/projects";
import { fmtDate } from "@/lib/time";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Project Research" };

export default async function ResearchPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const filter = one(sp.filter) || "all";
  const q = one(sp.q).toLowerCase();
  const rows = await withUser(user.id, (tx) => tx<{ id: string; name: string; website: string | null; status: string; score: number | null; priority: string | null; researched_at: Date | null; generated_by: string | null; sources: number | null; running: boolean; archived: boolean }[]>`
    select p.id, p.name, p.website, p.status, p.score, p.priority, p.archived, r.created_at as researched_at, r.report->>'generated_by' as generated_by, jsonb_array_length(r.sources) as sources,
      exists (select 1 from tasks t where t.status in ('queued','running') and t.params->>'projectId' = p.id::text) as running
    from projects p left join lateral (select * from research_reports rr where rr.project_id = p.id order by rr.created_at desc limit 1) r on true
    where (${filter} = 'archived') = p.archived
      and (${filter} not in ('pending','done') or (${filter} = 'pending') = (r.id is null))
      and (${q} = '' or lower(p.name) like ${"%" + q + "%"})
    order by running desc, coalesce(r.created_at, p.created_at) desc limit 200`);
  const live = rows.some((r) => r.running);
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Project Research" description="Each project gets a research report built from its official website, DefiLlama, recent news and the evidence found at discovery. Facts are labelled verified, assumption or unknown, with links."
        actions={<AutoRefresh active={live} />} />
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {[["all", "All"], ["pending", "Not researched"], ["done", "Researched"], ["archived", "Archived"]].map(([v, l]) => (
          <Link key={v} href={`/research?filter=${v}`} className={`rounded-full px-3 py-1 ${filter === v ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l}</Link>
        ))}
        <form className="ml-auto"><input type="hidden" name="filter" value={filter} /><input name="q" defaultValue={q} placeholder="Search projects" className="input w-56" /></form>
      </div>
      <form action={bulkResearch}>
        <Card padded={false} title={`${rows.length} project(s)`} actions={<SubmitButton className="btn-primary btn-sm">Research selected</SubmitButton>}>
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th className="w-8"></th><th>Project</th><th>Research</th><th>Score</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td><input type="checkbox" name="projectIds" value={p.id} aria-label={`Select ${p.name}`} /></td>
                    <td><Link href={`/projects/${p.id}`} className="font-medium text-brand-700 hover:underline">{p.name}</Link><div className="text-xs text-slate-500">{p.website ?? "no website yet"}</div></td>
                    <td className="text-xs">
                      {p.running ? <Badge tone="blue">Running…</Badge> : p.researched_at ? <>{fmtDate(p.researched_at)}<div className="text-slate-500">{p.sources} sources · {p.generated_by === "ai" ? "AI analysis" : "facts only"}</div></> : <span className="text-slate-400">Not researched</span>}
                    </td>
                    <td><PriorityBadge priority={p.priority} score={p.score} /></td>
                    <td><StatusBadge status={p.status} /></td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={5} className="py-8 text-center text-slate-500">No projects here.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      </form>
    </>
  );
}
