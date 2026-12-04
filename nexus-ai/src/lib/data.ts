import type { Tx } from "./db";
import { logActivity, type Actor } from "./activity";
import type { Candidate } from "./sources/defillama";
import { cleanXHandle, dedupeKey, domainOf } from "./sources/normalize";

export type Profile = {
  display_name: string; headline: string; bio: string;
  services: { name: string; description: string }[]; interests: string[];
  achievements: { title: string; detail: string; url: string }[];
  past_work: { client: string; project: string; description: string; url: string }[];
  rates_policy: string; tone_notes: string; signature: string; booking_url: string; website: string; x_handle: string; telegram_handle: string;
};

export type Settings = {
  outreach_mode: "manual" | "approval" | "automation"; emergency_stop: boolean; daily_send_limit: number; min_score_to_pitch: number;
  send_window_start: string; send_window_end: string; send_days: number[]; followup_interval_days: number; max_followups: number;
  automation_disclosure: string; scoring_weights: Record<string, number>; priority_thresholds: { high: number; medium: number; low: number };
  ai_model: string; timezone: string;
};

export type Project = {
  id: string; name: string; website: string | null; domain: string | null; x_handle: string | null; chains: string[];
  category: string | null; stage: string | null; description: string; status: string; score: number | null; priority: string | null;
  score_breakdown: ScoreFactor[]; discovered_via: string; notes: string; last_contacted_at: Date | null; next_followup_at: Date | null;
  created_at: Date; updated_at: Date;
};
export type ScoreFactor = { key: string; label: string; weight: number; value: number; points: number; reason: string };

export type Evidence = {
  id: string; kind: string; title: string; summary: string; source_url: string | null; source_name: string;
  published_at: Date | null; observed_at: Date; expires_at: Date | null; verified: boolean;
};

export async function loadProfile(tx: Tx, userId: string): Promise<Profile> {
  const [p] = await tx<Profile[]>`select * from profiles where user_id = ${userId}`;
  return p;
}
export async function loadSettings(tx: Tx, userId: string): Promise<Settings> {
  const [s] = await tx<Settings[]>`select * from settings where user_id = ${userId}`;
  return s;
}
export async function loadProject(tx: Tx, projectId: string): Promise<Project | null> {
  const [p] = await tx<Project[]>`select * from projects where id = ${projectId}`;
  return p ?? null;
}
export async function activeEvidence(tx: Tx, projectId: string): Promise<Evidence[]> {
  return tx<Evidence[]>`select * from evidence where project_id = ${projectId} and (expires_at is null or expires_at > now()) order by coalesce(published_at, observed_at) desc`;
}

/** Insert a discovered project, or merge into the existing one. Returns id and whether it is new. */
export async function upsertCandidate(tx: Tx, userId: string, c: Candidate): Promise<{ id: string; created: boolean }> {
  const key = dedupeKey(c.name, c.website);
  const xh = cleanXHandle(c.x_handle);
  // Also match an existing project by name or X handle to avoid near-duplicates.
  const existing = await tx<{ id: string }[]>`
    select id from projects where user_id = ${userId} and (dedupe_key = ${key} or lower(name) = ${c.name.toLowerCase()} or (${xh}::text is not null and lower(x_handle) = lower(${xh})))
    limit 1`;
  let id: string, created = false;
  if (existing[0]) {
    id = existing[0].id;
    await tx`update projects set
      website = coalesce(website, ${c.website ?? null}), domain = coalesce(domain, ${domainOf(c.website)}),
      x_handle = coalesce(x_handle, ${xh}), category = coalesce(category, ${c.category ?? null}),
      chains = (select array(select distinct unnest(chains || ${c.chains}::text[]))),
      description = case when description = '' then ${c.description ?? ""} else description end, updated_at = now()
      where id = ${id}`;
  } else {
    const [row] = await tx<{ id: string }[]>`
      insert into projects (user_id, name, dedupe_key, website, domain, x_handle, chains, category, description, discovered_via)
      values (${userId}, ${c.name.slice(0, 200)}, ${key}, ${c.website ?? null}, ${domainOf(c.website)}, ${xh}, ${c.chains}, ${c.category ?? null}, ${(c.description ?? "").slice(0, 2000)}, ${c.source})
      returning id`;
    id = row.id; created = true;
  }
  for (const e of c.evidence) {
    await tx`insert into evidence (user_id, project_id, kind, title, summary, source_url, source_name, published_at, expires_at)
      values (${userId}, ${id}, ${e.kind}, ${e.title.slice(0, 300)}, ${e.summary.slice(0, 2000)}, ${e.source_url}, ${e.source_name}, ${e.published_at}, ${e.expires_at ?? null})
      on conflict do nothing`;
  }
  return { id, created };
}

export async function setProjectStatus(tx: Tx, userId: string, projectId: string, status: string, actor: Actor, reason?: string) {
  const [p] = await tx<{ status: string }[]>`select status from projects where id = ${projectId}`;
  if (!p || p.status === status) return;
  await tx`update projects set status = ${status}, updated_at = now() where id = ${projectId}`;
  await logActivity(tx, userId, actor, "status_changed", { entityType: "project", entityId: projectId, details: { from: p.status, to: status, reason } });
}

// Statuses that represent progress beyond pitching. Automatic updates never move a project backwards past these.
export const STATUS_ORDER = ["discovered", "researching", "qualified", "pitch_generated", "awaiting_approval", "contacted", "replied", "interested", "negotiating", "meeting_scheduled", "client_acquired"];
export function isAhead(current: string, next: string) {
  return STATUS_ORDER.indexOf(next) > STATUS_ORDER.indexOf(current);
}
