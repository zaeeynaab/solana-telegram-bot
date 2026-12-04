import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { sqlAdmin, withUser } from "./db";
import { DEFAULT_SCHEDULES } from "./schedules";
import { nextRun } from "./cron";

export async function createUser(email: string, password: string, name: string) {
  const sql = sqlAdmin();
  const normalized = email.trim().toLowerCase();
  const hash = await bcrypt.hash(password, 12);
  const [{ count }] = await sql<{ count: number }[]>`select count(*)::int as count from users`;
  const isFirst = count === 0;
  const [user] = await sql<{ id: string }[]>`
    insert into users (email, password_hash, name, is_admin) values (${normalized}, ${hash}, ${name.trim()}, ${isFirst})
    returning id`;

  let starter: Record<string, unknown> = { display_name: name.trim() };
  if (isFirst) {
    try {
      starter = JSON.parse(fs.readFileSync(path.join(process.cwd(), "config", "starter-profile.json"), "utf8"));
    } catch { /* optional file */ }
  }
  await withUser(user.id, async (tx) => {
    await tx`insert into profiles (user_id, display_name, headline, bio, services, interests, tone_notes, rates_policy)
      values (${user.id}, ${String(starter.display_name ?? name)}, ${String(starter.headline ?? "")}, ${String(starter.bio ?? "")},
        ${tx.json((starter.services ?? []) as never)}, ${(starter.interests as string[]) ?? []},
        ${String(starter.tone_notes ?? "")}, ${String(starter.rates_policy ?? "")})`;
    await tx`insert into settings (user_id) values (${user.id})`;
    for (const s of DEFAULT_SCHEDULES) {
      await tx`insert into schedules (user_id, name, task_type, cron, params, enabled, next_run_at)
        values (${user.id}, ${s.name}, ${s.task_type}, ${s.cron}, ${tx.json(s.params as never)}, ${s.enabled}, ${nextRun(s.cron)})`;
    }
    await tx`insert into activity_log (user_id, actor, action) values (${user.id}, 'system', 'account_created')`;
  });
  return { id: user.id, isFirst };
}
