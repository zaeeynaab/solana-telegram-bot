import { ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { EVENT_LABELS, ago, short } from "../format";

export function Card({ title, children, actions, className = "" }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-h">
          {title && <h2>{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat" title={hint}>
      <div className="stat-v">{value}</div>
      <div className="stat-l">{label}</div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Notice({ kind = "info", children }: { kind?: "info" | "warn" | "error"; children: ReactNode }) {
  return <div className={`notice notice-${kind}`} role={kind === "error" ? "alert" : undefined}>{children}</div>;
}

export function Loading() {
  return <div className="loading" role="status">Loading…</div>;
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <Notice kind="error">{error}</Notice> : null;
}

export function Address({ value, to, n = 4 }: { value: string; to?: string; n?: number }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard unavailable */
    }
  };
  return (
    <span className="addr">
      {to ? <Link to={to} className="mono" title={value}>{short(value, n)}</Link> : <span className="mono" title={value}>{short(value, n)}</span>}
      <button type="button" className="icon-btn" onClick={copy} aria-label="Copy address" title="Copy address">{copied ? "✓" : "⧉"}</button>
    </span>
  );
}

export function EventBadge({ type }: { type: string }) {
  return <span className={`badge ev-${type}`}>{EVENT_LABELS[type] ?? type}</span>;
}

export type FeedEvent = {
  id: number;
  event_type: string;
  mint: string | null;
  token: { symbol: string | null; name: string | null } | null;
  wallets: string[];
  narrative_id: number | null;
  narrative: string | null;
  occurred_at: string;
  reason: string;
  details: Record<string, any>;
  historical: boolean;
};

export function EventList({ events, empty }: { events: FeedEvent[]; empty?: ReactNode }) {
  if (!events.length) return <Empty>{empty ?? "No events yet. Events appear once CORESIGHT data has been collected."}</Empty>;
  return (
    <ul className="events">
      {events.map((e) => (
        <li key={e.id} className="event">
          <div className="event-top">
            <EventBadge type={e.event_type} />
            {e.mint && <Link to={`/tokens/${e.mint}`} className="tok">{e.token?.symbol ?? short(e.mint)}</Link>}
            {e.narrative && e.narrative_id && <Link to={`/narratives/${e.narrative_id}`} className="chip">{e.narrative}</Link>}
            {e.historical && <span className="chip chip-muted" title="Collected during the historical backfill; never alerted">historical</span>}
            <span className="muted event-time" title={e.occurred_at}>{ago(e.occurred_at)}</span>
          </div>
          <div className="event-reason">{e.reason}</div>
          {e.wallets?.length > 0 && (
            <div className="event-wallets">{e.wallets.map((w) => <Address key={w} value={w} to={`/smart-money/${w}`} />)}</div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function Select({ value, onChange, options, label }: { value: string; onChange: (v: string) => void; options: [string, string][]; label: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}
