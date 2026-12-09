import { sqlAdmin, withUser, type Tx } from "./db";
import { logActivity } from "./activity";
import { AiNotConfiguredError } from "./ai";
import { loadProject, loadSettings } from "./data";
import { runDiscovery } from "./engine/discover";
import { runResearch } from "./engine/research";
import { runScore } from "./engine/score";
import { generatePitch, type Channel } from "./engine/pitch";
import { prepareFollowups } from "./engine/followups";
import { sendApproved, sendMessage } from "./engine/outbox";
import { syncInbox } from "./engine/inbox";
import { noResponseReport, planCommand } from "./engine/command";
import { dedupeKey, domainOf } from "./sources/normalize";

export type TaskRow = { id: string; user_id: string; command_id: string | null; type: string; params: Record<string, unknown>; attempts: number; max_attempts: number };
type Ctx = { userId: string; task: TaskRow; progress: (pct: number, note: string) => Promise<void> };

export async function enqueueTask(tx: Tx, userId: string, type: string, params: Record<string, unknown> = {}, opts: { commandId?: string | null; scheduleId?: string | null; runAfter?: Date } = {}) {
  const [t] = await tx<{ id: string }[]>`insert into tasks (user_id, command_id, schedule_id, type, params, run_after)
    values (${userId}, ${opts.commandId ?? null}, ${opts.scheduleId ?? null}, ${type}, ${tx.json(params as never)}, ${opts.runAfter ?? new Date()}) returning id`;
  return t.id;
}

/** Choose the best channel we are allowed to use for this project. */
async function pickChannel(tx: Tx, projectId: string, preferred: string): Promise<Channel | null> {
  const contacts = await tx<{ email: string | null; telegram_chat_id: string | null; x_handle: string | null; whatsapp_number: string | null; whatsapp_opt_in: boolean }[]>`
    select email, telegram_chat_id::text, x_handle, whatsapp_number, whatsapp_opt_in from contacts where project_id = ${projectId} and not opted_out`;
  const [p] = await tx<{ x_handle: string | null }[]>`select x_handle from projects where id = ${projectId}`;
  const has: Record<string, boolean> = {
    email: contacts.some((c) => c.email), telegram: contacts.some((c) => c.telegram_chat_id),
    whatsapp: contacts.some((c) => c.whatsapp_number && c.whatsapp_opt_in), x: contacts.some((c) => c.x_handle) || !!p?.x_handle, proposal: true,
  };
  if (preferred !== "auto") return has[preferred] ? (preferred as Channel) : null;
  return (["email", "telegram", "whatsapp", "x"] as const).find((c) => has[c]) ?? null;
}

const handlers: Record<string, (ctx: Ctx) => Promise<unknown>> = {
  async command({ userId, task, progress }) {
    const commandId = task.command_id!;
    return withUser(userId, async (tx) => {
      const [cmd] = await tx<{ text: string }[]>`select text from commands where id = ${commandId}`;
      await progress(10, "Understanding your instruction");
      const plan = await planCommand(tx, userId, cmd.text);
      await tx`update commands set plan = ${tx.json(plan as never)} where id = ${commandId}`;
      if (plan.needs_clarification) {
        await tx`update commands set status = 'needs_clarification', clarification = ${plan.clarification_question}, finished_at = now() where id = ${commandId}`;
        return { plan };
      }
      const p = plan.params;
      const settings = await loadSettings(tx, userId);
      let campaignId: string | null = null;
      if (["discover", "pitch"].includes(plan.intent) && p.generate_pitches !== false) {
        const [c] = await tx<{ id: string }[]>`insert into campaigns (user_id, name, goal, channel) values (${userId}, ${cmd.text.slice(0, 80)}, ${cmd.text}, ${p.channel === "auto" ? "email" : p.channel}) returning id`;
        campaignId = c.id;
        await tx`update commands set campaign_id = ${campaignId} where id = ${commandId}`;
      }
      const common = { commandId };
      switch (plan.intent) {
        case "discover":
          await enqueueTask(tx, userId, "discover", { limit: Math.min(p.count ?? 15, 50), chains: p.chains, categories: p.categories, stages: p.stages, keywords: p.keywords,
            services: p.services, location: p.location, days: p.days ?? 60, pipeline: true, pitch: p.generate_pitches, channel: p.channel, campaignId, useInterests: !p.chains.length && !p.categories.length }, common);
          break;
        case "research":
          for (const name of p.project_names.slice(0, 20)) {
            const isUrl = /\.[a-z]{2,}/i.test(name) && !/\s/.test(name);
            const website = isUrl ? (name.startsWith("http") ? name : `https://${name}`) : null;
            const projName = isUrl ? domainOf(website)!.split(".")[0] : name;
            const [existing] = await tx<{ id: string }[]>`select id from projects where lower(name) = ${projName.toLowerCase()} or (${website}::text is not null and domain = ${domainOf(website)}) limit 1`;
            const id = existing?.id ?? (await tx<{ id: string }[]>`insert into projects (user_id, name, dedupe_key, website, domain, discovered_via) values (${userId}, ${projName}, ${dedupeKey(projName, website)}, ${website}, ${domainOf(website)}, 'command') returning id`)[0].id;
            await enqueueTask(tx, userId, "pipeline", { projectId: id, pitch: p.generate_pitches, channel: p.channel, campaignId }, common);
          }
          break;
        case "pitch": {
          const minScore = p.min_score ?? settings.min_score_to_pitch;
          const targets = p.project_names.length
            ? await tx<{ id: string }[]>`select id from projects where lower(name) = any(${p.project_names.map((n) => n.toLowerCase())})`
            : await tx<{ id: string }[]>`select id from projects where status = 'qualified' and score >= ${minScore} and priority <> 'not_qualified' order by score desc limit ${Math.min(p.count ?? 20, 50)}`;
          for (const t of targets) await enqueueTask(tx, userId, "pitch", { projectId: t.id, channel: p.channel, campaignId }, common);
          if (!targets.length) {
            await tx`update commands set status = 'completed', summary = ${`No qualified prospects scoring ${minScore}+ are waiting for a pitch.`}, finished_at = now() where id = ${commandId}`;
            return { plan, targets: 0 };
          }
          break;
        }
        case "followups": await enqueueTask(tx, userId, "followups", {}, common); break;
        case "inbox_check": await enqueueTask(tx, userId, "sync_inbox", {}, common); break;
        case "no_response_report": {
          const rows = await noResponseReport(tx);
          await tx`update commands set status = 'completed', summary = ${rows.length ? `${rows.length} contacted prospect(s) have not replied yet.` : "Everyone you contacted has replied, or you have not contacted anyone yet."}, finished_at = now() where id = ${commandId}`;
          return { plan, report: rows };
        }
        case "list_prospects": {
          const rows = await tx`select id, name, score, priority, status from projects where priority in ('high','medium') and not archived order by score desc limit 30`;
          await tx`update commands set status = 'completed', summary = ${`${rows.length} high/medium priority prospect(s).`}, finished_at = now() where id = ${commandId}`;
          return { plan, prospects: rows };
        }
        default:
          await tx`update commands set status = 'completed', summary = ${plan.reply || "That instruction is not supported yet."}, finished_at = now() where id = ${commandId}`;
          return { plan };
      }
      await tx`update commands set status = 'running' where id = ${commandId}`;
      await logActivity(tx, userId, "ai", "command_planned", { entityType: "command", entityId: commandId, details: { intent: plan.intent, planner: plan.planner } });
      return { plan };
    });
  },

  async discover({ userId, task, progress }) {
    return withUser(userId, async (tx) => {
      const r = await runDiscovery(tx, userId, task.params, progress);
      if (r.pipeline) {
        for (const id of r.newProjectIds) {
          await enqueueTask(tx, userId, "pipeline", { projectId: id, pitch: task.params.pitch ?? false, channel: task.params.channel ?? "auto", campaignId: task.params.campaignId ?? null }, { commandId: task.command_id });
        }
      }
      await progress(100, `${r.newProjectIds.length} new project(s) found`);
      return r;
    });
  },

  async research({ userId, task, progress }) {
    return withUser(userId, (tx) => runResearch(tx, userId, String(task.params.projectId), progress));
  },

  async score({ userId, task }) {
    return withUser(userId, (tx) => runScore(tx, userId, String(task.params.projectId)));
  },

  async pitch({ userId, task, progress }) {
    return withUser(userId, async (tx) => {
      const projectId = String(task.params.projectId);
      const channel = await pickChannel(tx, projectId, String(task.params.channel ?? "auto"));
      const project = await loadProject(tx, projectId);
      if (!channel) return { skipped: `No eligible contact channel for ${project?.name}. Add a contact, then generate the pitch.` };
      await progress(30, `Writing ${channel} pitch for ${project?.name}`);
      return generatePitch(tx, userId, { projectId, channel, campaignId: (task.params.campaignId as string) ?? null, instructions: task.params.instructions as string | undefined });
    });
  },

  async pipeline({ userId, task, progress }) {
    const projectId = String(task.params.projectId);
    const research = await withUser(userId, (tx) => runResearch(tx, userId, projectId, async (pct, note) => progress(Math.round(pct * 0.6), note)));
    await progress(65, "Scoring");
    const score = await withUser(userId, (tx) => runScore(tx, userId, projectId));
    let pitch: unknown = null;
    if (task.params.pitch) {
      pitch = await withUser(userId, async (tx) => {
        const s = await loadSettings(tx, userId);
        if (score.priority === "not_qualified" || score.score < s.min_score_to_pitch) return { skipped: `Score ${score.score} is below your pitch threshold (${s.min_score_to_pitch}).` };
        const channel = await pickChannel(tx, projectId, String(task.params.channel ?? "auto"));
        if (!channel) return { skipped: "No eligible contact channel found." };
        await progress(80, `Writing ${channel} pitch`);
        return generatePitch(tx, userId, { projectId, channel, campaignId: (task.params.campaignId as string) ?? null });
      });
    }
    return { research, score: { score: score.score, priority: score.priority }, pitch };
  },

  async followups({ userId }) { return withUser(userId, (tx) => prepareFollowups(tx, userId)); },
  async sync_inbox({ userId }) { return syncInbox(userId); },
  async send_approved({ userId }) { return sendApproved(userId); },
  async send({ userId, task }) { return sendMessage(userId, String(task.params.messageId), "user", false); },
};

const NON_RETRYABLE = [AiNotConfiguredError];

/** Claims and runs one queued task. Returns false when the queue is empty. */
export async function runNextTask(workerId: string): Promise<boolean> {
  const sql = sqlAdmin();
  const [task] = await sql<TaskRow[]>`
    update tasks set status = 'running', locked_at = now(), locked_by = ${workerId}, attempts = attempts + 1, started_at = coalesce(started_at, now())
    where id = (select id from tasks where status = 'queued' and run_after <= now() order by run_after, created_at for update skip locked limit 1)
    returning id, user_id, command_id, type, params, attempts, max_attempts`;
  if (!task) return false;
  const progress = async (pct: number, note: string) => {
    await sql`update tasks set progress = ${Math.max(0, Math.min(100, pct))}, progress_note = ${note.slice(0, 300)} where id = ${task.id}`;
  };
  const handler = handlers[task.type];
  try {
    if (!handler) throw new Error(`Unknown task type ${task.type}`);
    const [{ stop }] = await sql<{ stop: boolean }[]>`select emergency_stop as stop from settings where user_id = ${task.user_id}`;
    if (stop && ["send", "send_approved"].includes(task.type)) throw Object.assign(new Error("Emergency stop is on."), { final: true });
    const result = await handler({ userId: task.user_id, task, progress });
    await sql`update tasks set status = 'succeeded', progress = 100, result = ${sql.json((result ?? {}) as never)}, error = null, finished_at = now() where id = ${task.id}`;
  } catch (e) {
    const err = e as Error & { final?: boolean };
    // Busy or rate-limited services get more, slower retries than other errors.
    const transient = isTransientError(err.message);
    const retry = !err.final && !NON_RETRYABLE.some((c) => err instanceof c) && task.attempts < (transient ? Math.max(task.max_attempts, 5) : task.max_attempts);
    await sql`update tasks set status = ${retry ? "queued" : "failed"}, error = ${err.message.slice(0, 1000)}, locked_at = null,
      run_after = now() + make_interval(mins => ${retry ? (transient ? 5 : 2) * task.attempts : 0}), finished_at = ${retry ? null : new Date()} where id = ${task.id}`;
    if (!retry) await withUser(task.user_id, (tx) => logActivity(tx, task.user_id, "worker", "task_failed", { entityType: "task", entityId: task.id, details: { type: task.type, error: err.message.slice(0, 300) } }));
  }
  if (task.command_id) await finishCommandIfDone(task.command_id);
  return true;
}

async function finishCommandIfDone(commandId: string) {
  const sql = sqlAdmin();
  const [c] = await sql<{ status: string }[]>`select status from commands where id = ${commandId}`;
  if (!c || !["running", "planning"].includes(c.status)) return;
  const rows = await sql<{ type: string; status: string; result: Record<string, unknown> | null; error: string | null }[]>`select type, status, result, error from tasks where command_id = ${commandId}`;
  if (rows.some((r) => ["queued", "running"].includes(r.status))) return;
  if (c.status === "planning") {
    // The planning task itself failed.
    const failed = rows.find((r) => r.type === "command" && r.status === "failed");
    if (failed) await sql`update commands set status = 'failed', summary = ${failed.error}, finished_at = now() where id = ${commandId}`;
    return;
  }
  const discovered = rows.filter((r) => r.type === "discover").reduce((n, r) => n + (((r.result?.newProjectIds as string[]) ?? []).length), 0);
  const researched = rows.filter((r) => r.type === "pipeline" && r.status === "succeeded").length;
  const pitches = rows.filter((r) => (r.type === "pitch" && (r.result as { messageId?: string })?.messageId) || (r.type === "pipeline" && (r.result?.pitch as { messageId?: string })?.messageId)).length;
  const failed = rows.filter((r) => r.status === "failed").length;
  const discoverErrors = rows.filter((r) => r.type === "discover").flatMap((r) => Object.entries((r.result?.errors as Record<string, string>) ?? {}).map(([k, v]) => `${k}: ${v}`));
  const parts = [discovered && `${discovered} new project(s) discovered`, researched && `${researched} researched and scored`, pitches && `${pitches} pitch(es) ready for review`, failed && `${failed} step(s) failed`].filter(Boolean);
  const SOURCE_NAMES: Record<string, string> = { defillama_listing: "DefiLlama new listings", defillama_raise: "DefiLlama funding", web_search: "web search", job_boards: "job boards" };
  const found = rows.filter((r) => r.type === "discover").map((r) => {
    const counts = (r.result?.counts as Record<string, number>) ?? {}, stats = (r.result?.stats as Record<string, number>) ?? {};
    return Object.entries(counts).map(([k, v]) => `${SOURCE_NAMES[k] ?? k} ${v}${k === "web_search" && stats.web_results != null ? ` (from ${stats.web_results} search results)` : ""}`).join(", ");
  }).filter(Boolean);
  const busy = rows.some((r) => r.status === "failed" && isTransientError(r.error ?? ""));
  const hint = busy ? " Some steps failed because the AI service was busy or over its free limit. Retry them later from Project Research (tick the projects, then Research)." : "";
  const summary = `${parts.join(", ") || "Finished"}.${hint}${found.length ? ` Candidates found: ${found.join("; ")}.` : ""}${discoverErrors.length ? ` Source issues: ${discoverErrors.join("; ")}` : ""}`;
  await sql`update commands set status = ${failed && !parts.slice(0, 3).some(Boolean) ? "failed" : "completed"}, summary = ${summary}, finished_at = now() where id = ${commandId}`;
}

export function isTransientError(message: string) {
  return /error (429|500|502|503|504)\b|rate limit|too many requests|overloaded|unavailable|timed? ?out|fetch failed|ECONNRESET/i.test(message);
}

/** Re-queue tasks whose worker died mid-run. */
export async function recoverStaleTasks() {
  await sqlAdmin()`update tasks set status = 'queued', locked_at = null where status = 'running' and locked_at < now() - interval '20 minutes' and attempts < max_attempts`;
  await sqlAdmin()`update tasks set status = 'failed', error = 'Worker stopped while running this task', finished_at = now() where status = 'running' and locked_at < now() - interval '20 minutes'`;
}
