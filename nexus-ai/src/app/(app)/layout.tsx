import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Sidebar } from "@/components/sidebar";
import { logout } from "@/app/actions/auth";
import { toggleEmergencyStop } from "@/app/actions/settings";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const data = await withUser(user.id, async (tx) => {
    const [s] = await tx<{ outreach_mode: string; emergency_stop: boolean }[]>`select outreach_mode, emergency_stop from settings`;
    const [c] = await tx<{ approvals: number; unread: number; followups: number; running: number }[]>`select
      (select count(*)::int from messages where status = 'awaiting_approval' and kind in ('pitch','proposal')) as approvals,
      (select count(*)::int from conversations where unread) as unread,
      (select count(*)::int from messages where status = 'awaiting_approval' and kind = 'followup') as followups,
      (select count(*)::int from tasks where status in ('queued','running')) as running`;
    return { s, c };
  });
  const modeLabel = { manual: "Manual mode", approval: "Approval mode", automation: "Controlled automation" }[data.s.outreach_mode] ?? data.s.outreach_mode;
  return (
    <div className="min-h-screen">
      <Sidebar name={user.name || user.email} logout={logout} counts={{ "/pitches": data.c.approvals, "/inbox": data.c.unread, "/followups": data.c.followups, "/command": data.c.running }} />
      <div className="lg:pl-64">
        <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs sm:px-8 ${data.s.emergency_stop ? "border-rose-200 bg-rose-50 text-rose-800" : "border-slate-200 bg-white text-slate-600"}`}>
          <div className="flex items-center gap-3">
            <Link href="/settings" className="font-medium hover:underline">{modeLabel}</Link>
            {data.s.emergency_stop && <span className="font-semibold">EMERGENCY STOP ON: no messages will be sent.</span>}
            {data.c.running > 0 && <Link href="/command" className="text-brand-700 hover:underline">{data.c.running} task(s) running</Link>}
          </div>
          <form action={toggleEmergencyStop}>
            <button className={`btn btn-sm ${data.s.emergency_stop ? "bg-emerald-600 text-white hover:bg-emerald-700" : "bg-rose-600 text-white hover:bg-rose-700"}`}>
              {data.s.emergency_stop ? "Resume sending" : "Emergency stop"}
            </button>
          </form>
        </div>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-8">{children}</main>
      </div>
    </div>
  );
}
