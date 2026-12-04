import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { Badge, Card, Field, Notice, PageHeader } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { saveSettings, saveScoring, updateSchedule, runScheduleNow, deleteAccount, logoutEverywhere } from "@/app/actions/settings";
import { testJobFeeds } from "@/app/actions/integrations";
import { CLAUDE_MODELS } from "@/lib/ai/models";
import { DEFAULT_WEIGHTS, FACTOR_LABELS } from "@/lib/engine/scoring";
import { DEFAULT_JOB_FEEDS } from "@/lib/sources/jobs";
import { TASK_TYPE_LABELS } from "@/lib/schedules";
import { fmtDate } from "@/lib/time";
import type { SP } from "@/lib/page";
import type { Settings } from "@/lib/data";

export const metadata = { title: "Settings" };

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MODES = [
  { id: "manual", title: "Manual", text: "NEXUS researches and writes. You send everything yourself and mark it as sent." },
  { id: "approval", title: "Approval (recommended)", text: "Nothing is sent until you approve it. Approved messages go out through connected channels." },
  { id: "automation", title: "Controlled automation", text: "First contact still needs your approval. Follow-ups that pass quality checks send automatically, within your limits, window and opt-out rules, with the disclosure line below." },
];

type Sched = { id: string; name: string; task_type: string; cron: string; enabled: boolean; last_run_at: Date | null; next_run_at: Date | null };

export default async function SettingsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const sp = await searchParams;
  const { s, schedules } = await withUser(user.id, async (tx) => ({
    s: (await tx<(Settings & { job_feeds: string[] })[]>`select * from settings`)[0],
    schedules: await tx<Sched[]>`select id, name, task_type, cron, enabled, last_run_at, next_run_at from schedules order by created_at`,
  }));
  const weights = { ...DEFAULT_WEIGHTS, ...s.scoring_weights };
  return (
    <>
      <Notice params={sp} />
      <PageHeader title="Settings" description="All times are Africa/Lagos (WAT)." />
      <div className="space-y-6">
        <Card title="Outreach rules">
          <form action={saveSettings} className="space-y-5">
            <fieldset className="grid gap-3 md:grid-cols-3">
              {MODES.map((m) => (
                <label key={m.id} className="flex cursor-pointer gap-2 rounded-lg border border-slate-200 p-3 has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50">
                  <input type="radio" name="outreach_mode" value={m.id} defaultChecked={s.outreach_mode === m.id} className="mt-1" />
                  <span><span className="block text-sm font-semibold">{m.title}</span><span className="text-xs text-slate-600">{m.text}</span></span>
                </label>
              ))}
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Daily sending limit" hint="Messages per day, all channels."><input name="daily_send_limit" type="number" min={0} max={500} defaultValue={s.daily_send_limit} className="input" /></Field>
              <Field label="Minimum score to pitch" hint="Projects below this are not pitched automatically."><input name="min_score_to_pitch" type="number" min={0} max={100} defaultValue={s.min_score_to_pitch} className="input" /></Field>
              <Field label="Sending window starts"><input name="send_window_start" type="time" defaultValue={s.send_window_start} className="input" /></Field>
              <Field label="Sending window ends"><input name="send_window_end" type="time" defaultValue={s.send_window_end} className="input" /></Field>
            </div>
            <Field label="Sending days" hint="Scheduled and automated sending only happens on these days. Clicking “Approve & send” sends immediately.">
              <div className="flex flex-wrap gap-3">
                {DAYS.map((d, i) => (
                  <label key={d} className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="send_days" value={i + 1} defaultChecked={s.send_days.includes(i + 1)} />{d}</label>
                ))}
              </div>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Days between follow-ups"><input name="followup_interval_days" type="number" min={1} max={60} defaultValue={s.followup_interval_days} className="input" /></Field>
              <Field label="Maximum follow-ups per prospect" hint="Follow-ups stop after this, or on any decline or opt-out."><input name="max_followups" type="number" min={0} max={5} defaultValue={s.max_followups} className="input" /></Field>
            </div>
            <Field label="Disclosure added to automated messages" hint="Required in automation mode so nobody thinks an automated message was typed by you.">
              <textarea name="automation_disclosure" rows={2} maxLength={300} defaultValue={s.automation_disclosure} className="input" />
            </Field>
            <Field label="AI model (Claude)" hint="Only used if a Claude API key is connected. Cost per project is shown in Integrations.">
              <select name="ai_model" defaultValue={s.ai_model} className="input max-w-md">
                <option value="">Default (Claude Opus 5.5)</option>
                {CLAUDE_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label} (${m.input}/${m.output} per million tokens)</option>)}
              </select>
            </Field>
            <div id="sources">
              <Field label="Job board RSS feeds" hint={<>One per line. Leave empty to use the defaults: {DEFAULT_JOB_FEEDS.join(", ")}.</>}>
                <textarea name="job_feeds" rows={3} defaultValue={s.job_feeds.join("\n")} className="input font-mono text-xs" />
              </Field>
            </div>
            <SubmitButton>Save settings</SubmitButton>
          </form>
          <form action={testJobFeeds} className="mt-3"><SubmitButton className="btn-secondary btn-sm" pendingText="Checking feeds…">Test job feeds</SubmitButton></form>
        </Card>

        <div id="scoring"><Card title="Opportunity scoring">
          <form action={saveScoring} className="space-y-4">
            <p className="text-xs text-slate-600">Weights set how much each factor matters (they are scaled to a 0–100 score). Every score shows the reason for each factor on the project page.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {Object.keys(DEFAULT_WEIGHTS).map((k) => (
                <label key={k} className="flex items-center justify-between gap-3 text-sm">
                  <span>{FACTOR_LABELS[k]}</span>
                  <input name={`w_${k}`} type="number" min={0} max={100} defaultValue={weights[k]} className="input w-20" />
                </label>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="High priority from"><input name="t_high" type="number" min={0} max={100} defaultValue={s.priority_thresholds.high} className="input" /></Field>
              <Field label="Medium priority from"><input name="t_medium" type="number" min={0} max={100} defaultValue={s.priority_thresholds.medium} className="input" /></Field>
              <Field label="Low priority from" hint="Below this: Not qualified."><input name="t_low" type="number" min={0} max={100} defaultValue={s.priority_thresholds.low} className="input" /></Field>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="rescore" /> Re-score existing projects with these settings</label>
            <SubmitButton>Save scoring</SubmitButton>
          </form>
        </Card></div>

        <div id="schedules"><Card title="Background schedules" padded={false}>
          <p className="px-5 pt-4 text-xs text-slate-600">These run on the server even when your browser is closed. Format: minute hour day month weekday (e.g. <code>0 7 * * *</code> = 07:00 daily; <code>0 10 * * 1-5</code> = 10:00 Mon–Fri).</p>
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>Job</th><th>Schedule</th><th>Last run</th><th>Next run</th><th></th></tr></thead>
              <tbody>
                {schedules.map((r) => (
                  <tr key={r.id}>
                    <td><div className="font-medium">{r.name}</div><div className="text-xs text-slate-500">{TASK_TYPE_LABELS[r.task_type] ?? r.task_type}</div></td>
                    <td>
                      <form action={updateSchedule} className="flex items-center gap-2">
                        <input type="hidden" name="id" value={r.id} />
                        <input name="cron" defaultValue={r.cron} className="input w-36 font-mono text-xs" />
                        <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="enabled" defaultChecked={r.enabled} />On</label>
                        <SubmitButton className="btn-secondary btn-sm">Save</SubmitButton>
                      </form>
                    </td>
                    <td className="text-xs">{r.last_run_at ? fmtDate(r.last_run_at) : "Never"}</td>
                    <td className="text-xs">{r.enabled ? fmtDate(r.next_run_at) : <Badge>Off</Badge>}</td>
                    <td><form action={runScheduleNow}><input type="hidden" name="id" value={r.id} /><SubmitButton className="btn-ghost btn-sm">Run now</SubmitButton></form></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-5 pb-4 text-xs text-amber-800">Morning discovery is off by default because each run uses AI credits. Turn it on when your AI provider is connected.</p>
        </Card></div>

        <div id="danger"><Card title="Your data and account">
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap gap-2">
              <a href="/api/export" className="btn-secondary">Download all my data (JSON)</a>
              <form action={logoutEverywhere}><SubmitButton className="btn-secondary" confirm="Sign out on every device?">Sign out everywhere</SubmitButton></form>
            </div>
            <p className="text-xs text-slate-500">The export contains your profile, projects, research, contacts, messages and activity. It never includes API keys or tokens. To disconnect a single service, use Integrations.</p>
            <form action={deleteAccount} className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-4">
              <p className="font-semibold text-rose-800">Delete account permanently</p>
              <p className="text-xs text-rose-700">Deletes everything: profile, portfolio, projects, contacts, messages, logs and stored credentials. This cannot be undone. Download your data first.</p>
              <div className="flex flex-wrap gap-2">
                <input name="confirm" placeholder="Type DELETE" className="input w-36" autoComplete="off" />
                <input name="password" type="password" placeholder="Current password" className="input w-48" autoComplete="current-password" />
                <SubmitButton className="btn-danger" confirm="Permanently delete your NEXUS account and all data?">Delete account</SubmitButton>
              </div>
            </form>
          </div>
        </Card></div>
      </div>
    </>
  );
}
