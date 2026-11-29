import { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ago, mult, num, usd } from "../format";
import { TokenRow } from "../types";
import { Address, Empty } from "./ui";

export function TokenTable({ rows, extra, empty }: { rows: TokenRow[]; extra?: (r: TokenRow) => ReactNode; empty?: ReactNode }) {
  if (!rows.length) return <Empty>{empty ?? "No tokens."}</Empty>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Token</th>
            <th>Mint</th>
            <th>Called</th>
            <th className="num">Tier</th>
            <th className="num">Alpha</th>
            <th className="num" title="CORESIGHT smart_money_count at call">Smart $ at call</th>
            <th className="num">MCap at call</th>
            <th>Outcome</th>
            <th className="num">Peak</th>
            {extra && <th />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.mint}>
              <td><Link to={`/tokens/${r.mint}`} className="tok">{r.symbol ?? "?"}</Link> <span className="muted">{r.name}</span></td>
              <td><Address value={r.mint} /></td>
              <td title={r.call?.called_at ?? ""}>{r.call ? ago(r.call.called_at) : <span className="muted">not called</span>}</td>
              <td className="num">{num(r.call?.tier, 0)}</td>
              <td className="num">{num(r.call?.alpha_score, 0)}</td>
              <td className="num">{num(r.call?.smart_money_count, 0)}</td>
              <td className="num">{usd(r.call?.market_cap_at_call)}</td>
              <td>{r.call?.outcome.status ?? "—"}</td>
              <td className="num">{mult(r.call?.outcome.peak_multiple)}</td>
              {extra && <td>{extra(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
