"use client";
import { useRef } from "react";
import { useFormStatus } from "react-dom";

const EXAMPLES = [
  "Find 30 early-stage Web3 projects globally that need video creators or content strategists. Prioritise DeFi, RWA and Solana projects. Research them, identify their marketing gaps and generate personalised pitches for approval.",
  "Find 20 new Solana projects looking for content creators.",
  "Find early-stage RWA projects preparing for launch.",
  "Research Kamino, Jito and Ondo Finance and identify their marketing needs.",
  "Prepare personalised video creation pitches for qualified prospects.",
  "Show me everyone who has not responded to my previous outreach.",
  "Prepare follow-up messages for interested prospects.",
];

function Submit() {
  const { pending } = useFormStatus();
  return <button className="btn-primary" disabled={pending}>{pending ? "Sending…" : "Run instruction"}</button>;
}

export function CommandBox({ action }: { action: (fd: FormData) => Promise<void> }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <form action={action} className="space-y-3">
      <textarea ref={ref} name="text" rows={3} required minLength={3} maxLength={2000} className="input text-base" placeholder="Tell NEXUS what to do, in plain English…" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLES.map((e) => (
            <button key={e} type="button" onClick={() => { if (ref.current) { ref.current.value = e; ref.current.focus(); } }}
              className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 hover:border-brand-200 hover:bg-brand-50">
              {e.length > 60 ? `${e.slice(0, 58)}…` : e}
            </button>
          ))}
        </div>
        <Submit />
      </div>
    </form>
  );
}
