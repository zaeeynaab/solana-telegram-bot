import type { Tx } from "./db";

export type Actor = "user" | "ai" | "worker" | "system";

export async function logActivity(
  tx: Tx,
  userId: string,
  actor: Actor,
  action: string,
  opts: { entityType?: string; entityId?: string | null; details?: Record<string, unknown> } = {},
) {
  await tx`insert into activity_log (user_id, actor, action, entity_type, entity_id, details)
    values (${userId}, ${actor}, ${action}, ${opts.entityType ?? null}, ${opts.entityId ?? null}, ${tx.json((opts.details ?? {}) as never)})`;
}
