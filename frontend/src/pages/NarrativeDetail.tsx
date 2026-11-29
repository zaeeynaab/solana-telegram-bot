import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { SOLANA_ADDRESS, api } from "../api";
import { ActivityChart } from "../components/Charts";
import { TokenTable } from "../components/TokenTable";
import { Address, Card, Empty, ErrorBox, EventList, FeedEvent, Loading, Notice, Stat } from "../components/ui";
import { mult, num, pct, usd } from "../format";
import { attempt, useApi } from "../hooks";
import { NarrativeStats, TokenRow } from "../types";

type Detail = NarrativeStats & {
  tokens: (TokenRow & { method: string; evidence: string | null; added_at: string })[];
  events: FeedEvent[];
  smart_wallets: { wallet: string; calls: number; realized_profit_usd: number | null }[];
  wallet_data_notice: string;
};
type Suggestions = { verified: boolean; explanation: string; suggestions: { mint: string; symbol: string | null; name: string | null; evidence: string }[] };

export default function NarrativeDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data, error, loading, reload } = useApi<Detail>(`/narratives/${id}`);
  const sug = useApi<Suggestions>(`/narratives/${id}/suggestions`);
  const [mint, setMint] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [kw, setKw] = useState("");

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox error={error} />;
  const refresh = () => { reload(); sug.reload(); };
  const run = async (fn: () => Promise<unknown>) => { setErr(await attempt(fn)); refresh(); };

  const addMint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!SOLANA_ADDRESS.test(mint.trim())) { setErr("Enter a valid Solana mint address."); return; }
    await run(() => api.post(`/narratives/${id}/tokens`, { mint: mint.trim() }));
    setMint("");
  };
  const save = async () => {
    await run(() => api.patch(`/narratives/${id}`, { name, keywords: kw.split(",").map((k) => k.trim()).filter(Boolean) }));
    setEditing(false);
  };
  const remove = async () => {
    if (!confirm(`Delete narrative "${data.name}"? Token data is kept.`)) return;
    const msg = await attempt(() => api.del(`/narratives/${id}`));
    if (msg) setErr(msg); else nav("/narratives");
  };

  return (
    <>
      <div className="page-h">
        <div>
          {editing ? (
            <div className="row">
              <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Narrative name" />
              <input value={kw} onChange={(e) => setKw(e.target.value)} aria-label="Keywords" placeholder="keywords, comma-separated" />
              <button className="primary" onClick={save}>Save</button>
              <button onClick={() => setEditing(false)}>Cancel</button>
            </div>
          ) : (
            <>
              <h1>{data.name}</h1>
              <p className="muted">{data.description}</p>
            </>
          )}
        </div>
        {!editing && (
          <div className="row">
            <button onClick={() => { setName(data.name); setKw(data.keywords.join(", ")); setEditing(true); }}>Edit</button>
            <button className="danger" onClick={remove}>Delete</button>
          </div>
        )}
      </div>
      <ErrorBox error={err} />
      <div className="stats">
        <Stat label="Tokens" value={data.token_count} />
        <Stat label="Calls 24h" value={data.calls_24h} />
        <Stat label="Calls 7d" value={data.calls_7d} />
        <Stat label="Smart-money wallets at call (sum)" value={num(data.smart_money_total, 0)} hint="Sum of CORESIGHT smart_money_count across this narrative's calls" />
        <Stat label="Tokens with smart money" value={data.tokens_with_smart_money} />
        <Stat label="Hit rate (peak ≥ 2x)" value={pct(data.hit_rate)} />
        <Stat label="Avg peak" value={mult(data.avg_peak_multiple)} />
      </div>
      <div className="grid g2">
        <Card title="Activity timeline (calls & smart-money participation, 30d)">
          <ActivityChart data={data.timeline} />
          <p className="muted">{data.wallet_data_notice}</p>
        </Card>
        <Card title="Recent activity">
          <EventList events={data.events.slice(0, 15)} empty="No events for this narrative yet." />
        </Card>
      </div>
      <div style={{ height: 16 }} />
      <Card title={`Tokens (${data.tokens.length})`}>
        <form className="form" onSubmit={addMint}>
          <input placeholder="Add token by mint address" value={mint} onChange={(e) => setMint(e.target.value)} aria-label="Mint address" />
          <button className="primary" type="submit">Add token</button>
        </form>
        <TokenTable
          rows={data.tokens}
          empty="No tokens yet. Add a mint address or confirm suggestions below."
          extra={(r) => <button className="danger" onClick={() => run(() => api.del(`/narratives/${id}/tokens/${r.mint}`))}>Remove</button>}
        />
      </Card>
      <div style={{ height: 16 }} />
      <div className="grid g2">
        <Card title="Unverified suggestions">
          <Notice>{sug.data?.explanation ?? "Keyword matches on name/symbol."} Keywords: {data.keywords.join(", ") || "none"}.</Notice>
          {sug.data?.suggestions.length ? (
            <table>
              <thead><tr><th>Token</th><th>Evidence</th><th /></tr></thead>
              <tbody>
                {sug.data.suggestions.map((s) => (
                  <tr key={s.mint}>
                    <td><b>{s.symbol}</b> <span className="muted">{s.name}</span><br /><Address value={s.mint} /></td>
                    <td className="muted" style={{ whiteSpace: "normal" }}>{s.evidence}</td>
                    <td className="row">
                      <button onClick={() => run(() => api.post(`/narratives/${id}/tokens`, { mint: s.mint, evidence: s.evidence }))}>Confirm</button>
                      <button onClick={() => run(() => api.post(`/narratives/${id}/suggestions/dismiss`, { mint: s.mint }))}>Dismiss</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <Empty>No suggestions.</Empty>}
        </Card>
        <Card title="Profitable wallets on narrative tokens">
          {data.smart_wallets.length ? (
            <table>
              <thead><tr><th>Wallet</th><th className="num">Calls</th><th className="num">Realized profit</th></tr></thead>
              <tbody>{data.smart_wallets.map((w) => (
                <tr key={w.wallet}><td><Address value={w.wallet} to={`/smart-money/${w.wallet}`} /></td><td className="num">{w.calls}</td><td className="num">{usd(w.realized_profit_usd)}</td></tr>
              ))}</tbody>
            </table>
          ) : <Empty>No named smart wallets yet. CORESIGHT's smart-wallet endpoint is "coming soon"; until then only the smart-money count at call is available.</Empty>}
        </Card>
      </div>
    </>
  );
}
