import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { env } from "@/lib/env";
import { Badge, Card, Field, Notice, PageHeader, PriorityBadge, StatusBadge } from "@/components/ui";
import { AutoRefresh, SubmitButton } from "@/components/client";
import { addProject, startDiscovery } from "@/app/actions/projects";
import { fmtDate } from "@/lib/time";
import type { SP } from "@/lib/page";

export const metadata = { title: "Discover Projects" };

const SOURCE_INFO = [
  { id: "defillama_listing", label: "DefiLlama new listings", note: "Free, no key. Protocols recently added to DefiLlama." },
  { id: "defillama_raise", label: "DefiLlama funding rounds", note: "DefiLlama now charges for this data, so it usually fails without their paid plan. Off by default. Web search still finds funding news." },
  { id: "web_search", label: "Web search (announcements, TGEs, hiring posts, public X posts)", note: "Needs Tavily or Brave plus an AI provider." },
  { id: "job_boards", label: "Web3 job boards (RSS)", note: "Free. Companies hiring content, video, marketing or community roles." },
];

export default async function DiscoverPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const d = await withUser(user.id, async (tx) => {
    const runs = await tx<{ id: string; status: string; progress: number; progress_note: string; error: string | null; result: { newProjectIds?: string[]; updated?: number; counts?: Record<string, number>; errors?: Record<string, string> } | null; created_at: Date }[]>`
      select id, status, progress, progress_note, error, result, created_at from tasks where type = 'discover' order by created_at desc limit 6`;
    const recent = await tx<{ id: string; name: string; chains: string[]; category: string | null; discovered_via: string; status: string; score: number | null; priority: string | null; created_at: Date; ev: string | null }[]>`
      select p.id, p.name, p.chains, p.category, p.discovered_via, p.status, p.score, p.priority, p.created_at,
        (select e.title from evidence e where e.project_id = p.id order by e.observed_at desc limit 1) as ev
      from projects p where not archived order by p.created_at desc limit 25`;
    const [profile] = await tx<{ interests: string[]; services: { name: string }[] }[]>`select interests, services from profiles`;
    const search = await tx`select 1 from integrations where provider in ('tavily','brave') and status = 'connected'`;
    const ai = await tx`select 1 from integrations where provider in ('anthropic','openai_compat') and status = 'connected'`;
    return { runs, recent, profile, hasSearch: search.length > 0 || !!env.TAVILY_API_KEY || !!env.BRAVE_API_KEY, hasAi: ai.length > 0 || !!env.ANTHROPIC_API_KEY };
  });
  const live = d.runs.some((r) => ["queued", "running"].includes(r.status));
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Discover Projects" description="Search public sources for Web3 projects that could need your services. Each project is stored with the source link, date and evidence, and duplicates are merged automatically."
        actions={<AutoRefresh active={live} />} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="New discovery run" className="lg:col-span-2">
          <form action={startDiscovery} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Blockchains (comma separated)" hint="e.g. Solana, Base, Ethereum"><input name="chains" className="input" placeholder="Solana" /></Field>
              <Field label="Categories" hint="DefiLlama names work best: RWA, Restaking, Prediction Market, Dexs, Lending…"><input name="categories" className="input" placeholder="RWA, Restaking" /></Field>
              <Field label="Project stage"><input name="stages" className="input" placeholder="pre-launch, testnet, early mainnet" /></Field>
              <Field label="Service needed"><input name="services" className="input" placeholder="video, content strategy" /></Field>
              <Field label="Keywords (must appear in the project data)"><input name="keywords" className="input" placeholder="TGE, airdrop, mainnet" /></Field>
              <Field label="Location (optional)"><input name="location" className="input" placeholder="e.g. Africa, Europe" /></Field>
              <Field label="Launched / announced within (days)"><input name="days" type="number" min={1} max={365} defaultValue={60} className="input" /></Field>
              <Field label="Maximum new projects"><input name="limit" type="number" min={1} max={50} defaultValue={15} className="input" /></Field>
            </div>
            <fieldset>
              <legend className="label">Sources</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {SOURCE_INFO.map((s) => {
                  const unavailable = s.id === "web_search" && (!d.hasSearch || !d.hasAi);
                  return (
                    <label key={s.id} className={`flex gap-2 rounded-lg border p-2.5 text-sm ${unavailable ? "border-slate-100 bg-slate-50 text-slate-400" : "border-slate-200"}`}>
                      <input type="checkbox" name="sources" value={s.id} defaultChecked={!unavailable && s.id !== "defillama_raise"} disabled={unavailable} className="mt-0.5" />
                      <span><span className="font-medium">{s.label}</span><span className="block text-xs">{unavailable ? <>Pending configuration: <Link href="/integrations" className="text-brand-700 underline">connect search and AI</Link></> : s.note}</span></span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" name="useInterests" defaultChecked /> If no chain/category is given, use my interests ({d.profile.interests.slice(0, 3).join(", ")}…)</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="pipeline" defaultChecked /> Research and score each new project</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="pitch" /> Also write pitches for qualified ones (for my approval)</label>
            </div>
            <SubmitButton pendingText="Starting…">Start discovery</SubmitButton>
          </form>
        </Card>
        <div className="space-y-6">
          <Card title="Recent runs">
            {d.runs.length ? (
              <ul className="space-y-3 text-sm">
                {d.runs.map((r) => (
                  <li key={r.id} className="rounded-lg border border-slate-100 p-2.5">
                    <div className="flex justify-between"><span className="text-xs text-slate-500">{fmtDate(r.created_at)}</span><Badge tone={r.status === "succeeded" ? "green" : r.status === "failed" ? "red" : "blue"}>{r.status}</Badge></div>
                    {r.status === "running" && <p className="mt-1 text-xs text-slate-600">{r.progress_note}</p>}
                    {r.result && <p className="mt-1">{r.result.newProjectIds?.length ?? 0} new, {r.result.updated ?? 0} already known</p>}
                    {r.result?.counts && <p className="text-xs text-slate-500">{Object.entries(r.result.counts).map(([k, v]) => `${k.replace("_", " ")}: ${v}`).join(" · ")}</p>}
                    {r.result?.errors && Object.entries(r.result.errors).map(([k, v]) => <p key={k} className="text-xs text-amber-700">{k.replace("_", " ")}: {v}</p>)}
                    {r.error && <p className="text-xs text-rose-600">{r.error}</p>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-500">No runs yet.</p>}
          </Card>
          <Card title="Add a project manually">
            <form action={addProject} className="space-y-3">
              <Field label="Project name"><input name="name" required className="input" /></Field>
              <Field label="Website"><input name="website" className="input" placeholder="https://" /></Field>
              <Field label="X handle"><input name="x_handle" className="input" placeholder="@project" /></Field>
              <Field label="Notes"><textarea name="notes" rows={2} className="input" /></Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="research" defaultChecked /> Research it now</label>
              <SubmitButton className="btn-secondary">Add project</SubmitButton>
            </form>
          </Card>
        </div>
      </div>
      <Card title="Recently discovered" className="mt-6" padded={false}>
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>Project</th><th>Evidence</th><th>Source</th><th>Score</th><th>Status</th><th>Found</th></tr></thead>
            <tbody>
              {d.recent.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`/projects/${p.id}`} className="font-medium text-brand-700 hover:underline">{p.name}</Link><div className="text-xs text-slate-500">{[p.category, ...p.chains.slice(0, 3)].filter(Boolean).join(" · ")}</div></td>
                  <td className="max-w-xs text-xs text-slate-600">{p.ev ?? "—"}</td>
                  <td className="text-xs">{p.discovered_via.replace("_", " ")}</td>
                  <td><PriorityBadge priority={p.priority} score={p.score} /></td>
                  <td><StatusBadge status={p.status} /></td>
                  <td className="whitespace-nowrap text-xs text-slate-500">{fmtDate(p.created_at, false)}</td>
                </tr>
              ))}
              {!d.recent.length && <tr><td colSpan={6} className="py-8 text-center text-slate-500">No projects yet. Start a discovery run above.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
