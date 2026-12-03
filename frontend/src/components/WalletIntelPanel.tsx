import { Fragment } from "react";
import { Link } from "react-router-dom";
import { ago, dt, num, pct, usd } from "../format";
import { WalletIntel } from "../types";
import { Card, Empty, Stat } from "./ui";

function fmtAmount(v: number | null) {
  if (v === null || v === undefined) return "—";
  return v >= 1000 ? num(v, 0) : num(v, 4);
}

export function WalletIntelPanel({ intel }: { intel: WalletIntel }) {
  const p = intel.profile;
  return (
    <>
      <div className="stats">
        <Stat label="Realized PnL" value={usd(p?.realized_pnl ?? null)} hint="Locked-in profit from sold positions (Solana Tracker)" />
        <Stat label="Win rate" value={p?.win_rate == null ? "—" : pct(p.win_rate, false)} hint="Share of closed positions that were profitable" />
        <Stat label="ROI" value={p?.roi == null ? "—" : pct(p.roi, false)} />
        <Stat label="Tokens traded" value={num(p?.tokens_traded ?? null, 0)} />
        <Stat label="Trades" value={num(p?.total_trades ?? null, 0)} />
        <Stat label="Score" value={p?.score == null ? "unranked" : num(p.score, 1)} hint={p?.not_ranked_reason ?? ""} />
      </div>
      {p?.factors && (
        <p className="muted">Score factors: {Object.entries(p.factors).map(([k, v]) => `${k} ${v}`).join(" · ")}. {p.not_ranked_reason ?? ""}</p>
      )}
      <div className="grid g2">
        <Card title={`Recent buys & sells (${intel.trades.length})`}>
          {intel.trades.length ? (
            <div className="table-wrap"><table>
              <thead><tr><th>When</th><th>Side</th><th>Token</th><th className="num">Amount</th><th className="num">For</th><th /></tr></thead>
              <tbody>{intel.trades.map((t) => (
                <tr key={t.signature + t.mint}>
                  <td title={t.block_time}>{ago(t.block_time)}</td>
                  <td className={t.side === "buy" ? "pos" : "neg"}>{t.side}</td>
                  <td><Link to={`/tokens/${t.mint}`}>{t.symbol ?? t.mint.slice(0, 6)}</Link></td>
                  <td className="num">{fmtAmount(t.token_amount)}</td>
                  <td className="num">{fmtAmount(t.quote_amount)} {t.quote_symbol}</td>
                  <td><a href={`https://solscan.io/tx/${t.signature}`} target="_blank" rel="noreferrer">tx ↗</a></td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No buys or sells recorded yet. Trades appear here for wallets you follow (Helius).</Empty>}
        </Card>
        <Card title={`Token positions (${intel.token_entries.length})`}>
          {intel.token_entries.length ? (
            <div className="table-wrap"><table>
              <thead><tr><th>Token</th><th>First buy</th><th className="num">Bought</th><th className="num">Token PnL</th><th className="num">ROI</th></tr></thead>
              <tbody>{intel.token_entries.map((e) => (
                <tr key={e.mint}>
                  <td><Link to={`/tokens/${e.mint}`}>{e.symbol ?? e.mint.slice(0, 6)}</Link>{e.called_by_coresight && <span className="chip" style={{ marginLeft: 4 }}>called</span>}</td>
                  <td title={e.first_buy_at ?? ""}>{dt(e.first_buy_at)}</td>
                  <td className="num">{usd(e.buy_usd)}</td>
                  <td className={`num ${(e.token_total ?? 0) >= 0 ? "pos" : "neg"}`}>{usd(e.token_total)}</td>
                  <td className="num">{e.roi == null ? "—" : pct(e.roi, false)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No token positions recorded.</Empty>}
        </Card>
        <Card title="Cluster signals">
          {intel.clusters.length ? (
            <ul className="events">{intel.clusters.map((c) => (
              <li key={c.id} className="event"><div className="event-top">
                <span className="badge ev-narrative_momentum">{c.label}</span>
                <Link to={`/tokens/${c.mint}`}>{c.mint.slice(0, 6)}…</Link>
                <span className="muted">{c.wallet_count} wallets · {c.window_minutes} min window · entered {ago(c.entry_at)}</span>
              </div></li>
            ))}</ul>
          ) : <Empty>Not part of any detected cluster.</Empty>}
        </Card>
        <Card title="Narrative exposure & history">
          <p>{intel.narratives.length ? intel.narratives.map((n) => <span key={n} className="chip" style={{ marginRight: 4 }}>{n}</span>) : <span className="muted">No traded tokens are in a narrative yet.</span>}</p>
          {intel.profile_history.length > 0 && (
            <dl className="kv">{intel.profile_history.slice(-6).map((h) => (
              <Fragment key={h.collected_at}><dt>{dt(h.collected_at)}</dt><dd>realized {usd(h.realized_pnl)} · win rate {h.win_rate == null ? "—" : pct(h.win_rate, false)}</dd></Fragment>
            ))}</dl>
          )}
        </Card>
      </div>
    </>
  );
}
