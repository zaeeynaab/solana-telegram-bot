import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { SOLANA_ADDRESS, api } from "../api";
import { Address, Card, Empty, ErrorBox, Loading, Notice, Select } from "../components/ui";
import { ago, num, pct, usd } from "../format";
import { attempt, useApi } from "../hooks";
import { TrackedWallet } from "../types";

const SORTS: [string, string][] = [
  ["score", "Narrative Radar score"],
  ["realized_pnl", "Highest realized PnL"],
  ["win_rate", "Highest win rate"],
  ["roi", "Best ROI"],
  ["recent_activity", "Most recently active"],
  ["activity", "Most trades"],
  ["recent", "Recently discovered"],
];

export type ProfileRow = {
  wallet: string; label: string | null; identity_type: string | null; tags: string[];
  realized_pnl: number | null; unrealized_pnl: number | null; invested: number | null; roi: number | null;
  win_rate: number | null; closed_positions: number | null; tokens_traded: number | null; total_trades: number | null;
  last_trade_at: string | null; first_collected_at: string | null; detail_level: string;
  score: number | null; factors: Record<string, number> | null; not_ranked_reason: string | null; tracked: boolean;
};
type Providers = Record<string, { configured: boolean; requests_this_month: number; monthly_budget: number; note: string }>;
type SW = { items: ProfileRow[]; total: number; formula: string; providers: Providers };

function Discovered() {
  const [sort, setSort] = useState("score");
  const { data, error, loading, reload } = useApi<SW>(`/smart-wallets?sort=${sort}`);
  const [msg, setMsg] = useState<string | null>(null);
  const track = async (w: ProfileRow) => {
    const m = await attempt(() => api.post("/wallets", { address: w.wallet, name: w.label }));
    setMsg(m ?? `Now following ${w.wallet.slice(0, 4)}…: buys and sells will appear in the feed and on Telegram.`);
    reload();
  };
  if (loading && !data) return <Loading />;
  const st = data?.providers?.solanatracker;
  return (
    <Card title={`Profitable wallets${data ? ` (${data.total})` : ""}`} actions={<Select label="Sort wallets" value={sort} onChange={setSort} options={SORTS} />}>
      <ErrorBox error={error} />
      {st && !st.configured && (
        <Notice kind="warn">Wallet discovery needs a Solana Tracker API key (SOLANATRACKER_API_KEY) on the server. See README → Configuration.</Notice>
      )}
      {msg && <Notice>{msg}</Notice>}
      <p className="muted">
        Found automatically among the traders of strong CORESIGHT calls, then ranked on <b>realized</b> profit only.
        {st?.configured && ` Solana Tracker usage this month: ${num(st.requests_this_month, 0)} / ${num(st.monthly_budget, 0)} requests.`}
      </p>
      {data && data.items.length > 0 ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Wallet</th><th className="num">Score</th><th className="num">Realized PnL</th><th className="num">Win rate</th><th className="num">ROI</th><th className="num">Tokens</th><th className="num">Trades</th><th>Last trade</th><th>Tags</th><th /></tr></thead>
            <tbody>
              {data.items.map((w) => (
                <tr key={w.wallet}>
                  <td><Address value={w.wallet} to={`/smart-money/${w.wallet}`} /> {w.label && <span className="muted">{w.label}</span>}</td>
                  <td className="num" title={w.factors ? Object.entries(w.factors).map(([k, v]) => `${k} ${v}`).join(" · ") : w.not_ranked_reason ?? ""}>
                    {w.score === null ? <span className="muted">unranked</span> : num(w.score, 1)}
                  </td>
                  <td className="num pos">{usd(w.realized_pnl)}</td>
                  <td className="num" title={w.win_rate === null ? "Fetched with the full PnL summary" : ""}>{w.win_rate === null ? <span className="muted">pending</span> : pct(w.win_rate, false)}</td>
                  <td className="num">{pct(w.roi, false)}</td>
                  <td className="num">{num(w.tokens_traded, 0)}</td>
                  <td className="num">{num(w.total_trades, 0)}</td>
                  <td>{ago(w.last_trade_at)}</td>
                  <td>{w.tags.join(", ") || "—"}</td>
                  <td>{w.tracked ? <span className="chip">following</span> : <button onClick={() => track(w)}>Follow</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>No profitable wallets discovered yet. Discovery runs hourly on CORESIGHT calls with 20+ smart-money wallets.</Empty>}
      <details style={{ marginTop: 10 }}><summary className="muted">How the score works</summary><p className="muted">{data?.formula}</p></details>
    </Card>
  );
}

function Tracked() {
  const [params] = useSearchParams();
  const label = params.get("label") ?? "";
  const { data, error, loading, reload } = useApi<TrackedWallet[]>(`/wallets${label ? `?label=${encodeURIComponent(label)}` : ""}`);
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [labels, setLabels] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!SOLANA_ADDRESS.test(address.trim())) { setErr("Enter a valid Solana wallet address (public address only)."); return; }
    const msg = await attempt(() => api.post("/wallets", { address: address.trim(), name: name || null, labels: labels.split(",").map((l) => l.trim()).filter(Boolean) }));
    setErr(msg);
    if (!msg) { setAddress(""); setName(""); setLabels(""); reload(); }
  };
  const toggle = async (w: TrackedWallet) => { setErr(await attempt(() => api.patch(`/wallets/${w.address}`, { following: !w.following }))); reload(); };
  return (
    <Card title="Wallets I follow">
      <Notice>Only public wallet addresses. Never enter a seed phrase or private key; Narrative Radar never asks for them.</Notice>
      <form className="form" onSubmit={add}>
        <input placeholder="Solana wallet address" value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Wallet address" />
        <input placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Wallet name" style={{ maxWidth: 200 }} />
        <input placeholder="Labels, comma-separated" value={labels} onChange={(e) => setLabels(e.target.value)} aria-label="Labels" style={{ maxWidth: 220 }} />
        <button className="primary" type="submit">Track wallet</button>
      </form>
      <ErrorBox error={err || error} />
      {loading && !data ? <Loading /> : data && data.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Wallet</th><th>Name</th><th>Labels</th><th className="num">Realized PnL</th><th className="num">Win rate</th><th>Last buy/sell</th><th>Following</th><th /></tr></thead>
            <tbody>
              {data.map((w) => (
                <tr key={w.address}>
                  <td><Address value={w.address} to={`/wallets/${w.address}`} /></td>
                  <td>{w.name ?? "—"}</td>
                  <td>{w.labels.map((l) => <Link key={l} className="chip" to={`/smart-money?label=${encodeURIComponent(l)}`} style={{ marginRight: 4 }}>{l}</Link>)}</td>
                  <td className="num">{usd(w.profile?.realized_pnl ?? null)}</td>
                  <td className="num">{w.profile?.win_rate == null ? "—" : pct(w.profile.win_rate, false)}</td>
                  <td>{w.trades?.[0] ? `${w.trades[0].side} ${w.trades[0].symbol ?? ""} · ${ago(w.trades[0].block_time)}` : <span className="muted">none yet</span>}</td>
                  <td><button onClick={() => toggle(w)}>{w.following ? "Following" : "Follow"}</button></td>
                  <td><Link to={`/wallets/${w.address}`}>Profile →</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>No tracked wallets{label ? ` with label "${label}"` : ""}. Add one above, or tap Follow on a discovered wallet.</Empty>}
      <p className="muted">{data?.[0]?.activity_notice ?? "Followed wallets are checked for buys and sells every few minutes (Helius)."}</p>
    </Card>
  );
}

export default function SmartMoney() {
  const [tab, setTab] = useState<"discovered" | "tracked">("discovered");
  return (
    <>
      <div className="page-h">
        <div>
          <h1>Smart Money</h1>
          <p className="muted">Profitable wallets discovered from CORESIGHT's strongest calls, and the wallets you follow.</p>
        </div>
      </div>
      <div className="tabs">
        <button className={tab === "discovered" ? "on" : ""} onClick={() => setTab("discovered")}>Discovered wallets</button>
        <button className={tab === "tracked" ? "on" : ""} onClick={() => setTab("tracked")}>Wallets I follow</button>
      </div>
      {tab === "discovered" ? <Discovered /> : <Tracked />}
    </>
  );
}
