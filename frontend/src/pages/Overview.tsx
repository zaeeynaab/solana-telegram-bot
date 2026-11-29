import { Link } from "react-router-dom";
import { ActivityChart } from "../components/Charts";
import { TokenTable } from "../components/TokenTable";
import { Card, Empty, ErrorBox, EventList, FeedEvent, Loading, Notice, Stat } from "../components/ui";
import { ago, dt, mult, num, pct } from "../format";
import { useApi } from "../hooks";
import { TokenRow } from "../types";

type OverviewData = {
  counts: Record<string, number>;
  latest_stats: null | { window: string; calls: number; measured: number; win_rate: number | null; avg_peak_multiple: number | null; median_peak_multiple: number | null; best_multiple: number | null; measured_at: string | null; collected_at: string };
  narratives: { id: number; name: string; token_count: number; calls_24h: number; calls_7d: number; smart_money_total: number | null; hit_rate: number | null }[];
  smart_money_tokens: TokenRow[];
  recent_events: FeedEvent[];
  latest_alerts: { id: number; alert_type: string; status: string; sent_at: string; message: string }[];
  calls_timeline: { date: string; calls: number; smart_money: number }[];
};

export default function Overview() {
  const { data, error, loading } = useApi<OverviewData>("/overview");
  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox error={error} />;
  const c = data.counts;
  const s = data.latest_stats;
  return (
    <>
      <div className="page-h">
        <div>
          <h1>Overview</h1>
          <p className="muted">Solana token calls, smart-money participation and narrative activity from CORESIGHT.</p>
        </div>
      </div>
      {c.calls === 0 && (
        <Notice kind="warn">
          No CORESIGHT data has been collected yet. Once a valid API key is configured, the collector backfills the plan's
          history window automatically. Check status on <Link to="/settings">Settings</Link>.
        </Notice>
      )}
      <div className="stats">
        <Stat label="Tracked wallets" value={num(c.tracked_wallets, 0)} />
        <Stat label="Smart wallets (CORESIGHT)" value={num(c.smart_wallets, 0)} hint="From /v1/smart-wallets (coming soon on CORESIGHT)" />
        <Stat label="Tokens called" value={num(c.calls, 0)} />
        <Stat label="Calls, last 24h" value={num(c.calls_24h, 0)} />
        <Stat label="Tokens with smart money at call" value={num(c.calls_with_smart_money, 0)} />
        <Stat label="Active narratives (7d)" value={`${num(c.active_narratives, 0)} / ${num(c.narratives, 0)}`} />
        <Stat label="Alerts sent" value={num(c.alerts_sent, 0)} />
      </div>
      <div className="grid g2">
        <Card title="Call activity (30 days)">
          <ActivityChart data={data.calls_timeline} />
        </Card>
        <Card title={s ? `CORESIGHT performance · ${s.window}` : "CORESIGHT performance"}>
          {s ? (
            <>
              <div className="stats" style={{ marginBottom: 8 }}>
                <Stat label="Calls" value={num(s.calls, 0)} />
                <Stat label="Measured" value={num(s.measured, 0)} />
                <Stat label="Win rate" value={pct(s.win_rate)} />
                <Stat label="Avg peak" value={mult(s.avg_peak_multiple)} />
                <Stat label="Median peak" value={mult(s.median_peak_multiple)} />
                <Stat label="Best" value={mult(s.best_multiple)} />
              </div>
              <p className="muted">Source: /v1/stats, measured {dt(s.measured_at)}, collected {ago(s.collected_at)}.</p>
            </>
          ) : (
            <Empty>No stats collected yet.</Empty>
          )}
        </Card>
        <Card title="Narratives by activity" actions={<Link to="/narratives">All narratives →</Link>}>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Narrative</th><th className="num">Tokens</th><th className="num">Calls 24h</th><th className="num">Calls 7d</th><th className="num">Smart $ total</th><th className="num">Hit rate</th></tr></thead>
              <tbody>
                {data.narratives.slice(0, 8).map((n) => (
                  <tr key={n.id}>
                    <td><Link to={`/narratives/${n.id}`}>{n.name}</Link></td>
                    <td className="num">{n.token_count}</td>
                    <td className="num">{n.calls_24h}</td>
                    <td className="num">{n.calls_7d}</td>
                    <td className="num">{num(n.smart_money_total, 0)}</td>
                    <td className="num">{pct(n.hit_rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="Recent activity" actions={<Link to="/feed">Activity feed →</Link>}>
          <EventList events={data.recent_events.slice(0, 8)} />
        </Card>
        <Card title="Tokens attracting smart money" className="span2" actions={<Link to="/tokens?sort=smart_money">More →</Link>}>
          <TokenTable rows={data.smart_money_tokens} empty="No called tokens with smart-money wallets at call yet." />
        </Card>
        <Card title="Latest alerts" actions={<Link to="/alerts">Alerts →</Link>}>
          {data.latest_alerts.length ? (
            <ul className="events">
              {data.latest_alerts.map((a) => (
                <li key={a.id} className="event">
                  <div className="event-top"><span className="badge">{a.alert_type}</span><span className={a.status === "sent" ? "pos" : "neg"}>{a.status}</span><span className="muted event-time">{ago(a.sent_at)}</span></div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No alerts sent yet.</Empty>
          )}
        </Card>
      </div>
    </>
  );
}
