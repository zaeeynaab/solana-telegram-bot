import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { AuthForm } from "@/components/auth-form";
import { login } from "@/app/actions/auth";
import { getUser, signupAllowed } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

export default async function LoginPage() {
  if (await getUser()) redirect("/dashboard");
  const canSignup = await signupAllowed();
  return (
    <AuthShell title="Sign in" subtitle="Your AI client acquisition assistant.">
      <AuthForm action={login} mode="login" />
      {canSignup && <p className="mt-4 text-center text-sm text-slate-500">New here? <Link className="text-brand-700 hover:underline" href="/signup">Create your account</Link></p>}
    </AuthShell>
  );
}
