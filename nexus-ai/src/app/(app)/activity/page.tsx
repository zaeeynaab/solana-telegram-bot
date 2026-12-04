import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Card, PageHeader } from "@/components/ui";
import { ActivityList } from "@/components/activity";
import { one, type SP } from "@/lib/page";

export const metadata = { title: "Activity log" };

export default async function ActivityPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const actor = one(sp.actor);
  const page = Math.max(0, Number(one(sp.page)) || 0);
  const items = await withUser(user.id, (tx) => tx<{ id: number; actor: string; action: string; details: Record<string, unknown>; created_at: Date }[]>`
    select id, actor, action, details, created_at from activity_log where (${actor} = '' or actor = ${actor}) order by id desc limit 100 offset ${page * 100}`);
  return (
    <>
      <PageHeader title="Activity log" description="An audit trail of everything you and NEXUS have done. It cannot be edited." />
      <div className="mb-4 flex gap-2 text-sm">
        {[["", "Everything"], ["ai", "NEXUS AI"], ["user", "You"], ["worker", "Background jobs"]].map(([v, l]) => (
          <Link key={v} href={`/activity${v ? `?actor=${v}` : ""}`} className={`rounded-full px-3 py-1 ${actor === v ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>{l}</Link>
        ))}
      </div>
      <Card><ActivityList items={items} /></Card>
      <div className="mt-4 flex gap-2">
        {page > 0 && <Link className="btn-secondary" href={`/activity?page=${page - 1}${actor ? `&actor=${actor}` : ""}`}>Newer</Link>}
        {items.length === 100 && <Link className="btn-secondary" href={`/activity?page=${page + 1}${actor ? `&actor=${actor}` : ""}`}>Older</Link>}
      </div>
    </>
  );
}
