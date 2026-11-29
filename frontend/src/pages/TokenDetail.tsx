import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { HistoryChart } from "../components/Charts";
import { Address, Card, Empty, ErrorBox, EventList, FeedEvent, Loading, Notice, Select } from "../components/ui";
import { ago, dt, mult, num, pct, usd } from "../format";
import { attempt, useApi } from "../hooks";
import { NarrativeStats, TokenRow } from "../types";

type Detail = TokenRow & {
  narratives: { id: number; name: string; method: string; evidence: string | null }[];
  history: { collected_at: string; source_updated_at: string | null; endpoint: string; status: string | null; peak_multiple: number | null; current_multiple: number | null; peak_market_cap: number | null }[];
  events: FeedEvent[];
  rejects: { id: string; reason: string | null; rejected_at: string | null }[];
  smart_wallets: { wallet: string; label: string | null; profit_usd: number | null; tracked: boolean }[];
  unavailable: Record<string, string>;
};

export default function TokenDetail() {
  const { mint = "" } = useParams();
  const { data, error, loading, reload } = useApi<Detail>(`/tokens/${mint}`);
  const nars = useApi<NarrativeStats[]>("/narratives");
  const [nid, setNid] = useState("");
  const [err, setErr] = useState<string | null>(null);
  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox error={error} />;
  const c = data.call;
  const addToNarrative = async () => {
    if (!nid) return;
    setErr(await attempt(() => api.post(`/narratives/${nid}/tokens`, { mint })));
    reload();
  };
  return (
    <>
      <div className="page-h">
        <div>
          <h1>{data.symbol ?? "Unknown token"} <span className="muted" style={{ fontWeight: 400 }}>{data.name}</span></h1>
          <Address value={mint} n={8} />
        </div>
      </div>
      {!c && <Notice kind="warn">CORESIGHT has not called this token (or the call is not visible to your plan yet), so no CORESIGHT readings exist for it.</Notice>}
      <div className="grid g2">
        <Card title="Readings at call (CORESIGHT)">
          {c ? (
            <dl className="kv">
              <dt>Called</dt><dd>{dt(c.called_at)} ({ago(c.called_at)})</dd>
              <dt>Visible to plan</dt><dd>{dt(c.visible_at)}</dd>
              <dt>Tier</dt><dd>{num(c.tier, 0)}</dd>
              <dt>Alpha score</dt><dd>{num(c.alpha_score, 0)}</dd>
              <dt>Market cap</dt><dd>{usd(c.market_cap_at_call)}</dd>
              <dt>Liquidity</dt><dd>{usd(c.liquidity_at_call)}</dd>
              <dt>Holders</dt><dd>{num(c.holders_at_call, 0)}</dd>
              <dt>Smart-money wallets in</dt><dd>{num(c.smart_money_count, 0)}</dd>
              <dt>Rug ratio</dt><dd>{num(c.rug_ratio)}</dd>
              <dt>Bundler rate</dt><dd>{num(c.bundler_rate)}</dd>
              <dt>Top-10 holder share</dt><dd>{pct(c.top10_rate, false)}</dd>
              <dt>Last collected</dt><dd>{ago(c.last_collected_at)}</dd>
            </dl>
          ) : <Empty>No call data.</Empty>}
        </Card>
        <Card title="Outcome">
          {c ? (
            <>
              <dl className="kv">
                <dt>Status</dt><dd>{c.outcome.status ?? "—"}</dd>
                <dt>Peak multiple</dt><dd>{mult(c.outcome.peak_multiple)}</dd>
                <dt>Peak market cap</dt><dd>{usd(c.outcome.peak_market_cap)}</dd>
                <dt>Peak at</dt><dd>{dt(c.outcome.peak_at)}</dd>
                <dt>Current multiple</dt><dd>{mult(c.outcome.current_multiple)}</dd>
                <dt>Measured at</dt><dd>{dt(c.outcome.measured_at)}</dd>
              </dl>
              <h3>Outcome history ({data.history.length} stored snapshots)</h3>
              <HistoryChart data={data.history} />
            </>
          ) : <Empty>No outcome data.</Empty>}
        </Card>
        <Card title="Narratives">
          <div className="row" style={{ marginBottom: 10 }}>
            {data.narratives.length ? data.narratives.map((n) => (
              <Link key={n.id} to={`/narratives/${n.id}`} className="chip" title={n.evidence ?? n.method}>{n.name}</Link>
            )) : <span className="muted">Not classified.</span>}
          </div>
          <div className="row">
            <Select label="Add to narrative" value={nid} onChange={setNid} options={[["", "Add to narrative…"], ...(nars.data ?? []).map((n): [string, string] => [String(n.id), n.name])]} />
            <button onClick={addToNarrative} disabled={!nid}>Add</button>
          </div>
          <ErrorBox error={err} />
        </Card>
        <Card title="Smart wallets on this token">
          {data.smart_wallets.length ? (
            <table><thead><tr><th>Wallet</th><th>Label</th><th className="num">Realized profit</th></tr></thead>
              <tbody>{data.smart_wallets.map((w) => (
                <tr key={w.wallet}><td><Address value={w.wallet} to={`/smart-money/${w.wallet}`} /></td><td>{w.label ?? "—"}</td><td className="num">{usd(w.profit_usd)}</td></tr>
              ))}</tbody></table>
          ) : <Empty>No wallet identities. CORESIGHT gives only a count of smart-money wallets at call; named wallets appear when /v1/smart-wallets provides them.</Empty>}
        </Card>
        <Card title="Activity for this token">
          <EventList events={data.events} empty="No events for this token." />
        </Card>
        <Card title="Not available from CORESIGHT">
          <ul>{Object.entries(data.unavailable).map(([k, v]) => <li key={k}><b>{k.replace("_", " ")}:</b> {v}</li>)}</ul>
          {data.rejects.length > 0 && <p>CORESIGHT also rejected this token: {data.rejects.map((r) => `${r.reason} (${dt(r.rejected_at)})`).join(", ")}</p>}
        </Card>
      </div>
    </>
  );
}
