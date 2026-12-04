"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";

export function SubmitButton({ children, className = "btn-primary", pendingText, confirm, name, value }: {
  children: ReactNode; className?: string; pendingText?: string; confirm?: string; name?: string; value?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" name={name} value={value} className={className} disabled={pending}
      onClick={(e) => { if (confirm && !window.confirm(confirm)) e.preventDefault(); }}>
      {pending ? (pendingText ?? "Working…") : children}
    </button>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn-secondary btn-sm" onClick={async () => { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); }}>
      {done ? "Copied" : label}
    </button>
  );
}

/** Refreshes server data every few seconds while `active` (used for live task progress). */
export function AutoRefresh({ active, seconds = 4 }: { active: boolean; seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [active, seconds, router]);
  return active ? <span className="inline-flex items-center gap-1 text-xs text-slate-500"><span className="h-2 w-2 animate-pulse rounded-full bg-brand-500" />Live</span> : null;
}

export function DownloadTextButton({ filename, text }: { filename: string; text: string }) {
  return (
    <button type="button" className="btn-secondary btn-sm" onClick={() => {
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: filename });
      a.click(); URL.revokeObjectURL(url);
    }}>Download</button>
  );
}
