import os from "node:os";
import { sqlAdmin, withUser } from "../lib/db";
import { nextRun } from "../lib/cron";
import { enqueueTask, recoverStaleTasks, runNextTask } from "../lib/tasks";
import { pollTelegram } from "../lib/engine/inbox";

const workerId = `${os.hostname()}:${process.pid}`;
const g = globalThis as unknown as { __nexusWorker?: boolean };

/** Enqueue a task for every schedule that is due (Africa/Lagos cron times). */
export async function tickSchedules() {
  const sql = sqlAdmin();
  const due = await sql<{ id: string; user_id: string; task_type: string; params: Record<string, unknown>; cron: string; timezone: string }[]>`
    select id, user_id, task_type, params, cron, timezone from schedules where enabled and next_run_at <= now()`;
  for (const s of due) {
    // Claim the schedule by moving next_run_at forward first, so two workers never both run it.
    const claimed = await sql`update schedules set last_run_at = now(), next_run_at = ${nextRun(s.cron, s.timezone)} where id = ${s.id} and next_run_at <= now() returning id`;
    if (!claimed.length) continue;
    const busy = await sql`select 1 from tasks where schedule_id = ${s.id} and status in ('queued','running') limit 1`;
    if (busy.length) continue; // previous run still going
    await withUser(s.user_id, (tx) => enqueueTask(tx, s.user_id, s.task_type, s.params, { scheduleId: s.id }));
  }
}

async function pollTelegramAll() {
  const users = await sqlAdmin()<{ user_id: string }[]>`select user_id from integrations where provider = 'telegram' and status = 'connected'`;
  for (const u of users) {
    try { await pollTelegram(u.user_id); } catch (e) { console.error("[worker] telegram poll:", (e as Error).message); }
  }
}

export function startWorker(opts: { concurrency?: number } = {}) {
  if (g.__nexusWorker) return;
  g.__nexusWorker = true;
  const concurrency = opts.concurrency ?? Number(process.env.WORKER_CONCURRENCY || 2);
  console.log(`[worker] started (${workerId}, concurrency ${concurrency})`);
  let stopping = false;

  const loop = async (slot: number) => {
    while (!stopping) {
      let worked = false;
      try { worked = await runNextTask(`${workerId}#${slot}`); } catch (e) { console.error("[worker] task loop:", (e as Error).message); }
      if (!worked) await new Promise((r) => setTimeout(r, 3000));
    }
  };
  for (let i = 0; i < concurrency; i++) void loop(i);

  const every = (ms: number, fn: () => Promise<void>, name: string) => {
    const run = async () => { try { await fn(); } catch (e) { console.error(`[worker] ${name}:`, (e as Error).message); } };
    void run();
    return setInterval(run, ms);
  };
  const timers = [
    every(30_000, tickSchedules, "schedules"),
    every(60_000, pollTelegramAll, "telegram"),
    every(5 * 60_000, recoverStaleTasks, "recover"),
  ];
  const stop = () => { stopping = true; timers.forEach(clearInterval); };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  return stop;
}
