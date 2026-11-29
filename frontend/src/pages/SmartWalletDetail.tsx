import { Link, useParams } from "react-router-dom";
import { SOLANA_ADDRESS, api } from "../api";
import { Address, Card, Empty, ErrorBox, Loading, Stat } from "../components/ui";
import { ago, dt, num, usd } from "../format";
import { attempt, useApi } from "../hooks";
import { Fragment, useState } from "react";

type Detail = {
  wallet: string; label: string | null; score: number | null; factors: Record<string, number> | null; not_ranked_reason: string | null;
  coresight_score: number | null; calls_traded: number | null; total_realized_profit_usd: number | null; avg_realized_profit_per_call: number | null;
  tags: string[]; flags: string[]; first_collected_at: string | null; last_checked_at: string | null;
  calls: { mint: string; symbol: string | null; profit_usd: number | null }[];
  history: { collected_at: string; score: number | null; calls_traded: number | null; total_profit_usd: number | null }[];
  narratives: string[];
};

export default function SmartWalletDetail() {
  const { address = "" } = useParams();
  const { data, error, loading } = useApi<Detail>(`/smart-wallets/${address}`);
  const [msg, setMsg] = useState<string | null>(null);
  if (loading && !data) return <Loading />;
  if (!data) {
    return (
      <>
        <ErrorBox error={error} />
        {SOLANA_ADDRESS.test(address) && <p>This wallet is not in CORESIGHT's smart-wallet data. <Link to={`/wallets/${address}`}>Open as a tracked wallet</Link>.</p>}
      </>
    );
  }
  const track = async () => setMsg((await attempt(() => api.post("/wallets", { address, name: data.label }))) ?? "Now tracking this wallet.");
  return (
    <>
      <div className="page-h">
        <div><h1>{data.label ?? "Smart wallet"}</h1><Address value={address} n={8} /></div>
        <button onClick={track}>Track wallet</button>
      </div>
      {msg && <p className="muted">{msg}</p>}
      <div className="stats">
        <Stat label="Narrative Radar score" value={data.score === null ? "unranked" : num(data.score, 1)} hint={data.not_ranked_reason ?? ""} />
        <Stat label="Realized profit (CORESIGHT calls)" value={usd(data.total_realized_profit_usd)} />
        <Stat label="Calls traded" value={num(data.calls_traded, 0)} />
        <Stat label="Avg realized / call" value={usd(data.avg_realized_profit_per_call)} />
        <Stat label="CORESIGHT score" value={num(data.coresight_score, 1)} hint="Relative only; CORESIGHT says not to compare across dates" />
      </div>
      <div className="grid g2">
        <Card title="Why this score">
          {data.factors ? (
            <dl className="kv">{Object.entries(data.factors).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>
          ) : <p>{data.not_ranked_reason}</p>}
          <p className="muted">Profit 40 + breadth 30 + consistency 20 + recency 10. Unrealized gains are never scored.</p>
          <dl className="kv">
            <dt>Tags</dt><dd>{data.tags.join(", ") || "—"}</dd>
            <dt>Flags</dt><dd>{data.flags.join(", ") || "—"}</dd>
            <dt>Narratives traded</dt><dd>{data.narratives.join(", ") || "—"}</dd>
            <dt>First collected</dt><dd>{dt(data.first_collected_at)}</dd>
            <dt>CORESIGHT last checked</dt><dd>{ago(data.last_checked_at)}</dd>
          </dl>
        </Card>
        <Card title="Profitable CORESIGHT calls">
          {data.calls.length ? (
            <table><thead><tr><th>Token</th><th className="num">Realized profit</th></tr></thead>
              <tbody>{data.calls.map((c) => <tr key={c.mint}><td><Link to={`/tokens/${c.mint}`}>{c.symbol ?? c.mint.slice(0, 6)}</Link></td><td className="num">{usd(c.profit_usd)}</td></tr>)}</tbody></table>
          ) : <Empty>No calls listed.</Empty>}
        </Card>
        <Card title="Snapshot history">
          {data.history.length ? (
            <table><thead><tr><th>Collected</th><th className="num">Score</th><th className="num">Calls</th><th className="num">Realized profit</th></tr></thead>
              <tbody>{data.history.map((h) => <tr key={h.collected_at}><td>{dt(h.collected_at)}</td><td className="num">{num(h.score, 1)}</td><td className="num">{num(h.calls_traded, 0)}</td><td className="num">{usd(h.total_profit_usd)}</td></tr>)}</tbody></table>
          ) : <Empty>No snapshots.</Empty>}
        </Card>
      </div>
    </>
  );
}
