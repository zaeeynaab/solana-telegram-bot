export const NA = "—";

export function num(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return NA;
  return v.toLocaleString(undefined, { maximumFractionDigits: digits });
}

export function usd(v: number | null | undefined): string {
  if (v === null || v === undefined) return NA;
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

export function mult(v: number | null | undefined): string {
  return v === null || v === undefined ? NA : `${v.toFixed(2)}x`;
}

export function pct(v: number | null | undefined, isFraction = true): string {
  if (v === null || v === undefined) return NA;
  return `${(isFraction ? v * 100 : v).toFixed(1)}%`;
}

export function short(addr: string | null | undefined, n = 4): string {
  if (!addr) return NA;
  return addr.length > 2 * n + 3 ? `${addr.slice(0, n)}…${addr.slice(-n)}` : addr;
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return NA;
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 0) return "just now";
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function dt(iso: string | null | undefined): string {
  if (!iso) return NA;
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export const EVENT_LABELS: Record<string, string> = {
  new_call: "New call",
  smart_money_entry: "Smart money entry",
  new_peak: "New peak",
  outcome_measured: "Outcome measured",
  risk_flag: "Risk flag",
  new_reject: "Rejected",
  new_smart_wallet: "New smart wallet",
  narrative_momentum: "Narrative momentum",
  tracked_wallet_buy: "Wallet buy",
  tracked_wallet_sell: "Wallet sell",
  wallet_cluster: "Wallet cluster",
};
