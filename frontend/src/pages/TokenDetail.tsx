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
  profitable_wallets: { wallet: string; label: string | null; realized_pnl: number | null; win_rate: number | null; first_buy_at: string | null;
    buy_usd: number | null; token_total: number | null; roi: number | null; holding: boolean | null; tracked: boolean }[];
  wallet_trades: { wallet: string; side: string; token_amount: number | null; quote_amount: number | null; quote_symbol: string | null; block_time: string; signature: string }[];
  wallet_clusters: { id: number; label: string; wallet_count: number; window_minutes: number; time_difference_minutes: number; first_entry_at: string; explanation: string }[];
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
        <Card title={`Profitable wallets in this token (${data.profitable_wallets.length})`}>
          {data.profitable_wallets.length ? (
            <div className="table-wrap"><table><thead><tr><th>Wallet</th><th>First buy</th><th className="num">Realized PnL (all)</th><th className="num">Win rate</th><th className="num">PnL here</th></tr></thead>
              <tbody>{data.profitable_wallets.map((w) => (
                <tr key={w.wallet}><td><Address value={w.wallet} to={`/smart-money/${w.wallet}`} />{w.tracked && <span className="chip" style={{ marginLeft: 4 }}>following</span>}</td>
                  <td>{ago(w.first_buy_at)}</td><td className="num">{usd(w.realized_pnl)}</td>
                  <td className="num">{w.win_rate == null ? "—" : pct(w.win_rate, false)}</td><td className="num">{usd(w.token_total)}</td></tr>
              ))}</tbody></table></div>
          ) : <Empty>No profitable wallets recorded for this token yet. Discovery scans CORESIGHT calls with 20+ smart-money wallets (Solana Tracker).</Empty>}
          {data.wallet_clusters.map((c) => (
            <Notice key={c.id}><b>{c.label}:</b> {c.wallet_count} wallets within {num(c.time_difference_minutes, 1)} min. {c.explanation}</Notice>
          ))}
        </Card>
        <Card title={`Buys & sells by followed wallets (${data.wallet_trades.length})`}>
          {data.wallet_trades.length ? (
            <table><thead><tr><th>When</th><th>Wallet</th><th>Side</th><th className="num">For</th></tr></thead>
              <tbody>{data.wallet_trades.map((t) => (
                <tr key={t.signature + t.wallet}><td>{ago(t.block_time)}</td><td><Address value={t.wallet} to={`/wallets/${t.wallet}`} /></td>
                  <td className={t.side === "buy" ? "pos" : "neg"}>{t.side}</td><td className="num">{num(t.quote_amount, 4)} {t.quote_symbol}</td></tr>
              ))}</tbody></table>
          ) : <Empty>None of the wallets you follow have traded this token.</Empty>}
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
