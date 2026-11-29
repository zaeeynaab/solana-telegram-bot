import { useState } from "react";
import { Link } from "react-router-dom";
import { SOLANA_ADDRESS, api } from "../api";
import { Address, Card, Empty, ErrorBox, Loading, Select } from "../components/ui";
import { mult, num } from "../format";
import { attempt, useApi } from "../hooks";
import { TokenRow } from "../types";

type WL = { id: number; name: string; kind: "token" | "wallet"; items: { ref: string; token?: TokenRow | null; name?: string | null; smart_wallet_label?: string | null }[] };

function WatchlistCard({ wl, reload }: { wl: WL; reload: () => void }) {
  const [ref, setRef] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setErr(await attempt(fn)); reload(); };
  return (
    <Card title={<>{wl.name} <span className="chip chip-muted">{wl.kind}</span></>} actions={<button className="danger" onClick={() => confirm(`Delete watchlist ${wl.name}?`) && run(() => api.del(`/watchlists/${wl.id}`))}>Delete</button>}>
      <form className="form" onSubmit={async (e) => { e.preventDefault(); if (!SOLANA_ADDRESS.test(ref.trim())) { setErr("Enter a valid Solana address."); return; } await run(() => api.post(`/watchlists/${wl.id}/items`, { ref: ref.trim() })); setRef(""); }}>
        <input placeholder={wl.kind === "token" ? "Token mint address" : "Wallet address"} value={ref} onChange={(e) => setRef(e.target.value)} aria-label="Address to add" />
        <button type="submit">Add</button>
      </form>
      <ErrorBox error={err} />
      {wl.items.length ? (
        <table>
          <tbody>{wl.items.map((it) => (
            <tr key={it.ref}>
              <td>{wl.kind === "token" ? <Link to={`/tokens/${it.ref}`}>{it.token?.symbol ?? "unknown"}</Link> : <Link to={`/wallets/${it.ref}`}>{it.name ?? it.smart_wallet_label ?? "wallet"}</Link>}</td>
              <td><Address value={it.ref} /></td>
              {wl.kind === "token" ? (
                <>
                  <td className="muted">{it.token?.call ? `smart $ ${num(it.token.call.smart_money_count, 0)} · peak ${mult(it.token.call.outcome.peak_multiple)}` : "not called by CORESIGHT"}</td>
                </>
              ) : <td className="muted">{it.smart_wallet_label ? `CORESIGHT: ${it.smart_wallet_label}` : ""}</td>}
              <td><button className="icon-btn" onClick={() => run(() => api.del(`/watchlists/${wl.id}/items/${it.ref}`))}>remove</button></td>
            </tr>
          ))}</tbody>
        </table>
      ) : <Empty>Empty watchlist.</Empty>}
    </Card>
  );
}

export default function Watchlists() {
  const { data, error, loading, reload } = useApi<WL[]>("/watchlists");
  const [name, setName] = useState("");
  const [kind, setKind] = useState("token");
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <div className="page-h"><div><h1>Watchlists</h1><p className="muted">Group tokens and wallets you want to keep an eye on.</p></div></div>
      <Card>
        <form className="form" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; const m = await attempt(() => api.post("/watchlists", { name, kind })); setErr(m); if (!m) { setName(""); reload(); } }}>
          <input placeholder="New watchlist name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Watchlist name" />
          <Select label="Watchlist type" value={kind} onChange={setKind} options={[["token", "Tokens"], ["wallet", "Wallets"]]} />
          <button className="primary" type="submit">Create</button>
        </form>
        <ErrorBox error={err || error} />
      </Card>
      <div style={{ height: 16 }} />
      {loading && !data ? <Loading /> : data?.length ? (
        <div className="grid g2">{data.map((wl) => <WatchlistCard key={wl.id} wl={wl} reload={reload} />)}</div>
      ) : <Empty>No watchlists yet.</Empty>}
    </>
  );
}
