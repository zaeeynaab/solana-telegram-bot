import { useState } from "react";
import { Link } from "react-router-dom";
import { TokenTable } from "../components/TokenTable";
import { Address, Card, Empty, ErrorBox, Loading, Notice, Select } from "../components/ui";
import { usd } from "../format";
import { useApi } from "../hooks";
import { TokenRow } from "../types";

type ClusterData = {
  co_trading: {
    label: string;
    wallets: { wallet: string; label: string | null; total_profit_usd: number | null }[];
    pair_count: number;
    max_shared_tokens: number;
    shared_tokens: { mint: string; symbol: string | null; wallets: { wallet: string; profit_usd: number | null }[] }[];
    explanation: string;
  }[];
  smart_money_concentration: (TokenRow & { explanation: string })[];
  smart_wallets_available: boolean;
  unsupported: { signal: string; reason: string }[];
};

export default function Clusters() {
  const [minShared, setMinShared] = useState("2");
  const [minSmart, setMinSmart] = useState("3");
  const { data, error, loading } = useApi<ClusterData>(`/clusters?min_shared=${minShared}&min_smart_money=${minSmart}`);
  return (
    <>
      <div className="page-h">
        <div>
          <h1>Wallet Clusters</h1>
          <p className="muted">Possible coordinated activity, with the evidence behind every signal. These are patterns, not proof of common ownership.</p>
        </div>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data && (
        <>
          <Card title="Not possible with CORESIGHT data">
            <ul>{data.unsupported.map((u) => <li key={u.signal}><b>{u.signal}:</b> {u.reason}</li>)}</ul>
          </Card>
          <div style={{ height: 16 }} />
          <Card title="Repeated co-trading" actions={<Select label="Minimum shared tokens" value={minShared} onChange={setMinShared} options={[["2", "≥ 2 shared tokens"], ["3", "≥ 3 shared tokens"], ["5", "≥ 5 shared tokens"]]} />}>
            {!data.smart_wallets_available && <Notice kind="warn">Needs CORESIGHT smart-wallet data (/v1/smart-wallets is "coming soon"). Groups appear here automatically once it is collected.</Notice>}
            {data.co_trading.length ? data.co_trading.map((g, i) => (
              <div key={i} className="card" style={{ marginBottom: 12, background: "var(--panel-2)" }}>
                <div className="event-top"><span className="badge ev-narrative_momentum">{g.label}</span><span className="muted">{g.wallets.length} wallets · up to {g.max_shared_tokens} shared tokens</span></div>
                <p>{g.explanation}</p>
                <div className="row">{g.wallets.map((w) => <span key={w.wallet} className="chip"><Address value={w.wallet} to={`/smart-money/${w.wallet}`} /> {w.label ?? ""} {usd(w.total_profit_usd)}</span>)}</div>
                <h3>Evidence: shared profitable calls</h3>
                <table><thead><tr><th>Token</th><th>Wallets and realized profit</th></tr></thead>
                  <tbody>{g.shared_tokens.map((t) => (
                    <tr key={t.mint}><td><Link to={`/tokens/${t.mint}`}>{t.symbol ?? t.mint.slice(0, 6)}</Link></td>
                      <td style={{ whiteSpace: "normal" }}>{t.wallets.map((w) => `${w.wallet.slice(0, 4)}…${w.wallet.slice(-4)} ${usd(w.profit_usd)}`).join(" · ")}</td></tr>
                  ))}</tbody></table>
              </div>
            )) : <Empty>No co-trading groups detected.</Empty>}
          </Card>
          <div style={{ height: 16 }} />
          <Card title="Smart-money concentration at call" actions={<Select label="Minimum smart-money wallets" value={minSmart} onChange={setMinSmart} options={[["2", "≥ 2 wallets"], ["3", "≥ 3 wallets"], ["5", "≥ 5 wallets"], ["10", "≥ 10 wallets"]]} />}>
            <p className="muted">Several profitable wallets already in the same token when CORESIGHT called it (CORESIGHT smart_money_count). Wallet identities and entry times are not provided.</p>
            <TokenTable rows={data.smart_money_concentration} empty="No called tokens meet this threshold." />
          </Card>
        </>
      )}
    </>
  );
}
