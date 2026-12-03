import { useState } from "react";
import { Link } from "react-router-dom";
import { TokenTable } from "../components/TokenTable";
import { Address, Card, Empty, ErrorBox, Loading, Notice, Select } from "../components/ui";
import { dt, mult, num, pct, usd } from "../format";
import { useApi } from "../hooks";
import { CallData, TokenRow } from "../types";

type Sync = {
  mint: string; symbol: string | null; label: string; window_minutes: number; wallet_count: number;
  first_entry_at: string; last_entry_at: string; time_difference_minutes: number; explanation: string;
  narratives: { id: number; name: string }[]; call: CallData | null;
  participants: { wallet: string; entry_at: string; source: string; realized_pnl: number | null; win_rate: number | null; token_pnl?: number | null }[];
};
type ClusterData = {
  windows: number[];
  synchronized: Sync[];
  wallet_data_available: boolean;
  co_trading: {
    label: string;
    wallets: { wallet: string; label: string | null; total_profit_usd: number | null }[];
    max_shared_tokens: number;
    shared_tokens: { mint: string; symbol: string | null; wallets: { wallet: string; profit_usd: number | null }[] }[];
    explanation: string;
  }[];
  smart_money_concentration: (TokenRow & { explanation: string })[];
  unsupported: { signal: string; reason: string }[];
};

const WINDOW_LABELS: Record<number, string> = { 5: "5 minutes", 15: "15 minutes", 30: "30 minutes", 60: "1 hour", 360: "6 hours", 1440: "24 hours" };

function SyncCard({ c }: { c: Sync }) {
  return (
    <div className="card" style={{ marginBottom: 12, background: "var(--panel-2)" }}>
      <div className="event-top">
        <span className="badge ev-wallet_cluster">{c.label}</span>
        <Link to={`/tokens/${c.mint}`} className="tok">{c.symbol ?? c.mint.slice(0, 6)}</Link>
        {c.narratives.map((n) => <Link key={n.id} to={`/narratives/${n.id}`} className="chip">{n.name}</Link>)}
        <span className="muted event-time">{c.wallet_count} wallets in {num(c.time_difference_minutes, 1)} min</span>
      </div>
      <p>{c.explanation}</p>
      <dl className="kv">
        <dt>Token mint</dt><dd><Address value={c.mint} n={6} /></dd>
        <dt>First entry</dt><dd>{dt(c.first_entry_at)}</dd>
        <dt>Latest entry</dt><dd>{dt(c.last_entry_at)}</dd>
        {c.call && <><dt>CORESIGHT call</dt><dd>{dt(c.call.called_at)} · {num(c.call.smart_money_count, 0)} smart wallets at call · peak {mult(c.call.outcome.peak_multiple)}</dd></>}
      </dl>
      <h3>Evidence: each wallet's entry and track record</h3>
      <div className="table-wrap"><table>
        <thead><tr><th>Wallet</th><th>First buy</th><th className="num">Realized PnL (all tokens)</th><th className="num">Win rate</th><th className="num">PnL on this token</th><th>Source</th></tr></thead>
        <tbody>{c.participants.map((p) => (
          <tr key={p.wallet}>
            <td><Address value={p.wallet} to={`/smart-money/${p.wallet}`} /></td>
            <td>{dt(p.entry_at)}</td>
            <td className="num">{usd(p.realized_pnl)}</td>
            <td className="num">{p.win_rate == null ? "—" : pct(p.win_rate, false)}</td>
            <td className="num">{usd(p.token_pnl ?? null)}</td>
            <td className="muted">{p.source === "helius" ? "Helius tx" : "Solana Tracker"}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

export default function Clusters() {
  const [windowMin, setWindowMin] = useState("30");
  const [minWallets, setMinWallets] = useState("3");
  const [minShared, setMinShared] = useState("2");
  const [minSmart, setMinSmart] = useState("20");
  const { data, error, loading } = useApi<ClusterData>(`/clusters?window=${windowMin}&min_wallets=${minWallets}&min_shared=${minShared}&min_smart_money=${minSmart}`);
  return (
    <>
      <div className="page-h">
        <div>
          <h1>Wallet Clusters</h1>
          <p className="muted">Possible coordinated activity among profitable wallets, with the evidence behind each signal. These are timing patterns, not proof that wallets share an owner.</p>
        </div>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data && (
        <>
          <Card title="Synchronized token entries" actions={<>
            <Select label="Detection window" value={windowMin} onChange={setWindowMin} options={(data.windows ?? [5, 15, 30, 60, 360, 1440]).map((w): [string, string] => [String(w), `Within ${WINDOW_LABELS[w] ?? `${w} min`}`])} />
            <Select label="Minimum wallets" value={minWallets} onChange={setMinWallets} options={[["2", "≥ 2 wallets"], ["3", "≥ 3 wallets"], ["5", "≥ 5 wallets"]]} />
          </>}>
            {!data.wallet_data_available && <Notice kind="warn">Needs a Solana Tracker or Helius API key on the server. See README → Configuration.</Notice>}
            {data.synchronized.length ? data.synchronized.map((c) => <SyncCard key={c.mint} c={c} />)
              : <Empty>No group of profitable wallets entered the same token within {WINDOW_LABELS[Number(windowMin)]}. Try a longer window.</Empty>}
          </Card>
          <div style={{ height: 16 }} />
          <Card title="Repeated co-trading" actions={<Select label="Minimum shared tokens" value={minShared} onChange={setMinShared} options={[["2", "≥ 2 shared tokens"], ["3", "≥ 3 shared tokens"], ["5", "≥ 5 shared tokens"]]} />}>
            {data.co_trading.length ? data.co_trading.slice(0, 20).map((g, i) => (
              <div key={i} className="card" style={{ marginBottom: 12, background: "var(--panel-2)" }}>
                <div className="event-top"><span className="badge ev-narrative_momentum">{g.label}</span><span className="muted">{g.wallets.length} wallets · up to {g.max_shared_tokens} shared tokens</span></div>
                <p>{g.explanation}</p>
                <div className="row">{g.wallets.map((w) => <span key={w.wallet} className="chip"><Address value={w.wallet} to={`/smart-money/${w.wallet}`} /> {usd(w.total_profit_usd)}</span>)}</div>
                <h3>Shared profitable tokens</h3>
                <table><tbody>{g.shared_tokens.map((t) => (
                  <tr key={t.mint}><td><Link to={`/tokens/${t.mint}`}>{t.symbol ?? t.mint.slice(0, 6)}</Link></td>
                    <td style={{ whiteSpace: "normal" }}>{t.wallets.map((w) => `${w.wallet.slice(0, 4)}…${w.wallet.slice(-4)} ${usd(w.profit_usd)}`).join(" · ")}</td></tr>
                ))}</tbody></table>
              </div>
            )) : <Empty>No co-trading groups yet.</Empty>}
          </Card>
          <div style={{ height: 16 }} />
          <Card title="Smart-money concentration at call" actions={<Select label="Minimum smart-money wallets" value={minSmart} onChange={setMinSmart} options={[["10", "≥ 10 wallets"], ["20", "≥ 20 wallets"], ["40", "≥ 40 wallets"], ["80", "≥ 80 wallets"]]} />}>
            <p className="muted">Profitable wallets already in a token when CORESIGHT called it (CORESIGHT smart_money_count).</p>
            <TokenTable rows={data.smart_money_concentration} empty="No called tokens meet this threshold." />
          </Card>
          {data.unsupported.length > 0 && (
            <><div style={{ height: 16 }} /><Card title="Not yet covered"><ul>{data.unsupported.map((u) => <li key={u.signal}><b>{u.signal}:</b> {u.reason}</li>)}</ul></Card></>
          )}
        </>
      )}
    </>
  );
}
