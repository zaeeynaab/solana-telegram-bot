"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { back, bool, list, str } from "@/lib/action";

const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
const parts = (l: string) => l.split("|").map((x) => x.trim());
const urlOrEmpty = z.union([z.literal(""), z.url()]);

export async function saveProfile(fd: FormData) {
  const user = await requireUser();
  const services = lines(str(fd, "services")).map((l) => { const [name, ...rest] = l.split(/\s+[-–:]\s+/); return { name: name.trim(), description: rest.join(" - ").trim() }; });
  const achievements = lines(str(fd, "achievements")).map((l) => { const [title, detail = "", url = ""] = parts(l); return { title, detail, url }; });
  const past_work = lines(str(fd, "past_work")).map((l) => { const [client, project = "", description = "", url = ""] = parts(l); return { client, project, description, url }; });
  const checks = z.object({ website: urlOrEmpty, booking_url: urlOrEmpty }).safeParse({ website: str(fd, "website"), booking_url: str(fd, "booking_url") });
  if (!checks.success) back("/profile", "Website and booking link must be full URLs starting with https://", true);
  if (!services.length) back("/profile", "Add at least one service.", true);
  await withUser(user.id, async (tx) => {
    await tx`update profiles set display_name = ${str(fd, "display_name")}, headline = ${str(fd, "headline")}, bio = ${str(fd, "bio")},
      services = ${tx.json(services)}, interests = ${list(fd, "interests")}, achievements = ${tx.json(achievements)}, past_work = ${tx.json(past_work)},
      rates_policy = ${str(fd, "rates_policy")}, tone_notes = ${str(fd, "tone_notes")}, signature = ${String(fd.get("signature") ?? "").trim()},
      booking_url = ${str(fd, "booking_url")}, website = ${str(fd, "website")}, x_handle = ${str(fd, "x_handle").replace(/^@/, "")},
      telegram_handle = ${str(fd, "telegram_handle").replace(/^@/, "")}, updated_at = now()`;
    await logActivity(tx, user.id, "user", "profile_updated");
  });
  revalidatePath("/profile");
  back("/profile", "Profile saved. New pitches will use it.");
}

const MAX_FILE = 10 * 1024 * 1024;
const ALLOWED_MIME = /^(application\/pdf|image\/(png|jpeg|webp|gif)|video\/(mp4|quicktime|webm)|text\/plain|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|presentationml\.presentation))$/;

export async function addPortfolioItem(fd: FormData) {
  const user = await requireUser();
  const title = str(fd, "title"), url = str(fd, "url"), description = str(fd, "description"), kind = str(fd, "kind") || "link";
  if (!title) back("/profile#portfolio", "Give the item a title.", true);
  if (url && !urlOrEmpty.safeParse(url).success) back("/profile#portfolio", "The link must be a full URL starting with https://", true);
  const file = fd.get("file");
  let fileData: Buffer | null = null, fileName: string | null = null, mime: string | null = null;
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_FILE) back("/profile#portfolio", "Files must be 10 MB or smaller. For videos, add a YouTube/Drive link instead.", true);
    if (!ALLOWED_MIME.test(file.type)) back("/profile#portfolio", "Unsupported file type. Use PDF, image, MP4/MOV/WebM, TXT, DOCX or PPTX.", true);
    fileData = Buffer.from(await file.arrayBuffer()); fileName = file.name.slice(0, 200); mime = file.type;
  }
  if (!url && !fileData) back("/profile#portfolio", "Add a link or upload a file.", true);
  await withUser(user.id, async (tx) => {
    await tx`insert into portfolio_items (user_id, title, description, url, kind, file_name, file_mime, file_size, file_data, approved_for_sharing)
      values (${user.id}, ${title}, ${description}, ${url}, ${fileData ? "file" : kind}, ${fileName}, ${mime}, ${fileData?.length ?? null}, ${fileData}, ${bool(fd, "approved_for_sharing")})`;
    await logActivity(tx, user.id, "user", "portfolio_item_added", { details: { title } });
  });
  back("/profile#portfolio", "Portfolio item added.");
}

export async function portfolioAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "id");
  await withUser(user.id, async (tx) => {
    if (str(fd, "op") === "delete") await tx`delete from portfolio_items where id = ${id}`;
    else await tx`update portfolio_items set approved_for_sharing = not approved_for_sharing where id = ${id}`;
  });
  back("/profile#portfolio", "Portfolio updated.");
}
