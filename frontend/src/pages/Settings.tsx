import { useEffect, useState } from "react";
import { api } from "../api";
import { Card, ErrorBox, Loading, Notice, Stat } from "../components/ui";
import { ago, dt, num } from "../format";
import { attempt, useApi } from "../hooks";

type Status = {
  data: { mode: string; last_successful_sync_at: string | null; auth_ok: boolean | null; auth_checked_at: string | null; auth_error: string | null };
  coresight: { plan: string | null; delay_minutes: number | null; api_version: string | null; rate_limit: number | null; rate_remaining: number | null; requests_this_month: number; smart_wallets: any; backfill_completed_at: string | null };
  telegram_configured: boolean;
  providers?: Record<string, { configured: boolean; requests_this_month: number; monthly_budget: number; note: string }>;
  last_backup?: { ok: boolean; message: string; size_bytes?: number; at: string } | null;
  webhook?: { configured: boolean; url: string | null; last: { type: string; test: boolean; status: string; at: string } | null; received_total: number };
  jobs: Record<string, { status: string; started_at: string; finished_at: string | null; message: string | null; requests: number }>;
  intervals_minutes: Record<string, number>;
  scheduler_running: boolean;
};
type SettingsData = { intervals_minutes: Record<string, number>; min_intervals_minutes: Record<string, number>; event_thresholds: Record<string, number>; wallet_discovery: Record<string, number> };
const DISCOVERY_HELP: Record<string, string> = {
  min_smart_money: "Scan CORESIGHT calls with at least this many smart-money wallets",
  min_realized_usd: "Minimum realized profit (USD) for a wallet to count as profitable",
  min_tokens_traded: "Ignore wallets with fewer tokens traded (one-off winners)",
  tokens_per_run: "Tokens scanned per hourly run (1 Solana Tracker request each)",
  pnl_refresh_per_run: "Wallet PnL summaries fetched per run (every 6 hours)",
  cluster_window_minutes: "Cluster window: 5, 15, 30, 60, 360 or 1440 minutes",
  cluster_min_wallets: "Minimum wallets for a cluster signal",
  min_call_age_minutes: "Wait this long after a call before scanning its traders",
  max_call_age_hours: "Only scan calls newer than this",
};
type Requests = { month_total: number; month_by_path: Record<string, number>; recent: { method: string; path: string; status: number | null; error: string | null; ms: number; rate_remaining: number | null; attempt: number; at: string }[] };

const QUOTA: Record<string, number> = { sandbox: 1000, starter: 10000, pro: 50000 };
const JOBS = ["detect_plan", "backfill_calls", "sync_changes", "collect_stats", "sync_rejects", "probe_smart_wallets",
  "discover_wallets", "refresh_wallet_pnl", "poll_wallet_trades"];
const DATASETS = ["calls", "call_snapshots", "stats", "rejects", "smart_wallets", "events", "narratives", "alerts",
  "wallet_profiles", "wallet_trades", "wallet_token_entries", "wallet_clusters"];

export default function Settings() {
  const status = useApi<Status>("/status");
  const settings = useApi<SettingsData>("/settings");
  const reqs = useApi<Requests>("/requests?limit=30");
  const [iv, setIv] = useState<Record<string, number>>({});
  const [th, setTh] = useState<Record<string, number>>({});
  const [wd, setWd] = useState<Record<string, number>>({});
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  useEffect(() => { if (settings.data) { setIv(settings.data.intervals_minutes); setTh(settings.data.event_thresholds); setWd(settings.data.wallet_discovery ?? {}); } }, [settings.data]);
  if (status.loading && !status.data) return <Loading />;
  const st = status.data;
  const save = async () => {
    const m = await attempt(() => api.put("/settings", { intervals: iv, event_thresholds: th, wallet_discovery: wd }));
    setErr(m);
    if (!m) { setInfo("Settings saved."); settings.reload(); status.reload(); }
  };
  const run = async (job: string) => {
    setRunning(job);
    try { const r = await api.post<any>(`/jobs/${job}/run`); setInfo(`${job}: ${r.status}${r.message ? ` · ${r.message}` : ""}`); setErr(null); }
    catch (e: any) { setErr(e.message); }
    setRunning(null);
    status.reload(); reqs.reload();
  };
  const quota = st?.coresight.plan ? QUOTA[st.coresight.plan] : null;
  return (
    <>
      <div className="page-h"><div><h1>Settings</h1><p className="muted">Data collection, API usage, thresholds and exports.</p></div></div>
      <ErrorBox error={err || status.error} />
      {info && <Notice>{info}</Notice>}
      {st?.webhook && !st.webhook.configured && st.webhook.url && (
        <Notice>Faster alerts: add this webhook URL on your CORESIGHT API dashboard, then save its secret with <code>sudo bash /opt/narrative-radar/deploy/set_keys.sh</code> (option 7): <code>{st.webhook.url}</code></Notice>
      )}
      {st && (
        <>
          {st.data.auth_ok === false && <Notice kind="error">CORESIGHT rejected the API key ({st.data.auth_error}). Add a valid key to the backend environment (see README → Configuration).</Notice>}
          <div className="stats">
            <Stat label="Data mode" value={st.data.mode} />
            <Stat label="CORESIGHT plan" value={st.coresight.plan ?? "unknown"} hint={st.coresight.delay_minutes !== null ? `data delay ${st.coresight.delay_minutes} min` : ""} />
            <Stat label="Requests this month" value={quota ? `${num(st.coresight.requests_this_month, 0)} / ${num(quota, 0)}` : num(st.coresight.requests_this_month, 0)} />
            <Stat label="Rate limit remaining" value={st.coresight.rate_remaining !== null ? `${st.coresight.rate_remaining} / ${st.coresight.rate_limit}` : "—"} />
            <Stat label="Backfill" value={st.coresight.backfill_completed_at ? ago(st.coresight.backfill_completed_at) : "not yet"} />
            <Stat label="Telegram" value={st.telegram_configured ? "configured" : "not configured"} />
            {st.webhook && (
              <Stat label="CORESIGHT webhook" hint={st.webhook.url ?? ""}
                value={!st.webhook.configured ? "not set up" : st.webhook.last ? `last ${ago(st.webhook.last.at)}` : "waiting for first call"} />
            )}
            {st.providers && Object.entries(st.providers).map(([k, p]) => (
              <Stat key={k} label={`${k === "helius" ? "Helius" : "Solana Tracker"} requests this month`} hint={p.note}
                value={p.configured ? `${num(p.requests_this_month, 0)} / ${num(p.monthly_budget, 0)}` : "not configured"} />
            ))}
          </div>
        </>
      )}
      <div className="grid g2">
        <Card title="Collection jobs">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Job</th><th>Last run</th><th>Status</th><th className="num">Requests</th><th>Message</th><th /></tr></thead>
              <tbody>{JOBS.map((j) => {
                const r = st?.jobs[j];
                return (
                  <tr key={j}>
                    <td className="mono">{j}</td>
                    <td>{r ? ago(r.started_at) : "never"}</td>
                    <td className={r?.status === "failed" ? "neg" : r?.status === "success" ? "pos" : "muted"}>{r?.status ?? "—"}</td>
                    <td className="num">{r?.requests ?? "—"}</td>
                    <td style={{ whiteSpace: "normal", maxWidth: 320 }} className="muted">{r?.message}</td>
                    <td><button disabled={running !== null} onClick={() => run(j)}>{running === j ? "Running…" : "Run now"}</button></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <p className="muted">Scheduler {st?.scheduler_running ? "running" : "stopped"}. Jobs never overlap; a job already running is skipped.</p>
        </Card>
        <Card title="Intervals & thresholds">
          {settings.data && (
            <>
              <h3>Collection intervals (minutes)</h3>
              {Object.entries(iv).map(([k, v]) => (
                <label key={k} className="row" style={{ marginBottom: 6 }}>
                  <span className="mono" style={{ width: 170 }}>{k}</span>
                  <input type="number" min={settings.data!.min_intervals_minutes[k]} value={v} onChange={(e) => setIv({ ...iv, [k]: Number(e.target.value) })} aria-label={`${k} interval`} style={{ width: 100, minWidth: 0 }} />
                  <span className="muted">min {settings.data!.min_intervals_minutes[k]}</span>
                </label>
              ))}
              <p className="muted">Budget guide: on Sandbox (1,000 requests/month) keep sync_changes at 60 minutes or more; on Starter, 15 minutes or more.</p>
              <h3>Event thresholds</h3>
              {Object.entries(th).map(([k, v]) => (
                <label key={k} className="row" style={{ marginBottom: 6 }}>
                  <span className="mono" style={{ width: 170 }}>{k}</span>
                  <input type="number" step="any" value={v} onChange={(e) => setTh({ ...th, [k]: Number(e.target.value) })} aria-label={k} style={{ width: 100, minWidth: 0 }} />
                </label>
              ))}
              <h3>Wallet discovery & clusters</h3>
              {Object.entries(wd).map(([k, v]) => (
                <label key={k} className="row" style={{ marginBottom: 6 }} title={DISCOVERY_HELP[k]}>
                  <span className="mono" style={{ width: 170 }}>{k}</span>
                  <input type="number" step="any" value={v} onChange={(e) => setWd({ ...wd, [k]: Number(e.target.value) })} aria-label={k} style={{ width: 100, minWidth: 0 }} />
                  <span className="muted" style={{ fontSize: 12 }}>{DISCOVERY_HELP[k]}</span>
                </label>
              ))}
              <button className="primary" onClick={save}>Save settings</button>
            </>
          )}
        </Card>
        <Card title="Backups & export">
          <p>
            A full backup is sent to your Telegram bot chat every <b>Sunday at 9:00 AM</b>.{" "}
            {st?.last_backup ? <>Last backup: <span className={st.last_backup.ok ? "pos" : "neg"}>{st.last_backup.ok ? "sent" : "failed"}</span> {ago(st.last_backup.at)}{st.last_backup.ok ? "" : ` (${st.last_backup.message})`}.</> : "No backup sent yet."}
          </p>
          <div className="row" style={{ marginBottom: 12 }}>
            <button disabled={running !== null} onClick={async () => {
              setRunning("backup");
              try { const r = await api.post<any>("/backup/run"); setInfo(`Backup sent to Telegram (${(r.size_bytes / 1e6).toFixed(1)} MB).`); setErr(null); }
              catch (e: any) { setErr(e.message); }
              setRunning(null); status.reload();
            }}>{running === "backup" ? "Sending…" : "Send backup to Telegram now"}</button>
            <a href="/api/backup/download"><button>Download backup</button></a>
          </div>
          <p className="muted">Exports below are for spreadsheets; the backup file restores everything. Keys and passwords are never included.</p>
          <div className="table-wrap"><table><tbody>{DATASETS.map((d) => (
            <tr key={d}><td className="mono">{d}</td><td><a href={`/api/export/${d}.csv`}>CSV</a></td><td><a href={`/api/export/${d}.json`}>JSON</a></td></tr>
          ))}</tbody></table></div>
        </Card>
        <Card title="Recent CORESIGHT requests">
          {reqs.data && (
            <>
              <p className="muted">This month: {reqs.data.month_total} · {Object.entries(reqs.data.month_by_path).map(([p, c]) => `${p} ${c}`).join(" · ") || "none"}</p>
              <div className="table-wrap"><table>
                <thead><tr><th>Time</th><th>Request</th><th>Status</th><th className="num">ms</th><th className="num">Remaining</th></tr></thead>
                <tbody>{reqs.data.recent.map((r, i) => (
                  <tr key={i}><td>{dt(r.at)}</td><td className="mono">{r.method} {r.path}{r.attempt > 1 ? ` (retry ${r.attempt})` : ""}</td><td className={r.status && r.status < 400 ? "pos" : "neg"}>{r.status ?? "—"} {r.error ?? ""}</td><td className="num">{r.ms}</td><td className="num">{r.rate_remaining ?? "—"}</td></tr>
                ))}</tbody>
              </table></div>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
