import Link from "next/link";
import type { ReactNode } from "react";

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-sm text-slate-500">{description}</p>}
      </div>
      {actions && <div className="flex min-w-0 max-w-full flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className = "", padded = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; padded?: boolean }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <h2 className="min-w-0 text-sm font-semibold text-slate-800">{title}</h2>
          {actions && <div className="flex min-w-0 max-w-full flex-wrap gap-2">{actions}</div>}
        </header>
      )}
      <div className={padded ? "p-4" : ""}>{children}</div>
    </section>
  );
}

const TONES = {
  gray: "bg-slate-100 text-slate-700", green: "bg-emerald-50 text-emerald-700 ring-emerald-200", red: "bg-rose-50 text-rose-700 ring-rose-200",
  amber: "bg-amber-50 text-amber-800 ring-amber-200", blue: "bg-sky-50 text-sky-700 ring-sky-200", violet: "bg-brand-50 text-brand-700 ring-brand-200",
};
export type Tone = keyof typeof TONES;
export function Badge({ tone = "gray", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex max-w-full items-center truncate whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ring-transparent ${TONES[tone]}`}>{children}</span>;
}

export function Stat({ label, value, hint, href }: { label: string; value: ReactNode; hint?: ReactNode; href?: string }) {
  const inner = (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-200">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
  return href ? <Link href={href}>{inner}</Link> : inner;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
      <p className="text-sm font-medium text-slate-700">{title}</p>
      {children && <div className="mt-2 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function Notice({ params }: { params: Record<string, string | string[] | undefined> }) {
  const ok = typeof params.ok === "string" ? params.ok : null;
  const err = typeof params.err === "string" ? params.err : null;
  if (!ok && !err) return null;
  return (
    <div role="status" className={`mb-4 rounded-lg border px-4 py-3 text-sm ${err ? "border-rose-200 bg-rose-50 text-rose-800" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}>
      {err ?? ok}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export const STATUS_LABELS: Record<string, string> = {
  discovered: "Discovered", researching: "Researching", qualified: "Qualified", pitch_generated: "Pitch generated", awaiting_approval: "Awaiting approval",
  contacted: "Contacted", replied: "Replied", interested: "Interested", negotiating: "Negotiating", meeting_scheduled: "Meeting scheduled",
  client_acquired: "Client acquired", rejected: "Rejected", opted_out: "Opted out",
};
export const STATUS_TONE: Record<string, Tone> = {
  discovered: "gray", researching: "blue", qualified: "violet", pitch_generated: "violet", awaiting_approval: "amber", contacted: "blue",
  replied: "green", interested: "green", negotiating: "green", meeting_scheduled: "green", client_acquired: "green", rejected: "red", opted_out: "red",
};
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "gray"}>{STATUS_LABELS[status] ?? status}</Badge>;
}

export const PRIORITY_TONE: Record<string, Tone> = { high: "green", medium: "amber", low: "gray", not_qualified: "red" };
export const PRIORITY_LABELS: Record<string, string> = { high: "High priority", medium: "Medium priority", low: "Low priority", not_qualified: "Not qualified" };
export function PriorityBadge({ priority, score }: { priority: string | null; score?: number | null }) {
  if (!priority) return <Badge>Not scored</Badge>;
  return <Badge tone={PRIORITY_TONE[priority]}>{score != null ? `${score} · ` : ""}{PRIORITY_LABELS[priority]}</Badge>;
}

export const MSG_STATUS_TONE: Record<string, Tone> = {
  draft: "gray", awaiting_approval: "amber", approved: "violet", sending: "blue", sent: "green", manual_sent: "green", failed: "red", rejected: "gray", received: "blue",
};
export const MSG_STATUS_LABELS: Record<string, string> = {
  draft: "Draft", awaiting_approval: "Awaiting approval", approved: "Approved (queued)", sending: "Sending: check outcome", sent: "Sent", manual_sent: "Sent manually",
  failed: "Failed", rejected: "Discarded", received: "Received",
};

export function ExternalLink({ href, children }: { href: string; children?: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-brand-700 hover:underline">{children ?? href}</a>;
}
