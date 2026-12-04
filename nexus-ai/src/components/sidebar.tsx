"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  LayoutDashboard, Sparkles, Radar, FileSearch, Target, PenLine, Megaphone, Inbox, Repeat, Users, BarChart3, UserCircle, Plug, Settings, Menu, X, LogOut,
} from "lucide-react";

const NAV = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/command", label: "AI Command Center", icon: Sparkles },
  { href: "/discover", label: "Discover Projects", icon: Radar },
  { href: "/research", label: "Project Research", icon: FileSearch },
  { href: "/opportunities", label: "Opportunities", icon: Target },
  { href: "/pitches", label: "Pitch Generator", icon: PenLine },
  { href: "/campaigns", label: "Outreach Campaigns", icon: Megaphone },
  { href: "/inbox", label: "Inbox", icon: Inbox },
  { href: "/followups", label: "Follow-ups", icon: Repeat },
  { href: "/contacts", label: "Contacts", icon: Users },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/profile", label: "My Profile", icon: UserCircle },
  { href: "/integrations", label: "Integrations", icon: Plug },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Sidebar({ name, counts, logout }: { name: string; counts: Record<string, number>; logout: () => Promise<void> }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const nav = (
    <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-4">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = path === href || path.startsWith(`${href}/`) || (href === "/research" && path.startsWith("/projects"));
        return (
          <Link key={href} href={href} onClick={() => setOpen(false)}
            className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${active ? "bg-white/10 font-medium text-white" : "text-slate-400 hover:bg-white/5 hover:text-slate-100"}`}>
            <Icon size={17} strokeWidth={1.8} />
            <span className="flex-1">{label}</span>
            {counts[href] ? <span className="rounded-full bg-brand-500 px-1.5 text-[11px] font-semibold text-white">{counts[href]}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
  const brand = (
    <div className="flex items-center gap-2 px-6 py-5">
      <div className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-brand-500 to-cyan-400 text-sm font-bold text-white">N</div>
      <div>
        <div className="text-sm font-semibold tracking-wide text-white">NEXUS AI</div>
        <div className="text-[11px] text-slate-500">Client acquisition</div>
      </div>
    </div>
  );
  const footer = (
    <div className="border-t border-white/10 px-4 py-3">
      <div className="mb-2 truncate px-2 text-xs text-slate-400">Signed in as <span className="text-slate-200">{name}</span></div>
      <form action={logout}><button className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-slate-400 hover:bg-white/5 hover:text-white"><LogOut size={15} />Sign out</button></form>
    </div>
  );
  return (
    <>
      <div className="sticky top-0 z-30 flex items-center justify-between bg-ink-950 px-4 py-3 lg:hidden">
        <div className="flex items-center gap-2 text-sm font-semibold text-white"><div className="grid h-7 w-7 place-items-center rounded-md bg-gradient-to-br from-brand-500 to-cyan-400 text-xs font-bold">N</div>NEXUS AI</div>
        <button aria-label="Open menu" onClick={() => setOpen(true)} className="text-slate-200"><Menu /></button>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 flex-col bg-ink-950">
            <button aria-label="Close menu" onClick={() => setOpen(false)} className="absolute right-3 top-4 text-slate-400"><X /></button>
            {brand}{nav}{footer}
          </aside>
        </div>
      )}
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col bg-ink-950 lg:flex">{brand}{nav}{footer}</aside>
    </>
  );
}
