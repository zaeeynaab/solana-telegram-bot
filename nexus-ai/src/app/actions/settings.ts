"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { requireUser, destroySession } from "@/lib/auth";
import { sqlAdmin, withUser } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { back, bool, list, num, referer, str } from "@/lib/action";
import { isValidCron, nextRun } from "@/lib/cron";
import { enqueueTask } from "@/lib/tasks";
import { CLAUDE_MODELS } from "@/lib/ai/models";
import { DEFAULT_WEIGHTS } from "@/lib/engine/scoring";
import { redirect } from "next/navigation";

export async function toggleEmergencyStop() {
  const user = await requireUser();
  const on = await withUser(user.id, async (tx) => {
    const [s] = await tx<{ emergency_stop: boolean }[]>`update settings set emergency_stop = not emergency_stop, updated_at = now() returning emergency_stop`;
    if (s.emergency_stop) await tx`update tasks set status = 'cancelled', finished_at = now(), error = 'Cancelled by emergency stop' where status = 'queued' and type in ('send','send_approved')`;
    await logActivity(tx, user.id, "user", s.emergency_stop ? "emergency_stop_on" : "emergency_stop_off");
    return s.emergency_stop;
  });
  revalidatePath("/", "layout");
  back(await referer("/dashboard"), on ? "Emergency stop is ON. Nothing will be sent until you resume." : "Sending resumed.");
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");
const SettingsSchema = z.object({
  outreach_mode: z.enum(["manual", "approval", "automation"]),
  daily_send_limit: z.number().int().min(0).max(500),
  min_score_to_pitch: z.number().int().min(0).max(100),
  send_window_start: time, send_window_end: time,
  send_days: z.array(z.number().int().min(1).max(7)).min(1, "Pick at least one sending day"),
  followup_interval_days: z.number().int().min(1).max(60),
  max_followups: z.number().int().min(0).max(5),
  automation_disclosure: z.string().max(300),
  ai_model: z.string().refine((m) => m === "" || CLAUDE_MODELS.some((x) => x.id === m)),
  job_feeds: z.array(z.url()).max(10),
});

export async function saveSettings(fd: FormData) {
  const user = await requireUser();
  const parsed = SettingsSchema.safeParse({
    outreach_mode: str(fd, "outreach_mode"), daily_send_limit: num(fd, "daily_send_limit", 15), min_score_to_pitch: num(fd, "min_score_to_pitch", 60),
    send_window_start: str(fd, "send_window_start"), send_window_end: str(fd, "send_window_end"), send_days: fd.getAll("send_days").map(Number),
    followup_interval_days: num(fd, "followup_interval_days", 4), max_followups: num(fd, "max_followups", 2),
    automation_disclosure: str(fd, "automation_disclosure"), ai_model: str(fd, "ai_model"), job_feeds: list(fd, "job_feeds"),
  });
  if (!parsed.success) back("/settings", parsed.error.issues[0].message, true);
  const s = parsed.data;
  if (s.send_window_start >= s.send_window_end) back("/settings", "The sending window must end after it starts.", true);
  await withUser(user.id, async (tx) => {
    await tx`update settings set outreach_mode = ${s.outreach_mode}, daily_send_limit = ${s.daily_send_limit}, min_score_to_pitch = ${s.min_score_to_pitch},
      send_window_start = ${s.send_window_start}, send_window_end = ${s.send_window_end}, send_days = ${s.send_days}, followup_interval_days = ${s.followup_interval_days},
      max_followups = ${s.max_followups}, automation_disclosure = ${s.automation_disclosure}, ai_model = ${s.ai_model}, job_feeds = ${s.job_feeds}, updated_at = now()`;
    await logActivity(tx, user.id, "user", "settings_updated", { details: { mode: s.outreach_mode, limit: s.daily_send_limit } });
  });
  revalidatePath("/", "layout");
  back("/settings", "Settings saved.");
}

export async function saveScoring(fd: FormData) {
  const user = await requireUser();
  const weights: Record<string, number> = {};
  for (const k of Object.keys(DEFAULT_WEIGHTS)) weights[k] = Math.max(0, Math.min(100, num(fd, `w_${k}`, DEFAULT_WEIGHTS[k])));
  const t = { high: num(fd, "t_high", 75), medium: num(fd, "t_medium", 55), low: num(fd, "t_low", 35) };
  if (!(t.high > t.medium && t.medium > t.low && t.low >= 0 && t.high <= 100)) back("/settings#scoring", "Thresholds must go High > Medium > Low.", true);
  const rescore = bool(fd, "rescore");
  await withUser(user.id, async (tx) => {
    await tx`update settings set scoring_weights = ${tx.json(weights)}, priority_thresholds = ${tx.json(t)}, updated_at = now()`;
    if (rescore) for (const p of await tx<{ id: string }[]>`select id from projects where score is not null`) await enqueueTask(tx, user.id, "score", { projectId: p.id });
  });
  back("/settings#scoring", rescore ? "Scoring preferences saved. Re-scoring all projects in the background." : "Scoring preferences saved.");
}

export async function updateSchedule(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "id"), cron = str(fd, "cron"), enabled = bool(fd, "enabled");
  if (!isValidCron(cron)) back("/settings#schedules", `"${cron}" is not a valid schedule (5-field cron).`, true);
  await withUser(user.id, async (tx) => {
    await tx`update schedules set cron = ${cron}, enabled = ${enabled}, next_run_at = ${nextRun(cron)} where id = ${id}`;
    await logActivity(tx, user.id, "user", "schedule_updated", { entityType: "schedule", entityId: id, details: { cron, enabled } });
  });
  back("/settings#schedules", "Schedule updated.");
}

export async function runScheduleNow(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "id");
  await withUser(user.id, async (tx) => {
    const [s] = await tx<{ task_type: string; params: Record<string, unknown> }[]>`select task_type, params from schedules where id = ${id}`;
    if (s) await enqueueTask(tx, user.id, s.task_type, s.params, { scheduleId: id });
  });
  back("/settings#schedules", "Started. Progress appears in the AI Command Center.");
}

export async function deleteAccount(fd: FormData) {
  const user = await requireUser();
  const [row] = await sqlAdmin()<{ password_hash: string }[]>`select password_hash from users where id = ${user.id}`;
  if (str(fd, "confirm") !== "DELETE" || !(await bcrypt.compare(String(fd.get("password") ?? ""), row.password_hash))) {
    back("/settings#danger", "Type DELETE and enter your current password to delete the account.", true);
  }
  await destroySession();
  await sqlAdmin()`delete from users where id = ${user.id}`; // cascades to all of the user's data
  redirect("/login");
}

export async function logoutEverywhere() {
  const user = await requireUser();
  await sqlAdmin()`delete from sessions where user_id = ${user.id}`;
  redirect("/login");
}
