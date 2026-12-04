import { redirect } from "next/navigation";
import { headers } from "next/headers";

/** Redirect back to a page with a success or error notice. Call outside try/catch (redirect throws). */
export function back(path: string, message: string, isError = false): never {
  const [base] = path.split("#");
  const url = new URL(base, "http://x");
  url.searchParams.delete("ok"); url.searchParams.delete("err");
  url.searchParams.set(isError ? "err" : "ok", message.slice(0, 400));
  redirect(`${url.pathname}${url.search}`);
}

/** The page the form was submitted from (for actions used on several pages). */
export async function referer(fallback: string) {
  const r = (await headers()).get("referer");
  try { return r ? new URL(r).pathname + new URL(r).search : fallback; } catch { return fallback; }
}

export const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
export const list = (fd: FormData, k: string) => str(fd, k).split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
export const num = (fd: FormData, k: string, d = 0) => { const n = Number(fd.get(k)); return Number.isFinite(n) && String(fd.get(k) ?? "") !== "" ? n : d; };
export const bool = (fd: FormData, k: string) => fd.get(k) === "on" || fd.get(k) === "true";
