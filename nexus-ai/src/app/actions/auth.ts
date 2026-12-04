"use server";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { z } from "zod";
import { createSession, destroySession, verifyPassword, signupAllowed, loginThrottled, recordLoginFailure, clearLoginFailures } from "@/lib/auth";
import { createUser } from "@/lib/bootstrap";
import { sqlAdmin } from "@/lib/db";

export async function login(_: unknown, fd: FormData) {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0] ?? "local";
  const key = `${ip}:${email}`;
  if (loginThrottled(key)) return { error: "Too many attempts. Try again in 15 minutes." };
  const userId = await verifyPassword(email, password);
  if (!userId) { recordLoginFailure(key); return { error: "Incorrect email or password." }; }
  clearLoginFailures(key);
  await createSession(userId);
  redirect("/dashboard");
}

const SignupSchema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(100),
  email: z.email("Enter a valid email"),
  password: z.string().min(10, "Use at least 10 characters").max(200),
});

export async function signup(_: unknown, fd: FormData) {
  if (!(await signupAllowed())) return { error: "Sign-up is closed on this installation." };
  const parsed = SignupSchema.safeParse({ name: fd.get("name"), email: fd.get("email"), password: fd.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const exists = await sqlAdmin()`select 1 from users where email = ${parsed.data.email.toLowerCase()}`;
  if (exists.length) return { error: "An account with this email already exists." };
  const user = await createUser(parsed.data.email, parsed.data.password, parsed.data.name);
  await createSession(user.id);
  redirect(user.isFirst ? "/profile?ok=Welcome! Your starting profile is loaded. Please review it." : "/profile?ok=Welcome! Start by completing your profile.");
}

export async function logout() {
  await destroySession();
  redirect("/login");
}
