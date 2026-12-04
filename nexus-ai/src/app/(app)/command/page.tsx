import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Badge, Card, Empty, Notice, PageHeader, PriorityBadge, StatusBadge, type Tone } from "@/components/ui";
import { AutoRefresh, SubmitButton } from "@/components/client";
import { CommandBox } from "@/components/command-box";
import { ActivityList } from "@/components/activity";
import { answerClarification, cancelCommand, runCommand } from "@/app/actions/commands";
import { TASK_TYPE_LABELS } from "@/lib/schedules";
import { fmtDate } from "@/lib/time";
import type { SP } from "@/lib/page";

export const metadata = { title: "AI Command Center" };

const CMD_TONE: Record<string, Tone> = { planning: "blue", needs_clarification: "amber", running: "blue", completed: "green", failed: "red", cancelled: "gray" };
const TASK_TONE: Record<string, Tone> = { queued: "gray", running: "blue", succeeded: "green", failed: "red", cancelled: "gray" };

type Cmd = { id: string; text: string; status: string; plan: { intent: string; plan_steps: string[]; reply: string; planner: string } | null; clarification: string | null; summary: string | null; created_at: Date; campaign_id: string | null };
type Task = { id: string; command_id: string | null; type: string; status: string; progress: number; progress_note: string; error: string | null; params: Record<string, unknown>; result: Record<string, unknown> | null; project_name: string | null; created_at: Date };

export default async function CommandCenter({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const { commands, tasks, other, activity } = await withUser(user.id, async (tx) => {
    const commands = await tx<Cmd[]>`select id, text, status, plan, clarification, summary, created_at, campaign_id from commands order by created_at desc limit 12`;
    const ids = commands.map((c) => c.id);
    const tasks = ids.length ? await tx<Task[]>`select t.id, t.command_id, t.type, t.status, t.progress, t.progress_note, t.error, t.params, t.result, p.name as project_name, t.created_at
      from tasks t left join projects p on p.id = (t.params->>'projectId')::uuid where t.command_id = any(${ids}) order by t.created_at` : [];
    const other = await tx<Task[]>`select t.id, t.command_id, t.type, t.status, t.progress, t.progress_note, t.error, t.params, t.result, p.name as project_name, t.created_at
      from tasks t left join projects p on p.id = (t.params->>'projectId')::uuid where t.command_id is null and (t.status in ('queued','running') or t.created_at > now() - interval '1 day') order by t.created_at desc limit 15`;
    const activity = await tx<{ id: number; actor: string; action: string; details: Record<string, unknown>; created_at: Date }[]>`select id, actor, action, details, created_at from activity_log order by id desc limit 20`;
    return { commands, tasks, other, activity };
  });
  const live = commands.some((c) => ["planning", "running"].includes(c.status)) || other.some((t) => ["queued", "running"].includes(t.status));

  const TaskRow = ({ t }: { t: Task }) => (
    <li className="py-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-slate-700">{TASK_TYPE_LABELS[t.type] ?? t.type}{t.project_name ? `: ${t.project_name}` : ""}</span>
        <Badge tone={TASK_TONE[t.status]}>{t.status}</Badge>
      </div>
      {t.status === "running" && (
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-brand-500 transition-all" style={{ width: `${t.progress}%` }} /></div>
      )}
      {(t.progress_note && t.status !== "succeeded") && <p className="mt-1 text-xs text-slate-500">{t.progress_note}</p>}
      {t.error && <p className="mt-1 text-xs text-rose-600">{t.error}</p>}
      {t.status === "succeeded" && t.result?.skipped ? <p className="mt-1 text-xs text-amber-700">{String(t.result.skipped)}</p> : null}
      {t.type === "pipeline" && t.status === "succeeded" && t.result?.score ? <p className="mt-1 text-xs text-slate-500">Score {String((t.result.score as { score: number }).score)}{(t.result.pitch as { skipped?: string })?.skipped ? ` · ${(t.result.pitch as { skipped: string }).skipped}` : (t.result.pitch as { messageId?: string })?.messageId ? " · pitch ready" : ""}</p> : null}
    </li>
  );

  return (
    <>
      <Notice params={sp} />
      <PageHeader title="AI Command Center" description="Tell NEXUS what you need in plain English. It plans the steps, runs the ones it supports, and asks you when something is unclear. Messages are never sent without your approval rules."
        actions={<AutoRefresh active={live} />} />
      <Card className="mb-6"><CommandBox action={runCommand} /></Card>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {!commands.length && <Empty title="No instructions yet">Try one of the examples above.</Empty>}
          {commands.map((c) => {
            const ts = tasks.filter((t) => t.command_id === c.id);
            const visible = ts.filter((t) => t.type !== "command");
            const planTask = ts.find((t) => t.type === "command");
            const report = planTask?.result?.report as { project_id: string; name: string; channel: string; to_address: string; sent_at: Date; followups: number }[] | undefined;
            const prospects = planTask?.result?.prospects as { id: string; name: string; score: number; priority: string; status: string }[] | undefined;
            const done = visible.filter((t) => ["succeeded", "failed", "cancelled"].includes(t.status)).length;
            return (
              <Card key={c.id} title={<span className="font-normal text-slate-800">“{c.text.split("\n(Question:")[0]}”</span>}
                actions={<><Badge tone={CMD_TONE[c.status]}>{c.status.replace("_", " ")}</Badge>
                  {["planning", "running", "needs_clarification"].includes(c.status) && <form action={cancelCommand}><input type="hidden" name="commandId" value={c.id} /><SubmitButton className="btn-ghost btn-sm">Cancel</SubmitButton></form>}</>}>
                <div className="space-y-3 text-sm">
                  <div className="text-xs text-slate-500">{fmtDate(c.created_at)}{c.plan ? ` · ${c.plan.planner === "ai" ? "planned by AI" : "rule-based planner"}` : ""}</div>
                  {c.status === "planning" && <p className="text-slate-600">{planTask?.status === "failed" ? <span className="text-rose-600">{planTask.error}</span> : "Understanding your instruction…"}</p>}
                  {c.plan?.reply && <p className="text-slate-700">{c.plan.reply}</p>}
                  {c.plan?.plan_steps?.length ? <ol className="list-inside list-decimal space-y-0.5 text-slate-600">{c.plan.plan_steps.map((s) => <li key={s}>{s}</li>)}</ol> : null}
                  {c.status === "needs_clarification" && (
                    <form action={answerClarification} className="space-y-2 rounded-lg bg-amber-50 p-3">
                      <p className="font-medium text-amber-900">{c.clarification}</p>
                      <input type="hidden" name="commandId" value={c.id} />
                      <div className="flex gap-2"><input name="answer" className="input" required placeholder="Your answer" /><SubmitButton>Answer</SubmitButton></div>
                    </form>
                  )}
                  {c.summary && <p className="rounded-lg bg-slate-50 p-3 text-slate-700">{c.summary}</p>}
                  {report && report.length > 0 && (
                    <div className="overflow-x-auto"><table className="table"><thead><tr><th>Project</th><th>Channel</th><th>First contact</th><th>Follow-ups</th></tr></thead>
                      <tbody>{report.map((r) => <tr key={r.project_id}><td><Link className="text-brand-700 hover:underline" href={`/projects/${r.project_id}`}>{r.name}</Link></td><td>{r.channel} · {r.to_address}</td><td>{fmtDate(r.sent_at, false)}</td><td>{r.followups}</td></tr>)}</tbody></table></div>
                  )}
                  {prospects && prospects.length > 0 && (
                    <ul className="divide-y divide-slate-100">{prospects.map((p) => <li key={p.id} className="flex justify-between py-1.5"><Link className="text-brand-700 hover:underline" href={`/projects/${p.id}`}>{p.name}</Link><span className="flex gap-1"><PriorityBadge priority={p.priority} score={p.score} /><StatusBadge status={p.status} /></span></li>)}</ul>
                  )}
                  {visible.length > 0 && (
                    <details open={c.status === "running"}>
                      <summary className="cursor-pointer text-xs font-medium text-slate-600">Steps: {done}/{visible.length} finished</summary>
                      <ul className="mt-1 divide-y divide-slate-100">{visible.map((t) => <TaskRow key={t.id} t={t} />)}</ul>
                    </details>
                  )}
                  {c.status === "completed" && c.campaign_id && <Link href="/pitches" className="btn-secondary btn-sm">Review pitches</Link>}
                </div>
              </Card>
            );
          })}
        </div>
        <div className="space-y-6">
          <Card title="Other background tasks">
            {other.length ? <ul className="divide-y divide-slate-100">{other.map((t) => <TaskRow key={t.id} t={t} />)}</ul> : <p className="text-sm text-slate-500">None in the last 24 hours.</p>}
          </Card>
          <Card title="Activity log" actions={<Link href="/activity" className="text-xs text-brand-700 hover:underline">See all</Link>}>
            <ActivityList items={activity} />
          </Card>
        </div>
      </div>
    </>
  );
}
