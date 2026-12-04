import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Badge, Card, Notice, PageHeader, PriorityBadge, STATUS_LABELS, StatusBadge } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { quickStatus } from "@/app/actions/projects";
import { fmtDate } from "@/lib/time";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Contacts" };

export default async function Contacts({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const status = one(sp.status);
  const q = one(sp.q).toLowerCase();
  const view = one(sp.view) || "prospects";
  const d = await withUser(user.id, async (tx) => {
    const prospects = await tx<{ id: string; name: string; website: string | null; status: string; score: number | null; priority: string | null; last_contacted_at: Date | null; next_followup_at: Date | null; contact: string | null; role: string | null; email: string | null; x_handle: string | null; notes: string; pitches: number; replies: number }[]>`
      select p.id, p.name, p.website, p.status, p.score, p.priority, p.last_contacted_at, p.next_followup_at, p.notes, p.x_handle,
        c.name as contact, c.role, c.email,
        (select count(*)::int from messages m where m.project_id = p.id and m.direction = 'out' and m.status in ('sent','manual_sent')) as pitches,
        (select count(*)::int from messages m where m.project_id = p.id and m.direction = 'in') as replies
      from projects p left join lateral (select * from contacts c where c.project_id = p.id order by (c.email is null), c.created_at limit 1) c on true
      where not p.archived and (${status} = '' or p.status = ${status}) and (${q} = '' or lower(p.name) like ${"%" + q + "%"} or lower(coalesce(c.email,'')) like ${"%" + q + "%"})
      order by p.updated_at desc limit 300`;
    const people = view === "people" ? await tx<{ id: string; name: string; role: string; email: string | null; x_handle: string | null; telegram_username: string | null; telegram_chat_id: string | null; whatsapp_number: string | null; opted_out: boolean; project_id: string | null; project: string | null }[]>`
      select c.id, c.name, c.role, c.email, c.x_handle, c.telegram_username, c.telegram_chat_id::text, c.whatsapp_number, c.opted_out, c.project_id, p.name as project
      from contacts c left join projects p on p.id = c.project_id where (${q} = '' or lower(coalesce(c.name,'') || ' ' || coalesce(c.email,'') || ' ' || coalesce(p.name,'')) like ${"%" + q + "%"}) order by c.created_at desc limit 300` : [];
    const counts = await tx<{ status: string; n: number }[]>`select status, count(*)::int as n from projects where not archived group by status`;
    return { prospects, people, counts };
  });
  const count = (s: string) => d.counts.find((c) => c.status === s)?.n ?? 0;
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Contacts" description="Your built-in CRM. Every prospect, its contact, score, pitch and reply counts, and pipeline status. Change a status here or open a project for full detail." />
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <Link href="/contacts" className={`rounded-full px-3 py-1 ${view === "prospects" ? "bg-ink-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>Prospects</Link>
        <Link href="/contacts?view=people" className={`rounded-full px-3 py-1 ${view === "people" ? "bg-ink-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>People</Link>
        <form className="ml-auto"><input type="hidden" name="view" value={view} />{status && <input type="hidden" name="status" value={status} />}<input name="q" defaultValue={q} placeholder="Search name or email" className="input w-56" /></form>
      </div>
      {view === "prospects" ? (
        <>
          <div className="mb-4 flex flex-wrap gap-1.5 text-xs">
            <Link href="/contacts" className={`rounded-full px-2.5 py-1 ${!status ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>All</Link>
            {Object.entries(STATUS_LABELS).map(([v, l]) => <Link key={v} href={`/contacts?status=${v}`} className={`rounded-full px-2.5 py-1 ${status === v ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l} ({count(v)})</Link>)}
          </div>
          <Card padded={false}>
            <div className="overflow-x-auto">
              <table className="table">
                <thead><tr><th>Project</th><th>Contact</th><th>Score</th><th>Sent / replies</th><th>Last contacted</th><th>Next follow-up</th><th>Status</th></tr></thead>
                <tbody>
                  {d.prospects.map((p) => (
                    <tr key={p.id}>
                      <td><Link href={`/projects/${p.id}`} className="font-medium text-brand-700 hover:underline">{p.name}</Link>{p.notes && <div className="line-clamp-1 max-w-[220px] text-xs text-slate-500">{p.notes}</div>}</td>
                      <td className="text-xs">{p.contact && <div className="font-medium text-slate-700">{p.contact}{p.role ? ` · ${p.role}` : ""}</div>}{p.email && <div>{p.email}</div>}{p.x_handle && <div>@{p.x_handle}</div>}{!p.email && !p.contact && !p.x_handle && <span className="text-slate-400">none</span>}</td>
                      <td><PriorityBadge priority={p.priority} score={p.score} /></td>
                      <td className="tabular-nums">{p.pitches} / {p.replies}</td>
                      <td className="whitespace-nowrap text-xs">{fmtDate(p.last_contacted_at, false)}</td>
                      <td className="whitespace-nowrap text-xs">{fmtDate(p.next_followup_at, false)}</td>
                      <td>
                        <form action={quickStatus} className="flex items-center gap-1">
                          <input type="hidden" name="projectId" value={p.id} />
                          <select name="status" defaultValue={p.status} className="input py-1 text-xs" aria-label="Status">{Object.entries(STATUS_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                          <SubmitButton className="btn-ghost btn-sm">Set</SubmitButton>
                        </form>
                      </td>
                    </tr>
                  ))}
                  {!d.prospects.length && <tr><td colSpan={7} className="py-8 text-center text-slate-500">No prospects found.</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      ) : (
        <Card padded={false}>
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>Name</th><th>Project</th><th>Email</th><th>X</th><th>Telegram</th><th>WhatsApp</th><th></th></tr></thead>
              <tbody>
                {d.people.map((c) => (
                  <tr key={c.id}>
                    <td><div className="font-medium">{c.name || "—"}</div><div className="text-xs text-slate-500">{c.role}</div></td>
                    <td>{c.project_id ? <Link href={`/projects/${c.project_id}`} className="text-brand-700 hover:underline">{c.project}</Link> : "—"}</td>
                    <td className="text-xs">{c.email ?? "—"}</td><td className="text-xs">{c.x_handle ? `@${c.x_handle}` : "—"}</td>
                    <td className="text-xs">{c.telegram_chat_id ? "linked" : c.telegram_username ? `@${c.telegram_username}` : "—"}</td><td className="text-xs">{c.whatsapp_number ?? "—"}</td>
                    <td>{c.opted_out && <Badge tone="red">Opted out</Badge>}</td>
                  </tr>
                ))}
                {!d.people.length && <tr><td colSpan={7} className="py-8 text-center text-slate-500">No contacts found.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
