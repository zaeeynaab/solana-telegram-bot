import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { SOLANA_ADDRESS, api } from "../api";
import { Address, Card, Empty, ErrorBox, Loading, Notice, Select } from "../components/ui";
import { ago, num, usd } from "../format";
import { attempt, useApi } from "../hooks";
import { SmartWalletRow, TrackedWallet } from "../types";

const SORTS: [string, string][] = [
  ["score", "Narrative Radar score"],
  ["realized_pnl", "Highest realized PnL"],
  ["avg_profit", "Highest avg profit per call"],
  ["activity", "Most calls traded"],
  ["recent", "Recently discovered"],
];

type SW = { status: { available: boolean; status: number; code?: string; checked_at: string } | null; items: SmartWalletRow[]; unavailable: string[] };

function Discovered() {
  const [sort, setSort] = useState("score");
  const { data, error, loading } = useApi<SW>(`/smart-wallets?sort=${sort}`);
  if (loading && !data) return <Loading />;
  return (
    <Card title="Profitable wallets discovered by CORESIGHT" actions={<Select label="Sort wallets" value={sort} onChange={setSort} options={SORTS} />}>
      <ErrorBox error={error} />
      {data && !data.status?.available && (
        <Notice kind="warn">
          CORESIGHT's <code>/v1/smart-wallets</code> endpoint is documented as "coming soon". The collector checks it daily
          {data.status ? ` (last check ${ago(data.status.checked_at)}: ${data.status.status} ${data.status.code ?? ""})` : ""} and stores wallets as soon as it returns real data.
        </Notice>
      )}
      {data && data.items.length > 0 ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Wallet</th><th>Label</th><th className="num">Score</th><th>Score factors</th><th className="num">Realized profit</th><th className="num">Calls traded</th><th className="num">Avg / call</th><th className="num">CORESIGHT score</th><th>Tags</th><th>Discovered</th></tr></thead>
            <tbody>
              {data.items.map((w) => (
                <tr key={w.wallet}>
                  <td><Address value={w.wallet} to={`/smart-money/${w.wallet}`} /></td>
                  <td>{w.label ?? "—"}{w.tracked && <span className="chip" style={{ marginLeft: 6 }}>tracked</span>}</td>
                  <td className="num">{w.score === null ? <span className="muted" title={w.not_ranked_reason ?? ""}>unranked</span> : num(w.score, 1)}</td>
                  <td>{w.factors ? Object.entries(w.factors).map(([k, v]) => <span key={k} className="factor">{k} {v}</span>) : "—"}</td>
                  <td className="num">{usd(w.total_realized_profit_usd)}</td>
                  <td className="num">{num(w.calls_traded, 0)}</td>
                  <td className="num">{usd(w.avg_realized_profit_per_call)}</td>
                  <td className="num">{num(w.coresight_score, 1)}</td>
                  <td>{w.tags.join(", ") || "—"}</td>
                  <td>{ago(w.first_collected_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>No smart wallets collected yet.</Empty>}
      <p className="muted">Not available from CORESIGHT: {data?.unavailable.join(", ")}. Scores use realized profit only; see ARCHITECTURE.md for the formula.</p>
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
    <Card title="My tracked wallets">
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
            <thead><tr><th>Wallet</th><th>Name</th><th>Labels</th><th>CORESIGHT smart wallet</th><th>Notes</th><th>Following</th><th /></tr></thead>
            <tbody>
              {data.map((w) => (
                <tr key={w.address}>
                  <td><Address value={w.address} to={`/wallets/${w.address}`} /></td>
                  <td>{w.name ?? "—"}</td>
                  <td>{w.labels.map((l) => <Link key={l} className="chip" to={`/smart-money?label=${encodeURIComponent(l)}`} style={{ marginRight: 4 }}>{l}</Link>)}</td>
                  <td>{w.smart_wallet ? `${w.smart_wallet.label ?? "yes"} · ${usd(w.smart_wallet.total_profit_usd)}` : <span className="muted">no</span>}</td>
                  <td>{w.notes.length}</td>
                  <td><button onClick={() => toggle(w)}>{w.following ? "Following" : "Follow"}</button></td>
                  <td><Link to={`/wallets/${w.address}`}>Profile →</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>No tracked wallets{label ? ` with label "${label}"` : ""}.</Empty>}
      <p className="muted">{data?.[0]?.activity_notice ?? "The CORESIGHT API provides no wallet transactions, holdings or PnL, so tracked-wallet buys and sells cannot be shown."}</p>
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
          <p className="muted">Wallets CORESIGHT identifies as profitable on its calls, and the wallets you track yourself.</p>
        </div>
      </div>
      <div className="tabs">
        <button className={tab === "discovered" ? "on" : ""} onClick={() => setTab("discovered")}>Discovered (CORESIGHT)</button>
        <button className={tab === "tracked" ? "on" : ""} onClick={() => setTab("tracked")}>My tracked wallets</button>
      </div>
      {tab === "discovered" ? <Discovered /> : <Tracked />}
    </>
  );
}
