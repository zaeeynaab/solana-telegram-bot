import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";
import { sqlAdmin } from "./db";
import { randomToken, sha256 } from "./crypto";
import { env } from "./env";

export const SESSION_COOKIE = "nexus_session";
const SESSION_DAYS = 30;

export type SessionUser = { id: string; email: string; name: string; is_admin: boolean };

export async function createSession(userId: string) {
  const token = randomToken();
  const ua = (await headers()).get("user-agent")?.slice(0, 200) ?? null;
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await sqlAdmin()`insert into sessions (user_id, token_hash, user_agent, expires_at) values (${userId}, ${sha256(token)}, ${ua}, ${expires})`;
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: env.APP_URL.startsWith("https://"), path: "/", expires,
  });
}

export async function getUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = await sqlAdmin()<SessionUser[]>`
    select u.id, u.email, u.name, u.is_admin from sessions s join users u on u.id = s.user_id
    where s.token_hash = ${sha256(token)} and s.expires_at > now()`;
  return rows[0] ?? null;
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getUser();
  if (!user) redirect("/login");
  return user;
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await sqlAdmin()`delete from sessions where token_hash = ${sha256(token)}`;
  jar.delete(SESSION_COOKIE);
}

// Simple in-memory brute-force protection (per server process).
const attempts = new Map<string, { n: number; until: number }>();
export function loginThrottled(key: string): boolean {
  const a = attempts.get(key);
  return !!a && a.n >= 5 && a.until > Date.now();
}
export function recordLoginFailure(key: string) {
  const a = attempts.get(key);
  const n = a && a.until > Date.now() ? a.n + 1 : 1;
  attempts.set(key, { n, until: Date.now() + 15 * 60_000 });
}
export function clearLoginFailures(key: string) { attempts.delete(key); }

export async function verifyPassword(email: string, password: string) {
  const rows = await sqlAdmin()<{ id: string; password_hash: string }[]>`select id, password_hash from users where email = ${email.trim().toLowerCase()}`;
  if (!rows[0]) { await bcrypt.compare(password, "$2b$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva"); return null; }
  return (await bcrypt.compare(password, rows[0].password_hash)) ? rows[0].id : null;
}

export async function signupAllowed(): Promise<boolean> {
  const mode = env.ALLOW_SIGNUP;
  if (mode === "true") return true;
  if (mode === "false") return false;
  const [{ count }] = await sqlAdmin()<{ count: number }[]>`select count(*)::int as count from users`;
  return count === 0;
}
