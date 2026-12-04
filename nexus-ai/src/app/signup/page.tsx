import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { AuthForm } from "@/components/auth-form";
import { signup } from "@/app/actions/auth";
import { signupAllowed } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Create account" };

export default async function SignupPage() {
  if (!(await signupAllowed())) redirect("/login");
  return (
    <AuthShell title="Create your account" subtitle="Passwords are stored as secure hashes. Use at least 10 characters.">
      <AuthForm action={signup} mode="signup" />
      <p className="mt-4 text-center text-sm text-slate-500">Already have an account? <Link className="text-brand-700 hover:underline" href="/login">Sign in</Link></p>
    </AuthShell>
  );
}
