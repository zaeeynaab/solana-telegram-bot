"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { back, bool, list, num, referer, str } from "@/lib/action";
import { enqueueTask } from "@/lib/tasks";
import { setProjectStatus } from "@/lib/data";
import { STATUS_LABELS } from "@/components/ui";
import { cleanXHandle, dedupeKey, domainOf, normalizeEmail } from "@/lib/sources/normalize";
import { randomToken } from "@/lib/crypto";

const SOURCES = ["defillama_listing", "defillama_raise", "web_search", "job_boards"] as const;

export async function startDiscovery(fd: FormData) {
  const user = await requireUser();
  const sources = fd.getAll("sources").map(String).filter((s): s is (typeof SOURCES)[number] => (SOURCES as readonly string[]).includes(s));
  if (!sources.length) back("/discover", "Choose at least one source.", true);
  const params = {
    limit: Math.max(1, Math.min(50, num(fd, "limit", 15))), chains: list(fd, "chains"), categories: list(fd, "categories"), stages: list(fd, "stages"),
    keywords: list(fd, "keywords"), services: list(fd, "services"), location: str(fd, "location") || null, days: Math.max(1, Math.min(365, num(fd, "days", 60))),
    sources, pipeline: bool(fd, "pipeline"), pitch: bool(fd, "pitch"), channel: "auto", useInterests: bool(fd, "useInterests"),
  };
  await withUser(user.id, async (tx) => {
    const [s] = await tx<{ job_feeds: string[] }[]>`select job_feeds from settings`;
    await enqueueTask(tx, user.id, "discover", { ...params, ...(s.job_feeds.length ? { job_feeds: s.job_feeds } : {}) });
    await logActivity(tx, user.id, "user", "discovery_started", { details: params });
  });
  back("/discover", "Discovery started. New projects will appear below as they are found.");
}

const ManualProject = z.object({ name: z.string().min(1).max(200), website: z.string().max(300), x_handle: z.string().max(100), notes: z.string().max(5000) });

export async function addProject(fd: FormData) {
  const user = await requireUser();
  const p = ManualProject.safeParse({ name: str(fd, "name"), website: str(fd, "website"), x_handle: str(fd, "x_handle"), notes: str(fd, "notes") });
  if (!p.success) back("/discover", "Enter at least a project name.", true);
  const website = p.data.website ? (p.data.website.startsWith("http") ? p.data.website : `https://${p.data.website}`) : null;
  if (website) { try { new URL(website); } catch { back("/discover", "That website address is not valid.", true); } }
  const research = bool(fd, "research");
  const id = await withUser(user.id, async (tx) => {
    const key = dedupeKey(p.data.name, website);
    const [existing] = await tx<{ id: string }[]>`select id from projects where dedupe_key = ${key} or lower(name) = ${p.data.name.toLowerCase()}`;
    if (existing) return existing.id;
    const [row] = await tx<{ id: string }[]>`insert into projects (user_id, name, dedupe_key, website, domain, x_handle, notes, discovered_via)
      values (${user.id}, ${p.data.name}, ${key}, ${website}, ${domainOf(website)}, ${cleanXHandle(p.data.x_handle)}, ${p.data.notes}, 'manual') returning id`;
    await logActivity(tx, user.id, "user", "project_added", { entityType: "project", entityId: row.id, details: { name: p.data.name } });
    if (research) await enqueueTask(tx, user.id, "pipeline", { projectId: row.id, pitch: false });
    return row.id;
  });
  redirect(`/projects/${id}?ok=${encodeURIComponent(research ? "Project added. Research has started." : "Project added.")}`);
}

export async function runProjectTask(fd: FormData) {
  const user = await requireUser();
  const projectId = str(fd, "projectId");
  const type = str(fd, "type");
  if (!["research", "score", "pipeline", "pitch"].includes(type)) back(await referer("/research"), "Unknown action.", true);
  await withUser(user.id, async (tx) => {
    await enqueueTask(tx, user.id, type, { projectId, channel: str(fd, "channel") || "auto", pitch: false, instructions: str(fd, "instructions") || undefined });
  });
  const label = { research: "Research", score: "Scoring", pipeline: "Research and scoring", pitch: "Pitch writing" }[type];
  back(await referer(`/projects/${projectId}`), `${label} started. This page updates automatically.`);
}

export async function bulkResearch(fd: FormData) {
  const user = await requireUser();
  const ids = fd.getAll("projectIds").map(String).slice(0, 50);
  if (!ids.length) back("/research", "Select at least one project.", true);
  await withUser(user.id, async (tx) => { for (const id of ids) await enqueueTask(tx, user.id, "pipeline", { projectId: id, pitch: false }); });
  back("/research", `Research started for ${ids.length} project(s).`);
}

export async function updateProject(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "projectId");
  const status = str(fd, "status");
  if (status && !STATUS_LABELS[status]) back(`/projects/${id}`, "Unknown status.", true);
  const website = str(fd, "website");
  await withUser(user.id, async (tx) => {
    await tx`update projects set notes = ${str(fd, "notes")}, website = ${website || null}, domain = ${domainOf(website)}, x_handle = ${cleanXHandle(str(fd, "x_handle"))},
      category = ${str(fd, "category") || null}, chains = ${list(fd, "chains")}, updated_at = now() where id = ${id}`;
    if (status) await setProjectStatus(tx, user.id, id, status, "user", "Changed manually");
    if (status === "opted_out") {
      await tx`update contacts set opted_out = true, opted_out_at = now() where project_id = ${id}`;
      await tx`update messages set status = 'rejected', review_notes = 'Cancelled: marked opted out' where project_id = ${id} and direction = 'out' and status in ('draft','awaiting_approval','approved')`;
    }
    if (status === "rejected") await tx`update messages set status = 'rejected', review_notes = 'Cancelled: marked rejected' where project_id = ${id} and direction = 'out' and status in ('draft','awaiting_approval','approved') and kind <> 'reply'`;
  });
  revalidatePath(`/projects/${id}`);
  back(`/projects/${id}`, "Project updated.");
}

export async function quickStatus(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "projectId"), status = str(fd, "status");
  if (!STATUS_LABELS[status]) back(await referer("/contacts"), "Unknown status.", true);
  await withUser(user.id, (tx) => setProjectStatus(tx, user.id, id, status, "user", "Changed manually"));
  back(await referer("/contacts"), `Status changed to ${STATUS_LABELS[status]}.`);
}

export async function archiveProject(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "projectId");
  await withUser(user.id, (tx) => tx`update projects set archived = not archived where id = ${id}`);
  back(await referer("/research"), "Updated.");
}

export async function deleteProject(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "projectId");
  await withUser(user.id, async (tx) => {
    const [p] = await tx<{ name: string }[]>`delete from projects where id = ${id} returning name`;
    await logActivity(tx, user.id, "user", "project_deleted", { details: { name: p?.name } });
  });
  redirect("/research?ok=Project deleted.");
}

const ContactSchema = z.object({
  name: z.string().max(200), role: z.string().max(200), email: z.union([z.literal(""), z.email()]), x_handle: z.string().max(100),
  telegram_username: z.string().max(100), whatsapp_number: z.string().max(40), source_url: z.string().max(500), notes: z.string().max(3000),
});

export async function saveContact(fd: FormData) {
  const user = await requireUser();
  const projectId = str(fd, "projectId") || null;
  const id = str(fd, "contactId");
  const c = ContactSchema.safeParse({ name: str(fd, "name"), role: str(fd, "role"), email: str(fd, "email"), x_handle: str(fd, "x_handle"),
    telegram_username: str(fd, "telegram_username"), whatsapp_number: str(fd, "whatsapp_number"), source_url: str(fd, "source_url"), notes: str(fd, "notes") });
  const path = await referer(projectId ? `/projects/${projectId}` : "/contacts");
  if (!c.success) back(path, c.error.issues[0].message, true);
  const d = c.data;
  if (!d.email && !d.x_handle && !d.telegram_username && !d.whatsapp_number && !d.name) back(path, "Enter at least a name or one contact detail.", true);
  const optIn = bool(fd, "whatsapp_opt_in");
  await withUser(user.id, async (tx) => {
    const vals = { email: d.email ? normalizeEmail(d.email) : null, x: cleanXHandle(d.x_handle), tg: d.telegram_username.replace(/^@/, "") || null, wa: d.whatsapp_number.replace(/[^\d+]/g, "") || null };
    if (id) {
      await tx`update contacts set name = ${d.name}, role = ${d.role}, email = ${vals.email}, x_handle = ${vals.x}, telegram_username = ${vals.tg}, whatsapp_number = ${vals.wa},
        whatsapp_opt_in = ${optIn}, source_url = ${d.source_url || null}, notes = ${d.notes} where id = ${id}`;
    } else {
      await tx`insert into contacts (user_id, project_id, name, role, email, x_handle, telegram_username, whatsapp_number, whatsapp_opt_in, source_url, notes)
        values (${user.id}, ${projectId}, ${d.name}, ${d.role}, ${vals.email}, ${vals.x}, ${vals.tg}, ${vals.wa}, ${optIn}, ${d.source_url || null}, ${d.notes})`;
    }
    if (optIn) await logActivity(tx, user.id, "user", "whatsapp_opt_in_recorded", { details: { number: vals.wa } });
  });
  back(path, "Contact saved.");
}

export async function contactOptOut(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "contactId");
  const path = await referer("/contacts");
  await withUser(user.id, async (tx) => {
    const [c] = await tx<{ opted_out: boolean; email: string | null; telegram_chat_id: string | null; whatsapp_number: string | null; x_handle: string | null }[]>`
      update contacts set opted_out = not opted_out, opted_out_at = case when opted_out then null else now() end where id = ${id}
      returning opted_out, email, telegram_chat_id::text, whatsapp_number, x_handle`;
    const addrs: [string, string | null][] = [["email", c.email], ["telegram", c.telegram_chat_id], ["whatsapp", c.whatsapp_number?.replace(/\D/g, "") ?? null], ["x", c.x_handle?.toLowerCase() ?? null]];
    for (const [ch, a] of addrs) {
      if (!a) continue;
      if (c.opted_out) await tx`insert into opt_outs (user_id, channel, address, reason) values (${user.id}, ${ch}, ${a}, 'Marked manually') on conflict do nothing`;
      else await tx`delete from opt_outs where channel = ${ch} and address = ${a}`;
    }
    if (c.opted_out) await tx`update messages set status = 'rejected', review_notes = 'Cancelled: contact opted out' where contact_id = ${id} and direction = 'out' and status in ('draft','awaiting_approval','approved')`;
    await logActivity(tx, user.id, "user", c.opted_out ? "opt_out_recorded" : "opt_out_removed", { entityType: "contact", entityId: id });
  });
  back(path, "Opt-out status updated.");
}

export async function createTelegramInvite(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "contactId");
  await withUser(user.id, (tx) => tx`update contacts set link_code = coalesce(link_code, ${randomToken(9)}) where id = ${id}`);
  back(await referer("/contacts"), "Telegram invite link created.");
}

export async function deleteContact(fd: FormData) {
  const user = await requireUser();
  await withUser(user.id, (tx) => tx`delete from contacts where id = ${str(fd, "contactId")}`);
  back(await referer("/contacts"), "Contact deleted.");
}
