import { useState } from "react";
import { api } from "../api";
import { Card, Empty, ErrorBox, Loading, Notice } from "../components/ui";
import { dt } from "../format";
import { attempt, useApi } from "../hooks";

type Rules = {
  telegram_configured: boolean;
  wallet_group_configured?: boolean;
  rules: { alert_type: string; description: string; enabled: boolean; params: Record<string, any> }[];
  unsupported: { alert_type: string; reason: string }[];
};
type Hist = { id: number; alert_type: string; status: string; error: string | null; attempts: number; sent_at: string; message: string }[];

function ParamInput({ name, value, onSave }: { name: string; value: any; onSave: (v: any) => void }) {
  const [v, setV] = useState(value === null || value === undefined ? "" : String(value));
  return (
    <label className="row" style={{ gap: 4 }}>
      <span className="muted">{name}</span>
      <input style={{ width: 90, minWidth: 0 }} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => onSave(v === "" ? null : Number(v))} aria-label={name} inputMode="decimal" />
    </label>
  );
}

export default function Alerts() {
  const rules = useApi<Rules>("/alerts/rules");
  const hist = useApi<Hist>("/alerts/history");
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const update = async (t: string, body: { enabled?: boolean; params?: Record<string, any> }) => {
    // optimistic update so the control responds immediately; reload reconciles with the server
    rules.setData((d) => d && { ...d, rules: d.rules.map((r) => r.alert_type !== t ? r : { ...r, enabled: body.enabled ?? r.enabled, params: { ...r.params, ...(body.params ?? {}) } }) });
    setErr(await attempt(() => api.put(`/alerts/rules/${t}`, body)));
    rules.reload();
  };
  const test = async () => { const m = await attempt(() => api.post("/alerts/test")); setErr(m); if (!m) setInfo("Test message sent to Telegram."); };
  const testWallet = async () => { const m = await attempt(() => api.post("/alerts/test?target=wallet")); setErr(m); if (!m) setInfo("Test message sent to your wallet alerts group."); };
  const dispatch = async () => { try { const r = await api.post<any>("/alerts/dispatch"); setInfo(`Dispatch: ${JSON.stringify(r)}`); hist.reload(); } catch (e: any) { setErr(e.message); } };
  if (rules.loading && !rules.data) return <Loading />;
  return (
    <>
      <div className="page-h">
        <div><h1>Alerts</h1><p className="muted">Telegram notifications for detected events. Each event is sent at most once, and historical backfill never alerts.</p></div>
        <div className="row"><button onClick={test}>Send test message</button>{rules.data?.wallet_group_configured && <button onClick={testWallet}>Test wallet group</button>}<button onClick={dispatch}>Dispatch pending now</button></div>
      </div>
      {rules.data && !rules.data.telegram_configured && (
        <Notice kind="warn">Telegram is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in the backend environment (see README) to enable delivery. Rules can still be configured.</Notice>
      )}
      {rules.data && rules.data.telegram_configured && (
        <Notice>{rules.data.wallet_group_configured
          ? "Wallet buys, sells, clusters and new wallets go to your wallet alerts group; CORESIGHT calls go to the bot chat. A wallet's quick trades are combined into one message."
          : "All alerts go to the bot chat. To send wallet alerts to a separate group, run set_keys.sh (option 8) on the server."}</Notice>
      )}
      <ErrorBox error={err || rules.error} />
      {info && <Notice>{info}</Notice>}
      <div className="grid g2">
        <Card title="Alert rules">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Alert</th><th>Enabled</th><th>Thresholds</th></tr></thead>
              <tbody>
                {rules.data?.rules.map((r) => (
                  <tr key={r.alert_type}>
                    <td style={{ whiteSpace: "normal" }}><b>{r.description}</b><br /><span className="muted mono">{r.alert_type}</span></td>
                    <td><input type="checkbox" checked={r.enabled} onChange={(e) => update(r.alert_type, { enabled: e.target.checked })} aria-label={`Enable ${r.alert_type}`} /></td>
                    <td><div className="row">{Object.keys(r.params).length ? Object.entries(r.params).map(([k, v]) => (
                      <ParamInput key={k} name={k} value={v} onSave={(nv) => update(r.alert_type, { params: { [k]: nv } })} />
                    )) : <span className="muted">none</span>}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>Not supported by the CORESIGHT API</h3>
          <ul>{rules.data?.unsupported.map((u) => <li key={u.alert_type}><span className="mono">{u.alert_type}</span>: {u.reason}</li>)}</ul>
        </Card>
        <Card title="Alert history">
          {hist.data?.length ? (
            <ul className="events">{hist.data.map((a) => (
              <li key={a.id} className="event">
                <div className="event-top"><span className="badge">{a.alert_type}</span><span className={a.status === "sent" ? "pos" : "neg"}>{a.status}</span>{a.attempts > 1 && <span className="muted">{a.attempts} attempts</span>}<span className="muted event-time">{dt(a.sent_at)}</span></div>
                <div className="event-reason muted" style={{ whiteSpace: "pre-wrap" }}>{a.message.replace(/<[^>]+>/g, "")}</div>
                {a.error && <div className="neg">{a.error}</div>}
              </li>
            ))}</ul>
          ) : <Empty>No alerts sent yet.</Empty>}
        </Card>
      </div>
    </>
  );
}
