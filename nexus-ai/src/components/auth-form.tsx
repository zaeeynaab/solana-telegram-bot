"use client";
import { useActionState } from "react";

type Action = (state: { error?: string } | undefined, fd: FormData) => Promise<{ error?: string } | undefined>;

export function AuthForm({ action, mode }: { action: Action; mode: "login" | "signup" }) {
  const [state, formAction, pending] = useActionState(action, undefined);
  return (
    <form action={formAction} className="space-y-4">
      {mode === "signup" && (
        <label className="block"><span className="label">Your name</span><input name="name" required className="input" autoComplete="name" /></label>
      )}
      <label className="block"><span className="label">Email</span><input name="email" type="email" required className="input" autoComplete="email" /></label>
      <label className="block"><span className="label">Password</span>
        <input name="password" type="password" required minLength={mode === "signup" ? 10 : 1} className="input" autoComplete={mode === "signup" ? "new-password" : "current-password"} />
      </label>
      {state?.error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{state.error}</p>}
      <button type="submit" className="btn-primary w-full" disabled={pending}>{pending ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
    </form>
  );
}
